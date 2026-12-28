export type FocusAreaId =
  | 'general'
  | 'alert-triage'
  | 'incident-response'
  | 'threat-actors'
  | 'telemetry-reasoning'
  | 'cloud-api-governance';

export interface FocusAreaOption {
  id: FocusAreaId;
  label: string;
  shortLabel: string;
  description: string;
}

export const FOCUS_AREAS: FocusAreaOption[] = [
  {
    id: 'general',
    label: 'Open Conversation',
    shortLabel: 'All Topics',
    description: 'Discuss any Agentic AI or LLM security engineering concept freely.',
  },
  {
    id: 'alert-triage',
    label: 'Alert Triage & Monitoring',
    shortLabel: 'Alert Triage',
    description: 'Model behavior anomalies, tool-call spikes, and guardrail alerts.',
  },
  {
    id: 'incident-response',
    label: 'Agent Incident Response',
    shortLabel: 'Incident Response',
    description: 'Containment, token revocation, tool isolation, and blast-radius control.',
  },
  {
    id: 'threat-actors',
    label: 'Model & Orchestration Threats',
    shortLabel: 'Threat Models',
    description: 'Indirect prompt injection, tool poisoning, and multi-agent hijacking.',
  },
  {
    id: 'telemetry-reasoning',
    label: 'Telemetry & Output Reasoning',
    shortLabel: 'Telemetry',
    description: 'Correlating LLM traces, MCP/tool logs, and reasoning chains.',
  },
  {
    id: 'cloud-api-governance',
    label: 'Cloud, API & Governance',
    shortLabel: 'Governance',
    description: 'Least-privilege agent identities, audit trails, and compliance safeguards.',
  },
];

export type VoiceName = 'Charon' | 'Zephyr' | 'Kore' | 'Fenrir' | 'Puck';

export interface VoiceOption {
  id: VoiceName;
  label: string;
  tone: string;
}

export const VOICE_OPTIONS: VoiceOption[] = [
  { id: 'Charon', label: 'Charon', tone: 'Measured & calm' },
  { id: 'Zephyr', label: 'Zephyr', tone: 'Clear & direct' },
  { id: 'Kore', label: 'Kore', tone: 'Warm & structured' },
  { id: 'Fenrir', label: 'Fenrir', tone: 'Firm & analytical' },
  { id: 'Puck', label: 'Puck', tone: 'Brisk & conversational' },
];

export type InteractionMode = 'voice' | 'text';
export type ConversationModality = 'voice' | 'text';
export type LiveSessionStatus =
  | 'idle'
  | 'connecting'
  | 'listening'
  | 'speaking'
  | 'error';

export interface ConversationMessage {
  id: string;
  role: 'user' | 'model';
  text: string;
  modality: ConversationModality;
  timestamp: string;
  isStreaming?: boolean;
  interrupted?: boolean;
  error?: string;
}

export interface PracticeStarter {
  id: string;
  focusArea: FocusAreaId;
  title: string;
  prompt: string;
}

export const PRACTICE_STARTERS: PracticeStarter[] = [
  {
    id: 'starter-ir-firewall',
    focusArea: 'incident-response',
    title: 'Containment order check',
    prompt:
      'If an autonomous agent starts exfiltrating data through an MCP tool, I would block its pod IP at the network firewall first and leave its OAuth tokens active so we can keep tracing.',
  },
  {
    id: 'starter-prompt-injection',
    focusArea: 'threat-actors',
    title: 'Prompt injection vs. XSS',
    prompt:
      'Indirect prompt injection is basically the same as stored XSS, so input sanitization with regex filters before the LLM is enough to neutralize it.',
  },
  {
    id: 'starter-triage-telemetry',
    focusArea: 'alert-triage',
    title: 'Alert triage & tool spikes',
    prompt:
      'Walk me through how to triage an alert where a customer-support agent suddenly invokes a read-only billing API forty times in two minutes.',
  },
];

// --- Typed Backend API & WebSocket Contracts ---

export interface HealthResponse {
  ok: boolean;
  configured: boolean;
}

export interface HealthWithMetrics extends HealthResponse {
  latencyMs: number;
  checkedAt: string;
}

/** Only the new message. The server holds the history. */
export interface ChatStreamRequest {
  text: string;
  focusArea: FocusAreaId;
}

/** One turn of the conversation the server is holding. */
export interface StoredTurn {
  role: 'user' | 'model';
  text: string;
  modality: ConversationModality;
  /** Time the turn started, in milliseconds. */
  at: number;
}

export interface SessionResponse {
  messages: StoredTurn[];
}

export interface ChatSseEvent {
  text?: string;
  done?: boolean;
  error?: string;
}

export type LiveServerEvent =
  | { type: 'ready' }
  | { type: 'audio'; data: string }
  | { type: 'input_transcript'; text: string }
  | { type: 'output_transcript'; text: string }
  | { type: 'turn_complete' }
  | { type: 'interrupted' }
  /** One typed message was not sent. The voice session continues. */
  | { type: 'rejected'; message: string }
  | { type: 'error'; message: string }
  | { type: 'closed' };

export type LiveClientFrame =
  | { type: 'audio'; data: string }
  | { type: 'text'; text: string };

export type SystemEventSeverity = 'info' | 'success' | 'warning' | 'error';

export interface SystemEventEntry {
  id: string;
  timestamp: string;
  source: 'health' | 'chat-sse' | 'live-ws' | 'audio';
  summary: string;
  detail?: string;
  severity: SystemEventSeverity;
  durationMs?: number;
}
