// Gallery previews: runs a ROM in our own emulator, off screen, and picks one frame to show as a
// thumbnail. Pure (no DOM), deterministic, so the same ROM always gives the same picture.
// Keys follow the headless harness script, so games that wait for a key still get past their start.
import { Chip8, DISPLAY_HEIGHT, DISPLAY_WIDTH } from '../emulator';
import { KEY_HOLD_FRAMES, KEY_SEQUENCE, KEY_SLOT_FRAMES, WARMUP_FRAMES } from '../harness/headless';

export const PREVIEW_FRAMES = 180;

const countLit = (d: Uint8Array): number => d.reduce((sum, p) => sum + (p ? 1 : 0), 0);

/** Key to press or release on a frame, following the harness script. */
function scriptedKey(frame: number): { key: number; down: boolean } | null {
  const slotFrame = frame - 1 - WARMUP_FRAMES;
  if (slotFrame < 0) return null;
  const slot = Math.floor(slotFrame / KEY_SLOT_FRAMES);
  const within = slotFrame % KEY_SLOT_FRAMES;
  const key = KEY_SEQUENCE[slot];
  if (key === undefined) return null;
  if (within === 0) return { key, down: true };
  if (within === KEY_HOLD_FRAMES) return { key, down: false };
  return null;
}

/**
 * Runs `frames` frames and returns the busiest display seen (most lit pixels, later frames win
 * ties). Returns a blank display if the ROM never draws or crashes before drawing.
 */
export function previewFrame(rom: Uint8Array, frames = PREVIEW_FRAMES): Uint8Array {
  const machine = new Chip8();
  machine.loadRom(rom);
  let best = new Uint8Array(DISPLAY_WIDTH * DISPLAY_HEIGHT);
  let bestLit = 0;
  for (let frame = 1; frame <= frames; frame++) {
    const scripted = scriptedKey(frame);
    if (scripted) {
      if (scripted.down) machine.pressKey(scripted.key);
      else machine.releaseKey(scripted.key);
    }
    machine.runFrame();
    if (machine.getStatus().crashed) break;
    const display = machine.getDisplay();
    const lit = countLit(display);
    if (lit > 0 && lit >= bestLit) {
      best = Uint8Array.from(display);
      bestLit = lit;
    }
  }
  return best;
}
