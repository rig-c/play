import { transformFrame } from './composed-take/transform.js';
import { backdropChecks } from './composed-take/backdrop.js';
import { CanvasRenderer, type CanvasBackend, type CanvasViewport } from './CanvasRenderer.js';
import { easeCamera, planeOffsets, pointerTarget, type CameraMode } from './composed-camera.js';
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
import { stageTop } from './composed-take/coverage.js';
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
  if (typeof report === 'object' && report !== null && !ArrayBuffer.isView(report)
    && (!Object.hasOwn(report, 'spec') || ('spec' in report && report.spec === 'spine-parts-scene-report/2'
      && (!Object.hasOwn(report, 'camera') || !Object.hasOwn(report, 'canvas'))))) {
    refuseSceneCamera('SCENE_CAMERA_REPORT_INVALID', 'expected the report to declare its own spec, camera and canvas');
  }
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

const { backdropGuard, plateCoverageError, checkPlateEnvelopes } = backdropChecks(ComposedTakeError);
const { bindSlots, checkFrame, bindPlanes, keyedPlaneGains } = planeBindings(ComposedTakeError, BACKDROP_GAIN);
const { checkOptions, loadTake, bindCamera, requireStage } = takeAdmission(ComposedTakeError, refuseSceneCamera);

const drawSceneCamera = cameraDrawing((pose, shiftFor, projection) => {
  const projected = transformFrame(pose, shiftFor, projection);
  let clips: Set<PosedClip> | undefined;
  for (const layer of projected.order) {
    const { slot, clip } = layer;
    const points = layer.kind === 'region' ? layer.corners : layer.vertices;
    if (!points.every(Number.isFinite)) {
      refuseSceneCamera('SCENE_CAMERA_VIEW_INVALID', `projection of slot ${JSON.stringify(slot)} has nonfinite coordinates`);
    }
    if (clip && !clips?.has(clip)) {
      if (!clip.polygon.every(Number.isFinite)) {
        refuseSceneCamera('SCENE_CAMERA_VIEW_INVALID', `projection of the clip at slot ${JSON.stringify(slot)} has nonfinite coordinates`);
      }
      (clips ??= new Set()).add(clip);
    }
  }
  return projected;
}, refuseSceneCamera);

/** Draw a pose into the camera output, optionally scaling to an integer backing size. */
export function renderSceneCameraFrame(
  renderer: CanvasRenderer,
  pose: PosedFrame,
  frame: SceneCameraFrame,
  backing?: { width: number; height: number },
): void {
  checkFrame(pose);
  drawSceneCamera(renderer, pose, frame, backing);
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
  // Check the axis values that the layout and sweep actually keep.
  for (const limit of [explicit, sweepLimit]) {
    if (limit && (!Object.hasOwn(limit, 'x') || !Object.hasOwn(limit, 'y')
      || !Number.isFinite(limit.x) || limit.x < 0 || !Number.isFinite(limit.y) || limit.y < 0)) {
      throw new ComposedTakeError('COMPOSED_INVALID_DISPLACEMENT', 'x and y must be explicit finite nonnegative CSS pixel excursions');
    }
  }
  const backendOption = Object.hasOwn(options, 'backend') ? options.backend : undefined;
  if (backendOption !== undefined && backendOption !== 'webgl' && backendOption !== 'canvas2d') {
    throw new ComposedTakeError('COMPOSED_INVALID_CAMERA', `unknown backend ${String(backendOption)}`);
  }
  if (Object.hasOwn(options, 'pointerTurn') && options.pointerTurn !== undefined && typeof options.pointerTurn !== 'boolean') {
    throw new ComposedTakeError('COMPOSED_INVALID_CAMERA', `pointerTurn must be a boolean, got ${String(options.pointerTurn)}`);
  }
  if (Object.hasOwn(options, 'autoStart') && options.autoStart !== undefined && typeof options.autoStart !== 'boolean') {
    throw new ComposedTakeError('COMPOSED_INVALID_CAMERA', `autoStart must be a boolean, got ${String(options.autoStart)}`);
  }
  if (!Object.hasOwn(options, 'animation') || typeof options.animation !== 'string') {
    throw new ComposedTakeError('COMPOSED_LOOP_REQUIRED', `animation must be a string, got ${String(options.animation)}`);
  }
  const report = sceneReportUrl === undefined ? undefined : await fetchSceneReport(sceneReportUrl, phaseEnabled, refuseSceneCamera, error => error instanceof ComposedTakeError);
  const digest = sceneReportUrl === undefined ? null : sceneCameraModelDigest(report, refuseSceneCamera);
  if (digest === null && loop !== true) throw new ComposedTakeError('COMPOSED_LOOP_REQUIRED', 'declare the existing take as loop: true');
  const modelUrl = Object.hasOwn(options, 'modelUrl') ? options.modelUrl : undefined;
  if (typeof modelUrl !== 'string' || !modelUrl.trim()) {
    throw new ComposedTakeError('COMPOSED_STAGE_REQUIRED', 'modelUrl must be a non-empty string');
  }
  const { assets, sha256 } = await loadTake(modelUrl, digest);
  let mountedSurface: HTMLElement | undefined;
  let player: RigPlayer | undefined;
  let audit: CanvasRenderer | undefined;
  let releaseControls: (() => void) | undefined;
  let stopped = false;
  let frameId: number | undefined;
  let disposed = false;
  function dispose(): void {
    if (disposed) return;
    disposed = true;
    stopped = true;
    try {
      releaseControls?.();
    } finally {
      try {
        player?.dispose();
      } finally {
        try {
          audit?.dispose();
        } finally {
          mountedSurface?.remove();
          assets.dispose();
        }
      }
    }
  }
  try {
    if (!root || typeof root !== 'object' || !root.ownerDocument) {
      throw new ComposedTakeError('COMPOSED_INVALID_CAMERA', 'root element has no ownerDocument');
    }
    const doc = root.ownerDocument;
    const surface = mountedSurface = doc.createElement('div');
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
    const backend = backendOption ?? 'webgl';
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
    const keyed = keyedDrawing(renderer, planes, backdropPlane, driftEvidence, sweepLimit, plateCoverageError, drawSceneCamera, BACKDROP_GAIN, refuseSceneCamera);
    let legacyLayoutPending = true;
    let drawingKeyed = initialView !== null;
    let refusal: ComposedTakeError | null = null;
    const defaultView = doc.defaultView;
    if (!defaultView) throw new ComposedTakeError('COMPOSED_INVALID_CAMERA', 'root element has no defaultView');
    const window: Window & typeof globalThis = defaultView;
    const origin = { x: stage.x, y: stageTop(stage) };
    const autoStart = options.autoStart !== false;
    let lastCameraAt = window.performance.now();
    let canvasStyled = false;
    let canvasHidden = false;
    const backdropOrder: PosedSlot[] = [];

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
      let centered: Map<string, PosedRegion> | undefined;
      let frameOffsets: Offsets;
      let namedShifts: Map<string, Point> | undefined;
      let neutral: boolean;
      if (named) {
        const motion = plateMotion(named, plates, next, stage.width / layout.cssWidth, stage.height / layout.cssHeight,
          inputFor(next, excursion));
        frameOffsets = motion.offsets;
        namedShifts = motion.shifts;
        centered = motion.centered;
        neutral = motion.neutral;
      } else {
        const shifts = planeOffsets(cssTarget(camera, excursion), next);
        frameOffsets = shifts;
        neutral = shifts.background.x === 0 && shifts.background.y === 0
          && shifts.figure.x === 0 && shifts.figure.y === 0 && shifts.foreground.x === 0 && shifts.foreground.y === 0;
      }
      const shifts = frameOffsets;
      const worldShift = (slot: PosedSlot, plane: string) => {
        const { x, y } = namedShifts ? namedShifts.get(plane)! : shifts[planes.get(slot.slot)!];
        return { x: x * stage.width / layout.cssWidth, y: y * stage.height / layout.cssHeight };
      };
      // Adjacent figure slots share one immutable translation for this draw.
      let previous: string | undefined;
      let shift = NEUTRAL;
      const shiftFor = (slot: PosedSlot) => {
        const plane = planes.get(slot.slot)!;
        if (plane !== previous) {
          previous = plane;
          shift = worldShift(slot, plane);
        }
        return shift;
      };
      let positioned: PosedFrame;
      if (!layout.native) {
        // CanvasRenderer rounds world viewports outward. Project fractional
        // stage edges onto the exact integer backing rect before it draws.
        positioned = transformFrame(frame, shiftFor, {
          origin, scale: { x: layout.width / stage.width, y: layout.height / stage.height }, centered, clipInStockSpace: true,
        });
      } else if (!centered && neutral) {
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
      let visible = 0;
      let boundary = Infinity;
      for (const slot of frame.order) {
        if (!figureSlots.has(slot.slot)) continue;
        if (visible === 0) boundary = slot.z;
        visible++;
      }
      if (visible !== figureSlots.size) {
        boundary = poser.slotIdentity().slots.find(slot => figureSlots.has(slot.slot))?.z ?? Infinity;
      }
      // Keep the prepared slots so the audit samples the same clip geometry as the display.
      const order = backdropOrder;
      order.length = 0;
      for (const slot of frame.order) {
        if (slot.z < boundary) order.push(slot);
      }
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
      if (canvasHidden) {
        canvas.style.visibility = '';
        canvasHidden = false;
      }
      if (!canvasStyled) {
        Object.assign(canvas.style, { width: '100%', height: '100%', transform: 'none', pointerEvents: 'auto' });
        canvasStyled = true;
      }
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
          canvasHidden = true;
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
        if (namedInput || drawingKeyed) {
          canvas.style.visibility = 'hidden';
          canvasHidden = true;
        }
        stopped = true;
        if (frameId !== undefined) {
          window.cancelAnimationFrame(frameId);
          frameId = undefined;
        }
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
          && (!(error instanceof ComposedTakeError) || error.code !== 'COMPOSED_HOVER_HOLD_UNAVAILABLE')) {
          canvas.style.visibility = 'hidden';
          canvasHidden = true;
        }
        throw error;
      }
    }

    function advanceCamera(elapsed: number): void {
      if (!Number.isFinite(elapsed) || elapsed <= 0) return;
      if (namedInput && mode === 'parallax') handoff.advance(elapsed, target);
      else camera = easeCamera(camera, target, elapsed);
    }

    function syncCamera(now: number): void {
      if (!Number.isFinite(now)) return;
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
      if (!Number.isFinite(box.left) || !Number.isFinite(box.top) || !(box.width > 0 && box.height > 0)) return;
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
    let observer: ResizeObserver | undefined;
    releaseControls = () => {
      if (frameId !== undefined) {
        window.cancelAnimationFrame(frameId);
        frameId = undefined;
      }
      observer?.disconnect();
      root.removeEventListener('pointermove', aim, true);
      root.removeEventListener('pointerleave', recenter, true);
      root.removeEventListener('pointercancel', recenter, true);
      root.removeEventListener('pointerenter', hoverEnter, true);
      root.removeEventListener('pointerdown', contact, true);
      root.removeEventListener('lostpointercapture', hoverLost, true);
      window.removeEventListener('blur', leave);
    };
    root.addEventListener('pointermove', aim, true);
    root.addEventListener('pointerleave', recenter, true);
    root.addEventListener('pointercancel', recenter, true);
    root.addEventListener('pointerenter', hoverEnter, true);
    root.addEventListener('pointerdown', contact, true);
    root.addEventListener('lostpointercapture', hoverLost, true);
    window.addEventListener('blur', leave);
    observer = new ResizeObserver(() => {
      try { render(); } catch (error) {
        if (!(error instanceof ComposedTakeError)) {
          stopped = true;
          if (frameId !== undefined) {
            window.cancelAnimationFrame(frameId);
            frameId = undefined;
          }
          throw error;
        }
      }
    });
    observer.observe(surface);

    if (autoStart) {
      let last = window.performance.now();
      lastCameraAt = last;
      frameId = window.requestAnimationFrame(function tick(now) {
        if (disposed || stopped) return;
        if (!Number.isFinite(now)) {
          frameId = window.requestAnimationFrame(tick);
          return;
        }
        const elapsed = Math.max(0, (now - last) / 1000);
        last = now;
        if (namedInput) {
          syncCamera(now);
          advance(Math.min(elapsed, 1 / 15), 0);
        } else {
          advance(Math.min(elapsed, 1 / 15), elapsed);
        }
        if (disposed || stopped) return;
        if (namedInput || layout.dpr !== window.devicePixelRatio) measure();
        try { renderCurrent(); } catch (error) { if (!(error instanceof ComposedTakeError)) throw error; }
        if (!disposed && !stopped) frameId = window.requestAnimationFrame(tick);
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
      setCamera, advance, render, dispose,
    };
  } catch (error) {
    dispose();
    throw error;
  }
}
