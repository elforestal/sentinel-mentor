/**
 * Control 6: AUDIT AND RESPONSE (CC7.2, CC7.3, CC7.4).
 *
 * Writes one JSON line per security event. Each line holds the hash of the line
 * before it, so changing, removing, or reordering earlier lines is detectable.
 *
 * Every value written comes from the EVENTS table, a random session reference,
 * a time, or a number. record() has no way to accept request text.
 */
import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { RateLimiter } from './limits.ts';

const MINUTE_MS = 60_000;
const FIRST_PREVIOUS_HASH = '0'.repeat(64);

export const AUDIT_LOG_FILE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../logs/audit.jsonl'
);

type Decision = 'started' | 'ended' | 'blocked' | 'limited' | 'masked' | 'incident';

/** Reason -> decision and control. CTRL numbers match docs/THREAT-MODEL.md. */
const EVENTS = {
  server_started: ['started', 'CTRL-6'],

  host_not_allowed: ['blocked', 'CTRL-1'],
  origin_missing: ['blocked', 'CTRL-1'],
  origin_not_allowed: ['blocked', 'CTRL-1'],
  focus_area_not_allowed: ['blocked', 'CTRL-1'],
  websocket_path_not_allowed: ['blocked', 'CTRL-1'],

  request_unreadable: ['blocked', 'CTRL-2'],
  request_too_large: ['limited', 'CTRL-2'],
  message_too_long: ['limited', 'CTRL-2'],
  chat_rate_limit: ['limited', 'CTRL-2'],
  chat_concurrent_limit: ['limited', 'CTRL-2'],
  chat_time_limit: ['limited', 'CTRL-2'],
  session_rate_limit: ['limited', 'CTRL-2'],
  voice_start_rate_limit: ['limited', 'CTRL-2'],
  voice_concurrent_limit: ['limited', 'CTRL-2'],
  voice_data_limit: ['limited', 'CTRL-2'],
  voice_message_too_large: ['limited', 'CTRL-2'],
  voice_text_rate_limit: ['limited', 'CTRL-2'],
  voice_setup_time_limit: ['limited', 'CTRL-2'],
  voice_idle_limit: ['limited', 'CTRL-2'],
  voice_session_time_limit: ['limited', 'CTRL-2'],

  route_blocked: ['blocked', 'CTRL-3'],

  session_invalid: ['blocked', 'CTRL-4'],
  session_started: ['started', 'CTRL-4'],
  session_reset: ['ended', 'CTRL-4'],
  session_expired: ['ended', 'CTRL-4'],
  session_evicted: ['ended', 'CTRL-4'],
  voice_started: ['started', 'CTRL-4'],
  voice_ended: ['ended', 'CTRL-4'],

  api_key_masked: ['masked', 'CTRL-5'],
  password_masked: ['masked', 'CTRL-5'],
  ssn_masked: ['masked', 'CTRL-5'],

  repeated_violations: ['incident', 'CTRL-6'],
  session_closed_by_response: ['ended', 'CTRL-6'],
  previous_log_damaged: ['incident', 'CTRL-6'],
} as const satisfies Record<string, readonly [Decision, string]>;

export type AuditReason = keyof typeof EVENTS;

/** Decisions a caller can trigger as often as they like. */
const REPEATABLE = new Set<Decision>(['blocked', 'limited', 'masked']);

export type VerifyResult =
  | { ok: true; entries: number; lastHash: string }
  | { ok: false; line: number; problem: string };

function hashOf(entry: object): string {
  return createHash('sha256').update(JSON.stringify(entry)).digest('hex');
}

/** Checks every line. `notedHash` must also appear, if one is given. */
export function verifyAuditLog(text: string, notedHash?: string): VerifyResult {
  const lines = text.split('\n');
  // A complete log ends with a line break, so the last piece must be empty.
  if (lines.pop() !== '') {
    return { ok: false, line: lines.length + 1, problem: 'the last line is incomplete' };
  }
  let previous = FIRST_PREVIOUS_HASH;
  let foundNoted = notedHash === undefined;

  for (const [index, line] of lines.entries()) {
    const fail = (problem: string) => ({ ok: false as const, line: index + 1, problem });
    let parsed: { seq?: unknown; prev?: unknown; hash?: unknown };
    try {
      parsed = JSON.parse(line);
    } catch {
      return fail('this line is not valid JSON');
    }
    const { hash, ...entry } = parsed ?? {};
    // Comparing the exact text also catches added spaces and repeated names.
    if (hash !== hashOf(entry) || JSON.stringify({ ...entry, hash }) !== line) {
      return fail('this line was changed');
    }
    if (entry.prev !== previous || entry.seq !== index + 1) {
      return fail('a line before this one was removed, added, or moved');
    }
    previous = hash as string;
    if (previous === notedHash) foundNoted = true;
  }
  if (!foundNoted) {
    return {
      ok: false,
      line: lines.length,
      problem: 'the hash you noted is missing, so lines were cut off or the log was rewritten',
    };
  }
  return { ok: true, entries: lines.length, lastHash: previous };
}

export class AuditLog {
  /** Once true, it stays true until the server restarts. */
  failed = false;
  /** Called once, when the log stops working. */
  onFailure: () => void = () => {};

  private readonly file: string;
  private readonly repeatsPerMinute: number;
  private entries = 0;
  private lastHash = FIRST_PREVIOUS_HASH;
  /** Expected file size. A difference means something else wrote to the log. */
  private size = 0;
  private readonly repeats = new Map<
    AuditReason,
    { limiter: RateLimiter; skipped: number }
  >();

  /** Continues an existing log. Throws if the log cannot be read. */
  constructor(file: string, repeatsPerMinute: number) {
    this.file = file;
    this.repeatsPerMinute = repeatsPerMinute;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (!fs.existsSync(file)) return;

    const text = fs.readFileSync(file, 'utf8');
    const result = verifyAuditLog(text);
    if (result.ok) {
      this.entries = result.entries;
      this.lastHash = result.lastHash;
      this.size = Buffer.byteLength(text);
      return;
    }
    // Keep the damaged file as evidence and start a new chain.
    const kept = file.replace(/(\.\w+)?$/, `-damaged-${Date.now()}$1`);
    fs.renameSync(file, kept);
    console.error(`Audit log damaged at line ${result.line}. It was kept as ${kept}`);
    this.record('previous_log_damaged');
  }

  /** Call before accepting work. Notices a missing, changed, or read-only log. */
  isAvailable(): boolean {
    if (this.failed) return false;
    try {
      this.checkFile();
      return true;
    } catch (err) {
      this.fail(err);
      return false;
    }
  }

  /** `session` is the random reference, never the ID in the cookie. */
  record(reason: AuditReason, session: string | null = null): void {
    if (REPEATABLE.has(EVENTS[reason][0]) && this.isRepeatedTooOften(reason)) return;
    this.write(reason, session);
  }

  private write(reason: AuditReason, session: string | null, skipped?: number) {
    if (this.failed) return;
    const [decision, control] = EVENTS[reason];
    const entry = {
      seq: this.entries + 1,
      time: new Date().toISOString(),
      session,
      decision,
      reason,
      control,
      ...(skipped ? { skipped } : {}),
      prev: this.lastHash,
    };
    const hash = hashOf(entry);
    const line = `${JSON.stringify({ ...entry, hash })}\n`;
    try {
      this.checkFile();
      fs.appendFileSync(this.file, line);
    } catch (err) {
      this.fail(err);
      return;
    }
    this.entries += 1;
    this.lastHash = hash;
    this.size += Buffer.byteLength(line);
  }

  /**
   * Stops someone from filling the disk with blocked requests. The extra ones
   * are counted, and the count is written as one line a minute later.
   */
  private isRepeatedTooOften(reason: AuditReason): boolean {
    let repeat = this.repeats.get(reason);
    if (!repeat) {
      repeat = {
        limiter: new RateLimiter(this.repeatsPerMinute, MINUTE_MS),
        skipped: 0,
      };
      this.repeats.set(reason, repeat);
    }
    if (repeat.limiter.tryUse()) return false;
    repeat.skipped += 1;
    if (repeat.skipped === 1) {
      setTimeout(() => this.writeSkipped(), MINUTE_MS).unref();
    }
    return true;
  }

  /** Writes the counts now. */
  writeSkipped() {
    for (const [reason, repeat] of this.repeats) {
      if (repeat.skipped > 0) this.write(reason, null, repeat.skipped);
      repeat.skipped = 0;
    }
  }

  private checkFile() {
    const size = fs.statSync(this.file, { throwIfNoEntry: false })?.size ?? 0;
    if (size !== this.size) {
      throw new Error('the log file was changed by something other than this server');
    }
    if (size > 0) fs.accessSync(this.file, fs.constants.W_OK);
  }

  private fail(err: unknown) {
    if (this.failed) return;
    this.failed = true;
    console.error(
      `Audit log failed: ${err instanceof Error ? err.message : err}. ` +
        'New requests are blocked until this is fixed and the server is restarted.'
    );
    this.onFailure();
  }
}
