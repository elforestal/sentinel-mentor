import { ApiClientError, streamSseEvents } from '../lib/apiClient.ts';
import type { ChatSseEvent, ChatStreamRequest } from '../types/mentor.ts';

/**
 * Must be longer than the server's chatMaxMs (60 seconds). The server knows why
 * a reply is late, so it must be the one to stop first and explain.
 */
export const CHAT_TIMEOUT_MS = 75_000;

export const chatService = {
  async streamMentorReply(options: {
    request: ChatStreamRequest;
    signal?: AbortSignal;
    onTextChunk: (chunk: string) => void;
  }): Promise<{ latencyMs: number }> {
    const { request, signal, onTextChunk } = options;

    return streamSseEvents<ChatSseEvent>('/api/chat', {
      body: request,
      signal,
      timeoutMs: CHAT_TIMEOUT_MS,
      onEvent: (event) => {
        if (event.error) {
          throw new ApiClientError(event.error, 502, true);
        }
        if (event.text) {
          onTextChunk(event.text);
        }
      },
    });
  },
};
