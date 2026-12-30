import { type PosedFrame } from '../../../src/posedFrame';
import { loadRig, poseAt } from '../../rigFrames';
import { type ClipPartMaskProbeResult } from './types';
import { CLIP_BOX, CLIP_RIG, MASK_POSE, openClipCapture, clipRenderer, clipCounters, clipElements, clipRange, cssPolygon } from './capture';

/**
 * The rig's own part mask: in `mask`, slot `clip` shows a convex polygon that
 * ends at `head`, so it covers the figure's back half and torso and leaves
 * what is drawn after the head alone.
 *
 * The two captures draw only the slots IN that range, so the only difference
 * between them is the clip itself — which is what lets the spec mask one and
 * compare it to the other.
 */
export async function clipPartMaskProbe(): Promise<ClipPartMaskProbeResult> {
  const assets = await loadRig(CLIP_RIG);
  const { pose, frame } = poseAt(assets, MASK_POSE.animation, MASK_POSE.time);
  const range = clipRange(pose, frame);
  const { startIndex, endIndex } = range;

  const inRangeSlots: string[] = [];
  const outOfRangeSlots: string[] = [];
  pose.drawOrder.forEach((slot, i) => {
    if (i === startIndex) return;
    (i > startIndex && i <= endIndex ? inRangeSlots : outOfRangeSlots).push(slot);
  });

  // Full render first — the DOM report needs the out-of-range slots present.
  const full = openClipCapture('clip-part-full', CLIP_BOX.height * 2);
  const fullRenderer = clipRenderer(full.root, assets);
  fullRenderer.render(frame);
  const elements = clipElements(full.root, pose.drawOrder, startIndex, endIndex);
  const rootClipPath = full.root.style.clipPath;

  // Now only the slots in the clip's range, so the captures differ in nothing
  // but the clip.
  const inRange: PosedFrame = { order: frame.order.filter((slot) => slot.z > startIndex && slot.z <= endIndex) };

  const clipped = openClipCapture('clip-part-a', 0);
  const clippedRenderer = clipRenderer(clipped.root, assets);
  clippedRenderer.render(inRange);

  const unclipped = openClipCapture('clip-part-b', CLIP_BOX.height);
  const unclippedRenderer = clipRenderer(unclipped.root, assets);
  unclippedRenderer.clipping = false;
  unclippedRenderer.render(inRange);

  return {
    startSlot: range.startSlot,
    endSlot: range.endSlot,
    inRangeSlots,
    outOfRangeSlots,
    polygon: cssPolygon(range.clip),
    counters: clipCounters(clippedRenderer),
    elements,
    rootClipPath,
    clipped: clipped.capture,
    unclipped: unclipped.capture,
  };
}
