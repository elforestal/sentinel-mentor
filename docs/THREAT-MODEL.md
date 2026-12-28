# Sentinel Mentor Threat Model

| | |
|---|---|
| Inspected | 2026-12-27, by reading the code |
| Baseline commit | `88103b2`. **All line numbers below refer to this commit** and will drift as controls are added. |
| Scope | React front end, Express server, WebSocket voice path, Gemini calls |
| Assumptions | One user, running locally on 127.0.0.1, no login |

SOC 2 assesses how an organization runs its controls over time. The criteria
cited here show alignment. They do not make this app SOC 2 compliant.

## Confirmed results before hardening

The project owner ran these against their own local app. Raw output is kept by
the owner and is not reproduced here.

| Test | Threat | Result |
|---|---|---|
| WebSocket opened with a foreign `Origin` | T1 | **Confirmed:** connection accepted |
| Instructions placed in the voice `focusArea` URL value | T5 | **Confirmed:** injection worked |
| Forged mentor message sent in `/api/chat` history | T4 | **Confirmed:** accepted |
| One 105 MB WebSocket message | T2 | **Confirmed:** server crashed |
| Listening address of port 24678 | T7 | **Confirmed:** listens on `::` (all interfaces) |
| Gemini daily text limit reached (seen after Control 4) | T8 | **Confirmed:** Google's raw error, with model name and plan limits, reached the browser |
| Fake SSN typed during voice (seen after Control 4) | T9 | **Confirmed:** reached Gemini unmasked |

The foreign-origin test shows that the *server* accepts any origin. Some
browsers may separately ask the user before a website can reach localhost.
The app must not rely on that.

## Control status

| # | Control | Criteria | Threats | Status |
|---|---|---|---|---|
| 1 | Boundary: Host, Origin, and focus area allowlists | CC6.1, CC6.6 | T1, T5, T6 | Built; automated tests pass. Owner confirmed voice and text still work. |
| 2 | Limits, socket error handling, disconnect cleanup | A1.1 | T2, T3 | Built; automated tests pass. Owner confirmed voice, text, and Stop work and the crash test passes. |
| 3 | Close the dev port and editor route | CC6.6 | T7 | Built; automated tests pass. Owner confirmed the port and editor checks, and that voice, text, and Stop work with `npm start`. |
| 4 | Server-held history | CC6.1 | T4 | Built; automated tests pass. Owner confirmed memory, New Session, and the forged history test. |
| 5 | Data protection: masking and generic errors | C1.1 | T8, T9 | Built; automated tests pass. Owner's manual check pending. |
| 6 | Audit log and incident response | CC7.2, CC7.3, CC7.4 | T10 | Planned |

## Data flow

**Text chat**

1. The browser sends the whole conversation history to `POST /api/chat`
   (`src/hooks/useChatMutation.ts:22-36`, `src/services/chatService.ts:12-15`).
2. The server filters the messages, adds the system prompt, and calls
   `gemini-4-hydrogen` (`server.ts:112-149`).
3. Reply text streams back as server-sent events (`server.ts:164-172`) and is
   shown as plain text (`src/components/TranscriptFeed.tsx:109`).

**Live voice**

1. The browser opens `/api/live` with voice, focus area, and greeting choice in
   the URL (`src/services/liveSocketService.ts:14-18`), then sends microphone
   audio as base64 JSON (`src/hooks/useLiveMentor.ts:257-268`).
2. The server opens a `gemini-4-live` session (`server.ts:216-231`) and
   forwards the audio (`server.ts:314-320`).
3. Audio and transcripts return to the browser (`server.ts:236-270`).

**Typed messages during voice** use the voice WebSocket and bypass `/api/chat`
(`src/App.tsx:78-92`, `server.ts:321-324`). A control placed only on the HTTP
route would miss them.

**Lifecycle defects**

- `message` and `close` handlers are attached only after Gemini setup finishes
  (`server.ts:216`, `305`, `331`). Messages sent before that are lost, and a tab
  closed before that can leave a Gemini session open.
- The Stop button aborts the browser request only. The server does not handle
  the disconnect (`server.ts:98-178`).

## Threats

OWASP references: LLM Top 10 2025 (LLM), Agentic Applications 2026 (ASI),
Web Top 10 2025 (A).

| ID | Threat | Attack path | Code | Likelihood | Impact | OWASP |
|---|---|---|---|---|---|---|
| T1 | Cross-site voice session | A malicious site opens `/api/live`; Origin is never checked | `server.ts:182-185` | Medium | Medium: quota use, readable replies | A01, LLM10 |
| T2 | Server crash | A message over the 100 MiB library default raises an error with no handler | `server.ts:187-340` | Low–Medium | Medium: all sessions drop | A10, LLM10 |
| T3 | Quota drain | Request loops, many sessions, or abandoned sessions | `server.ts:98`, `187` | Medium | Medium: cost or lockout | LLM10, A06 |
| T4 | Forged mentor history | An edited `/api/chat` body claims `role: "model"` | `server.ts:113-134` | High | Low now; high if transcripts become evidence | LLM01, ASI06, A08 |
| T5 | Greeting injection | Instructions in the unchecked voice `focusArea` | `server.ts:203`, `288-292` | Medium | Low: no tools or secrets to reach | LLM01, ASI01, A05 |
| T6 | DNS rebinding | A hostile domain resolves to 127.0.0.1; the API routes never check Host | `server.ts:91-98` | Low | Medium | A01, A02 |
| T7 | Dev server exposure | Network access to port 24678, or a site calling `/__open-in-editor` | `server.ts:342-347` | Low–Medium | Low | A02 |
| T8 | Raw error disclosure | Unrecognized errors reach the browser; malformed JSON returns a stack trace outside production | `server.ts:84`, `89` | Low | Low; high if an error ever quotes the key | A10, LLM02 |
| T9 | Sensitive data sent to Google | The user types or says a secret or SSN | `server.ts:131-134`, `314-324` | Medium | Medium–High | LLM02 |
| T10 | Undetected misuse | No server-side record; the event log is browser-only and clearable | `src/stores/useMentorStore.ts:225-236` | High | Low now; blocks monitoring | A09 |

A malformed Host header is a related crash path. It throws inside the async
connection handler, outside its `try` block (`server.ts:200`). Browsers cannot
send one, but another local program can.

### OWASP items with no attack path here

| Item | Reason |
|---|---|
| LLM03, ASI04, A03 Supply chain | General dependency risk exists, but no specific path was found. No vulnerability audit was run. |
| LLM04 Data poisoning | No training or fine-tuning |
| LLM05 Output handling | Replies are shown as text, with no HTML, SQL, or shell use |
| LLM06, ASI02, ASI05 Agency, tools, code execution | The model has no tools |
| LLM07 Prompt leakage | The prompt may be extractable but holds no secrets |
| LLM08 Vectors and embeddings | Not used |
| LLM09, ASI09 Misinformation, trust | A quality risk, not an attack path |
| ASI03 Agent identity | The agent has no delegated identity |
| ASI07, ASI08, ASI10 Multi-agent, cascading, rogue | One model, no autonomy |
| A04 Cryptography | Browser traffic stays on localhost |
| A07 Authentication | No login by design |

Reassess A04 and A07 before hosting the app anywhere other than localhost.

## API key exposure

- The key is read only on the server (`server.ts:24`). No path into the browser
  bundle was found, and `/api/health` returns only true or false.
- No environment file or Google-style key was found in Git history.
- Narrow leak path: a key containing a line break would be quoted in a Node
  header error, and unrecognized errors reach the browser (`server.ts:84`). The
  Node behavior was confirmed with a fake value, not through the app.
- The Gemini SDK puts the key in the live WebSocket URL. A proxy or debug tool
  that logs URLs would capture it.
- "API key verified" in the UI meant only that a key is present
  (`src/hooks/useHealthQuery.ts:15-16`). Control 5 changed it to "API key set
  (not tested)". It is still not control evidence.

## Third parties (CC9.2)

| Service | Data received | Notes |
|---|---|---|
| Google Gemini | Typed text, history, live audio, prompts | Retention terms for this account are not confirmed |
| Google Fonts | IP address and browser details | Loaded by `index.html:18-22`; self-hosting would remove it |

## Known limits of the planned controls

- **Origin checks** stop websites, not programs. Any program on this computer
  can send whatever headers it likes.
- **Limits** reduce quota drain but are not a spending cap. They count for the
  whole server, reset when it restarts, and do not cap daily use. Set a budget
  or quota in Google's console as well.
- **Stopping a text reply** ends this app's side of the request. Google's SDK
  documentation says the service may still finish it and charge for it.
- **Development mode** (`npm run dev`) still serves this project's source files
  to programs on this computer. Use `npm start` for normal use.
- **Server-held history** proves what this server received and sent, not who
  typed it. The session cookie is not a login. A user can still claim in a new
  message that the mentor said something. Exported transcripts are ordinary
  files that anyone can edit, so they are not evidence.
- **The session cookie** is also sent to other apps on the same `localhost`
  name, because browsers do not separate cookies by port.
- **Conversations are held in memory** for up to two hours after last use, and
  are lost when the server restarts.
- **Masking** cannot protect live voice. Audio reaches Google before a
  transcript exists, and the live transcript on screen is not masked. Transcripts
  are masked only when sent again with later text chat or reloaded.
- **Masking typed text** uses patterns. It misses secrets with no known shape or
  label, secrets split across messages, spelled-out numbers, and later words of
  an unquoted password that contains spaces. It does not cover names, addresses,
  card numbers, or other personal data. It sometimes masks harmless text, such
  as an ordinary nine-digit number.
- **Generic errors** hide the cause from the user too. The server console shows
  only a category and status code, such as `quota (429)`.
- **Hash-chained logs** kept on the same computer can be fully rewritten by
  someone with access to it. Stronger evidence needs a copy stored elsewhere.
- **Prompt injection** cannot be fully prevented. A user can still type
  instructions to the mentor. The impact is low because it has no tools.
