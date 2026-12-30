import { frameAt, loadRig, poseAt, rigidOnly } from '../../rigFrames';
import { type ClipRigidProbeResult } from './types';
import { CLIP_BOX, CLIP_RIG, CLIP_TIME, openClipCapture, clipRenderer, clipCounters, clipElements, clipRange, cssPolygon, withTrailing } from './capture';

/**
 * The rigid tier under a tilted clip: the figure's rigid slots only, so every
 * element here is an `<img>` posed by a full matrix — the figure's bones are
 * turned at rest — and every clip-path has to come back through that matrix's
 * inverse.
 *
 * `tilted` starts in the first slot and ends at the LAST one, so it covers
 * every drawn element (which is what makes the whole capture maskable), and a
 * frame slot past its range that draws nothing (`UNDRAWN_AFTER_CLIP`) keeps the
 * root fast path shut — the renderer takes it only for a clip over every slot.
 */
export async function clipRigidProbe(): Promise<ClipRigidProbeResult> {
  const assets = await loadRig(CLIP_RIG);

  // The control first: `cover`, a quad far larger than the figure over the
  // same range, so every element carries a clip-path and none loses a pixel.
  const control = openClipCapture('clip-rigid-c', CLIP_BOX.height * 2);
  const controlRenderer = clipRenderer(control.root, assets);
  controlRenderer.render(withTrailing(rigidOnly(frameAt(assets, 'cover', CLIP_TIME))));

  const { pose, frame } = poseAt(assets, 'tilted', CLIP_TIME);
  const range = clipRange(pose, frame);
  const rigid = rigidOnly(frame);

  const clipped = openClipCapture('clip-rigid-a', 0);
  const clippedRenderer = clipRenderer(clipped.root, assets);
  clippedRenderer.render(withTrailing(rigid));

  const unclipped = openClipCapture('clip-rigid-b', CLIP_BOX.height);
  const unclippedRenderer = clipRenderer(unclipped.root, assets);
  unclippedRenderer.clipping = false;
  unclippedRenderer.render(rigid);

  const reports = clipElements(clipped.root, pose.drawOrder, 0, pose.drawOrder.length - 1);
  let rotatedOrScaled = 0;
  for (const el of Array.from(clipped.root.children)) {
    if (!(el instanceof HTMLImageElement) || el.style.display === 'none') continue;
    const m = /matrix\(([^)]+)\)/.exec(el.style.transform);
    if (!m) continue;
    const [a, b, c, d] = m[1].split(',').map(Number);
    // Anything but the identity 2×2 means the inverse below is doing work.
    if (Math.abs(a - 1) > 1e-6 || Math.abs(d - 1) > 1e-6 || b !== 0 || c !== 0) {
      rotatedOrScaled++;
    }
  }

  return {
    control: control.capture,
    clippedSlots: reports.filter((r) => r.clipPath !== '').map((r) => r.slot),
    unclippedSlots: reports.filter((r) => r.visible && r.clipPath === '').map((r) => r.slot),
    rotatedOrScaled,
    rootClipPath: clipped.root.style.clipPath,
    counters: clipCounters(clippedRenderer),
    polygon: cssPolygon(range.clip),
    clipped: clipped.capture,
    unclipped: unclipped.capture,
  };
}
