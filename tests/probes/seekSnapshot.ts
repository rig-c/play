import { loadRig } from '../rigFrames';
import { makeGlRoot } from './stage';
import type { SeekSnapshotProbeResult } from './seek-snapshot/types';
import { measureSeeks } from './seek-snapshot/measureSeeks';
import { measureScrub } from './seek-snapshot/measureScrub';
import { checkInvalidation } from './seek-snapshot/checkInvalidation';

export type { SeekSnapshotProbeResult } from './seek-snapshot/types';

/**
 * Snapshot-backed deterministic seek (#141):
 * 1. Oracle: seek in forward, backward (warm and cold), random (warm and cold),
 *    repeated, and off-grid order equals the 1.11.1 cold-replay reference
 *    (openTrack / openTracks reopened at 0 + stepTo in 1/60 increments) at
 *    tolerance 0 on bone transforms, all 21 physics state fields per constraint,
 *    and posed frames.
 * 2. Positive control on physics comparator: perturbing a physics state field
 *    in a cached snapshot fails by constraint and field name.
 * 3. Cost: independent of t after warm-up (<= 1 step for warm-grid, 0 for
 *    warm-exact, p95 <= 10 ms).
 * 4. Two-rig pose per frame over the clip: p95 <= 20 ms, deadline misses <= 1%.
 * 5. Mutant: snapshot taken after an attachment-set switch (setSet) not
 *    invalidated -> oracle differs by slot/attachment name.
 */
export async function seekSnapshotProbe(): Promise<SeekSnapshotProbeResult> {
  const cloth = await loadRig('cloth', { regions: 'none' });
  const look = await loadRig('look', { regions: 'none' });
  const setsAssets = await loadRig('sets-packed', { regions: 'none' });
  const figure = await loadRig('figure', { regions: 'none' });
  const root = makeGlRoot();

  try {
    return {
      rigs: measureSeeks(root, cloth, look),
      twoRigClip: measureScrub(root, look, cloth),
      invalidation: checkInvalidation(root, setsAssets, cloth, figure),
    };
  } finally {
    root.remove();
    cloth.dispose();
    look.dispose();
    setsAssets.dispose();
    figure.dispose();
  }
}
