import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { describe, expect, it } from 'vitest';
import { createGenerateHandler } from '../../server/generate';
import { MAX_BODY_BYTES } from '../../src/shared/api';
import type { StreamLine } from '../../src/shared/api';
import { handleNodeRequest } from '../../tools/dev-api/node-adapter';

interface Recorded {
  status: number;
  headers: Record<string, string>;
  text: string;
  ended: boolean;
}

function fakeRes(): { res: ServerResponse; out: Recorded; close: () => void } {
  const out: Recorded = { status: 0, headers: {}, text: '', ended: false };
  let onClose: (() => void) | null = null;
  const decoder = new TextDecoder();
  const res = {
    get writableEnded() {
      return out.ended;
    },
    writeHead(status: number, headers: Record<string, string>) {
      out.status = status;
      out.headers = headers;
      return res;
    },
    flushHeaders() {},
    write(chunk: Uint8Array | string) {
      out.text += typeof chunk === 'string' ? chunk : decoder.decode(chunk);
      return true;
    },
    end() {
      out.ended = true;
    },
    on(event: string, cb: () => void) {
      if (event === 'close') onClose = cb;
      return res;
    },
  };
  return { res: res as unknown as ServerResponse, out, close: () => onClose?.() };
}

function fakeReq(method: string, body: string, headers: Record<string, string> = {}, remote = '198.51.100.5'): IncomingMessage {
  const stream = Readable.from(body.length > 0 ? [Buffer.from(body)] : []) as unknown as IncomingMessage;
  stream.method = method;
  stream.url = '/api/generate';
  stream.headers = { host: 'localhost:5173', ...headers };
  Object.defineProperty(stream, 'socket', { value: { remoteAddress: remote } });
  return stream;
}

describe('node adapter', () => {
  it('turns the request into a Request and pipes status, headers and body back', async () => {
    const seen: { method: string; url: string; ip: string | null; body: string }[] = [];
    const handler = async (request: Request) => {
      seen.push({
        method: request.method,
        url: request.url,
        ip: request.headers.get('x-forwarded-for'),
        body: await request.text(),
      });
      return new Response('hello', { status: 201, headers: { 'X-Test': 'yes' } });
    };
    const { res, out } = fakeRes();
    await handleNodeRequest(handler, fakeReq('POST', '{"prompt":"hi"}'), res);
    expect(seen).toEqual([
      { method: 'POST', url: 'http://localhost:5173/api/generate', ip: '198.51.100.5', body: '{"prompt":"hi"}' },
    ]);
    expect(out.status).toBe(201);
    expect(out.headers['x-test']).toBe('yes');
    expect(out.text).toBe('hello');
    expect(out.ended).toBe(true);
  });

  it('keeps an x-forwarded-for header that is already there', async () => {
    let ip: string | null = null;
    const handler = async (request: Request) => {
      ip = request.headers.get('x-forwarded-for');
      return new Response(null, { status: 204 });
    };
    const { res, out } = fakeRes();
    await handleNodeRequest(handler, fakeReq('GET', '', { 'x-forwarded-for': '203.0.113.9' }), res);
    expect(ip).toBe('203.0.113.9');
    expect(out.status).toBe(204);
    expect(out.ended).toBe(true);
  });

  it('buffers at most MAX_BODY_BYTES + 1 bytes so the handler can answer 413', async () => {
    const sizes: number[] = [];
    const handler = async (request: Request) => {
      sizes.push((await request.arrayBuffer()).byteLength);
      return new Response('ok');
    };
    const { res } = fakeRes();
    await handleNodeRequest(handler, fakeReq('POST', 'x'.repeat(MAX_BODY_BYTES * 5)), res);
    expect(sizes).toEqual([MAX_BODY_BYTES + 1]);

    const { res: res2, out } = fakeRes();
    const real = createGenerateHandler({ env: {}, logger: () => undefined });
    await handleNodeRequest(real, fakeReq('POST', 'x'.repeat(MAX_BODY_BYTES * 5)), res2);
    expect(out.status).toBe(413);
    expect(out.headers.Connection).toBe('close');
  });

  it('serves the real generate handler: 405 and a streamed NDJSON result', async () => {
    const real = createGenerateHandler({ env: {}, logger: () => undefined });
    const get = fakeRes();
    await handleNodeRequest(real, fakeReq('GET', ''), get.res);
    expect(get.out.status).toBe(405);
    expect(get.out.headers.allow).toBe('POST');

    const post = fakeRes();
    await handleNodeRequest(real, fakeReq('POST', JSON.stringify({ prompt: 'a ball' })), post.res);
    expect(post.out.status).toBe(200);
    const lines = post.out.text.split('\n').filter((l) => l !== '').map((l) => JSON.parse(l) as StreamLine);
    expect(lines[lines.length - 1]?.type).toBe('result');
    expect(post.out.ended).toBe(true);
  });

  it('stops writing and cancels the body when the client disconnects', async () => {
    let cancelled = false;
    const handler = async () => {
      const body = new ReadableStream<Uint8Array>({
        pull: async (controller) => {
          await new Promise((resolve) => setTimeout(resolve, 10));
          controller.enqueue(new TextEncoder().encode('tick\n'));
        },
        cancel() {
          cancelled = true;
        },
      });
      return new Response(body, { status: 200 });
    };
    const { res, out, close } = fakeRes();
    const pending = handleNodeRequest(handler, fakeReq('GET', ''), res);
    await new Promise((resolve) => setTimeout(resolve, 35));
    close();
    await pending;
    const written = out.text;
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(out.text).toBe(written);
    expect(written.length).toBeGreaterThan(0);
    expect(cancelled).toBe(true);
  });
});
