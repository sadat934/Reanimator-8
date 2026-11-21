// Daily caps for POST /api/generate. SERVER-SIDE ONLY. Web standard APIs only (no node: imports).
//
// The store counts live generations per UTC day. One key is used per visitor (a salted hash of the
// IP, never the IP itself) and one key for the whole site.
//
// LIMITATION: createMemoryStore keeps counts in this process only. They reset on every restart and
// are not shared between instances, so on a serverless host each instance counts on its own. That is
// fine for local development and a single long-running process. A deployed host needs a persistent,
// shared store (for example a key-value database) chosen at deployment time, behind RateLimitStore.

export interface RateLimitStore {
  /** Takes one slot for `key` on `day` when fewer than `limit` are used. Returns false when full. */
  reserve(key: string, limit: number, day: string): Promise<boolean>;
  /** Gives one slot back (never below zero). */
  release(key: string, day: string): Promise<void>;
}

/** The UTC calendar day for an epoch-millisecond timestamp, as YYYY-MM-DD. */
export function utcDay(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

/** In-memory store keyed by UTC day. Days before the one being used are dropped. */
export function createMemoryStore(): RateLimitStore {
  const days = new Map<string, Map<string, number>>();

  const prune = (day: string): void => {
    for (const known of days.keys()) if (known < day) days.delete(known);
  };

  return {
    async reserve(key, limit, day) {
      prune(day);
      let counts = days.get(day);
      if (!counts) {
        counts = new Map();
        days.set(day, counts);
      }
      const used = counts.get(key) ?? 0;
      if (used >= limit) return false;
      counts.set(key, used + 1);
      return true;
    },
    async release(key, day) {
      const counts = days.get(day);
      const used = counts?.get(key) ?? 0;
      if (counts && used > 0) counts.set(key, used - 1);
    },
  };
}

const encoder = new TextEncoder();

/**
 * Hex HMAC-SHA256 of the client IP, keyed by `salt` and bound to the day. The result is only used as
 * a store key. It is never logged and never sent to the client.
 */
export async function hashVisitor(ip: string, salt: string, day: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', encoder.encode(salt), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  const mac = await crypto.subtle.sign('HMAC', key, encoder.encode(`${day}|${ip}`));
  return Array.from(new Uint8Array(mac), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Best guess at the client IP from proxy headers, else 'unknown' (all such visitors share one bucket). */
export function clientIpFrom(headers: Headers): string {
  const direct = headers.get('cf-connecting-ip')?.trim() || headers.get('x-real-ip')?.trim();
  if (direct) return direct;
  const first = headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return first || 'unknown';
}

export interface Caps {
  perVisitor: number;
  global: number;
}

export const DEFAULT_CAP_PER_VISITOR = 3;
export const DEFAULT_CAP_GLOBAL = 100;

function parseCap(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  return Number.isInteger(value) && value >= 0 ? value : fallback;
}

/** Reads DAILY_CAP_PER_VISITOR (default 3) and DAILY_CAP_GLOBAL (default 100). A cap of 0 blocks live generation. */
export function parseCaps(env: Record<string, string | undefined>): Caps {
  return {
    perVisitor: parseCap(env.DAILY_CAP_PER_VISITOR, DEFAULT_CAP_PER_VISITOR),
    global: parseCap(env.DAILY_CAP_GLOBAL, DEFAULT_CAP_GLOBAL),
  };
}
