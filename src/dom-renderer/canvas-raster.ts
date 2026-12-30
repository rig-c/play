import type { PageSource } from '../DomTexture.js';

export function defaultMeshSourceRect(userAgent: string): 'triangle' | 'page' {
  const linuxWebKit = /AppleWebKit/.test(userAgent) && /Linux|X11/.test(userAgent) &&
    !/Android|Chrome|Chromium|CriOS|Edg/.test(userAgent);
  return linuxWebKit ? 'triangle' : 'page';
}

/** How far a corner of an expanded triangle may move, in multiples of the expansion. */
const MITRE_LIMIT = 4;
const offsetCorners = new Float64Array(6);

/**
 * Moves each edge of a triangle `amount` pixels outward along its own normal
 * and returns the corners where the moved edges meet, in `offsetCorners`
 * (x0, y0, x1, y1, x2, y2). Pushing the corners away from the centroid
 * instead (what this replaced) moves an edge by `amount` times the sine of the
 * angle the corner ray makes with it, which on a long, thin triangle is a
 * small fraction of a pixel, and the antialiased clip edges of neighbouring
 * triangles leave the background showing along the shared edge (#104). A
 * corner moves `amount / cos(θ/2)` for a corner angle θ, so on a needle it
 * is held to `MITRE_LIMIT × amount`, which leaves that corner's edges short
 * of the full offset near the tip.
 */
export function offsetTriangle(
  x0: number, y0: number, x1: number, y1: number, x2: number, y2: number, amount: number,
): Float64Array {
  const out = offsetCorners;
  out[0] = x0; out[1] = y0; out[2] = x1; out[3] = y1; out[4] = x2; out[5] = y2;
  const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
  if (amount === 0 || area === 0) return out;
  // Outward unit normals of the edges 0→1, 1→2, 2→0, whichever way the triangle winds.
  const sign = area > 0 ? 1 : -1;
  let len = Math.hypot(x1 - x0, y1 - y0);
  const n0x = ((y1 - y0) / len) * sign, n0y = (-(x1 - x0) / len) * sign;
  len = Math.hypot(x2 - x1, y2 - y1);
  const n1x = ((y2 - y1) / len) * sign, n1y = (-(x2 - x1) / len) * sign;
  len = Math.hypot(x0 - x2, y0 - y2);
  const n2x = ((y0 - y2) / len) * sign, n2y = (-(x0 - x2) / len) * sign;
  offsetCorner(out, 0, n2x, n2y, n0x, n0y, amount);
  offsetCorner(out, 2, n0x, n0y, n1x, n1y, amount);
  offsetCorner(out, 4, n1x, n1y, n2x, n2y, amount);
  return out;
}

/** Moves the corner at `out[i], out[i + 1]` to where its two edges, each moved `amount` along its normal, meet. */
function offsetCorner(out: Float64Array, i: number, ax: number, ay: number, bx: number, by: number, amount: number): void {
  const k = amount / (1 + ax * bx + ay * by);
  let dx = (ax + bx) * k, dy = (ay + by) * k;
  const reach = Math.hypot(dx, dy);
  const limit = MITRE_LIMIT * amount;
  if (reach > limit) {
    dx *= limit / reach;
    dy *= limit / reach;
  }
  out[i] += dx;
  out[i + 1] += dy;
}

/** Draws one atlas triangle, including edge overdraw and optional source clipping. */
export function drawTexturedTriangle(
  ctx: CanvasRenderingContext2D, img: PageSource, expand: number, sourceRect: 'triangle' | 'page',
  x0: number, y0: number, u0: number, v0: number,
  x1: number, y1: number, u1: number, v1: number,
  x2: number, y2: number, u2: number, v2: number,
): void {
  const corners = offsetTriangle(x0, y0, x1, y1, x2, y2, expand);
  const px0 = corners[0], py0 = corners[1];
  const px1 = corners[2], py1 = corners[3];
  const px2 = corners[4], py2 = corners[5];
  ctx.beginPath();
  ctx.moveTo(px0, py0);
  ctx.lineTo(px1, py1);
  ctx.lineTo(px2, py2);
  ctx.closePath();

  // Edge vectors, in canvas space and in texture space.
  const ex1 = x1 - x0, ey1 = y1 - y0;
  const ex2 = x2 - x0, ey2 = y2 - y0;
  const eu1 = u1 - u0, ev1 = v1 - v0;
  const eu2 = u2 - u0, ev2 = v2 - v0;

  let det = eu1 * ev2 - eu2 * ev1;
  if (det === 0) return;
  det = 1 / det;

  const a = (ev2 * ex1 - ev1 * ex2) * det;
  const b = (ev2 * ey1 - ev1 * ey2) * det;
  const c = (eu1 * ex2 - eu2 * ex1) * det;
  const d = (eu1 * ey2 - eu2 * ey1) * det;
  const e = x0 - a * u0 - c * v0;
  const f = y0 - b * u0 - d * v0;

  if (sourceRect === 'page') {
    ctx.save();
    ctx.transform(a, b, c, d, e, f);
    ctx.clip();
    ctx.drawImage(img, 0, 0);
    ctx.restore();
    return;
  }

  // Texture-space bounds of the clip polygon. The triangle's own corners
  // first, then the three expansion offsets carried back through the inverse
  // of [[a, c], [b, d]] — the clip reaches exactly that far and no further.
  let minU = Math.min(u0, u1, u2);
  let maxU = Math.max(u0, u1, u2);
  let minV = Math.min(v0, v1, v2);
  let maxV = Math.max(v0, v1, v2);
  const detM = a * d - b * c;
  if (detM !== 0) {
    const im = 1 / detM;
    const ia = d * im, ic = -c * im, ib = -b * im, id = a * im;
    let gx = px0 - x0, gy = py0 - y0;
    let tu = u0 + ia * gx + ic * gy, tv = v0 + ib * gx + id * gy;
    minU = Math.min(minU, tu); maxU = Math.max(maxU, tu);
    minV = Math.min(minV, tv); maxV = Math.max(maxV, tv);
    gx = px1 - x1; gy = py1 - y1;
    tu = u1 + ia * gx + ic * gy; tv = v1 + ib * gx + id * gy;
    minU = Math.min(minU, tu); maxU = Math.max(maxU, tu);
    minV = Math.min(minV, tv); maxV = Math.max(maxV, tv);
    gx = px2 - x2; gy = py2 - y2;
    tu = u2 + ia * gx + ic * gy; tv = v2 + ib * gx + id * gy;
    minU = Math.min(minU, tu); maxU = Math.max(maxU, tu);
    minV = Math.min(minV, tv); maxV = Math.max(maxV, tv);
  }
  // One texel of bilinear support on every side, snapped outward to texel
  // boundaries, clamped to the page. Source rect and destination rect are the
  // same rect in texture space, so the affine below maps it exactly as it
  // mapped the whole page.
  const sx = Math.max(0, Math.floor(minU - 1));
  const sy = Math.max(0, Math.floor(minV - 1));
  const sw = Math.min(img.width, Math.ceil(maxU + 1)) - sx;
  const sh = Math.min(img.height, Math.ceil(maxV + 1)) - sy;
  if (!(sw > 0) || !(sh > 0)) return;

  ctx.save();
  ctx.transform(a, b, c, d, e, f);
  ctx.clip();
  ctx.drawImage(img, sx, sy, sw, sh, sx, sy, sw, sh);
  ctx.restore();
}
