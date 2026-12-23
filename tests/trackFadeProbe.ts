import { RigPlayer, type RigPlayer as RigPlayerType } from '../src/index';
import { loadRig } from './rigFrames';
import { makeRoot } from './setPhysicsProbe';

/**
 * What a layer weighs on the pose after `play(name, { track: 1, mix })` (#335).
 * `nudge` holds the leaf bone `badge` 13 units off its setup pose for its whole
 * length and `walk` does not key it, so the layer's weight is the bone's
 * distance from a player without the layer over the distance a cut-in puts it
 * at, all three players at the same time. Read after the call itself (index 0)
 * and after each of the following steps.
 */
const DT = 1 / 60;
const LEAD_STEPS = 12;
/** 0.2 s is 12 steps; two more show the value held. */
export const FADE = 0.2;
const READ_STEPS = 14;

export interface TrackFadeProbeResult {
  /** `play(…, { track: 1, mix })` on a track that never held an entry. */
  neverHeld: number[];
  /** `clear(1)` and then the same `play`, in one tick. */
  clearedSameTick: number[];
  /** `clear(1)`, one step, and then the same `play`. */
  clearedStepBefore: number[];
  /** The same `play` once a layer's own `clear(1, { mix })` has run out. */
  afterClearRanOut: number[];
  entryAfterClearRanOut: unknown;
  /** The same `play` halfway through a layer's `clear(1, { mix })`. */
  duringClear: number[];
  /** A full-weight layer, `clear(1)`, and a `play` with a mix, in one tick. */
  clearOverRunningLayer: number[];
  /** `play(…, { track: 1, alpha: 0 })`, then `setAlpha(1, k / 12)` at step k. */
  alphaRamp: number[];
  /** Whether the clipping attachment `nudge` keys (and `walk` does not show) is up at weight 0: with no layer, after a clear, at alpha 0. */
  clipAtWeightZero: { noLayer: boolean; cleared: boolean; alphaZero: boolean };
  /** `composed` at each named point of a default player's life, and of a `tracks: true` one's. */
  composed: { created: boolean; afterPlainPlay: boolean; afterCompose: boolean; afterLayerEnded: boolean; afterPlainPlayAgain: boolean };
  composedTracksOption: { created: boolean; afterPlainPlay: boolean };
  /** Poses taken by a composing call before track 0 has advanced, and by the next one 45 steps later. */
  posesComposeAtZero: number;
  posesComposeLater: number;
}

export async function trackFadeProbe(): Promise<TrackFadeProbeResult> {
  const assets = await loadRig('figure');
  const players: RigPlayerType[] = [];
  const open = (options: ConstructorParameters<typeof RigPlayer>[2] = {}): RigPlayerType => {
    const p = new RigPlayer(makeRoot(), assets, options);
    players.push(p);
    return p;
  };
  const layer = { track: 1, loop: true, mix: FADE };

  /** `prepare` and `start` at the same player time; `each` before every read step. */
  const weights = (prepare: (p: RigPlayerType) => void, start: (p: RigPlayerType) => void, each: (p: RigPlayerType, k: number) => void = () => {}): number[] => {
    const base = open();
    const full = open();
    const p = open();
    base.play('walk');
    full.play('walk');
    full.play('nudge', { track: 1, loop: true });
    p.play('walk');
    for (let i = 0; i < LEAD_STEPS; i++) p.advance(DT);
    prepare(p);
    while (base.time < p.time - 1e-9) {
      base.advance(DT);
      full.advance(DT);
    }
    start(p);
    const read = (): number => {
      const [b, f, q] = [base.bone('badge'), full.bone('badge'), p.bone('badge')];
      return Math.hypot(q.x - b.x, q.y - b.y) / Math.hypot(f.x - b.x, f.y - b.y);
    };
    const out = [read()];
    for (let k = 1; k <= READ_STEPS; k++) {
      for (const q of [base, full, p]) q.advance(DT);
      each(p, k);
      out.push(read());
    }
    return out;
  };
  const steps = (p: RigPlayerType, n: number): void => {
    for (let i = 0; i < n; i++) p.advance(DT);
  };
  const nothing = (): void => {};
  const play = (p: RigPlayerType): void => p.play('nudge', layer);

  const neverHeld = weights(nothing, play);
  const clearedSameTick = weights(nothing, (p) => { p.clear(1); play(p); });
  const clearedStepBefore = weights((p) => { p.clear(1); steps(p, 1); }, play);
  let entryAfterClearRanOut: unknown;
  const afterClearRanOut = weights((p) => {
    p.play('nudge', { track: 1, loop: true });
    p.clear(1, { mix: FADE });
    steps(p, 30);
    entryAfterClearRanOut = p.entry(1);
  }, play);
  const duringClear = weights((p) => {
    p.play('nudge', { track: 1, loop: true });
    p.clear(1, { mix: FADE });
    steps(p, 6);
  }, play);
  const clearOverRunningLayer = weights((p) => {
    p.play('nudge', { track: 1, loop: true });
    steps(p, 6);
  }, (p) => { p.clear(1); play(p); });
  const alphaRamp = weights(nothing, (p) => p.play('nudge', { track: 1, loop: true, alpha: 0 }), (p, k) => p.setAlpha(1, Math.min(1, k / 12)));

  const clips = (start: (p: RigPlayerType) => void): boolean => {
    const p = open();
    p.play('walk');
    start(p);
    return p.posedFrame().order.some((s) => s.clip !== undefined);
  };
  const clipAtWeightZero = {
    noLayer: clips(nothing),
    cleared: clips((p) => { p.clear(1); play(p); }),
    alphaZero: clips((p) => p.play('nudge', { track: 1, loop: true, alpha: 0 })),
  };

  const c = open();
  const created = c.composed;
  c.play('walk');
  steps(c, 3);
  const afterPlainPlay = c.composed;
  c.clear(1);
  const afterCompose = c.composed;
  steps(c, 3);
  const afterLayerEnded = c.composed && c.entry(1) === null;
  c.play('walk');
  const afterPlainPlayAgain = c.composed;

  const t = open({ tracks: true });
  const tracksCreated = t.composed;
  t.play('walk');

  let poses = 0;
  const z = open({ adjust: () => { poses++; } });
  z.play('walk');
  poses = 0;
  z.clear(1);
  const posesComposeAtZero = poses;
  steps(z, 45);
  poses = 0;
  z.play('nudge', { track: 1 });
  const posesComposeLater = poses;

  const result: TrackFadeProbeResult = {
    neverHeld, clearedSameTick, clearedStepBefore, afterClearRanOut, entryAfterClearRanOut, duringClear, clearOverRunningLayer, alphaRamp, clipAtWeightZero,
    composed: { created, afterPlainPlay, afterCompose, afterLayerEnded, afterPlainPlayAgain },
    composedTracksOption: { created: tracksCreated, afterPlainPlay: t.composed },
    posesComposeAtZero, posesComposeLater,
  };
  for (const p of players) p.dispose();
  assets.dispose();
  return result;
}
