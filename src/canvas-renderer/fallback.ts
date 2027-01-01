import { drawTexturedTriangle, type MeshSourceRect } from '../DomRenderer.js';
import { type PageSource, straightAlphaSource } from '../DomTexture.js';
import { triangleReadSource } from '../MeshGlBlitter.js';
import type { BlendMode, PosedClip, PosedSlot } from '../posedFrame.js';
import { composedClips, cutSlot } from './clips.js';
import { drawablePage } from './page.js';

const COMPOSITE: Record<BlendMode, GlobalCompositeOperation> = {
  Normal: 'source-over',
  Additive: 'lighter',
  Multiply: 'multiply',
  Screen: 'screen',
};

interface DrawState {
  clipping: boolean;
  clipCount: number;
  clipSkipCount: number;
  meshSourceRect: MeshSourceRect;
  blendFlushes: number;
  drawCalls: number;
  trianglesDrawn: number;
}

export function drawFallback(
  state: DrawState, ctx: CanvasRenderingContext2D, order: PosedSlot[],
  pages: ReadonlyMap<string, HTMLImageElement>, ratio: number, left: number, top: number,
  clips: Map<PosedClip, boolean>, transform: Float64Array,
): void {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  // The caller saves and restores the visible context once per changed frame.
  // Start from its actual paint state; no assumptions survive between frames.
  let alpha = ctx.globalAlpha;
  let composite = ctx.globalCompositeOperation;
  transform[0] = transform[3] = 1;
  transform[1] = transform[2] = transform[4] = transform[5] = 0;
  const X = (x: number): number => (x - left) * ratio;
  const Y = (y: number): number => (-y - top) * ratio;
  let blend: BlendMode | null = null;
  for (let i = 0; i < order.length; i++) {
    const slot = order[i];
    const image = drawablePage(pages, slot.page);
    if (!image) continue;
    const opacity = Math.max(0, Math.min(1, slot.tint[3]));
    if (!Number.isFinite(opacity)) continue;
    const composed = state.clipping && slot.clip ? composedClips.get(slot) : undefined;
    const sourceSlot = composed?.source ?? slot;
    const piece = cutSlot(state, sourceSlot, clips);
    if (!piece) continue;
    const sourceVertices = sourceSlot.kind === 'region' ? sourceSlot.corners : sourceSlot.vertices;
    const cut = piece.vertices !== sourceVertices;
    const project = cut ? composed : undefined;
    const drawX = project ? (x: number) => X((x + project.shift.x - project.origin.x) * project.scale.x) : X;
    const drawY = project ? (y: number) => Y((y - project.shift.y - project.origin.y) * project.scale.y) : Y;
    const source: PageSource = straightAlphaSource(image, slot.pma);
    const uw = source === image ? image.naturalWidth : source.width;
    const uh = source === image ? image.naturalHeight : source.height;
    if (!(uw > 0 && uh > 0)) continue;
    if (slot.blend !== blend) {
      if (blend !== null) state.blendFlushes++;
      blend = slot.blend;
      if (composite !== COMPOSITE[blend]) {
        composite = COMPOSITE[blend];
        ctx.globalCompositeOperation = composite;
      }
    }
    if (alpha !== opacity) {
      alpha = opacity;
      ctx.globalAlpha = alpha;
    }
    state.drawCalls++;
    const { uvs } = piece;
    if (slot.kind === 'region' && !cut) {
      const c = slot.corners;
      drawRegion(ctx, source, transform, uvs, uw, uh,
        X(c[2]), Y(c[3]), X(c[4]), Y(c[5]), X(c[0]), Y(c[1]));
      state.trianglesDrawn += 2;
      continue;
    }
    // The shared triangle rasterizer composes its affine onto the current
    // transform and restores it. Only the first triangle after a region can
    // need a reset. Every triangle still owns its own expanded clip.
    const triangles = triangleReadSource(piece.triangles);
    if (triangles.length >= 3) setAffine(ctx, transform, 1, 0, 0, 1, 0, 0);
    const vertices = cut ? piece.vertices : slot.kind === 'region' ? slot.corners : slot.vertices;
    for (let t = 0; t + 2 < triangles.length; t += 3) {
      const i0 = triangles[t] * 2;
      const i1 = triangles[t + 1] * 2;
      const i2 = triangles[t + 2] * 2;
      const x0 = drawX(vertices[i0]), y0 = drawY(vertices[i0 + 1]);
      const x1 = drawX(vertices[i1]), y1 = drawY(vertices[i1 + 1]);
      const x2 = drawX(vertices[i2]), y2 = drawY(vertices[i2 + 1]);
      const u0 = uvs[i0] * uw, v0 = uvs[i0 + 1] * uh;
      const u1 = uvs[i1] * uw, v1 = uvs[i1 + 1] * uh;
      const u2 = uvs[i2] * uw, v2 = uvs[i2 + 1] * uh;
      if (!validArea(x0, y0, x1, y1, x2, y2) || !validArea(u0, v0, u1, v1, u2, v2)) continue;
      drawTexturedTriangle(ctx, source, 0.5, state.meshSourceRect,
        x0, y0, u0, v0, x1, y1, u1, v1, x2, y2, u2, v2);
    }
    state.trianglesDrawn += triangles.length / 3;
  }
}

function validArea(x0: number, y0: number, x1: number, y1: number, x2: number, y2: number): boolean {
  const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
  return area !== 0 && Number.isFinite(area);
}

/** Exact comparisons only, in the same coordinate system as setTransform. */
function setAffine(
  ctx: CanvasRenderingContext2D, m: Float64Array,
  a: number, b: number, c: number, d: number, e: number, f: number,
): void {
  if (m[0] === a && m[1] === b && m[2] === c && m[3] === d && m[4] === e && m[5] === f) return;
  ctx.setTransform(a, b, c, d, e, f);
  m[0] = a; m[1] = b; m[2] = c; m[3] = d; m[4] = e; m[5] = f;
}

/** Map the UL, UR and BL texel corners to their device corners (BL, UL, UR, BR). */
function drawRegion(
  ctx: CanvasRenderingContext2D, source: PageSource, transform: Float64Array,
  uvs: ArrayLike<number>, uw: number, uh: number,
  x0: number, y0: number, x1: number, y1: number, x2: number, y2: number,
): void {
  const u0 = uvs[2] * uw, v0 = uvs[3] * uh;
  const u1 = uvs[4] * uw, v1 = uvs[5] * uh;
  const u2 = uvs[0] * uw, v2 = uvs[1] * uh;
  const eu1 = u1 - u0, ev1 = v1 - v0, eu2 = u2 - u0, ev2 = v2 - v0;
  const det = eu1 * ev2 - eu2 * ev1;
  if (det === 0 || !Number.isFinite(det) || !validArea(x0, y0, x1, y1, x2, y2)) return;
  const inv = 1 / det;
  const ex1 = x1 - x0, ey1 = y1 - y0, ex2 = x2 - x0, ey2 = y2 - y0;
  const a = (ev2 * ex1 - ev1 * ex2) * inv;
  const b = (ev2 * ey1 - ev1 * ey2) * inv;
  const c = (eu1 * ex2 - eu2 * ex1) * inv;
  const d = (eu1 * ey2 - eu2 * ey1) * inv;
  const e = x0 - a * u0 - c * v0, f = y0 - b * u0 - d * v0;
  // Canvas ignores a non-finite transform, leaving the previous one active.
  if (!Number.isFinite(e) || !Number.isFinite(f)) return;
  const minU = Math.min(uvs[0], uvs[2], uvs[4], uvs[6]) * uw;
  const minV = Math.min(uvs[1], uvs[3], uvs[5], uvs[7]) * uh;
  const maxU = Math.max(uvs[0], uvs[2], uvs[4], uvs[6]) * uw;
  const maxV = Math.max(uvs[1], uvs[3], uvs[5], uvs[7]) * uh;
  const w = maxU - minU, h = maxV - minV;
  if (!(w > 0 && h > 0) || !Number.isFinite(w) || !Number.isFinite(h)) return;
  setAffine(ctx, transform, a, b, c, d, e, f);
  ctx.drawImage(source, minU, minV, w, h, minU, minV, w, h);
}
