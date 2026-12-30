import { CanvasRenderer, rememberComposedClip, type CanvasBackend, type CanvasViewport } from './CanvasRenderer.js';
import { createCameraHandoff, easeCamera, planeOffsets, planeShift, pointerTarget, type CameraMode } from './composed-camera.js';
import { loadModel, type ModelAssets, type ReadDocument } from './loadModel.js';
import { RigPlayer } from './player.js';
import { type PosedClip, type PosedFrame, type PosedRegion, type PosedSlot } from './posedFrame.js';
import {
  bindSceneCameraReport, projectSceneCamera, sceneCameraDriftEvidence, sceneCameraModelDigest, sceneCameraTransform,
  type BoundSceneCamera, type SceneCameraFrame, type SceneCameraRefusal,
} from './scene-camera.js';
import { discoverTurnDials, type TurnDial } from './turnDials.js';
import { createTurnControl } from './composed-take/turn-control.js';
import { displacementLimits, measureLayout, type Layout } from './composed-take/layout.js';
import { edgeTolerance, livePlates, plateEnvelope, motionInput, plateMotion, keyedMotion, type LivePlate, type NamedPlanes, type Plate } from './composed-take/motion.js';
import { backdropAlphaAudit } from './composed-take/backdrop-audit.js';
import { bindPlateTracks, ZERO_RANGE } from './composed-take/plate-tracks.js';
import { createScenePlayback } from './composed-take/scene-playback.js';
import { fetchSceneReport, hashModelResponse } from './composed-take/scene-report.js';

export type { CameraMode } from './composed-camera.js';
export { SCENE_CAMERA_REPORT_MAX_BYTES } from './scene-camera.js';
export type { BoundSceneCamera, SceneCameraClock, SceneCameraFrame } from './scene-camera.js';

type Point = { readonly x: number; readonly y: number };
type Offsets = Readonly<Record<string, Point>>;
type Bindings = { background: readonly string[]; figure: readonly string[]; foreground?: readonly string[] };

export interface ComposedPlane {
  slots: readonly string[];
  role: 'backdrop' | 'overlay' | 'figure';
  gain?: number;
  /** The bound region slot's direct root-child bone and its compiled translate timeline. */
  baked?: { bone: string };
}

interface TakeOptions {
  modelUrl: string;
  animation: string;
  camera?: CameraMode;
  /** Maximum camera excursion in CSS pixels, before per-plane gains. */
  maxDisplacement?: Point;
  backend?: CanvasBackend;
  /** Disable the frame clock when driving advance and render explicitly. */
  autoStart?: boolean;
}

type TakeLoop = { loop: true; sceneReportUrl?: string } | { loop: boolean; sceneReportUrl: string };
type LegacyTakeOptions = TakeOptions & TakeLoop & { slots: Bindings; planes?: never; autoSweep?: never; transitionMs?: never; pointerTurn?: never; hoverHold?: never; pointerScenePhase?: never };
export type ComposedTakeOptions = TakeOptions & TakeLoop & {
  planes: Readonly<Record<string, ComposedPlane>>;
  autoSweep?: { periodSeconds: number; maxDisplacement: Point };
  transitionMs?: number;
  /** Blend compiled turn dials into the Parallax handoff by default. Set false for camera-only control. */
  pointerTurn?: boolean;
  /** Hold the authored scene phase on hover. Defaults to enabled in Parallax only. */
  hoverHold?: boolean;
  /** In Fixed, select a certified authored scene phase with horizontal pointer position. */
  pointerScenePhase?: 'horizontal';
};
type RuntimeTakeOptions = LegacyTakeOptions | (ComposedTakeOptions & { slots?: never });

type Refusal = 'COMPOSED_STAGE_REQUIRED' | 'COMPOSED_LOOP_REQUIRED' | 'COMPOSED_SLOT_PARTITION'
  | 'COMPOSED_CROSS_PLANE_CLIP' | 'COMPOSED_BACKDROP_COVERAGE' | 'COMPOSED_INVALID_DISPLACEMENT'
  | 'COMPOSED_INVALID_CAMERA' | 'COMPOSED_PLATE_TRACK' | 'COMPOSED_HOVER_HOLD_UNSUPPORTED_MODE'
  | 'COMPOSED_HOVER_HOLD_UNAVAILABLE'
  | 'COMPOSED_POINTER_SCENE_PHASE_UNSUPPORTED_MODE' | 'COMPOSED_POINTER_SCENE_PHASE_UNAVAILABLE'
  | 'COMPOSED_POINTER_SCENE_PHASE_UNVERIFIED_COVERAGE' | 'COMPOSED_POINTER_SCENE_PHASE_CONFLICT'
  | SceneCameraRefusal;

export class ComposedTakeError extends Error {
  constructor(readonly code: Refusal, detail: string, cause?: unknown) {
    super(`${code}: ${detail}`, { cause });
  }
}

function refuseSceneCamera(code: SceneCameraRefusal, detail: string, cause?: unknown): never {
  throw new ComposedTakeError(code, detail, cause);
}

/**
 * Bind a UTF-8 Uint8Array or a parsed report to the consumed model's SHA-256.
 * Callers supplying a parsed report enforce the report byte budget before parsing.
 */
export function bindSceneCamera(
  report: unknown,
  model: { sha256: string; stage: CanvasViewport | null; animations: readonly { name: string; duration: number }[] },
): BoundSceneCamera | null {
  return bindSceneCameraReport(report, model, refuseSceneCamera);
}

/** Map world points to and from fixed, authored output pixels, with Y down. */
export function sceneCameraProjection(frame: SceneCameraFrame): {
  worldToOutput(p: { x: number; y: number }): { x: number; y: number };
  outputToWorld(p: { x: number; y: number }): { x: number; y: number };
  outputClip: { x: number; y: number; width: number; height: number };
} {
  return projectSceneCamera(frame, refuseSceneCamera);
}

type TurnValue = Pick<TurnDial, 'axis' | 'min' | 'max'> & {
  readonly baked: number;
  readonly pointer: number;
  readonly value: number;
};
type TurnReadout = TurnValue & {
  /** Whether the current pointer request reaches a limit before easing. */
  readonly clamped: boolean;
};

export type SceneHandoff =
  | { readonly behavior: 'hold'; readonly phase: number }
  | { readonly behavior: 'additive'; readonly phase: null }
  | { readonly behavior: 'refused'; readonly phase: null; readonly reason: string };

export interface MountedTake<PlaneOffsets extends Offsets = Offsets> {
  readonly canvas: HTMLCanvasElement;
  readonly player: RigPlayer;
  readonly mode: CameraMode;
  /** Active scene-clock behavior and, during hold mode, its unwrapped compiled seconds. */
  readonly sceneHandoff: SceneHandoff;
  /** Displayed offsets in CSS pixels, with Y down. */
  readonly offsets: PlaneOffsets;
  readonly cameraExcursion: Point;
  /** Latest clamped pointer target before gains, in Y-up CSS pixels. */
  readonly cameraTarget: Point;
  /** Last posed dial values and the current pointer request's limit status. */
  readonly turnReadouts: readonly TurnReadout[];
  readonly refusal: ComposedTakeError | null;
  cameraExcursionFor(mode: CameraMode): Point;
  setCamera(next: CameraMode): void;
  advance(rigElapsed: number, cameraElapsed?: number): void;
  render(): void;
  dispose(): void;
}

const NEUTRAL = { x: 0, y: 0 };
const PLANES = ['background', 'figure', 'foreground'] as const;
const BACKDROP_GAIN = -0.55;
// Normalized distance from the stage center needed to reach each compiled endpoint.
const TURN_FULL_RANGE_AT_STAGE_EDGE = 1;

function checkMode(mode: CameraMode): void {
  if (mode !== 'fixed' && mode !== 'pan' && mode !== 'parallax') {
    throw new ComposedTakeError('COMPOSED_INVALID_CAMERA', `unknown camera mode ${String(mode)}`);
  }
}

function bindSlots(assets: ModelAssets, options: RuntimeTakeOptions): Map<string, string> {
  // A player with no explicit skin resolves attachments from the default skin.
  // Count drawable attachment kinds even when the take hides a slot at t=0.
  const { doc } = assets.document as ReadDocument;
  const skin = doc.skins.find(skin => skin.name === 'default');
  const drawable = new Set(doc.slots.filter(({ name }) => {
    const entries = Object.values(skin?.attachments[name] ?? {});
    return entries.some(({ kind }) => kind === 'region' || kind === 'mesh' || kind === 'linkedmesh');
  }).map(slot => slot.name));
  const named = options.planes;
  if ((named === undefined) === (options.slots === undefined)) {
    throw new ComposedTakeError('COMPOSED_SLOT_PARTITION', 'declare either slots or named planes');
  }
  if (named !== undefined && (!named || typeof named !== 'object' || Array.isArray(named))) {
    throw new ComposedTakeError('COMPOSED_SLOT_PARTITION', 'named planes must be a record keyed by plane ID');
  }
  const entries = named === undefined
    ? PLANES.map(id => [id, options.slots?.[id]] as const).filter(([id, slots]) => id !== 'foreground' || slots !== undefined)
    : Object.entries(named).map(([id, plane]) => [id, plane?.slots] as const);
  if (named !== undefined) {
    const records = Object.values(named);
    if (records.filter(record => record?.role === 'backdrop').length !== 1
      || records.filter(record => record?.role === 'figure').length !== 1) {
      throw new ComposedTakeError('COMPOSED_SLOT_PARTITION', 'named planes need one backdrop and one figure');
    }
  }
  const planes = new Map<string, string>();
  for (const [plane, slots] of entries) {
    const role = named?.[plane]?.role;
    if (named && (!plane.trim() || (role !== 'backdrop' && role !== 'overlay' && role !== 'figure'))) {
      throw new ComposedTakeError('COMPOSED_SLOT_PARTITION', `${JSON.stringify(plane)} needs a valid plane ID and role`);
    }
    if (!Array.isArray(slots) || (named ? slots.length === 0 : plane !== 'foreground' && slots.length === 0)) {
      throw new ComposedTakeError('COMPOSED_SLOT_PARTITION', `${plane} needs an explicit slot list`);
    }
    if (named && role !== 'figure' && slots.length !== 1) {
      throw new ComposedTakeError('COMPOSED_SLOT_PARTITION', `${plane} must bind exactly one compiled plate slot`);
    }
    for (const slot of slots) {
      if (!drawable.has(slot) || planes.has(slot)) {
        throw new ComposedTakeError('COMPOSED_SLOT_PARTITION', `${plane} has a non-drawable or duplicate slot ${JSON.stringify(slot)}`);
      }
      planes.set(slot, plane);
    }
  }
  const missing = [...drawable].filter(slot => !planes.has(slot));
  if (missing.length) {
    throw new ComposedTakeError('COMPOSED_SLOT_PARTITION', `unbound drawable slots ${missing.join(', ')}`);
  }
  return planes;
}

function checkFrame(frame: PosedFrame, planes: ReadonlyMap<string, string>, backdropPlane = 'background', allowSharedClip = false): PosedSlot[] {
  const seen = new Set<string>();
  const clipPlanes = new Map<PosedClip, string>();
  const backdrop: PosedSlot[] = [];
  for (const slot of frame.order) {
    const plane = planes.get(slot.slot);
    if (plane === undefined || seen.has(slot.slot)) {
      throw new ComposedTakeError('COMPOSED_SLOT_PARTITION', `unbound or repeated posed slot ${JSON.stringify(slot.slot)}`);
    }
    seen.add(slot.slot);
    if (slot.clip && !allowSharedClip) {
      const owner = clipPlanes.get(slot.clip);
      if (owner !== undefined && owner !== plane) {
        throw new ComposedTakeError('COMPOSED_CROSS_PLANE_CLIP', `one clip covers ${owner} and ${plane} at ${JSON.stringify(slot.slot)}`);
      }
      clipPlanes.set(slot.clip, plane);
    }
    if (plane === backdropPlane) backdrop.push(slot);
  }
  return backdrop;
}

function trackError(id: string, detail: string): ComposedTakeError {
  return new ComposedTakeError('COMPOSED_PLATE_TRACK', `plane ${JSON.stringify(id)} ${detail}`);
}

function namedPlanes(assets: ModelAssets, options: RuntimeTakeOptions, animationName = options.animation): NamedPlanes | undefined {
  if (!options.planes) return undefined;
  const { doc, setupFrame, trackFor } = bindPlateTracks(assets.document as ReadDocument, animationName, trackError);
  const gains = new Map<string, number>();
  const plates: Plate[] = [];
  const figureSlots = new Set<string>();

  for (const [id, { role, slots, gain, baked }] of Object.entries(options.planes)) {
    if (gain !== undefined && !Number.isFinite(gain)) {
      throw new ComposedTakeError('COMPOSED_INVALID_DISPLACEMENT', `plane ${JSON.stringify(id)} needs a finite gain`);
    }
    if (role === 'figure') {
      if (baked !== undefined || (gain !== undefined && gain !== 0)) {
        throw trackError(id, 'must stay at focal gain 0 without a baked camera track');
      }
      gains.set(id, 0);
      for (const slot of slots) figureSlots.add(slot);
      continue;
    }

    const slot = doc.slots.find(slot => slot.name === slots[0])!;
    const region = setupFrame.order.find(drawn => drawn.slot === slot.name);
    if (region?.kind !== 'region') {
      throw new ComposedTakeError('COMPOSED_BACKDROP_COVERAGE', `plane ${JSON.stringify(id)} has no rigid setup quad (all edges)`);
    }
    const plate: Plate = { id, role, setup: region };
    plates.push(plate);
    if (gain !== undefined || role === 'backdrop') gains.set(id, gain ?? BACKDROP_GAIN);
    if (role === 'overlay' && baked === undefined) continue;
    const track = trackFor(id, slot, baked);
    if (track !== undefined) plate.baked = track;
  }

  const backdrop = plates.find(plate => plate.role === 'backdrop')!;
  const backdropGain = gains.get(backdrop.id)!;
  const reference = backdrop.baked;
  if (options.autoSweep && plates.some(plate => plate.baked)) {
    throw trackError(backdrop.id, 'cannot combine a camera-only autoSweep with baked plate motion');
  }
  for (const { id, baked } of plates) {
    if (gains.has(id)) continue;
    // Compare X signs only at identical key times across the validated linear loops.
    const comparable = baked && reference && reference.horizontalRoot !== undefined && baked.horizontalRoot === reference.horizontalRoot
      && reference.amplitudeX > 0 && baked.amplitudeX > 0
      && baked.keys.length === reference.keys.length
      && baked.keys.every((key, i) => key.time === reference.keys[i].time
        && Math.sign(key.values[0]) === Math.sign(reference.keys[i].values[0]));
    const gain = comparable ? backdropGain * (baked.amplitudeX / reference.amplitudeX) : NaN;
    if (!Number.isFinite(gain)) {
      throw trackError(id, `needs an explicit gain for motion relative to backdrop plane ${JSON.stringify(backdrop.id)}`);
    }
    gains.set(id, gain);
  }
  return { plates, backdrop: backdrop.id, figureSlots, gains };
}

function transformFrame(
  frame: PosedFrame,
  shiftFor: (slot: PosedSlot) => Point,
  { origin = NEUTRAL, scale = { x: 1, y: 1 }, centered, clipInStockSpace = false }: {
    origin?: Point;
    scale?: Point;
    centered?: ReadonlyMap<string, PosedRegion>;
    clipInStockSpace?: boolean;
  } = {},
): PosedFrame {
  const clips = new Map<PosedClip, { shift: Point; clip: PosedClip }[]>();
  const native = origin.x === 0 && origin.y === 0 && scale.x === 1 && scale.y === 1;
  return { order: frame.order.map(slot => {
    const shift = shiftFor(slot);
    const setup = centered?.get(slot.slot);
    if (native && shift.x === 0 && shift.y === 0 && !setup) {
      // A neutral draw still uses the composed clip path, with the original coordinates.
      return clipInStockSpace && slot.clip ? rememberComposedClip({ ...slot }, slot, shift, origin, scale) : slot;
    }
    const transform = (xy: number[], delta = shift) => xy.map((value, i) => i % 2 === 0
      ? (value + delta.x - origin.x) * scale.x
      : (value - delta.y - origin.y) * scale.y);
    let clip = slot.clip;
    if (clip) {
      // Shared authored clips move with each receiving slot. Equal plane
      // offsets can share a transformed polygon and the renderer's clip cache.
      const variants = clips.get(clip) ?? [];
      const existing = variants.find(entry => entry.shift.x === shift.x && entry.shift.y === shift.y);
      if (existing) clip = existing.clip;
      else {
        const source = clip;
        clip = { ...source, polygon: transform(source.polygon) };
        variants.push({ shift, clip });
        clips.set(source, variants);
      }
    }
    const positioned: PosedSlot = slot.kind === 'mesh'
      ? { ...slot, clip, vertices: transform(slot.vertices) }
      : { ...slot, clip, corners: setup ? (native ? setup.corners : transform(setup.corners, NEUTRAL)) : transform(slot.corners) };
    if (!clipInStockSpace || !slot.clip) return positioned;
    // Centering pins the quad to setup while the polygon still follows the plane.
    // Undo the plane shift on those corners so both inputs share the original clip space.
    const source: PosedSlot = slot.kind === 'region' && setup
      ? { ...slot, corners: setup.corners.map((value, i) => i % 2 === 0 ? value - shift.x : value + shift.y) }
      : slot;
    return rememberComposedClip(positioned, source, shift, origin, scale);
  }) };
}

function drawSceneCamera(
  renderer: CanvasRenderer,
  pose: PosedFrame,
  frame: SceneCameraFrame,
  backing?: { width: number; height: number },
  shiftFor: (slot: PosedSlot) => Point = () => NEUTRAL,
): void {
  const { origin, zoom, width, height } = sceneCameraTransform(frame, refuseSceneCamera);
  const pixels = backing === undefined ? { width: Math.ceil(width), height: Math.ceil(height) } : backing;
  const backingDimension = (value: number) => Number.isInteger(value) && value > 0 && value <= 0xffffffff;
  if (!pixels || !backingDimension(pixels.width) || !backingDimension(pixels.height)) {
    refuseSceneCamera('SCENE_CAMERA_VIEW_INVALID', 'the backing needs positive integer canvas dimensions');
  }
  const scale = { x: zoom * (pixels.width / width), y: zoom * (pixels.height / height) };
  if (!Object.values(scale).every(value => Number.isFinite(value) && value > 0)) {
    refuseSceneCamera('SCENE_CAMERA_VIEW_INVALID', 'the view cannot be projected into this backing');
  }
  // Use an integer target rect and project the pose first, so CanvasRenderer
  // does not round the world-space camera edges. Canvas2D clips in stock space.
  const projected = transformFrame(pose, shiftFor, { origin, scale, clipInStockSpace: true });
  const { viewport, pixelRatio } = renderer;
  try {
    renderer.viewport = { x: 0, y: -pixels.height, width: pixels.width, height: pixels.height };
    renderer.pixelRatio = 1;
    renderer.render(projected);
  } finally {
    renderer.viewport = viewport;
    renderer.pixelRatio = pixelRatio;
  }
}

/** Draw a pose into the camera output, optionally scaling to an integer backing size. */
export function renderSceneCameraFrame(
  renderer: CanvasRenderer,
  pose: PosedFrame,
  frame: SceneCameraFrame,
  backing?: { width: number; height: number },
): void {
  drawSceneCamera(renderer, pose, frame, backing);
}

const stageTop = (stage: CanvasViewport) => stage.y + stage.height;
function requireStage(stage: ModelAssets['stage']): CanvasViewport {
  if (!stage || ![stage.x, stage.y, stage.width, stage.height, stage.x + stage.width, stageTop(stage)].every(Number.isFinite)
    || stage.x + stage.width <= stage.x || stageTop(stage) <= stage.y) {
    throw new ComposedTakeError('COMPOSED_STAGE_REQUIRED', 'the compiled model needs a positive stage with finite coordinates');
  }
  return stage;
}

function backdropGuard(audit: ReturnType<typeof backdropAlphaAudit>, stage: CanvasViewport) {
  return (order: PosedSlot[], layout: Layout, mode: CameraMode): void => {
    if (mode === 'fixed') return;
    const shift = planeOffsets(layout.excursion, mode).background;
    const requested = { x: Math.abs(shift.x), y: Math.abs(shift.y) };
    const x = requested.x * stage.width / layout.cssWidth;
    const y = requested.y * stage.height / layout.cssHeight;
    const stageRight = stage.x + stage.width;
    const topOfStage = stageTop(stage);
    const bounds = { left: stage.x - x, right: stageRight + x, top: topOfStage + y, bottom: stage.y - y };

    let left = Infinity, right = -Infinity, top = -Infinity, bottom = Infinity;
    for (const slot of order) {
      const points = slot.kind === 'region' ? slot.corners : slot.vertices;
      for (let i = 0; i < points.length; i += 2) {
        left = Math.min(left, points[i]);
        right = Math.max(right, points[i]);
        bottom = Math.min(bottom, points[i + 1]);
        top = Math.max(top, points[i + 1]);
      }
    }
    // Core geometry can land a few float ulps off an authored edge. The
    // opacity check below still requires every sampled alpha to equal 255.
    const fail = (detail: string) => {
      const cssPixels = (value: number) => Number.isFinite(value) ? String(Number(value.toFixed(3))) : 'unavailable';
      const available = (edge: number, stageEdge: number, sign: number, cssPerUnit: number) => {
        if (!Number.isFinite(edge)) return 'unavailable';
        const margin = (edge - stageEdge) * sign;
        return cssPixels(Math.abs(margin) <= edgeTolerance(edge, stageEdge) ? 0 : margin * cssPerUnit);
      };
      const cssPerX = layout.cssWidth / stage.width;
      const cssPerY = layout.cssHeight / stage.height;
      const horizontal = `left=${available(left, stage.x, -1, cssPerX)}, right=${available(right, stageRight, 1, cssPerX)}`;
      const vertical = `top=${available(top, topOfStage, 1, cssPerY)}, bottom=${available(bottom, stage.y, -1, cssPerY)}`;
      return new ComposedTakeError('COMPOSED_BACKDROP_COVERAGE',
        `${mode} at ${cssPixels(layout.cssWidth)} × ${cssPixels(layout.cssHeight)} CSS px needs an opaque backdrop `
        + `(camera excursion ${cssPixels(layout.excursion.x)} × ${cssPixels(layout.excursion.y)} CSS px); `
        + `requested shift per edge X=${cssPixels(requested.x)}, Y=${cssPixels(requested.y)} CSS px; `
        + `available geometric overscan ${horizontal}, ${vertical} CSS px; ${detail}`);
    };
    if (!Object.values(bounds).every(Number.isFinite)) throw fail('the requested envelope has non-finite world bounds');
    const outside = (edge: number, expected: number, sign: number) => !Number.isFinite(edge)
      || (edge - expected) * sign > edgeTolerance(edge, expected);
    const uncovered = [
      outside(left, bounds.left, 1) && 'left', outside(right, bounds.right, -1) && 'right',
      outside(top, bounds.top, -1) && 'top', outside(bottom, bounds.bottom, 1) && 'bottom',
    ].filter(Boolean);
    if (uncovered.length) throw fail(`uncovered geometric edges ${uncovered.join(', ')}`);

    // The union of all stage locations in backdrop space is one rectangle.
    // Rasterize its entire area, including both edges of each axis and the
    // interior. Fit the raster to this rectangle without adding a guard pad.
    // The coverage probe cuts in the projected envelope's coordinates.
    const width = Math.ceil(layout.width + 2 * x * layout.width / stage.width);
    const height = Math.ceil(layout.height + 2 * y * layout.height / stage.height);
    const envelope = transformFrame({ order }, () => NEUTRAL, {
      origin: { x: bounds.left, y: bounds.top },
      scale: { x: width / (bounds.right - bounds.left), y: height / (bounds.top - bounds.bottom) },
    });
    let lastNonOpaque: number;
    try {
      lastNonOpaque = audit(envelope, { x: 0, y: -height, width, height });
    } catch (error) {
      throw fail(`backdrop alpha cannot be read (${String(error)})`);
    }
    if (lastNonOpaque) throw fail(`${lastNonOpaque} envelope pixels have alpha below 255`);
  };
}

function plateCoverageError(id: string, mode: CameraMode, detail: string): ComposedTakeError {
  return new ComposedTakeError('COMPOSED_BACKDROP_COVERAGE', `plane ${JSON.stringify(id)} in ${mode}: ${detail}`);
}

function checkPlateEnvelopes(
  stage: CanvasViewport, layout: Layout, mode: CameraMode, excursion: Point,
  plates: LivePlate[], gains: NamedPlanes['gains'], sweep: Point,
): void {
  const backingX = layout.width / stage.width;
  const backingY = layout.height / stage.height;
  const cssToBacking = { x: layout.width / layout.cssWidth, y: layout.height / layout.cssHeight };

  for (const { plate: { id, setup, baked, role }, slot } of plates) {
    const stable = baked || role === 'backdrop';
    const gain = Math.abs(mode === 'pan' ? 1 : gains.get(id)!);
    const range = baked?.range ?? ZERO_RANGE;
    const requested = plateEnvelope({ minX: range.minX * backingX, maxX: range.maxX * backingX,
      minY: range.minY * backingY, maxY: range.maxY * backingY },
    { x: gain * excursion.x * cssToBacking.x, y: gain * excursion.y * cssToBacking.y },
    { x: gain * sweep.x * cssToBacking.x, y: gain * sweep.y * cssToBacking.y }, mode);
    const left = -requested.maxX;
    const right = layout.width - requested.minX;
    const top = -requested.maxY;
    const bottom = layout.height - requested.minY;
    const corners = stable ? setup.corners : slot.corners;
    const xs = [0, 2, 4, 6].map(i => (corners[i] - stage.x) * backingX);
    const ys = [1, 3, 5, 7].map(i => (stageTop(stage) - corners[i]) * backingY);
    const bounds = (numbers: number[]) => `[${numbers.map(n => Number(n.toFixed(4))).join(', ')}]`;
    const fail = (detail: string) => plateCoverageError(id, mode, `${detail}; at ${layout.width} × ${layout.height} backing px, `
      + `swept stage X=${bounds([left, right])}, Y=${bounds([top, bottom])}, `
      + `quad X=${bounds([Math.min(...xs), Math.max(...xs)])}, Y=${bounds([Math.min(...ys), Math.max(...ys)])}`);
    if (corners.length !== 8 || ![left, right, top, bottom, ...xs, ...ys].every(value => Number.isFinite(Math.fround(value)))) {
      throw fail('non-finite swept quad bounds (all edges)');
    }
    if (!xs.every(x => [requested.minX, requested.maxX].every(shift => Number.isFinite(Math.fround(x + shift))))
      || !ys.every(y => [requested.minY, requested.maxY].every(shift => Number.isFinite(Math.fround(y + shift))))) {
      throw fail('swept quad exceeds finite backing coordinates (all edges)');
    }

    // BL, UL, UR, BR. Test each actual quad edge and the corners of the
    // inverse-shifted stage rect in backing pixels, including sheared quads.
    const edgeNames = ['left', 'top', 'right', 'bottom'];
    const distances = xs.map((x, i) => {
      const next = (i + 1) % 4;
      const dx = xs[next] - x;
      const dy = ys[next] - ys[i];
      const length = Math.hypot(dx, dy);
      return (px: number, py: number) => (dx * (py - ys[i]) - dy * (px - x)) / length;
    });
    const winding = Math.sign(distances[0](xs[2], ys[2]));
    const invalid = distances.findIndex((distance, i) => [2, 3].some(step => {
      const corner = (i + step) % 4;
      return !(distance(xs[corner], ys[corner]) * winding > 0);
    }));
    if (invalid !== -1) throw fail(`invalid quad at ${edgeNames[invalid]} edge`);
    // An overlay only needs a valid drawable surface. Translations preserve
    // its edge lengths and winding, and it may be smaller than the stage.
    if (role === 'overlay') continue;

    const tolerance = Math.max(1, ...xs.map(Math.abs), ...ys.map(Math.abs), Math.abs(right), Math.abs(bottom)) * 2 ** -23;
    const uncovered = edgeNames.filter((_edge, i) => [left, right].some(x => [top, bottom].some(y =>
      distances[i](x, y) * winding < -tolerance)));
    if (uncovered.length) throw fail(`uncovered geometric edges ${uncovered.join(', ')}`);
  }
}

function keyedPlaneGains(planes: ComposedTakeOptions['planes'] | undefined): ReadonlyMap<string, number> | undefined {
  if (!planes) return undefined;
  const gains = new Map<string, number>();
  for (const [id, { role, gain, baked }] of Object.entries(planes)) {
    if (gain !== undefined && !Number.isFinite(gain)) {
      throw new ComposedTakeError('COMPOSED_INVALID_DISPLACEMENT', `plane ${JSON.stringify(id)} needs a finite gain`);
    }
    if (role === 'figure' && (baked !== undefined || (gain !== undefined && gain !== 0))) {
      throw trackError(id, 'must stay at focal gain 0 without a baked camera track');
    }
    // Keyed draws retain all posed plate motion. Gains control only the
    // additive screen-space pointer and sweep layer.
    gains.set(id, gain ?? (role === 'backdrop' ? BACKDROP_GAIN : 0));
  }
  return gains;
}

export function mountComposedTake(root: HTMLElement, options: ComposedTakeOptions): Promise<MountedTake>;
export async function mountComposedTake(root: HTMLElement, options: RuntimeTakeOptions): Promise<MountedTake> {
  const initial = options.camera ?? 'fixed';
  checkMode(initial);
  const { hoverHold, pointerScenePhase } = options;
  const phaseEnabled = pointerScenePhase !== undefined;
  function phaseUnavailable(reason: string): never {
    throw new ComposedTakeError('COMPOSED_POINTER_SCENE_PHASE_UNAVAILABLE', reason);
  }
  function checkPointerSceneMode(mode: CameraMode): void {
    if (phaseEnabled && mode !== 'fixed') {
      throw new ComposedTakeError('COMPOSED_POINTER_SCENE_PHASE_UNSUPPORTED_MODE', 'pointerScenePhase requires Fixed');
    }
  }
  checkPointerSceneMode(initial);
  if (phaseEnabled && hoverHold === true) {
    throw new ComposedTakeError('COMPOSED_POINTER_SCENE_PHASE_CONFLICT', 'pointerScenePhase and hoverHold cannot both control the scene phase');
  }
  if (phaseEnabled && (pointerScenePhase !== 'horizontal' || options.planes === undefined)) {
    phaseUnavailable('pointerScenePhase requires horizontal selection on a named-plane take');
  }
  function checkHoverHoldMode(mode: CameraMode): void {
    if (hoverHold === true && mode === 'pan') {
      throw new ComposedTakeError('COMPOSED_HOVER_HOLD_UNSUPPORTED_MODE', 'Pan does not support hover-hold');
    }
  }
  checkHoverHoldMode(initial);
  const { loop, sceneReportUrl } = options;
  if (phaseEnabled && (loop !== true || sceneReportUrl === undefined)) {
    phaseUnavailable('pointerScenePhase requires a looping digest-bound keyed take');
  }
  if (loop !== true && (loop !== false || sceneReportUrl === undefined)) {
    throw new ComposedTakeError('COMPOSED_LOOP_REQUIRED', 'declare the existing take as loop: true');
  }
  const { explicit, sweepLimit, sweepPeriod, transitionSeconds } = displacementLimits(
    options, detail => new ComposedTakeError('COMPOSED_INVALID_DISPLACEMENT', detail),
  );
  const report = sceneReportUrl === undefined ? undefined : await fetchSceneReport(sceneReportUrl, phaseEnabled, refuseSceneCamera, error => error instanceof ComposedTakeError);
  const digest = sceneReportUrl === undefined ? null : sceneCameraModelDigest(report, refuseSceneCamera);
  if (digest === null && loop !== true) throw new ComposedTakeError('COMPOSED_LOOP_REQUIRED', 'declare the existing take as loop: true');
  let sha256 = '';
  const assets = await loadModel({
    modelUrl: options.modelUrl, regions: 'none', setsUrl: null, crossOrigin: 'anonymous',
    ...(digest === null ? {} : { fetch: async (input, init) => {
      const response = await fetch(input, init);
      if (response.ok) {
        sha256 = await hashModelResponse(response, refuseSceneCamera);
        if (sha256 !== digest) refuseSceneCamera('SCENE_CAMERA_MODEL_MISMATCH', 'the scene camera SHA-256 does not match the consumed model');
      }
      return response;
    } }),
  }).catch(error => {
    if (error instanceof Error && /(?:problem\(s\): |; )(?:stage[.: ]|section "stage" is missing(?=; | — |$))/.test(error.message)) {
      if (digest !== null) refuseSceneCamera('SCENE_CAMERA_VIEW_INVALID', 'the compiled model needs a valid stage', error);
      throw new ComposedTakeError('COMPOSED_STAGE_REQUIRED', 'the compiled model needs a valid stage', error);
    }
    throw error;
  });
  const doc = root.ownerDocument;
  const surface = doc.createElement('div');
  let player: RigPlayer | undefined;
  let audit: CanvasRenderer | undefined;
  try {
    const bound = digest === null ? null : bindSceneCameraReport(report, { sha256, stage: assets.stage, animations: assets.animations }, refuseSceneCamera);
    const driftEvidence = bound && sceneCameraDriftEvidence(report, refuseSceneCamera);
    function cameraFor(animation: string, animationTime: number, loop: boolean, backdropSteps?: ReadonlySet<number>): SceneCameraFrame | null {
      const view = bound?.sample(animation, { basis: 'compiled', seconds: animationTime }, backdropSteps) ?? null;
      if (view && view.loop !== loop) {
        if (phaseEnabled) phaseUnavailable('pointerScenePhase requires a looping authored camera track');
        refuseSceneCamera('SCENE_CAMERA_CLIP_MISMATCH', `loop must match the authored camera track for ${JSON.stringify(animation)}`);
      }
      return view;
    }
    const initialView = cameraFor(options.animation, 0, loop);
    if (!initialView && loop !== true) throw new ComposedTakeError('COMPOSED_LOOP_REQUIRED', 'declare the existing take as loop: true');
    const stage = requireStage(assets.stage);
    const take = assets.animations.find(animation => animation.name === options.animation);
    if (!take || (!initialView && (!Number.isFinite(take.duration) || take.duration <= 0))) {
      throw new ComposedTakeError('COMPOSED_LOOP_REQUIRED', `no positive-duration animation named ${JSON.stringify(options.animation)}`);
    }
    const initialAnimation = take.name;
    const planes = bindSlots(assets, options);
    const namedInput = options.planes !== undefined;
    const backdropPlane = Object.entries(options.planes ?? {}).find(([, plane]) => plane.role === 'backdrop')?.[0] ?? 'background';
    const legacyPlanes = new Map<string, NamedPlanes>();
    function planesFor(animation: string): NamedPlanes | undefined {
      if (!namedInput) return undefined;
      let named = legacyPlanes.get(animation);
      if (!named) {
        named = namedPlanes(assets, options, animation)!;
        legacyPlanes.set(animation, named);
      }
      return named;
    }
    const initialNamed = initialView ? undefined : planesFor(initialAnimation);
    let keyedGains = initialView ? keyedPlaneGains(options.planes) : undefined;
    const dials = namedInput && options.pointerTurn !== false
      ? discoverTurnDials((assets.document as ReadDocument).parsed, assets.animations) : [];
    const handoff = createCameraHandoff(transitionSeconds);
    const hasSceneDeclaration = typeof report === 'object' && report !== null && Object.hasOwn(report, 'scene_driven');
    let mode: CameraMode = initial;
    let hover: number | undefined;
    let phasePointerX = 0;
    // Fixed phase selection never replaces a scene-owned dial with pointer turn.
    const dialBones = new Set(phaseEnabled ? [] : dials.map(dial => dial.bone));
    const scene = createScenePlayback({
      initial, hoverHold, phaseEnabled, transitionSeconds, assets, report, bound,
      sampledBackdrop: driftEvidence?.backdrop, planes, backdropPlane, dialBones, cameraFor, phaseUnavailable,
      isHovering: () => hover !== undefined, pointerPhase: () => phasePointerX,
      refuse(code, detail) { throw new ComposedTakeError(code, detail); },
    });
    scene.configureScene(initial, initialAnimation, loop, 0, true, true);
    const { adjustTurn, syncTurn, changedExternalAdjust, syncAdjust, readouts } = createTurnControl(
      dials, scene, handoff, hasSceneDeclaration, () => mode, TURN_FULL_RANGE_AT_STAGE_EDGE,
    );

    Object.assign(surface.style, {
      position: 'relative', overflow: 'hidden', width: '100%', height: '100%', aspectRatio: `${stage.width} / ${stage.height}`,
    });
    root.appendChild(surface);
    const poser = player = new RigPlayer(surface, assets, { mode: 'canvas', adjust: dials.length || scene.clock ? adjustTurn : null });
    if (hasSceneDeclaration) {
      scene.wrapPlayer(poser, () => {
        changedExternalAdjust(poser);
        const entry = poser.entry();
        const changed = scene.configureScene(mode, entry?.animation ?? null, entry?.loop ?? false, entry?.trackTime ?? 0, true);
        syncAdjust(poser, changed);
      });
    }
    const renderer = poser.renderer as CanvasRenderer;
    const backend = options.backend ?? 'webgl';
    renderer.backend = backend;
    let coverageChecks: ReturnType<typeof createCoverageChecks> | undefined;
    function createCoverageChecks() {
      const renderer = audit = new CanvasRenderer(doc.createElement('div'), assets.pageImages);
      renderer.backend = backend;
      const auditBackdrop = backdropAlphaAudit(renderer);
      return { renderer, auditBackdrop, requireCoverage: backdropGuard(auditBackdrop, stage) };
    }
    if (!initialView) coverageChecks = createCoverageChecks();
    const canvas = renderer.canvas;
    poser.play(initialAnimation, { loop });

    let offsets: Offsets = planeOffsets(NEUTRAL, 'fixed');
    let camera = NEUTRAL;
    let target = NEUTRAL;
    let layout: Layout;
    let keyedAdmission: { animation: string; layout: Layout; mode: CameraMode } | undefined;
    let legacyLayoutPending = true;
    let drawingKeyed = initialView !== null;
    let refusal: ComposedTakeError | null = null;
    let stopped = false;
    let disposed = false;
    let frameId: number | undefined;
    const window = doc.defaultView!;
    const origin = { x: stage.x, y: stageTop(stage) };
    const autoStart = options.autoStart !== false;
    let lastCameraAt = window.performance.now();

    function applyLegacyLayout(): void {
      const { native, width, height } = layout;
      renderer.viewport = native ? stage : { x: 0, y: -height, width, height };
      renderer.pixelRatio = native ? width / stage.width : 1;
      legacyLayoutPending = false;
    }

    function measure(): void {
      const measured = measureLayout(surface, window.devicePixelRatio, stage, explicit, layout);
      if (layout === measured) return;
      layout = measured;
      legacyLayoutPending = true;
      if (!bound) applyLegacyLayout();
    }

    function cameraExcursionFor(next: CameraMode): Point {
      if (phaseEnabled) return NEUTRAL;
      const { excursion } = layout;
      // In Parallax the vertical pointer axis drives the turn; Pan keeps both axes.
      return next === 'parallax' && dials.length ? { x: excursion.x, y: 0 } : excursion;
    }

    const cssTarget = (point: Point, excursion: Point): Point => ({ x: point.x * excursion.x, y: point.y * excursion.y });

    function inputFor(next: CameraMode, excursion: Point) {
      return motionInput(mode, next, camera, excursion, handoff, poser.time, sweepPeriod, sweepLimit);
    }

    function prepareFrame(
      frame: PosedFrame, plates: LivePlate[], next: CameraMode, excursion: Point, named: NamedPlanes | undefined,
    ): { frame: PosedFrame; offsets: Offsets } {
      const worldX = stage.width / layout.cssWidth;
      const worldY = stage.height / layout.cssHeight;
      const centered = new Map<string, PosedRegion>();
      const shifts = planeOffsets(cssTarget(camera, excursion), next) as Offsets;
      let frameOffsets = shifts;
      let namedShifts: Map<string, Point> | undefined;
      if (named) {
        const motion = plateMotion(named, plates, next, worldX, worldY, inputFor(next, excursion), centered);
        frameOffsets = motion.offsets;
        namedShifts = motion.shifts;
      }
      const shiftFor = (slot: PosedSlot) => {
        const { x, y } = namedShifts?.get(planes.get(slot.slot)!) ?? shifts[planes.get(slot.slot)!];
        return { x: x * stage.width / layout.cssWidth, y: y * stage.height / layout.cssHeight };
      };
      let positioned: PosedFrame;
      if (!layout.native) {
        // CanvasRenderer rounds world viewports outward. Project fractional
        // stage edges onto the exact integer backing rect before it draws.
        positioned = transformFrame(frame, shiftFor, {
          origin, scale: { x: layout.width / stage.width, y: layout.height / stage.height }, centered, clipInStockSpace: true,
        });
      } else if (!centered.size && (namedShifts ? [...namedShifts.values()] : Object.values(shifts))
        .every(shift => shift.x === 0 && shift.y === 0)) {
        positioned = frame;
        if (frame.order.some(slot => slot.clip)) {
          positioned = transformFrame(frame, () => NEUTRAL, { clipInStockSpace: true });
          const generation = Object.getOwnPropertyDescriptor(frame, 'generation');
          if (generation) Object.defineProperty(positioned, 'generation', generation);
        }
      } else {
        positioned = transformFrame(frame, shiftFor, { centered, clipInStockSpace: true });
      }
      return { frame: positioned, offsets: frameOffsets };
    }

    function checkBackdropAlpha(
      frame: PosedFrame, { figureSlots, backdrop }: NamedPlanes, next: CameraMode,
      coverage: CanvasRenderer, auditBackdrop: ReturnType<typeof backdropAlphaAudit>,
    ): void {
      // Hidden figure slots still mark the boundary between foreground and backdrop.
      const isFigure = (slot: { slot: string }) => figureSlots.has(slot.slot);
      const figures = frame.order.filter(isFigure);
      const firstFigure = figures.length === figureSlots.size ? figures[0] : poser.slotIdentity().slots.find(isFigure);
      // Keep the prepared slots so the audit samples the same clip geometry as the display.
      const order = frame.order.filter(slot => slot.z < (firstFigure?.z ?? Infinity));
      coverage.backend = renderer.backend;
      coverage.clipping = renderer.clipping;
      coverage.meshSourceRect = renderer.meshSourceRect;
      let nonOpaque: number;
      try {
        nonOpaque = auditBackdrop({ order }, renderer.viewport!, renderer.pixelRatio);
      } catch (error) {
        throw plateCoverageError(backdrop, next, `backdrop alpha cannot be read (${String(error)})`);
      }
      if (nonOpaque) {
        throw plateCoverageError(backdrop, next, `${nonOpaque} stage pixels have alpha below 255 at ${layout.width} × ${layout.height} backing px`);
      }
    }

    function syncPose(next: CameraMode, selecting = false): void {
      const entry = poser.entry();
      const changed = scene.configureScene(next, entry?.animation ?? null, entry?.loop ?? false, entry?.trackTime ?? 0,
        changedExternalAdjust(poser), selecting);
      syncTurn(next);
      // Paused, held or zero-time steps may retain the prior pose.
      syncAdjust(poser, changed);
    }

    function currentFrame(named: NamedPlanes | undefined, keyed: boolean) {
      const frame = poser.posedFrame(null);
      return { frame, backdrop: checkFrame(frame, planes, named?.backdrop ?? (phaseEnabled ? backdropPlane : undefined), keyed) };
    }

    function requireKeyedCoverage(view: SceneCameraFrame, next: CameraMode, excursion: Point): void {
      if (!driftEvidence || next === 'fixed') return;
      const sweep = keyedGains && next === 'parallax' ? sweepLimit : NEUTRAL;
      if (excursion.x === 0 && excursion.y === 0 && sweep.x === 0 && sweep.y === 0) return;
      const gain = next === 'pan' ? 1 : keyedGains?.get(backdropPlane) ?? BACKDROP_GAIN;
      const sampledPlane = planes.get(driftEvidence.backdrop);
      if (gain === 0 && sampledPlane !== undefined && keyedGains?.get(sampledPlane) === 0) return;

      const context = `take ${JSON.stringify(view.animation)}, sampled backdrop slot ${JSON.stringify(driftEvidence.backdrop)}, `
        + `pointer excursion ±[${excursion.x}, ${excursion.y}] CSS px, sweep endpoint [${sweep.x}, ${sweep.y}] CSS px, backdrop gain ${gain}`;
      if (sampledPlane !== backdropPlane) {
        throw plateCoverageError(backdropPlane, next, `${context} needs that exact slot bound to the backdrop plane`);
      }
      const toOutput = ({ x, y }: Point): Point => ({
        x: x === 0 ? 0 : x * (view.output.width / layout.cssWidth),
        y: y === 0 ? 0 : y * (view.output.height / layout.cssHeight),
      });
      const backingPixel = { x: view.output.width / layout.width, y: view.output.height / layout.height };
      const failure = driftEvidence.failure(
        view.animation, toOutput(planeShift(excursion, gain)), toOutput(planeShift(sweep, gain)), backingPixel,
      );
      if (failure) throw plateCoverageError(backdropPlane, next, `${context}; ${failure}`);
    }

    function drawKeyedFrame(frame: PosedFrame, next: CameraMode, excursion: Point, view: SceneCameraFrame): Offsets {
      let displayed: Offsets = planeOffsets(cssTarget(camera, excursion), next);
      if (keyedGains) displayed = keyedMotion(keyedGains, next, inputFor(next, excursion));
      // Convert display CSS offsets to world units before the shared
      // projection. The reciprocal zoom cancels the projection's zoom.
      const worldX = view.output.width / layout.cssWidth / view.zoom;
      const worldY = view.output.height / layout.cssHeight / view.zoom;
      drawSceneCamera(renderer, frame, view, layout, slot => {
        const { x, y } = displayed[planes.get(slot.slot)!];
        return { x: x === 0 ? 0 : x * worldX, y: y === 0 ? 0 : y * worldY };
      });
      return displayed;
    }

    function drawMode(
      frame: PosedFrame, backdrop: PosedSlot[], next: CameraMode, switching: boolean,
      view: SceneCameraFrame | null, named: NamedPlanes | undefined,
    ): void {
      const excursion = cameraExcursionFor(next);
      let displayed: Offsets;
      if (view) {
        keyedGains ??= keyedPlaneGains(options.planes);
        // The Parts verdict covers authored framing. Admit extra drift on a
        // take, layout or mode change using that take's sampled geometry.
        if (keyedAdmission?.animation !== view.animation || keyedAdmission.layout !== layout || keyedAdmission.mode !== next) {
          requireKeyedCoverage(view, next, excursion);
          keyedAdmission = { animation: view.animation, layout, mode: next };
        }
        displayed = drawKeyedFrame(frame, next, excursion, view);
      } else {
        keyedAdmission = undefined;
        if (legacyLayoutPending) applyLegacyLayout();
        const checks = coverageChecks ??= createCoverageChecks();
        const plates = named ? livePlates(frame, named, next, plateCoverageError) : [];
        if (named) checkPlateEnvelopes(stage, layout, next, excursion, plates, named.gains, sweepLimit);
        else checks.requireCoverage(backdrop, layout, next);
        const prepared = prepareFrame(frame, plates, next, excursion, named);
        if (named) checkBackdropAlpha(prepared.frame, named, next, checks.renderer, checks.auditBackdrop);
        renderer.render(prepared.frame);
        displayed = prepared.offsets;
      }

      if (namedInput && mode !== next) {
        camera = NEUTRAL;
        handoff.reset();
        if (next === 'parallax' && hover !== undefined) handoff.enter();
      }
      mode = next;
      if (!namedInput && mode !== 'parallax') hover = undefined;
      if (!namedInput && switching && mode === 'fixed') camera = target = NEUTRAL;
      offsets = displayed;
      if (namedInput && mode === 'parallax') handoff.painted();
      canvas.style.visibility = '';
      Object.assign(canvas.style, { width: '100%', height: '100%', transform: 'none', pointerEvents: 'auto' });
    }

    function select(next: CameraMode, switching: boolean, allowFallback: boolean): void {
      syncPose(next, switching);
      const entry = bound && poser.entry();
      const backdropSteps = scene.binding.behavior === 'hold' ? scene.binding.backdropSteps : undefined;
      const view = entry?.animation ? cameraFor(entry.animation, scene.clock?.phase ?? entry.animationTime, entry.loop, backdropSteps) : null;
      drawingKeyed = view !== null;
      const named = view ? undefined : planesFor(entry?.animation ?? initialAnimation);
      const { frame, backdrop } = currentFrame(named, drawingKeyed);
      if (phaseEnabled && !backdrop.some(slot => slot.slot === driftEvidence?.backdrop && slot.kind === 'region'
        && slot.tint[3] === 1 && slot.blend === 'Normal' && !slot.clip)) {
        throw new ComposedTakeError('COMPOSED_POINTER_SCENE_PHASE_UNVERIFIED_COVERAGE', 'the certified opaque backdrop must remain drawn');
      }
      try {
        drawMode(frame, backdrop, next, switching, view, named);
      } catch (error) {
        if (!(error instanceof ComposedTakeError) || error.code !== 'COMPOSED_BACKDROP_COVERAGE'
          || next === 'fixed' || (!named && !view && !allowFallback)) throw error;
        // Check the authored Fixed mode independently before presenting it.
        try {
          syncPose('fixed', true);
          const fixed = currentFrame(named, drawingKeyed);
          const fixedSteps = scene.binding.behavior === 'hold' ? scene.binding.backdropSteps : undefined;
          const fixedView = entry?.animation ? cameraFor(entry.animation, scene.clock?.phase ?? entry.animationTime, entry.loop, fixedSteps) : null;
          drawMode(fixed.frame, fixed.backdrop, 'fixed', true, fixedView, named);
        } catch (fixedError) {
          canvas.style.visibility = 'hidden';
          if (fixedError instanceof ComposedTakeError && fixedError.code === 'COMPOSED_HOVER_HOLD_UNAVAILABLE') throw error;
          throw fixedError;
        }
        refusal = error;
        if (!allowFallback) throw error;
      }
    }

    function renderCurrent(): void {
      try {
        select(mode, false, true);
      } catch (error) {
        if (error instanceof ComposedTakeError) refusal = error;
        if (namedInput || drawingKeyed) canvas.style.visibility = 'hidden';
        stopped = true;
        if (frameId !== undefined) window.cancelAnimationFrame(frameId);
        throw error;
      }
    }

    function setCamera(next: CameraMode): void {
      if (disposed || stopped) return;
      try {
        checkMode(next);
        checkPointerSceneMode(next);
        checkHoverHoldMode(next);
        measure();
        select(next, true, false);
        refusal = null;
      } catch (error) {
        if (error instanceof ComposedTakeError) refusal = error;
        if ((namedInput || drawingKeyed) && next === 'fixed'
          && (!(error instanceof ComposedTakeError) || error.code !== 'COMPOSED_HOVER_HOLD_UNAVAILABLE')) canvas.style.visibility = 'hidden';
        throw error;
      }
    }

    function advanceCamera(elapsed: number): void {
      if (!(elapsed > 0)) return;
      if (namedInput && mode === 'parallax') handoff.advance(elapsed, target);
      else camera = easeCamera(camera, target, elapsed);
    }

    function syncCamera(now: number): void {
      const next = Math.max(lastCameraAt, now);
      advanceCamera((next - lastCameraAt) / 1000);
      lastCameraAt = next;
    }

    function advance(rigElapsed: number, cameraElapsed = rigElapsed): void {
      if (disposed || stopped) return;
      advanceCamera(cameraElapsed);
      syncTurn(mode);
      poser.advance(rigElapsed);
    }

    function render(): void {
      if (disposed || stopped) return;
      measure();
      renderCurrent();
    }

    measure();
    select(initial, true, initialNamed !== undefined || initialView !== null);

    function leave(): void {
      if (hover === undefined || stopped) return;
      if (autoStart) syncCamera(window.performance.now());
      hover = undefined;
      target = NEUTRAL;
      scene.clock?.aim(false);
      if (mode === 'parallax') handoff.leave();
    }

    const boundaryEvent = (event: PointerEvent) => event.target === root || event.bubbles;
    const aim = (event: PointerEvent) => {
      if (!event.isPrimary || stopped) return;
      if (namedInput || scene.clock) {
        if (event.pointerType === 'touch' || (event.type === 'pointerenter' && !boundaryEvent(event))
          || (hover !== undefined && hover !== event.pointerId)) return;
        if (event.pointerType === 'pen' && event.buttons !== 0) {
          leave();
          return;
        }
      }
      if (!Number.isFinite(event.clientX) || (!phaseEnabled && !Number.isFinite(event.clientY))) return;
      const box = surface.getBoundingClientRect();
      if (!(box.width > 0 && box.height > 0)) return;
      if (namedInput || scene.clock) {
        if (namedInput && autoStart) syncCamera(window.performance.now());
        if (hover === undefined) {
          if (namedInput && mode === 'parallax') handoff.enter();
          scene.clock?.aim(true);
        }
        hover = event.pointerId;
      }
      if (phaseEnabled) phasePointerX = pointerTarget(event.clientX, box.top, box).x;
      else target = pointerTarget(event.clientX, event.clientY, box);
    };
    const recenter = (event: PointerEvent) => {
      if (!event.isPrimary) return;
      if (event.pointerType !== 'touch' && hover === event.pointerId
        && (event.type !== 'pointerleave' || boundaryEvent(event))) leave();
      else if (!namedInput && !scene.clock) target = NEUTRAL;
    };
    const contact = (event: PointerEvent) => {
      if (event.pointerType === 'pen' && event.isPrimary && hover === event.pointerId) leave();
    };
    const hoverEnter = (event: PointerEvent) => {
      if (namedInput || scene.clock) aim(event);
    };
    const hoverLost = (event: PointerEvent) => {
      if (namedInput || scene.clock || hover !== undefined) recenter(event);
    };
    root.addEventListener('pointermove', aim, true);
    root.addEventListener('pointerleave', recenter, true);
    root.addEventListener('pointercancel', recenter, true);
    root.addEventListener('pointerenter', hoverEnter, true);
    root.addEventListener('pointerdown', contact, true);
    root.addEventListener('lostpointercapture', hoverLost, true);
    window.addEventListener('blur', leave);
    const observer = new ResizeObserver(() => {
      try { render(); } catch (error) { if (!(error instanceof ComposedTakeError)) throw error; }
    });
    observer.observe(surface);

    if (autoStart) {
      let last = window.performance.now();
      lastCameraAt = last;
      frameId = window.requestAnimationFrame(function tick(now) {
        if (disposed || stopped) return;
        const elapsed = Math.max(0, (now - last) / 1000);
        last = now;
        if (namedInput) {
          syncCamera(now);
          advance(Math.min(elapsed, 1 / 15), 0);
        } else {
          advance(Math.min(elapsed, 1 / 15), elapsed);
        }
        if (namedInput || layout.dpr !== window.devicePixelRatio) measure();
        try { renderCurrent(); } catch (error) { if (!(error instanceof ComposedTakeError)) throw error; }
        if (!stopped) frameId = window.requestAnimationFrame(tick);
      });
    }

    return {
      canvas, player: poser,
      get mode() { return mode; },
      get sceneHandoff(): SceneHandoff {
        if (scene.clock) return { behavior: 'hold', phase: scene.clock.phase };
        if (scene.binding.behavior === 'refused') return { behavior: 'refused', phase: null, reason: scene.binding.reason };
        return { behavior: 'additive', phase: null };
      },
      get offsets() { return offsets; },
      get cameraExcursion() { return cameraExcursionFor(mode); },
      cameraExcursionFor,
      get cameraTarget() { return cssTarget(target, cameraExcursionFor(mode)); },
      get turnReadouts() {
        return readouts(target, hover !== undefined);
      },
      get refusal() { return refusal; },
      setCamera, advance, render,
      dispose() {
        if (disposed) return;
        disposed = true;
        if (frameId !== undefined) window.cancelAnimationFrame(frameId);
        observer.disconnect();
        root.removeEventListener('pointermove', aim, true);
        root.removeEventListener('pointerleave', recenter, true);
        root.removeEventListener('pointercancel', recenter, true);
        root.removeEventListener('pointerenter', hoverEnter, true);
        root.removeEventListener('pointerdown', contact, true);
        root.removeEventListener('lostpointercapture', hoverLost, true);
        window.removeEventListener('blur', leave);
        poser.dispose();
        audit?.dispose();
        surface.remove();
        assets.dispose();
      },
    };
  } catch (error) {
    player?.dispose();
    audit?.dispose();
    surface.remove();
    assets.dispose();
    throw error;
  }
}
