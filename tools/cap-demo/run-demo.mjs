// Starts the dev server with small caps and empty keys, runs cap-demo.mjs against it, then stops the server.
// Usage: node tools/cap-demo/run-demo.mjs
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const PORT = 5198;
const base = `http://localhost:${PORT}`;

async function startServer(extraEnv) {
  const child = spawn('npx', ['vite', '--port', String(PORT), '--strictPort'], {
    cwd: root,
    shell: true,
    stdio: 'ignore',
    env: {
      ...process.env,
      GEMINI_API_KEY: '',
      MISTRAL_API_KEY: '',
      GROQ_API_KEY: '',
      DAILY_CAP_PER_VISITOR: '3',
      DAILY_CAP_GLOBAL: '5',
      ...extraEnv,
    },
  });
  for (let i = 0; i < 60; i += 1) {
    try {
      await fetch(base);
      return child;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  throw new Error('dev server did not start');
}

function stop(child) {
  spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
}

function demo(args) {
  spawnSync('node', ['tools/cap-demo/cap-demo.mjs', base, ...args], { cwd: root, stdio: 'inherit' });
}

async function otherVisitor(n) {
  const res = await fetch(`${base}/api/generate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.0.0.9' },
    body: JSON.stringify({ prompt: 'another visitor' }),
  });
  await res.text();
  console.log(`other visitor #${n} status ${res.status}`);
}

console.log('== A: RATE_LIMIT_COUNT_OFFLINE=1, visitor cap 3, global cap 5, empty keys');
let server = await startServer({ RATE_LIMIT_COUNT_OFFLINE: '1' });
demo(['5']);
console.log('(visitor 1 used 3 of the 5 global slots; visitor 2 now asks)');
for (let n = 1; n <= 3; n += 1) await otherVisitor(n);
stop(server);

console.log('== B: offline results not counted (default), visitor cap 3, empty keys');
server = await startServer({});
demo(['6']);
stop(server);
