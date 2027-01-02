import { renderFrameOf } from './liveFrameSource.js';
import type { LiveFrame } from './liveFrame.js';
import { syncedPixelRatio } from './pixelRatio.js';
import { defaultMeshSourceRect, type MeshSourceRect } from './DomRenderer.js';
import { type FrameRun, getMeshGlBlitter, meshGlUnavailableReason, type WebGLFallbackReason } from './MeshGlBlitter.js';
import type { PosedClip, PosedFrame, PosedSlot } from './posedFrame.js';
import { countReusedClips, cutSlot } from './canvas-renderer/clips.js';
import { drawFallback } from './canvas-renderer/fallback.js';
import { appendSlots } from './canvas-renderer/signature.js';
import { fitFrameRect, reserveViewport, syncBacking, type ViewportState } from './canvas-renderer/viewport.js';
import { buildFrameVertices, type VertexBatchState } from './canvas-renderer/vertices.js';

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
  private readonly vp: ViewportState = {
    left: 0, top: 0, right: 0, bottom: 0, hasRect: false,
    backingW: 0, backingH: 0, backingRatio: -1,
  };
  private readonly batch: VertexBatchState = {
    stride: 8,
    data: new Float32Array(4096),
    runs: [],
    glPages: new Set<HTMLImageElement>(),
  };
  /** The dirty signature of the last frame drawn: its numbers, and the objects it compares by identity. */
  private sig = new Float64Array(256);
  private sigLength = -1;
  private sigRefs: unknown[] = [];
  private nextSig = new Float64Array(256);
  private nextRefs: unknown[] = [];

  /** @internal Read by canvas unit tests. */
  private get data(): Float32Array {
    return this.batch.data;
  }

  /** @internal Read by canvas unit tests. */
  private get runs(): FrameRun[] {
    return this.batch.runs;
  }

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

  /** Grows the automatic viewport to cover `box` (world units, Y up) ahead of the frames reaching it. */
  reserve(box: CanvasViewport): void {
    reserveViewport(this.vp, this.canvas, box);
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
    fitFrameRect(this.vp, this.canvas, view, order);
    if (syncBacking(this.vp, this.canvas, this.pixelRatio)) {
      this.canvasReallocCount++;
      this.sigLength = -1;
    }

    if (this.vp.backingW === 0 || this.vp.backingH === 0) {
      // A span beyond the canvas dimension range cannot seed a grow-only
      // viewport. Let the next pose establish a fresh automatic rect.
      if (!view && this.vp.backingRatio > 0 && this.vp.right > this.vp.left && this.vp.bottom > this.vp.top) this.vp.hasRect = false;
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
          canvas: this.canvas, width: this.vp.backingW, height: this.vp.backingH,
          data: this.batch.data, stride: this.batch.stride, runs: this.batch.runs,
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
    if (this.batch.glPages.size) {
      const blitter = getMeshGlBlitter();
      if (blitter) for (const page of this.batch.glPages) blitter.release(page);
      this.batch.glPages.clear();
    }
    this.sigLength = -1;
    this.batch.runs.length = this.sigRefs.length = this.nextRefs.length = 0;
  }

  // --- dirty-skip -----------------------------------------------------------

  /** Writes this frame's signature and compares it with the last one drawn; keeps it when it differs. */
  private signatureChanged(order: PosedSlot[]): boolean {
    const refs = this.nextRefs;
    refs.length = 0;
    const header = this.nextSig;
    let offset = 0;
    header[offset++] = this.meshSourceRect === 'triangle' ? 1 : 0;
    header[offset++] = this.vp.left;
    header[offset++] = this.vp.top;
    header[offset++] = this.vp.backingW;
    header[offset++] = this.vp.backingH;
    header[offset++] = this.vp.backingRatio;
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
    countReusedClips(this, order, this.pages, this.backendActive === 'canvas2d', ensureScratch(this).clips);
  }

  // --- geometry ---------------------------------------------------------------

  private readonly piecesOfBound = (
    slot: PosedSlot,
    clips: Map<PosedClip, boolean>,
  ) => this.piecesOf(slot, clips);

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
    buildFrameVertices(this.batch, this, this.vp.left, this.vp.top, this.vp.backingRatio,
      order, this.pages, ensureScratch(this).clips, this.piecesOfBound, blitter);
  }

  // --- the canvas2d fallback -----------------------------------------------

  private draw2d(order: PosedSlot[]): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const { clips, transform } = scratch.get(this)!;
    drawFallback(this, ctx, order, this.pages, this.vp.backingRatio, this.vp.left, this.vp.top, clips, transform);
  }
}
