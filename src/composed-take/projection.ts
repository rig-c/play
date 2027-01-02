import type { CanvasRenderer } from '../CanvasRenderer.js';
import { planeOffsets, planeShift, type CameraMode } from '../composed-camera.js';
import type { PosedFrame, PosedSlot } from '../posedFrame.js';
import { sceneCameraTransform, type sceneCameraDriftEvidence, type SceneCameraFrame, type SceneCameraRefusal } from '../scene-camera.js';
import type { Layout } from './layout.js';
import { keyedMotion, type motionInput } from './motion.js';

type Point = { readonly x: number; readonly y: number };
type Offsets = Readonly<Record<string, Point>>;
const NEUTRAL = { x: 0, y: 0 };
const neutralShift = () => NEUTRAL;
const backingDimension = (value: number) => Number.isInteger(value) && value > 0 && value <= 0xffffffff;

export function cameraDrawing(
  transformFrame: (pose: PosedFrame, shiftFor: (slot: PosedSlot) => Point,
    projection: { origin: Point; scale: Point; clipInStockSpace: boolean }) => PosedFrame,
  refuseSceneCamera: (code: SceneCameraRefusal, detail: string) => never,
) {
  return function drawSceneCamera(
    renderer: CanvasRenderer,
    pose: PosedFrame,
    frame: SceneCameraFrame,
    backing?: { width: number; height: number },
    shiftFor: (slot: PosedSlot) => Point = neutralShift,
  ): void {
    const { origin, zoom, width, height } = sceneCameraTransform(frame, refuseSceneCamera);
    const pixels = backing === undefined ? { width: Math.ceil(width), height: Math.ceil(height) } : backing;
    if (!pixels || typeof pixels !== 'object' || Array.isArray(pixels)
      || !Object.hasOwn(pixels, 'width') || !Object.hasOwn(pixels, 'height')
      || !backingDimension(pixels.width) || !backingDimension(pixels.height)) {
      refuseSceneCamera('SCENE_CAMERA_VIEW_INVALID', 'the backing needs positive integer canvas dimensions');
    }
    const scale = { x: zoom * (pixels.width / width), y: zoom * (pixels.height / height) };
    if (!Number.isFinite(scale.x) || scale.x <= 0 || !Number.isFinite(scale.y) || scale.y <= 0) {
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
  };
}

export function keyedDrawing(
  renderer: CanvasRenderer, planes: ReadonlyMap<string, string>, backdropPlane: string,
  driftEvidence: ReturnType<typeof sceneCameraDriftEvidence> | null, sweepLimit: Point,
  plateCoverageError: (id: string, mode: CameraMode, detail: string) => Error,
  drawSceneCamera: ReturnType<typeof cameraDrawing>, backdropDefault: number,
  refuseSceneCamera: (code: SceneCameraRefusal, detail: string) => never,
) {
  let keyedAdmission: { animation: string; layout: Layout; mode: CameraMode } | undefined;
  function requireKeyedCoverage(view: SceneCameraFrame, next: CameraMode, excursion: Point,
    layout: Layout, keyedGains?: ReadonlyMap<string, number>,
  ): void {
    if (!driftEvidence || next === 'fixed') return;
    const sweep = keyedGains && next === 'parallax' ? sweepLimit : NEUTRAL;
    if (excursion.x === 0 && excursion.y === 0 && sweep.x === 0 && sweep.y === 0) return;
    const gain = next === 'pan' ? 1 : keyedGains?.get(backdropPlane) ?? backdropDefault;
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

  function draw(frame: PosedFrame, next: CameraMode, excursion: Point, view: SceneCameraFrame,
    layout: Layout, target: Point, keyedGains: ReadonlyMap<string, number> | undefined,
    inputFor: (mode: CameraMode, excursion: Point) => ReturnType<typeof motionInput>,
  ): Offsets {
    // The Parts verdict covers authored framing. Admit extra drift on a
    // take, layout or mode change using that take's sampled geometry.
    if (keyedAdmission?.animation !== view.animation || keyedAdmission.layout !== layout || keyedAdmission.mode !== next) {
      requireKeyedCoverage(view, next, excursion, layout, keyedGains);
      keyedAdmission = { animation: view.animation, layout, mode: next };
    }
    const displayed: Offsets = keyedGains
      ? keyedMotion(keyedGains, next, inputFor(next, excursion)) : planeOffsets(target, next);
    if (next === 'fixed') {
      drawSceneCamera(renderer, frame, view, layout);
      return displayed;
    }
    // Convert display CSS offsets to world units before the shared
    // projection. The reciprocal zoom cancels the projection's zoom.
    const worldX = view.output.width / layout.cssWidth / view.zoom;
    const worldY = view.output.height / layout.cssHeight / view.zoom;
    if (!Number.isFinite(worldX) || !Number.isFinite(worldY)) {
      refuseSceneCamera('SCENE_CAMERA_VIEW_INVALID', 'nonfinite world-to-CSS projection scale');
    }
    let previous: Point | undefined;
    let shift = NEUTRAL;
    drawSceneCamera(renderer, frame, view, layout, slot => {
      const plane = planes.get(slot.slot)!;
      const point = Object.hasOwn(displayed, plane) ? displayed[plane] : NEUTRAL;
      if (point !== previous) {
        previous = point;
        const { x, y } = point;
        shift = { x: x === 0 ? 0 : x * worldX, y: y === 0 ? 0 : y * worldY };
      }
      return shift;
    });
    return displayed;
  }

  return { draw, reset() { keyedAdmission = undefined; } };
}
