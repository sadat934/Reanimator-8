import { describe, expect, it } from 'vitest';
import { bytesToBase64 } from '../../src/shared/api';
import { describeEntry, loadGallery, parseGalleryEntry } from '../../src/ui/gallery';

const valid = {
  title: 'Bounce',
  prompt: 'a ball',
  source: ': main\n',
  romBase64: 'YWJj',
  provenance: 'hand-written example',
};
const generated = { ...valid, provenance: 'pre-generated', provider: 'gemini' };

describe('parseGalleryEntry', () => {
  it('parses a valid entry and keeps the optional note and provider', () => {
    expect(parseGalleryEntry(valid)).toEqual(valid);
    expect(parseGalleryEntry({ ...valid, note: 'hello' }).note).toBe('hello');
    expect(parseGalleryEntry(generated)).toEqual(generated);
  });

  it('rejects non-objects', () => {
    for (const bad of [null, 'text', 5, [valid], undefined]) {
      expect(() => parseGalleryEntry(bad)).toThrow('must be an object');
    }
  });

  it('rejects a missing, ill-typed or empty field and names it', () => {
    for (const field of ['title', 'prompt', 'source', 'romBase64']) {
      const missing: Record<string, unknown> = { ...valid };
      delete missing[field];
      expect(() => parseGalleryEntry(missing)).toThrow(`"${field}" must be a string`);
      expect(() => parseGalleryEntry({ ...valid, [field]: 7 })).toThrow(`"${field}" must be a string`);
      expect(() => parseGalleryEntry({ ...valid, [field]: '  ' })).toThrow(`"${field}" must not be empty`);
    }
  });

  it('rejects a note or provider that is not a string', () => {
    expect(() => parseGalleryEntry({ ...valid, note: 3 })).toThrow('"note" must be a string');
    expect(() => parseGalleryEntry({ ...generated, provider: 3 })).toThrow('"provider" must be a string');
  });

  it('rejects a missing or unknown provenance', () => {
    const missing: Record<string, unknown> = { ...valid };
    delete missing.provenance;
    expect(() => parseGalleryEntry(missing)).toThrow('"provenance" must be');
    for (const bad of ['', 'Pre-Generated', 'generated just now', 'placeholder', 7, null]) {
      expect(() => parseGalleryEntry({ ...valid, provenance: bad })).toThrow('"provenance" must be');
    }
  });

  it('rejects a pre-generated entry without a provider', () => {
    const noProvider: Record<string, unknown> = { ...generated };
    delete noProvider.provider;
    expect(() => parseGalleryEntry(noProvider)).toThrow('needs a "provider"');
  });

  it('rejects a romBase64 that is not base64', () => {
    expect(() => parseGalleryEntry({ ...valid, romBase64: 'not base64!' })).toThrow('not valid base64');
    expect(() => parseGalleryEntry({ ...valid, romBase64: 'YWJ' })).toThrow('not valid base64');
  });

  it('rejects a ROM that decodes to 0 or more than 3584 bytes', () => {
    expect(() => parseGalleryEntry({ ...valid, romBase64: bytesToBase64(new Uint8Array(3585)) })).toThrow('3585 bytes');
    expect(() => parseGalleryEntry({ ...valid, romBase64: bytesToBase64(new Uint8Array(3584)) })).not.toThrow();
  });
});

describe('loadGallery', () => {
  it('keeps valid entries sorted by file name and reports invalid ones', () => {
    const result = loadGallery({
      '/gallery/b.json': { ...valid, title: 'B' },
      '/gallery/bad.json': { title: 'x' },
      '/gallery/old.json': { title: 'Old', prompt: 'p', source: 's', romBase64: 'YWJj' },
      '/gallery/a.json': { ...valid, title: 'A' },
    });
    expect(result.entries.map((e) => e.title)).toEqual(['A', 'B']);
    expect(result.errors).toHaveLength(2);
    expect(result.errors[0]).toContain('/gallery/bad.json');
    expect(result.errors[1]).toContain('"provenance"');
  });
});

describe('describeEntry', () => {
  it('uses the provenance field as the label', () => {
    expect(describeEntry(parseGalleryEntry(valid))).toEqual({ title: 'Bounce', label: 'hand-written example', note: null });
    expect(describeEntry(parseGalleryEntry(generated)).label).toBe('pre-generated');
  });

  it('shows the note, or the provider when there is no note', () => {
    expect(describeEntry(parseGalleryEntry({ ...valid, note: 'n' })).note).toBe('n');
    expect(describeEntry(parseGalleryEntry(generated)).note).toBe('via gemini');
    expect(describeEntry(parseGalleryEntry({ ...generated, note: 'n' })).note).toBe('n');
  });
});
