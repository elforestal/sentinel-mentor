/**
 * Builds the HTTP and WebSocket server. It does not load .env, create a Gemini
 * client, or listen on a port. server.ts does that, so tests can pass in a
 * stub and never reach Gemini.
 */
import express from 'express';
import http from 'http';
import { WebSocket, WebSocketServer } from 'ws';
import {
  Modality,
  ThinkingLevel,
  type LiveServerMessage,
  type GoogleGenAI,
} from '@google/genai';
import {
  checkBoundary,
  httpBoundary,
  parseLiveParams,
  verifyLiveClient,
} from './boundary.ts';
import type { AuditLog, AuditReason } from './audit.ts';
import {
  GEMINI_BUSY,
  NO_API_KEY,
  classifyGeminiError,
  describeGeminiError,
  hideErrorDetails,
} from './errors.ts';
import { RateLimiter } from './limits.ts';
import { maskSensitiveText, maskedKinds } from './masking.ts';
import { buildMentorSystemInstruction } from './mentorPrompt.ts';
import { BLOCKED_ROUTE_PREFIX, LIMITS, type Limits } from './policy.ts';
import {
  SessionStore,
  VoiceTranscript,
  type Conversation,
  type SessionEndReason,
} from './sessions.ts';

const MINUTE_MS = 60_000;

const SESSION_ENDED = 'Your session has ended. Press New Session to continue.';
const SESSION_CLOSED =
  'This session was closed after repeated blocked requests. Press New Session to continue.';
const AUDIT_UNAVAILABLE =
  'The security log is not working, so new requests are blocked. Check the server window.';

const endMessage = (reason: SessionEndReason) =>
  reason === 'session_closed_by_response' ? SESSION_CLOSED : SESSION_ENDED;

export interface GeminiClients {
  /** Each returns null when no API key is configured. */
  getChatClient: () => Pick<GoogleGenAI, 'models'> | null;
  getLiveClient: () => Pick<GoogleGenAI, 'live'> | null;
  isConfigured: () => boolean;
}

/** `limits` is a parameter only so tests can use short times. */
export function createSentinelServer(
  gemini: GeminiClients,
  audit: AuditLog,
  limits: Limits = LIMITS
) {
  const textTooLong = `Message is too long. The limit is ${limits.textChars} characters.`;
  const chatRate = new RateLimiter(limits.chatRequestsPerMinute, MINUTE_MS);
  let activeChats = 0;
  const sessions = new SessionStore(limits, audit);
  const sessionRate = new RateLimiter(limits.sessionStartsPerMinute, MINUTE_MS);

  /**
   * Logs a refused request and counts it against its session. Returns true if
   * that closed the session. Use only after the Origin check. Otherwise a page
   * on another localhost port could get the user's session closed.
   */
  const violation = (reason: AuditReason, conversation: Conversation | null) => {
    audit.record(reason, conversation?.ref);
    if (!conversation?.addViolation()) return false;
    audit.record('repeated_violations', conversation.ref);
    sessions.close(conversation);
    return true;
  };
  const refuseHttp = (
    res: express.Response,
    status: number,
    message: string,
    reason: AuditReason,
    conversation: Conversation | null
  ) => {
    const closed = violation(reason, conversation);
    res.status(closed ? 403 : status).json({ error: closed ? SESSION_CLOSED : message });
  };

  /** Ends every voice session when the audit log stops working. */
  const endVoice = new Set<(message: string) => void>();
  audit.onFailure = () => {
    for (const end of [...endVoice]) end(AUDIT_UNAVAILABLE);
  };

  const app = express();
  // Must stay first: nothing is parsed or served before this check.
  app.use(httpBoundary((reason) => audit.record(reason)));
  app.use((_req, res, next) => {
    if (!audit.isAvailable()) {
      res.status(503).json({ error: AUDIT_UNAVAILABLE });
      return;
    }
    next();
  });
  app.use((req, res, next) => {
    if (req.path.toLowerCase().startsWith(BLOCKED_ROUTE_PREFIX)) {
      audit.record('route_blocked');
      res.status(404).json({ error: 'Not found.' });
      return;
    }
    next();
  });
  app.use(express.json({ limit: limits.httpBodyBytes }));
  const logUnreadableBody: express.ErrorRequestHandler = (err, req, _res, next) => {
    // "request.aborted" only means the browser left while sending.
    if (err?.type !== 'request.aborted') {
      violation(
        err?.status === 413 ? 'request_too_large' : 'request_unreadable',
        req.method === 'POST' ? sessions.find(req.headers.cookie) : null
      );
    }
    next(err);
  };
  app.use(logUnreadableBody);
  // Catches unreadable request bodies. server.ts adds it again after its routes.
  app.use(hideErrorDetails);

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      configured: gemini.isConfigured(),
    });
  });

  // Both are POST because the boundary always requires an Origin for POST. With
  // GET, another website could create sessions and push out the real one.
  app.post(['/api/session', '/api/session/reset'], (req, res) => {
    if (!sessionRate.tryUse()) {
      refuseHttp(
        res,
        429,
        'Too many new sessions. Please wait a minute and try again.',
        'session_rate_limit',
        sessions.find(req.headers.cookie)
      );
      return;
    }
    const isReset = req.path.toLowerCase().includes('reset');
    if (isReset) sessions.remove(req.headers.cookie);
    const conversation = sessions.find(req.headers.cookie) ?? sessions.create(res);
    if (audit.failed) {
      res.status(503).json({ error: AUDIT_UNAVAILABLE });
      return;
    }
    res.json({ messages: conversation.history() });
  });

  app.post('/api/chat', async (req, res) => {
    const conversation = sessions.find(req.headers.cookie);
    const withinRate = chatRate.tryUse();
    if (!withinRate || activeChats >= limits.chatConcurrent) {
      refuseHttp(
        res,
        429,
        'Too many messages. Please wait a minute and try again.',
        withinRate ? 'chat_concurrent_limit' : 'chat_rate_limit',
        conversation
      );
      return;
    }

    const client = gemini.getChatClient();
    if (!client) {
      res.status(500).json({ error: NO_API_KEY });
      return;
    }

    if (!conversation) {
      refuseHttp(res, 401, SESSION_ENDED, 'session_invalid', null);
      return;
    }

    // Only these two fields are read. Any history in the request is ignored.
    const body = req.body as { text?: unknown; focusArea?: string };
    const typedText = typeof body?.text === 'string' ? body.text.trim() : '';

    if (!typedText) {
      res.status(400).json({ error: 'A message is required.' });
      return;
    }

    if (typedText.length > limits.textChars) {
      refuseHttp(res, 400, textTooLong, 'message_too_long', conversation);
      return;
    }

    // Only the masked text is used from here on.
    const userText = maskSensitiveText(typedText);
    for (const kind of maskedKinds(userText)) audit.record(kind, conversation.ref);
    if (audit.failed) {
      res.status(503).json({ error: AUDIT_UNAVAILABLE });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');

    // Stops our side of the Gemini request when the browser leaves or time runs
    // out. Google may still finish the reply and bill for it.
    const stop = new AbortController();
    /** Set when this server stops the reply, and shown to the user. */
    let stopMessage: string | null = null;
    let geminiWasBusy = false;
    const timer = setTimeout(() => {
      stopMessage = geminiWasBusy
        ? GEMINI_BUSY
        : 'The reply took too long and was stopped. Please try again.';
      audit.record('chat_time_limit', conversation.ref);
      stop.abort();
    }, limits.chatMaxMs);
    const onSessionEnd = (reason: SessionEndReason) => {
      stopMessage = endMessage(reason);
      stop.abort();
    };
    conversation.onEnd.add(onSessionEnd);
    res.on('close', () => stop.abort());
    res.on('error', () => stop.abort());
    activeChats += 1;

    // Stored together, so a failed request leaves nothing behind and Retry does
    // not store the same message twice.
    let reply = '';
    const storeExchange = () => {
      conversation.add('user', userText, 'text');
      if (reply.trim()) conversation.add('model', reply, 'text');
    };

    try {
      const contents = conversation.historyWith(userText).map((m) => ({
        role: m.role,
        parts: [{ text: m.text }],
      }));

      const openStream = () =>
        client.models.generateContentStream({
          model: 'gemini-4-hydrogen',
          contents,
          config: {
            abortSignal: stop.signal,
            systemInstruction: buildMentorSystemInstruction({
              mode: 'text',
              focusArea: body.focusArea,
            }),
            thinkingConfig: {
              thinkingLevel: ThinkingLevel.LOW,
            },
          },
        });

      let stream;
      try {
        stream = await openStream();
      } catch (firstErr) {
        if (classifyGeminiError(firstErr) === 'busy') {
          geminiWasBusy = true;
          await new Promise((resolve) => setTimeout(resolve, 900));
          stop.signal.throwIfAborted();
          stream = await openStream();
        } else {
          throw firstErr;
        }
      }

      for await (const chunk of stream) {
        stop.signal.throwIfAborted();
        const text = chunk.text;
        if (text) {
          reply += text;
          res.write(`data: ${JSON.stringify({ text })}\n\n`);
        }
      }

      storeExchange();
      res.write(`data: ${JSON.stringify({ done: true })}\n\n`);
      res.end();
    } catch (err) {
      if (res.destroyed) {
        // The user pressed Stop or left. Keep what they saw; nobody to tell.
        storeExchange();
        return;
      }
      const errorMessage = stopMessage ?? describeGeminiError(err);
      res.write(`data: ${JSON.stringify({ error: errorMessage })}\n\n`);
      res.end();
    } finally {
      clearTimeout(timer);
      conversation.onEnd.delete(onSessionEnd);
      activeChats -= 1;
    }
  });

  const server = http.createServer(app);

  const verifyBoundary = verifyLiveClient((reason, req) => {
    // Only this one is found after the Origin check, so only this one counts.
    if (reason === 'focus_area_not_allowed') {
      violation(reason, sessions.find(req.headers.cookie));
    } else {
      audit.record(reason);
    }
  });
  const wss = new WebSocketServer({
    noServer: true,
    verifyClient: (info, done) => {
      if (audit.isAvailable()) verifyBoundary(info, done);
      else done(false, 503, 'audit_log_unavailable');
    },
    maxPayload: limits.wsMaxPayloadBytes,
  });

  /** Development only: receives Vite's hot reload connections. */
  let hotReload: http.Server | null = null;

  // Every WebSocket enters here. Anything but voice or hot reload is refused.
  server.on('upgrade', (req, socket, head) => {
    if (req.url?.split('?')[0] === '/api/live') {
      wss.handleUpgrade(req, socket, head, (clientWs) => {
        wss.emit('connection', clientWs, req);
      });
      return;
    }

    socket.on('error', () => {});
    // Vite pages use "vite-ping" to notice when a restarted server is back.
    const isHotReload = ['vite-hmr', 'vite-ping'].includes(
      req.headers['sec-websocket-protocol'] ?? ''
    );
    const blocked = checkBoundary(req, true);
    if (blocked) {
      audit.record(blocked);
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    } else if (hotReload && isHotReload && req.url?.split('?')[0] === '/') {
      hotReload.emit('upgrade', req, socket, head);
    } else {
      audit.record('websocket_path_not_allowed');
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
    }
  });

  const liveStartRate = new RateLimiter(limits.liveStartsPerMinute, MINUTE_MS);
  let activeLiveSessions = 0;

  wss.on('connection', async (clientWs, req) => {
    // Must stay first. Without a listener, one oversized message would crash
    // the whole server. ws then closes the socket, which runs teardown below.
    clientWs.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'WS_ERR_UNSUPPORTED_MESSAGE_LENGTH') {
        violation('voice_message_too_large', conversation);
      }
    });
    const conversation = sessions.find(req.headers.cookie);

    const sendToClient = (payload: Record<string, unknown>) => {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify(payload));
      }
    };
    const refuse = (message: string, reason?: AuditReason) => {
      const closed = reason ? violation(reason, conversation) : false;
      sendToClient({ type: 'error', message: closed ? SESSION_CLOSED : message });
      clientWs.close();
    };

    if (!liveStartRate.tryUse()) {
      refuse(
        'Too many voice sessions started. Please wait a minute and try again.',
        'voice_start_rate_limit'
      );
      return;
    }
    if (activeLiveSessions >= limits.liveConcurrent) {
      refuse(
        'Too many voice sessions are open. Close one and try again.',
        'voice_concurrent_limit'
      );
      return;
    }

    if (!conversation) {
      refuse(SESSION_ENDED, 'session_invalid');
      return;
    }
    const transcript = new VoiceTranscript(conversation);

    const liveClient = gemini.getLiveClient();
    if (!liveClient) {
      refuse(NO_API_KEY);
      return;
    }

    // verifyLiveClient already refused bad values, so null is not expected here.
    const params = parseLiveParams(req.url);
    if (!params) {
      clientWs.close();
      return;
    }
    const { voiceName, focusArea, autoGreet } = params;

    audit.record('voice_started', conversation.ref);
    if (audit.failed) {
      refuse(AUDIT_UNAVAILABLE);
      return;
    }

    let session: Awaited<ReturnType<typeof liveClient.live.connect>> | null = null;
    let isClosing = false;
    let idleTimer: NodeJS.Timeout | undefined;
    const textRate = new RateLimiter(limits.liveTextPerMinute, MINUTE_MS);
    const frameRate = new RateLimiter(limits.liveFramesPer10s, 10_000);
    const byteRate = new RateLimiter(limits.liveBytesPer10s, 10_000);
    activeLiveSessions += 1;

    /** Frees everything at once, without waiting for the browser to respond. */
    const teardown = () => {
      if (isClosing) return;
      isClosing = true;
      activeLiveSessions -= 1;
      clearTimeout(setupTimer);
      clearTimeout(sessionTimer);
      clearTimeout(idleTimer);
      endVoice.delete(endSession);
      conversation.onEnd.delete(onSessionEnd);
      try {
        session?.close();
      } catch {
        // Ignore close errors
      }
      session = null;
      audit.record('voice_ended', conversation.ref);
    };
    const endSession = (message: string) => {
      sendToClient({ type: 'error', message });
      teardown();
      clientWs.close();
    };
    /** Ends the session because a limit was reached in normal use. */
    const endAtLimit = (reason: AuditReason, message: string) => {
      audit.record(reason, conversation.ref);
      endSession(message);
    };
    const onSessionEnd = (reason: SessionEndReason) => endSession(endMessage(reason));
    endVoice.add(endSession);
    conversation.onEnd.add(onSessionEnd);
    const markActive = () => {
      if (isClosing) return;
      clearTimeout(idleTimer);
      idleTimer = setTimeout(
        () =>
          endAtLimit(
            'voice_idle_limit',
            'Voice session ended because it was idle. Start again to continue.'
          ),
        limits.liveIdleMs
      );
    };

    const setupTimer = setTimeout(
      () =>
        endAtLimit(
          'voice_setup_time_limit',
          'The voice mentor took too long to connect. Please try again.'
        ),
      limits.liveSetupMs
    );
    const sessionTimer = setTimeout(
      () =>
        endAtLimit(
          'voice_session_time_limit',
          'Voice session reached its time limit. Start again to continue.'
        ),
      limits.liveSessionMs
    );

    // Attached before Gemini setup, so a tab that closes early is noticed.
    clientWs.on('close', teardown);
    clientWs.on('message', (rawData) => {
      if (isClosing) return;
      const raw = rawData.toString();
      if (!frameRate.tryUse() || !byteRate.tryUse(raw.length)) {
        violation('voice_data_limit', conversation);
        endSession('Voice session ended because too much data was sent.');
        return;
      }
      try {
        const msg = JSON.parse(raw) as {
          type?: string;
          data?: string;
          text?: string;
        };

        if (msg.type === 'audio' && typeof msg.data === 'string' && msg.data.length > 0) {
          session?.sendRealtimeInput({
            audio: {
              data: msg.data,
              mimeType: 'audio/pcm;rate=16000',
            },
          });
        } else if (msg.type === 'text' && typeof msg.text === 'string' && msg.text.trim()) {
          const text = msg.text.trim();
          // "rejected" tells the browser without ending the voice session.
          if (!session) {
            sendToClient({
              type: 'rejected',
              message: 'Message not sent. The voice mentor is still connecting.',
            });
          } else if (text.length > limits.textChars) {
            violation('message_too_long', conversation);
            sendToClient({ type: 'rejected', message: textTooLong });
          } else if (!textRate.tryUse()) {
            violation('voice_text_rate_limit', conversation);
            sendToClient({
              type: 'rejected',
              message: 'Message not sent. Please wait a minute and try again.',
            });
          } else {
            markActive();
            const maskedText = maskSensitiveText(text);
            for (const kind of maskedKinds(maskedText)) {
              audit.record(kind, conversation.ref);
            }
            // If the log stopped working, this ends the session, so nothing is sent.
            if (!audit.isAvailable()) return;
            session.sendRealtimeInput({ text: maskedText });
            transcript.userTyped(maskedText);
          }
        }
      } catch {
        // Ignore malformed client frames
      }
    });

    try {
      const opened = await liveClient.live.connect({
        model: 'gemini-4-live',
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName },
            },
          },
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          systemInstruction: buildMentorSystemInstruction({
            mode: 'voice',
            focusArea,
          }),
        },
        callbacks: {
          onmessage: (message: LiveServerMessage) => {
            const content = message.serverContent;
            if (!content || isClosing) return;
            markActive();

            if (content.inputTranscription?.text) {
              transcript.userSaid(content.inputTranscription.text);
              sendToClient({
                type: 'input_transcript',
                text: content.inputTranscription.text,
              });
            }

            if (content.outputTranscription?.text) {
              transcript.mentorSaid(content.outputTranscription.text);
              sendToClient({
                type: 'output_transcript',
                text: content.outputTranscription.text,
              });
            }

            for (const part of content.modelTurn?.parts ?? []) {
              if (part.inlineData?.data) {
                sendToClient({
                  type: 'audio',
                  data: part.inlineData.data,
                });
              }
            }

            if (content.interrupted) {
              transcript.mentorInterrupted();
              sendToClient({ type: 'interrupted' });
            }

            if (content.turnComplete) {
              transcript.endTurn();
              sendToClient({ type: 'turn_complete' });
            }
          },
          // With no session yet, connect() fails and the catch below reports it.
          onerror: (err: unknown) => {
            if (session) endSession(describeGeminiError(err));
          },
          onclose: () => {
            if (!session) return;
            sendToClient({ type: 'closed' });
            teardown();
            clientWs.close();
          },
        },
      });

      // The browser may have left while Gemini was connecting.
      if (isClosing) {
        opened.close();
        return;
      }
      session = opened;
      clearTimeout(setupTimer);
      markActive();
      // Sent only now, because Gemini cannot accept messages before this point.
      sendToClient({ type: 'ready' });

      if (autoGreet) {
        opened.sendRealtimeInput({
          text:
            focusArea && focusArea !== 'general'
              ? `The engineer just joined this voice mentorship session focused on ${focusArea}. Greet them briefly in 2 sentences and ask an opening question or scenario prompt.`
              : 'The engineer just joined this voice mentorship session. Greet them briefly in 2 sentences and ask what Agentic AI security concept or scenario they want to talk through first.',
        });
      }
    } catch (err) {
      if (!isClosing) endSession(describeGeminiError(err));
    }
  });

  return {
    app,
    server,
    /** server.close() does not wait for voice connections. Closing this does. */
    voiceServer: wss,
    setHotReload: (relay: http.Server) => {
      hotReload = relay;
    },
  };
}
