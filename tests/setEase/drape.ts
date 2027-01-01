import { RigPlayer, type ModelAssets } from '../../src/index';
import type { ReadDocument } from '../../src/loadModel';
import { dist, makeRoot, tips, type Tips } from '../setPhysicsProbe';
import { STEP, removeSet, setSets } from './player';

export interface DrapeEaseRun {
  mode: 'track' | 'tracks';
  clip: 'idle' | 'shift';
  option: 'none' | 'carry' | 'ease' | 'ease+carry' | 'ease+reset';
  /** A diagnostic, reported and not barred: `g0` sets every constraint's gravity to 0 after `play`, as #173's. */
  diagnostic?: 'g0';
  R: number;
  /** The frame (0 = the call) of `maxAct`. */
  maxActFrame: number;
  /** Max D over the activation: the call and every frame to the ease's end (for the instant options, the call and the 30 frames after it). */
  maxAct: number;
  dAct: number;
  dFirst: number;
  /** The switched pose's own idle range (2–3 s after the switch). */
  Rafter: number;
  /** Deactivation, same option: max D over its ease (or 30 frames). */
  maxDeact: number;
}

const SLEEVE = ['sleeve_1', 'sleeve_2', 'sleeve_3'];

export function runDrape(assets: ModelAssets, tracks: boolean, clip: 'idle' | 'shift', option: DrapeEaseRun['option'], ease: number, diagnostic?: 'g0'): DrapeEaseRun {
  const doc = (assets.document as ReadDocument).doc;
  const lengths = new Map(doc.bones.map((b) => [b.name, (b as { length?: number }).length ?? 0]));
  const root = makeRoot();
  const p = new RigPlayer(root, assets, { mode: 'canvas', tracks });
  const opts: unknown =
    option === 'none' ? 'absent' : option === 'carry' ? { physics: 'carry' } : option === 'ease' ? { ease } : option === 'ease+carry' ? { ease, physics: 'carry' } : { ease, physics: 'reset' };
  const span = option === 'none' || option === 'carry' ? 30 : Math.ceil(ease / STEP - 1e-9);
  const sleeve = (): Tips => tips(p, lengths, SLEEVE, 'shoulder');
  try {
    p.play(clip);
    if (diagnostic === 'g0') {
      for (const c of doc.constraints) if (c.kind === 'physics') p.setPhysicsParameters(c.name, { gravity: 0 });
    }
    for (let i = 0; i < 120; i++) p.advance(STEP);
    let prev = sleeve();
    let R = 0;
    for (let i = 0; i < 120; i++) {
      p.advance(STEP);
      const cur = sleeve();
      R = Math.max(R, dist(cur, prev));
      prev = cur;
    }
    setSets(p, ['raise'], opts);
    let cur = sleeve();
    const dAct = dist(cur, prev);
    let maxAct = dAct;
    let maxActFrame = 0;
    let dFirst = 0;
    prev = cur;
    for (let k = 1; k <= span; k++) {
      p.advance(STEP);
      cur = sleeve();
      const d = dist(cur, prev);
      if (k === 1) dFirst = d;
      if (d > maxAct) {
        maxAct = d;
        maxActFrame = k;
      }
      prev = cur;
    }
    let Rafter = 0;
    for (let i = 0; i < 180 - span; i++) {
      p.advance(STEP);
      cur = sleeve();
      if (i >= 180 - span - 60) Rafter = Math.max(Rafter, dist(cur, prev));
      prev = cur;
    }
    removeSet(p, 'raise', opts);
    cur = sleeve();
    let maxDeact = dist(cur, prev);
    prev = cur;
    for (let k = 1; k <= span; k++) {
      p.advance(STEP);
      cur = sleeve();
      maxDeact = Math.max(maxDeact, dist(cur, prev));
      prev = cur;
    }
    return { mode: tracks ? 'tracks' : 'track', clip, option, ...(diagnostic === undefined ? {} : { diagnostic }), R, maxAct, maxActFrame, dAct, dFirst, Rafter, maxDeact };
  } finally {
    p.dispose();
    root.remove();
  }
}
