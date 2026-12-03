// Tests for the visual-pass modules: attract mode, gallery previews, repair-loop lights,
// plain-language status, the keypad layout and one-shot sound effects.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Chip8 } from '../../src/emulator';
import { MAX_ATTEMPTS as LOOP_MAX_ATTEMPTS } from '../../src/loop/reanimate';
import type { ProgressEvent } from '../../src/shared/api';
import { base64ToBytes } from '../../src/shared/api';
import { ATTRACT_TITLES, attractPlaylist } from '../../src/ui/attract';
import { createAudioController, type AudioContextLike } from '../../src/ui/audio';
import { loadGallery } from '../../src/ui/gallery';
import { KEY_TO_HEX, KEYPAD_LAYOUT } from '../../src/ui/keymap';
import { plainStatus } from '../../src/ui/player';
import { previewFrame } from '../../src/ui/preview';
import { initialStages, MAX_ATTEMPTS, stagesAbort, stagesReduce, type StageView } from '../../src/ui/stages';

const GALLERY_DIR = join(process.cwd(), 'gallery');
const gallery = loadGallery(
  Object.fromEntries(
    readdirSync(GALLERY_DIR)
      .filter((name) => name.endsWith('.json'))
      .map((name) => [name, JSON.parse(readFileSync(join(GALLERY_DIR, name), 'utf8')) as unknown]),
  ),
);
const lit = (d: Uint8Array): number => d.reduce((s, p) => s + (p ? 1 : 0), 0);

describe('attract mode', () => {
  it('finds every attract title in the shipped gallery', () => {
    expect(gallery.errors).toEqual([]);
    expect(attractPlaylist(gallery.entries).map((e) => e.title)).toEqual([...ATTRACT_TITLES]);
  });

  it('skips titles that are missing', () => {
    expect(attractPlaylist([])).toEqual([]);
  });

  it('only picks games that keep moving with no key presses', () => {
    for (const entry of attractPlaylist(gallery.entries)) {
      const machine = new Chip8();
      machine.loadRom(base64ToBytes(entry.romBase64));
      let previous = '';
      let changes = 0;
      for (let frame = 0; frame < 600; frame++) {
        machine.runFrame();
        const now = machine.getDisplay().join('');
        if (now !== previous) changes++;
        previous = now;
      }
      expect(machine.getStatus().crashed, entry.title).toBe(false);
      expect(changes, entry.title).toBeGreaterThan(100);
    }
  });
});

describe('gallery previews', () => {
  it('draws something for every shipped game', () => {
    for (const entry of gallery.entries) {
      expect(lit(previewFrame(base64ToBytes(entry.romBase64))), entry.title).toBeGreaterThan(0);
    }
  });

  it('is deterministic', () => {
    const rom = base64ToBytes(gallery.entries[0]!.romBase64);
    expect(previewFrame(rom)).toEqual(previewFrame(rom));
  });

  it('returns a blank 64x32 display for a ROM that never draws', () => {
    const loop = Uint8Array.from([0x12, 0x00]); // jump 0x200 forever
    const frame = previewFrame(loop, 30);
    expect(frame.length).toBe(64 * 32);
    expect(lit(frame)).toBe(0);
  });
});

const ev = (attempt: number, kind: ProgressEvent['kind']): ProgressEvent => ({ attempt, kind, message: '' });
const run = (events: ProgressEvent[]): StageView => events.reduce(stagesReduce, initialStages);

describe('repair-loop lights', () => {
  it('uses the same attempt limit as the loop', () => {
    expect(MAX_ATTEMPTS).toBe(LOOP_MAX_ATTEMPTS);
  });

  it('starts idle', () => {
    expect(Object.values(initialStages.lights)).toEqual(['idle', 'idle', 'idle', 'idle']);
    expect(initialStages.verdict).toBe('none');
  });

  it('turns all lights but Repair green on a first-try success', () => {
    const view = run([ev(0, 'start'), ev(1, 'generating'), ev(1, 'provider'), ev(1, 'success')]);
    expect(view.lights).toEqual({ generate: 'ok', compile: 'ok', test: 'ok', repair: 'idle' });
    expect(view.verdict).toBe('lives');
    expect(view.caption).toContain('It lives!');
  });

  it('shows red compile, then repair, then green after a repaired success', () => {
    const failed = run([ev(0, 'start'), ev(1, 'generating'), ev(1, 'provider'), ev(1, 'compile-error'), ev(1, 'repairing')]);
    expect(failed.lights.compile).toBe('fail');
    expect(failed.lights.repair).toBe('active');
    const retry = stagesReduce(failed, ev(2, 'generating'));
    expect(retry.lights.compile).toBe('fail'); // stays red until the next result replaces it
    expect(retry.attempt).toBe(2);
    const done = [ev(2, 'provider'), ev(2, 'success')].reduce(stagesReduce, retry);
    expect(done.lights).toEqual({ generate: 'ok', compile: 'ok', test: 'ok', repair: 'ok' });
    expect(done.caption).toContain('attempt 2');
  });

  it('marks a failed test red with compile green', () => {
    const view = run([ev(0, 'start'), ev(1, 'generating'), ev(1, 'provider'), ev(1, 'test-failed')]);
    expect(view.lights.compile).toBe('ok');
    expect(view.lights.test).toBe('fail');
  });

  it('ends on "dead" and turns working lights red when the run fails', () => {
    const working = run([ev(0, 'start'), ev(1, 'generating')]);
    const dead = stagesReduce(working, ev(1, 'failure'));
    expect(dead.verdict).toBe('dead');
    expect(dead.lights.generate).toBe('fail');
    expect(dead.caption).toContain('after 1 attempt.');
    expect(stagesAbort(initialStages).caption).not.toContain('after');
  });
});

describe('plainStatus', () => {
  const base = { loaded: true, paused: false, crashed: null, waitingForKey: false };
  it('describes each state in plain words', () => {
    expect(plainStatus({ ...base, loaded: false })).toBe('No game loaded');
    expect(plainStatus(base)).toBe('Running');
    expect(plainStatus({ ...base, paused: true })).toBe('Paused');
    expect(plainStatus({ ...base, waitingForKey: true })).toBe('Waiting for you to press a key');
    expect(plainStatus({ ...base, paused: true, crashed: 'unknown opcode' })).toBe('The game crashed: unknown opcode');
  });
});

describe('KEYPAD_LAYOUT', () => {
  it('lists every mapped key once, in CHIP-8 keypad order', () => {
    const flat = KEYPAD_LAYOUT.flat();
    expect([...flat].sort()).toEqual(Object.keys(KEY_TO_HEX).sort());
    expect(flat.map((k) => KEY_TO_HEX[k])).toEqual([0x1, 0x2, 0x3, 0xc, 0x4, 0x5, 0x6, 0xd, 0x7, 0x8, 0x9, 0xe, 0xa, 0x0, 0xb, 0xf]);
  });
});

describe('sound effects', () => {
  const fakeContext = (): AudioContextLike => ({
    state: 'running',
    currentTime: 0,
    destination: {},
    resume: async () => undefined,
    close: async () => undefined,
    createOscillator: () => {
      throw new Error('not used');
    },
    createGain: () => {
      throw new Error('not used');
    },
  });

  it('plays nothing while muted and plays the named effect once unmuted', () => {
    const played: string[] = [];
    const audio = createAudioController({ createContext: fakeContext, playEffect: (_c, name) => played.push(name) });
    audio.play('thunder');
    expect(played).toEqual([]);
    audio.setMuted(false);
    audio.play('thunder');
    audio.play('lives');
    expect(played).toEqual(['thunder', 'lives']);
  });

  it('ignores an effect that throws', () => {
    const audio = createAudioController({
      createContext: fakeContext,
      playEffect: () => {
        throw new Error('no Web Audio');
      },
    });
    audio.setMuted(false);
    expect(() => audio.play('dead')).not.toThrow();
  });
});
