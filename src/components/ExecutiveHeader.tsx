import { RotateCcw } from 'lucide-react';
import { FOCUS_AREAS, type FocusAreaId } from '../types/mentor.ts';

const TOP_NAV_FOCUS_IDS: FocusAreaId[] = [
  'general',
  'alert-triage',
  'incident-response',
  'threat-actors',
];

interface ExecutiveHeaderProps {
  focusArea: FocusAreaId;
  isFocusLocked: boolean;
  onSelectFocus: (id: FocusAreaId) => void;
  onRequestNewSession: () => void;
}

export function ExecutiveHeader({
  focusArea,
  isFocusLocked,
  onSelectFocus,
  onRequestNewSession,
}: ExecutiveHeaderProps) {
  return (
    <header className="relative z-10 border-b border-slate-800/90 bg-[#0b1120]/90 backdrop-blur-md">
      <div className="max-w-[1440px] mx-auto px-6 h-16 flex items-center justify-between gap-8">
        <a
          href="/"
          onClick={(e) => {
            e.preventDefault();
            if (!isFocusLocked) {
              onSelectFocus('general');
            }
          }}
          className="font-display text-lg font-bold tracking-tight text-slate-50 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-sky-400 rounded-sm"
        >
          Sentinel Mentor
        </a>

        <nav
          aria-label="Practice focus areas"
          className="hidden md:flex items-center gap-6 text-sm font-medium"
        >
          {TOP_NAV_FOCUS_IDS.map((id) => {
            const item = FOCUS_AREAS.find((area) => area.id === id)!;
            const active = focusArea === id;
            return (
              <button
                key={id}
                type="button"
                disabled={isFocusLocked}
                onClick={() => onSelectFocus(id)}
                className={`py-1.5 transition-colors whitespace-nowrap shrink-0 border-b-2 cursor-pointer disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-sky-400 ${
                  active
                    ? 'text-slate-50 border-sky-400'
                    : 'text-slate-400 border-transparent hover:text-slate-200'
                }`}
              >
                {item.shortLabel}
              </button>
            );
          })}
        </nav>

        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={onRequestNewSession}
            className="inline-flex items-center gap-2 min-h-[40px] px-4 py-2 text-xs font-semibold text-slate-950 bg-slate-100 rounded-lg hover:bg-white transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            New Session
          </button>
        </div>
      </div>
    </header>
  );
}
