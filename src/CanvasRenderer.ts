import { renderFrameOf } from './liveFrameSource.js';
import type { LiveFrame } from './liveFrame.js';
import { syncedPixelRatio } from './pixelRatio.js';
import { clipThrough } from '@rig-c/core/core';
import { defaultMeshSourceRect, type MeshSourceRect } from './DomRenderer.js';
import { type FrameRun, getMeshGlBlitter, meshGlUnavailableReason, triangleReadSource, type WebGLFallbackReason } from './MeshGlBlitter.js';
import type { PosedClip, PosedFrame, PosedSlot } from './posedFrame.js';
import { composedClips, cutSlot } from './canvas-renderer/clips.js';
import { drawFallback } from './canvas-renderer/fallback.js';
import { appendSlots } from './canvas-renderer/signature.js';
import { drawablePage } from './canvas-renderer/page.js';

/** @internal */
export { rememberComposedClip } from './canvas-renderer/clips.js';

/** What actually drew the last frame of a `CanvasRenderer`. */
export type CanvasBackend = 'webgl' | 'canvas2d';

/** A rectangle of world space, Y up: `x`, `y` is its bottom-left corner. */
export interface CanvasViewport {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Root units added round the drawn bounds when the automatic viewport grows. */
const GROW_PAD = 16;

// Scratch belongs to one renderer; dispose clears it and a later render recreates it.
const scratch = new WeakMap<CanvasRenderer, {
  clips: Map<PosedClip, boolean>;
  transform: Float64Array;
}>();

function ensureScratch(renderer: CanvasRenderer) {
  let work = scratch.get(renderer);
  if (!work) {
    work = { clips: new Map(), transform: new Float64Array(6) };
    scratch.set(renderer, work);
  }
  return work;
}

function backingSize(span: number, ratio: number): number {
  const pixels = Math.ceil(span * ratio);
  return pixels > 0 && pixels <= 0xffffffff ? pixels : 0;
}

/**
 * Renders a posed frame (`PosedFrame`) into **one `<canvas>`** — the canvas
 * render mode, beside the DOM tier (`DomRenderer`) and with the same
 * `render(frame)` interface.
 *
 * Every slot is drawn as textured triangles straight from its atlas page — a
 * region as two triangles over its four corners and its page UVs, a mesh as its
 * own triangles — through the **shared module-level WebGL context** of the mesh
 * blitter (`MeshGlBlitter.ts`), into one rect of its offscreen buffer, and the
 * rect is copied onto this renderer's visible canvas with one `drawImage`. No
 * context is created per renderer, so any number of players draw under the
 * browser's ~16-context cap, and the page textures are shared and
 * reference-counted with every other renderer on the page.
 *
 * - **Tint** (slot × attachment × the player's colour) is a vertex colour,
 *   premultiplied by its alpha; the **dark** (two-colour) tint is a second
 *   vertex colour, carried only when some slot of the frame has one.
 * - **Blend** is batch state: a run of triangles ends wherever the page or the
 *   blend mode changes (`drawCalls`, and `blendFlushes` for the blend changes).
 *   The blends are composed inside this canvas's own rect, which starts
 *   transparent — an additive or multiply slot meets the slots under it, not
 *   the page behind the canvas.
 * - **Clipping** is the core's cut: every triangle a clip covers goes through
 *   `clipThrough` from `rig-c/core` (convex polygons by the runtime's measured
 *   rule, concave ones into convex pieces, inverse clips as the hull's
 *   outside). No stencil, no `clip-path`.
 * - **Projection**: the canvas covers a rect of the root's own coordinates
 *   (world x, world −y — the DOM tier's frame), so a world point lands at
 *   `((x − left) · pixelRatio, (−y − top) · pixelRatio)` device px. That rect
 *   is the caller's `viewport` when set, and otherwise grows to cover what the
 *   frames draw (grow-only, so steady animation reallocates nothing).
 * - **Dirty-skip**: a frame whose record equals the last one drawn — vertex
 *   arrays, tints, order, clips, pages — draws nothing (`framesReused`).
 *
 * When WebGL is unavailable or the shared context is lost, the frame is drawn
 * on the same visible canvas with canvas2d: regions by `drawImage` under their
 * affine, meshes and clipped pieces by the DOM tier's per-triangle mapping.
 * That fallback multiplies **alpha only** — RGB and dark tints are not drawn
 * there (`ctx.filter` is not available on Safari) — and it is a safety net,
 * not the measured path.
 */
export class CanvasRenderer {
  /**
   * Backing-store pixels per root CSS pixel; defaults to the device pixel
   * ratio. A root under a CSS-scaled ancestor rasters at the wrong resolution
   * until the scale is folded in — `syncPixelRatio()` measures it, as for the
   * DOM tier. The next `render` sizes the backing store to the new ratio.
   */
  pixelRatio = typeof devicePixelRatio === 'number' ? devicePixelRatio : 1;
  /** Apply the clips the frame carries (default). False draws every slot unclipped and counts the clips in `clipSkipCount`. */
  clipping = true;
  /**
   * The world rect the canvas covers. Null (default) sizes it from the frames
   * themselves: it grows to cover everything drawn and never shrinks. Set it to
   * pin the canvas to a stage box; what falls outside is not drawn.
   */
  viewport: CanvasViewport | null = null;
  /** The backend to draw with: 'webgl' (default) through the shared context, or 'canvas2d' to force the fallback. */
  backend: CanvasBackend = 'webgl';
  /** What the canvas2d fallback draws each mesh triangle from — as `DomRenderer.meshSourceRect`, with the same default. */
  meshSourceRect: MeshSourceRect = defaultMeshSourceRect();
  /** What drew the last frame (or would have, had it not been reused). */
  backendActive: CanvasBackend = 'webgl';
  /** Why the last render selected canvas2d. Null before rendering or when WebGL was selected. */
  backendFallbackReason: WebGLFallbackReason | null = null;
  /** The visible canvas — the renderer's one element in the root. */
  readonly canvas: HTMLCanvasElement;

  /** Draw calls issued last frame — one per run of one page under one blend. */
  drawCalls = 0;
  /** Of those runs, how many began because the blend mode changed. */
  blendFlushes = 0;
  /** Triangles drawn last frame, clipped pieces counted as cut. */
  trianglesDrawn = 0;
  /** 1 when the last render() found the record unchanged and drew nothing, else 0. */
  framesReused = 0;
  /** Blits onto the visible canvas last frame (0 or 1). */
  blits = 0;
  /** Visible-canvas backing reallocations last frame; settles at zero. */
  canvasReallocCount = 0;
  /** Distinct clips applied last frame. */
  clipCount = 0;
  /** Clips in the frame not applied last frame: `clipping` off, fewer than three points, or a polygon the core refuses to cut. */
  clipSkipCount = 0;

  private readonly ctx: CanvasRenderingContext2D | null;
  /** The rect in root units the canvas covers: left, top, right, bottom (Y down). Empty until the first frame. */
  private left = 0;
  private top = 0;
  private right = 0;
  private bottom = 0;
  private hasRect = false;
  private backingW = 0;
  private backingH = 0;
  private backingRatio = -1;
  private data = new Float32Array(4096);
  private readonly runs: FrameRun[] = [];
  /** Pages retained from the shared blitter, one retain each, released by dispose(). */
  private readonly glPages = new Set<HTMLImageElement>();
  /** The dirty signature of the last frame drawn: its numbers, and the objects it compares by identity. */
  private sig = new Float64Array(256);
  private sigLength = -1;
  private sigRefs: unknown[] = [];
  private nextSig = new Float64Array(256);
  private nextRefs: unknown[] = [];

  /**
   * @param root Positioned element that becomes the skeleton origin, exactly as
   *   for `DomRenderer`: the canvas is appended to it and placed in its own
   *   coordinates; layout and scaling of the root belong to the caller.
   * @param pages Page images keyed by page name — `PosedRegion.page` and
   *   `PosedMesh.page`. Read on every draw.
   */
  constructor(
    private readonly root: HTMLElement,
    private readonly pages: ReadonlyMap<string, HTMLImageElement>,
  ) {
    const canvas = document.createElement('canvas');
    canvas.style.position = 'absolute';
    canvas.style.left = '0';
    canvas.style.top = '0';
    canvas.style.transformOrigin = '0 0';
    canvas.style.pointerEvents = 'none';
    canvas.style.userSelect = 'none';
    canvas.width = 0;
    canvas.height = 0;
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    scratch.set(this, { clips: new Map(), transform: new Float64Array(6) });
    root.appendChild(canvas);
  }

  /** Grows the automatic viewport to cover `box` (world units, Y up) ahead of the frames reaching it. */
  /**
   * Measures the root's effective on-screen scale and sets `pixelRatio` to
   * `devicePixelRatio × scale`, returning the ratio now in effect — the same
   * call, the same meaning and the same deadband as `DomRenderer`'s, so code
   * written against `player.renderer` survives a `mode` change. One forced
   * layout per call (a hidden box appended to the root, read, removed), which
   * is why the renderer never calls it for you. The backing store follows on
   * the next `render`; a root that is not laid out leaves the ratio alone.
   */
  syncPixelRatio(): number {
    this.pixelRatio = syncedPixelRatio(this.root, this.pixelRatio);
    return this.pixelRatio;
  }

  reserve(box: CanvasViewport): void {
    if (!(box.width > 0 && box.height > 0)) return;
    this.growTo(box.x, -(box.y + box.height), box.x + box.width, -box.y);
  }

  /** Draws one frame. */
  render(input: PosedFrame | LiveFrame): void {
    this.drawCalls = 0;
    this.blendFlushes = 0;
    this.trianglesDrawn = 0;
    this.framesReused = 0;
    this.blits = 0;
    this.canvasReallocCount = 0;
    this.clipCount = 0;
    this.clipSkipCount = 0;
    const work = ensureScratch(this);
    const frame = renderFrameOf(input);
    const blitter = this.backend === 'webgl' ? getMeshGlBlitter() : null;
    this.backendActive = blitter ? 'webgl' : 'canvas2d';
    this.backendFallbackReason = blitter ? null
      : this.backend === 'webgl' ? meshGlUnavailableReason() : 'not-requested';
    const order = frame.order;

    // The rect: the caller's, or the grow-only cover of what this frame draws.
    const view = this.viewport;
    if (view) {
      const left = Math.floor(view.x);
      const bottom = Math.ceil(-view.y);
      this.setRect(left, view.height > 0 ? Math.floor(-(view.y + view.height)) : bottom,
        view.width > 0 ? Math.ceil(view.x + view.width) : left, bottom);
    } else {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (let i = 0; i < order.length; i++) {
        const slot = order[i];
        const v = slot.kind === 'region' ? slot.corners : slot.vertices;
        for (let k = 0; k + 1 < v.length; k += 2) {
          const x = v[k];
          const y = -v[k + 1];
          if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
      if (minX <= maxX && minY <= maxY) this.growTo(minX, minY, maxX, maxY);
    }
    this.sizeBacking();

    if (this.backingW === 0 || this.backingH === 0) {
      // A span beyond the canvas dimension range cannot seed a grow-only
      // viewport. Let the next pose establish a fresh automatic rect.
      if (!view && this.backingRatio > 0 && this.right > this.left && this.bottom > this.top) this.hasRect = false;
      return;
    }
    if (!this.signatureChanged(order)) {
      this.framesReused = 1;
      this.countClips(order);
      return;
    }

    // Both the GL blit and the fallback change the visible context.
    this.ctx?.save();
    try {
      if (blitter) {
        this.buildVertices(order, blitter);
        const reason = blitter.flushFrame({
          canvas: this.canvas, width: this.backingW, height: this.backingH,
          data: this.data, stride: this.stride, runs: this.runs,
        });
        if (reason === null) {
          this.blits = 1;
          return;
        }
        // The fallback cuts the stock geometry and counts only what it draws.
        this.backendActive = 'canvas2d';
        this.backendFallbackReason = reason;
        this.sigLength = -1;
        this.drawCalls = this.blendFlushes = this.trianglesDrawn = 0;
        this.clipCount = this.clipSkipCount = 0;
        work.clips.clear();
      }
      this.draw2d(order);
    } catch (error) {
      // A partial raster must never satisfy a retry of the same input.
      this.sigLength = -1;
      throw error;
    } finally {
      work.clips.clear();
      this.ctx?.restore();
    }
  }

  /** Removes the canvas from the root and hands the pages it uploaded back to the shared blitter. Idempotent. */
  dispose(): void {
    scratch.delete(this);
    this.canvas.remove();
    if (this.glPages.size) {
      const blitter = getMeshGlBlitter();
      if (blitter) for (const page of this.glPages) blitter.release(page);
      this.glPages.clear();
    }
    this.sigLength = -1;
    this.runs.length = this.sigRefs.length = this.nextRefs.length = 0;
  }

  // --- the rect -------------------------------------------------------------

  private growTo(minX: number, minY: number, maxX: number, maxY: number): void {
    if (!Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(maxX) || !Number.isFinite(maxY)) return;
    if (this.hasRect && minX >= this.left && minY >= this.top && maxX <= this.right && maxY <= this.bottom) return;
    if (!this.hasRect) {
      this.setRect(Math.floor(minX) - GROW_PAD, Math.floor(minY) - GROW_PAD, Math.ceil(maxX) + GROW_PAD, Math.ceil(maxY) + GROW_PAD);
      return;
    }
    // Grow with slack on the side that was outgrown, so a pose sampled sparsely
    // does not reallocate on every new extreme it finds.
    const slackX = Math.max(GROW_PAD, Math.round((this.right - this.left) / 4));
    const slackY = Math.max(GROW_PAD, Math.round((this.bottom - this.top) / 4));
    this.setRect(
      minX < this.left ? Math.floor(minX) - slackX : this.left,
      minY < this.top ? Math.floor(minY) - slackY : this.top,
      maxX > this.right ? Math.ceil(maxX) + slackX : this.right,
      maxY > this.bottom ? Math.ceil(maxY) + slackY : this.bottom,
    );
  }

  private setRect(left: number, top: number, right: number, bottom: number): void {
    if (!Number.isFinite(left) || !Number.isFinite(top) || !Number.isFinite(right) || !Number.isFinite(bottom)) {
      this.hasRect = false;
      return;
    }
    if (this.hasRect && left === this.left && top === this.top && right === this.right && bottom === this.bottom) return;
    const moved = !this.hasRect || left !== this.left || top !== this.top;
    this.left = left;
    this.top = top;
    this.right = Math.max(left, right);
    this.bottom = Math.max(top, bottom);
    this.hasRect = true;
    if (moved) this.canvas.style.transform = `translate(${left}px,${top}px)`;
  }

  /** The backing store at `rect × pixelRatio`; reallocated only when that changes. */
  private sizeBacking(): void {
    const ratio = Number.isFinite(this.pixelRatio) && this.pixelRatio > 0 ? this.pixelRatio : 0;
    const w = this.hasRect ? backingSize(this.right - this.left, ratio) : 0;
    const h = this.hasRect ? backingSize(this.bottom - this.top, ratio) : 0;
    const resizeX = w !== this.canvas.width;
    const resizeY = h !== this.canvas.height;
    if (!resizeX && !resizeY && w === this.backingW && h === this.backingH && ratio === this.backingRatio) return;
    // Either dimension write resets the whole backing and context.
    if (resizeX) this.canvas.width = w;
    if (resizeY) this.canvas.height = h;
    if (w !== this.backingW || ratio !== this.backingRatio) this.canvas.style.width = `${ratio ? w / ratio : 0}px`;
    if (h !== this.backingH || ratio !== this.backingRatio) this.canvas.style.height = `${ratio ? h / ratio : 0}px`;
    this.backingW = w;
    this.backingH = h;
    this.backingRatio = ratio;
    this.canvasReallocCount++;
    this.sigLength = -1;
  }

  // --- dirty-skip -----------------------------------------------------------

  /** Writes this frame's signature and compares it with the last one drawn; keeps it when it differs. */
  private signatureChanged(order: PosedSlot[]): boolean {
    const refs = this.nextRefs;
    refs.length = 0;
    const header = this.nextSig;
    let offset = 0;
    header[offset++] = this.meshSourceRect === 'triangle' ? 1 : 0;
    header[offset++] = this.left;
    header[offset++] = this.top;
    header[offset++] = this.backingW;
    header[offset++] = this.backingH;
    header[offset++] = this.backingRatio;
    header[offset++] = this.backendActive === 'webgl' ? 1 : 0;
    header[offset++] = this.clipping ? 1 : 0;
    header[offset++] = order.length;
    const stockClipping = this.backendActive === 'canvas2d' && this.clipping;
    const { sig, n } = appendSlots(order, this.pages, stockClipping, header, refs, offset);
    this.nextSig = sig;
    let same = n === this.sigLength && refs.length === this.sigRefs.length;
    for (let k = 0; same && k < n; k++) same = sig[k] === this.sig[k];
    for (let k = 0; same && k < refs.length; k++) same = refs[k] === this.sigRefs[k];
    if (same) return false;
    // Swap: the new signature becomes the kept one.
    this.nextSig = this.sig;
    this.sig = sig;
    this.sigLength = n;
    this.nextRefs = this.sigRefs;
    this.sigRefs = refs;
    return true;
  }

  /** The clip counters for a reused frame — what drawing it would have counted. */
  private countClips(order: PosedSlot[]): void {
    const seen = scratch.get(this)!.clips;
    try {
      for (const slot of order) {
        const source = this.backendActive === 'canvas2d' ? composedClips.get(slot)?.source : undefined;
        const clip = (source ?? slot).clip;
        if (!clip || seen.has(clip) || !drawablePage(this.pages, slot.page)) continue;
        seen.set(clip, true);
        // Include the core's Float32 check for concave pieces without cutting triangles.
        if (this.clipping && clip.polygon.length >= 6 && clip.polygon.length % 2 === 0 &&
          clip.polygon.every(Number.isFinite) && clipThrough(clip, [], [], []) !== null) this.clipCount++;
        else this.clipSkipCount++;
      }
    } finally {
      seen.clear();
    }
  }

  // --- geometry ---------------------------------------------------------------

  private stride: 8 | 11 = 8;

  /**
   * The slot's triangles in world space with their page UVs — cut by the clip
   * over it when one applies — or null when the slot draws nothing.
   */
  private piecesOf(
    slot: PosedSlot,
    clips: Map<PosedClip, boolean>,
  ): { vertices: ArrayLike<number>; uvs: ArrayLike<number>; triangles: ArrayLike<number> } | null {
    if (slot.kind === 'mesh' && !slot.clip) return slot;
    return cutSlot(this, slot, clips);
  }

  /** Fills `data` and `runs` for the GL path. */
  private buildVertices(order: PosedSlot[], blitter: { retain(page: HTMLImageElement): void }): void {
    let dark = false;
    for (let i = 0; i < order.length && !dark; i++) dark = order[i].dark !== undefined;
    const stride: 8 | 11 = dark ? 11 : 8;
    this.stride = stride;
    const runs = this.runs;
    let runCount = 0;
    const clips = scratch.get(this)!.clips;
    const ratio = this.backingRatio;
    const left = this.left;
    const top = this.top;
    let vertex = 0;
    let run: FrameRun | null = null;
    for (let i = 0; i < order.length; i++) {
      const slot = order[i];
      const page = drawablePage(this.pages, slot.page);
      if (!page) continue;
      const piece = this.piecesOf(slot, clips);
      if (!piece) continue;
      const { vertices, uvs } = piece;
      const triangles = triangleReadSource(piece.triangles);
      const count = triangles.length;
      if (count === 0) continue;
      if (!this.glPages.has(page)) {
        blitter.retain(page);
        this.glPages.add(page);
      }
      if (!run || run.page !== page || run.pma !== slot.pma || run.blend !== slot.blend) {
        if (run && run.blend !== slot.blend) this.blendFlushes++;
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
      if (this.data.length < need) {
        const grown = new Float32Array(1 << Math.ceil(Math.log2(need)));
        grown.set(this.data.subarray(0, vertex * stride));
        this.data = grown;
      }
      const data = this.data;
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
      this.trianglesDrawn += count / 3;
    }
    runs.length = runCount;
    this.drawCalls = runCount;
  }

  // --- the canvas2d fallback -----------------------------------------------

  private draw2d(order: PosedSlot[]): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const { clips, transform } = scratch.get(this)!;
    drawFallback(this, ctx, order, this.pages, this.backingRatio, this.left, this.top, clips, transform);
  }
}
