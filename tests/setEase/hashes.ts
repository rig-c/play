import { RigPlayer, type ModelAssets } from '../../src/index';
import { loadRig } from '../rigFrames';
import { fnv, makeRoot } from '../setPhysicsProbe';
import { STEP, WAVE_SET, removeSet, setSets } from './player';

export interface B5Hashes {
  /** `${rig}/${mode}/${variant}` → FNV-1a over every frame's posedFrame() JSON (480 frames). */
  hashes: Record<string, string>;
}

/** B5: 480 frames — the set on at frame 60, off at frame 300 — hashed, without the option and with `ease: 0`. */
function b5Hash(assets: ModelAssets, tracks: boolean, clip: string, set: string, variant: 'absent' | 'ease0'): string {
  const root = makeRoot();
  const p = new RigPlayer(root, assets, { mode: 'canvas', tracks });
  const opts: unknown = variant === 'absent' ? 'absent' : { ease: 0 };
  let hash = 0x811c9dc5;
  try {
    p.play(clip);
    for (let i = 0; i < 480; i++) {
      if (i === 60) setSets(p, [set], opts);
      if (i === 300) removeSet(p, set, opts);
      p.advance(STEP);
      hash = fnv(JSON.stringify(p.posedFrame()), hash);
    }
    return hash.toString(16);
  } finally {
    p.dispose();
    root.remove();
  }
}

export async function setEaseB5Probe(): Promise<B5Hashes> {
  const rigs = [
    { rig: 'gesture', clip: 'swing', set: 'wave' },
    { rig: 'drape', clip: 'idle', set: 'raise' },
    { rig: 'wind-wave', clip: 'idle', set: WAVE_SET },
  ];
  const hashes: Record<string, string> = {};
  for (const { rig, clip, set } of rigs) {
    const assets = await loadRig(rig);
    try {
      for (const tracks of [false, true]) {
        for (const variant of ['absent', 'ease0'] as const) {
          hashes[`${rig}/${tracks ? 'tracks' : 'track'}/${variant}`] = b5Hash(assets, tracks, clip, set, variant);
        }
      }
    } finally {
      assets.dispose();
    }
  }
  return { hashes };
}
