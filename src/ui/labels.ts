// Honest labels for where a game came from (reanimator.md section 2). Pure, no DOM.
// The offline text must match OFFLINE_NOTICE in src/loop/reanimate.ts (a test pins it).
// This file must not import src/loop: the browser never loads server code.

/** Where a gallery game really came from. The label shown to the user is exactly this value. */
export type Provenance = 'pre-generated' | 'hand-written example';

export const LABEL_PRE_GENERATED: Provenance = 'pre-generated';
export const LABEL_HAND_WRITTEN: Provenance = 'hand-written example';
export const PROVENANCES: readonly Provenance[] = [LABEL_PRE_GENERATED, LABEL_HAND_WRITTEN];

export type GameOrigin =
  | { kind: 'gallery'; provenance: Provenance; provider?: string; note?: string }
  | { kind: 'live'; provider: string; offline: boolean };

export const LABEL_LIVE = 'generated just now';
export const LABEL_OFFLINE = 'offline stand-in, not generated just now';

export function labelFor(origin: GameOrigin): string {
  if (origin.kind === 'gallery') return origin.provenance;
  return origin.offline ? LABEL_OFFLINE : LABEL_LIVE;
}
