import 'dotenv/config';
import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocket, WebSocketServer } from 'ws';
import { createServer as createViteServer } from 'vite';
import {
  GoogleGenAI,
  Modality,
  ThinkingLevel,
  type LiveServerMessage,
} from '@google/genai';
import { buildMentorSystemInstruction } from './server/mentorPrompt.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);

const ALLOWED_VOICES = new Set(['Zephyr', 'Charon', 'Kore', 'Fenrir', 'Puck']);

function createGeminiClient(apiVersion?: string) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    ...(apiVersion ? { apiVersion } : {}),
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

const ai = createGeminiClient();
const liveAi = createGeminiClient('v1beta');

interface ChatTurnInput {
  role: 'user' | 'model';
  text: string;
}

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

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      configured: Boolean(process.env.GEMINI_API_KEY),
    });
  });

  app.post('/api/chat', async (req, res) => {
    const client = ai ?? createGeminiClient();
    if (!client) {
      res.status(500).json({
        error: 'GEMINI_API_KEY is not configured. Please add it in Settings > Secrets.',
      });
      return;
    }

    const body = req.body as {
      messages?: ChatTurnInput[];
      focusArea?: string;
    };

    const messages = Array.isArray(body?.messages) ? body.messages : [];
    const validMessages = messages.filter(
      (m) =>
        m &&
        (m.role === 'user' || m.role === 'model') &&
        typeof m.text === 'string' &&
        m.text.trim().length > 0
    );

    if (validMessages.length === 0) {
      res.status(400).json({ error: 'At least one user message is required.' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');

    try {
      const contents = validMessages.map((m) => ({
        role: m.role,
        parts: [{ text: m.text }],
      }));

      const openStream = () =>
        client.models.generateContentStream({
          model: 'gemini-4-hydrogen',
          contents,
          config: {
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
          stream = await openStream();
        } else {
          throw firstErr;
        }
      }

      for await (const chunk of stream) {
        const text = chunk.text;
        if (text) {
          res.write(`data: ${JSON.stringify({ text })}\n\n`);
        }
      }

      res.write(`data: ${JSON.stringify({ done: true })}\n\n`);
      res.end();
    } catch (err) {
      const errorMessage = formatApiError(err);
      res.write(`data: ${JSON.stringify({ error: errorMessage })}\n\n`);
      res.end();
    }
  });

  const server = http.createServer(app);

  const wss = new WebSocketServer({
    server,
    path: '/api/live',
  });

  wss.on('connection', async (clientWs, req) => {
    const liveClient = liveAi ?? createGeminiClient('v1beta');
    if (!liveClient) {
      clientWs.send(
        JSON.stringify({
          type: 'error',
          message: 'GEMINI_API_KEY is not configured. Please add it in Settings > Secrets.',
        })
      );
      clientWs.close();
      return;
    }

    const url = new URL(req.url || '/api/live', `http://${req.headers.host || 'localhost'}`);
    const requestedVoice = url.searchParams.get('voice') || 'Charon';
    const voiceName = ALLOWED_VOICES.has(requestedVoice) ? requestedVoice : 'Charon';
    const focusArea = url.searchParams.get('focusArea') || 'general';
    const autoGreet = url.searchParams.get('greet') !== '0';

    let session: Awaited<ReturnType<typeof liveClient.live.connect>> | null = null;
    let isClosing = false;

    const sendToClient = (payload: Record<string, unknown>) => {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify(payload));
      }
    };

    try {
      session = await liveClient.live.connect({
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
          onopen: () => {
            sendToClient({ type: 'ready' });
          },
          onmessage: (message: LiveServerMessage) => {
            const content = message.serverContent;
            if (!content) return;

            if (content.inputTranscription?.text) {
              sendToClient({
                type: 'input_transcript',
                text: content.inputTranscription.text,
              });
            }

            if (content.outputTranscription?.text) {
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
              sendToClient({ type: 'interrupted' });
            }

            if (content.turnComplete) {
              sendToClient({ type: 'turn_complete' });
            }
          },
          onerror: (err: unknown) => {
            if (!isClosing) {
              sendToClient({
                type: 'error',
                message: formatApiError(err),
              });
            }
          },
          onclose: () => {
            if (!isClosing && clientWs.readyState === WebSocket.OPEN) {
              sendToClient({ type: 'closed' });
              clientWs.close();
            }
          },
        },
      });

      if (autoGreet && session) {
        session.sendRealtimeInput({
          text:
            focusArea && focusArea !== 'general'
              ? `The engineer just joined this voice mentorship session focused on ${focusArea}. Greet them briefly in 2 sentences and ask an opening question or scenario prompt.`
              : 'The engineer just joined this voice mentorship session. Greet them briefly in 2 sentences and ask what Agentic AI security concept or scenario they want to talk through first.',
        });
      }
    } catch (err) {
      sendToClient({
        type: 'error',
        message: formatApiError(err),
      });
      clientWs.close();
      return;
    }

    clientWs.on('message', (rawData) => {
      if (!session || isClosing) return;
      try {
        const msg = JSON.parse(rawData.toString()) as {
          type?: string;
          data?: string;
          text?: string;
        };

        if (msg.type === 'audio' && typeof msg.data === 'string' && msg.data.length > 0) {
          session.sendRealtimeInput({
            audio: {
              data: msg.data,
              mimeType: 'audio/pcm;rate=16000',
            },
          });
        } else if (msg.type === 'text' && typeof msg.text === 'string' && msg.text.trim()) {
          session.sendRealtimeInput({
            text: msg.text.trim(),
          });
        }
      } catch {
        // Ignore malformed client frames
      }
    });

    clientWs.on('close', () => {
      isClosing = true;
      try {
        session?.close();
      } catch {
        // Ignore close errors
      }
      session = null;
    });
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.listen(PORT, '127.0.0.1', () => {
    console.log(`Sentinel Mentor server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
