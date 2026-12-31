import { straightAlphaSource, type PageSource } from '../DomTexture.js';
import type { MeshBlitJob, WebGLFallbackReason, getMeshGlBlitter } from '../MeshGlBlitter.js';
import type { PosedMesh } from '../posedFrame.js';
import type { meshGeometry } from './geometry.js';
import type { SlotView } from './slot-view.js';
import { meshRasterIsDirty, recordMeshVertices, resizeMeshBacking } from './mesh-cache.js';

interface MeshState {
  pixelRatio: number;
  triangleExpand: number;
  meshSourceRect: 'triangle' | 'page';
  meshBackendActive: 'webgl' | 'canvas2d';
  meshBackendFallbackReason: WebGLFallbackReason | null;
  canvasReallocCount: number;
  meshReuseCount: number;
  meshCount: number;
  triangleCount: number;
}

type Raster<T> = (this: T, canvas: HTMLCanvasElement, page: PageSource, vertices: Float64Array,
  uvs: ArrayLike<number>, triangles: ArrayLike<number>, ratio: number) => void;

export function drawMesh<T extends MeshState>(
  state: T, slot: PosedMesh, page: HTMLImageElement, view: SlotView, vertices: Float32Array,
  bounds: NonNullable<ReturnType<typeof meshGeometry>>, jobs: MeshBlitJob[], views: SlotView[],
  raster: Raster<T>, retain: (this: T, page: HTMLImageElement) => void,
  transform: (this: T, view: SlotView, value: string) => void,
  clip: (this: T, view: SlotView, ...matrix: number[]) => void,
): void {
  const { minX, minY, w, h } = bounds;
  const count = slot.vertices.length;
  const sequenceIndex = slot.sequence;
  // Which alpha convention the page's texels are in. The two backends consume
  // opposite ones — GL wants them premultiplied, `drawImage` wants them
  // straight — so this decides what each is handed, never what it does.
  const pma = slot.pma;

  const canvas = view.el as HTMLCanvasElement;
  const ratio = state.pixelRatio;
  const uvs = slot.uvs;
  const triangles = slot.triangles;
  let dirty =
    view.meshUvs !== uvs ||
    view.meshTriangles !== triangles ||
    view.meshPage !== page ||
    view.meshSequenceIndex !== sequenceIndex ||
    view.meshExpand !== state.triangleExpand ||
    view.meshSourceRect !== state.meshSourceRect ||
    view.meshVertexCount !== count ||
    view.meshBackendDrawn !== state.meshBackendActive;
  if (resizeMeshBacking(view, canvas, w, h, ratio)) {
    state.canvasReallocCount++;
    dirty = true;
  }

  dirty = meshRasterIsDirty(view, vertices, count, minX, minY, dirty);
  const rel = view.meshVertices;

  transform.call(state, view, `translate(${minX}px,${minY}px)`);
  // A mesh canvas is posed by a translate only, so its local frame is the
  // CSS-space polygon minus that translate. The clip never reaches the
  // raster: it is not part of the dirty signature, and a mesh whose vertices
  // held still reuses its raster under a moving clip.
  clip.call(state, view, 1, 0, 0, 1, minX, minY, view.canvasW / ratio, view.canvasH / ratio);

  if (!dirty) {
    state.meshReuseCount++;
  } else {
    recordMeshVertices(view, rel, vertices, count, minX, minY);
    view.meshUvs = uvs;
    view.meshTriangles = triangles;
    view.meshPage = page;
    view.meshSequenceIndex = sequenceIndex;
    view.meshExpand = state.triangleExpand;
    view.meshSourceRect = state.meshSourceRect;
    view.meshVertexCount = count;
    view.meshBackendDrawn = state.meshBackendActive;

    if (state.meshBackendActive === 'webgl') {
      // Queued, not drawn: render() flushes the whole batch through the
      // shared GL context once the slot loop is done. `rel` is this view's
      // own signature array — nothing mutates it before the flush.
      jobs.push({
        canvas,
        page,
        pma,
        vertices: rel,
        uvs,
        triangles,
        ratio,
        width: Math.min(view.canvasW, Math.ceil(w * ratio)),
        height: Math.min(view.canvasH, Math.ceil(h * ratio)),
      });
      views.push(view);
      retain.call(state, page);
    } else {
      raster.call(state, canvas, straightAlphaSource(page, pma), rel, uvs, triangles, ratio);
    }
    state.meshCount++;
    state.triangleCount += triangles.length / 3;
  }
}

export function flushBatch<T extends MeshState>(
  state: T, blitter: ReturnType<typeof getMeshGlBlitter>, jobs: MeshBlitJob[], views: SlotView[], raster: Raster<T>,
): void {
  if (jobs.length) {
    const reason = blitter ? blitter.flush(jobs) : state.meshBackendFallbackReason;
    if (reason !== null) {
      // Rasterize this batch on the 2d path so the frame stays complete;
      // the next render() re-selects the backend.
      state.meshBackendActive = 'canvas2d';
      state.meshBackendFallbackReason = reason;
      for (let i = 0; i < jobs.length; i++) {
        const job = jobs[i];
        views[i].meshBackendDrawn = 'canvas2d';
        raster.call(state,
          job.canvas,
          // The 2d path wants straight alpha where the upload wanted it
          // premultiplied; the derivation is cached, so this costs a lookup.
          straightAlphaSource(job.page, job.pma),
          job.vertices,
          job.uvs,
          job.triangles,
          job.ratio,
        );
      }
    }
    jobs.length = 0;
    views.length = 0;
  }
}
