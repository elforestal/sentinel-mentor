/**
 * Control 2: LIMITS (A1.1). Helpers that apply the numbers in policy.ts.
 */

/**
 * Allows up to `limit` units per window, then refuses until the window ends.
 * Fixed windows are simple, but a caller can use up to twice the limit across
 * the moment one window ends and the next begins.
 */
export class RateLimiter {
  private used = 0;
  private windowEndsAt = 0;

  private readonly limit: number;
  private readonly windowMs: number;

  constructor(limit: number, windowMs: number) {
    this.limit = limit;
    this.windowMs = windowMs;
  }

  tryUse(units = 1): boolean {
    const now = performance.now();
    if (now >= this.windowEndsAt) {
      this.used = 0;
      this.windowEndsAt = now + this.windowMs;
    }
    this.used += units;
    return this.used <= this.limit;
  }
}

/**
 * Keeps the newest turns that fit both limits. Trimming, rather than refusing,
 * lets a long conversation continue.
 */
export function keepRecentHistory<T extends { text: string }>(
  messages: T[],
  maxMessages: number,
  maxChars: number
): T[] {
  let chars = 0;
  let start = messages.length;
  while (start > 0 && messages.length - start < maxMessages) {
    chars += messages[start - 1].text.length;
    if (chars > maxChars) break;
    start -= 1;
  }
  return messages.slice(start);
}
