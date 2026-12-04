// Persistent rate-limit store over Upstash Redis's REST API. SERVER-SIDE ONLY. Plain fetch, no
// SDK dependency and no node: imports, so it stays portable like the rest of server/*.ts.
//
// Used in place of createMemoryStore (rate-limit.ts) on a serverless host, where each instance
// would otherwise keep its own counts that reset on every cold start. Upstash's free tier is
// enough for this project's caps; see docs/DEPLOY.md for how to add it on Vercel.
//
// LIMITATION: reserve() does an increment, then a check, then (if over the limit) a decrement.
// That is three round trips, not one atomic step, so two requests landing in the same instant
// could both squeeze one past the limit. At this project's scale (a handful per visitor, a few
// hundred per day globally) an occasional overshoot by one is an acceptable trade for staying on
// plain fetch instead of a Lua script or a transaction pipeline.
import type { RateLimitStore } from './rate-limit';

const DAY_TTL_SECONDS = 60 * 60 * 36; // a bit over a day, so a slow clock never drops a key early

async function command(baseUrl: string, token: string, parts: readonly (string | number)[]): Promise<unknown> {
  const url = `${baseUrl}/${parts.map((p) => encodeURIComponent(String(p))).join('/')}`;
  const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!response.ok) throw new Error(`Upstash Redis request failed: HTTP ${response.status}`);
  const data = (await response.json()) as { result: unknown };
  return data.result;
}

/** Builds a store backed by an Upstash Redis REST endpoint. `baseUrl` is used without a trailing slash. */
export function createRedisStore(baseUrl: string, token: string): RateLimitStore {
  const url = baseUrl.replace(/\/+$/, '');
  const keyOf = (key: string, day: string): string => `reanimator:${day}:${key}`;

  return {
    async reserve(key, limit, day) {
      const redisKey = keyOf(key, day);
      const used = Number(await command(url, token, ['incr', redisKey]));
      if (used === 1) await command(url, token, ['expire', redisKey, DAY_TTL_SECONDS]);
      if (used > limit) {
        await command(url, token, ['decr', redisKey]);
        return false;
      }
      return true;
    },
    async release(key, day) {
      const redisKey = keyOf(key, day);
      const current = Number((await command(url, token, ['get', redisKey])) ?? 0);
      if (current > 0) await command(url, token, ['decr', redisKey]);
    },
  };
}

/**
 * Reads Upstash's connection variables from `env` and builds a store, or returns undefined when
 * they are absent (local development, or a host with no Redis attached). Accepts both the
 * Upstash-native names and the KV_REST_API_* names Vercel's own Marketplace integration sets.
 */
export function redisStoreFromEnv(env: Record<string, string | undefined>): RateLimitStore | undefined {
  const url = env.UPSTASH_REDIS_REST_URL ?? env.KV_REST_API_URL;
  const token = env.UPSTASH_REDIS_REST_TOKEN ?? env.KV_REST_API_TOKEN;
  return url && token ? createRedisStore(url, token) : undefined;
}
