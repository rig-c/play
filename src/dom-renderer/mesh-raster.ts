import type { PageSource } from '../DomTexture.js';
import { triangleReadSource } from '../mesh-gl-blitter/vertices.js';

/** The canvas2d raster path: clear the backing, map each triangle. */
export function rasterizeMesh2d<T>(
  renderer: T, drawTriangle: (this: T,
    ctx: CanvasRenderingContext2D, page: PageSource,
    x0: number, y0: number, u0: number, v0: number,
    x1: number, y1: number, u1: number, v1: number,
    x2: number, y2: number, u2: number, v2: number,
  ) => void,
  canvas: HTMLCanvasElement,
  page: PageSource,
  vertices: Float64Array,
  uvs: ArrayLike<number>,
  triangles: ArrayLike<number>,
  ratio: number,
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  // Clear the full backing: the previous frame's bbox (and so its drawn
  // region) may have been larger than today's.
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);

  // Texel addressing, shared with the GL blitter: a normalized UV maps to
  // `uv * size` in the continuous texture frame where the page spans
  // [0, size] and texel i covers [i, i+1). drawImage-under-a-transform and
  // texture2D() both read that frame, so both backends land on the same
  // source pixels. (No half-texel term: the affine below *maps* corners, it
  // does not sample — see drawTriangle.) `page` is the page image, or its
  // straight-alpha derivation on a premultiplied one; the derivation is the
  // image's own natural size, so the frame is the same either way.
  const uw = page.width;
  const uh = page.height;
  triangles = triangleReadSource(triangles);
  for (let t = 0; t < triangles.length; t += 3) {
    const i0 = triangles[t] * 2;
    const i1 = triangles[t + 1] * 2;
    const i2 = triangles[t + 2] * 2;
    drawTriangle.call(renderer,
      ctx, page,
      vertices[i0], vertices[i0 + 1], uvs[i0] * uw, uvs[i0 + 1] * uh,
      vertices[i1], vertices[i1 + 1], uvs[i1] * uw, uvs[i1 + 1] * uh,
      vertices[i2], vertices[i2 + 1], uvs[i2] * uw, uvs[i2 + 1] * uh,
    );
  }
}
