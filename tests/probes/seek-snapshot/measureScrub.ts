import { RigPlayer, type ModelAssets } from '../../../src/index';
import { type SeekSnapshotProbeResult } from './types';

export function measureScrub(root: HTMLElement, look: ModelAssets, cloth: ModelAssets): SeekSnapshotProbeResult['twoRigClip'] {
  const dt = 1 / 60;
  // Bar 3: Two-rig pose per frame over the clip (forward + backward scrub)
  const p1 = new RigPlayer(root, look, { mode: 'canvas' });
  const p2 = new RigPlayer(root, cloth, { mode: 'canvas' });
  p1.play('tilt');
  p2.play('hang');
  const clipFrames = 240;
  const twoRigSamples: number[] = [];
  for (let i = 0; i < clipFrames; i++) {
    const t = i * dt;
    const t0 = performance.now();
    p1.seek(t);
    p2.seek(t);
    twoRigSamples.push(performance.now() - t0);
  }
  for (let i = clipFrames - 1; i >= 0; i--) {
    const t = i * dt;
    const t0 = performance.now();
    p1.seek(t);
    p2.seek(t);
    twoRigSamples.push(performance.now() - t0);
  }
  p1.dispose();
  p2.dispose();
  const sortedTwoRig = [...twoRigSamples].sort((a, b) => a - b);
  const twoRigP50 = sortedTwoRig[Math.floor(sortedTwoRig.length * 0.5)];
  const twoRigP95 = sortedTwoRig[Math.min(sortedTwoRig.length - 1, Math.floor(sortedTwoRig.length * 0.95))];
  const twoRigMax = sortedTwoRig[sortedTwoRig.length - 1];
  const deadlineMisses = twoRigSamples.filter((ms) => ms > 20).length;

  return {
    frames: twoRigSamples.length,
    p50Ms: Number(twoRigP50.toFixed(4)),
    p95Ms: Number(twoRigP95.toFixed(4)),
    maxMs: Number(twoRigMax.toFixed(4)),
    deadlineMissPct: Number(((deadlineMisses / twoRigSamples.length) * 100).toFixed(2)),
  };
}
