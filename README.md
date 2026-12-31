<div align="center">
<img width="1200" height="475" alt="GHBanner" src="https://ai.google.dev/static/site-assets/images/share-ais-513315318.png" />
</div>

# Run and deploy your AI Studio app

This contains everything you need to run your app locally.

View your app in AI Studio: https://ai.studio/apps/afeaa2e0-7b28-4fbc-b384-3191047bdf62

## Run Locally

**Prerequisites:**  Node.js


1. Install dependencies:
   `npm install`
2. Set `GEMINI_API_KEY` to your Gemini API key in a file named `.env` in this folder.
   The server does not read `.env.local`. If you have no `.env` yet, use
   [.env.example](.env.example) as a guide. Git ignores `.env`, so do not force-add it.
3. Run the app:
   - Normal use: `npm start` (builds the app, then runs it without development tools)
   - Editing the code: `npm run dev`

Run only one copy at a time. Two copies would write to the same audit log, and the
first would then block new requests.

## Security checks

- Run the security tests: `npm run security:test`
- Check the audit log for tampering: `npm run audit:verify`

See [docs/THREAT-MODEL.md](docs/THREAT-MODEL.md) for the controls and their limits.
