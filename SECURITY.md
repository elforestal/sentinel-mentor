# Security

## Report a problem

Please report security problems privately, using GitHub's private vulnerability
reporting:

1. Open this repository on GitHub and select the **Security** tab.
2. Select **Report a vulnerability**.
3. Describe the problem, the steps to reproduce it, and what an attacker could do.

Do not open a public issue for a security problem. Do not include real API keys,
passwords, or personal data in a report. Use fake values.

Fixes are made to the latest version only.

## Controls

Limits and allowlists are in [server/policy.ts](server/policy.ts). The text and
voice paths both use them.

| Control | What it does |
|---|---|
| 1. Boundary | Refuses requests whose `Host` or `Origin` is not this app. Accepts only listed voice focus areas. |
| 2. Limits | Limits message size, request rate, reply time, session length, and the number of connections. Stops work when the browser disconnects. |
| 3. Development port | Opens one port, on `127.0.0.1` only. Blocks the route that opens files in an editor. `npm start` runs without development tools. |
| 4. Server-held history | Keeps conversations in server memory, found by a random ID in a cookie that page scripts cannot read. Ignores history sent by the browser. |
| 5. Data protection (partial) | Masks API keys, passwords, and Social Security numbers that match known patterns in typed text, before Gemini receives it. Shows generic errors. |
| 6. Audit and response (partial) | Writes a tamper-evident log with no message content. Closes a session after ten violations in ten minutes. Blocks new requests if the log fails. Does not alert anyone. |

[docs/SOC2-CONTROLS.md](docs/SOC2-CONTROLS.md) lists the code, tests, and gaps
for each one.

## Known limitations

These are already known, so there is no need to report them. A way to make one
of them worse is still worth reporting.

- There is no login. Any program on the same computer can use the app.
- There is no TLS between the browser and the server. Traffic stays on the same
  computer.
- Live voice reaches Google unmasked.
- Masking uses patterns. It misses secrets with no known shape or label,
  passwords made only of letters after "is" (such as "my password is sunshine"),
  numbers spelled out in words, and secrets split across messages. It does not
  look for names, addresses, or card numbers.
- A user can type instructions to the model. No control detects this.
- Changes to the mentor's instructions are not detected while the app runs.
- Limits apply to the whole server and reset when it restarts. They are not a
  spending cap.
- Closing a session is not a ban. The caller can start a new one.
- Someone with access to the computer can rewrite the whole audit log. Lines cut
  off the end go unnoticed unless an earlier hash was saved elsewhere.
- Nobody is alerted when an incident is logged.
- `npm run dev` serves the project's source files to programs on the same
  computer. Use `npm start` for normal use.

The app is meant to run on one person's computer. Do not host it elsewhere
without adding a login and TLS and reviewing the threat model again.
