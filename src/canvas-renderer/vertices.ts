import { type FrameRun, triangleReadSource } from '../MeshGlBlitter.js';
import type { PosedClip, PosedSlot } from '../posedFrame.js';
import { drawablePage } from './page.js';

export interface VertexBatchState {
  stride: 8 | 11;
  data: Float32Array;
  readonly runs: FrameRun[];
  readonly glPages: Set<HTMLImageElement>;
}

export interface VertexBatchCounters {
  drawCalls: number;
  blendFlushes: number;
  trianglesDrawn: number;
}

/**
 * Fills `batch.data` and `batch.runs` for the WebGL frame path, reusing
 * existing `FrameRun` records and growing `batch.data` by safe doubling.
 */
export function buildFrameVertices(
  batch: VertexBatchState,
  counters: VertexBatchCounters,
  left: number,
  top: number,
  ratio: number,
  order: PosedSlot[],
  pages: ReadonlyMap<string, HTMLImageElement>,
  clips: Map<PosedClip, boolean>,
  piecesOf: (
    slot: PosedSlot,
    clips: Map<PosedClip, boolean>,
  ) => { vertices: ArrayLike<number>; uvs: ArrayLike<number>; triangles: ArrayLike<number> } | null,
  blitter: { retain(page: HTMLImageElement): void },
): void {
  let dark = false;
  for (let i = 0; i < order.length && !dark; i++) dark = order[i].dark !== undefined;
  const stride: 8 | 11 = dark ? 11 : 8;
  batch.stride = stride;
  const runs = batch.runs;
  let runCount = 0;
  let vertex = 0;
  let run: FrameRun | null = null;
  for (let i = 0; i < order.length; i++) {
    const slot = order[i];
    const page = drawablePage(pages, slot.page);
    if (!page) continue;
    const piece = piecesOf(slot, clips);
    if (!piece) continue;
    const { vertices, uvs } = piece;
    const triangles = triangleReadSource(piece.triangles);
    const count = triangles.length;
    if (count === 0) continue;
    if (!batch.glPages.has(page)) {
      blitter.retain(page);
      batch.glPages.add(page);
    }
    if (!run || run.page !== page || run.pma !== slot.pma || run.blend !== slot.blend) {
      if (run && run.blend !== slot.blend) counters.blendFlushes++;
      // Flush consumes these records synchronously. Keep only the active
      // prefix, so a shorter frame doesn't hang on to obsolete runs.
      run = runs[runCount];
      if (run) {
        run.page = page;
        run.pma = slot.pma;
        run.blend = slot.blend;
        run.first = vertex;
        run.count = 0;
      } else {
        run = { page, pma: slot.pma, blend: slot.blend, first: vertex, count: 0 };
        runs.push(run);
      }
      runCount++;
    }
    const need = (vertex + count) * stride;
    if (batch.data.length < need) {
      const grown = new Float32Array(Math.max(batch.data.length * 2, need));
      grown.set(batch.data.subarray(0, vertex * stride));
      batch.data = grown;
    }
    const data = batch.data;
    const tint = slot.tint;
    const a = tint[3];
    const r = tint[0] * a, g = tint[1] * a, b = tint[2] * a;
    const d = slot.dark;
    const dr = d ? d[0] * a : 0, dg = d ? d[1] * a : 0, db = d ? d[2] * a : 0;
    let f = vertex * stride;
    for (let t = 0; t < count; t++) {
      const vi = triangles[t] * 2;
      data[f++] = (vertices[vi] - left) * ratio;
      data[f++] = (-vertices[vi + 1] - top) * ratio;
      data[f++] = uvs[vi];
      data[f++] = uvs[vi + 1];
      data[f++] = r;
      data[f++] = g;
      data[f++] = b;
      data[f++] = a;
      if (stride === 11) {
        data[f++] = dr;
        data[f++] = dg;
        data[f++] = db;
      }
    }
    vertex += count;
    run.count += count;
    counters.trianglesDrawn += count / 3;
  }
  runs.length = runCount;
  counters.drawCalls = runCount;
}
