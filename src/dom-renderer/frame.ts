import type { PosedClip, PosedSlot } from '../posedFrame.js';
import { hasSimpleFill } from './clip-path.js';

interface Counts {
  clipCount: number;
  clipSkipCount: number;
  clipWriteCount: number;
  rigidRasterCount: number;
  meshCount: number;
  meshReuseCount: number;
  canvasReallocCount: number;
  triangleCount: number;
}

export function resetCounts(counts: Counts): void {
  counts.clipCount = 0;
  counts.rigidRasterCount = 0;
  counts.clipSkipCount = 0;
  counts.clipWriteCount = 0;
  counts.meshCount = 0;
  counts.meshReuseCount = 0;
  counts.canvasReallocCount = 0;
  counts.triangleCount = 0;
}

// Whole-skeleton fast path: one clip covers every slot of the frame, so
// every element is inside it — one clip-path on the root beats one per
// element. The frame shares one clip object across the slots it covers,
// so "every slot" is an identity test. An inverse clip is excluded: its
// CSS form needs an outer ring around the element's own box, and the root
// is an origin element with no box to use.
export function wholeClip(order: PosedSlot[], enabled: boolean): PosedClip | undefined {
  const first = order[0]?.clip;
  if (!enabled || !first || first.inverse || first.polygon.length < 6) return;
  for (let i = 1; i < order.length; i++) if (order[i].clip !== first) return;
  return first;
}

export function acceptClip(
  clip: PosedClip,
  seen: Map<PosedClip, boolean>,
  counts: Pick<Counts, 'clipCount' | 'clipSkipCount'> & { clipping: boolean },
): boolean {
  const known = seen.get(clip);
  if (known !== undefined) return known;
  // CSS fills crossing polygons and hides collinear ones. Both must stay unclipped.
  const valid = counts.clipping && clip.polygon.length >= 6 && clip.polygon.length % 2 === 0 && hasSimpleFill(clip.polygon);
  seen.set(clip, valid);
  if (valid) counts.clipCount++;
  else counts.clipSkipCount++;
  return valid;
}
