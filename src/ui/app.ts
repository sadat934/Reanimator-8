// Page wiring: builds the CRT view, player, audio and lightning, keeps the state machine and
// renders it into the DOM. Browser only. Everything that needs a key goes through POST /api/generate
// (src/ui/api-client.ts); nothing here imports server code (tests/ui/no-secrets.test.ts).
import { DISPLAY_HEIGHT, DISPLAY_WIDTH } from '../emulator';
import { base64ToBytes, MAX_PROMPT_CHARS } from '../shared/api';
import { createAudioController } from './audio';
import { createBrowserContext, playBrowserEffect } from './audio-browser';
import { attractPlaylist, ATTRACT_SECONDS } from './attract';
import { generate } from './api-client';
import { createCrtView } from './crt';
import { pointsToGallery } from './alert';
import { describeEntry, type GalleryEntry } from './gallery';
import { gallery } from './gallery-data';
import { labelFor, LABEL_OFFLINE } from './labels';
import { createLightning } from './lightning';
import { KEY_TO_HEX, KEYPAD_LAYOUT } from './keymap';
import { createPlayer } from './player';
import { previewFrame } from './preview';
import { initialStages, STAGE_LABELS, STAGE_NAMES, stagesAbort, stagesReduce, type Light, type StageView } from './stages';
import { initialState, reduce, type Action, type State } from './state';

function must<T extends Element>(root: ParentNode, selector: string, type: new () => T): T {
  const el = root.querySelector(selector);
  if (!(el instanceof type)) throw new Error(`Missing element ${selector}`);
  return el;
}

/** File-name friendly version of a title, for the downloaded ROM. */
export function slugify(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
  return slug === '' ? 'game' : slug;
}

/** Paints a 64x32 display into a small 2D canvas in the phosphor colors. */
function paintPreview(canvas: HTMLCanvasElement, display: Uint8Array): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const image = ctx.createImageData(DISPLAY_WIDTH, DISPLAY_HEIGHT);
  for (let i = 0; i < display.length; i++) {
    const on = display[i] !== 0;
    image.data[i * 4] = on ? 0x33 : 0x00;
    image.data[i * 4 + 1] = on ? 0xff : 0x1a;
    image.data[i * 4 + 2] = on ? 0x66 : 0x08;
    image.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to the hidden-textarea fallback.
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.append(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  area.remove();
  return ok;
}

export function startApp(root: ParentNode): void {
  const screen = must(root, '#screen', HTMLCanvasElement);
  const overlay = must(root, '#lightning', HTMLCanvasElement);
  const hint = must(root, '#crt-hint', HTMLElement);
  const badge = must(root, '#badge', HTMLElement);
  const gameTitle = must(root, '#game-title', HTMLElement);
  const gameLabel = must(root, '#game-label', HTMLElement);
  const gameNote = must(root, '#game-note', HTMLElement);
  const statusEl = must(root, '#status', HTMLElement);
  const plainStatusEl = must(root, '#plain-status', HTMLElement);
  const crtEl = must(root, '#crt', HTMLElement);
  const attractEl = must(root, '#attract', HTMLElement);
  const stagesEl = must(root, '#stages', HTMLElement);
  const stagesCaption = must(root, '#stages-caption', HTMLElement);
  const keypadEl = must(root, '#keypad', HTMLElement);
  const pauseBtn = must(root, '#pause', HTMLButtonElement);
  const resetBtn = must(root, '#reset', HTMLButtonElement);
  const speed = must(root, '#speed', HTMLInputElement);
  const speedValue = must(root, '#speed-value', HTMLOutputElement);
  const downloadBtn = must(root, '#download', HTMLButtonElement);
  const copyBtn = must(root, '#copy', HTMLButtonElement);
  const soundBtn = must(root, '#sound', HTMLButtonElement);
  const soundState = must(root, '#sound-state', HTMLElement);
  const actionStatus = must(root, '#action-status', HTMLElement);
  const form = must(root, '#spell', HTMLFormElement);
  const prompt = must(root, '#prompt', HTMLTextAreaElement);
  const counter = must(root, '#prompt-count', HTMLElement);
  const submitBtn = must(root, '#submit', HTMLButtonElement);
  const alertEl = must(root, '#alert', HTMLElement);
  const alertGalleryBtn = must(root, '#alert-gallery', HTMLButtonElement);
  const logEl = must(root, '#log', HTMLElement);
  const galleryEl = must(root, '#gallery', HTMLElement);

  const reducedQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  const forceCss = new URLSearchParams(window.location.search).get('renderer') === 'css';

  const view = createCrtView(screen, { forceCss, reducedMotion: reducedQuery.matches });
  const lightning = createLightning(overlay, { reducedMotion: reducedQuery.matches });
  const audio = createAudioController({ createContext: createBrowserContext, playEffect: playBrowserEffect });
  const keypadButtons = new Map<number, HTMLButtonElement>();
  const player = createPlayer({
    canvas: screen,
    view,
    audio,
    statusEl,
    plainStatusEl,
    onKeyChange: (key, down) => keypadButtons.get(key)?.classList.toggle('keypad__button--lit', down),
  });
  reducedQuery.addEventListener('change', () => {
    view.setReducedMotion(reducedQuery.matches);
    lightning.setReducedMotion(reducedQuery.matches);
  });

  // ---- CRT power-on: the picture opens from a line (CSS animation, skipped under reduced motion) ----
  function powerOn(): void {
    if (reducedQuery.matches) return;
    crtEl.classList.remove('crt--power-on');
    void crtEl.offsetWidth; // restart the animation if it already ran
    crtEl.classList.add('crt--power-on');
  }
  screen.addEventListener('animationend', () => crtEl.classList.remove('crt--power-on'));
  powerOn();

  // ---- attract mode: gallery games play by themselves until the user picks or makes one ----
  const playlist = reducedQuery.matches ? [] : attractPlaylist(gallery.entries);
  let attractEntry: GalleryEntry | null = null;
  let attractTimer = 0;
  function startAttract(index: number): void {
    const entry = playlist[index % playlist.length];
    if (!entry) return;
    try {
      player.load(base64ToBytes(entry.romBase64));
      player.setSpeed(Number(speed.value));
    } catch {
      stopAttract();
      return;
    }
    attractEntry = entry;
    attractTimer = window.setTimeout(() => startAttract(index + 1), ATTRACT_SECONDS * 1000);
    render(); // only called after setup, when `state` exists
  }
  function stopAttract(): void {
    window.clearTimeout(attractTimer);
    attractEntry = null;
  }

  // ---- repair-loop lights ----
  const LIGHT_TEXT: Readonly<Record<Light, string>> = { idle: 'waiting', active: 'working', ok: 'passed', fail: 'failed' };
  const stageItems = STAGE_NAMES.map((name) => {
    const item = document.createElement('li');
    item.className = 'stages__light';
    const lamp = document.createElement('span');
    lamp.className = 'stages__lamp';
    lamp.setAttribute('aria-hidden', 'true');
    const label = document.createElement('span');
    label.textContent = STAGE_LABELS[name];
    const spoken = document.createElement('span');
    spoken.className = 'visually-hidden';
    item.append(lamp, label, spoken);
    stagesEl.append(item);
    return { name, item, spoken };
  });
  let stages: StageView = initialStages;
  function renderStages(): void {
    for (const { name, item, spoken } of stageItems) {
      item.dataset.light = stages.lights[name];
      spoken.textContent = `: ${LIGHT_TEXT[stages.lights[name]]}`;
    }
    stagesEl.parentElement?.setAttribute('data-verdict', stages.verdict);
    stagesCaption.textContent = stages.caption;
  }
  function setStages(next: StageView): void {
    const before = stages.verdict;
    stages = next;
    if (before === 'none' && next.verdict !== 'none') audio.play(next.verdict);
    renderStages();
  }

  // ---- light-up keypad: the same mapping as the keyboard (keymap.ts) ----
  for (const row of KEYPAD_LAYOUT) {
    for (const keyName of row) {
      const hex = KEY_TO_HEX[keyName];
      if (hex === undefined) continue;
      const hexText = hex.toString(16).toUpperCase();
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'keypad__button';
      button.setAttribute('aria-label', `Keyboard ${keyName.toUpperCase()}, CHIP-8 key ${hexText}`);
      const top = document.createElement('span');
      top.className = 'keypad__key';
      top.textContent = keyName.toUpperCase();
      const bottom = document.createElement('span');
      bottom.className = 'keypad__hex';
      bottom.textContent = hexText;
      button.append(top, bottom);
      const release = (): void => player.releaseKey(hex);
      button.addEventListener('pointerdown', (event) => {
        event.preventDefault(); // keep focus and text selection where they are
        button.setPointerCapture(event.pointerId);
        player.pressKey(hex);
      });
      button.addEventListener('pointerup', release);
      button.addEventListener('pointercancel', release);
      button.addEventListener('lostpointercapture', release);
      // Keyboard users: Space or Enter on a focused pad button holds that key.
      button.addEventListener('keydown', (event) => {
        if ((event.key === ' ' || event.key === 'Enter') && !event.repeat) {
          event.preventDefault();
          player.pressKey(hex);
        }
      });
      button.addEventListener('keyup', (event) => {
        if (event.key === ' ' || event.key === 'Enter') release();
      });
      button.addEventListener('blur', release);
      keypadButtons.set(hex, button);
      keypadEl.append(button);
    }
  }

  let state: State = initialState;
  let loadError: string | null = null;
  let renderedLog = 0;
  let controller: AbortController | null = null;

  function renderLog(): void {
    if (state.log.length === 0) {
      logEl.replaceChildren();
      const empty = document.createElement('p');
      empty.className = 'log__empty';
      empty.textContent = 'Waiting for an incantation.';
      logEl.append(empty);
      renderedLog = 0;
      return;
    }
    if (renderedLog === 0 || state.log.length < renderedLog) {
      logEl.replaceChildren();
      renderedLog = 0;
    }
    for (; renderedLog < state.log.length; renderedLog++) {
      const line = document.createElement('p');
      line.textContent = `> ${state.log[renderedLog]}`;
      logEl.append(line);
    }
    logEl.scrollTop = logEl.scrollHeight;
  }

  function render(): void {
    const generating = state.phase === 'generating';
    const game = state.game;
    submitBtn.disabled = generating;
    badge.hidden = !generating;
    if (generating) lightning.start();
    else lightning.stop();
    hint.hidden = game !== null || attractEntry !== null;
    const demo = game === null ? attractEntry : null;
    attractEl.hidden = demo === null;
    attractEl.textContent = demo === null ? '' : `Attract mode: ${demo.title}`;

    if (demo) {
      gameTitle.textContent = `${demo.title} (attract mode)`;
      gameLabel.hidden = false;
      gameLabel.textContent = describeEntry(demo).label;
      gameLabel.classList.remove('badge--offline');
      gameNote.textContent = 'Playing by itself. Pick a game in the gallery or speak a spell to take over.';
    } else if (game) {
      const label = labelFor(game.origin);
      gameTitle.textContent = game.title;
      gameLabel.hidden = false;
      gameLabel.textContent = label;
      gameLabel.classList.toggle('badge--offline', label === LABEL_OFFLINE);
      const via = game.origin.kind === 'gallery' ? (game.origin.provider ?? '') : game.origin.provider;
      gameNote.textContent =
        game.origin.kind === 'gallery' ? (game.origin.note ?? (via === '' ? '' : `via ${via}`)) : `via ${via}`;
    } else {
      gameTitle.textContent = 'Nothing loaded';
      gameLabel.hidden = true;
      gameLabel.textContent = '';
      gameNote.textContent = '';
    }
    downloadBtn.disabled = game === null;
    copyBtn.disabled = game === null;
    pauseBtn.setAttribute('aria-pressed', String(state.paused));
    pauseBtn.disabled = game === null;
    resetBtn.disabled = game === null;
    const alertText = loadError ?? state.message ?? '';
    alertEl.textContent = alertText;
    alertGalleryBtn.hidden = !pointsToGallery(alertText);
    renderLog();
  }

  function dispatch(action: Action): void {
    const prev = state;
    state = reduce(state, action);
    loadError = null;
    if (action.type === 'submit' && prev.phase !== 'generating' && state.phase === 'generating') {
      setStages(initialStages);
      audio.play('thunder');
    } else if (action.type === 'progress' && state.phase === 'generating') {
      setStages(stagesReduce(stages, action.event));
    } else if ((action.type === 'resultFail' || action.type === 'streamError') && prev.phase === 'generating') {
      // A cap or transport error can end the run before any attempt: then the lights just go back to idle.
      if (stages.verdict === 'none') setStages(stages.attempt > 0 ? stagesAbort(stages) : initialStages);
    }
    if (state.game && state.game !== prev.game) {
      stopAttract();
      try {
        player.load(base64ToBytes(state.game.romBase64));
        player.setSpeed(Number(speed.value));
      } catch (error) {
        loadError = `Could not load this game: ${error instanceof Error ? error.message : String(error)}`;
      }
    }
    if (state.paused !== prev.paused) player.setPaused(state.paused);
    render();
  }

  // ---- spell form ----
  function updateCounter(): void {
    counter.textContent = `${prompt.value.length} / ${MAX_PROMPT_CHARS}`;
  }
  prompt.addEventListener('input', updateCounter);

  async function run(text: string): Promise<void> {
    controller = new AbortController();
    const { signal } = controller;
    try {
      const result = await generate(text, {
        signal,
        onProgress: (event) => dispatch({ type: 'progress', event }),
      });
      dispatch(result.ok ? { type: 'resultOk', body: result } : { type: 'resultFail', body: result });
    } catch (error) {
      if (signal.aborted) return;
      dispatch({ type: 'streamError', message: error instanceof Error ? error.message : 'Request failed' });
    } finally {
      controller = null;
    }
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const before = state.phase;
    dispatch({ type: 'submit', prompt: prompt.value });
    if (before !== 'generating' && state.phase === 'generating' && state.pendingPrompt !== null) {
      void run(state.pendingPrompt);
    }
  });
  window.addEventListener('pagehide', () => controller?.abort());
  alertGalleryBtn.addEventListener('click', () => {
    galleryEl.scrollIntoView({ behavior: reducedQuery.matches ? 'auto' : 'smooth', block: 'start' });
    galleryEl.focus();
  });

  // ---- controls ----
  pauseBtn.addEventListener('click', () => dispatch({ type: 'togglePause' }));
  resetBtn.addEventListener('click', () => {
    dispatch({ type: 'reset' });
    player.reset();
  });
  speed.addEventListener('input', () => {
    speedValue.textContent = speed.value;
    try {
      player.setSpeed(Number(speed.value));
    } catch {
      // The slider range is 1..60, so this cannot happen. Ignore rather than break the page.
    }
  });

  downloadBtn.addEventListener('click', () => {
    const rom = player.getRom();
    if (!rom || !state.game) return;
    const url = URL.createObjectURL(new Blob([rom.slice()], { type: 'application/octet-stream' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `${slugify(state.game.title)}.ch8`;
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    actionStatus.textContent = `Downloaded ${link.download}.`;
  });

  copyBtn.addEventListener('click', () => {
    const game = state.game;
    if (!game) return;
    void copyText(game.source).then((ok) => {
      actionStatus.textContent = ok ? 'Octo source copied to the clipboard.' : 'Could not copy. Select the source by hand instead.';
    });
  });

  function renderSound(): void {
    const on = !audio.isMuted();
    soundBtn.setAttribute('aria-pressed', String(on));
    soundState.textContent = on ? 'on' : 'off';
    if (audio.isUnavailable()) actionStatus.textContent = 'Sound is not available in this browser.';
  }
  soundBtn.addEventListener('click', () => {
    audio.toggleMuted(); // inside the click handler so the browser allows audio
    renderSound();
    // Browsers block sound before the first click, so the power-on thunder plays when sound is switched on.
    if (!audio.isMuted()) {
      powerOn();
      audio.play('thunder');
    }
  });
  renderSound();

  // ---- gallery ----
  const previews: { canvas: HTMLCanvasElement; entry: GalleryEntry }[] = [];
  if (gallery.entries.length === 0) {
    const item = document.createElement('li');
    item.textContent = 'No gallery games yet.';
    galleryEl.append(item);
  }
  for (const entry of gallery.entries) {
    const info = describeEntry(entry);
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    const title = document.createElement('span');
    title.className = 'gallery__title';
    title.textContent = info.title;
    const label = document.createElement('span');
    label.className = 'badge';
    label.textContent = info.label;
    button.append(title, label);
    if (info.note) {
      const note = document.createElement('span');
      note.className = 'note';
      note.textContent = info.note;
      button.append(note);
    }
    const preview = document.createElement('canvas');
    preview.className = 'gallery__preview';
    preview.width = DISPLAY_WIDTH;
    preview.height = DISPLAY_HEIGHT;
    preview.setAttribute('aria-hidden', 'true');
    button.prepend(preview);
    previews.push({ canvas: preview, entry });
    button.addEventListener('click', () => dispatch({ type: 'loadGallery', entry }));
    item.append(button);
    galleryEl.append(item);
  }
  for (const problem of gallery.errors) console.warn(`gallery: ${problem}`);

  // Thumbnails come from running each ROM in our emulator. One per task, so the page stays responsive.
  function paintNextPreview(): void {
    const next = previews.shift();
    if (!next) return;
    try {
      paintPreview(next.canvas, previewFrame(base64ToBytes(next.entry.romBase64)));
    } catch {
      // A preview is decoration. A broken one stays blank; the game itself reports its own errors.
    }
    window.setTimeout(paintNextPreview, 0);
  }
  window.setTimeout(paintNextPreview, 0);

  updateCounter();
  renderStages();
  startAttract(0);
  render();
}
