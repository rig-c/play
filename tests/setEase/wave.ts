import { RigPlayer, type ModelAssets, type RigPlayer as RigPlayerType } from '../../src/index';
import type { ReadDocument } from '../../src/loadModel';
import { makeRoot } from '../setPhysicsProbe';
import { STEP, WAVE_BONES, WAVE_SET, identityKey, normDeg, recordLocals, setSets, worldAngle } from './player';

type Plant = 'swap-at-0' | 'overshoot';

function plant(p: RigPlayerType, what: Plant): void {
  (p as unknown as { easePlant: Plant | null }).easePlant = what;
}

/** The bones whose world rotation differs from `b`'s by more than nothing; the largest |Δ| in degrees. */
function maxWorldDiff(a: RigPlayerType, b: RigPlayerType, names: readonly string[]): number {
  let m = 0;
  for (const n of names) m = Math.max(m, Math.abs(normDeg(worldAngle(a, n) - worldAngle(b, n))));
  return m;
}

function identityDiffs(a: RigPlayerType, b: RigPlayerType): number {
  const x = a.slotIdentity().slots;
  const y = b.slotIdentity().slots;
  let n = Math.abs(x.length - y.length);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i].slot !== y[i].slot || x[i].attachment !== y[i].attachment || x[i].reason !== y[i].reason) n++;
  }
  return n;
}

/** The frame k (0 = the call) whose u = k·dt/ease is nearest ½; a tie within 1e-9 goes to the later frame. */
export function expectedSwapFrame(ease: number, dt: number): number {
  let best = 0;
  let bestD = Infinity;
  for (let k = 0; k * dt <= ease + dt; k++) {
    const d = Math.abs((k * dt) / ease - 0.5);
    if (d <= bestD + 1e-9) {
      best = k;
      bestD = Math.min(d, bestD);
    }
    if ((k * dt) / ease > 1) break;
  }
  return best;
}

/** One eased switch's figures (B1, B3, B4) for one direction. */
export interface EasePhase {
  /** Frames from the call (k = 0) to the frame the ease ends, inclusive. */
  frames: number;
  /** Per eased bone, the progress p at k = 0 … frames. */
  progress: Record<string, number[]>;
  /** B1: p non-decreasing (1e-9) and inside [0, 1] (1e-9) for every bone. */
  monotonic: boolean;
  /** min p and max p over all bones and frames. */
  pMin: number;
  pMax: number;
  /** Largest decrease of p between consecutive frames (0 when monotonic). */
  pDrop: number;
  /** Frames skipped because shortestΔ(start, end) was under 1e-9 (no progress to measure). */
  skipped: number;
  /** B3: the first frame k whose slot identity is the new composition's, and the one expected. */
  swapFrame: number;
  expectedSwap: number;
  /** Before the swap the identity was the old composition's on every frame, and after it the new one's. */
  swapClean: boolean;
  /** B4: from the first frame after the ease ends, over 60 frames: max |Δ world rotation| (degrees) over every bone, and slot identity diffs. */
  endWorldDiff: number;
  endIdentityDiffs: number;
  /** The same on the frame the ease ends (reported). */
  endFrameWorldDiff: number;
}

export interface EaseRun {
  mode: 'track' | 'tracks';
  ease: number;
  plant: Plant | 'none';
  activation: EasePhase;
  deactivation: EasePhase;
  /** What `slotIdentity()` reports on the frame before the activation's swap. */
  midIdentity: { sets: readonly string[]; set: string | null; coveredSlots: Array<[string, string | null, string | null]> };
}

function boneNames(assets: ModelAssets): string[] {
  return (assets.document as ReadDocument).doc.bones.map((b) => b.name);
}

/**
 * One eased activation and deactivation on wave, with three twins stepped in
 * lock-step: `ctl` never switches (the clip's locals, the base composition),
 * `on` switches instantly at the activation and stays on (the drawn locals,
 * the set's composition), `inst` switches instantly at both calls (B4's
 * reference).
 */
export function runWave(assets: ModelAssets, tracks: boolean, ease: number, plantWhat: Plant | 'none'): EaseRun {
  const root = makeRoot();
  const make = (): RigPlayerType => new RigPlayer(root, assets, { mode: 'canvas', tracks });
  const p = make();
  const ctl = make();
  const on = make();
  const inst = make();
  const all = [p, ctl, on, inst];
  const names = boneNames(assets);
  try {
    if (plantWhat !== 'none') plant(p, plantWhat);
    const rp = recordLocals(p, WAVE_BONES);
    const rc = recordLocals(ctl, WAVE_BONES);
    const ro = recordLocals(on, WAVE_BONES);
    for (const x of all) x.play('idle');
    for (let i = 0; i < 30; i++) for (const x of all) x.advance(STEP);
    let midIdentity: EaseRun['midIdentity'] | null = null;

    const phase = (activation: boolean): EasePhase => {
      const expectedSwap = expectedSwapFrame(ease, STEP);
      const endFrame = Math.ceil(ease / STEP - 1e-9);
      if (activation) {
        setSets(p, [WAVE_SET], { ease });
        setSets(on, [WAVE_SET], 'absent');
        setSets(inst, [WAVE_SET], 'absent');
      } else {
        setSets(p, [], { ease });
        setSets(inst, [], 'absent');
      }
      // Old and new compositions: activation goes ctl → on, deactivation on → ctl.
      const oldP = activation ? ctl : on;
      const newP = activation ? on : ctl;
      const progress: Record<string, number[]> = Object.fromEntries(WAVE_BONES.map((b) => [b, []]));
      let skipped = 0;
      let swapFrame = -1;
      let swapClean = true;
      let endFrameWorldDiff = NaN;
      for (let k = 0; k <= endFrame; k++) {
        if (k > 0) for (const x of all) x.advance(STEP);
        for (const b of WAVE_BONES) {
          const clip = rc.get(b) as number;
          const drawn = ro.get(b) as number;
          const shown = rp.get(b) as number;
          const start = activation ? clip : drawn;
          const end = activation ? drawn : clip;
          const den = normDeg(end - start);
          if (Math.abs(den) < 1e-9) {
            skipped++;
            progress[b].push(NaN);
            continue;
          }
          progress[b].push(normDeg(shown - start) / den);
        }
        const id = identityKey(p.slotIdentity());
        const isNew = id === identityKey(newP.slotIdentity());
        const isOld = id === identityKey(oldP.slotIdentity());
        if (swapFrame < 0) {
          if (isNew) swapFrame = k;
          else if (!isOld) swapClean = false;
          else if (activation && midIdentity === null && k === expectedSwap - 1) {
            const s = p.slotIdentity();
            midIdentity = {
              sets: s.sets,
              set: s.set,
              coveredSlots: s.slots
                .filter((x) => ['forearm_r_front', 'upperarm_r', 'forearm_r'].includes(x.slot))
                .map((x) => [x.slot, x.attachment, x.reason]),
            };
          }
        } else if (!isNew) swapClean = false;
        if (k === endFrame) endFrameWorldDiff = maxWorldDiff(p, inst, names);
      }
      let endWorldDiff = 0;
      let endIdentityDiffs = 0;
      for (let i = 0; i < 60; i++) {
        for (const x of all) x.advance(STEP);
        endWorldDiff = Math.max(endWorldDiff, maxWorldDiff(p, inst, names));
        endIdentityDiffs += identityDiffs(p, inst);
      }
      let pMin = Infinity;
      let pMax = -Infinity;
      let pDrop = 0;
      for (const b of WAVE_BONES) {
        let prev = -Infinity;
        for (const v of progress[b]) {
          if (Number.isNaN(v)) continue;
          pMin = Math.min(pMin, v);
          pMax = Math.max(pMax, v);
          if (prev !== -Infinity) pDrop = Math.max(pDrop, prev - v);
          prev = v;
        }
      }
      return {
        frames: endFrame,
        progress,
        monotonic: pDrop <= 1e-9 && pMin >= -1e-9 && pMax <= 1 + 1e-9,
        pMin,
        pMax,
        pDrop,
        skipped,
        swapFrame,
        expectedSwap,
        swapClean,
        endWorldDiff,
        endIdentityDiffs,
        endFrameWorldDiff,
      };
    };

    const activation = phase(true);
    for (let i = 0; i < 30; i++) for (const x of all) x.advance(STEP);
    const deactivation = phase(false);
    return {
      mode: tracks ? 'tracks' : 'track',
      ease,
      plant: plantWhat,
      activation,
      deactivation,
      midIdentity: midIdentity ?? { sets: [], set: null, coveredSlots: [] },
    };
  } finally {
    for (const x of all) x.dispose();
    root.remove();
  }
}
