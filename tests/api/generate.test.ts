import { describe, expect, it } from 'vitest';
import { createGenerateHandler } from '../../server/generate';
import type { GenerateHandlerOptions } from '../../server/generate';
import { createMemoryStore, hashVisitor, utcDay } from '../../server/rate-limit';
import type { RateLimitStore } from '../../server/rate-limit';
import { runHeadless } from '../../src/harness/headless';
import { GHOST_RESTING_MESSAGE } from '../../src/llm';
import { MOCK_SOURCE } from '../../src/llm/mock';
import { MAX_BODY_BYTES, NDJSON_CONTENT_TYPE, base64ToBytes } from '../../src/shared/api';
import type { GenerateErrorBody, StreamLine } from '../../src/shared/api';

interface Reply {
  status: number;
  headers: Headers;
  text: string;
  lines: StreamLine[];
  json: GenerateErrorBody | null;
}

const URL_ = 'http://localhost/api/generate';
const silent = (): void => undefined;

async function read(response: Response): Promise<Reply> {
  const text = await response.text();
  const streaming = response.status === 200;
  return {
    status: response.status,
    headers: response.headers,
    text,
    lines: streaming ? text.split('\n').filter((l) => l !== '').map((l) => JSON.parse(l) as StreamLine) : [],
    json: streaming ? null : (JSON.parse(text) as GenerateErrorBody),
  };
}

function options(extra: Partial<GenerateHandlerOptions> = {}): GenerateHandlerOptions {
  return { env: {}, logger: silent, ...extra };
}

async function call(
  method: string,
  body: string,
  opts: GenerateHandlerOptions = options(),
  headers: Record<string, string> = {},
): Promise<Reply> {
  const init: RequestInit = { method, headers };
  if (method !== 'GET') init.body = body;
  return read(await createGenerateHandler(opts)(new Request(URL_, init)));
}

/** One handler shared by several calls, so the store and its counts carry over. */
function session(opts: GenerateHandlerOptions) {
  const handler = createGenerateHandler(opts);
  return (prompt: unknown, ip = '203.0.113.1'): Promise<Reply> =>
    handler(
      new Request(URL_, {
        method: 'POST',
        headers: { 'x-forwarded-for': ip },
        body: JSON.stringify({ prompt }),
      }),
    ).then(read);
}

const post = (prompt: unknown, opts?: GenerateHandlerOptions) => call('POST', JSON.stringify({ prompt }), opts);

/** A provider that is not flagged offline: stands in for a live model without any network. */
const liveProvider = (source: string = MOCK_SOURCE) => ({
  name: 'fake-live',
  offline: false,
  generate: async () => source,
});

const lastResult = (r: Reply) => {
  const last = r.lines[r.lines.length - 1];
  if (last?.type !== 'result') throw new Error('expected a result line');
  return last.result;
};

describe('generate handler: stream', () => {
  it('streams progress lines then an offline mock result that passes the headless harness', async () => {
    const r = await post('a bouncing ball');
    expect(r.status).toBe(200);
    expect(r.headers.get('Content-Type')).toBe(NDJSON_CONTENT_TYPE);
    const progress = r.lines.filter((l) => l.type === 'progress');
    expect(progress.length).toBeGreaterThanOrEqual(3);
    const result = lastResult(r);
    if (!result.ok) throw new Error('expected a successful result');
    expect(result.provider).toBe('mock');
    expect(result.offline).toBe(true);
    expect(result.origin).toBe('offline stand-in, not generated just now');
    expect(result.log.length).toBe(progress.length);
    expect(runHeadless(base64ToBytes(result.romBase64)).passed).toBe(true);
    expect(r.lines.slice(0, -1).every((l) => l.type === 'progress')).toBe(true);
  });

  it('reports a non-offline provider as live', async () => {
    const r = await post('a bouncing ball', options({ chainOptions: { mockProvider: liveProvider() } }));
    const result = lastResult(r);
    expect(result.offline).toBe(false);
    if (result.ok) expect(result.origin).toBe('generated just now by fake-live');
  });

  it('returns a result with ok: false for an empty prompt', async () => {
    const r = await post('   ');
    expect(r.status).toBe(200);
    const result = lastResult(r);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.lastSource).toBeNull();
  });

  it('honors the delay between progress lines and still ends with a result', async () => {
    const started = Date.now();
    const r = await post('a bouncing ball', options({ delayMs: 20 }));
    const progress = r.lines.filter((l) => l.type === 'progress').length;
    expect(Date.now() - started).toBeGreaterThanOrEqual((progress - 1) * 20 - 5);
    expect(r.lines[r.lines.length - 1]?.type).toBe('result');
  });

  it('finishes its work and logs even when the client cancels the stream', async () => {
    const logged = new Promise<string>((resolve) => {
      const handler = createGenerateHandler(options({ delayMs: 10, logger: resolve }));
      void handler(new Request(URL_, { method: 'POST', body: JSON.stringify({ prompt: 'a ball' }) })).then(
        async (response) => {
          const reader = response.body?.getReader();
          await reader?.read();
          await reader?.cancel();
        },
      );
    });
    expect(JSON.parse(await logged)).toMatchObject({ event: 'generate', outcome: 'ok', success: true });
  });
});

describe('generate handler: validation', () => {
  it('answers non-POST methods with 405 and Allow: POST', async () => {
    const r = await call('GET', '');
    expect(r.status).toBe(405);
    expect(r.headers.get('Allow')).toBe('POST');
  });

  it('answers 400 for bad JSON, a missing prompt and a non-string prompt', async () => {
    expect((await call('POST', '{nope')).status).toBe(400);
    expect((await call('POST', '{}')).status).toBe(400);
    expect((await call('POST', 'null')).status).toBe(400);
    expect((await post(42)).status).toBe(400);
  });

  it('answers 413 when the body is over 2048 bytes', async () => {
    const r = await call('POST', JSON.stringify({ prompt: 'x'.repeat(MAX_BODY_BYTES) }));
    expect(r.status).toBe(413);
  });

  it('answers 413 from a declared content-length without reading the body', async () => {
    const r = await call('POST', '{}', options(), { 'content-length': String(MAX_BODY_BYTES + 1) });
    expect(r.status).toBe(413);
  });

  it('counts the body size in bytes, not characters', async () => {
    const pad = Math.floor((MAX_BODY_BYTES - JSON.stringify({ prompt: '' }).length) / 3);
    expect((await post('€'.repeat(pad))).status).toBe(200);
    expect((await post('€'.repeat(pad + 1))).status).toBe(413);
  });

  it('accepts a body of exactly 2048 bytes', async () => {
    const pad = MAX_BODY_BYTES - JSON.stringify({ prompt: '' }).length;
    expect((await post('x'.repeat(pad))).status).toBe(200);
  });

  it('cuts the prompt to 200 characters and strips control characters before the model sees it', async () => {
    const seen: string[] = [];
    const spy = {
      name: 'spy',
      offline: true,
      generate: async (input: { user: string }) => {
        seen.push(input.user);
        return MOCK_SOURCE;
      },
    };
    await post('a\u0007b\u0000 ' + 'x'.repeat(300), options({ chainOptions: { mockProvider: spy } }));
    expect(seen[0]).toContain('x'.repeat(190));
    expect(seen[0]).not.toContain('x'.repeat(201));
    expect(seen[0]).not.toMatch(/[\u0000-\u0008]/);
  });
});

describe('generate handler: daily caps', () => {
  const live = { mockProvider: liveProvider() };

  it('allows 3 live generations per visitor, then answers 429 pointing to the gallery', async () => {
    const run = session(options({ chainOptions: live }));
    for (let i = 0; i < 3; i++) expect((await run('a ball')).status).toBe(200);
    const blocked = await run('a ball');
    expect(blocked.status).toBe(429);
    expect(blocked.json?.code).toBe('visitor-cap');
    expect(blocked.json?.error).toMatch(/gallery/i);
    expect(blocked.headers.get('Content-Type')).toBe('application/json');
    // another visitor is not affected
    expect((await run('a ball', '203.0.113.2')).status).toBe(200);
  });

  it('honors DAILY_CAP_PER_VISITOR', async () => {
    const run = session(options({ env: { DAILY_CAP_PER_VISITOR: '1' }, chainOptions: live }));
    expect((await run('a ball')).status).toBe(200);
    expect((await run('a ball')).status).toBe(429);
  });

  it('stops everyone at the global cap and gives the visitor slot back', async () => {
    const calls: string[] = [];
    const inner = createMemoryStore();
    const store: RateLimitStore = {
      reserve: (key, limit, day) => inner.reserve(key, limit, day),
      release: (key, day) => {
        calls.push(key);
        return inner.release(key, day);
      },
    };
    const run = session(options({ env: { DAILY_CAP_GLOBAL: '2' }, chainOptions: live, store }));
    expect((await run('a ball', '10.0.0.1')).status).toBe(200);
    expect((await run('a ball', '10.0.0.2')).status).toBe(200);
    const blocked = await run('a ball', '10.0.0.3');
    expect(blocked.status).toBe(429);
    expect(blocked.json?.code).toBe('global-cap');
    expect(blocked.json?.error).toMatch(/gallery/i);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatch(/^visitor:/);
  });

  it('blocks live generation when DAILY_CAP_GLOBAL is 0', async () => {
    const r = await post('a ball', options({ env: { DAILY_CAP_GLOBAL: '0' } }));
    expect(r.status).toBe(429);
    expect(r.json?.code).toBe('global-cap');
  });

  it('falls back to a global cap of 100 when the value is blank or invalid', async () => {
    const run = session(options({ env: { DAILY_CAP_GLOBAL: 'lots', DAILY_CAP_PER_VISITOR: '1000' }, chainOptions: live }));
    for (let i = 0; i < 5; i++) expect((await run('a ball', `10.0.1.${i}`)).status).toBe(200);
  });

  it('starts fresh on the next UTC day', async () => {
    let now = Date.UTC(2030, 0, 1, 23, 59, 0);
    const run = session(options({ env: { DAILY_CAP_PER_VISITOR: '1' }, chainOptions: live, now: () => now }));
    expect((await run('a ball')).status).toBe(200);
    expect((await run('a ball')).status).toBe(429);
    now = Date.UTC(2030, 0, 2, 0, 1, 0);
    expect((await run('a ball')).status).toBe(200);
  });

  it('does not count offline mock results', async () => {
    const run = session(options({ env: { DAILY_CAP_PER_VISITOR: '1', DAILY_CAP_GLOBAL: '1' } }));
    for (let i = 0; i < 4; i++) {
      const r = await run('a ball');
      expect(r.status).toBe(200);
      expect(lastResult(r).offline).toBe(true);
    }
  });

  it('counts offline results only when RATE_LIMIT_COUNT_OFFLINE=1', async () => {
    const run = session(options({ env: { DAILY_CAP_PER_VISITOR: '1', RATE_LIMIT_COUNT_OFFLINE: '1' } }));
    expect((await run('a ball')).status).toBe(200);
    expect((await run('a ball')).status).toBe(429);
  });

  it('keeps the slot after a live failure', async () => {
    const broken = { mockProvider: liveProvider(': main\n  this is not octo\n') };
    const run = session(options({ env: { DAILY_CAP_PER_VISITOR: '1' }, chainOptions: broken }));
    const first = await run('a ball');
    const result = lastResult(first);
    expect(result.ok).toBe(false);
    expect(result.offline).toBe(false);
    expect((await run('a ball')).status).toBe(429);
  });

  it('does not use a slot for an empty prompt', async () => {
    const run = session(options({ env: { DAILY_CAP_PER_VISITOR: '1' }, chainOptions: live }));
    expect((await run('   ')).status).toBe(200);
    expect((await run('a ball')).status).toBe(200);
    expect((await run('a ball')).status).toBe(429);
  });

  it('shares one bucket among visitors with no IP header, and reads cf-connecting-ip first', async () => {
    const handler = createGenerateHandler(options({ env: { DAILY_CAP_PER_VISITOR: '1' }, chainOptions: live }));
    const send = (headers: Record<string, string>) =>
      handler(new Request(URL_, { method: 'POST', headers, body: JSON.stringify({ prompt: 'a ball' }) })).then(read);
    expect((await send({})).status).toBe(200);
    expect((await send({})).status).toBe(429);
    expect((await send({ 'cf-connecting-ip': '198.51.100.9', 'x-forwarded-for': '1.1.1.1' })).status).toBe(200);
    expect((await send({ 'cf-connecting-ip': '198.51.100.9', 'x-forwarded-for': '2.2.2.2' })).status).toBe(429);
  });
});

describe('generate handler: privacy and secrets', () => {
  const ip = '203.0.113.77';
  const salt = 'salt-secret-xyz';
  const key = 'sk-test-secret';

  it('logs one line per request with no IP, visitor hash, prompt or key', async () => {
    const lines: string[] = [];
    const logger = (line: string) => lines.push(line);
    const env = { VISITOR_HASH_SALT: salt, GROQ_API_KEY: key, DAILY_CAP_PER_VISITOR: '1' };
    const run = session({ env, logger, chainOptions: { mockProvider: liveProvider() } });
    const ok = await run('purple secretprompt dragon', ip);
    const capped = await run('purple secretprompt dragon', ip);
    expect(ok.status).toBe(200);
    expect(capped.status).toBe(429);

    expect(lines).toHaveLength(2);
    const hash = await hashVisitor(ip, salt, utcDay(Date.now()));
    for (const text of [...lines, ok.text.replace(/purple secretprompt dragon/g, ''), capped.text]) {
      expect(text).not.toContain(ip);
      expect(text).not.toContain(hash);
      expect(text).not.toContain(salt);
      expect(text).not.toContain(key);
    }
    for (const line of lines) expect(line).not.toContain('secretprompt');
    expect(JSON.parse(lines[0] as string)).toEqual({
      event: 'generate',
      provider: 'fake-live',
      attempts: 1,
      success: true,
      offline: false,
      outcome: 'ok',
    });
    expect(JSON.parse(lines[1] as string)).toMatchObject({ outcome: 'visitor-cap', success: false });
  });

  it('never streams a key, even when a provider fails with 429 and echoes it', async () => {
    const fetchFn = async () => new Response(`rate limit exceeded for key ${key}`, { status: 429 });
    const r = await post(
      'a bouncing ball',
      options({ env: { GEMINI_API_KEY: key, GEMINI_MODEL: 'test-model' }, chainOptions: { fetchFn } }),
    );
    expect(r.status).toBe(200);
    expect(r.text).not.toContain(key);
    const result = lastResult(r);
    expect(result.offline).toBe(true);
  });

  it('removes a key from a line even if one slips into model output', async () => {
    const mockProvider = { name: 'mock', offline: true, generate: async () => ': main\n  ' + key + '\n' };
    const r = await post('a bouncing ball', options({ env: { GROQ_API_KEY: key }, chainOptions: { mockProvider } }));
    expect(r.text).not.toContain(key);
    expect(r.text).toContain('[redacted]');
  });

  it('sends the ghost-resting message when every provider fails, with no key in it', async () => {
    const mockProvider = {
      name: 'mock',
      offline: true,
      generate: async (): Promise<string> => {
        throw new Error(`boom ${key}`);
      },
    };
    const lines: string[] = [];
    const r = await post(
      'a ball',
      options({ env: { GROQ_API_KEY: key }, chainOptions: { mockProvider }, logger: (l) => lines.push(l) }),
    );
    expect(r.status).toBe(200);
    // The loop turns AllProvidersFailedError into a failure result, so the message arrives there.
    const result = lastResult(r);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toContain(GHOST_RESTING_MESSAGE);
      expect(result.provider).toBeNull();
    }
    expect(r.text).not.toContain(key);
    expect(JSON.parse(lines[0] as string)).toMatchObject({ outcome: 'failed', success: false, provider: null });
  });
});

describe('default export', () => {
  it('is a Web-standard fetch handler, the shape Vercel looks for in an /api file', async () => {
    const mod = (await import('../../server/generate')) as { default: { fetch(request: Request): Promise<Response> } };
    expect(typeof mod.default.fetch).toBe('function');
    const response = await mod.default.fetch(new Request(URL_, { method: 'GET' }));
    expect(response.status).toBe(405); // no provider keys are set in this test run; GET alone is enough to check the shape
  });
});
