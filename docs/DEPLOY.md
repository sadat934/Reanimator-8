# Deploying to Vercel

The project ships as a single Vercel project: a static Vite build plus one serverless function
(`server/generate.ts`). No other host is documented here; see the trade-offs in `docs/BUILD_LOG.md`
for why Vercel was chosen over Cloudflare Workers (CPU-time limits on the free plan) and Netlify
Functions (request timeouts shorter than a full reanimate loop can need).

## 1. Import the project

1. Sign in to [vercel.com](https://vercel.com) with the GitHub account that owns the repo.
2. **Add New → Project**, then **Import** `Reanimator-8` from the repository list.
3. Vercel reads `vercel.json`, which sets the framework preset to none and the build command to
   `npm run vercel-build`. Leave the settings it shows as they are.

   Why a custom build: `src/llm/examples.ts` loads the few-shot example games with Vite's `?raw`
   imports, which Vercel's own `/api` bundler does not understand. So `tools/vercel-build/build.mjs`
   builds everything with Vite and writes Vercel's Build Output API folder `.vercel/output`:
   the page under `static/`, and `functions/api/generate.func/` (one bundled file, Node 22,
   response streaming on, `maxDuration` 300 s, the Hobby maximum). You can run the same build
   locally with `npm run vercel-build`.

   The server code lives in `server/`, not in a root `api/` folder, on purpose. Vercel turns
   every file in a root `api/` folder into its own function with its own bundler, even when the
   build writes `.vercel/output` itself. Those functions replaced ours and crashed on the `?raw`
   import (the first deploy answered every `/api/*` path with `FUNCTION_INVOCATION_FAILED`).
   Do not add a root `api/` folder.

## 2. Set environment variables

Before the first deploy, add these under **Settings → Environment Variables** (values from your
own `.env`, never from `.env.example`, which holds blank placeholders only):

| Variable | Notes |
| --- | --- |
| `LLM_PROVIDER` | `gemini`, `mistral`, or `groq`. The others are tried next, in that order, on a failure. |
| `GEMINI_API_KEY` / `MISTRAL_API_KEY` / `GROQ_API_KEY` | At least one. A provider with no key is skipped. |
| `GEMINI_MODEL` / `MISTRAL_MODEL` / `GROQ_MODEL` | Required for any provider that has a key. |
| `DAILY_CAP_PER_VISITOR` | For example `3`. |
| `DAILY_CAP_GLOBAL` | For example `100`. |
| `VISITOR_HASH_SALT` | Any long random string. |

Leave `DEV_API_DELAY_MS` and `RATE_LIMIT_COUNT_OFFLINE` unset; they are local testing aids.

## 3. Add a persistent rate-limit store

`server/rate-limit.ts`'s in-memory store resets on every cold start and is not shared between
instances, so a deployed host needs the Redis-backed store in `server/redis-store.ts` instead:

1. In the Vercel project, open **Storage → Marketplace Database Providers** (or **Marketplace** on
   older dashboards) and add **Upstash** (Redis, free tier is enough for this project's caps).
2. Connect it to this project. Vercel sets `KV_REST_API_URL` and `KV_REST_API_TOKEN` for you (or
   `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`, if you create the Upstash database
   directly and link it by hand). `server/generate.ts` picks either naming up automatically.
3. Without this step, the app still deploys and works, but each serverless instance counts live
   generations on its own and forgets on a cold start, so the daily caps are only approximate.

## 4. Deploy and verify

1. Click **Deploy**. The build runs `tsc --noEmit`, then the two Vite builds described in step 1.
   In the build log, look for `vercel-build: wrote .vercel/output`.
2. Open the deployment URL in a private browser window (no login, matching a first-time visitor)
   and check:
   - Attract mode is playing on load.
   - A gallery game plays and responds to keys.
   - One live generation completes and shows a result (labeled honestly: a real model reply, or
     the offline stand-in if every provider failed or had no key).
   - After `DAILY_CAP_PER_VISITOR` generations, the cap message appears and points to the gallery.
3. Keep `npm run dev` for local work; it mounts the same `server/generate.ts` handler through
   `tools/dev-api/vite-plugin.ts`, so local and deployed behavior match except for the store.

## Notes

- No provider key is ever sent to the browser. `server/generate.ts` reads `process.env` only inside
  the serverless function, and every outgoing line is scrubbed of any configured key.
- Redeploying from a new push rebuilds automatically if the project's Git integration is left on
  (the default). A push to `main` triggers a new deployment.
