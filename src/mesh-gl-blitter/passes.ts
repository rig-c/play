import type { BlendMode } from '../posedFrame.js';
import type { Piece } from './packing.js';
import { BLEND_FACTORS } from './programs.js';

interface Target {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
}

interface Page {
  page: HTMLImageElement;
  pma: boolean;
}

export interface PassContext {
  gl: WebGLRenderingContext;
  canvas: HTMLCanvasElement;
  stats: { passes: number; pieces: number };
  scale: WebGLUniformLocation;
  origin: WebGLUniformLocation;
  blend: { current: BlendMode | null };
  textureFor(page: HTMLImageElement, pma: boolean): WebGLTexture | null;
  placePiece(piece: Piece, width: number, height: number, bufH: number, scale: WebGLUniformLocation, origin: WebGLUniformLocation): void;
}

const blitContexts = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>();

function destination2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
  let ctx = blitContexts.get(canvas);
  if (ctx !== undefined) return ctx;
  const created = canvas.getContext('2d');
  if (created) blitContexts.set(canvas, created);
  return created;
}

export function meshPasses(
  context: PassContext & { cleared: Uint8Array }, pieces: Piece[], firsts: number[],
  jobs: (Target & Page & { triangles: ArrayLike<number> })[],
): boolean {
  const { gl } = context;
  if (context.cleared.length < jobs.length) context.cleared = new Uint8Array(jobs.length);
  else context.cleared.fill(0, 0, jobs.length);
  const cleared = context.cleared;
  const bufH = context.canvas.height;
  let boundPage: HTMLImageElement | null = null;
  let boundPma = false;
  let start = 0;
  while (start < pieces.length) {
    const pass = pieces[start].pass;
    let end = start;
    while (end < pieces.length && pieces[end].pass === pass) end++;

    for (let k = start; k < end; k++) {
      const piece = pieces[k];
      const job = jobs[piece.job];
      if (piece.tw === 0 || piece.th === 0 || job.triangles.length === 0) continue;
      if (job.page !== boundPage || job.pma !== boundPma) {
        const texture = context.textureFor(job.page, job.pma);
        if (!texture) return false;
        gl.bindTexture(gl.TEXTURE_2D, texture);
        boundPage = job.page;
        boundPma = job.pma;
      }
      context.placePiece(piece, job.width, job.height, bufH, context.scale, context.origin);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLES, firsts[piece.job], job.triangles.length);
    }

    // If the context died mid-batch the draws above were no-ops; report it
    // before blitting stale/blank rects onto the part canvases.
    if (gl.isContextLost()) return false;

    // Blit each piece onto its per-part canvas: same-task read (no
    // preserveDrawingBuffer needed), 1:1 device px (no filtering).
    for (let k = start; k < end; k++) {
      const piece = pieces[k];
      const job = jobs[piece.job];
      const ctx = destination2d(job.canvas);
      if (!ctx) continue;
      if (!cleared[piece.job]) {
        cleared[piece.job] = 1;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        // Clear the full backing: the previous raster may have been larger.
        ctx.clearRect(0, 0, job.canvas.width, job.canvas.height);
      }
      if (piece.tw > 0 && piece.th > 0 && job.triangles.length > 0) {
        ctx.drawImage(context.canvas, piece.bx, piece.by, piece.tw, piece.th, piece.tx, piece.ty, piece.tw, piece.th);
      }
    }
    context.stats.passes++;
    start = end;
  }
  context.stats.pieces = pieces.length;
  // A job that drew no piece (none on a context it could get) is still cleared.
  for (let i = 0; i < jobs.length; i++) {
    if (cleared[i]) continue;
    const ctx = destination2d(jobs[i].canvas);
    if (!ctx) continue;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, jobs[i].canvas.width, jobs[i].canvas.height);
  }
  return true;

}

export function framePasses(
  context: PassContext, pieces: Piece[], bufH: number,
  job: Target & { runs: (Page & { blend: BlendMode; first: number; count: number })[] },
): boolean {
  const { gl } = context;
  const ctx = destination2d(job.canvas);
  if (ctx) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }
  let cleared = false;
  let boundPage: HTMLImageElement | null = null;
  let boundPma = false;
  let start = 0;
  while (start < pieces.length) {
    const pass = pieces[start].pass;
    let end = start;
    while (end < pieces.length && pieces[end].pass === pass) end++;
    for (let k = start; k < end; k++) {
      const piece = pieces[k];
      if (piece.tw === 0 || piece.th === 0) continue;
      context.placePiece(piece, job.width, job.height, bufH, context.scale, context.origin);
      gl.clear(gl.COLOR_BUFFER_BIT);
      for (const run of job.runs) {
        if (run.count === 0) continue;
        if (run.page !== boundPage || run.pma !== boundPma) {
          const texture = context.textureFor(run.page, run.pma);
          if (!texture) return false;
          gl.bindTexture(gl.TEXTURE_2D, texture);
          boundPage = run.page;
          boundPma = run.pma;
        }
        if (run.blend !== context.blend.current) {
          const [src, dst] = BLEND_FACTORS[run.blend];
          context.blend.current = null;
          gl.blendFuncSeparate(src, dst, gl.ONE, dst);
          context.blend.current = run.blend;
        }
        gl.drawArrays(gl.TRIANGLES, run.first, run.count);
      }
    }
    if (gl.isContextLost()) return false;
    // Same-task read, 1:1 device px.
    if (ctx) {
      if (!cleared) {
        cleared = true;
        ctx.clearRect(0, 0, job.canvas.width, job.canvas.height);
      }
      for (let k = start; k < end; k++) {
        const piece = pieces[k];
        if (piece.tw > 0 && piece.th > 0) {
          ctx.drawImage(context.canvas, piece.bx, piece.by, piece.tw, piece.th, piece.tx, piece.ty, piece.tw, piece.th);
        }
      }
    }
    context.stats.passes++;
    start = end;
  }
  context.stats.pieces = pieces.length;
  if (ctx && !cleared) ctx.clearRect(0, 0, job.canvas.width, job.canvas.height);
  return true;
}
