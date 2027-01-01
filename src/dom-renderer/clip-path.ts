/**
 * Formats one clip-path coordinate, rounded to 1/1000 of the element's local
 * unit so that a pose which recomputes to a bit-different float does not
 * defeat the write cache.
 *
 * Why 1/1000: the local unit is an atlas unit for a rigid `<img>` (the matrix
 * denominator) and a CSS pixel for a mesh canvas, so the worst error this can
 * add on screen is half a quantum times the element's local-to-screen scale.
 * At a 50× upscale — far past anything a skeleton is posed at — that is
 * 0.025 px, an order of magnitude under one device pixel at dpr 3, while
 * still sitting three orders of magnitude above the f32 recomputation jitter
 * of coordinates that run 10²–10³ units. Shortest-round-trip number
 * formatting then keeps every coordinate at three decimals or fewer.
 */
function clipCoord(v: number): string {
  return `${clipNum(v)}px`;
}

/**
 * The same quantized number without a unit, for `path()` data — SVG path
 * coordinates are user units and a `px` suffix there is a parse error.
 */
function clipNum(v: number): number {
  return Math.round(v * 1000) / 1000;
}

/**
 * Bound past which a local coordinate is treated as degenerate rather than
 * written. Two reasons, and the second is the hard one: a near-singular
 * element matrix sends the inverse — and with it these coordinates — toward
 * infinity, and JavaScript switches to exponential notation at 1e21, which is
 * not valid CSS. The browser would then drop the whole declaration and the
 * element would render UNCLIPPED, which is the one failure mode a clip must
 * never have. A billion local units is already far outside anything a
 * skeleton poses, so nothing expressible is lost by stopping here.
 */
const CLIP_COORD_LIMIT = 1e9;

/** Converts the rounded world vertices to CSS space and reports changed coordinates. */
export function copyClipToCss(world: Float32Array, poly: Float64Array, count: number): boolean {
  let changed = false;
  for (let v = 0; v < count; v += 2) {
    const x = world[v], y = -world[v + 1]; // The frame is Y-up, CSS is Y-down.
    if (poly[v] === x && poly[v + 1] === y) continue;
    changed = true;
    poly[v] = x;
    poly[v + 1] = y;
  }
  return changed;
}

/** Returns the slot-local CSS clip, or undefined when the inverse cannot be written. */
export function localClipPath(
  poly: Float64Array, n: number, inverse: boolean,
  a: number, b: number, c: number, d: number, e: number, f: number,
  boxW: number, boxH: number,
): string | undefined {
  const det = a * d - b * c;
  // Singular: the element is collapsed onto a line or a point and draws
  // nothing, so there is no clip to express and no style write to pay for.
  if (det === 0) return;
  const inv = 1 / det;
  // An inverse clip shows what is OUTSIDE the polygon. That shape has a hole
  // in it, so it needs TWO rings — an outer one and the polygon — and
  // `polygon()` cannot carry two: it is one closed ring, and listing a box
  // and a polygon inside it just makes one self-intersecting ring whose
  // even-odd fill leaves a wedge of the seam between them (measured, on a
  // corner of spineboy's boot). `path()` takes subpaths, so an inverse clip
  // is written as two of them with the even-odd rule. The outer ring is the
  // element's own box: the element paints nothing outside it anyway, so
  // box-minus-polygon is exactly the visible part of the inverse region.
  let s = inverse
    ? `path(evenodd,'M0 0H${clipNum(boxW)}V${clipNum(boxH)}H0Z`
    : 'polygon(';
  for (let v = 0; v < n; v += 2) {
    const dx = poly[v] - e;
    const dy = poly[v + 1] - f;
    const lx = (d * dx - c * dy) * inv;
    const ly = (a * dy - b * dx) * inv;
    // Near-singular matrices blow the inverse up; see CLIP_COORD_LIMIT for
    // why an unwritable coordinate must not become a written-and-ignored one.
    if (!(Math.abs(lx) <= CLIP_COORD_LIMIT) || !(Math.abs(ly) <= CLIP_COORD_LIMIT)) return;
    if (inverse) {
      s += `${v > 0 ? 'L' : 'M'}${clipNum(lx)} ${clipNum(ly)}`;
    } else {
      s += `${v > 0 ? ',' : ''}${clipCoord(lx)} ${clipCoord(ly)}`;
    }
  }
  return inverse ? `${s}Z')` : `${s})`;
}

/** Formats a CSS-space polygon for the root, without an element transform. */
export function rootClipPath(poly: Float64Array, n: number): string {
  let s = 'polygon(';
  for (let v = 0; v < n; v += 2) {
    if (v > 0) s += ',';
    s += `${clipCoord(poly[v])} ${clipCoord(poly[v + 1])}`;
  }
  return `${s})`;
}

function side(xy: readonly number[], a: number, b: number, p: number): number {
  return (xy[b] - xy[a]) * (xy[p + 1] - xy[a + 1]) - (xy[b + 1] - xy[a + 1]) * (xy[p] - xy[a]);
}

/**
 * CSS accepts collapsed rings and fills the lobes of crossing rings. Skip
 * both before writing a root or element mask. Check proper crossings even
 * when the two lobes have unequal areas and the signed area is nonzero.
 */
export function hasSimpleFill(xy: readonly number[]): boolean {
  const n = xy.length;
  let twiceArea = 0;
  for (let a = 0; a < n; a += 2) {
    const b = (a + 2) % n;
    twiceArea += side(xy, 0, a, b);
    for (let c = a + 4; c < n; c += 2) {
      const d = (c + 2) % n;
      if (d === a) continue;
      if (side(xy, a, b, c) * side(xy, a, b, d) < 0 && side(xy, c, d, a) * side(xy, c, d, b) < 0) return false;
    }
  }
  return Number.isFinite(twiceArea) && twiceArea !== 0;
}
