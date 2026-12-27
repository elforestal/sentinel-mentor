import { useEffect, useRef } from 'react';
import { ArrowUpRight, ShieldAlert } from 'lucide-react';
import {
  PRACTICE_STARTERS,
  type ConversationMessage,
  type PracticeStarter,
} from '../types/mentor.ts';

interface TranscriptFeedProps {
  messages: ConversationMessage[];
  isTextGenerating: boolean;
  onSelectStarter: (starter: PracticeStarter) => void;
}

export function TranscriptFeed({
  messages,
  isTextGenerating,
  onSelectStarter,
}: TranscriptFeedProps) {
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isTextGenerating]);

  if (messages.length === 0) {
    return (
      <div className="flex-1 overflow-y-auto px-6 py-8 flex flex-col justify-between gap-8">
        <div className="max-w-xl">
          <div className="inline-flex items-center gap-2 text-xs font-medium text-sky-400 mb-3">
            <ShieldAlert className="w-4 h-4" />
            <span>Real-time terminology, triage, and architecture review</span>
          </div>
          <h2 className="font-display text-2xl font-semibold tracking-tight text-slate-50 text-balance mb-3">
            Explain your Agentic AI security reasoning out loud or in writing.
          </h2>
          <p className="text-[15px] leading-relaxed text-slate-300">
            Start a live voice session or send a message below. When an assumption,
            containment step, or threat model is off, your mentor will quote the
            mistake, give the accurate engineering framing, and keep the discussion
            moving.
          </p>
        </div>

        <div>
          <p className="text-xs font-medium text-slate-400 mb-3">
            Try a realistic scenario to test immediate mentor feedback
          </p>
          <div className="divide-y divide-slate-800 border border-slate-800 rounded-lg bg-[#0b1120]/70">
            {PRACTICE_STARTERS.map((starter) => (
              <button
                key={starter.id}
                type="button"
                onClick={() => onSelectStarter(starter)}
                className="w-full text-left px-4 py-3.5 hover:bg-[#161f31] transition-colors flex items-start justify-between gap-4 cursor-pointer first:rounded-t-lg last:rounded-b-lg group focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-sky-400"
              >
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-slate-100 mb-1">
                    {starter.title}
                  </div>
                  <p className="text-sm text-slate-400 leading-snug line-clamp-2">
                    “{starter.prompt}”
                  </p>
                </div>
                <ArrowUpRight className="w-4 h-4 text-slate-500 group-hover:text-sky-400 shrink-0 mt-0.5 transition-colors" />
              </button>
            ))}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      aria-live="polite"
      className="flex-1 overflow-y-auto px-6 py-5 space-y-6"
    >
      {messages.map((msg) => {
        const isUser = msg.role === 'user';
        return (
          <article
            key={msg.id}
            className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
          >
            <div className="flex items-center gap-2 text-xs text-slate-400 mb-1.5">
              <span className="font-semibold text-slate-200">
                {isUser ? 'You' : 'Mentor'}
              </span>
              <span aria-hidden="true">·</span>
              <span>{msg.modality === 'voice' ? 'Voice' : 'Text'}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">{msg.timestamp}</span>
              {msg.interrupted && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-amber-300">Interrupted</span>
                </>
              )}
            </div>

            <div
              className={`max-w-[65ch] rounded-lg px-4 py-3 text-[15px] leading-relaxed whitespace-pre-wrap ${
                isUser
                  ? 'bg-sky-500/15 border border-sky-400/25 text-slate-50'
                  : 'bg-[#161f31] border border-slate-800 text-slate-100'
              }`}
            >
              {msg.text}
              {msg.isStreaming && msg.text.length === 0 && (
                <span className="text-sm text-slate-400">
                  Evaluating response...
                </span>
              )}
              {msg.isStreaming && msg.text.length > 0 && (
                <span className="inline-block w-1.5 h-4 ml-1 align-middle bg-sky-400 opacity-80" />
              )}
            </div>
          </article>
        );
      })}

      <div ref={bottomRef} />
    </div>
  );
}
