import type { CanvasViewport } from '../CanvasRenderer.js';
import { planeOffsets, type CameraMode } from '../composed-camera.js';
import type { PosedSlot } from '../posedFrame.js';
import type { Layout } from './layout.js';
import { edgeTolerance, plateEnvelope, type LivePlate, type NamedPlanes } from './motion.js';
import { ZERO_RANGE } from './plate-tracks.js';

type Point = { readonly x: number; readonly y: number };
export const stageTop = (stage: CanvasViewport) => stage.y + stage.height;

export function backdropBounds(order: PosedSlot[], layout: Layout, mode: CameraMode, stage: CanvasViewport,
  ComposedTakeError: new (code: 'COMPOSED_BACKDROP_COVERAGE', detail: string) => Error,
) {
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
  return { bounds, fail, outside, left, right, top, bottom, x, y };
}

export function sweptQuad(
  stage: CanvasViewport, layout: Layout, mode: CameraMode, excursion: Point,
  { plate: { id, setup, baked, role }, slot }: LivePlate, gains: NamedPlanes['gains'], sweep: Point,
  plateCoverageError: (id: string, mode: CameraMode, detail: string) => Error,
) {
  const backingX = layout.width / stage.width;
  const backingY = layout.height / stage.height;
  const cssToBacking = { x: layout.width / layout.cssWidth, y: layout.height / layout.cssHeight };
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
    if (!(length > 0)) return () => NaN;
    return (px: number, py: number) => (dx * (py - ys[i]) - dy * (px - x)) / length;
  });
  const winding = Math.sign(distances[0](xs[2], ys[2]));
  const invalid = distances.findIndex((distance, i) => [2, 3].some(step => {
    const corner = (i + step) % 4;
    return !(distance(xs[corner], ys[corner]) * winding > 0);
  }));
  if (invalid !== -1) throw fail(`invalid quad at ${edgeNames[invalid]} edge`);
  const tolerance = Math.max(1, ...xs.map(Math.abs), ...ys.map(Math.abs), Math.abs(right), Math.abs(bottom)) * 2 ** -23;
  return { left, right, top, bottom, distances, winding, edgeNames, tolerance, fail };
}
