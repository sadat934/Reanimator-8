// Bridges Node's http objects to the portable fetch-style handler in server/generate.ts.
// Local use only (Vite dev and preview servers). SERVER-SIDE ONLY.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { MAX_BODY_BYTES } from '../../src/shared/api.ts';

export type FetchHandler = (request: Request) => Promise<Response>;

/** Reads at most MAX_BODY_BYTES + 1 bytes, so the handler can see that the body is too large. */
async function bufferBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer);
    chunks.push(buf);
    size += buf.length;
    if (size > MAX_BODY_BYTES) break;
  }
  return Buffer.concat(chunks).subarray(0, MAX_BODY_BYTES + 1);
}

function headersFrom(req: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value]) headers.append(name, item);
  }
  // The handler reads the client IP from proxy headers. Locally the socket address is the only source.
  if (!headers.has('x-forwarded-for') && req.socket?.remoteAddress) {
    headers.set('x-forwarded-for', req.socket.remoteAddress);
  }
  return headers;
}

async function toRequest(req: IncomingMessage): Promise<Request> {
  const method = req.method ?? 'GET';
  const url = `http://${req.headers.host ?? 'localhost'}${req.url ?? '/'}`;
  const hasBody = method !== 'GET' && method !== 'HEAD';
  const init: RequestInit = { method, headers: headersFrom(req) };
  if (hasBody) {
    // The declared length may exceed what was buffered when the body was cut short.
    const body = await bufferBody(req);
    (init.headers as Headers).delete('content-length');
    init.body = new Uint8Array(body);
  }
  return new Request(url, init);
}

/** Runs `handler` for one Node request and pipes its Response to `res`. Stops reading if the client leaves. */
export async function handleNodeRequest(handler: FetchHandler, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const response = await handler(await toRequest(req));
  const headers: Record<string, string> = {};
  response.headers.forEach((value, name) => {
    headers[name] = value;
  });
  if (response.status === 413) headers.Connection = 'close';
  res.writeHead(response.status, headers);
  res.flushHeaders?.();

  if (response.body === null) {
    res.end();
    return;
  }
  const reader = response.body.getReader();
  let closed = false;
  res.on('close', () => {
    closed = true;
    void reader.cancel().catch(() => undefined);
  });
  try {
    while (!closed) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!closed) res.write(value);
    }
  } catch {
    // The stream was cancelled by a disconnect, or failed. Either way, end below.
  }
  if (!res.writableEnded) res.end();
}
