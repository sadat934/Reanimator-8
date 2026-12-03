// Repair-loop lights: Generate, Compile, Test, Repair. Pure, no DOM. Driven by the same progress
// events the terminal log shows, so the lights can never claim more than the server reported.
// The server sends compile-error, repairing and the next generating event back to back, so a red
// light stays red until the next attempt replaces it. That keeps a failure visible during the repair.
import type { ProgressEvent } from '../shared/api';

export type StageName = 'generate' | 'compile' | 'test' | 'repair';
export type Light = 'idle' | 'active' | 'ok' | 'fail';
export type Verdict = 'none' | 'lives' | 'dead';

export const STAGE_NAMES: readonly StageName[] = ['generate', 'compile', 'test', 'repair'];
export const STAGE_LABELS: Readonly<Record<StageName, string>> = {
  generate: 'Generate',
  compile: 'Compile',
  test: 'Test',
  repair: 'Repair',
};

/** Same value as MAX_ATTEMPTS in src/loop/reanimate.ts (a test pins the equality). */
export const MAX_ATTEMPTS = 3;

export const IDLE_CAPTION = 'Speak a spell to watch the machine write, compile, test and repair a game.';

export interface StageView {
  lights: Record<StageName, Light>;
  /** Current attempt, 0 before the first one. */
  attempt: number;
  verdict: Verdict;
  caption: string;
}

const allIdle = (): Record<StageName, Light> => ({ generate: 'idle', compile: 'idle', test: 'idle', repair: 'idle' });

export const initialStages: StageView = { lights: allIdle(), attempt: 0, verdict: 'none', caption: IDLE_CAPTION };

const of = (attempt: number): string => `Attempt ${attempt} of ${MAX_ATTEMPTS}`;

export function stagesReduce(view: StageView, event: ProgressEvent): StageView {
  const lights = { ...view.lights };
  const n = event.attempt;
  switch (event.kind) {
    case 'start':
      return { lights: allIdle(), attempt: 0, verdict: 'none', caption: 'Waking the machine...' };
    case 'generating':
      lights.generate = 'active';
      if (n > 1) lights.repair = 'active';
      return {
        ...view,
        lights,
        attempt: n,
        caption: n > 1 ? `${of(n)}: the model is repairing its own code.` : `${of(n)}: the model is writing Octo code.`,
      };
    case 'provider':
      lights.generate = 'ok';
      return { ...view, lights, caption: `${of(n)}: code received. Compiling and testing it.` };
    case 'compile-error':
      lights.compile = 'fail';
      lights.test = 'idle';
      return { ...view, lights, caption: `${of(n)}: the code did not compile.` };
    case 'test-failed':
      lights.compile = 'ok';
      lights.test = 'fail';
      return { ...view, lights, caption: `${of(n)}: it compiled, but the test run failed.` };
    case 'repairing':
      lights.repair = 'active';
      return { ...view, lights, caption: `${of(n)}: sending the problem back to the model.` };
    case 'success':
      lights.generate = 'ok';
      lights.compile = 'ok';
      lights.test = 'ok';
      if (lights.repair !== 'idle') lights.repair = 'ok';
      return {
        lights,
        attempt: n,
        verdict: 'lives',
        caption: n > 1 ? `It lives! Repaired and passed on attempt ${n}.` : 'It lives! Passed on the first attempt.',
      };
    case 'failure':
      return stagesAbort({ ...view, lights });
  }
}

/** Ends a run that failed or broke off: any light still working turns red. */
export function stagesAbort(view: StageView): StageView {
  const lights = { ...view.lights };
  for (const name of STAGE_NAMES) if (lights[name] === 'active') lights[name] = 'fail';
  const tries = view.attempt > 0 ? ` after ${view.attempt} attempt${view.attempt === 1 ? '' : 's'}` : '';
  return { ...view, lights, verdict: 'dead', caption: `The ghost stays dead${tries}. Try a simpler spell.` };
}
