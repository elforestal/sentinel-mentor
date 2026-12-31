# Sentinel Mentor

A voice and text mentor for practicing agentic AI security. You explain your
reasoning, and the mentor corrects mistakes and asks follow-up questions. It
runs on your own computer and uses Google Gemini for the replies.

Built by Edith Forestal, CISSP, CISM. This project shows how I secure an AI
application: threat model it, attack it, fix what breaks, and prove the fix.
It was prototyped in Google AI Studio and hardened with Claude Code.

**Results**
- Attacked my own prototype and confirmed real weaknesses, including a
  one-message server crash and forged AI conversation history
- Added six controls, each with a before and after comparison
- 120 automated security tests, all passing
- Two controls are marked partial, with the gaps written down

![Sentinel Mentor running](docs/screenshots/01-app-working.png)

**Features**

- Live voice conversation, with a choice of five voices
- Text chat, with a Stop button and Retry
- Six focus areas, such as alert triage and agent incident response
- Export of the conversation as a Markdown file

**How it works:** a React page talks to an Express server on the same computer.
The server holds the Gemini API key and calls `gemini-4-hydrogen` for text and
`gemini-4-live` for voice.

## Security: before and after

The prototype worked, but testing it showed the problems in the "Before"
column. Six controls were then added, one at a time.

| Control | Before | After | Screenshots |
|---|---|---|---|
| 1. Boundary | The server accepted a voice connection from another website's origin. Instructions placed in the voice focus area reached the model. | Requests must come from the app's own page. The focus area must be on a fixed list. | [Before](docs/screenshots/04-foreign-origin-before.png), [after](docs/screenshots/07-foreign-origin-blocked.png) |
| 2. Limits | One 105 MB voice message crashed the server. | Size, rate, time, and connection limits apply. An oversized message closes only its own connection. | [Before](docs/screenshots/06-server-crash-before.png), [after](docs/screenshots/08-server-crash-blocked.png) |
| 3. Development port | A second port, 24678, was open on every network interface. | The app opens one port, reachable only from this computer. The route that opens files in an editor is blocked. | [Before](docs/screenshots/03-hidden-port-before.png), [after](docs/screenshots/09-hidden-port-closed.png) |
| 4. Server-held history | The browser sent the conversation history, so a request could invent things the mentor "said". | The server keeps the history and ignores any sent by the browser. | [Before](docs/screenshots/05-forged-history-before.png), [after](docs/screenshots/10-forged-history-blocked.png) |
| 5. Data protection (partial) | Google's raw error text reached the browser. Typed secrets reached Gemini. | Errors are short and generic. API keys, passwords, and Social Security numbers that match known patterns are masked in typed text. **Some still get through.** | [Raw error](docs/screenshots/11-raw-error-before.png), [sensitive data before](docs/screenshots/12-sensitive-data-before.png), [after](docs/screenshots/13-sensitive-data-masked.png), [masking limit](docs/screenshots/19-masking-limit.png) |
| 6. Audit and response (partial) | The server kept no security record. | A tamper-evident log records security events without message content. Ten violations in ten minutes close the session. **Nobody is alerted.** | [Session closed](docs/screenshots/15-session-shutdown.png), [log](docs/screenshots/16-audit-log.png), [tampering detected](docs/screenshots/17-tampering-detected.png) |

An earlier fix, made before the six controls, stopped the main server from
listening on every network interface ([screenshot](docs/screenshots/02-localhost-only.png)).

Every Social Security number and password shown in the screenshots is a fake
test value.

## Run it

You need [Node.js](https://nodejs.org), a Gemini API key, and a microphone if
you want voice. The project was tested on Windows 11 with Node.js 26.15.1. The
server runs TypeScript files directly, which needs Node.js 22.18 or newer.

1. Install the packages:

   ```
   npm install
   ```

2. Create a file named `.env` in this folder with your key:

   ```
   GEMINI_API_KEY="your key here"
   ```

   Git ignores `.env`. Never commit it. The server does not read `.env.local`.

3. Build and start the app:

   ```
   npm start
   ```

4. Open <http://localhost:3000>.

Run only one copy at a time. Two copies would write to the same audit log, and
the first would then block new requests.

To work on the code, use `npm run dev` instead.

## Test it

```
npm run security:test
```

This runs 120 automated security tests. They use a stand-in for Gemini, so they
need no API key and send nothing to Google ([screenshot](docs/screenshots/18-security-tests.png)).

- Four "Audit log failed" messages are expected. They come from tests that break
  the log on purpose.
- One test asks Git whether the log is ignored, so run the tests in a Git clone,
  not a ZIP download.

To check the audit log for changes, start the app at least once, then run:

```
npm run audit:verify
```

## Limitations

- **Live voice is not masked.** Audio goes to Google before any text exists to
  check. Do not say secrets aloud.
- **Masking misses things.** In a manual test, a Social Security number spelled
  out in words and "my password is sunshine" both got through.
- **There is no login and no TLS.** The app is meant for one person on one
  computer. Do not put it on a network or the internet as it is.
- **Other programs on the same computer are not kept out.** They can imitate the
  app's own page.
- **Prompt injection is not prevented.** The mentor has no tools, which limits
  the harm. In manual tests the model refused five of five typed attempts, each
  tried once, but that was the model's choice, not a control in this app.
- **The limits are not a spending cap.** Set a quota or budget with Google too.
- **The audit log is tamper-evident, with limits.** Someone with access to the
  computer can rewrite all of it. Nobody is alerted when something is logged.
- **The tests use a stand-in for Gemini.** They do not check how the real model
  behaves.

## SOC 2

The controls are SOC 2-aligned: each one is mapped to the criteria it supports.
This app does not have a SOC 2 report. A SOC 2 report covers an organization,
not an app, and needs an independent CPA firm.

## More detail

- [SECURITY.md](SECURITY.md): controls, known limitations, and how to report a problem
- [docs/SOC2-CONTROLS.md](docs/SOC2-CONTROLS.md): control mapping, evidence, and accepted risks
- [docs/THREAT-MODEL.md](docs/THREAT-MODEL.md): threats, original findings, and final status
