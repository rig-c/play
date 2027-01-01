import { drawSlots } from './dom-renderer/draw-slots.js';
import { retainPage, releasePages } from './dom-renderer/page-lease.js';
import { drawablePage } from './canvas-renderer/page.js';
import { validTopology, fitsBacking } from './dom-renderer/mesh-input.js';
import { meshGeometry, rigidGeometry } from './dom-renderer/geometry.js';
import { rasterizeMesh2d } from './dom-renderer/mesh-raster.js';
import { renderFrameOf } from './liveFrameSource.js';
import type { LiveFrame } from './liveFrame.js';
import { syncedPixelRatio } from './pixelRatio.js';
import { type AtlasRegion, drawAtlasRegion, type PageSource, type RegionImage } from './DomTexture.js';
import { getMeshGlBlitter, meshGlUnavailableReason, type MeshBlitJob, type WebGLFallbackReason } from './MeshGlBlitter.js';
import type { PosedClip, PosedFrame, PosedMesh, PosedRegion, PosedSlot } from './posedFrame.js';
import { defaultMeshSourceRect as canvasSourceRect, drawTexturedTriangle as rasterizeTriangle, offsetTriangle as expandTriangle } from './dom-renderer/canvas-raster.js';
import { copyClipToCss, localClipPath, rootClipPath } from './dom-renderer/clip-path.js';
import { acceptClip, resetCounts, wholeClip } from './dom-renderer/frame.js';
import { drawMesh, flushBatch } from './dom-renderer/mesh-batch.js';
import { appendTintDefs, appendTintMatrix, applySlotStyle, pagePixelsChanged, slotView, type SlotKind, type SlotView } from './dom-renderer/slot-view.js';

/** Rasterizer used for the mesh (deform) tier. */
export type MeshBackend = 'canvas2d' | 'webgl';

/**
 * What a canvas2d mesh triangle is drawn from: `'triangle'`, a source sub-rect
 * of the page covering the triangle's clip, or `'page'`, the whole page. Both
 * draw the same picture under the same clip; they differ in cost by engine.
 */
export type MeshSourceRect = 'triangle' | 'page';

/**
 * The source rect an engine draws a canvas2d mesh triangle from, by default.
 * Linux WebKit garbles a whole-page `drawImage` under steep per-triangle
 * affines, so it gets the sub-rect. macOS Safari ran the sub-rect 12–15% slower
 * than the whole page, in two alternated passes, and a whole-page source rect
 * through the 9-argument call ran as fast as the whole page, so the cost is the
 * small rect (#25). Every other engine therefore gets the page, which is what
 * they all drew before #19; Chromium and Firefox were not timed either way. The test is a user-agent test: Linux, AppleWebKit, and not a Chromium.
 *
 * @internal Exported for the tests; not part of the package API.
 */
export function defaultMeshSourceRect(userAgent: string = typeof navigator === 'object' ? navigator.userAgent : ''): MeshSourceRect {
  return canvasSourceRect(userAgent);
}

/** @internal Geometry test entry. See canvas-raster for the offset rule. */
export function offsetTriangle(
  x0: number, y0: number, x1: number, y1: number, x2: number, y2: number, amount: number,
): Float64Array {
  return expandTriangle(x0, y0, x1, y1, x2, y2, amount);
}

/**
 * Renders a posed frame (`PosedFrame`) as DOM, split by slot kind:
 *
 * - Region slots (rigid parts) become one absolutely-positioned <img>
 *   posed with a single CSS matrix() write per frame — exact, since bone
 *   transforms are affine.
 * - Mesh slots (deform parts) each get a small per-part <canvas> sized
 *   to the mesh's world bounding box, redrawn per frame — either with the
 *   standard per-triangle clip+transform+drawImage mapping (default), or via
 *   a shared offscreen WebGL canvas that rect-blits into the same per-part
 *   canvases (meshBackend = 'webgl'). Frames where the canvas-space vertices
 *   are unchanged reuse the previous raster on both backends.
 *
 * Both element kinds share one stacking context, so draw order interleaves
 * freely via z-index (rear hair canvas < torso img < front hair canvas).
 * The RGB tint the frame carries (slot × attachment × the player's colour) is
 * applied per element with an SVG feColorMatrix reference filter — exact
 * channel multiply, works the same on <img> and <canvas>. Dark (two-color)
 * tint is not expressible that way and is unsupported. A clip the frame
 * carries becomes a CSS clip-path per element, in that element's own local
 * frame (see `clipping`) — which slots a clip covers is decided by the poser's
 * adapter (`frameOf`), not here.
 *
 * Coordinate mapping: the frame is world space, Y-up; CSS is Y-down — world Y
 * is negated. The poser computes everything (bones, constraints, physics,
 * deformed vertices) on the CPU; this class only draws.
 */
export class DomRenderer {
  /**
   * Apply the clips the frame carries (default). Each element drawn inside a
   * clip gets a CSS `clip-path` in its own local frame — an element-level
   * feature, so both mesh backends see exactly the same thing and neither
   * raster path knows clipping exists.
   *
   * Which slots a clip covers is the frame's, decided by the adapter on the
   * runtime's semantics (`clipCover` in posedFrame.ts: one clip in force at a
   * time, a second one met while one is in force ignored, a clip covering the
   * slots after its own through its end slot inclusive, an end slot that is
   * the clip's own slot — or one already passed — never ending it). A clip
   * that covers every slot of the frame is the whole-skeleton clip, and it
   * takes a fast path: one `clip-path` on the root instead of one per element.
   * The root is the caller's element, so its inline `clip-path` is borrowed —
   * saved on the first write and restored when the clip stops covering the
   * frame, when `clipping` goes false, and by `dispose()`.
   *
   * False restores the pre-0.6 behaviour: clips are counted in clipSkipCount
   * and nothing is clipped, with any clip-path this renderer wrote removed.
   */
  clipping = true;
  /** Clips applied last frame — distinct clip polygons over the drawn slots. */
  clipCount = 0;
  /** Atlas rigid canvases rasterized in the last frame; never includes meshes. */
  rigidRasterCount = 0;
  /**
   * Clips in the frame NOT applied last frame: `clipping` is false, or the
   * polygon has fewer than three points. A clip the runtime itself ignores (a
   * second one met while one is in force, one on an inactive bone) never
   * reaches the frame, so it is not counted here.
   */
  clipSkipCount = 0;
  /**
   * `clip-path` style writes performed last frame, across slot elements and
   * the root, clears included. A static polygon over static elements settles
   * at zero: every clip-path is cached per element exactly as `transform` is.
   */
  clipWriteCount = 0;
  /** Mesh canvases rasterized last frame. */
  meshCount = 0;
  /** Mesh canvases that reused their previous raster last frame. */
  meshReuseCount = 0;
  /**
   * Mesh canvas backing stores (re)allocated last frame. Should drop to zero
   * once an animation reaches its steady state; a persistent nonzero value
   * means GPU surfaces are being recreated per frame (a Safari killer).
   */
  canvasReallocCount = 0;
  /** Triangles rasterized last frame. */
  triangleCount = 0;
  /**
   * How far (canvas px) each edge of a triangle's clip polygon is moved
   * outward along its normal. Closes the antialiased-clip cracks between
   * adjacent triangles, through which the background shows (#104); set to 0
   * to see them.
   */
  triangleExpand = 0.5;
  /**
   * What the canvas2d mesh backend draws each triangle from (`MeshSourceRect`):
   * by default the sub-rect on Linux WebKit and the whole page elsewhere.
   * Re-rasters every mesh once when changed.
   */
  meshSourceRect: MeshSourceRect = defaultMeshSourceRect();
  /**
   * Mesh-canvas backing-store pixels per CSS pixel. Defaults to the device
   * pixel ratio. If the caller scales the root element, fold that scale in
   * (e.g. devicePixelRatio * rootScale) so the raster matches the on-screen
   * resolution instead of over- or under-sampling — syncPixelRatio() measures
   * that scale and folds it in for you.
   */
  pixelRatio = typeof devicePixelRatio === 'number' ? devicePixelRatio : 1;
  /**
   * Rasterizer for the mesh (deform) tier. 'canvas2d' maps each triangle
   * with clip+transform+drawImage directly on the per-part canvas. 'webgl'
   * (default) rasterizes every dirty mesh into one shared offscreen WebGL
   * canvas and rect-blits each mesh back onto its per-part canvas — the DOM
   * structure and all element-level behavior (z-index interleave, tint
   * filter, mix-blend-mode, dirty-skip) are identical, only the raster step
   * changes. Motivation: Safari antialiases canvas2d clip paths, so the
   * per-triangle clip mapping pays a per-triangle AA-mask cost in the GPU
   * process that rAF-limits heavy scenes; GL rasterizes shared edges
   * seamlessly (no clip, no crack overdraw) and the blit is an unclipped
   * rect copy. Falls back to 'canvas2d' when WebGL is unavailable or the
   * shared context is lost — see meshBackendActive. The default since 1.9
   * (#109); before it, 'canvas2d'. Set 'canvas2d' to keep the 2d raster.
   */
  meshBackend: MeshBackend = 'webgl';
  /** Backend that actually rasterized the mesh tier during the last render(). */
  meshBackendActive: MeshBackend = 'webgl';
  /** Why the last render selected canvas2d for meshes. Null before rendering or when WebGL was selected. */
  meshBackendFallbackReason: WebGLFallbackReason | null = null;

  private readonly views = new Map<string, SlotView>();
  /** Counts render() calls: the stamp a view drawn this frame carries (`SlotView.drawnIn`). */
  private frameNumber = 0;
  private readonly pendingJobs: MeshBlitJob[] = [];
  private readonly pendingViews: SlotView[] = [];
  /**
   * Atlas page images this renderer has retained from the shared blitter,
   * one retain each. Allocated on the first webgl mesh job, so a renderer
   * that never leaves canvas2d holds nothing and gives nothing back.
   */
  private glPages: Set<HTMLImageElement> | null = null;
  /**
   * World vertices copied out of the frame. Float32, as the rigid and mesh
   * paths have always read them: the raster, the dirty signature and the
   * clip-path quantization below are calibrated on single-precision
   * coordinates, and the frame's doubles are rounded here once rather than
   * changing what those paths see.
   */
  private scratchVertices = new Float32Array(256);
  /** @internal Consumed synchronously before the next slot. */
  private readonly rigidScratch = { w: 0, h: 0, a: 0, b: 0, c: 0, d: 0, ulx: 0, uly: 0, band: 0 };
  /** @internal Only the view's signature buffer survives into a queued job. */
  private readonly boundsScratch = { minX: 0, minY: 0, w: 0, h: 0 };
  private tintDefs: SVGSVGElement | null = null;
  /** The clip whose polygon is loaded in `clipPolygon`, if any. */
  private clipActive: PosedClip | null = null;
  /** The clips counted so far this frame, applied or skipped — one count each. */
  private readonly clipsSeen = new Map<PosedClip, boolean>();
  private clipInverse = false;
  /** True while the active clip is served by one clip-path on the root. */
  private clipOnRoot = false;
  /** The active clip polygon in CSS space (Y already negated), flat x,y. */
  private clipPolygon = new Float64Array(0);
  private clipPolygonLength = 0;
  /** @internal Tracks the copied coordinates, length and inverse flag across borrowed frames. */
  private clipRevision = 0;
  /** @internal */
  private rootClipRevision = -1;
  /**
   * The root's inline `clip-path` before this renderer borrowed it; null means
   * not borrowed. The root belongs to the caller, so the fast path gives back
   * exactly the string it found.
   */
  private rootClipSaved: string | null = null;
  /** @internal Inline priority belongs to the caller along with the value. */
  private rootClipSavedPriority = '';
  /** Last clip-path string written to the root, to skip no-op style writes. */
  private rootClipWritten = '';

  /**
   * @param root Positioned element (e.g. position:absolute) that becomes the
   *   skeleton origin. The renderer only appends slot elements to it — layout
   *   and scaling of the root belong to the caller.
   * @param regionImages Unpacked per-region bitmaps (for the rigid tier),
   *   keyed by region name — `PosedRegion.region`.
   * @param atlasRegions Optional page-backed rigid sources, from createAtlasRegions
   *   or ModelAssets.atlasRegions. A matching entry takes precedence over regionImages.
   * @param pages Page images (for the mesh tier), keyed by page name —
   *   `PosedMesh.page`. Read on every mesh draw, so a caller may fill it after
   *   construction.
   */
  constructor(
    private readonly root: HTMLElement,
    private readonly regionImages: ReadonlyMap<string, RegionImage>,
    private readonly pages: ReadonlyMap<string, HTMLImageElement> = new Map(),
    private readonly atlasRegions: ReadonlyMap<string, AtlasRegion> = new Map(),
  ) {}

  /**
   * Backing-store pixels currently allocated across the mesh canvases
   * (Σ width × height). Computed on demand from the views — nothing is
   * tracked per frame — so reading it is cheap but not free; the demo reads it
   * with the other counters, twice a second.
   *
   * This is the quantity `pixelRatio` moves quadratically, and the one that
   * makes an oversampling stage visible before the frame rate does: a root
   * scaled down by CSS without that scale folded into `pixelRatio` holds
   * 1/scale² of the backing it needs. Hidden slots are included — their
   * canvases keep their allocation.
   */
  get meshBackingPixels(): number {
    let total = 0;
    for (const view of this.views.values()) {
      if (view.kind === 'canvas') total += view.canvasW * view.canvasH;
    }
    return total;
  }

  /**
   * Re-derives `pixelRatio` from the root's effective on-screen scale, so the
   * mesh tier rasters at the resolution the screen actually shows.
   *
   * Mesh canvases are sized in the root's own coordinates, and a CSS transform
   * anywhere above the root — the natural way to build a pan/zoom stage is
   * `transform: scale(zoom)` on an ancestor — rescales them on screen without
   * the renderer seeing it. At zoom z the raster is then oversampled by 1/z per
   * axis, 1/z² in backing pixels: GPU memory and fill rate, not correctness.
   * This folds the measured scale in, `devicePixelRatio × scale`.
   *
   * One layout read per call. The root itself is usually 0×0 (slot elements are
   * absolutely positioned and posed by transforms), so there is no box to
   * measure: a hidden 100×100 px child is appended, measured once with
   * getBoundingClientRect(), and removed again — nothing of it is left behind.
   * It cannot disturb the slot elements either: they interleave by z-index,
   * which applyCommon() writes explicitly on every visible one, so DOM order is
   * not what orders them; and the probe is `visibility: hidden` and gone before
   * anything can paint.
   *
   * The scale is the larger axis of the measured box. An ancestor rotation
   * inflates that axis-aligned box, so the ratio errs high — the safe side:
   * oversampling costs pixels, undersampling costs picture.
   *
   * A move smaller than 0.1% (see PIXEL_RATIO_DEADBAND) changes nothing, and a
   * root that is not laid out (a `display: none` ancestor — the probe measures
   * 0) changes nothing either. Both matter because writing `pixelRatio`
   * reallocates every mesh canvas on the next frame.
   *
   * The renderer never calls this itself. It is a forced synchronous layout,
   * which has no business in a render path — and there is no per-frame layout
   * read anywhere in this class. Call it when a zoom or a layout settles: after
   * a wheel/pinch gesture ends, on a debounced resize, not during the drag.
   *
   * @returns the pixel ratio now in effect (the current one if nothing moved).
   */
  syncPixelRatio(): number {
    this.pixelRatio = syncedPixelRatio(this.root, this.pixelRatio);
    return this.pixelRatio;
  }

  /**
   * Draws one frame. Slots the frame does not carry — no attachment, a
   * clipping attachment, an inactive bone, a kind the DOM tier does not draw —
   * are hidden, their elements kept for when they draw again.
   */
  render(input: PosedFrame | LiveFrame): void {
    const frame = renderFrameOf(input);
    resetCounts(this);
    this.clipActive = null;
    this.clipOnRoot = false;
    if (this.clipsSeen.size) this.clipsSeen.clear();
    const stamp = ++this.frameNumber;
    const blitter = this.meshBackend === 'webgl' ? getMeshGlBlitter() : null;
    this.meshBackendActive = blitter ? 'webgl' : 'canvas2d';
    this.meshBackendFallbackReason = blitter ? null
      : this.meshBackend === 'webgl' ? meshGlUnavailableReason() : 'not-requested';
    const order = frame.order;

    try {
      const first = wholeClip(order, this.clipping);
      if (first) {
        this.useClip(first);
        if (this.clipActive) {
          this.clipOnRoot = true;
          if (this.rootClipSaved === null || this.rootClipRevision !== this.clipRevision) {
            this.writeRootClip(this.rootClipPath());
            this.rootClipRevision = this.clipRevision;
          }
        }
      }

      drawSlots(this, order, stamp, this.views, this.clipOnRoot ? null : this.useClip,
        this.renderRegion, this.renderMesh, this.hide);
      // Only a clip that covered the whole frame keeps the root's style.
      if (!this.clipOnRoot) this.releaseRootClip();
      flushBatch(this, blitter, this.pendingJobs, this.pendingViews, this.rasterizeMesh2d);
    } catch (error) {
      // A raster can fail after recording its signature, even before the
      // first job is queued. Never reuse a partial canvas or replay a batch.
      this.pendingJobs.length = this.pendingViews.length = 0;
      for (const view of this.views.values()) {
        if (view.kind === 'canvas') view.meshBackendDrawn = '';
      }
      this.releaseRootClip();
      throw error;
    }
  }

  /**
   * Removes every element this renderer added to the root (slot elements and
   * the tint filter defs), restores the root's own inline `clip-path` if the
   * whole-skeleton clip path borrowed it, and hands the atlas pages it
   * uploaded back to the shared GL blitter — the one resource here that outlives the instance, so
   * the one that has to be given back explicitly (GPU memory, and no garbage
   * collector feels pressure from it). The pages are reference-counted there:
   * a page another live renderer still draws stays uploaded, and the texture
   * is deleted only when the last user of it is disposed.
   *
   * The region bitmaps are deliberately untouched: the map is the caller's,
   * and one map is normally shared by many renderers (disposing one instance
   * must not blind the others). Free the unpacked blob URLs with
   * revokeRegions() once no renderer needs them.
   *
   * Idempotent: the retained-page ledger is cleared here, so a second call
   * releases nothing a second time.
   */
  dispose(): void {
    // The root is the caller's element and outlives this renderer, so the
    // borrowed inline clip-path goes back before the slot elements go.
    this.releaseRootClip();
    for (const view of this.views.values()) view.el.remove();
    this.views.clear();
    this.pendingJobs.length = this.pendingViews.length = 0;
    this.clipActive = null;
    this.clipsSeen.clear();
    this.tintDefs?.remove();
    this.tintDefs = null;
    releasePages(this.glPages);
    this.glPages = null;
  }

  // --- rigid tier -----------------------------------------------------------

  private renderRegion(slot: PosedRegion): SlotView | null {
    const atlas = this.atlasRegions.get(slot.region);
    const image = atlas ? undefined : this.regionImages.get(slot.region);
    const regionImage = atlas?.region ?? image;
    const source = atlas ?? image?.url;
    if (!source || !regionImage ||
        !(regionImage.width > 0 && Number.isFinite(regionImage.width)) ||
        !(regionImage.height > 0 && Number.isFinite(regionImage.height))) return null;
    const page = atlas?.image;
    if (atlas && (!page?.complete || !(page.naturalWidth > 0 && page.naturalHeight > 0))) {
      const view = this.views.get(slot.slot);
      if (view?.kind === 'region-canvas') view.rasterUrl = null;
      return null;
    }

    const geometry = rigidGeometry(slot.corners, regionImage, this.pixelRatio, this.scratchVertices, this.rigidScratch);
    if (!geometry) return null;
    const { w, h, a, b, c, d, ulx, uly, band } = geometry;
    if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c) || !Number.isFinite(d)) return null;
    const view = this.view(slot.slot, atlas ? 'region-canvas' : 'image');
    const pageChanged = page && pagePixelsChanged(view, page);
    if (view.regionName !== slot.region || view.regionSource !== source || view.regionW !== w || view.regionH !== h ||
        pageChanged || (atlas && view.regionRatio !== band)) {
      // A failed cut or size write may already have changed the element.
      const previous = view.regionSource;
      view.regionSource = null;
      if (typeof source !== 'string') {
        drawAtlasRegion(view.el as HTMLCanvasElement, source, band < 1 ? band : undefined);
        if (previous === null || view.regionW !== w) view.el.style.width = `${w}px`;
        if (previous === null || view.regionH !== h) view.el.style.height = `${h}px`;
        this.rigidRasterCount++;
      } else {
        const img = view.el as HTMLImageElement;
        if (previous !== source) img.src = source;
        if (previous === null || view.regionW !== w) img.width = w;
        if (previous === null || view.regionH !== h) img.height = h;
      }
      view.regionName = slot.region;
      view.regionRatio = band;
      view.regionW = w;
      view.regionH = h;
      view.regionSource = source;
    }
    if (view.a !== a || view.b !== b || view.c !== c || view.d !== d || view.e !== ulx || view.f !== uly) {
      this.setTransform(view, `matrix(${a},${b},${c},${d},${ulx},${uly})`);
      view.a = a; view.b = b; view.c = c; view.d = d;
      view.e = ulx; view.f = uly;
    }
    // Rigid elements carry a full affine, so the clip polygon rides its
    // inverse into the local (atlas-unit) frame the <img> box spans.
    this.applyClip(view, a, b, c, d, ulx, uly, w, h);

    this.applyCommon(view, slot);
    return view;
  }

  // --- deform tier ----------------------------------------------------------

  private renderMesh(slot: PosedMesh): SlotView | null {
    const page = drawablePage(this.pages, slot.page);
    if (!page) {
      const view = this.views.get(slot.slot);
      if (view?.kind === 'canvas') view.rasterUrl = null;
      return null;
    }
    if (!validTopology(slot)) return null;
    const source = slot.vertices;
    const count = source.length;
    if (this.scratchVertices.length < count) this.scratchVertices = new Float32Array(count);
    const vertices = this.scratchVertices;
    const bounds = meshGeometry(source, vertices, this.boundsScratch);
    if (!bounds || !fitsBacking(bounds.w, bounds.h, this.pixelRatio)) return null;

    const view = this.view(slot.slot, 'canvas');
    if (pagePixelsChanged(view, page)) view.meshBackendDrawn = '';
    drawMesh(this, slot, page, view, vertices, bounds, this.pendingJobs, this.pendingViews,
      this.rasterizeMesh2d, this.retainPage, this.setTransform, this.applyClip);
    this.applyCommon(view, slot);
    return view;
  }

  /**
   * Declares this renderer a user of `page` with the shared blitter, once per
   * page — the counterpart of the release in dispose(). The set is this
   * renderer's own ledger, so sharing one page across renderers works by
   * counting rather than by guessing. On the render path this costs one
   * Set.has per queued mesh job and allocates nothing after the first page.
   */
  private retainPage(page: HTMLImageElement): void {
    retainPage(this.glPages ??= new Set<HTMLImageElement>(), page);
  }

  /** The canvas2d raster path: clear the backing, map each triangle. */
  private rasterizeMesh2d(
    canvas: HTMLCanvasElement, page: PageSource, vertices: Float64Array,
    uvs: ArrayLike<number>, triangles: ArrayLike<number>, ratio: number,
  ): void {
    rasterizeMesh2d(this, this.drawTriangle, canvas, page, vertices, uvs, triangles, ratio);
  }

  /**
   * Standard canvas triangle texture mapping (same math as the official
   * spine-canvas renderer): derive the affine that sends the triangle's
   * texture-space corners to its screen-space corners, clip, draw the page —
   * but only the part of the page this triangle can show (see below).
   *
   * The clip polygon is expanded outward from the centroid by a fraction of
   * a pixel. Browsers that antialias clip paths (Safari) otherwise leave
   * hairline cracks between adjacent triangles; the expanded clips overlap
   * into the neighbouring triangle, and since the texture is continuous
   * across the shared edge the overlap draws the same pixels — cracks close
   * with no visible cost. The texture-mapping affine itself stays exact.
   *
   * ## Why a source sub-rect instead of the whole page
   *
   * The draw is a 9-argument `drawImage` whose source rect covers exactly what
   * the clip can reveal, placed at the same texture-space position, so the
   * mapping is identical to drawing the whole page — the same affine, the same
   * texels, only fewer of them offered to the rasterizer.
   *
   * That is not an optimization. Linux WebKit — the software rasterizer, the
   * only engine this has been observed on; Chromium and macOS WebKit never show
   * it — garbles individual triangles when the whole page is drawn under a
   * steep per-triangle affine: read off the parity dump, head/goggles/foot
   * triangles land with displaced texture while the webgl capture of the same
   * pose stays clean. Switching this one call to a source sub-rect — the only
   * variable changed — took that platform's bad-pixel counts from 1042 to 2
   * (hoverboard), 231 to 4 (portal) and 803 to 3 (walk + tint), and left every
   * Chromium capture byte-identical. [measured on the ubuntu CI runner through
   * PARITY_DUMP: first with a fixed 2-texel pad (run 35209262693), then with
   * the derived rect below — the same counts (run 35213286993).] WHY that
   * rasterizer garbles the whole-page form is not identified; steep affines
   * making whole-page coordinates large is a suspicion, not a measurement. The
   * sub-rect sidesteps it. (Moving `clip()` before `transform()` was tried as a
   * separate one-variable experiment: every number came back identical, so the
   * clip path is not the cause.)
   *
   * ## How the sub-rect is derived
   *
   * It must provably cover everything the clip can reveal, which is the
   * *expanded* polygon, not the triangle. So each clip corner's canvas-space
   * displacement is pushed back through the inverse of the 2×2 affine into
   * texture space, the bounding box is taken over the displaced corners, one
   * texel of bilinear support is added, and the result is floor/ceil'd to texel
   * boundaries (so the sub-rect itself resamples nothing) and clamped to the
   * page. A fixed pad would not do: the texture-space reach of the expansion is
   * `triangleExpand` times the local texels-per-canvas-unit (up to
   * `MITRE_LIMIT` times that at a sharp corner), which on the demo's own meshes
   * ranged from ~0.26 texels on a typical triangle to ~8.6 on a foreshortened
   * one. Under-padding lets the rim of the overdraw sample
   * nothing, which brings back the very seams the overdraw exists to close.
   *
   * No half-texel offset is applied to the incoming u/v: the `(i + 0.5) / size`
   * texel-centre convention belongs to *sampling* (landing inside the intended
   * texel instead of on a filter boundary). This solves for the affine that
   * sends three source corners to three destination corners; the rasterizer
   * then samples continuously along that map. Biasing all three corners by
   * half a texel would translate the texture against the geometry — the very
   * class of offset the `uv * size` addressing removes.
   */
  private drawTriangle(
    ctx: CanvasRenderingContext2D, img: PageSource,
    x0: number, y0: number, u0: number, v0: number,
    x1: number, y1: number, u1: number, v1: number,
    x2: number, y2: number, u2: number, v2: number,
  ): void {
    rasterizeTriangle(ctx, img, this.triangleExpand, this.meshSourceRect, x0, y0, u0, v0, x1, y1, u1, v1, x2, y2, u2, v2);
  }

  // --- clipping tier ---------------------------------------------------------

  /**
   * Makes `clip` the clip in force for the slot about to be drawn, loading its
   * polygon when it is not the one already loaded. Each clip object is counted
   * once per frame — in clipCount when applied, in clipSkipCount when
   * `clipping` is off or the polygon has fewer than three points (no clip is
   * in force then, so the slot draws unclipped, as the runtime would).
   *
   * The polygon is the poser's world-space one, and the only things done to it
   * here are the single-precision read the vertex paths share and the Y
   * negation the rest of the renderer already applies. It is NOT convexified
   * or triangulated the way the CPU clipper does — CSS `polygon()` takes a
   * concave polygon directly, so the decomposition that exists to feed a
   * triangle rasterizer has no job here.
   */
  private useClip(clip: PosedClip | undefined): void {
    if (clip && clip === this.clipActive) return;
    if (!clip || !acceptClip(clip, this.clipsSeen, this)) {
      this.clipActive = null;
      return;
    }
    const count = clip.polygon.length;
    const polygon = clip.polygon;
    if (this.scratchVertices.length < count) this.scratchVertices = new Float32Array(count);
    const world = this.scratchVertices;
    for (let v = 0; v < count; v++) {
      world[v] = polygon[v];
      // Finite doubles can still overflow while rounding to the CSS-space input.
      if (!Number.isFinite(world[v])) {
        this.clipsSeen.set(clip, false);
        this.clipActive = null;
        this.clipCount--;
        this.clipSkipCount++;
        return;
      }
    }
    if (this.clipPolygon.length < count) this.clipPolygon = new Float64Array(count);
    const changed = copyClipToCss(world, this.clipPolygon, count);
    if (changed || count !== this.clipPolygonLength || this.clipInverse !== clip.inverse) this.clipRevision++;
    this.clipPolygonLength = count;
    this.clipActive = clip;
    this.clipInverse = clip.inverse;
  }

  /**
   * Writes (or clears) this element's clip-path. `a…f` is the element's own
   * CSS transform, and the world polygon is carried through its INVERSE:
   * clip-path is resolved in the element's local frame and then transformed
   * along with the element, so the polygon has to arrive there already.
   *
   * `transform-origin` is `0 0` on every slot element (see view()), so the
   * matrix maps local (0,0) to (e,f) with no origin term to undo, and
   * `left/top: 0` puts the border box — clip-path's reference box — on that
   * same local origin.
   */
  private applyClip(
    view: SlotView, a: number, b: number, c: number, d: number,
    e: number, f: number, boxW: number, boxH: number,
  ): void {
    if (!this.clipActive || this.clipOnRoot) {
      this.setClipPath(view, '');
      return;
    }
    // A transform change or a clear invalidates the local path. The inverse
    // ring also depends on the box, which can resize without any motion.
    if (view.clipRevision === this.clipRevision && view.clipW === boxW && view.clipH === boxH) return;
    const path = localClipPath(this.clipPolygon, this.clipPolygonLength, this.clipInverse, a, b, c, d, e, f, boxW, boxH);
    if (path === undefined) return;
    this.setClipPath(view, path);
    view.clipRevision = this.clipRevision;
    view.clipW = boxW;
    view.clipH = boxH;
  }

  private setClipPath(view: SlotView, clipPath: string): void {
    if (view.clipPath === clipPath) return;
    view.el.style.clipPath = clipPath;
    view.clipPath = clipPath;
    if (!clipPath) view.clipRevision = -1;
    this.clipWriteCount++;
  }

  /** The active polygon in the root's own frame — no element transform. */
  private rootClipPath(): string {
    return rootClipPath(this.clipPolygon, this.clipPolygonLength);
  }

  private writeRootClip(clipPath: string): void {
    // Borrow the caller's inline declaration once, including its priority.
    const style = this.root.style;
    if (this.rootClipSaved === null) {
      this.rootClipSaved = style.clipPath;
      this.rootClipSavedPriority = style.getPropertyPriority('clip-path');
    }
    if (this.rootClipWritten === clipPath) return;
    style.setProperty('clip-path', clipPath, this.rootClipSavedPriority);
    this.rootClipWritten = clipPath;
    this.clipWriteCount++;
  }

  private releaseRootClip(): void {
    if (this.rootClipSaved === null) return;
    this.root.style.setProperty('clip-path', this.rootClipSaved, this.rootClipSavedPriority);
    this.rootClipSaved = null;
    this.rootClipSavedPriority = '';
    this.rootClipWritten = '';
    this.rootClipRevision = -1;
    this.clipWriteCount++;
  }

  // --- shared plumbing -------------------------------------------------------

  private setTransform(view: SlotView, transform: string): void {
    if (view.transform !== transform) {
      view.el.style.transform = transform;
      view.transform = transform;
      view.clipRevision = -1;
    }
  }

  private applyCommon(view: SlotView, slot: PosedSlot): void {
    applySlotStyle(view, slot, this, this.tintMatrixFor);
  }

  private tintMatrixFor(view: SlotView): SVGFEColorMatrixElement {
    if (view.tintMatrix) return view.tintMatrix;
    if (!this.tintDefs) this.tintDefs = appendTintDefs(this.root);
    return appendTintMatrix(this.tintDefs, view);
  }

  private view(slot: string, kind: SlotKind): SlotView {
    return slotView(this.root, this.views, slot, kind);
  }

  private hide(view: SlotView): void {
    if (view.visible) {
      view.el.style.display = 'none';
      view.visible = false;
    }
    // A hidden element keeps no clip-path: one left behind would sit there
    // stale until the slot draws again, and "nothing is clipped" has to be
    // true of the DOM, not only of what gets painted. Cached like every other
    // write, so the sweep costs one write per element, once.
    this.setClipPath(view, '');
  }
}

/**
 * The body of `DomRenderer.drawTriangle` (see it for the mapping, the clip
 * overdraw and the source sub-rect), as a function so the canvas render mode's
 * 2d fallback draws its triangles through the same code.
 *
 * @internal Not part of the package API.
 */
export function drawTexturedTriangle(
  ctx: CanvasRenderingContext2D, img: PageSource, expand: number, sourceRect: MeshSourceRect,
  x0: number, y0: number, u0: number, v0: number,
  x1: number, y1: number, u1: number, v1: number,
  x2: number, y2: number, u2: number, v2: number,
): void {
  rasterizeTriangle(ctx, img, expand, sourceRect, x0, y0, u0, v0, x1, y1, u1, v1, x2, y2, u2, v2);
}
