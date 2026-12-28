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
import { RateLimiter } from './limits.ts';
import { buildMentorSystemInstruction } from './mentorPrompt.ts';
import { BLOCKED_ROUTE_PREFIX, LIMITS, type Limits } from './policy.ts';
import { SessionStore, VoiceTranscript } from './sessions.ts';

const MINUTE_MS = 60_000;

const SESSION_ENDED = 'Your session has ended. Press New Session to continue.';

function extractReadableErrorMessage(raw: string): string {
  try {
    const parsed = JSON.parse(raw) as {
      error?: { message?: string } | string;
      message?: string;
    };
    if (typeof parsed?.error === 'string') {
      return extractReadableErrorMessage(parsed.error);
    }
    if (parsed?.error && typeof parsed.error === 'object' && parsed.error.message) {
      return extractReadableErrorMessage(parsed.error.message);
    }
    if (parsed?.message) {
      return extractReadableErrorMessage(parsed.message);
    }
  } catch {
    // Not JSON; return trimmed string
  }
  return raw;
}

function formatApiError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const msg = extractReadableErrorMessage(raw);
  if (
    msg.includes('API_KEY_INVALID') ||
    msg.includes('PERMISSION_DENIED') ||
    msg.includes('403')
  ) {
    return 'Gemini API key is missing or invalid. Please check your key in Settings > Secrets.';
  }
  if (msg.includes('RESOURCE_EXHAUSTED') || msg.includes('429')) {
    return 'Gemini API quota exceeded (429). Please wait a moment or check your billing quota in Settings > Secrets.';
  }
  if (msg.includes('503') || msg.includes('UNAVAILABLE') || msg.includes('high demand')) {
    return 'The model is temporarily experiencing high demand. Please try again in a moment.';
  }
  return msg || 'An unexpected Gemini API error occurred.';
}

export interface GeminiClients {
  /** Each returns null when no API key is configured. */
  getChatClient: () => Pick<GoogleGenAI, 'models'> | null;
  getLiveClient: () => Pick<GoogleGenAI, 'live'> | null;
  isConfigured: () => boolean;
}

/** `limits` is a parameter only so tests can use short times. */
export function createSentinelServer(gemini: GeminiClients, limits: Limits = LIMITS) {
  const textTooLong = `Message is too long. The limit is ${limits.textChars} characters.`;
  const chatRate = new RateLimiter(limits.chatRequestsPerMinute, MINUTE_MS);
  let activeChats = 0;
  const sessions = new SessionStore(limits);
  const sessionRate = new RateLimiter(limits.sessionStartsPerMinute, MINUTE_MS);

  const app = express();
  // Must stay first: nothing is parsed or served before this check.
  app.use(httpBoundary);
  app.use((req, res, next) => {
    if (req.path.toLowerCase().startsWith(BLOCKED_ROUTE_PREFIX)) {
      res.status(404).json({ error: 'Not found.' });
      return;
    }
    next();
  });
  app.use(express.json({ limit: limits.httpBodyBytes }));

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
      res.status(429).json({
        error: 'Too many new sessions. Please wait a minute and try again.',
      });
      return;
    }
    const isReset = req.path.toLowerCase().includes('reset');
    if (isReset) sessions.remove(req.headers.cookie);
    const conversation = sessions.find(req.headers.cookie) ?? sessions.create(res);
    res.json({ messages: conversation.history() });
  });

  app.post('/api/chat', async (req, res) => {
    if (!chatRate.tryUse() || activeChats >= limits.chatConcurrent) {
      res.status(429).json({
        error: 'Too many messages. Please wait a minute and try again.',
      });
      return;
    }

    const client = gemini.getChatClient();
    if (!client) {
      res.status(500).json({
        error: 'GEMINI_API_KEY is not configured. Please add it in Settings > Secrets.',
      });
      return;
    }

    const conversation = sessions.find(req.headers.cookie);
    if (!conversation) {
      res.status(401).json({ error: SESSION_ENDED });
      return;
    }

    // Only these two fields are read. Any history in the request is ignored.
    const body = req.body as { text?: unknown; focusArea?: string };
    const userText = typeof body?.text === 'string' ? body.text.trim() : '';

    if (!userText) {
      res.status(400).json({ error: 'A message is required.' });
      return;
    }

    if (userText.length > limits.textChars) {
      res.status(400).json({ error: textTooLong });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');

    // Stops our side of the Gemini request when the browser leaves or time runs
    // out. Google may still finish the reply and bill for it.
    const stop = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      stop.abort();
    }, limits.chatMaxMs);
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
        const msg = firstErr instanceof Error ? firstErr.message : String(firstErr);
        if (msg.includes('503') || msg.includes('UNAVAILABLE')) {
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
      const errorMessage = timedOut
        ? 'The reply took too long and was stopped. Please try again.'
        : formatApiError(err);
      res.write(`data: ${JSON.stringify({ error: errorMessage })}\n\n`);
      res.end();
    } finally {
      clearTimeout(timer);
      activeChats -= 1;
    }
  });

  const server = http.createServer(app);

  const wss = new WebSocketServer({
    noServer: true,
    verifyClient: verifyLiveClient,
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
    if (checkBoundary(req, true)) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    } else if (hotReload && isHotReload && req.url?.split('?')[0] === '/') {
      hotReload.emit('upgrade', req, socket, head);
    } else {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
    }
  });

  const liveStartRate = new RateLimiter(limits.liveStartsPerMinute, MINUTE_MS);
  let activeLiveSessions = 0;

  wss.on('connection', async (clientWs, req) => {
    // Must stay first. Without a listener, one oversized message would crash
    // the whole server. ws then closes the socket, which runs teardown below.
    clientWs.on('error', () => {});

    const sendToClient = (payload: Record<string, unknown>) => {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify(payload));
      }
    };
    const refuse = (message: string) => {
      sendToClient({ type: 'error', message });
      clientWs.close();
    };

    if (!liveStartRate.tryUse()) {
      refuse('Too many voice sessions started. Please wait a minute and try again.');
      return;
    }
    if (activeLiveSessions >= limits.liveConcurrent) {
      refuse('Too many voice sessions are open. Close one and try again.');
      return;
    }

    const conversation = sessions.find(req.headers.cookie);
    if (!conversation) {
      refuse(SESSION_ENDED);
      return;
    }
    const transcript = new VoiceTranscript(conversation);

    const liveClient = gemini.getLiveClient();
    if (!liveClient) {
      refuse('GEMINI_API_KEY is not configured. Please add it in Settings > Secrets.');
      return;
    }

    // verifyLiveClient already refused bad values, so null is not expected here.
    const params = parseLiveParams(req.url);
    if (!params) {
      clientWs.close();
      return;
    }
    const { voiceName, focusArea, autoGreet } = params;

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
      try {
        session?.close();
      } catch {
        // Ignore close errors
      }
      session = null;
    };
    const endSession = (message: string) => {
      sendToClient({ type: 'error', message });
      teardown();
      clientWs.close();
    };
    const markActive = () => {
      if (isClosing) return;
      clearTimeout(idleTimer);
      idleTimer = setTimeout(
        () => endSession('Voice session ended because it was idle. Start again to continue.'),
        limits.liveIdleMs
      );
    };

    const setupTimer = setTimeout(
      () => endSession('The voice mentor took too long to connect. Please try again.'),
      limits.liveSetupMs
    );
    const sessionTimer = setTimeout(
      () => endSession('Voice session reached its time limit. Start again to continue.'),
      limits.liveSessionMs
    );

    // Attached before Gemini setup, so a tab that closes early is noticed.
    clientWs.on('close', teardown);
    clientWs.on('message', (rawData) => {
      if (isClosing) return;
      const raw = rawData.toString();
      if (!frameRate.tryUse() || !byteRate.tryUse(raw.length)) {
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
            sendToClient({ type: 'rejected', message: textTooLong });
          } else if (!textRate.tryUse()) {
            sendToClient({
              type: 'rejected',
              message: 'Message not sent. Please wait a minute and try again.',
            });
          } else {
            markActive();
            session.sendRealtimeInput({ text });
            transcript.userTyped(text);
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
            if (session) endSession(formatApiError(err));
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
      if (!isClosing) endSession(formatApiError(err));
    }
  });

  return {
    app,
    server,
    setHotReload: (relay: http.Server) => {
      hotReload = relay;
    },
  };
}
