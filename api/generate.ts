// POST /api/generate (see docs/API.md). SERVER-SIDE ONLY.
// Portable: takes a standard Request and returns a standard Response. It uses only Web APIs and
// src modules, with no node: imports, so a Vite middleware, a Node server and an edge or serverless
// host can all call the same function (the Node bridge for local use is tools/dev-api/node-adapter.ts).
//
// Runs the real reanimate loop with the provider chain and streams NDJSON lines. Daily caps are
// checked first (see rate-limit.ts). Keys come from `env` and never reach the output: every line is
// scrubbed before it is written. Logs never contain the IP, the visitor hash, the prompt or a key.
import { AllProvidersFailedError, GHOST_RESTING_MESSAGE, createProviderChain } from '../src/llm';
import type { ChainOptions, Env } from '../src/llm';
import { sanitizeUserText } from '../src/llm/prompt';
import { reanimate } from '../src/loop/reanimate';
import type { ProgressEvent, ReanimateResult } from '../src/loop/reanimate';
import { MAX_BODY_BYTES, NDJSON_CONTENT_TYPE, bytesToBase64 } from '../src/shared/api';
import type { GenerateErrorBody, GenerateResultBody, StreamLine } from '../src/shared/api';
import { clientIpFrom, createMemoryStore, hashVisitor, parseCaps, utcDay } from './rate-limit';
import type { RateLimitStore } from './rate-limit';
import { redisStoreFromEnv } from './redis-store';

export interface GenerateLogEntry {
  event: 'generate';
  provider: string | null;
  attempts: number;
  success: boolean;
  offline: boolean;
  outcome: 'ok' | 'failed' | 'error' | 'visitor-cap' | 'global-cap';
}

export interface GenerateHandlerOptions {
  env: Env;
  /** Passed to createProviderChain. Tests inject a fake fetch here. */
  chainOptions?: ChainOptions;
  /** Where daily counts live. Defaults to a new in-memory store (see rate-limit.ts for its limits). */
  store?: RateLimitStore;
  /** Clock in epoch milliseconds. Defaults to Date.now. */
  now?: () => number;
  /** Receives one JSON line per request. Defaults to console.log. */
  logger?: (line: string) => void;
  /** Pause before each progress line after the first. Defaults to env.DEV_API_DELAY_MS, else 0. */
  delayMs?: number;
}

export type GenerateHandler = (request: Request) => Promise<Response>;

const GENERIC_ERROR = 'Something went wrong on the server. Try again.';
const GALLERY_HINT = 'The gallery below works without a daily limit.';
const VISITOR_CAP_MESSAGE = `You have used today's live generations. ${GALLERY_HINT}`;
const GLOBAL_CAP_MESSAGE = `The ghost has reached today's limit of live generations for everyone. ${GALLERY_HINT}`;
const GLOBAL_KEY = 'global';
const encoder = new TextEncoder();

function json(status: number, body: GenerateErrorBody, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache', ...extra },
  });
}

type BodyResult = { ok: true; text: string } | { ok: false };

/** Reads the body as text, giving up as soon as it passes MAX_BODY_BYTES. */
async function readBody(request: Request): Promise<BodyResult> {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return { ok: false };
  if (request.body === null) return { ok: true, text: '' };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      return { ok: false };
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    all.set(chunk, offset);
    offset += chunk.length;
  }
  return { ok: true, text: new TextDecoder().decode(all) };
}

function parsePrompt(text: string): string | null {
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value === 'object' && value !== null && 'prompt' in value) {
      const prompt = (value as { prompt: unknown }).prompt;
      if (typeof prompt === 'string') return prompt;
    }
  } catch {
    // fall through: invalid JSON is a 400
  }
  return null;
}

function toResultBody(result: ReanimateResult): GenerateResultBody {
  if (result.ok) {
    return {
      ok: true,
      source: result.source,
      romBase64: bytesToBase64(result.rom),
      report: result.report,
      provider: result.provider,
      attempts: result.attempts,
      offline: result.offline,
      origin: result.origin,
      log: result.log,
    };
  }
  return {
    ok: false,
    message: result.message,
    attempts: result.attempts,
    lastProblem: result.lastProblem,
    lastSource: result.lastSource,
    provider: result.provider,
    offline: result.offline,
    log: result.log,
  };
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function resolveDelay(options: GenerateHandlerOptions): number {
  const value = options.delayMs ?? Number(options.env.DEV_API_DELAY_MS ?? 0);
  return Number.isFinite(value) && value > 0 ? Math.min(value, 5000) : 0;
}

/** Secret values to remove from every outgoing line: any non-empty *_API_KEY in env. */
function secretsOf(env: Env): string[] {
  return Object.entries(env)
    .filter(([name, value]) => /_API_KEY$/i.test(name) && typeof value === 'string' && value !== '')
    .map(([, value]) => value as string);
}

/** A per-instance fallback salt, used only when VISITOR_HASH_SALT is not set. */
function randomSalt(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function createGenerateHandler(options: GenerateHandlerOptions): GenerateHandler {
  const { env } = options;
  const delayMs = resolveDelay(options);
  const secrets = secretsOf(env);
  const scrub = (text: string): string => secrets.reduce((acc, key) => acc.split(key).join('[redacted]'), text);
  const store = options.store ?? createMemoryStore();
  const now = options.now ?? Date.now;
  const log = options.logger ?? ((line: string) => console.log(line));
  const caps = parseCaps(env);
  const salt = env.VISITOR_HASH_SALT?.trim() || randomSalt();
  const countOffline = env.RATE_LIMIT_COUNT_OFFLINE === '1';

  const emit = (entry: Omit<GenerateLogEntry, 'event'>): void => log(JSON.stringify({ event: 'generate', ...entry }));

  return async (request) => {
    if (request.method !== 'POST') return json(405, { error: 'Use POST.' }, { Allow: 'POST' });

    const body = await readBody(request);
    if (!body.ok) return json(413, { error: `Request body is larger than ${MAX_BODY_BYTES} bytes.` });
    const rawPrompt = parsePrompt(body.text);
    if (rawPrompt === null) return json(400, { error: 'Send JSON like {"prompt": "a bouncing ball"}.' });
    const prompt = sanitizeUserText(rawPrompt);

    // An empty prompt never reaches a provider, so it does not use a slot.
    const day = utcDay(now());
    const visitorKey = prompt === '' ? '' : `visitor:${await hashVisitor(clientIpFrom(request.headers), salt, day)}`;
    let reserved = false;
    if (prompt !== '') {
      if (!(await store.reserve(visitorKey, caps.perVisitor, day))) {
        emit({ provider: null, attempts: 0, success: false, offline: false, outcome: 'visitor-cap' });
        return json(429, { error: VISITOR_CAP_MESSAGE, code: 'visitor-cap' });
      }
      if (!(await store.reserve(GLOBAL_KEY, caps.global, day))) {
        await store.release(visitorKey, day);
        emit({ provider: null, attempts: 0, success: false, offline: false, outcome: 'global-cap' });
        return json(429, { error: GLOBAL_CAP_MESSAGE, code: 'global-cap' });
      }
      reserved = true;
    }
    const releaseSlots = async (): Promise<void> => {
      if (!reserved) return;
      reserved = false;
      await store.release(visitorKey, day);
      await store.release(GLOBAL_KEY, day);
    };

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let closed = false;
        const write = (line: StreamLine): void => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(`${scrub(JSON.stringify(line))}\n`));
          } catch {
            closed = true;
          }
        };

        // reanimate reports progress synchronously, so lines are queued to allow the optional delay.
        let queue: Promise<void> = Promise.resolve();
        let sent = 0;
        const onProgress = (event: ProgressEvent): void => {
          const first = sent++ === 0;
          queue = queue.then(async () => {
            if (!first && delayMs > 0) await sleep(delayMs);
            write({ type: 'progress', event });
          });
        };

        try {
          const chain = createProviderChain(env, options.chainOptions);
          const result = await reanimate(prompt, { provider: chain, onProgress });
          await queue;
          // Offline stand-ins cost nothing, so they do not count. Live failures keep the slot.
          if (result.offline && !countOffline) await releaseSlots();
          emit({
            provider: result.provider,
            attempts: result.attempts,
            success: result.ok,
            offline: result.offline,
            outcome: result.ok ? 'ok' : 'failed',
          });
          write({ type: 'result', result: toResultBody(result) });
        } catch (error) {
          // The raw error text could contain request details, so only a fixed message is sent.
          await queue.catch(() => undefined);
          emit({ provider: null, attempts: 0, success: false, offline: false, outcome: 'error' });
          write({
            type: 'error',
            message: error instanceof AllProvidersFailedError ? GHOST_RESTING_MESSAGE : GENERIC_ERROR,
          });
        }
        if (!closed) {
          closed = true;
          controller.close();
        }
      },
    });

    return new Response(stream, {
      status: 200,
      headers: { 'Content-Type': NDJSON_CONTENT_TYPE, 'Cache-Control': 'no-cache' },
    });
  };
}

let shared: GenerateHandler | null = null;

/**
 * Default export in the Web-standard `fetch` shape Vercel's Node.js runtime looks for in an
 * `/api` file (see "Node.js runtime" in Vercel's docs). Reads process.env if the runtime has one,
 * and picks a persistent Redis store when Upstash's connection variables are present, else the
 * in-memory store (fine for local development, not for a multi-instance deployment: see
 * docs/DEPLOY.md and the limitation note in rate-limit.ts).
 */
export default {
  fetch(request: Request): Promise<Response> {
    const env = (globalThis as { process?: { env?: Env } }).process?.env ?? {};
    shared ??= createGenerateHandler({ env, store: redisStoreFromEnv(env) });
    return shared(request);
  },
};
