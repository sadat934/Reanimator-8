// Integrity of the shipped gallery (reanimator.md section 2: honest labels, nothing faked).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compile } from '../../src/compiler/compile';
import { runHeadless } from '../../src/harness/headless';
import { base64ToBytes, bytesToBase64 } from '../../src/shared/api';
import { parseGalleryEntry } from '../../src/ui/gallery';

const manifest = JSON.parse(readFileSync('gallery/sources/manifest.json', 'utf8')) as {
  games: { file: string; title: string; prompt: string; provenance: string }[];
  generate: string[];
};
const files = readdirSync('gallery').filter((f) => f.endsWith('.json'));
const entries = files.map((file) => ({
  file,
  entry: parseGalleryEntry(JSON.parse(readFileSync(`gallery/${file}`, 'utf8'))),
}));
const manifestTitles = new Set(manifest.games.map((g) => g.title));

describe('gallery/*.json', () => {
  it('has at least 8 entries and unique titles', () => {
    expect(entries.length).toBeGreaterThanOrEqual(8);
    const titles = entries.map((e) => e.entry.title.toLowerCase());
    expect(new Set(titles).size).toBe(titles.length);
  });

  it('has no placeholder entries', () => {
    for (const { file, entry } of entries) {
      expect(file.toLowerCase()).not.toContain('placeholder');
      expect(entry.title.toLowerCase()).not.toContain('placeholder');
      expect((entry.note ?? '').toLowerCase()).not.toContain('placeholder');
    }
  });

  for (const { file, entry } of entries) {
    describe(file, () => {
      it('matches compile(source) and passes the headless harness', () => {
        const compiled = compile(entry.source);
        expect(compiled.ok).toBe(true);
        if (!compiled.ok) return;
        expect(entry.romBase64).toBe(bytesToBase64(compiled.rom));
        expect(compiled.rom.length).toBeLessThanOrEqual(3584);
        const report = runHeadless(base64ToBytes(entry.romBase64));
        expect(report.failures).toEqual([]);
        expect(report.passed).toBe(true);
      });

      it('has an honest provenance', () => {
        expect(['pre-generated', 'hand-written example']).toContain(entry.provenance);
        if (entry.provenance === 'hand-written example') {
          expect(entry.provider).toBeUndefined();
          expect(manifestTitles.has(entry.title)).toBe(true);
        } else {
          expect(entry.provider).toBeDefined();
          expect(['mock', 'offline', '']).not.toContain((entry.provider ?? '').toLowerCase());
        }
      });
    });
  }

  it('lists every hand-written entry in the manifest with matching prompt and source file', () => {
    for (const game of manifest.games) {
      const found = entries.find((e) => e.entry.title === game.title);
      expect(found, `${game.title} has a gallery entry`).toBeDefined();
      expect(found?.entry.provenance).toBe('hand-written example');
      expect(found?.entry.prompt).toBe(game.prompt);
      expect(found?.entry.source).toBe(readFileSync(`gallery/sources/${game.file}`, 'utf8').replace(/\r\n/g, '\n'));
    }
  });
});

describe('gallery/sources', () => {
  it('compiles every source in the manifest, passes the harness, and labels it hand-written', () => {
    expect(manifest.games.length).toBeGreaterThanOrEqual(8);
    for (const game of manifest.games) {
      expect(game.provenance).toBe('hand-written example');
      const path = `gallery/sources/${game.file}`;
      expect(existsSync(path), `${path} exists`).toBe(true);
      const compiled = compile(readFileSync(path, 'utf8').replace(/\r\n/g, '\n'));
      expect(compiled.ok, `${game.file} compiles`).toBe(true);
      if (compiled.ok) expect(runHeadless(compiled.rom).passed, `${game.file} passes the harness`).toBe(true);
    }
  });

  it('keeps a list of prompts for the real generator', () => {
    expect(manifest.generate.length).toBeGreaterThanOrEqual(8);
    for (const prompt of manifest.generate) expect(prompt.length).toBeLessThanOrEqual(200);
  });
});
