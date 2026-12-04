# Reanimator-8
A CHIP-8 machine with a CRT front end. Describe a game in one sentence, a model writes it in Octo, our own emulator tests it, and the CRT plays it. Hackathon category: **Frankenstein** (a 1977 virtual machine, an LLM, a self-healing test loop and a modern web skin stitched together).

## Run locally
```
npm install
cp .env.example .env     # optional: add provider keys. Without keys an offline stand-in answers.
npm run dev
```
Open the printed address. Pick a game from the gallery, or type a sentence and press Reanimate.
- Keys stay on the server side of the dev server. A Vite plugin serves `POST /api/generate` from `server/generate.ts` (see `docs/API.md`). The browser never sees them.
- Labels tell the truth: "pre-generated" (gallery), "generated just now" (a live model) and "offline stand-in, not generated just now" (no key or all providers failed). The nine gallery entries are hand-written examples and say so ("hand-written example"). A game only gets "pre-generated" after `npm run gallery:generate` runs with real keys.
- Sound starts muted. Click the Sound button to hear the buzzer.
- `?renderer=css` forces the CSS fallback instead of the WebGL shader.
- Tests: `npx tsc --noEmit`, `npx vitest run` (no network), `npm run build`.
- Browser check (needs Microsoft Edge): start the dev server with `DEV_API_DELAY_MS=500` and empty provider keys on port 5199 (`npx vite --port 5199 --strictPort`), then run `node tools/browser-check/check.mjs`. It writes screenshots to `docs/screenshots/`.

## Gallery
`gallery/*.json` holds nine games that play with no API call. Sources are in `gallery/sources/`. `npm run gallery:build` recompiles and verifies them. `npm run gallery:generate` needs a real key and writes "pre-generated" entries. Details: `gallery/README.md`.

## Rate limits
Live generation is capped per visitor (`DAILY_CAP_PER_VISITOR`, default 3) and globally (`DAILY_CAP_GLOBAL`, default 100) per UTC day. A cap hit returns 429 and the UI points to the gallery. Offline stand-in results do not count. Visitors are hashed, and no IP, hash, prompt or key is logged. `node tools/cap-demo/run-demo.mjs` starts a server with small caps and shows the 429s.

## How Kiro was used
- **Specs:** six folders in `.kiro/specs/` (`emulator`, `compiler-and-harness`, `llm-provider-layer`, `reanimate-loop`, `crt-ui`, `gallery-and-ratelimit`), each with requirements, design and tasks. Each review step is left for the owner.
- **Steering:** `.kiro/steering/reanimator.md` (project rules and integrity rules) and `.kiro/steering/octo-cheatsheet.md` (Octo syntax, checked by tests).
- **Hooks:** `.kiro/hooks/run-headless-tests.kiro.hook` runs the emulator, harness and compiler tests when `examples/` or `src/emulator/` is saved. `.kiro/hooks/build-log-reminder.kiro.hook` asks for a dated `docs/BUILD_LOG.md` entry when `src/`, `api/`, `tools/` or `gallery/` changes.
- **MCP:** `tools/mcp-chip8` exposes `compile_and_test(source)` so Kiro can write a game and read the test report. The MCP configuration file is owned by the user and is not edited by the build.
- The day-by-day record is `docs/BUILD_LOG.md`.

## Integrity
All code was written during the hackathon period: the emulator, harness, loop, UI and rate limiter from scratch. The only vendored code is the Octo compiler (MIT, license kept next to it). Every third-party item is in `THIRD_PARTY.md`. No keys are committed (`.env.example` holds blanks). The hand-written gallery games are never labeled pre-generated.

## Current limitations
- The rate-limit store is in memory: it resets on restart and is per instance. A deployed host needs a persistent store.
- Nothing is hosted yet, so there is no live URL.
- No real Gemini, Mistral or Groq key has been used yet, so no entry is "pre-generated" and live generation is tested only with fakes.
- See `docs/SUBMISSION_CHECKLIST.md` for what is left.
