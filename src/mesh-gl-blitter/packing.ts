/** Gap between packed rects; blits are 1:1 unfiltered, so 1px is plenty. */
export const GUTTER = 1;

/**
 * One rect of the offscreen buffer in one pass: a whole job, or one tile of
 * it. `tx`, `ty`, `tw`, `th` are the tile in the job's own device px (the
 * whole job for an untiled one), and `bx`, `by` its top-left in the buffer.
 */
export interface Piece {
  job: number;
  tx: number;
  ty: number;
  tw: number;
  th: number;
  bx: number;
  by: number;
  pass: number;
}

/**
 * The buffer phase every piece is placed at: its top-left corner sits at
 * GUTTER modulo ALIGN in both axes, and the buffer's sides are multiples of
 * it, so a job's raster lands on the same phase of the window wherever it is
 * packed and whichever tile of it is drawn. Some rasterizers are invariant
 * under a translation of the window only by whole raster tiles. Measured on
 * one mesh job at pixel ratio 1.75, the buffer's height shifted and nothing
 * else: headless WebKit on macOS (Apple GPU) drew 7–14 pixels one level off
 * at shifts of 1, 2, 3, 4, 7, 8, 15, 16, 31 and 48 px, and identically at 32,
 * 64, 96, 128, 256 and 512; SwiftShader drew identically at every shift.
 * The phase makes macOS WebKit's dom mode exact across tilings; it does not
 * do that for WebKit on Linux, which differs on it too (tests/zoom-buffer.spec.ts
 * says where identity is held). It is kept because it costs nothing else.
 */
export const ALIGN = 32;

/** The smallest position at or after `v` on the piece phase (GUTTER modulo ALIGN). */
function onPhase(v: number): number {
  return v + ((((GUTTER - v) % ALIGN) + ALIGN) % ALIGN);
}

/**
 * Shelf-packs pieces, tallest first, into a `bufW`-wide buffer, starting a
 * new pass when a piece would cross `bufH`. Every piece must fit the buffer
 * with its gutter. Sets each piece's position and pass, and returns the
 * height the packing needs (the last pass's, when there are several).
 */
export function shelfPack(pieces: Piece[], bufW: number, bufH: number, order: Piece[] = []): number {
  // Array.prototype.sort is stable, so equal heights keep job and tile order.
  order.length = pieces.length;
  for (let i = 0; i < pieces.length; i++) order[i] = pieces[i];
  if (order.length > 1) order.sort(tallestFirst);
  let pass = 0;
  let shelfX = GUTTER;
  let shelfY = GUTTER;
  let shelfH = 0;
  let height = GUTTER;
  for (const piece of order) {
    if (shelfX + piece.tw + GUTTER > bufW) {
      shelfY = onPhase(shelfY + shelfH + GUTTER);
      shelfX = GUTTER;
      shelfH = 0;
    }
    if (shelfY + piece.th + GUTTER > bufH) {
      pass++;
      shelfX = GUTTER;
      shelfY = GUTTER;
      shelfH = 0;
      height = GUTTER;
    }
    piece.bx = shelfX;
    piece.by = shelfY;
    piece.pass = pass;
    shelfX = onPhase(shelfX + piece.tw + GUTTER);
    if (piece.th > shelfH) shelfH = piece.th;
    if (shelfY + piece.th + GUTTER > height) height = shelfY + piece.th + GUTTER;
  }
  return height;
}

function tallestFirst(a: Piece, b: Piece): number {
  return b.th - a.th;
}

// An infinite side would leave the window loops below running forever.
// Zero is a valid empty raster: the caller still clears the destination.
export function validExtent(width: number, height: number): boolean {
  return Number.isInteger(width) && width >= 0 && width <= 0xffffffff
    && Number.isInteger(height) && height >= 0 && height <= 0xffffffff;
}

export function plan(
  rects: ArrayLike<{ width: number; height: number }>, bufW: number, bufH: number,
  max: number, tiling: boolean, stats: { tiledJobs: number },
): Piece[] | null {
  const tileW = Math.floor((bufW - GUTTER * 2) / ALIGN) * ALIGN;
  const tileH = Math.floor((bufH - GUTTER * 2) / ALIGN) * ALIGN;
  const pieces: Piece[] = [];
  for (let i = 0; i < rects.length; i++) {
    const { width, height } = rects[i];
    if (width + GUTTER * 2 <= bufW && height + GUTTER * 2 <= bufH && width <= max && height <= max) {
      pieces.push({ job: i, tx: 0, ty: 0, tw: width, th: height, bx: 0, by: 0, pass: 0 });
      continue;
    }
    if (!tiling || tileW <= 0 || tileH <= 0) return null;
    stats.tiledJobs++;
    for (let wy = 0; wy < height; wy += max) {
      const wh = Math.min(max, height - wy);
      for (let wx = 0; wx < width; wx += max) {
        const ww = Math.min(max, width - wx);
        for (let ty = wy; ty < wy + wh; ty += tileH) {
          for (let tx = wx; tx < wx + ww; tx += tileW) {
            pieces.push({ job: i, tx, ty, tw: Math.min(tileW, wx + ww - tx), th: Math.min(tileH, wy + wh - ty), bx: 0, by: 0, pass: 0 });
          }
        }
      }
    }
  }
  shelfPack(pieces, bufW, bufH);
  // Stable: a pass keeps the packing's tallest-first order.
  return pieces.sort((a, b) => a.pass - b.pass);
}

/** The two pairs are program state. Packing and buffer size only affect the viewport and scissor. */
export class WindowUniforms {
  width = -1;
  height = -1;
  x = -1;
  y = -1;
}

export function placePiece(
  gl: WebGLRenderingContext, maxSize: number, piece: Piece, width: number, height: number, bufH: number,
  scale: WebGLUniformLocation, origin: WebGLUniformLocation, uniforms: WindowUniforms,
): void {
  const wx = piece.tx - (piece.tx % maxSize);
  const wy = piece.ty - (piece.ty % maxSize);
  const ww = Math.min(maxSize, width - wx);
  const wh = Math.min(maxSize, height - wy);
  // The job's top-left corner in buffer px: off the buffer for a tile past its first.
  const left = piece.bx - piece.tx;
  const top = piece.by - piece.ty;
  gl.viewport(left + wx, bufH - (top + wy) - wh, ww, wh);
  // Invalidate before each write so an exception cannot leave a stale hit.
  if (uniforms.width !== ww || uniforms.height !== wh) {
    uniforms.width = -1;
    gl.uniform2f(scale, ww === 0 ? 0 : 2 / ww, wh === 0 ? 0 : 2 / wh);
    uniforms.width = ww;
    uniforms.height = wh;
  }
  if (uniforms.x !== wx || uniforms.y !== wy) {
    uniforms.x = -1;
    gl.uniform2f(origin, wx, wy);
    uniforms.x = wx;
    uniforms.y = wy;
  }
  gl.scissor(piece.bx, bufH - piece.by - piece.th, piece.tw, piece.th);
}
