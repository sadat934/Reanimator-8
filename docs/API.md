# Generate API

The browser asks the server to write a game. The server runs the reanimate loop (generate, compile, test, repair) and streams progress back. The types live in `src/shared/api.ts`.

Keys never leave the server. The browser sends only the prompt and never sees an API key, a model name or a provider URL.

## Request

`POST /api/generate`

```json
{ "prompt": "a bouncing ball" }
```

`Content-Type: application/json`. `prompt` must be a string. The server removes control characters and cuts it to 200 characters (`MAX_PROMPT_CHARS`). An empty prompt is not an HTTP error: it produces a `result` line with `ok: false`.

## Status codes

| Status | Meaning |
|---|---|
| 200 | A stream of lines follows (`application/x-ndjson`). Problems inside the loop arrive as lines, not as an error status. |
| 400 | The body is not JSON, or `prompt` is missing or not a string. Body: `{"error": "..."}`. |
| 405 | The method is not POST. The `Allow: POST` header is set. Body: `{"error": "..."}`. |
| 413 | The request body is larger than 2048 bytes. Body: `{"error": "..."}`. |
| 429 | A daily cap is used up. Body: `{"error": "...", "code": "visitor-cap" or "global-cap"}`. The message points to the gallery. No stream follows. |

## Daily caps
Live generations are limited per UTC day: `DAILY_CAP_PER_VISITOR` per visitor (default 3) and `DAILY_CAP_GLOBAL` for everyone (default 100 when blank or invalid). A cap of 0 blocks live generation. Checks run after the request is validated: the visitor slot is taken first, then the global slot, and the first is given back if the second is full.

- **Offline results are not counted.** When the offline mock answers (`offline: true`), both slots are released, because no live model was used. `RATE_LIMIT_COUNT_OFFLINE=1` turns this off for testing. Live failures keep their slot, and so does an `error` line. An empty prompt never reaches a provider and uses no slot.
- **Privacy.** The visitor key is an HMAC-SHA256 of the client IP with `VISITOR_HASH_SALT` and the day, used only as a store key. The IP and the hash are never logged and never sent. The IP comes from `cf-connecting-ip`, `x-real-ip` or the first `x-forwarded-for` entry, else visitors without one share the bucket `unknown`.
- **Logging.** One JSON line per request: `{"event":"generate","provider":...,"attempts":...,"success":...,"offline":...,"outcome":"ok"|"failed"|"error"|"visitor-cap"|"global-cap"}`. It has no IP, hash, prompt or key.
- **Limitation.** The built-in store (`createMemoryStore`) is in memory. It resets when the process restarts and is not shared between instances, so a deployed host needs a persistent store (the `RateLimitStore` interface in `server/rate-limit.ts`) chosen at deployment. `server/redis-store.ts` provides one over Upstash Redis's REST API and is used automatically when its connection variables are set (see `.env.example` and `docs/DEPLOY.md`); otherwise the handler falls back to the in-memory store.

## Response lines

The 200 response has one JSON object per line (newline separated, `Cache-Control: no-cache`). The `type` field says which kind it is.

| `type` | Shape | Meaning |
|---|---|---|
| `progress` | `{"type":"progress","event":{"attempt":1,"kind":"generating","message":"..."}}` | One terminal line from the loop. `attempt` is 0 outside an attempt. `kind` is one of `start`, `generating`, `provider`, `compile-error`, `test-failed`, `repairing`, `success`, `failure`. |
| `result` | `{"type":"result","result":{...}}` | The last line of a normal stream. `result.ok` is `true` or `false`. |
| `error` | `{"type":"error","message":"..."}` | An unexpected server problem. The message is generic (or "The ghost is resting. Try the gallery." when every provider, including the offline mock, failed) and never contains key material. The stream ends after it. |

### Result, success (`ok: true`)

`source` (Octo text), `romBase64` (ROM bytes, base64), `report` (the headless test report), `provider` (for example `gemini` or `mock`), `attempts`, `offline`, `origin` (plain-language origin) and `log` (all progress events).

### Result, failure (`ok: false`)

`message` (safe to show), `attempts`, `lastProblem`, `lastSource` (string or `null`), `provider` (string or `null`), `offline` and `log`.

## Example transcript

```
{"type":"progress","event":{"attempt":0,"kind":"start","message":"Reanimating: \"a bouncing ball\""}}
{"type":"progress","event":{"attempt":1,"kind":"generating","message":"Attempt 1: asking the model for Octo source..."}}
{"type":"progress","event":{"attempt":1,"kind":"provider","message":"Attempt 1: served by \"mock\", an offline stand-in, not generated just now. No live model wrote this."}}
{"type":"progress","event":{"attempt":1,"kind":"success","message":"Attempt 1: compiled (... bytes) and passed the 300-frame test. It lives! (offline stand-in, not generated just now)"}}
{"type":"result","result":{"ok":true,"source":"...","romBase64":"...","report":{"passed":true},"provider":"mock","attempts":1,"offline":true,"origin":"offline stand-in, not generated just now","log":[]}}
```

Fields are shortened here. Real lines carry the full `report` and `log`.

## Honesty rule

`offline: true` means an offline stand-in answered, not a live model. The UI must label such a game "offline stand-in, not generated just now" and must never call it "generated just now".

## Implementations

- Handler: `server/generate.ts` takes a standard `Request` and returns a standard `Response`. It uses only Web APIs, so it needs no Node.
- Local development: `tools/dev-api/vite-plugin.ts` loads that same handler on the Vite dev and preview servers through `tools/dev-api/node-adapter.ts`. Keys come from the local `.env` and the process environment.
- Hosting: a serverless function can call the default export of `server/generate.ts` (or `createGenerateHandler` with its own env and store) and emit the same lines.
