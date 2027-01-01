import { RigPlayer, type ModelAssets } from '../../src/index';
import { makeRoot } from '../setPhysicsProbe';
import { STEP, WAVE_BONES, WAVE_SET, normDeg, recordLocals, setSets } from './player';

export interface ReversalRun {
  mode: 'track' | 'tracks';
  /** Largest frame-to-frame step (degrees, any eased bone's shown local) over an uninterrupted eased activation. */
  ownMax: number;
  /** The same over an activation reversed (`setSets([], { ease })`) at frame 9 (u = 0.3), through the reversal's end. */
  reversedMax: number;
  /** The step at the reversal's call and the frame after it. */
  atCall: number;
  firstAfter: number;
  /** For contrast: the same reversal made instantly (no ease). */
  instantMax: number;
}

export function runReversal(assets: ModelAssets, tracks: boolean, ease: number): ReversalRun {
  const one = (reverse: 'none' | 'ease' | 'instant'): { max: number; atCall: number; firstAfter: number } => {
    const root = makeRoot();
    const p = new RigPlayer(root, assets, { mode: 'canvas', tracks });
    try {
      const rec = recordLocals(p, WAVE_BONES);
      p.play('idle');
      for (let i = 0; i < 30; i++) p.advance(STEP);
      let prev = WAVE_BONES.map((b) => rec.get(b) as number);
      let max = 0;
      let atCall = 0;
      let firstAfter = 0;
      const take = (): number => {
        const cur = WAVE_BONES.map((b) => rec.get(b) as number);
        const s = Math.max(...cur.map((v, i) => Math.abs(normDeg(v - prev[i]))));
        prev = cur;
        max = Math.max(max, s);
        return s;
      };
      setSets(p, [WAVE_SET], { ease });
      take();
      const endFrame = Math.ceil(ease / STEP - 1e-9);
      const frames = reverse === 'none' ? endFrame : 9;
      for (let k = 1; k <= frames; k++) { p.advance(STEP); take(); }
      if (reverse !== 'none') {
        setSets(p, [], reverse === 'ease' ? { ease } : 'absent');
        atCall = take();
        for (let k = 1; k <= endFrame; k++) {
          p.advance(STEP);
          const s = take();
          if (k === 1) firstAfter = s;
        }
      }
      return { max, atCall, firstAfter };
    } finally {
      p.dispose();
      root.remove();
    }
  };
  const own = one('none');
  const rev = one('ease');
  const inst = one('instant');
  return { mode: tracks ? 'tracks' : 'track', ownMax: own.max, reversedMax: rev.max, atCall: rev.atCall, firstAfter: rev.firstAfter, instantMax: inst.max };
}
