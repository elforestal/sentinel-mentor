/**
 * Control 1: BOUNDARY (CC6.1, CC6.6).
 *
 * Refuses requests that did not come from this app's own pages. This stops
 * other websites and DNS rebinding. It does not stop programs on this
 * computer, which can send any header they like.
 */
import type { IncomingMessage } from 'http';
import type { RequestHandler } from 'express';
import type { VerifyClientCallbackAsync } from 'ws';
import type { FocusAreaId } from './mentorPrompt.ts';
import {
  DEFAULT_FOCUS_AREA,
  DEFAULT_VOICE,
  isAllowedFocusArea,
  isAllowedHost,
  isAllowedOrigin,
  isAllowedVoice,
} from './policy.ts';

const METHODS_WITHOUT_REQUIRED_ORIGIN = new Set(['GET', 'HEAD']);

type BoundaryReason = 'host_not_allowed' | 'origin_missing' | 'origin_not_allowed';

/** Told about every refusal, so it can be logged. */
type ReportBlocked<Reason> = (reason: Reason, req: IncomingMessage) => void;

/** Returns why a request must be refused, or null if it may continue. */
export function checkBoundary(
  req: IncomingMessage,
  originRequired: boolean
): BoundaryReason | null {
  // The port this connection really arrived on. The caller cannot fake it.
  const port = req.socket.localPort ?? 0;
  const { host, origin } = req.headers;

  if (!isAllowedHost(host, port)) return 'host_not_allowed';
  if (origin === undefined) return originRequired ? 'origin_missing' : null;
  return isAllowedOrigin(origin, port) ? null : 'origin_not_allowed';
}

/**
 * Browsers leave Origin off ordinary page loads and same-site GETs, so a
 * missing Origin is refused only for other methods. A wrong one always is.
 */
export function httpBoundary(report: ReportBlocked<BoundaryReason>): RequestHandler {
  return (req, res, next) => {
    const originRequired = !METHODS_WITHOUT_REQUIRED_ORIGIN.has(req.method);
    const reason = checkBoundary(req, originRequired);
    if (reason) {
      report(reason, req);
      res.status(403).json({ error: 'Request blocked.', reason });
      return;
    }
    next();
  };
}

export interface LiveParams {
  voiceName: string;
  focusArea: FocusAreaId;
  autoGreet: boolean;
}

/**
 * Reads the voice settings from the WebSocket URL. Returns null if the focus
 * area is not on the allowlist. The Host header is never used to build the URL.
 */
export function parseLiveParams(requestUrl: string | undefined): LiveParams | null {
  const query = (requestUrl ?? '').split('?').slice(1).join('?');
  const params = new URLSearchParams(query);

  const focusArea = params.get('focusArea') || DEFAULT_FOCUS_AREA;
  if (!isAllowedFocusArea(focusArea)) return null;

  const voice = params.get('voice') || DEFAULT_VOICE;
  return {
    voiceName: isAllowedVoice(voice) ? voice : DEFAULT_VOICE,
    focusArea,
    autoGreet: params.get('greet') !== '0',
  };
}

/** Runs before the WebSocket is accepted, so a refused caller never connects. */
export function verifyLiveClient(
  report: ReportBlocked<BoundaryReason | 'focus_area_not_allowed'>
): VerifyClientCallbackAsync {
  return ({ req }, done) => {
    const reason = checkBoundary(req, true);
    if (reason) {
      report(reason, req);
      done(false, 403, reason);
      return;
    }
    if (!parseLiveParams(req.url)) {
      report('focus_area_not_allowed', req);
      done(false, 400, 'focus_area_not_allowed');
      return;
    }
    done(true);
  };
}
