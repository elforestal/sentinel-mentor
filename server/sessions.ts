/**
 * Control 4: SERVER-HELD HISTORY (CC6.1).
 *
 * The server keeps each conversation in memory and finds it by a random ID in
 * a cookie that page scripts cannot read. The browser never sends history, so
 * it cannot invent past mentor messages. Nothing is written to disk.
 */
import { randomBytes } from 'crypto';
import type { Response } from 'express';
import type { AuditLog } from './audit.ts';
import { RateLimiter, keepRecentHistory } from './limits.ts';
import { maskSensitiveText } from './masking.ts';
import type { Limits } from './policy.ts';

const COOKIE_NAME = 'sentinel_session';

export interface Turn {
  role: 'user' | 'model';
  text: string;
  modality: 'text' | 'voice';
  /** Time the turn started, in milliseconds. */
  at: number;
}

export type SessionEndReason =
  | 'session_reset'
  | 'session_expired'
  | 'session_evicted'
  | 'session_closed_by_response';

export class Conversation {
  /** For the audit log. Random and unrelated to the ID in the cookie. */
  readonly ref = randomBytes(4).toString('hex');
  /** Stops work that is still running when the session ends. */
  readonly onEnd = new Set<(reason: SessionEndReason) => void>();
  private turns: Turn[] = [];
  private readonly limits: Limits;
  private readonly violations: RateLimiter;

  constructor(limits: Limits) {
    this.limits = limits;
    this.violations = new RateLimiter(
      limits.violationsBeforeClose - 1,
      limits.violationWindowMs
    );
  }

  /** Counts one violation. Returns true when the session must be closed. */
  addViolation(): boolean {
    return !this.violations.tryUse();
  }

  /** Returns the stored turn, so a voice transcript can grow as it arrives. */
  add(role: Turn['role'], text: string, modality: Turn['modality']): Turn {
    const turn: Turn = { role, text, modality, at: Date.now() };
    this.turns = this.recent([...this.turns, turn]);
    return turn;
  }

  /**
   * Voice turns are masked here, not when stored, because a number can arrive
   * split across transcript pieces. Google already heard the audio. This only
   * avoids sending the same words again with later text chat.
   */
  history(): Turn[] {
    return this.recent(
      this.turns
        .filter((turn) => turn.text.trim().length > 0)
        .map((turn) =>
          turn.modality === 'voice'
            ? { ...turn, text: maskSensitiveText(turn.text) }
            : turn
        )
    );
  }

  /** The history plus a new user message that is not stored yet. */
  historyWith(newUserText: string): Pick<Turn, 'role' | 'text'>[] {
    return this.recent([...this.history(), { role: 'user', text: newUserText }]);
  }

  private recent<T extends { text: string }>(turns: T[]): T[] {
    return keepRecentHistory(
      turns,
      this.limits.historyMessages,
      this.limits.historyChars
    );
  }
}

/** Turns Gemini's transcript pieces into whole turns, as the page does. */
export class VoiceTranscript {
  private user: Turn | null = null;
  private mentor: Turn | null = null;
  private readonly conversation: Conversation;

  constructor(conversation: Conversation) {
    this.conversation = conversation;
  }

  userSaid(chunk: string) {
    if (this.user) this.user.text += chunk;
    else this.user = this.conversation.add('user', chunk.trimStart(), 'voice');
  }

  mentorSaid(chunk: string) {
    this.user = null;
    if (this.mentor) this.mentor.text += chunk;
    else this.mentor = this.conversation.add('model', chunk.trimStart(), 'voice');
  }

  userTyped(text: string) {
    this.endTurn();
    this.conversation.add('user', text, 'text');
  }

  mentorInterrupted() {
    this.mentor = null;
  }

  endTurn() {
    this.user = null;
    this.mentor = null;
  }
}

export class SessionStore {
  /** Ordered from least to most recently used. */
  private readonly sessions = new Map<
    string,
    { conversation: Conversation; expiry: NodeJS.Timeout }
  >();
  private readonly limits: Limits;
  private readonly audit: AuditLog;

  constructor(limits: Limits, audit: AuditLog) {
    this.limits = limits;
    this.audit = audit;
  }

  /** The ID is always made here. One supplied by the browser is never adopted. */
  create(res: Response): Conversation {
    const id = randomBytes(32).toString('base64url');
    const conversation = new Conversation(this.limits);
    this.keep(id, conversation);
    this.audit.record('session_started', conversation.ref);

    if (this.sessions.size > this.limits.sessionCount) {
      const [oldest] = this.sessions.keys();
      this.end(oldest, 'session_evicted');
    }

    // No "Secure" flag: this app uses plain HTTP on localhost only.
    res.cookie(COOKIE_NAME, id, { httpOnly: true, sameSite: 'strict', path: '/' });
    return conversation;
  }

  find(cookieHeader: string | undefined): Conversation | null {
    const id = readSessionId(cookieHeader);
    const session = id ? this.sessions.get(id) : undefined;
    if (!id || !session) return null;
    this.keep(id, session.conversation);
    return session.conversation;
  }

  remove(cookieHeader: string | undefined) {
    const id = readSessionId(cookieHeader);
    if (id) this.end(id, 'session_reset');
  }

  /** The response to repeated violations. */
  close(conversation: Conversation) {
    for (const [id, session] of this.sessions) {
      if (session.conversation === conversation) {
        this.end(id, 'session_closed_by_response');
      }
    }
  }

  /** Marks a session as just used and restarts its expiry time. */
  private keep(id: string, conversation: Conversation) {
    this.delete(id);
    const expiry = setTimeout(
      () => this.end(id, 'session_expired'),
      this.limits.sessionIdleMs
    );
    expiry.unref();
    this.sessions.set(id, { conversation, expiry });
  }

  private end(id: string, reason: SessionEndReason) {
    const conversation = this.sessions.get(id)?.conversation;
    if (!conversation) return;
    this.delete(id);
    this.audit.record(reason, conversation.ref);
    for (const stop of [...conversation.onEnd]) stop(reason);
  }

  private delete(id: string) {
    clearTimeout(this.sessions.get(id)?.expiry);
    this.sessions.delete(id);
  }
}

function readSessionId(cookieHeader: string | undefined): string | undefined {
  const prefix = `${COOKIE_NAME}=`;
  return cookieHeader
    ?.split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(prefix))
    ?.slice(prefix.length);
}
