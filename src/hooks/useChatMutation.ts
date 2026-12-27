import { useCallback, useRef } from 'react';
import { useMutation } from '@tanstack/react-query';
import { ApiClientError } from '../lib/apiClient.ts';
import { chatService } from '../services/chatService.ts';
import { useMentorStore } from '../stores/useMentorStore.ts';
import type { ChatTurnInput } from '../types/mentor.ts';

export function useChatMutation() {
  const abortControllerRef = useRef<AbortController | null>(null);

  const mutation = useMutation<
    { latencyMs: number; assistantId: string },
    Error,
    { userText: string; skipUserAppend?: boolean }
  >({
    mutationFn: async ({ userText, skipUserAppend }) => {
      const store = useMentorStore.getState();
      const trimmed = userText.trim();

      store.setChatError(null, null);

      const historySnapshot: ChatTurnInput[] = store.messages
        .filter((m) => m.text.trim().length > 0 && !m.error)
        .map((m) => ({ role: m.role, text: m.text }));

      if (!skipUserAppend) {
        store.appendMessage({
          role: 'user',
          text: trimmed,
          modality: 'text',
        });
      }

      const requestMessages: ChatTurnInput[] = skipUserAppend
        ? historySnapshot
        : [...historySnapshot, { role: 'user', text: trimmed }];

      const assistantId = store.appendMessage({
        role: 'model',
        text: '',
        modality: 'text',
        isStreaming: true,
      });

      const controller = new AbortController();
      abortControllerRef.current = controller;

      store.recordSystemEvent({
        source: 'chat-sse',
        summary: 'Streaming mentor response',
        detail: `POST /api/chat · focus=${store.focusArea}`,
        severity: 'info',
      });

      try {
        const { latencyMs } = await chatService.streamMentorReply({
          request: {
            messages: requestMessages,
            focusArea: store.focusArea,
          },
          signal: controller.signal,
          onTextChunk: (chunk) => {
            useMentorStore.getState().appendMessageDelta(assistantId, chunk);
          },
        });

        useMentorStore.getState().finalizeMessage(assistantId);
        useMentorStore.getState().setLastChatLatencyMs(latencyMs);
        useMentorStore.getState().recordSystemEvent({
          source: 'chat-sse',
          summary: 'Mentor reply completed',
          detail: 'SSE stream finished',
          severity: 'success',
          durationMs: latencyMs,
        });

        return { latencyMs, assistantId };
      } catch (err) {
        const stateAfter = useMentorStore.getState();
        const currentAssistantMsg = stateAfter.messages.find(
          (m) => m.id === assistantId
        );

        if (currentAssistantMsg && currentAssistantMsg.text.trim().length === 0) {
          stateAfter.removeMessage(assistantId);
        } else {
          stateAfter.finalizeMessage(assistantId);
        }

        const isCancelled =
          err instanceof ApiClientError && err.status === 499;

        if (isCancelled) {
          stateAfter.recordSystemEvent({
            source: 'chat-sse',
            summary: 'Chat stream cancelled by user',
            severity: 'warning',
          });
          return { latencyMs: 0, assistantId };
        }

        const errMessage =
          err instanceof Error ? err.message : 'Unable to complete response.';
        stateAfter.setChatError(errMessage, trimmed);
        stateAfter.recordSystemEvent({
          source: 'chat-sse',
          summary: 'Chat stream failed',
          detail: errMessage,
          severity: 'error',
        });
        throw err;
      } finally {
        abortControllerRef.current = null;
      }
    },
  });

  const cancelStream = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
  }, []);

  return {
    sendChatPrompt: mutation.mutateAsync,
    isStreaming: mutation.isPending,
    cancelStream,
  };
}
