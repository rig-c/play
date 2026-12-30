import { frameAt, loadRig, poseAt, rigidOnly } from '../../rigFrames';
import { type ClipRootProbeResult } from './types';
import { CLIP_BOX, CLIP_RIG, CLIP_TIME, openClipCapture, clipRenderer, clipCounters, clipElements, clipRange, cssPolygon } from './capture';

/**
 * The whole-skeleton shape: `window`, an axis-aligned rectangle in the first
 * slot whose end slot is its OWN slot. The official draw loops never offer
 * the starting slot to clipEnd (they `continue` past it), so that clip never
 * ends and covers every element — which is the case the root fast path
 * exists for.
 *
 * The style contract gets its own throwaway root: the root is the caller's
 * element, so the inline clip-path found there has to come back.
 */
export async function clipRootProbe(): Promise<ClipRootProbeResult> {
  const assets = await loadRig(CLIP_RIG);
  const { pose, frame } = poseAt(assets, 'window', CLIP_TIME);
  const range = clipRange(pose, frame);
  const windowed = rigidOnly(frame);
  // The same pose with no clip shown — the frame after the clip ends.
  const bare = rigidOnly(frameAt(assets, 'bare', CLIP_TIME));

  const clipped = openClipCapture('clip-root-a', 0);
  const clippedRenderer = clipRenderer(clipped.root, assets);
  clippedRenderer.render(windowed);

  const unclipped = openClipCapture('clip-root-b', CLIP_BOX.height);
  const unclippedRenderer = clipRenderer(unclipped.root, assets);
  unclippedRenderer.clipping = false;
  unclippedRenderer.render(windowed);

  const reports = clipElements(clipped.root, pose.drawOrder, 0, pose.drawOrder.length);
  const counters = clipCounters(clippedRenderer);

  // The borrowed-style contract, on a root that already carries one.
  const contract = openClipCapture('clip-root-style', CLIP_BOX.height * 2);
  contract.root.style.clipPath = 'inset(0px)';
  // Read it back rather than trusting the literal: what has to come back is
  // whatever the engine serialized, which is what the renderer saved.
  const before = contract.root.style.clipPath;
  const contractRenderer = clipRenderer(contract.root, assets);
  contractRenderer.render(windowed);
  const duringClip = contract.root.style.clipPath;
  contractRenderer.render(bare);
  const afterClipEnds = contract.root.style.clipPath;
  contractRenderer.render(windowed);
  const duringSecondClip = contract.root.style.clipPath;
  contractRenderer.dispose();
  const afterDispose = contract.root.style.clipPath;

  return {
    rootClipPath: clipped.root.style.clipPath,
    elementsWithClipPath: reports.filter((r) => r.clipPath !== '').length,
    drawnElements: reports.filter((r) => r.visible).length,
    counters,
    styleContract: { before, duringClip, afterClipEnds, duringSecondClip, afterDispose },
    polygon: cssPolygon(range.clip),
    clipped: clipped.capture,
    unclipped: unclipped.capture,
  };
}
