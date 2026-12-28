import { requestJson } from '../lib/apiClient.ts';
import type { SessionResponse } from '../types/mentor.ts';

let current: Promise<SessionResponse> | null = null;

function open(url: string): Promise<SessionResponse> {
  const opening = requestJson<SessionResponse>(url, { method: 'POST', body: {} }).then(
    ({ data }) => data
  );
  current = opening;
  // After a failure, let the next call try again.
  opening.catch(() => {
    if (current === opening) current = null;
  });
  return opening;
}

/**
 * The session ID stays in a cookie this code cannot read. The browser sends it
 * by itself.
 */
export const sessionService = {
  /** Starts or resumes the session once. Wait for this before chat or voice. */
  ready: (): Promise<SessionResponse> => current ?? open('/api/session'),

  /** Deletes the history held by the server and starts a new session. */
  reset: (): Promise<SessionResponse> => open('/api/session/reset'),
};
