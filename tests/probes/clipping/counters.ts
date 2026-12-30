import { type PosedFrame } from '../../../src/posedFrame';
import { type RawPose } from '@rig-c/core/core';
import { loadRig, poseAt, rigidOnly } from '../../rigFrames';
import { type ClipCounterStep, type ClipCountersProbeResult } from './types';
import { CLIP_RIG, CLIP_TIME, NUDGED_SLOT, clipRenderer, clipElements, clipsIgnored, withTrailing } from './capture';

/**
 * Writes-on-change, the disable switch, and the nested-clip rule — all on one
 * renderer, because each step's meaning is "what changed since the last one".
 * No pixels here: every number below is a deterministic counter. The steps
 * are frames of the cases in order: `tilted` twice, `tilted_moved` (the
 * polygon moved), `nudge` (that polygon, and one leaf bone moved), the same
 * frame with clipping off and on again, and `nested`.
 */
export async function clipCountersProbe(): Promise<ClipCountersProbeResult> {
  const assets = await loadRig(CLIP_RIG);
  const moment = (animation: string): { pose: RawPose; frame: PosedFrame } => {
    const { pose, frame } = poseAt(assets, animation, CLIP_TIME);
    return { pose, frame: rigidOnly(frame) };
  };
  const tilted = moment('tilted');
  const drawOrder = tilted.pose.drawOrder;

  const root = document.createElement('div');
  root.style.position = 'absolute';
  root.style.left = '0';
  root.style.top = '0';
  document.body.appendChild(root);
  const renderer = clipRenderer(root, assets);

  let previous = new Map<string, string>();
  function step(at: { pose: RawPose; frame: PosedFrame }): ClipCounterStep {
    renderer.render(withTrailing(at.frame));
    const reports = clipElements(root, drawOrder, 0, drawOrder.length - 1);
    const now = new Map(reports.map((r) => [r.slot, r.clipPath]));
    const changedSlots: string[] = [];
    for (const [slot, value] of now) {
      if (previous.get(slot) !== value) changedSlots.push(slot);
    }
    previous = now;
    return {
      clipWriteCount: renderer.clipWriteCount,
      clipCount: renderer.clipCount,
      clipSkipCount: renderer.clipSkipCount,
      clipsIgnored: clipsIgnored(at.pose, at.frame),
      elementsWithClipPath: reports.filter((r) => r.clipPath !== '').length,
      changedSlots,
    };
  }

  const firstRender = step(tilted);
  const inRangeElements = firstRender.elementsWithClipPath;
  const secondRender = step(tilted);

  // The polygon itself moved: every covered element's local polygon changes.
  const polygonMoved = step(moment('tilted_moved'));

  // One leaf bone moved under the moved polygon: exactly the one slot on that
  // bone moves, and the bone has no child for anything else to follow it.
  const nudged = moment('nudge');
  const oneSlotMoved = step(nudged);

  renderer.clipping = false;
  const disabled = step(nudged);
  renderer.clipping = true;
  const reEnabled = step(nudged);

  // A second clipping attachment while the first is still in force: the draw
  // loop's clipStart ignores it, so the frame never carries it — the slots
  // after it stay under the first clip, and it is counted where the frame is
  // read.
  const nested = step(moment('nested'));

  renderer.dispose();
  root.remove();

  return {
    inRangeElements,
    movedSlot: NUDGED_SLOT,
    firstRender,
    secondRender,
    polygonMoved,
    oneSlotMoved,
    disabled,
    reEnabled,
    nested,
  };
}
