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
): void {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  const clips = new Map<PosedClip, boolean>();
  const X = (x: number): number => (x - left) * ratio;
  const Y = (y: number): number => (-y - top) * ratio;
  let blend: BlendMode | null = null;
  for (let i = 0; i < order.length; i++) {
    const slot = order[i];
    const image = drawablePage(pages, slot.page);
    if (!image) continue;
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
    const uw = source.width;
    const uh = source.height;
    if (slot.blend !== blend) {
      if (blend !== null) state.blendFlushes++;
      blend = slot.blend;
      ctx.globalCompositeOperation = COMPOSITE[blend];
    }
    ctx.globalAlpha = Math.max(0, Math.min(1, slot.tint[3]));
    state.drawCalls++;
    const { uvs } = piece;
    const triangles = triangleReadSource(piece.triangles);
    if (slot.kind === 'region' && !cut) {
      // A whole quad: its page sub-rect under the affine that sends the UL,
      // UR and BL texel corners to their device corners (BL, UL, UR, BR).
      const c = slot.corners;
      const sx0 = uvs[2] * uw, sy0 = uvs[3] * uh; // UL
      const sx1 = uvs[4] * uw, sy1 = uvs[5] * uh; // UR
      const sx2 = uvs[0] * uw, sy2 = uvs[1] * uh; // BL
      const m = affine(sx0, sy0, sx1, sy1, sx2, sy2, X(c[2]), Y(c[3]), X(c[4]), Y(c[5]), X(c[0]), Y(c[1]));
      if (m) {
        const minU = Math.min(uvs[0], uvs[2], uvs[4], uvs[6]) * uw;
        const minV = Math.min(uvs[1], uvs[3], uvs[5], uvs[7]) * uh;
        const maxU = Math.max(uvs[0], uvs[2], uvs[4], uvs[6]) * uw;
        const maxV = Math.max(uvs[1], uvs[3], uvs[5], uvs[7]) * uh;
        ctx.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);
        if (maxU > minU && maxV > minV) ctx.drawImage(source, minU, minV, maxU - minU, maxV - minV, minU, minV, maxU - minU, maxV - minV);
        ctx.setTransform(1, 0, 0, 1, 0, 0);
      }
      state.trianglesDrawn += 2;
      continue;
    }
    const vertices = cut ? piece.vertices : slot.kind === 'region' ? slot.corners : slot.vertices;
    for (let t = 0; t + 2 < triangles.length; t += 3) {
      const i0 = triangles[t] * 2;
      const i1 = triangles[t + 1] * 2;
      const i2 = triangles[t + 2] * 2;
      drawTexturedTriangle(
        ctx, source, 0.5, state.meshSourceRect,
        drawX(vertices[i0]), drawY(vertices[i0 + 1]), uvs[i0] * uw, uvs[i0 + 1] * uh,
        drawX(vertices[i1]), drawY(vertices[i1 + 1]), uvs[i1] * uw, uvs[i1 + 1] * uh,
        drawX(vertices[i2]), drawY(vertices[i2 + 1]), uvs[i2] * uw, uvs[i2 + 1] * uh,
      );
    }
    state.trianglesDrawn += triangles.length / 3;
  }
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
}

/** The affine sending three source points to three destination points, as canvas `setTransform` arguments; null when degenerate. */
function affine(
  u0: number, v0: number, u1: number, v1: number, u2: number, v2: number,
  x0: number, y0: number, x1: number, y1: number, x2: number, y2: number,
): [number, number, number, number, number, number] | null {
  const eu1 = u1 - u0, ev1 = v1 - v0, eu2 = u2 - u0, ev2 = v2 - v0;
  const det = eu1 * ev2 - eu2 * ev1;
  if (det === 0) return null;
  const inv = 1 / det;
  const ex1 = x1 - x0, ey1 = y1 - y0, ex2 = x2 - x0, ey2 = y2 - y0;
  const a = (ev2 * ex1 - ev1 * ex2) * inv;
  const b = (ev2 * ey1 - ev1 * ey2) * inv;
  const c = (eu1 * ex2 - eu2 * ex1) * inv;
  const d = (eu1 * ey2 - eu2 * ey1) * inv;
  return [a, b, c, d, x0 - a * u0 - c * v0, y0 - b * u0 - d * v0];
}
