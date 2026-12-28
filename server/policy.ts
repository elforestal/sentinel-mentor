/**
 * The one place for limits and allowlists. Both the HTTP routes and the
 * WebSocket path must read their rules from here.
 */
import { FOCUS_AREAS, type FocusAreaId } from './mentorPrompt.ts';

/** The server only ever binds to this address. */
export const BIND_ADDRESS = '127.0.0.1';

/** Names a browser on this computer may use to reach the app. */
const ALLOWED_HOSTNAMES = ['localhost', '127.0.0.1'];

const ALLOWED_VOICES = new Set(['Zephyr', 'Charon', 'Kore', 'Fenrir', 'Puck']);
export const DEFAULT_VOICE = 'Charon';

const ALLOWED_FOCUS_AREAS = new Set<string>(FOCUS_AREAS.map((area) => area.id));
export const DEFAULT_FOCUS_AREA: FocusAreaId = 'general';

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
