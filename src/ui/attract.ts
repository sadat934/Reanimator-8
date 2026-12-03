// Attract mode: on load, the CRT plays gallery games by itself so the page looks alive at once.
// Pure, no DOM. The games are chosen because they move with no input (measured with our emulator,
// see tests/ui/attract.test.ts). They are hand-written gallery games and are labeled as such.
import type { GalleryEntry } from './gallery';

/** Gallery titles that animate without any key presses, in play order. */
export const ATTRACT_TITLES: readonly string[] = ['Squash', 'Catch', 'Bounce'];

/** Seconds each attract game plays before the next one starts. */
export const ATTRACT_SECONDS = 20;

/** The gallery entries to rotate through, in ATTRACT_TITLES order. Missing titles are skipped. */
export function attractPlaylist(entries: readonly GalleryEntry[]): GalleryEntry[] {
  const out: GalleryEntry[] = [];
  for (const title of ATTRACT_TITLES) {
    const entry = entries.find((e) => e.title === title);
    if (entry) out.push(entry);
  }
  return out;
}
