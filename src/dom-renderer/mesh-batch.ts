import { straightAlphaSource, type PageSource } from '../DomTexture.js';
import type { MeshBlitJob, WebGLFallbackReason, getMeshGlBlitter } from '../MeshGlBlitter.js';
import type { PosedMesh } from '../posedFrame.js';
import type { MeshBounds } from './geometry.js';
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
  bounds: MeshBounds, jobs: MeshBlitJob[], views: SlotView[],
  raster: Raster<T>, retain: (this: T, page: HTMLImageElement) => void,
  transform: (this: T, view: SlotView, value: string) => void,
  clip: (this: T, view: SlotView, a: number, b: number, c: number, d: number,
    e: number, f: number, boxW: number, boxH: number) => void,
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
    view.meshPma !== pma ||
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

  if (view.e !== minX || view.f !== minY) {
    transform.call(state, view, `translate(${minX}px,${minY}px)`);
    view.e = minX;
    view.f = minY;
  }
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
    view.meshPma = pma;
    view.meshSequenceIndex = sequenceIndex;
    view.meshExpand = state.triangleExpand;
    view.meshSourceRect = state.meshSourceRect;
    view.meshVertexCount = count;
    view.meshBackendDrawn = state.meshBackendActive;

    if (state.meshBackendActive === 'webgl') {
      // Queued, not drawn: render() flushes the whole batch through the
      // shared GL context once the slot loop is done. `rel` is this view's
      // own signature array — nothing mutates it before the flush.
      const width = Math.min(view.canvasW, Math.ceil(w * ratio));
      const height = Math.min(view.canvasH, Math.ceil(h * ratio));
      // Lend the descriptor to the batch until flush completes. Refresh
      // every input, including a grown signature buffer and the packed rect.
      let job = view.meshJob;
      if (job) {
        view.meshJob = null;
        job.page = page;
        job.pma = pma;
        job.vertices = rel;
        job.uvs = uvs;
        job.triangles = triangles;
        job.ratio = ratio;
        job.width = width;
        job.height = height;
      } else {
        job = { canvas, page, pma, vertices: rel, uvs, triangles, ratio, width, height };
      }
      jobs.push(job);
      views.push(view);
      retain.call(state, page);
    } else {
      view.meshJob = null;
      raster.call(state, canvas, straightAlphaSource(page, pma), rel, uvs, triangles, ratio);
    }
    state.meshCount++;
    state.triangleCount += triangles.length / 3;
  }
}

export function flushBatch<T extends MeshState>(
  state: T, blitter: ReturnType<typeof getMeshGlBlitter>, jobs: MeshBlitJob[], views: SlotView[], raster: Raster<T>,
): void {
  if (!jobs.length) return;
  try {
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
  } finally {
    // Always return lent job descriptors so a thrown flush/raster does not lose reuse.
    for (let i = 0; i < jobs.length; i++) views[i].meshJob = jobs[i];
    jobs.length = 0;
    views.length = 0;
  }
}
