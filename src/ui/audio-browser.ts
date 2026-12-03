// The only place that touches the browser AudioContext, so audio.ts stays testable in Node.
// Effects are synthesized here at run time (written for this project, no sound files):
// thunder is filtered brown noise with a fast attack and a long decay; "lives" is a rising
// square-wave arpeggio; "dead" is a falling one.
import type { AudioContextLike, EffectName } from './audio';

export function createBrowserContext(): AudioContextLike {
  return new AudioContext();
}

function thunder(ctx: AudioContext): void {
  const t = ctx.currentTime;
  const seconds = 2.4;
  const buffer = ctx.createBuffer(1, Math.floor(ctx.sampleRate * seconds), ctx.sampleRate);
  const data = buffer.getChannelData(0);
  let last = 0;
  for (let i = 0; i < data.length; i++) {
    // Brown noise: integrated white noise, deeper than plain hiss.
    last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02;
    data[i] = last * 3.5;
  }
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.setValueAtTime(1100, t);
  filter.frequency.exponentialRampToValueAtTime(110, t + seconds);
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(0.7, t + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.25, t + 0.35);
  gain.gain.linearRampToValueAtTime(0.32, t + 0.5); // second roll
  gain.gain.exponentialRampToValueAtTime(0.0001, t + seconds);
  source.connect(filter).connect(gain).connect(ctx.destination);
  source.start(t);
  source.stop(t + seconds);
}

function arpeggio(ctx: AudioContext, notes: readonly number[], step: number): void {
  const t = ctx.currentTime;
  notes.forEach((freq, i) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.value = freq;
    const start = t + i * step;
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(0.06, start + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + step * 1.6);
    osc.connect(gain).connect(ctx.destination);
    osc.start(start);
    osc.stop(start + step * 1.7);
  });
}

/** Plays a named effect. The context is the real AudioContext made by createBrowserContext. */
export function playBrowserEffect(context: AudioContextLike, name: EffectName): void {
  const ctx = context as unknown as AudioContext; // createBrowserContext returns a real AudioContext
  if (name === 'thunder') thunder(ctx);
  else if (name === 'lives') arpeggio(ctx, [330, 440, 554, 659, 880], 0.09);
  else arpeggio(ctx, [440, 349, 262, 196], 0.16);
}
