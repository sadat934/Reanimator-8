// Entry point of the Vercel function for POST /api/generate. Bundled by tools/vercel-build/build.mjs
// with Vite (so the ?raw example imports and extensionless src imports resolve at build time) into
// .vercel/output/functions/api/generate.func/index.js. SERVER-SIDE ONLY.
//
// Vercel's Node launcher calls a default export with Node's (req, res). The shared node adapter
// turns those into a standard Request, runs the same handler as local dev, and streams the
// NDJSON Response back. Keys and the Redis store come from process.env inside the function only.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createGenerateHandler } from '../../server/generate';
import { redisStoreFromEnv } from '../../server/redis-store';
import { handleNodeRequest } from '../dev-api/node-adapter';
import type { FetchHandler } from '../dev-api/node-adapter';

let handler: FetchHandler | null = null;

export default async function vercelGenerate(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const env = process.env;
  handler ??= createGenerateHandler({ env, store: redisStoreFromEnv(env) });
  try {
    await handleNodeRequest(handler, req, res);
  } catch {
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Something went wrong on the server. Try again.' }));
    } else if (!res.writableEnded) {
      res.end();
    }
  }
}
