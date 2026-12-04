import { describe, expect, it } from 'vitest';
import { clientIpFrom, createMemoryStore, hashVisitor, parseCaps, utcDay } from '../../server/rate-limit';

describe('createMemoryStore', () => {
  it('reserves up to the limit, then refuses', async () => {
    const store = createMemoryStore();
    expect(await store.reserve('a', 2, '2030-01-01')).toBe(true);
    expect(await store.reserve('a', 2, '2030-01-01')).toBe(true);
    expect(await store.reserve('a', 2, '2030-01-01')).toBe(false);
    expect(await store.reserve('b', 2, '2030-01-01')).toBe(true);
  });

  it('gives a slot back on release and never goes below zero', async () => {
    const store = createMemoryStore();
    await store.reserve('a', 1, '2030-01-01');
    await store.release('a', '2030-01-01');
    await store.release('a', '2030-01-01');
    await store.release('never-seen', '2030-01-01');
    expect(await store.reserve('a', 1, '2030-01-01')).toBe(true);
    expect(await store.reserve('a', 1, '2030-01-01')).toBe(false);
  });

  it('refuses everything at a limit of 0', async () => {
    expect(await createMemoryStore().reserve('a', 0, '2030-01-01')).toBe(false);
  });

  it('counts each day separately and drops older days', async () => {
    const store = createMemoryStore();
    await store.reserve('a', 1, '2030-01-01');
    expect(await store.reserve('a', 1, '2030-01-02')).toBe(true);
    // day 1 was pruned when day 2 was used, so it starts empty again
    expect(await store.reserve('a', 1, '2030-01-01')).toBe(true);
  });
});

describe('utcDay', () => {
  it('formats the UTC date', () => {
    expect(utcDay(Date.UTC(2030, 4, 6, 23, 59, 59))).toBe('2030-05-06');
    expect(utcDay(Date.UTC(2030, 4, 7, 0, 0, 0))).toBe('2030-05-07');
  });
});

describe('hashVisitor', () => {
  it('returns 64 hex characters that are stable for the same inputs', async () => {
    const a = await hashVisitor('203.0.113.1', 'salt', '2030-01-01');
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(await hashVisitor('203.0.113.1', 'salt', '2030-01-01')).toBe(a);
  });

  it('changes with the ip, the salt and the day, and does not contain the ip', async () => {
    const base = await hashVisitor('203.0.113.1', 'salt', '2030-01-01');
    expect(await hashVisitor('203.0.113.2', 'salt', '2030-01-01')).not.toBe(base);
    expect(await hashVisitor('203.0.113.1', 'other', '2030-01-01')).not.toBe(base);
    expect(await hashVisitor('203.0.113.1', 'salt', '2030-01-02')).not.toBe(base);
    expect(base).not.toContain('203.0.113.1');
  });
});

describe('clientIpFrom', () => {
  const h = (init: Record<string, string>) => new Headers(init);

  it('prefers cf-connecting-ip, then x-real-ip, then the first x-forwarded-for entry', () => {
    expect(clientIpFrom(h({ 'cf-connecting-ip': '1.1.1.1', 'x-real-ip': '2.2.2.2', 'x-forwarded-for': '3.3.3.3' }))).toBe('1.1.1.1');
    expect(clientIpFrom(h({ 'x-real-ip': '2.2.2.2', 'x-forwarded-for': '3.3.3.3' }))).toBe('2.2.2.2');
    expect(clientIpFrom(h({ 'x-forwarded-for': ' 3.3.3.3 , 4.4.4.4' }))).toBe('3.3.3.3');
  });

  it("falls back to 'unknown'", () => {
    expect(clientIpFrom(h({}))).toBe('unknown');
    expect(clientIpFrom(h({ 'x-forwarded-for': ' ' }))).toBe('unknown');
  });
});

describe('parseCaps', () => {
  it('defaults to 3 per visitor and 100 global', () => {
    expect(parseCaps({})).toEqual({ perVisitor: 3, global: 100 });
    expect(parseCaps({ DAILY_CAP_PER_VISITOR: '', DAILY_CAP_GLOBAL: '  ' })).toEqual({ perVisitor: 3, global: 100 });
  });

  it('reads numbers, including 0, and ignores invalid values', () => {
    expect(parseCaps({ DAILY_CAP_PER_VISITOR: '5', DAILY_CAP_GLOBAL: '0' })).toEqual({ perVisitor: 5, global: 0 });
    expect(parseCaps({ DAILY_CAP_PER_VISITOR: '-1', DAILY_CAP_GLOBAL: 'abc' })).toEqual({ perVisitor: 3, global: 100 });
    expect(parseCaps({ DAILY_CAP_PER_VISITOR: '2.5' })).toEqual({ perVisitor: 3, global: 100 });
  });
});
