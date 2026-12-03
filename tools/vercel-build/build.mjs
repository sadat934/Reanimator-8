// Writes a Vercel Build Output API v3 folder (.vercel/output) from our own Vite builds:
//   static/                             the page (npm run build:web output in dist/)
//   functions/api/generate.func/        POST /api/generate, bundled by vite.config.ts in this folder
//   config.json                         { "version": 3 }
// Run with: npm run vercel-build (Vercel runs it through vercel.json's buildCommand).
// Plain Node 22, no dependencies.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = join(ROOT, '.vercel', 'output');
const FUNC = join(OUT, 'functions', 'api', 'generate.func');
const VITE = join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');

function run(args) {
  const result = spawnSync(process.execPath, [VITE, ...args], { cwd: ROOT, stdio: 'inherit' });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

rmSync(OUT, { recursive: true, force: true });

// 1. The page.
run(['build']);
if (!existsSync(join(ROOT, 'dist', 'index.html'))) {
  console.error('vercel-build: dist/index.html is missing after vite build');
  process.exit(1);
}
mkdirSync(OUT, { recursive: true });
cpSync(join(ROOT, 'dist'), join(OUT, 'static'), { recursive: true });

// 2. The function, bundled so no Vite-only import survives.
run(['build', '--config', 'tools/vercel-build/vite.config.ts', '--logLevel', 'warn']);
writeFileSync(join(FUNC, 'package.json'), `${JSON.stringify({ type: 'module' }, null, 2)}\n`);
writeFileSync(
  join(FUNC, '.vc-config.json'),
  `${JSON.stringify(
    {
      runtime: 'nodejs22.x',
      handler: 'index.js',
      launcherType: 'Nodejs',
      shouldAddHelpers: false, // the handler reads the raw body stream itself
      supportsResponseStreaming: true, // progress lines must reach the page as they happen
      maxDuration: 300, // Hobby plan maximum; three model calls plus repairs fit well inside it
    },
    null,
    2,
  )}\n`,
);

// 3. Routing: static files first, then functions by path (the v3 default).
writeFileSync(join(OUT, 'config.json'), `${JSON.stringify({ version: 3 }, null, 2)}\n`);
console.log('vercel-build: wrote .vercel/output (static, functions/api/generate.func, config.json)');
