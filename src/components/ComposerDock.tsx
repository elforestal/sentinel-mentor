import type { FormEvent, KeyboardEvent, RefObject } from 'react';
import { RefreshCw, Send, Square } from 'lucide-react';
import type { LiveSessionStatus } from '../types/mentor.ts';

interface ComposerDockProps {
  inputRef: RefObject<HTMLTextAreaElement | null>;
  draft: string;
  liveStatus: LiveSessionStatus;
  isStreaming: boolean;
  chatError: string | null;
  canRetry: boolean;
  onDraftChange: (value: string) => void;
  onSubmit: () => void;
  onCancelStream: () => void;
  onRetry: () => void;
}

export function ComposerDock({
  inputRef,
  draft,
  liveStatus,
  isStreaming,
  chatError,
  canRetry,
  onDraftChange,
  onSubmit,
  onCancelStream,
  onRetry,
}: ComposerDockProps) {
  const isVoiceActive =
    liveStatus === 'listening' || liveStatus === 'speaking';

  const handleFormSubmit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      onSubmit();
    }
  };

  return (
    <div className="border-t border-slate-800/90 p-4 bg-[#111827] rounded-b-xl shrink-0">
      {chatError && (
        <div
          role="alert"
          className="mb-3 rounded-lg border border-red-500/30 bg-red-950/40 px-3.5 py-2.5 text-xs text-red-200 flex items-center justify-between gap-3"
        >
          <span>{chatError}</span>
          {canRetry && (
            <button
              type="button"
              onClick={onRetry}
              disabled={isStreaming}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-red-400/40 bg-red-900/40 text-red-100 font-semibold hover:bg-red-900/70 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className="w-3 h-3" />
              Retry
            </button>
          )}
        </div>
      )}

      <form onSubmit={handleFormSubmit} className="flex items-end gap-3">
        <div className="flex-1 min-w-0">
          <label htmlFor="mentor-text-input" className="sr-only">
            Message your Agentic AI Security mentor
          </label>
          <textarea
            ref={inputRef}
            id="mentor-text-input"
            rows={2}
            value={draft}
            onChange={(e) => onDraftChange(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={
              isVoiceActive
                ? 'Voice is active — or send a typed note into the live session...'
                : 'Explain a defense, triage step, or threat model in your own words...'
            }
            className="w-full resize-none rounded-lg border border-slate-700/80 bg-[#0b1120] px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
          />
        </div>

        {isStreaming ? (
          <button
            type="button"
            onClick={onCancelStream}
            className="inline-flex items-center justify-center gap-2 min-h-[44px] px-5 py-2.5 rounded-lg bg-red-600 text-white text-sm font-semibold hover:bg-red-500 transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-400"
          >
            <Square className="w-3.5 h-3.5 fill-current" />
            Stop
          </button>
        ) : (
          <button
            type="submit"
            disabled={!draft.trim()}
            className="inline-flex items-center justify-center gap-2 min-h-[44px] px-5 py-2.5 rounded-lg bg-sky-500 text-slate-950 text-sm font-semibold hover:bg-sky-400 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300"
          >
            <Send className="w-4 h-4" />
            Send
          </button>
        )}
      </form>
    </div>
  );
}
