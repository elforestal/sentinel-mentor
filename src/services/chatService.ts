import { ApiClientError, streamSseEvents } from '../lib/apiClient.ts';
import type { ChatSseEvent, ChatStreamRequest } from '../types/mentor.ts';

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
      timeoutMs: 45000,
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
