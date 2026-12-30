import { CanvasRenderer, rememberComposedClip, type CanvasBackend, type CanvasViewport } from './CanvasRenderer.js';
import { easeCamera, planeOffsets, pointerTarget, type CameraMode } from './composed-camera.js';
import { type ModelAssets } from './loadModel.js';
import { RigPlayer } from './player.js';
import { type PosedClip, type PosedFrame, type PosedRegion, type PosedSlot } from './posedFrame.js';
import {
  bindSceneCameraReport, projectSceneCamera, sceneCameraModelDigest,
  type BoundSceneCamera, type SceneCameraFrame, type SceneCameraRefusal,
} from './scene-camera.js';
import { type TurnDial } from './turnDials.js';
import { displacementLimits, measureLayout, type Layout } from './composed-take/layout.js';
import { livePlates, motionInput, plateMotion, type LivePlate, type NamedPlanes } from './composed-take/motion.js';
import { backdropAlphaAudit } from './composed-take/backdrop-audit.js';
import { sceneControl } from './composed-take/scene-control.js';
import { fetchSceneReport } from './composed-take/scene-report.js';
import { planeBindings } from './composed-take/planes.js';
import { backdropBounds, stageTop, sweptQuad } from './composed-take/coverage.js';
import { takeAdmission } from './composed-take/admission.js';
import { cameraDrawing, keyedDrawing } from './composed-take/projection.js';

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

const BACKDROP_GAIN = -0.55;
const NEUTRAL = { x: 0, y: 0 };

// Normalized distance from the stage center needed to reach each compiled endpoint.
const TURN_FULL_RANGE_AT_STAGE_EDGE = 1;

const { slotLists, bindPlanes, keyedPlaneGains } = planeBindings(ComposedTakeError, BACKDROP_GAIN);
const { checkOptions, loadTake, bindCamera, requireStage } = takeAdmission(ComposedTakeError, refuseSceneCamera);

function bindSlots(assets: ModelAssets, options: RuntimeTakeOptions): Map<string, string> {
  const { drawable, lists } = slotLists(assets, options);
  const planes = new Map<string, string>();
  for (const { plane, slots } of lists) {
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

const drawSceneCamera = cameraDrawing(transformFrame, refuseSceneCamera);

/** Draw a pose into the camera output, optionally scaling to an integer backing size. */
export function renderSceneCameraFrame(
  renderer: CanvasRenderer,
  pose: PosedFrame,
  frame: SceneCameraFrame,
  backing?: { width: number; height: number },
): void {
  drawSceneCamera(renderer, pose, frame, backing);
}

function backdropGuard(audit: ReturnType<typeof backdropAlphaAudit>, stage: CanvasViewport) {
  return (order: PosedSlot[], layout: Layout, mode: CameraMode): void => {
    if (mode === 'fixed') return;
    const { bounds, fail, outside, left, right, top, bottom, x, y } = backdropBounds(order, layout, mode, stage, ComposedTakeError);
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
  for (const plate of plates) {
    const { role } = plate.plate;
    const { left, right, top, bottom, distances, winding, edgeNames, tolerance, fail } =
      sweptQuad(stage, layout, mode, excursion, plate, gains, sweep, plateCoverageError);
    // An overlay only needs a valid drawable surface. Translations preserve
    // its edge lengths and winding, and it may be smaller than the stage.
    if (role === 'overlay') continue;

    const uncovered = edgeNames.filter((_edge, i) => [left, right].some(x => [top, bottom].some(y =>
      distances[i](x, y) * winding < -tolerance)));
    if (uncovered.length) throw fail(`uncovered geometric edges ${uncovered.join(', ')}`);
  }
}

export function mountComposedTake(root: HTMLElement, options: ComposedTakeOptions): Promise<MountedTake>;
export async function mountComposedTake(root: HTMLElement, options: RuntimeTakeOptions): Promise<MountedTake> {
  const { initial, hoverHold, phaseEnabled, phaseUnavailable, checkCamera, loop, sceneReportUrl } = checkOptions(options);
  if (loop !== true && (loop !== false || sceneReportUrl === undefined)) {
    throw new ComposedTakeError('COMPOSED_LOOP_REQUIRED', 'declare the existing take as loop: true');
  }
  const { explicit, sweepLimit, sweepPeriod, transitionSeconds } = displacementLimits(
    options, detail => new ComposedTakeError('COMPOSED_INVALID_DISPLACEMENT', detail),
  );
  const report = sceneReportUrl === undefined ? undefined : await fetchSceneReport(sceneReportUrl, phaseEnabled, refuseSceneCamera, error => error instanceof ComposedTakeError);
  const digest = sceneReportUrl === undefined ? null : sceneCameraModelDigest(report, refuseSceneCamera);
  if (digest === null && loop !== true) throw new ComposedTakeError('COMPOSED_LOOP_REQUIRED', 'declare the existing take as loop: true');
  const { assets, sha256 } = await loadTake(options.modelUrl, digest);
  const doc = root.ownerDocument;
  const surface = doc.createElement('div');
  let player: RigPlayer | undefined;
  let audit: CanvasRenderer | undefined;
  try {
    const { bound, driftEvidence, cameraFor } = bindCamera(report, digest, assets, sha256, phaseEnabled, phaseUnavailable);
    const initialView = cameraFor(options.animation, 0, loop);
    if (!initialView && loop !== true) throw new ComposedTakeError('COMPOSED_LOOP_REQUIRED', 'declare the existing take as loop: true');
    const stage = requireStage(assets.stage);
    const take = assets.animations.find(animation => animation.name === options.animation);
    if (!take || (!initialView && (!Number.isFinite(take.duration) || take.duration <= 0))) {
      throw new ComposedTakeError('COMPOSED_LOOP_REQUIRED', `no positive-duration animation named ${JSON.stringify(options.animation)}`);
    }
    const initialAnimation = take.name;
    const planes = bindSlots(assets, options);
    const { namedInput, backdropPlane, planesFor } = bindPlanes(assets, options, (backdropGain, baked, reference) =>
      backdropGain * (baked.amplitudeX / reference.amplitudeX));
    const initialNamed = initialView ? undefined : planesFor(initialAnimation);
    let keyedGains = initialView ? keyedPlaneGains(options.planes) : undefined;
    let mode: CameraMode = initial;
    let hover: number | undefined;
    let phasePointerX = 0;
    const { scene, handoff, attach, syncTurn, readouts, hasDials, adjust } = sceneControl({
      initial, hoverHold, phaseEnabled, transitionSeconds, assets, report, bound,
      sampledBackdrop: driftEvidence?.backdrop, planes, backdropPlane, cameraFor, phaseUnavailable,
      isHovering: () => hover !== undefined, pointerPhase: () => phasePointerX,
      refuse(code, detail) { throw new ComposedTakeError(code, detail); },
    }, namedInput && options.pointerTurn !== false, initialAnimation, loop, () => mode, TURN_FULL_RANGE_AT_STAGE_EDGE);

    Object.assign(surface.style, {
      position: 'relative', overflow: 'hidden', width: '100%', height: '100%', aspectRatio: `${stage.width} / ${stage.height}`,
    });
    root.appendChild(surface);
    const poser = player = new RigPlayer(surface, assets, { mode: 'canvas', adjust });
    const syncPose = attach(poser);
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
    const keyed = keyedDrawing(renderer, planes, backdropPlane, driftEvidence, sweepLimit, plateCoverageError, drawSceneCamera, BACKDROP_GAIN);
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
      return next === 'parallax' && hasDials ? { x: excursion.x, y: 0 } : excursion;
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

    function currentFrame(named: NamedPlanes | undefined, keyed: boolean) {
      const frame = poser.posedFrame(null);
      return { frame, backdrop: checkFrame(frame, planes, named?.backdrop ?? (phaseEnabled ? backdropPlane : undefined), keyed) };
    }

    function drawMode(
      frame: PosedFrame, backdrop: PosedSlot[], next: CameraMode, switching: boolean,
      view: SceneCameraFrame | null, named: NamedPlanes | undefined,
    ): void {
      const excursion = cameraExcursionFor(next);
      let displayed: Offsets;
      if (view) {
        keyedGains ??= keyedPlaneGains(options.planes);
        displayed = keyed.draw(frame, next, excursion, view, layout, cssTarget(camera, excursion), keyedGains, inputFor);
      } else {
        keyed.reset();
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
        checkCamera(next);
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
