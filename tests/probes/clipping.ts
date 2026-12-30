import type { PosedClip, PosedFrame, PosedSlot } from '../../src/posedFrame';
import type { ModelAssets } from '../../src/index';
import { DomRenderer } from '../../src/DomRenderer';
import type { RawPose } from '@rig-c/core/core';
import { frameAt, loadRig, poseAt, rigidOnly } from '../rigFrames';

/* --- clipping attachments -------------------------------------------------
 *
 * Clipping has no counter that can prove it is CORRECT — a clip-path that is
 * off by a transform still produces a string and still counts as applied. So
 * the oracle for these probes is pixels, and the specs build it without
 * touching the renderer's local-frame math: the clipped capture must equal the
 * UNCLIPPED capture of the same slots, masked in screen space by the world
 * polygon these probes hand back.
 *
 * Each pixel probe therefore leaves two capture boxes in the DOM for the spec
 * to screenshot — same size, same origin, same scale — differing in nothing
 * but `renderer.clipping`.
 */

/** Root scale, capture box and root origin shared by every clipping capture. */
const CLIP_SCALE = 0.4;

const CLIP_BOX = { width: 420, height: 340, originX: 210, originY: 320 };

/**
 * Capture boxes are left TRANSPARENT and screenshotted with `omitBackground`,
 * so "is there artwork at this pixel" is a question about alpha rather than
 * about how close a color is to a backdrop. Dark artwork against an opaque
 * dark box would make those two different questions.
 */
const CLIP_BG = 'transparent';

export interface ClipCapture {
  /** DOM id of the element the spec screenshots. */
  id: string;
  width: number;
  height: number;
  /** Root origin inside the capture box, in capture pixels. */
  originX: number;
  originY: number;
  /** Scale from root (CSS world) units to capture pixels. */
  scale: number;
  /** Always 'transparent': the boxes are captured with `omitBackground`. */
  background: string;
}

export interface ClipElementReport {
  slot: string;
  tag: 'img' | 'canvas';
  visible: boolean;
  /** Inline clip-path, '' when the element carries none. */
  clipPath: string;
  /** Whether the clip's slot range covers this slot. */
  inRange: boolean;
}

export interface ClipCounters {
  clipCount: number;
  clipSkipCount: number;
  clipWriteCount: number;
}

export interface ClipPartMaskProbeResult {
  startSlot: string;
  endSlot: string | null;
  inRangeSlots: string[];
  outOfRangeSlots: string[];
  /** The clip polygon in the root's CSS frame (Y negated), flat x,y. */
  polygon: number[];
  counters: ClipCounters;
  /** The full render — nothing hidden — one entry per slot element. */
  elements: ClipElementReport[];
  /** Must stay '': a part mask is not the whole-skeleton fast path. */
  rootClipPath: string;
  clipped: ClipCapture;
  unclipped: ClipCapture;
}

export interface ClipRigidProbeResult {
  /**
   * The control capture: the same pose, clipped by a polygon so large it
   * removes NOTHING. Geometrically it is the unclipped picture; what it has
   * that `unclipped` lacks is a `clip-path` on every element. So whatever it
   * and `unclipped` disagree about is the cost of the clip-path's presence in
   * the rasterizer — not of where the clip was put. Without this, that floor
   * cannot be told apart from a clip landing in the wrong place.
   */
  control: ClipCapture;
  /** Slots carrying a clip-path, and drawn slots carrying none. */
  clippedSlots: string[];
  unclippedSlots: string[];
  /** Drawn rigid elements whose matrix is neither axis-aligned nor unit. */
  rotatedOrScaled: number;
  /** Must stay '': the end slot lies ahead, so the fast path is closed. */
  rootClipPath: string;
  counters: ClipCounters;
  polygon: number[];
  clipped: ClipCapture;
  unclipped: ClipCapture;
}

export interface ClipRootStyleContract {
  /** What the caller had on the root before the renderer ever ran. */
  before: string;
  /** While the whole-skeleton clip is in force. */
  duringClip: string;
  /** After the clip stops covering the frame. */
  afterClipEnds: string;
  /** While a second whole-skeleton clip is in force again. */
  duringSecondClip: string;
  afterDispose: string;
}

export interface ClipRootProbeResult {
  /** The root's clip-path under the fast path — a polygon(). */
  rootClipPath: string;
  /** Must be 0: the fast path writes the root INSTEAD of the elements. */
  elementsWithClipPath: number;
  drawnElements: number;
  counters: ClipCounters;
  styleContract: ClipRootStyleContract;
  polygon: number[];
  clipped: ClipCapture;
  unclipped: ClipCapture;
}

export interface ClipCounterStep {
  clipWriteCount: number;
  clipCount: number;
  clipSkipCount: number;
  /** Clipping attachments the pose shows and the frame does not carry (read off the pose and the frame, not the renderer). */
  clipsIgnored: number;
  elementsWithClipPath: number;
  /** Slots whose clip-path string changed during this step. */
  changedSlots: string[];
}

export interface ClipCountersProbeResult {
  /** Drawn elements the clip covers — the ceiling for a per-element sweep. */
  inRangeElements: number;
  /** The slot the single-bone nudge is expected to move, and nothing else. */
  movedSlot: string;
  firstRender: ClipCounterStep;
  /** Same pose, same polygon: the write cache must carry all of it. */
  secondRender: ClipCounterStep;
  /** Polygon moved: every covered element's local polygon changed. */
  polygonMoved: ClipCounterStep;
  /** One bone nudged: only that element's local polygon changed. */
  oneSlotMoved: ClipCounterStep;
  /** clipping = false: every clip-path removed, the clip counted as skipped. */
  disabled: ClipCounterStep;
  /** clipping = true again: re-applied without any other change. */
  reEnabled: ClipCounterStep;
  /** A second clipping attachment met while the first is active. */
  nested: ClipCounterStep;
}

export interface ClipInverseProbeResult {
  /** The frame's clip is inverse — the attachment's flag arrived through the adapter. */
  inverse: boolean;
  /** The even-odd string the renderer wrote for a drawn element. */
  sampleClipPath: string;
  elementsWithClipPath: number;
  /** Must stay '': an inverse clip never takes the root fast path. */
  rootClipPath: string;
  counters: ClipCounters;
  polygon: number[];
  clipped: ClipCapture;
  unclipped: ClipCapture;
}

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
const CLIP_RIG = 'figure';

/** Any time does for the setup-pose cases; `mask` walks, and is frozen at the walk's own t. */
const CLIP_TIME = 0.5;

const MASK_POSE = { animation: 'mask', time: 1.2 } as const;

/** The leaf bone `nudge` moves: one drawn slot on it, no children. */
const NUDGED_SLOT = 'badge';

/** A capture box with a renderer root at a known origin and scale inside it. */
function openClipCapture(id: string, top: number): {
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

function clipRenderer(root: HTMLElement, assets: ModelAssets): DomRenderer {
  const renderer = new DomRenderer(root, assets.regionImages, assets.pageImages);
  // The root is scaled, so fold that in rather than rastering meshes at 1:1.
  renderer.pixelRatio = CLIP_SCALE;
  return renderer;
}

function clipCounters(renderer: DomRenderer): ClipCounters {
  return {
    clipCount: renderer.clipCount,
    clipSkipCount: renderer.clipSkipCount,
    clipWriteCount: renderer.clipWriteCount,
  };
}

/** The slot elements of one root, identified by the z-index the renderer wrote. */
function clipElements(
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
function clipRange(pose: RawPose, frame: PosedFrame): {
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
function cssPolygon(clip: PosedClip): number[] {
  const out: number[] = [];
  for (let v = 0; v < clip.polygon.length; v += 2) out.push(clip.polygon[v], -clip.polygon[v + 1]);
  return out;
}

/**
 * Clipping attachments the pose shows that no slot of the frame carries — the
 * ones the draw loop met while another clip was in force and ignored. Counted
 * where the frame is read, off the pose and the frame the adapter made of it.
 */
function clipsIgnored(pose: RawPose, frame: PosedFrame): number {
  const carried = new Set(frame.order.map((slot) => slot.clip).filter((clip) => clip !== undefined));
  return pose.clips.length - carried.size;
}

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

/**
 * An inverse clip: everything OUTSIDE the polygon stays visible. CSS says that
 * with an even-odd polygon whose outer ring is the element's own box, so the
 * shape is expressible per element — and never on the root, which is a 0×0
 * origin element with no box to ring. `inverse` ends at its own slot, so it
 * covers every element.
 */
export async function clipInverseProbe(): Promise<ClipInverseProbeResult> {
  const assets = await loadRig(CLIP_RIG);
  const { pose, frame } = poseAt(assets, 'inverse', CLIP_TIME);
  const range = clipRange(pose, frame);
  const rigid = rigidOnly(frame);

  const clipped = openClipCapture('clip-inverse-a', 0);
  const clippedRenderer = clipRenderer(clipped.root, assets);
  clippedRenderer.render(rigid);

  const unclipped = openClipCapture('clip-inverse-b', CLIP_BOX.height);
  const unclippedRenderer = clipRenderer(unclipped.root, assets);
  unclippedRenderer.clipping = false;
  unclippedRenderer.render(rigid);

  const reports = clipElements(clipped.root, pose.drawOrder, 0, pose.drawOrder.length);
  const sample = reports.find((r) => r.visible && r.clipPath !== '');

  return {
    inverse: range.clip.inverse,
    sampleClipPath: sample ? sample.clipPath : '',
    elementsWithClipPath: reports.filter((r) => r.clipPath !== '').length,
    rootClipPath: clipped.root.style.clipPath,
    counters: clipCounters(clippedRenderer),
    polygon: cssPolygon(range.clip),
    clipped: clipped.capture,
    unclipped: unclipped.capture,
  };
}
