import { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  RefreshCw,
  Trash2,
  XCircle,
} from 'lucide-react';
import type {
  ConversationMessage,
  HealthWithMetrics,
  LiveSessionStatus,
  SystemEventEntry,
} from '../types/mentor.ts';

interface SystemDiagnosticsPanelProps {
  health: HealthWithMetrics | undefined;
  isHealthLoading: boolean;
  isHealthFetching: boolean;
  healthError: Error | null;
  onRefreshHealth: () => void;
  liveStatus: LiveSessionStatus;
  messages: ConversationMessage[];
  lastChatLatencyMs: number | null;
  eventLog: SystemEventEntry[];
  onClearEventLog: () => void;
}

export function SystemDiagnosticsPanel({
  health,
  isHealthLoading,
  isHealthFetching,
  healthError,
  onRefreshHealth,
  liveStatus,
  messages,
  lastChatLatencyMs,
  eventLog,
  onClearEventLog,
}: SystemDiagnosticsPanelProps) {
  const [isEventsExpanded, setIsEventsExpanded] = useState(false);

  const voiceTurns = messages.filter((m) => m.modality === 'voice').length;
  const textTurns = messages.filter((m) => m.modality === 'text').length;

  const healthReadout = (() => {
    if (isHealthLoading) {
      return {
        icon: <RefreshCw className="w-3.5 h-3.5 animate-spin text-sky-400" />,
        text: 'Checking backend...',
        color: 'text-sky-300',
      };
    }
    if (healthError) {
      return {
        icon: <XCircle className="w-3.5 h-3.5 text-red-400" />,
        text: 'Backend unreachable',
        color: 'text-red-300',
      };
    }
    if (health && !health.configured) {
      return {
        icon: <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />,
        text: 'API key missing',
        color: 'text-amber-300',
      };
    }
    return {
      icon: <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />,
      text: 'API key set (not tested)',
      color: 'text-emerald-300',
    };
  })();

  return (
    <div className="bg-[#111827]/95 border border-slate-800/90 rounded-xl p-5 space-y-4">
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-2 min-w-0">
          <Activity className="w-4 h-4 text-sky-400 shrink-0" />
          <h2 className="font-display text-sm font-semibold text-slate-100 truncate">
            Live System Telemetry
          </h2>
        </div>

        <button
          type="button"
          onClick={onRefreshHealth}
          disabled={isHealthFetching}
          aria-label="Refresh backend health check"
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-slate-700/80 bg-[#0b1120] text-xs font-medium text-slate-300 hover:text-white hover:border-slate-600 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400"
        >
          <RefreshCw
            className={`w-3 h-3 ${isHealthFetching ? 'animate-spin' : ''}`}
          />
          Check
        </button>
      </div>

      {/* Real derived metrics grid */}
      <div className="grid grid-cols-2 gap-3 border-t border-slate-800/80 pt-3.5 text-xs">
        <div className="space-y-1">
          <div className="text-slate-400">Backend & Key</div>
          <div className={`flex items-center gap-1.5 font-medium ${healthReadout.color}`}>
            {healthReadout.icon}
            <span className="truncate">{healthReadout.text}</span>
          </div>
          {health && (
            <div className="font-mono text-[11px] text-slate-400 tabular-nums">
              {health.latencyMs} ms · {health.checkedAt}
            </div>
          )}
        </div>

        <div className="space-y-1">
          <div className="text-slate-400">Session Activity</div>
          <div className="font-medium text-slate-100 tabular-nums">
            {messages.length} {messages.length === 1 ? 'turn' : 'turns'}
          </div>
          <div className="font-mono text-[11px] text-slate-400 tabular-nums">
            {voiceTurns} voice · {textTurns} text
            {lastChatLatencyMs !== null ? ` · ${lastChatLatencyMs} ms` : ''}
          </div>
        </div>
      </div>

      {/* Real-time Event Stream Inspector */}
      <div className="border-t border-slate-800/80 pt-3">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setIsEventsExpanded((prev) => !prev)}
            aria-expanded={isEventsExpanded}
            className="inline-flex items-center gap-2 text-xs font-medium text-slate-300 hover:text-white transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400"
          >
            {isEventsExpanded ? (
              <ChevronUp className="w-3.5 h-3.5 text-slate-400" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
            )}
            <span>Event Stream</span>
            <span className="text-slate-600" aria-hidden="true">
              ·
            </span>
            <span className="font-mono text-slate-400 tabular-nums">
              {eventLog.length}
            </span>
            <span className="text-slate-600" aria-hidden="true">
              ·
            </span>
            <span className="font-mono text-slate-400">
              WS {liveStatus}
            </span>
          </button>

          {isEventsExpanded && eventLog.length > 0 && (
            <button
              type="button"
              onClick={onClearEventLog}
              className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-slate-200 cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
              Clear
            </button>
          )}
        </div>

        {isEventsExpanded && (
          <div className="mt-3 max-h-40 overflow-y-auto space-y-2 pr-1">
            {eventLog.length === 0 ? (
              <p className="text-xs text-slate-500">
                No operational events recorded yet.
              </p>
            ) : (
              eventLog.map((evt) => {
                const severityColor =
                  evt.severity === 'error'
                    ? 'text-red-300'
                    : evt.severity === 'warning'
                    ? 'text-amber-300'
                    : evt.severity === 'success'
                    ? 'text-emerald-300'
                    : 'text-slate-300';

                return (
                  <div
                    key={evt.id}
                    className="rounded-md bg-[#0b1120] border border-slate-800/80 px-3 py-2 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2 mb-0.5">
                      <span className={`font-medium truncate ${severityColor}`}>
                        {evt.summary}
                      </span>
                      <span className="font-mono text-[11px] text-slate-500 tabular-nums shrink-0">
                        {evt.timestamp}
                      </span>
                    </div>
                    {(evt.detail || evt.durationMs !== undefined) && (
                      <div className="font-mono text-[11px] text-slate-400 truncate tabular-nums">
                        {evt.detail}
                        {evt.detail && evt.durationMs !== undefined ? ' · ' : ''}
                        {evt.durationMs !== undefined ? `${evt.durationMs} ms` : ''}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>
    </div>
  );
}
