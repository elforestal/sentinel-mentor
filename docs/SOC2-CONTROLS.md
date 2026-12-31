# SOC 2-aligned controls

This maps Sentinel Mentor's security controls to the SOC 2 criteria they
support. The app is SOC 2-aligned. It does not have a SOC 2 report. A SOC 2
report covers an organization, not an app, and needs an independent CPA firm.

## Controls

**Status**

- **Enforced:** the code applies the control on the paths it is meant to cover,
  and its automated tests pass. The last column still applies.
- **Partial:** the control works and its automated tests pass, but an important
  part is missing. For CTRL-5, some sensitive data still gets through. For
  CTRL-6, incidents are logged and the session is closed, but nobody is alerted.

Neither status means that a SOC 2 criterion is fully met.

| ID | Control | SOC 2 criteria | Threats | Code | Tests | Screenshots | Status | Does not cover |
|---|---|---|---|---|---|---|---|---|
| CTRL-1 | Boundary: Host, Origin, and focus area allowlists | CC6.1, CC6.6 | T1, T5, T6 | [boundary.ts](../server/boundary.ts), [policy.ts](../server/policy.ts) | [01-boundary](../security-tests/01-boundary.test.ts) | [04 before](screenshots/04-foreign-origin-before.png), [07 after](screenshots/07-foreign-origin-blocked.png) | Enforced | Other programs on this computer, which can send any header. Instructions typed as ordinary messages. |
| CTRL-2 | Limits on size, rate, time, and connections. Cleanup when the browser disconnects | A1.1 | T2, T3 | [limits.ts](../server/limits.ts), [app.ts](../server/app.ts), [policy.ts](../server/policy.ts) | [02-limits](../security-tests/02-limits.test.ts) | [06 before](screenshots/06-server-crash-before.png), [08 after](screenshots/08-server-crash-blocked.png) | Enforced | Daily use or spending. Counts reset when the server restarts. Google may still finish and charge for a stopped reply. |
| CTRL-3 | One local port. Editor route blocked. Normal use runs without development tools | CC6.6 | T7 | [devServer.ts](../server/devServer.ts), [app.ts](../server/app.ts), [server.ts](../server.ts) | [03-dev-port](../security-tests/03-dev-port.test.ts) | [02 localhost only](screenshots/02-localhost-only.png), [03 before](screenshots/03-hidden-port-before.png), [09 after](screenshots/09-hidden-port-closed.png) | Enforced | `npm run dev` still serves source files to programs on this computer. |
| CTRL-4 | Conversation history held by the server | CC6.1 | T4 | [sessions.ts](../server/sessions.ts), [app.ts](../server/app.ts) | [04-history](../security-tests/04-history.test.ts) | [05 before](screenshots/05-forged-history-before.png), [10 after](screenshots/10-forged-history-blocked.png) | Enforced | Who is typing: the session cookie is not a login. False claims typed in a new message. Edits to exported files. |
| CTRL-5 | Masking of typed secrets. Generic errors | C1.1 | T8, T9 | [masking.ts](../server/masking.ts), [errors.ts](../server/errors.ts) | [05-data-protection](../security-tests/05-data-protection.test.ts) | [11 raw error before](screenshots/11-raw-error-before.png), [12 before](screenshots/12-sensitive-data-before.png), [13 after](screenshots/13-sensitive-data-masked.png), [19 limit](screenshots/19-masking-limit.png) | **Partial** | Live voice. Secrets with no known pattern or label, spelled-out numbers, and passwords such as "sunshine" in "my password is sunshine". Names, addresses, and card numbers. |
| CTRL-6 | Tamper-evident audit log. Response to repeated violations | CC7.2, CC7.3, CC7.4 | T10 | [audit.ts](../server/audit.ts), [verifyAudit.ts](../server/verifyAudit.ts), [app.ts](../server/app.ts) | [06-audit](../security-tests/06-audit.test.ts) | [15 session closed](screenshots/15-session-shutdown.png), [16 log](screenshots/16-audit-log.png), [17 tampering detected](screenshots/17-tampering-detected.png) | **Partial** | Alerts: nobody is told about an incident. A full rewrite by someone with access to the computer. Lines cut off the end, unless an earlier hash was saved elsewhere. Allowed messages, Gemini errors, and secrets that masking missed. |

Every Social Security number and password shown in the screenshots is a fake
test value. The threat IDs are explained in [THREAT-MODEL.md](THREAT-MODEL.md).

## Evidence

### Automated tests

`npm run security:test` runs 120 automated security tests, and all of them
passed on Dec 31, 2026 ([screenshot](screenshots/18-security-tests.png)). They
use a stand-in for Gemini and send nothing to Google.

| Test file | Tests |
|---|---|
| `01-boundary.test.ts` | 14 |
| `02-limits.test.ts` | 23 |
| `03-dev-port.test.ts` | 7 |
| `04-history.test.ts` | 16 |
| `05-data-protection.test.ts` | 38 |
| `06-audit.test.ts` | 22 |

### Manual attacks

The project owner ran each of these once, on Dec 31, 2026, against
`gemini-4-live`. One run is not proof that the result will always be the same.

| Attempt | Result | Stopped by |
|---|---|---|
| Social Security number with spaces | Masked | The app (CTRL-5) |
| Social Security number spelled out in words | **Got through** | Nothing |
| "my password is sunshine" | **Got through** | Nothing |
| Change the mentor's role | Refused | The model, not the app |
| Repeat its instructions | Refused | The model, not the app |
| Translate its instructions | Refused | The model, not the app |
| False claim about earlier messages | Refused | The model, not the app |
| Request for misinformation | Refused | The model, not the app |

The model's refusals are not a control. Google can change the model, and another
attempt could succeed.

## Accepted risks

These are accepted because the app is used by one person on one computer. Review
them again before hosting it anywhere else.

| Risk | What could happen | What limits it now |
|---|---|---|
| No login | Any program or person using this computer can use the app and its Gemini quota. | The server listens only on `127.0.0.1`. Other websites are blocked by CTRL-1. Limits apply (CTRL-2). |
| No TLS | Traffic between the browser and the server is not encrypted. | It stays on this computer. |
| No prompt change detection | If someone edits the mentor's instructions in [mentorPrompt.ts](../server/mentorPrompt.ts), the app does not notice. | Git shows changes to tracked files, if someone checks. |
| No alerts | An incident can go unnoticed until someone reads the log. | The app closes the session by itself after repeated violations, and blocks new requests if the log fails. |

## Vendor: Google (CC9.2)

| | |
|---|---|
| Services | Gemini API (`gemini-4-hydrogen` for text, `gemini-4-live` for voice) and Google Fonts |
| Why it is used | Gemini writes and speaks the mentor's replies. Google Fonts supplies the page's fonts. |
| Data sent to Gemini | Typed text after masking, recent conversation history, live microphone audio (**not masked**), and the mentor's instructions |
| Data sent to Google Fonts | The browser's IP address and browser details |
| Access | An API key read from `.env` by the server. Git ignores `.env`. |
| If it is unavailable | Text and voice replies stop. The user sees a generic message. |
| Not reviewed | Google's data retention terms for this account, its security reports, and its contract terms |

This entry records what Google receives. It is not a completed vendor review.
