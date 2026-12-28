import { useEffect, useRef } from 'react';
import {
  AlertCircle,
  Loader2,
  Mic,
  MicOff,
  Radio,
  Square,
  Volume2,
} from 'lucide-react';
import type { LiveSessionStatus } from '../types/mentor.ts';

interface AcousticStageProps {
  status: LiveSessionStatus;
  isMuted: boolean;
  elapsedSeconds: number;
  errorMessage: string | null;
  getAudioLevels: () => { mic: number; speaker: number };
  onStartVoice: () => void;
  onStopVoice: () => void;
  onToggleMute: () => void;
  onSwitchToText: () => void;
}

function formatDuration(totalSeconds: number): string {
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function AcousticStage({
  status,
  isMuted,
  elapsedSeconds,
  errorMessage,
  getAudioLevels,
  onStartVoice,
  onStopVoice,
  onToggleMute,
  onSwitchToText,
}: AcousticStageProps) {
  const ringOuterRef = useRef<SVGCircleElement | null>(null);
  const ringInnerRef = useRef<SVGCircleElement | null>(null);
  const barsRef = useRef<(SVGRectElement | null)[]>([]);

  const isLive = status === 'listening' || status === 'speaking';
  const isConnecting = status === 'connecting';

  useEffect(() => {
    let rafId = 0;
    let smoothedLevel = 0;

    const renderFrame = (time: number) => {
      const { mic, speaker } = getAudioLevels();
      const targetLevel =
        status === 'speaking'
          ? Math.max(speaker, 0.14)
          : status === 'listening'
          ? Math.max(mic, 0.04)
          : 0;

      smoothedLevel = smoothedLevel * 0.78 + targetLevel * 0.22;

      if (ringOuterRef.current) {
        const scale = 1 + smoothedLevel * 0.16;
        ringOuterRef.current.style.transform = `scale(${scale.toFixed(3)})`;
        ringOuterRef.current.style.opacity = isLive
          ? (0.3 + smoothedLevel * 0.5).toFixed(2)
          : '0.22';
      }

      if (ringInnerRef.current) {
        const scale = 1 + smoothedLevel * 0.08;
        ringInnerRef.current.style.transform = `scale(${scale.toFixed(3)})`;
      }

      const barCount = barsRef.current.length;
      for (let i = 0; i < barCount; i++) {
        const bar = barsRef.current[i];
        if (!bar) continue;
        const phase = time * 0.005 + i * 0.65;
        const wave = 0.45 + 0.55 * Math.sin(phase);
        const activeHeight = isLive
          ? 8 + smoothedLevel * 38 * wave
          : isConnecting
          ? 10 + 6 * Math.sin(phase)
          : 6;
        const y = 32 - activeHeight / 2;
        bar.setAttribute('height', activeHeight.toFixed(1));
        bar.setAttribute('y', y.toFixed(1));
      }

      rafId = window.requestAnimationFrame(renderFrame);
    };

    rafId = window.requestAnimationFrame(renderFrame);
    return () => window.cancelAnimationFrame(rafId);
  }, [getAudioLevels, isConnecting, isLive, status]);

  const statusDescriptor = (() => {
    switch (status) {
      case 'connecting':
        return {
          icon: <Loader2 className="w-4 h-4 animate-spin text-sky-400" />,
          label: 'Connecting audio session...',
          toneClass: 'text-sky-300',
        };
      case 'speaking':
        return {
          icon: <Volume2 className="w-4 h-4 text-sky-400" />,
          label: 'Mentor speaking · speak anytime to interrupt',
          toneClass: 'text-sky-300',
        };
      case 'listening':
        return isMuted
          ? {
              icon: <MicOff className="w-4 h-4 text-amber-400" />,
              label: 'Microphone muted',
              toneClass: 'text-amber-300',
            }
          : {
              icon: <Radio className="w-4 h-4 text-emerald-400" />,
              label: 'Listening · speak naturally',
              toneClass: 'text-emerald-300',
            };
      case 'error':
        return {
          icon: <AlertCircle className="w-4 h-4 text-red-400" />,
          label: 'Voice connection unavailable',
          toneClass: 'text-red-300',
        };
      default:
        return {
          icon: <Mic className="w-4 h-4 text-slate-400" />,
          label: 'Ready for real-time voice mentorship',
          toneClass: 'text-slate-300',
        };
    }
  })();

  const ringStroke =
    status === 'speaking'
      ? '#38bdf8'
      : status === 'listening'
      ? isMuted
        ? '#f59e0b'
        : '#10b981'
      : status === 'error'
      ? '#ef4444'
      : '#64748b';

  return (
    <div className="flex flex-col items-center py-6 px-4 text-center">
      <div className="relative flex items-center justify-center w-40 h-40 mb-4">
        <svg
          viewBox="0 0 180 180"
          className="w-full h-full overflow-visible"
          aria-hidden="true"
        >
          <circle
            ref={ringOuterRef}
            cx="90"
            cy="90"
            r="78"
            fill="none"
            stroke={ringStroke}
            strokeWidth="1.5"
            style={{
              transformOrigin: '90px 90px',
              transition: 'stroke 180ms ease',
            }}
          />
          <circle
            ref={ringInnerRef}
            cx="90"
            cy="90"
            r="60"
            fill={isLive ? '#161f31' : '#0f172a'}
            stroke="rgba(148, 163, 184, 0.24)"
            strokeWidth="1"
            style={{ transformOrigin: '90px 90px' }}
          />
        </svg>

        <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
          <svg width="88" height="64" viewBox="0 0 88 64" aria-hidden="true">
            {Array.from({ length: 11 }).map((_, idx) => (
              <rect
                key={idx}
                ref={(el) => {
                  barsRef.current[idx] = el;
                }}
                x={6 + idx * 7}
                y={29}
                width="3.5"
                height="6"
                rx="1.75"
                fill={ringStroke}
                opacity={isLive || isConnecting ? 0.92 : 0.45}
              />
            ))}
          </svg>
        </div>
      </div>

      <div
        aria-live="polite"
        className="flex items-center justify-center gap-2 mb-5 min-h-[24px]"
      >
        {statusDescriptor.icon}
        <span className={`text-sm font-medium ${statusDescriptor.toneClass}`}>
          {statusDescriptor.label}
        </span>
        {isLive && (
          <>
            <span className="text-slate-600" aria-hidden="true">
              ·
            </span>
            <span className="font-mono text-xs text-slate-300 tabular-nums">
              {formatDuration(elapsedSeconds)}
            </span>
          </>
        )}
      </div>

      {errorMessage && (
        <div
          role="alert"
          className="w-full mb-5 rounded-lg border border-red-500/30 bg-red-950/40 px-4 py-3 text-left text-sm text-red-200"
        >
          <p className="font-medium mb-1.5">{errorMessage}</p>
          <button
            type="button"
            onClick={onSwitchToText}
            className="text-xs font-semibold text-red-100 underline underline-offset-2 hover:text-white cursor-pointer"
          >
            Continue in Text Chat Fallback
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-center gap-3 w-full">
        {!isLive && !isConnecting ? (
          <button
            type="button"
            onClick={onStartVoice}
            className="inline-flex items-center justify-center gap-2.5 min-h-[48px] px-7 py-3 rounded-lg bg-sky-500 text-slate-950 text-sm font-semibold hover:bg-sky-400 active:scale-[0.99] transition-all whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300"
          >
            <Mic className="w-4 h-4" />
            Start Voice
          </button>
        ) : (
          <>
            <button
              type="button"
              onClick={onStopVoice}
              className="inline-flex items-center justify-center gap-2.5 min-h-[48px] px-6 py-3 rounded-lg bg-red-600 text-white text-sm font-semibold hover:bg-red-500 active:scale-[0.99] transition-all whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-400"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
              Stop Voice
            </button>

            <button
              type="button"
              onClick={onToggleMute}
              disabled={isConnecting}
              className={`inline-flex items-center justify-center gap-2 min-h-[48px] px-4 py-3 rounded-lg border text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400 ${
                isMuted
                  ? 'border-amber-500/40 bg-amber-950/50 text-amber-200 hover:bg-amber-950/70'
                  : 'border-slate-700 bg-[#161f31] text-slate-200 hover:bg-slate-800'
              }`}
            >
              {isMuted ? (
                <>
                  <MicOff className="w-4 h-4" />
                  Unmute
                </>
              ) : (
                <>
                  <Mic className="w-4 h-4" />
                  Mute
                </>
              )}
            </button>
          </>
        )}
      </div>

      <p role="note" className="mt-5 max-w-sm text-xs text-slate-400 leading-relaxed">
        Live voice goes straight to Google and cannot be masked first. Do not say
        passwords, API keys, or Social Security numbers. Typed messages are
        masked, but some secrets can be missed.
      </p>
    </div>
  );
}
