# Requirements: `gallery-and-ratelimit` (spec 6 of 6)
Source: `reanimator.md` sections 2, 9, 10, 12 and the gallery-and-ratelimit task plan.

1. **R1 Gallery size.** `gallery/*.json` holds at least 8 valid entries (nine today). No title contains "placeholder".
2. **R2 Honest provenance.** Every entry has a required `provenance`: `pre-generated` or `hand-written example`. A `pre-generated` entry must name a `provider` other than mock or offline. The UI label of a gallery game is its provenance field. Today all nine entries are hand-written examples, because no provider key has been used yet.
3. **R3 Verified entries.** Every entry compiles, its `romBase64` equals the compiled source, and it passes the headless harness. Tests assert this.
4. **R4 Gallery build.** `npm run gallery:build` rebuilds and verifies entries from `gallery/sources/`. It never relabels or overwrites a pre-generated entry. `npm run gallery:generate` writes `pre-generated` entries only with a real provider key and refuses offline results. With no keys it writes nothing and exits non-zero.
5. **R5 Portable endpoint.** `api/generate.ts` uses only `Request`, `Response` and Web Crypto plus `src` modules. The Vite dev and preview servers serve the same handler through `tools/dev-api/node-adapter.ts`.
6. **R6 Input validation.** Method check (405), body limit (413), JSON and prompt checks (400). The prompt is stripped of control characters and cut to 200 characters. Provider keys never appear in output.
7. **R7 Caps.** At most 3 live generations per visitor per UTC day (`DAILY_CAP_PER_VISITOR`) and a global daily cap (`DAILY_CAP_GLOBAL`, default 100, 0 blocks live generation). A cap hit returns 429 with a message that points to the gallery. The UI shows it with a gallery shortcut.
8. **R8 Offline results are free.** Offline mock results release their slots and are never reported as live, unless `RATE_LIMIT_COUNT_OFFLINE=1` (a testing aid).
9. **R9 Privacy.** Visitors are keyed by an HMAC of the IP. One JSON log line per request holds provider, attempts, success, offline and outcome. No IP, hash, prompt or key is logged or returned.
10. **R10 Storage seam.** Caps sit behind a `RateLimitStore` interface. The in-memory store resets on restart and is per instance. A deployed host needs a persistent store, chosen at deployment.
11. **R11 Kiro evidence.** This spec, the `run-headless-tests` hook, the `build-log-reminder` hook, both steering files and `tools/mcp-chip8` are in the repo and described in the README.
12. **R12 Submission readiness.** `docs/SUBMISSION_CHECKLIST.md` maps every section 12 item to done, needs-user or later-deployment with evidence. Only verifiable items are marked done. A secret scan of the tree and history is recorded.

## Acceptance criteria
- AC1: `npm install`, `npx tsc --noEmit`, `npx vitest run`, `npm run build` pass.
- AC2: `tools/cap-demo/cap-demo.mjs` shows three allowed requests then 429 for the visitor cap, and a 429 for the global cap.
- AC3: the browser check passes with empty provider keys.
- AC4: the secret scan finds no keys in the tree or history, and no `.env` is tracked.
