// Browser check for the crt-ui spec. Drives headless Microsoft Edge over the DevTools protocol
// (plain Node 22, global WebSocket and fetch, no dependencies) and writes screenshots into
// docs/screenshots/.
//
// Run it with: node tools/browser-check/check.mjs
//
// The script is self-contained. It starts its own dev server (tools/browser-check/vite.config.ts)
// on a free port, and its own Edge on a free DevTools port, and stops both when it ends. The server
// gets no provider keys and never reads .env, so the check cannot reach a live LLM. It has a 500 ms
// progress delay (so the generating state can be caught) and high daily caps (so repeated runs are
// not stopped by the 3-per-visitor cap).
//
// Why it is built this way (see docs/BUILD_LOG.md): headless Edge renders this page at only about
// 4 to 8 frames per second, so the emulator runs at a fraction of 60 Hz. Waits therefore count
// emulated frames (the "frames N" status text) instead of wall-clock time.
//
// Exit codes: 0 all checks passed and no console errors, 1 a check failed, 2 environment problem
// (Edge or server missing), 3 the overall time limit (CHECK_TIMEOUT_MS, default 240000) expired.
//
// Optional: CHECK_URL=http://localhost:5199 uses a server you started yourself instead (it must run
// with empty provider keys, DEV_API_DELAY_MS=500 and high DAILY_CAP_* values). EDGE_PATH sets the browser.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const EDGE = process.env.EDGE_PATH ?? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT_DIR = join(ROOT, 'docs', 'screenshots');
const OFFLINE_TEXT = 'offline stand-in, not generated just now';
const TOTAL_TIMEOUT_MS = Number(process.env.CHECK_TIMEOUT_MS ?? 240000);
const CDP_TIMEOUT_MS = 30000;
let BASE = process.env.CHECK_URL ?? '';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = [];
const consoleErrors = [];

// ---- process bookkeeping: everything we start is stopped on every exit path ----
let stage = 'startup';
let edgePid = 0;
let serverPid = 0;
const tempDirs = [];
function section(name) {
  stage = name;
  console.log(name);
}
function cleanupSync() {
  for (const pid of [edgePid, serverPid]) {
    if (pid) spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
  }
  edgePid = 0;
  serverPid = 0;
  for (const dir of tempDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // A browser may hold a lock for a moment. The temp folder is harmless.
    }
  }
}
process.on('exit', cleanupSync);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(130));
// Hard limit: a stalled startup or page fails fast instead of hanging.
const watchdog = setTimeout(() => {
  console.error(`\nSTALLED: no result after ${TOTAL_TIMEOUT_MS} ms (stage: ${stage}). Failing fast.`);
  process.exit(3);
}, TOTAL_TIMEOUT_MS);
watchdog.unref();

async function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

/** Starts the check's own dev server and returns its base URL. */
async function startServer() {
  const port = await freePort();
  const emptyEnvDir = mkdtempSync(join(tmpdir(), 'reanimator-noenv-'));
  tempDirs.push(emptyEnvDir);
  const env = {
    ...process.env,
    CHECK_ENV_DIR: emptyEnvDir,
    DEV_API_DELAY_MS: '500',
    DAILY_CAP_PER_VISITOR: '1000',
    DAILY_CAP_GLOBAL: '1000',
  };
  for (const name of Object.keys(env)) {
    if (/^(GEMINI|MISTRAL|GROQ)_/i.test(name) || /^LLM_PROVIDER$/i.test(name)) delete env[name];
  }
  const vite = join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
  const server = spawn(
    process.execPath,
    [vite, '--config', 'tools/browser-check/vite.config.ts', '--port', String(port), '--strictPort'],
    { cwd: ROOT, env, stdio: 'ignore' },
  );
  serverPid = server.pid ?? 0;
  let exited = false;
  server.on('exit', () => {
    exited = true;
  });
  const url = `http://localhost:${port}`;
  for (let i = 0; i < 150 && !exited; i++) {
    try {
      const response = await fetch(url);
      if (response.ok) return url;
    } catch {
      // Not listening yet.
    }
    await sleep(200);
  }
  throw new Error(exited ? 'dev server exited during startup' : 'dev server did not start in 30 s');
}

function check(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` (${detail})` : ''}`);
}

// ---- DevTools protocol client ----
async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', () => reject(new Error('DevTools WebSocket failed')), { once: true });
  });
  let nextId = 1;
  const pending = new Map();
  const listeners = new Map();
  ws.addEventListener('message', (message) => {
    const data = JSON.parse(String(message.data));
    if (data.id !== undefined) {
      const entry = pending.get(data.id);
      pending.delete(data.id);
      if (!entry) return;
      if (data.error) entry.reject(new Error(`${entry.method}: ${data.error.message}`));
      else entry.resolve(data.result);
    } else if (data.method) {
      for (const fn of listeners.get(data.method) ?? []) fn(data.params);
    }
  });
  return {
    send(method, params = {}) {
      const id = nextId++;
      ws.send(JSON.stringify({ id, method, params }));
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`${method}: no answer from the browser within ${CDP_TIMEOUT_MS} ms`));
        }, CDP_TIMEOUT_MS);
        pending.set(id, {
          method,
          resolve: (value) => (clearTimeout(timer), resolve(value)),
          reject: (error) => (clearTimeout(timer), reject(error)),
        });
      });
    },
    on(method, fn) {
      listeners.set(method, [...(listeners.get(method) ?? []), fn]);
    },
    once(method) {
      return new Promise((resolve) => {
        const fn = (params) => {
          listeners.set(method, (listeners.get(method) ?? []).filter((f) => f !== fn));
          resolve(params);
        };
        listeners.set(method, [...(listeners.get(method) ?? []), fn]);
      });
    },
    close: () => ws.close(),
  };
}

// Edge picks a free DevTools port itself (port 0) and writes it into DevToolsActivePort in the
// profile folder. A fixed port could attach to an Edge left over from an earlier, killed run.
async function waitForDebugger(profile, edge) {
  const portFile = join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 150; i++) {
    if (edge.exitCode !== null) throw new Error(`Edge exited during startup (code ${edge.exitCode})`);
    try {
      const port = Number(readFileSync(portFile, 'utf8').split(/\r?\n/)[0]);
      const response = await fetch(`http://127.0.0.1:${port}/json/list`);
      const targets = await response.json();
      const page = targets.find((t) => t.type === 'page');
      if (page) return page.webSocketDebuggerUrl;
    } catch {
      // Edge is still starting.
    }
    await sleep(200);
  }
  throw new Error('Edge did not open the DevTools port in 30 s');
}

async function main() {
  if (!existsSync(EDGE)) {
    console.error(`Edge not found at ${EDGE} (set EDGE_PATH)`);
    process.exit(2);
  }
  mkdirSync(OUT_DIR, { recursive: true });
  if (BASE) {
    try {
      const response = await fetch(BASE);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
    } catch (error) {
      console.error(`Server not reachable at ${BASE}: ${error.message}`);
      process.exit(2);
    }
  } else {
    section('starting dev server');
    try {
      BASE = await startServer();
    } catch (error) {
      console.error(error.message);
      process.exit(2);
    }
  }
  section('starting Edge');
  const profile = mkdtempSync(join(tmpdir(), 'reanimator-edge-'));
  tempDirs.push(profile);
  const edge = spawn(
    EDGE,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      '--window-size=1280,900',
      '--no-first-run',
      '--no-default-browser-check',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--ignore-gpu-blocklist',
      // Keep timers and rAF running at full rate for a page nobody is looking at.
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
      'about:blank',
    ],
    { stdio: 'ignore' },
  );
  edgePid = edge.pid ?? 0;
  const client = await connect(await waitForDebugger(profile, edge));
  const exitCode = await run(client);
  client.close();
  cleanupSync();
  process.exit(exitCode);
}

async function run(cdp) {
  const evalJs = async (expression) => {
    const result = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) {
      throw new Error(`evaluate failed: ${result.exceptionDetails.exception?.description ?? result.exceptionDetails.text}`);
    }
    return result.result.value;
  };
  const waitFor = async (expression, label, timeoutMs = 15000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (await evalJs(expression)) return true;
      await sleep(100);
    }
    console.log(`  (timed out waiting for ${label})`);
    return false;
  };
  const shot = async (name, { fullPage = false } = {}) => {
    const params = { format: 'png' };
    if (fullPage) {
      const metrics = await cdp.send('Page.getLayoutMetrics');
      const size = metrics.cssContentSize ?? metrics.contentSize;
      params.captureBeyondViewport = true;
      params.clip = { x: 0, y: 0, width: size.width, height: size.height, scale: 1 };
    }
    const { data } = await cdp.send('Page.captureScreenshot', params);
    writeFileSync(join(OUT_DIR, name), Buffer.from(data, 'base64'));
    console.log(`  saved docs/screenshots/${name}`);
  };
  const navigate = async (url) => {
    const loaded = cdp.once('Page.loadEventFired');
    await cdp.send('Page.navigate', { url });
    await loaded;
    await waitFor("document.querySelectorAll('#gallery button').length > 0", 'gallery to render');
  };
  const pressKey = async (key, holdMs) => {
    const base = { key, code: `Key${key.toUpperCase()}`, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0) };
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', text: key, ...base });
    await sleep(holdMs);
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  };
  const frames = () => evalJs("Number(/frames (\\d+)/.exec(document.querySelector('#status').textContent)?.[1] ?? -1)");
  const lit = () => evalJs("Number(document.querySelector('#screen').dataset.litPixels)");
  const clickGallery = (text) =>
    evalJs(`(() => { const b=[...document.querySelectorAll('#gallery button')].find(x=>x.textContent.includes(${JSON.stringify(text)})); if(!b) return false; b.click(); return true; })()`);
  const typePrompt = async (text) => {
    await evalJs("document.querySelector('#prompt').focus()");
    await cdp.send('Input.insertText', { text });
  };
  const startReanimate = async (text) => {
    await evalJs("(() => { const p = document.querySelector('#prompt'); p.value=''; p.dispatchEvent(new Event('input')); p.focus(); })()");
    await typePrompt(text);
    await evalJs("document.querySelector('#submit').click()");
  };
  const waitGenerating = () =>
    waitFor("document.querySelector('#submit').disabled && document.querySelectorAll('#log p:not(.log__empty)').length >= 1", 'generating state');
  const waitDone = () =>
    waitFor("!document.querySelector('#submit').disabled && !document.querySelector('#game-label').hidden", 'result');

  cdp.on('Runtime.exceptionThrown', (p) => consoleErrors.push(`exception: ${p.exceptionDetails.exception?.description ?? p.exceptionDetails.text}`));
  cdp.on('Runtime.consoleAPICalled', (p) => {
    if (p.type === 'error') consoleErrors.push(`console.error: ${p.args.map((a) => a.value ?? a.description).join(' ')}`);
  });
  cdp.on('Log.entryAdded', (p) => {
    if (p.entry.level === 'error') consoleErrors.push(`log: ${p.entry.text} ${p.entry.url ?? ''}`);
  });
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Log.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });

  // 01 home
  console.log('01 home');
  await navigate(BASE);
  check('page title is set', (await evalJs('document.title')).includes('Reanimator'));
  check('gallery lists at least 8 games', (await evalJs("document.querySelectorAll('#gallery button').length")) >= 8);
  // Every shipped entry is hand-written, so no gallery button may claim to be pre-generated.
  check(
    'no gallery button says pre-generated',
    (await evalJs("[...document.querySelectorAll('#gallery button')].filter(b => b.textContent.includes('pre-generated')).length")) === 0,
  );
  check(
    'every gallery button says hand-written example',
    (await evalJs("[...document.querySelectorAll('#gallery button')].every(b => b.textContent.includes('hand-written example'))")) === true,
  );
  check('CRT uses the WebGL shader in this browser', (await evalJs("document.querySelector('#screen').dataset.renderer")) === 'webgl');
  check('sound toggle starts muted', (await evalJs("document.querySelector('#sound').getAttribute('aria-pressed')")) === 'false');
  check('Download and Copy start disabled', await evalJs("document.querySelector('#download').disabled && document.querySelector('#copy').disabled"));
  const fonts = await evalJs("[getComputedStyle(document.body).fontFamily, getComputedStyle(document.querySelector('#log')).fontFamily].join(' | ')");
  check('only system fonts in use', !/(Roboto|Inter|Open Sans|Google)/i.test(fonts) && (await evalJs("document.fonts.size")) === 0, fonts);
  await sleep(300);
  await shot('01-home.png');

  // 02 gallery game plays and answers keys
  console.log('02 gallery playing');
  check('first gallery game clicked', await evalJs("(() => { document.querySelector('#gallery button').click(); return true; })()"));
  await waitFor("Number(document.querySelector('#screen').dataset.litPixels) > 0", 'lit pixels');
  const lit1 = await lit();
  check('gallery game lights pixels', lit1 > 0, `lit ${lit1}`);
  check('label reads hand-written example', (await evalJs("document.querySelector('#game-label').textContent")) === 'hand-written example');
  const f1 = await frames();
  for (const k of ['q', 'w', 'e', 'a', 's']) await pressKey(k, 120);
  await sleep(300);
  const f2 = await frames();
  check('frames advance while keys are sent', f2 > f1, `${f1} -> ${f2}`);
  check('key presses did not crash the game', !(await evalJs("document.querySelector('#status').textContent")).startsWith('CRASHED'));
  await shot('02-gallery-playing.png');

  // pause and reset buttons
  await evalJs("document.querySelector('#pause').click()");
  const paused1 = await frames();
  await sleep(300);
  check('Pause stops the frame counter and sets aria-pressed', (await frames()) === paused1 && (await evalJs("document.querySelector('#pause').getAttribute('aria-pressed')")) === 'true');
  await evalJs("document.querySelector('#pause').click()");
  await evalJs("document.querySelector('#reset').click()");
  // Wait for a lit frame instead of one sample: at 12 instructions per frame a single sample can land
  // between the game's XOR erase and redraw and read zero lit pixels.
  const relit = await waitFor("Number(document.querySelector('#screen').dataset.litPixels) > 0", 'lit pixels after reset', 5000);
  check('Reset then resume keeps the game running', (await frames()) >= 0 && relit);

  // 03 generating
  console.log('03 generating');
  await startReanimate('a ball that bounces off the walls');
  check('generating state reached', await waitGenerating());
  check('Reanimate is disabled while generating', await evalJs("document.querySelector('#submit').disabled"));
  check('prompt counter updates', (await evalJs("document.querySelector('#prompt-count').textContent")).startsWith('33 / 200'));
  check('lightning animation runs with normal motion', (await evalJs("document.querySelector('#lightning').dataset.lightning")) === 'running');
  check('Reanimating badge visible', await evalJs("!document.querySelector('#badge').hidden"));
  await sleep(200);
  await shot('03-generating.png');

  // 04 offline result
  console.log('04 offline result');
  check('generation finished', await waitDone());
  const label = await evalJs("document.querySelector('#game-label').textContent");
  check('label says offline stand-in, not generated just now', label.includes(OFFLINE_TEXT), label);
  check('label is never "generated just now" alone', label.trim() !== 'generated just now');
  check('Download and Copy enabled after a result', await evalJs("!document.querySelector('#download').disabled && !document.querySelector('#copy').disabled"));
  await sleep(500);
  check('generated game lights pixels', (await lit()) > 0);
  check('log has the offline notice', await evalJs(`document.querySelector('#log').textContent.includes(${JSON.stringify(OFFLINE_TEXT)})`));
  check('lightning stopped after the result', (await evalJs("document.querySelector('#lightning').dataset.lightning")) === 'off');
  await evalJs("document.querySelector('#copy').click()");
  await sleep(300);
  check('Copy reports a result', (await evalJs("document.querySelector('#action-status').textContent")).length > 0);
  await shot('04-offline-result.png');

  // 05 mobile
  console.log('05 mobile');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await sleep(500);
  check('no horizontal overflow on a phone screen', await evalJs('document.documentElement.scrollWidth <= window.innerWidth + 1'), String(await evalJs('document.documentElement.scrollWidth')));
  await shot('05-mobile.png', { fullPage: true });
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });

  // 06 reduced motion
  console.log('06 reduced motion');
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await navigate(BASE);
  await startReanimate('a paddle that catches falling blocks');
  check('generating state reached (reduced motion)', await waitGenerating());
  check('no lightning animation under reduced motion', (await evalJs("document.querySelector('#lightning').dataset.lightning")) === 'off');
  check('lightning canvas is hidden by CSS', (await evalJs("getComputedStyle(document.querySelector('#lightning')).display")) === 'none');
  check('static Reanimating badge is shown instead', await evalJs("!document.querySelector('#badge').hidden"));
  await sleep(200);
  await shot('06-reduced-motion.png');
  check('reduced-motion generation finished', await waitDone());
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });

  // 07 CSS fallback and paddle keys
  console.log('07 css fallback');
  await navigate(`${BASE}/?renderer=css`);
  check('?renderer=css selects the CSS fallback', (await evalJs("document.querySelector('#screen').dataset.renderer")) === 'css');
  check('wrapper has the crt--css class', await evalJs("document.querySelector('#crt').classList.contains('crt--css')"));
  check('Catch game clicked', await clickGallery('Catch'));
  await waitFor("Number(document.querySelector('#screen').dataset.litPixels) > 0", 'lit pixels');
  // The game draws with XOR, so a frame can catch the basket between erase and redraw. Retry a few frames.
  const basketX = async () => {
    for (let i = 0; i < 20; i++) {
      const x = await evalJs("(() => { const d = document.querySelector('#screen').getContext('2d').getImageData(0, 29, 64, 1).data; for (let x = 0; x < 64; x++) if (d[x * 4] > 16) return x; return -1; })()");
      if (x >= 0) return x;
      await sleep(20);
    }
    return -1;
  };
  // Headless Edge can run the game slowly, so wait for the basket to settle instead of using fixed delays.
  const settle = async () => {
    let last = await basketX();
    let stable = 0;
    for (let i = 0; i < 50 && stable < 5; i++) {
      await sleep(100);
      const x = await basketX();
      stable = x === last ? stable + 1 : 0;
      last = x;
    }
    return last;
  };
  const waitBasket = async (test) => {
    for (let i = 0; i < 60; i++) {
      if (test(await basketX())) return true;
      await sleep(100);
    }
    return false;
  };
  // Hold the key until the basket moves (or 6 s pass). A fixed 400 ms hold can cover only two or
  // three emulated frames in headless Edge, which the game can miss between its key polls.
  const holdUntil = async (key, test) => {
    const base = { key, code: `Key${key.toUpperCase()}`, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0) };
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', text: key, ...base });
    await waitBasket(test);
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  };
  const x0 = await settle();
  await holdUntil('q', (x) => x >= 0 && x < x0);
  const x1 = await settle();
  await holdUntil('e', (x) => x > x1);
  const x2 = await settle();
  check('key Q (left) moves the basket left', x1 >= 0 && x1 < x0, `${x0} -> ${x1}`);
  check('key E (right) moves the basket right', x2 > x1, `${x1} -> ${x2}`);
  await shot('07-css-fallback.png');

  // typing in the prompt must not drive the game
  await evalJs("document.querySelector('#prompt').focus()");
  const before = await settle();
  await cdp.send('Input.insertText', { text: 'qqqq' });
  for (let i = 0; i < 4; i++) await pressKey('q', 60);
  await sleep(500);
  const after = await settle();
  check('keys typed into the prompt are ignored by the game', after >= before, `${before} -> ${after}`);

  check('no console errors', consoleErrors.length === 0, consoleErrors.join(' || '));
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  return failed.length === 0 ? 0 : 1;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
