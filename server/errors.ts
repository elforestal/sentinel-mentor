/**
 * Control 5: DATA PROTECTION (C1.1). Turns errors into fixed messages. Text
 * from Google, Node, or Express never reaches the browser.
 */
import type { ErrorRequestHandler } from 'express';

export const NO_API_KEY =
  'The server has no Gemini API key. Add one as the README describes, then restart the server.';

const GEMINI_MESSAGES = {
  quota: 'The mentor has reached its usage limit for now. Please try again later.',
  key: 'The mentor could not sign in to Gemini. Check the API key on the server.',
  busy: 'The mentor is busy right now. Please try again in a moment.',
  other: 'The mentor could not reply. Please try again.',
};

export const GEMINI_BUSY = GEMINI_MESSAGES.busy;

export type GeminiProblem = keyof typeof GEMINI_MESSAGES;

/** Reads the whole error, because Google puts its codes outside the message. */
export function classifyGeminiError(err: unknown): GeminiProblem {
  const { status, message } = (err ?? {}) as { status?: unknown; message?: unknown };
  const raw = typeof message === 'string' ? message : String(err);

  if (status === 429 || /RESOURCE_EXHAUSTED|\b429\b|quota/i.test(raw)) return 'quota';
  if (
    status === 401 ||
    status === 403 ||
    /API_KEY_INVALID|API key not valid|PERMISSION_DENIED|UNAUTHENTICATED|\b40[13]\b/i.test(raw)
  ) {
    return 'key';
  }
  if (status === 503 || /UNAVAILABLE|\b503\b|high demand|overloaded/i.test(raw)) {
    return 'busy';
  }
  return 'other';
}

/** The message for the browser. The console gets the category and status only. */
export function describeGeminiError(err: unknown): string {
  const problem = classifyGeminiError(err);
  const status = (err as { status?: unknown } | null)?.status;
  console.warn(
    `Gemini request failed: ${problem}${typeof status === 'number' ? ` (${status})` : ''}`
  );
  return GEMINI_MESSAGES[problem];
}

/**
 * Replaces Express's own error page, which can show a stack trace, and its
 * console output, which can quote what the user sent.
 */
export const hideErrorDetails: ErrorRequestHandler = (err, _req, res, next) => {
  if (res.headersSent) {
    next(err);
    return;
  }
  const status = Number(err?.status);
  if (status === 413) {
    res.status(413).json({ error: 'The request is too large.' });
  } else if (status >= 400 && status < 500) {
    res.status(status).json({ error: 'The request could not be read.' });
  } else {
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
};
