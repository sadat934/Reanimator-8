// Tests createRedisStore and redisStoreFromEnv against a fake Upstash REST endpoint (a fake
// global fetch), so no network and no real Upstash account is needed.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRedisStore, redisStoreFromEnv } from '../../server/redis-store';

const BASE = 'https://fake-redis.example.com';
const TOKEN = 'test-token';

/** A minimal fake of Upstash's REST command API: GET /<cmd>/<args...> -> {"result": value}. */
function fakeUpstash(): { fetch: typeof fetch; authHeaders: string[] } {
  const data = new Map<string, number>();
  const authHeaders: string[] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    authHeaders.push(new Headers(init?.headers).get('Authorization') ?? '');
    const [, cmd, ...args] = url.pathname.split('/').map(decodeURIComponent);
    let result: unknown = null;
    if (cmd === 'incr') {
      const key = args[0]!;
      const next = (data.get(key) ?? 0) + 1;
      data.set(key, next);
      result = next;
    } else if (cmd === 'decr') {
      const key = args[0]!;
      const next = (data.get(key) ?? 0) - 1;
      data.set(key, next);
      result = next;
    } else if (cmd === 'get') {
      result = data.get(args[0]!) ?? null;
    } else if (cmd === 'expire') {
      result = 1; // TTLs are not simulated; the call only needs to succeed.
    }
    return new Response(JSON.stringify({ result }), { status: 200 });
  }) as typeof fetch;
  return { fetch: fetchFn, authHeaders };
}

describe('createRedisStore', () => {
  let originalFetch: typeof fetch;
  beforeEach(() => {
    originalFetch = globalThis.fetch;
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('reserves up to the limit, then refuses, using the bearer token', async () => {
    const fake = fakeUpstash();
    globalThis.fetch = fake.fetch;
    const store = createRedisStore(BASE, TOKEN);
    expect(await store.reserve('a', 2, '2030-01-01')).toBe(true);
    expect(await store.reserve('a', 2, '2030-01-01')).toBe(true);
    expect(await store.reserve('a', 2, '2030-01-01')).toBe(false);
    expect(await store.reserve('b', 2, '2030-01-01')).toBe(true);
    expect(fake.authHeaders.every((h) => h === `Bearer ${TOKEN}`)).toBe(true);
  });

  it('gives a slot back on release and never below zero', async () => {
    globalThis.fetch = fakeUpstash().fetch;
    const store = createRedisStore(BASE, TOKEN);
    await store.reserve('a', 1, '2030-01-01');
    await store.release('a', '2030-01-01');
    await store.release('a', '2030-01-01');
    await store.release('never-seen', '2030-01-01');
    expect(await store.reserve('a', 1, '2030-01-01')).toBe(true);
    expect(await store.reserve('a', 1, '2030-01-01')).toBe(false);
  });

  it('keys by day, like the in-memory store', async () => {
    globalThis.fetch = fakeUpstash().fetch;
    const store = createRedisStore(BASE, TOKEN);
    await store.reserve('a', 1, '2030-01-01');
    expect(await store.reserve('a', 1, '2030-01-02')).toBe(true);
  });

  it('accepts a base URL with a trailing slash', async () => {
    const fake = fakeUpstash();
    globalThis.fetch = fake.fetch;
    const store = createRedisStore(`${BASE}/`, TOKEN);
    expect(await store.reserve('a', 1, '2030-01-01')).toBe(true);
  });

  it('throws when the endpoint answers with an error status', async () => {
    globalThis.fetch = vi.fn(async () => new Response('nope', { status: 500 })) as typeof fetch;
    const store = createRedisStore(BASE, TOKEN);
    await expect(store.reserve('a', 1, '2030-01-01')).rejects.toThrow(/HTTP 500/);
  });
});

describe('redisStoreFromEnv', () => {
  it('returns undefined when no connection variables are set', () => {
    expect(redisStoreFromEnv({})).toBeUndefined();
    expect(redisStoreFromEnv({ UPSTASH_REDIS_REST_URL: BASE })).toBeUndefined();
  });

  it('builds a store from the Upstash-native variable names', () => {
    expect(redisStoreFromEnv({ UPSTASH_REDIS_REST_URL: BASE, UPSTASH_REDIS_REST_TOKEN: TOKEN })).toBeDefined();
  });

  it("builds a store from Vercel's Marketplace KV_REST_API_* names", () => {
    expect(redisStoreFromEnv({ KV_REST_API_URL: BASE, KV_REST_API_TOKEN: TOKEN })).toBeDefined();
  });
});
