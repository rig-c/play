import { type PosedClip, type PosedFrame, type PosedSlot } from '../../../src/posedFrame';
import { type ModelAssets } from '../../../src/index';
import { DomRenderer } from '../../../src/DomRenderer';
import { type RawPose } from '@rig-c/core/core';
import { type ClipCapture, type ClipElementReport, type ClipCounters } from './types';

/** Root scale, capture box and root origin shared by every clipping capture. */
export const CLIP_SCALE = 0.4;

export const CLIP_BOX = { width: 420, height: 340, originX: 210, originY: 320 };

/**
 * Capture boxes are left TRANSPARENT and screenshotted with `omitBackground`,
 * so "is there artwork at this pixel" is a question about alpha rather than
 * about how close a color is to a backdrop. Dark artwork against an opaque
 * dark box would make those two different questions.
 */
const CLIP_BG = 'transparent';

/**
 * The clip probes draw the figure test rig (tests/rigs/figure), one animation
 * per case. Its clips are authored in rigc's own format — clipping
 * attachments in slot `clip` (and `clip_inner`) on the root bone, so each
 * polygon's world coordinates are the ones written in its rig.json — and
 * every case but `mask` is the setup pose, so the frames of two cases differ
 * in exactly what the cases differ in: the polygon (`tilted` / `tilted_moved`),
 * one leaf bone (`nudge`, which moves `badge` and nothing else), a second clip
 * (`nested`). What the renderer is handed is what the package's adapter reads
 * off the pose: which slots a clip covers, and one shared `PosedClip` per
 * clip. Nothing here constructs a clip; the probes only choose which slots of
 * a frame to draw.
 */
export const CLIP_RIG = 'figure';

/** Any time does for the setup-pose cases; `mask` walks, and is frozen at the walk's own t. */
export const CLIP_TIME = 0.5;

export const MASK_POSE = { animation: 'mask', time: 1.2 } as const;

/** The leaf bone `nudge` moves: one drawn slot on it, no children. */
export const NUDGED_SLOT = 'badge';

/** A capture box with a renderer root at a known origin and scale inside it. */
export function openClipCapture(id: string, top: number): {
  root: HTMLElement;
  capture: ClipCapture;
} {
  const container = document.createElement('div');
  container.id = id;
  container.style.position = 'absolute';
  container.style.left = '0';
  container.style.top = `${top}px`;
  container.style.width = `${CLIP_BOX.width}px`;
  container.style.height = `${CLIP_BOX.height}px`;
  container.style.overflow = 'hidden';
  const root = document.createElement('div');
  root.style.position = 'absolute';
  root.style.left = `${CLIP_BOX.originX}px`;
  root.style.top = `${CLIP_BOX.originY}px`;
  root.style.transformOrigin = '0 0';
  root.style.transform = `scale(${CLIP_SCALE})`;
  container.appendChild(root);
  document.body.appendChild(container);
  return {
    root,
    capture: { id, ...CLIP_BOX, scale: CLIP_SCALE, background: CLIP_BG },
  };
}

/**
 * A frame slot after every clip's range that draws nothing — its region has no
 * bitmap, so the renderer hides it. Appended by the probes that measure the
 * per-element path under a clip covering every drawn element: the renderer
 * takes the whole-skeleton root path only for a clip that covers every slot
 * of the frame, and this keeps such a clip on the per-element path.
 */
const UNDRAWN_AFTER_CLIP: PosedSlot = {
  slot: '__after-clip',
  z: 100000,
  blend: 'Normal',
  tint: [1, 1, 1, 1],
  kind: 'region',
  region: '__no-such-region',
  corners: [0, 0, 0, 1, 1, 1, 1, 0],
  page: '__no-such-page',
  pma: false,
  uvs: [0, 1, 0, 0, 1, 0, 1, 1],
};

export function withTrailing(frame: PosedFrame): PosedFrame {
  return { order: [...frame.order, UNDRAWN_AFTER_CLIP] };
}

export function clipRenderer(root: HTMLElement, assets: ModelAssets): DomRenderer {
  const renderer = new DomRenderer(root, assets.regionImages, assets.pageImages);
  // The root is scaled, so fold that in rather than rastering meshes at 1:1.
  renderer.pixelRatio = CLIP_SCALE;
  return renderer;
}

export function clipCounters(renderer: DomRenderer): ClipCounters {
  return {
    clipCount: renderer.clipCount,
    clipSkipCount: renderer.clipSkipCount,
    clipWriteCount: renderer.clipWriteCount,
  };
}

/** The slot elements of one root, identified by the z-index the renderer wrote. */
export function clipElements(
  root: HTMLElement,
  drawOrder: readonly string[],
  startIndex: number,
  endIndex: number,
): ClipElementReport[] {
  const out: ClipElementReport[] = [];
  for (const el of Array.from(root.children)) {
    if (!(el instanceof HTMLImageElement) && !(el instanceof HTMLCanvasElement)) continue;
    const z = Number(el.style.zIndex);
    const slot = Number.isInteger(z) ? drawOrder[z] : undefined;
    out.push({
      slot: slot ?? `z:${el.style.zIndex}`,
      tag: el instanceof HTMLImageElement ? 'img' : 'canvas',
      visible: el.style.display !== 'none',
      clipPath: el.style.clipPath,
      inRange: z > startIndex && z <= endIndex,
    });
  }
  return out;
}

/**
 * The clip in force in a case's frame, and where it starts and ends in the
 * pose's draw order. The start is the clipping slot the pose shows first; the
 * end is the slot its attachment names, or the last slot when it names its own
 * slot (a clip that never ends). The clip object is the frame's — the one the
 * renderer sees — so a polygon read from it is the polygon that was drawn.
 */
export function clipRange(pose: RawPose, frame: PosedFrame): {
  startIndex: number;
  endIndex: number;
  startSlot: string;
  endSlot: string | null;
  clip: PosedClip;
} {
  const first = pose.clips[0];
  if (!first) throw new Error('the pose shows no clipping attachment');
  const [startSlot, , endSlot] = first;
  const startIndex = pose.drawOrder.indexOf(startSlot);
  const ahead = endSlot === null ? -1 : pose.drawOrder.indexOf(endSlot);
  const endIndex = ahead > startIndex ? ahead : pose.drawOrder.length - 1;
  const clip = frame.order.find((slot) => slot.clip)?.clip;
  if (!clip) throw new Error('no slot of the frame carries the clip');
  return { startIndex, endIndex, startSlot, endSlot, clip };
}

/** The clip polygon in the root's CSS frame — the spec's oracle input. Spine is Y-up, CSS Y-down. */
export function cssPolygon(clip: PosedClip): number[] {
  const out: number[] = [];
  for (let v = 0; v < clip.polygon.length; v += 2) out.push(clip.polygon[v], -clip.polygon[v + 1]);
  return out;
}

/**
 * Clipping attachments the pose shows that no slot of the frame carries — the
 * ones the draw loop met while another clip was in force and ignored. Counted
 * where the frame is read, off the pose and the frame the adapter made of it.
 */
export function clipsIgnored(pose: RawPose, frame: PosedFrame): number {
  const carried = new Set(frame.order.map((slot) => slot.clip).filter((clip) => clip !== undefined));
  return pose.clips.length - carried.size;
}
