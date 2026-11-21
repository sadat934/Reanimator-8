// Builds and verifies gallery/*.json. Run from the repo root: npm run gallery:build [-- --generate]
//
// Default mode: compiles every hand-written source listed in gallery/sources/manifest.json, runs it
// through the headless harness and writes gallery/<name>.json with provenance "hand-written example".
// Entries that already have provenance "pre-generated" are only re-verified (recompile the stored
// source and compare the ROM). They are never overwritten or relabelled.
//
// --generate: asks the real providers (keys from .env) to write a game for each prompt in the
// manifest's "generate" list, and stores each verified result with provenance "pre-generated" and
// the provider's name. An offline stand-in is refused. With no provider key nothing is written.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { compile } from '../../src/compiler/compile';
import { runHeadless } from '../../src/harness/headless';
import { createProviderChain } from '../../src/llm';
import { sanitizeUserText } from '../../src/llm/prompt';
import { reanimate } from '../../src/loop/reanimate';
import { bytesToBase64 } from '../../src/shared/api';

const GALLERY_DIR = 'gallery';
const SOURCES_DIR = join(GALLERY_DIR, 'sources');
const MANIFEST_PATH = join(SOURCES_DIR, 'manifest.json');
const HAND_WRITTEN = 'hand-written example';
const PRE_GENERATED = 'pre-generated';

interface ManifestGame {
  file: string;
  title: string;
  prompt: string;
  provenance: string;
  note?: string;
}
interface Manifest {
  games: ManifestGame[];
  generate: string[];
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function readManifest(): Manifest {
  const raw: unknown = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'));
  if (typeof raw !== 'object' || raw === null) fail(`${MANIFEST_PATH} must be an object`);
  const record = raw as Record<string, unknown>;
  const games = record.games;
  const generate = record.generate ?? [];
  if (!Array.isArray(games)) fail(`${MANIFEST_PATH}: "games" must be an array`);
  if (!Array.isArray(generate) || !generate.every((p) => typeof p === 'string')) {
    fail(`${MANIFEST_PATH}: "generate" must be an array of strings`);
  }
  for (const game of games as ManifestGame[]) {
    if (game.provenance !== HAND_WRITTEN) {
      fail(`${MANIFEST_PATH}: ${String(game.file)} must have provenance "${HAND_WRITTEN}" (pre-generated entries come from --generate only)`);
    }
    if (typeof game.file !== 'string' || typeof game.title !== 'string' || typeof game.prompt !== 'string') {
      fail(`${MANIFEST_PATH}: every game needs file, title and prompt strings`);
    }
  }
  return { games: games as ManifestGame[], generate: generate as string[] };
}

const slugOf = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '') || 'game';

const normalize = (source: string): string => source.replace(/\r\n/g, '\n');
const writeJson = (path: string, value: unknown): void => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);

/** Compiles and runs the source. Returns the ROM or exits with a clear message. */
function verify(label: string, source: string): Uint8Array {
  const compiled = compile(source);
  if (!compiled.ok) {
    const first = compiled.errors[0];
    const where = first?.line == null ? '' : ` on line ${first.line}`;
    fail(`${label}: compile error${where}${first ? `: ${first.message}` : ''}`);
  }
  const report = runHeadless(compiled.rom);
  if (!report.passed) fail(`${label}: headless test failed: ${report.failures.join('; ')}`);
  return compiled.rom;
}

function readEntry(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
}

function buildHandWritten(manifest: Manifest): void {
  mkdirSync(GALLERY_DIR, { recursive: true });
  const known = new Set<string>();
  for (const game of manifest.games) {
    const name = game.file.replace(/\.8o$/, '');
    const path = join(GALLERY_DIR, `${name}.json`);
    known.add(`${name}.json`);
    const source = normalize(readFileSync(join(SOURCES_DIR, game.file), 'utf8'));
    const rom = verify(game.file, source);
    if (existsSync(path) && readEntry(path).provenance === PRE_GENERATED) {
      console.log(`kept ${path} (pre-generated, never overwritten)`);
      continue;
    }
    const entry: Record<string, unknown> = {
      title: game.title,
      prompt: game.prompt,
      source,
      romBase64: bytesToBase64(rom),
      provenance: HAND_WRITTEN,
    };
    if (game.note !== undefined) entry.note = game.note;
    writeJson(path, entry);
    console.log(`wrote ${path} (${HAND_WRITTEN}, ${rom.length} bytes)`);
  }
  // Re-verify everything else in gallery/: only pre-generated entries may exist outside the manifest.
  for (const file of readdirSync(GALLERY_DIR).filter((f) => f.endsWith('.json') && !known.has(f))) {
    const entry = readEntry(join(GALLERY_DIR, file));
    if (entry.provenance !== PRE_GENERATED) {
      fail(`${file}: not in ${MANIFEST_PATH} and not pre-generated. Add it to the manifest or delete it.`);
    }
    const rom = verify(file, normalize(String(entry.source)));
    if (bytesToBase64(rom) !== entry.romBase64) fail(`${file}: romBase64 does not match its source`);
    console.log(`verified ${file} (pre-generated, unchanged)`);
  }
}

async function generate(manifest: Manifest): Promise<void> {
  const chain = createProviderChain(process.env);
  if (chain.providers.length === 0) {
    console.error(
      'Nothing generated: no live provider is configured. Set a key and its *_MODEL in .env ' +
        '(see .env.example). The offline stand-in is never stored as pre-generated.',
    );
    process.exit(1);
  }
  if (manifest.generate.length === 0) fail(`${MANIFEST_PATH} has no "generate" prompts`);
  mkdirSync(GALLERY_DIR, { recursive: true });
  let written = 0;
  let problems = 0;
  for (const raw of manifest.generate) {
    const prompt = sanitizeUserText(raw);
    const path = join(GALLERY_DIR, `${slugOf(prompt)}.json`);
    if (existsSync(path)) {
      console.log(`skipped "${prompt}": ${path} already exists`);
      continue;
    }
    console.log(`generating "${prompt}"`);
    const result = await reanimate(prompt, { provider: chain, onProgress: (e) => console.log(`  ${e.message}`) });
    if (!result.ok) {
      console.error(`  failed: ${result.message}`);
      problems++;
      continue;
    }
    if (result.offline || result.provider === 'mock' || result.provider === 'offline') {
      console.error(`  refused: the answer came from the offline stand-in (${result.provider}), not a model`);
      problems++;
      continue;
    }
    const title = prompt.charAt(0).toUpperCase() + prompt.slice(1);
    writeJson(path, {
      title,
      prompt,
      source: normalize(result.source),
      romBase64: bytesToBase64(result.rom),
      provenance: PRE_GENERATED,
      provider: result.provider,
    });
    console.log(`  wrote ${path} (${PRE_GENERATED} by ${result.provider}, ${result.attempts} attempt(s))`);
    written++;
  }
  console.log(`done: ${written} written, ${problems} failed`);
  if (problems > 0) process.exitCode = 1;
}

const manifest = readManifest();
if (process.argv.includes('--generate')) {
  await generate(manifest);
} else {
  buildHandWritten(manifest);
  console.log('gallery build ok');
}
