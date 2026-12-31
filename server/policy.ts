/**
 * The one place for limits and allowlists. Both the HTTP routes and the
 * WebSocket path must read their rules from here.
 */
import { FOCUS_AREAS, type FocusAreaId } from './mentorPrompt.ts';

/** The server only ever binds to this address. */
export const BIND_ADDRESS = '127.0.0.1';

/**
 * Control 3: DEV PORT (CC6.6). A Vite development route that opens files in
 * your editor. Blocked by prefix, because Vite also answers names such as
 * "/__open-in-editor.x".
 */
export const BLOCKED_ROUTE_PREFIX = '/__open-in-editor';

/** Names a browser on this computer may use to reach the app. */
const ALLOWED_HOSTNAMES = ['localhost', '127.0.0.1'];

const ALLOWED_VOICES = new Set(['Zephyr', 'Charon', 'Kore', 'Fenrir', 'Puck']);
export const DEFAULT_VOICE = 'Charon';

const ALLOWED_FOCUS_AREAS = new Set<string>(FOCUS_AREAS.map((area) => area.id));
export const DEFAULT_FOCUS_AREA: FocusAreaId = 'general';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const KB = 1024;

/** Control 2: LIMITS (A1.1). Counts apply to the whole server, not per user. */
export const LIMITS = {
  /** Newest typed message, on both the HTTP and voice paths. */
  textChars: 4_000,

  // Conversations held in server memory (Control 4)
  sessionCount: 20,
  sessionStartsPerMinute: 30,
  /** An unused conversation is deleted after this long. */
  sessionIdleMs: 120 * MINUTE,

  // Text chat
  httpBodyBytes: 128 * KB,
  /** Only the most recent history is kept and sent. Older turns are dropped. */
  historyMessages: 100,
  historyChars: 100_000,
  chatRequestsPerMinute: 20,
  chatConcurrent: 3,
  chatMaxMs: 1 * MINUTE,

  // Voice sessions
  liveConcurrent: 2,
  liveStartsPerMinute: 10,
  liveSetupMs: 15 * SECOND,
  liveSessionMs: 30 * MINUTE,
  /** Time with no speech, typing, or mentor output. Silent audio is not activity. */
  liveIdleMs: 5 * MINUTE,
  liveTextPerMinute: 20,

  // Voice messages. The browser normally sends 125 frames a second of 370
  // bytes (46 KB). Its fallback recorder sends 4 a second of about 11 KB. The
  // 10 second totals leave room for a paused tab to catch up.
  wsMaxPayloadBytes: 32 * KB,
  liveFramesPer10s: 2_000,
  liveBytesPer10s: 900_000,

  // Audit and response (Control 6)
  /** A session is closed at this many violations within the window. */
  violationsBeforeClose: 10,
  violationWindowMs: 10 * MINUTE,
  /** Lines a minute for one kind of blocked request. The rest are counted. */
  auditRepeatsPerMinute: 60,
};

export type Limits = typeof LIMITS;

/** Exact match only, so "localhost.evil.example" and "localhost:9999" fail. */
export function isAllowedHost(host: string | undefined, port: number): boolean {
  if (!host) return false;
  const value = host.toLowerCase();
  return ALLOWED_HOSTNAMES.some(
    (name) => value === `${name}:${port}` || (port === 80 && value === name)
  );
}

export function isAllowedOrigin(origin: string | undefined, port: number): boolean {
  const scheme = 'http://';
  return (
    origin !== undefined &&
    origin.startsWith(scheme) &&
    isAllowedHost(origin.slice(scheme.length), port)
  );
}

export function isAllowedFocusArea(value: string): value is FocusAreaId {
  return ALLOWED_FOCUS_AREAS.has(value);
}

export function isAllowedVoice(value: string): boolean {
  return ALLOWED_VOICES.has(value);
}
