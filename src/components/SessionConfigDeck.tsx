import { Sparkles } from 'lucide-react';
import {
  FOCUS_AREAS,
  VOICE_OPTIONS,
  type FocusAreaId,
  type InteractionMode,
  type VoiceName,
} from '../types/mentor.ts';

interface SessionConfigDeckProps {
  mode: InteractionMode;
  focusArea: FocusAreaId;
  voice: VoiceName;
  isVoiceConnected: boolean;
  isChallengeDisabled: boolean;
  onFocusChange: (id: FocusAreaId) => void;
  onVoiceChange: (voice: VoiceName) => void;
  onRequestChallenge: () => void;
}

export function SessionConfigDeck({
  mode,
  focusArea,
  voice,
  isVoiceConnected,
  isChallengeDisabled,
  onFocusChange,
  onVoiceChange,
  onRequestChallenge,
}: SessionConfigDeckProps) {
  const activeFocus =
    FOCUS_AREAS.find((area) => area.id === focusArea) ?? FOCUS_AREAS[0];

  return (
    <div className="border-t border-slate-800/90 pt-5 space-y-4">
      <div className="space-y-1.5">
        <label
          htmlFor="focus-area-select"
          className="block text-xs font-semibold text-slate-300"
        >
          Focus Area
        </label>
        <select
          id="focus-area-select"
          value={focusArea}
          disabled={isVoiceConnected}
          onChange={(e) => onFocusChange(e.target.value as FocusAreaId)}
          className="w-full rounded-lg border border-slate-700/80 bg-[#0b1120] px-3 py-2.5 text-sm text-slate-100 focus:outline-none focus:border-sky-400 disabled:opacity-60 disabled:cursor-not-allowed"
        >
          {FOCUS_AREAS.map((area) => (
            <option key={area.id} value={area.id}>
              {area.label}
            </option>
          ))}
        </select>
        <p className="text-xs text-slate-400 leading-snug">
          {activeFocus.description}
        </p>
      </div>

      {mode === 'voice' && (
        <div className="space-y-1.5">
          <label
            htmlFor="mentor-voice-select"
            className="block text-xs font-semibold text-slate-300"
          >
            Mentor Voice
          </label>
          <select
            id="mentor-voice-select"
            value={voice}
            disabled={isVoiceConnected}
            onChange={(e) => onVoiceChange(e.target.value as VoiceName)}
            className="w-full rounded-lg border border-slate-700/80 bg-[#0b1120] px-3 py-2.5 text-sm text-slate-100 focus:outline-none focus:border-sky-400 disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {VOICE_OPTIONS.map((v) => (
              <option key={v.id} value={v.id}>
                {v.label} — {v.tone}
              </option>
            ))}
          </select>
        </div>
      )}

      <div className="border-t border-slate-800/80 pt-4 flex items-center justify-between gap-4">
        <span className="text-xs text-slate-400">
          Ask the mentor for a live triage or defense drill
        </span>
        <button
          type="button"
          onClick={onRequestChallenge}
          disabled={isChallengeDisabled}
          className="inline-flex items-center gap-1.5 min-h-[40px] px-4 py-2 rounded-lg border border-slate-700 bg-[#161f31] text-xs font-semibold text-slate-100 hover:bg-slate-800 hover:border-slate-600 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400"
        >
          <Sparkles className="w-3.5 h-3.5 text-sky-400" />
          Challenge Me
        </button>
      </div>
    </div>
  );
}
