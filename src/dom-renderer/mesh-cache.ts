import type { SlotView } from './slot-view.js';

/** Half the Float32 spacing at a world coordinate, including zero/subnormals. */
function float32HalfUlp(value: number): number {
  // Invalid coordinates must never acquire an infinite comparison allowance.
  if (!Number.isFinite(value)) return 0;
  return 2 ** (Math.max(-149, Math.floor(Math.log2(Math.abs(value))) - 23) - 1);
}

/** A translated coordinate may differ only by its Float32 rounding (#130). */
function sameMeshCoordinate(relative: number, cached: number, world: number, offset: number): boolean {
  if (relative === cached) return true;
  // No translation on this axis: a deformation stays an exact comparison,
  // even when the other axis moves. Both origins are integer bbox corners.
  if (offset === 0) return false;
  // The current coordinate defines the available precision: a large old
  // coordinate must not lend its coarse quantum to new, precise geometry.
  const tolerance = float32HalfUlp(world);
  const residual = Math.abs(relative - cached);
  // A nearest-integer identity is unique only strictly inside half a pixel;
  // a large Float32 quantum cannot turn integer deformation into translation.
  return residual < 0.5 && residual <= tolerance;
}

/** Ensures the per-slot canvas backing fits the mesh at the requested ratio. */
export function resizeMeshBacking(
  view: SlotView, canvas: HTMLCanvasElement, w: number, h: number, ratio: number,
): boolean {
  // The backing store only grows, in 32-device-px steps. Setting
  // canvas.width recreates the GPU surface, and a deforming mesh changes
  // its bbox every frame — reallocating every mesh canvas per frame
  // stalled real Safari to ~3 fps while the JS split showed ~4 ms (the
  // cost lives in the compositor, invisible to in-callback timing). With
  // grow-only quantized backing, steady-state animation reallocates
  // nothing. A pixelRatio change is the one exception to grow-only: it
  // reallocates every mesh canvas anyway, so the new size comes from the
  // new need alone. Keeping the old size as a floor there would make a
  // ratio *drop* pay the reallocation and keep every oversized pixel — the
  // backing would never come back down to what that ratio needs. The CSS
  // size mirrors the whole backing so the pixel mapping stays 1:1; the mesh
  // draws into the top-left w×h logical region and the rest stays
  // transparent.
  const needW = Math.max(1, Math.round(w * ratio));
  const needH = Math.max(1, Math.round(h * ratio));
  const ratioChanged = view.meshRatio !== ratio;
  if (needW > view.canvasW || needH > view.canvasH || ratioChanged) {
    // 25% slack: at low fps the animation is sampled sparsely, so new bbox
    // maxima keep being discovered for many seconds — allocate ahead of the
    // curve instead of chasing it.
    const step = 32;
    const floorW = ratioChanged ? 0 : view.canvasW;
    const floorH = ratioChanged ? 0 : view.canvasH;
    view.canvasW = Math.ceil(Math.max(needW * 1.25, floorW) / step) * step;
    view.canvasH = Math.ceil(Math.max(needH * 1.25, floorH) / step) * step;
    // Either dimension write may already have discarded the raster when
    // sizing throws. Retry the full resize before accepting a cache hit.
    view.meshRatio = -1;
    canvas.width = view.canvasW;
    canvas.height = view.canvasH;
    const cssW = view.canvasW / ratio;
    const cssH = view.canvasH / ratio;
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;
    view.cssW = cssW;
    view.cssH = cssH;
    view.meshRatio = ratio;
    return true;
  }
  return false;
}

/** Checks cached geometry when the mesh has no other reason to re-raster. */
export function meshRasterIsDirty(
  view: SlotView, vertices: Float32Array, count: number, minX: number, minY: number, dirty: boolean,
): boolean {
  // Compare with the actual last raster, not the last frame: otherwise a
  // sequence of tolerated changes could keep moving the comparison anchor.
  // Whole-pixel translations can leave a vertex off the integer by Float32
  // rounding at a world-coordinate exponent boundary (#130). Allow at most
  // the current coordinate's half-ULP on a translated axis, strictly below
  // half a pixel. Borrowing an old, larger quantum would erase newly precise
  // deformation when moving toward zero. The one shared bbox offset keeps
  // a different integer move of one vertex a deformation, not a translate.
  if (view.meshVertices.length < count) {
    view.meshVertices = new Float64Array(count);
    dirty = true;
  }
  const rel = view.meshVertices;
  if (!dirty) {
    const offsetX = minX - view.meshOriginX;
    const offsetY = minY - view.meshOriginY;
    for (let v = 0; v < count && !dirty; v += 2) {
      dirty = !sameMeshCoordinate(vertices[v] - minX, rel[v], vertices[v], offsetX)
        || !sameMeshCoordinate(vertices[v + 1] - minY, rel[v + 1], vertices[v + 1], offsetY);
    }
  }
  return dirty;
}

/** Commits geometry and its world origin together only when rasterized. */
export function recordMeshVertices(
  view: SlotView, rel: Float64Array, vertices: Float32Array, count: number, minX: number, minY: number,
): void {
  for (let v = 0; v < count; v += 2) {
    rel[v] = vertices[v] - minX;
    rel[v + 1] = vertices[v + 1] - minY;
  }
  view.meshOriginX = minX;
  view.meshOriginY = minY;
}
