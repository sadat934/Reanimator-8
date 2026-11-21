# Design: `gallery-and-ratelimit`

## Files
- `api/generate.ts`: `createGenerateHandler({env, chainOptions, store, now, logger, delayMs})` returns `(Request) => Promise<Response>`. The default export reads `process.env` lazily. Only Web APIs are used.
- `api/rate-limit.ts`: `RateLimitStore { reserve(key, limit, day), release(key, day) }`, `createMemoryStore()`, `utcDay`, `hashVisitor` (HMAC-SHA256 through `crypto.subtle`), `clientIpFrom`, `parseCaps`.
- `tools/dev-api/node-adapter.ts`, `vite-plugin.ts`: convert Node requests to `Request`, stream the `Response` back. The plugin loads `/api/generate.ts` with `ssrLoadModule`, so dev, preview and a future host run one handler.
- `src/ui/gallery.ts`, `labels.ts`, `state.ts`, `alert.ts`: provenance field, label from the field, cap message with a gallery shortcut.
- `gallery/sources/*.8o`, `manifest.json`, `gallery/*.json`: sources and built entries.
- `tools/gallery-build/`: default mode verifies and writes hand-written entries. `--generate` needs a real key and writes `pre-generated` entries.
- `tools/cap-demo/cap-demo.mjs`: scripted demo of the caps against a running server.

## Request order
1. Method, body size, JSON, prompt checks, then sanitize.
2. Reserve the visitor slot, then the global slot. If the second fails, release the first and answer 429 (`visitor-cap` or `global-cap`).
3. Run `reanimate()` with the provider chain and stream NDJSON.
4. If the result is offline, release both slots (unless `RATE_LIMIT_COUNT_OFFLINE=1`). A live failure keeps its slot.
5. Log one line with no personal data.

## Decisions
- Offline results are free because they cost no provider quota and are not live generations.
- The caller passes the UTC day to the store, so tests inject `now` on the handler.
- The visitor salt is `VISITOR_HASH_SALT`, else random per instance.
- `reanimate()` catches `AllProvidersFailedError` itself, so the ghost-resting text reaches the UI as a failed result. The handler's own catch is a safety net.
- Gallery labels come only from `provenance`. The build script cannot turn a hand-written entry into a pre-generated one.

## Limits
- The in-memory store is per instance and resets on restart. A host with several instances needs a shared store behind the same interface. No hosting has been chosen yet.
