export interface RigidGeometry {
  w: number; h: number;
  a: number; b: number; c: number; d: number;
  ulx: number; uly: number; band: number;
}

export interface MeshBounds {
  minX: number; minY: number; w: number; h: number;
}

const LOG_1_25 = Math.log(1.25);

export function rigidGeometry(
  corners: ArrayLike<number>, regionImage: { width: number; height: number }, pixelRatio: number,
  regionVertices: Float32Array, out: RigidGeometry,
) {
  for (let v = 0; v < 8; v++) {
    regionVertices[v] = corners[v];
    // CSS ignores a non-finite matrix, leaving the preceding pose visible.
    if (!Number.isFinite(regionVertices[v])) return null;
  }
  // Corner order is BL, UL, UR, BR — the runtime's, which the poser keeps:
  // the region's UVs run (u,v2), (u,v), (u2,v), (u2,v2) in that order.
  // (The br/bl/ul/ur comments inside spine-core's computeWorldVertices are
  // stale.) Flip Y for CSS (the frame is Y-up).
  const blx = regionVertices[0], bly = -regionVertices[1];
  const ulx = regionVertices[2], uly = -regionVertices[3];
  const urx = regionVertices[4], ury = -regionVertices[5];

  const w = regionImage.width;
  const h = regionImage.height;
  const a = (urx - ulx) / w;
  const b = (ury - uly) / w;
  const c = (blx - ulx) / h;
  const d = (bly - uly) / h;
  // pixelRatio is the caller's declared root scale × device ratio; no layout
  // reads here. Include the region's posed affine stretch. Round UP into
  // ×1.25 bands: at most 25% linear over-resolution, never undersampled,
  // and ordinary motion within a band reuses the same native cut raster.
  const effective = pixelRatio * Math.max(Math.hypot(a, b), Math.hypot(c, d));
  const band = effective > 0 && effective < 1 ? 1.25 ** Math.ceil(Math.log(effective) / LOG_1_25) : 1;
  out.w = w; out.h = h;
  out.a = a; out.b = b; out.c = c; out.d = d;
  out.ulx = ulx; out.uly = uly; out.band = band;
  return out;
}

export function meshGeometry(source: ArrayLike<number>, vertices: Float32Array, out: MeshBounds) {
  const count = source.length;
  // World bounds (in CSS coords: Y negated) in a single pass.
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let v = 0; v < count; v += 2) {
    vertices[v] = source[v];
    vertices[v + 1] = source[v + 1];
    const x = vertices[v];
    const y = -vertices[v + 1];
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    vertices[v + 1] = y;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const pad = 1;
  minX = Math.floor(minX) - pad;
  minY = Math.floor(minY) - pad;
  const w = Math.ceil(maxX) + pad - minX;
  const h = Math.ceil(maxY) + pad - minY;
  out.minX = minX; out.minY = minY;
  out.w = w; out.h = h;
  return out;
}
