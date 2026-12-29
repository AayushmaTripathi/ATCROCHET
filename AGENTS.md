# Project rules

Website for a small handmade crochet and fuzzy wire bouquet business.

## How to work
- Follow docs/PLAN.md. Read it before doing anything.
- Build ONE phase at a time. Do not skip steps.
- After each phase: list the files changed, explain how to test it, then STOP and wait for my confirmation.
- Do not add features that are not in the plan. You may suggest them, but do not build them.
- If something is unclear or missing, ask. Do not invent prices, products, photos or contact details.

## Code
- Frontend: plain HTML, CSS and JavaScript. No frameworks. Three.js is allowed for 3D.
- Backend: Node.js + Express + SQLite.
- Keep code clean and commented. Mobile screens come first.
- Flowers, colors, wrapping, ribbons and prices come from data/catalog.json only.

## Security
- Secrets (admin password, session secret, API keys) go in .env. Never put them in frontend code.
- Keep .env, the database, logs and uploads out of Git.
- Validate all input on the server.
- If you need an API key or external service, say exactly what you need and where to put it.
