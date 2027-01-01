/**
 * Shared offscreen WebGL rasterizer for the mesh (deform) tier.
 *
 * One module-level context serves every renderer instance: browsers cap live
 * WebGL contexts (16 on Chrome/Safari) and a page can hold many renderers, so
 * per-renderer contexts would evict each other. Per flush, every dirty mesh is
 * shelf-packed into a rect of the offscreen canvas, its triangles are drawn
 * textured (atlas page texture, premultiplied alpha), and each rect is blitted
 * onto the mesh's per-part 2d canvas with an unclipped drawImage rect copy.
 * The texture is premultiplied either by the upload or by the exporter — a
 * `pma: true` page arrives that way, so it is uploaded unconverted (textureFor).
 *
 * Why this exists: Safari antialiases canvas2d clip paths, so the standard
 * per-triangle clip+transform+drawImage mapping pays a per-triangle AA-mask
 * cost in the GPU process — invisible to in-callback JS timing, but it
 * rAF-limits heavy scenes. GL rasterizes shared triangle edges seamlessly
 * (no clip, no crack overdraw needed), and the remaining canvas2d work is a
 * plain rect blit.
 *
 * The offscreen buffer is scratch space: rects are scissor-cleared and
 * redrawn every flush and read back in the same task, so neither
 * preserveDrawingBuffer nor cross-frame content is relied on. The buffer
 * grows quantized and never shrinks, mirroring the per-part backing policy
 * (reallocating GPU surfaces per frame is a Safari killer).
 *
 * It only ever holds a size the browser granted in full. The WebGL spec lets
 * the browser hand back a drawing buffer smaller than the canvas's
 * width × height, and Chromium does once the area passes its cap (5760 ×
 * 5760 for an 8192 × 8192 request, measured): drawing and reading back
 * through the canvas's size then copies the wrong texels into every part —
 * rectangles of another part's texture, cloth cut along straight edges, on a
 * zoomed-in stage (rig-c/review#332). So a growth the browser does not grant
 * in full is undone and that area is not asked for again. A batch the granted
 * buffer cannot hold — or one past `maxSize` — is drawn in passes through it,
 * and a job larger than the buffer in tiles (see flush()); the canvas2d path
 * is the caller's for a lost context only, never for size.
 *
 * Page textures are the one thing here with a lifetime, and since this object
 * outlives every renderer they are reference-counted: a renderer retains each
 * page it queues a job for and releases them in dispose(), and the last
 * release deletes the GL texture (a later job re-uploads it). The cache is
 * keyed weakly by the page image, so a consumer that never disposes still
 * loses nothing but GPU memory — this object never pins the caller's image.
 *
 * The canvas render mode (`CanvasRenderer`) draws through the same context: a
 * `FrameJob` is a whole player's frame — every region and mesh as textured,
 * vertex-coloured triangles in draw order, with the blend mode as batch state —
 * into one rect (or tiles of one, past the grant), blitted onto that player's
 * one visible canvas, and rastered in that rect's own frame like a mesh job. It has its own
 * program (colour and optional dark attributes) so the mesh tier's program and
 * its output stay exactly what they were; both share the page textures and
 * their reference counts.
 */

import type { BlendMode } from './posedFrame.js';
import { framePasses, meshPasses, type PassContext } from './mesh-gl-blitter/passes.js';
import { ALIGN, GUTTER, type Piece, placePiece, plan, shelfPack, validExtent, WindowUniforms } from './mesh-gl-blitter/packing.js';
import { createPipeline } from './mesh-gl-blitter/pipeline.js';
import { compile, link } from './mesh-gl-blitter/programs.js';
import { type PageTexture, uploadPage } from './mesh-gl-blitter/textures.js';
import { frameFloats, meshVertices, triangleReadSource as readIndices } from './mesh-gl-blitter/vertices.js';
import { acquireBuffer, frameAttributes, reserveBuffer, uploadVertices } from './mesh-gl-blitter/buffers.js';

/** @internal Ordinary indices for raster reads, preserving mutable inputs live. */
export function triangleReadSource(source: ArrayLike<number>): ArrayLike<number> {
  return readIndices(source);
}

/** Why a renderer selected Canvas2D for its last render. */
export type WebGLFallbackReason = 'creation-failed' | 'context-lost' | 'over-grant' | 'not-requested';

type FlushFallback = 'context-lost' | 'over-grant';

function pageReady(page: HTMLImageElement | null | undefined): boolean {
  return !!page?.complete && page.naturalWidth > 0 && page.naturalHeight > 0;
}

export interface MeshBlitJob {
  /** Destination per-part canvas; the blit clears its full backing first. */
  canvas: HTMLCanvasElement;
  /** Atlas page image the mesh samples (cached as a GL texture on first use). */
  page: HTMLImageElement;
  /**
   * `page.pma` — whether the page's texels are already premultiplied, which
   * decides whether the upload premultiplies them again (see textureFor). It
   * travels with the page because it describes the page's *pixels*, and the
   * blend below wants them premultiplied exactly once.
   */
  pma: boolean;
  /** Bbox-relative vertices in CSS px, x/y interleaved (indexed via `triangles`). */
  vertices: Float64Array;
  /** Normalized page UVs aligned with `vertices`. */
  uvs: ArrayLike<number>;
  /** Triangle index list into vertex/UV pairs. */
  triangles: ArrayLike<number>;
  /** Backing-store pixels per CSS px. */
  ratio: number;
  /** Rasterized region in device px — the packed rect and the blit both use it. */
  width: number;
  height: number;
}

/**
 * One run of a frame job's triangles: a stretch of the vertex data that samples
 * one page under one blend mode — one draw call.
 */
export interface FrameRun {
  page: HTMLImageElement;
  /** `page.pma`, as for MeshBlitJob. */
  pma: boolean;
  blend: BlendMode;
  /** First vertex of the run (not float) in `FrameJob.data`. */
  first: number;
  /** Vertices in the run — three per triangle. */
  count: number;
}

/**
 * A whole frame of one player (the canvas render mode): unindexed triangles,
 * interleaved per vertex as
 * `x, y, u, v, r, g, b, a` (stride 8) or `x, y, u, v, r, g, b, a, dr, dg, db`
 * (stride 11, the two-colour form, only when the frame carries a dark colour).
 * Positions are device px relative to the job's rect, top-left origin; the
 * colour is premultiplied by its alpha and so is the dark colour. Drawn into
 * one rect of the offscreen buffer, then blitted onto `canvas` in one
 * `drawImage` — or, past the grant, tile by tile (see flushFrame).
 */
export interface FrameJob {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  data: Float32Array;
  stride: 8 | 11;
  runs: FrameRun[];
}

/** WebGL contexts this module has created; see glContextCount(). */
let contextsCreated = 0;

/**
 * WebGL contexts this module has created — the whole of the context-cap
 * accounting: one, however many renderers and players draw through it.
 *
 * @internal Read by the test harness; not part of the package API.
 */
export function glContextCount(): number {
  return contextsCreated;
}

/**
 * What the last flush() or flushFrame() did: its jobs, the passes it drew,
 * the pieces it drew in them, and how many of its jobs were tiled.
 *
 * @internal Read by the test harness; not part of the package API.
 */
export interface FlushStats {
  jobs: number;
  passes: number;
  pieces: number;
  tiledJobs: number;
}

class MeshGlBlitter {
  lost = false;
  /**
   * Page textures created minus deleted, i.e. how many uploads are live right
   * now. Deterministic (no GC in the path), which is what the lifetime tests
   * assert against — see tests/gl-textures.spec.ts.
   */
  liveTextureCount = 0;

  private readonly canvas = document.createElement('canvas');
  private readonly gl: WebGLRenderingContext;
  private readonly uScale: WebGLUniformLocation;
  private readonly uOrigin: WebGLUniformLocation;
  private readonly meshProgram: WebGLProgram;
  private readonly meshPos: number;
  private readonly meshUV: number;
  private readonly frameProgram: WebGLProgram;
  private readonly frameScale: WebGLUniformLocation;
  private readonly frameOrigin: WebGLUniformLocation;
  private readonly framePos: number;
  private readonly frameUV: number;
  private readonly frameColor: number;
  private readonly frameDark: number;
  /** Which program's attribute layout is bound — each flush binds its own. */
  private bound: 'mesh' | 8 | 11 | null = null;
  /** @internal Attribute locations can overlap between the two programs. */
  private readonly attributes: number[];
  /** @internal Uniforms belong to each linked program. Blend belongs to the context. */
  private readonly meshUniforms = new WindowUniforms();
  /** @internal */
  private readonly frameUniforms = new WindowUniforms();
  /** @internal */
  private readonly blend: { current: BlendMode | null } = { current: null };
  /** @internal Keep only numeric scratch here, never jobs or their pages. */
  private readonly meshPieces: Piece[] = [];
  /** @internal */
  private readonly packOrder: Piece[] = [];
  /** @internal */
  private readonly framePieces: Piece[] = [
    { job: 0, tx: 0, ty: 0, tw: 0, th: 0, bx: GUTTER, by: GUTTER, pass: 0 },
  ];
  /** @internal */
  private readonly meshPass: PassContext & { cleared: Uint8Array };
  /** @internal */
  private readonly framePass: PassContext;
  /**
   * Weak by the page image on purpose: a consumer that forgets dispose()
   * leaks its texture until context loss, but dropping the image still lets
   * the image (and then the WebGLTexture this entry holds) be collected.
   * Reassigned wholesale on context loss, never iterated.
   */
  private textures = new WeakMap<HTMLImageElement, PageTexture>();
  private readonly maxSize: number;
  /**
   * The smallest drawing-buffer area the browser has refused to grant in full
   * (see the module comment); a growth to this area or more is not attempted.
   */
  private refusedArea = Number.POSITIVE_INFINITY;
  /** Test-only caps on the grant, and the tiling plant — see limitForTesting(). */
  private testArea = Number.POSITIVE_INFINITY;
  private testWidth = Number.POSITIVE_INFINITY;
  private testHeight = Number.POSITIVE_INFINITY;
  private tiling = true;
  /**
   * What the last flush() or flushFrame() did.
   *
   * @internal Read by the test harness; not part of the package API.
   */
  stats: FlushStats = { jobs: 0, passes: 0, pieces: 0, tiledJobs: 0 };
  private vertexData = { data: new Float32Array(8192), firsts: [] as number[], floats: 0 };
  /** @internal Capacity in bytes of the shared ARRAY_BUFFER. */
  private vertexCapacityBytes = 0;
  /** @internal A view of the blitter's own scratch, never a caller's frame. */
  private readonly meshPrefix: { view?: Float32Array } = {};
  /** @internal */
  private readonly allocate = this.allocateVertexBuffer.bind(this);
  /** @internal */
  private readonly refuse = (area: number) => { this.refusedArea = area; };
  /** @internal */
  private readonly refused = () => this.refusedArea;
  /** @internal */
  private readonly tryReserve = this.reserve.bind(this);
  /** Per-job packed rect origins (a tiled job's first tile), filled by flush(). */
  private packX: number[] = [];
  private packY: number[] = [];

  constructor() {
    const gl = this.canvas.getContext('webgl', {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
    });
    if (!gl) throw new Error('WebGL unavailable');
    contextsCreated++;
    this.gl = gl;
    // No restore attempt: on loss the renderer falls back to canvas2d and the
    // backend signature re-dirties every mesh, so frames stay complete.
    this.canvas.addEventListener('webglcontextlost', () => {
      this.markLost();
    });

    const pipeline = createPipeline(gl, this.link.bind(this));
    this.meshProgram = pipeline.mesh.program;
    this.uScale = pipeline.mesh.scale;
    this.uOrigin = pipeline.mesh.origin;
    this.meshPos = pipeline.mesh.pos;
    this.meshUV = pipeline.mesh.uv;
    this.frameProgram = pipeline.frame.program;
    this.frameScale = pipeline.frame.scale;
    this.frameOrigin = pipeline.frame.origin;
    this.framePos = pipeline.frame.pos;
    this.frameUV = pipeline.frame.uv;
    this.frameColor = pipeline.frame.color;
    this.frameDark = pipeline.frame.dark;
    this.attributes = [...new Set([
      this.meshPos, this.meshUV, this.framePos, this.frameUV, this.frameColor, this.frameDark,
    ])].filter(location => location >= 0);
    this.maxSize = pipeline.maxSize;
    const common = {
      gl, canvas: this.canvas, stats: this.stats, blend: this.blend,
      textureFor: this.textureFor.bind(this), placePiece: this.placePiece.bind(this),
    };
    this.meshPass = { ...common, scale: this.uScale, origin: this.uOrigin, cleared: new Uint8Array(0) };
    this.framePass = { ...common, scale: this.frameScale, origin: this.frameOrigin };
  }

  /**
   * Rasterizes every job and blits it onto its per-part canvas. Returns null
   * on success, or the reason the caller needs to draw on its canvas2d path.
   *
   * A batch that fits one buffer is one pass, shelf-packed as it always was.
   * One that does not — a zoomed-in stage asks for more than the browser
   * grants, or for more than `maxSize` — is drawn in passes through the
   * largest buffer the browser grants in full: its pieces are shelf-packed
   * into that buffer, a pass is drawn and blitted, and the next pass reuses
   * the buffer. A piece is a whole job, or one tile of a job larger than the
   * buffer.
   *
   * Every piece is rastered in its own job's rect (#187): the vertex upload is
   * relative to the job and nothing else, and the viewport is the job's rect
   * wherever the piece sits. A tile is the same viewport moved so that the
   * tile lands in the buffer, scissored to the tile and blitted into the
   * matching sub-rect of the part canvas — so a pixel does not depend on how
   * its job was packed, which pass drew it, or how it was tiled.
   */
  flush(jobs: MeshBlitJob[]): FlushFallback | null {
    this.stats.jobs = jobs.length;
    this.stats.passes = this.stats.pieces = this.stats.tiledJobs = 0;
    if (this.hasLostContext()) return 'context-lost';
    if (jobs.length === 0) {
      this.packX.length = this.packY.length = 0;
      return null;
    }

    // One pass if the buffer holds the whole batch: every job whole, shelf-packed.
    let width = Math.max(512, this.canvas.width);
    for (const job of jobs) {
      if (!validExtent(job.width, job.height) || !Number.isFinite(job.ratio) || job.ratio <= 0
        || job.triangles.length % 3 !== 0 || !pageReady(job.page)) return this.bufferFallback();
      width = Math.max(width, job.width + GUTTER * 2);
    }
    // shelfPack sorts a copy and writes only bx, by and pass. Keep the
    // whole-job records in job order, separate from the tiled plan.
    let pieces = this.meshPieces;
    for (let i = 0; i < jobs.length; i++) {
      const piece = pieces[i] ??= { job: i, tx: 0, ty: 0, tw: 0, th: 0, bx: 0, by: 0, pass: 0 };
      piece.tw = jobs[i].width;
      piece.th = jobs[i].height;
    }
    pieces.length = jobs.length;
    const height = shelfPack(pieces, width, Number.POSITIVE_INFINITY, this.packOrder);
    if (!this.reserve(width, height)) {
      if (!this.acquire(width, height)) return this.bufferFallback();
      const planned = this.plan(jobs, this.canvas.width, this.canvas.height);
      if (!planned) return this.bufferFallback();
      pieces = planned;
    }
    // Where each job's first piece went, for whoever reads the packing.
    const { packX, packY } = this;
    // A tiled plan can omit an empty job. Leave a hole in that case.
    if (pieces !== this.meshPieces) packX.length = packY.length = 0;
    packX.length = packY.length = jobs.length;
    for (let k = pieces.length - 1; k >= 0; k--) {
      packX[pieces[k].job] = pieces[k].bx;
      packY[pieces[k].job] = pieces[k].by;
    }
    this.bindMesh();

    if (!meshVertices(this.vertexData, jobs)) return this.bufferFallback();
    const { data, floats, firsts } = this.vertexData;
    if (!this.uploadVertices(data, floats)) return this.bufferFallback();

    this.meshPass.stats = this.stats;
    const complete = meshPasses(this.meshPass, pieces, firsts, jobs);
    return complete ? null : this.bufferFallback();
  }

  /** @internal Replace only the prefix that the current draws reference. */
  private uploadVertices(data: Float32Array, floats: number): boolean {
    return uploadVertices(this.gl, data, floats, this.vertexCapacityBytes, this.allocate,
      data === this.vertexData.data ? this.meshPrefix : undefined);
  }

  /** @internal Confirm storage only on growth, before any upload or draw. */
  private allocateVertexBuffer(bytes: number): boolean {
    const gl = this.gl;
    // A failed allocation may drop the old store. Only trust a confirmed size.
    this.vertexCapacityBytes = 0;
    gl.bufferData(gl.ARRAY_BUFFER, bytes, gl.DYNAMIC_DRAW);
    if (gl.getBufferParameter(gl.ARRAY_BUFFER, gl.BUFFER_SIZE) !== bytes) return false;
    this.vertexCapacityBytes = bytes;
    return true;
  }

  private bufferFallback(): FlushFallback {
    return this.hasLostContext() ? 'context-lost' : 'over-grant';
  }

  /**
   * Sets the viewport, the two uniforms and the scissor for one piece. The
   * viewport is the job's own rect — or, for a job wider or taller than
   * `maxSize`, the `maxSize` window of it that holds the piece, since a
   * viewport cannot be larger — placed so that the piece's sub-rect lands on
   * the piece's rect of the buffer; the scissor is that rect. Scissor and
   * viewport are bottom-left origin; pieces are placed top-left.
   *
   * The clip-space mapping is `(p - origin) * scale - 1` with `scale` the
   * window's 2 / size, a function of the job and the window alone. Written as
   * `(p - origin) / size * 2 - 1` instead, SwiftShader drew the canvas mode's
   * 6,901 px frame differently in two tilings (51,537 pixels); this form drew
   * them identically, and the mesh tier identically either way.
   */
  private placePiece(piece: Piece, width: number, height: number, bufH: number, scale: WebGLUniformLocation, origin: WebGLUniformLocation): void {
    const uniforms = scale === this.uScale ? this.meshUniforms : this.frameUniforms;
    placePiece(this.gl, this.maxSize, piece, width, height, bufH, scale, origin, uniforms);
  }

  /**
   * Cuts each rect into pieces that fit a `bufW` × `bufH` buffer with its
   * gutter — a rect that fits is one piece, a larger one is tiled, tiles never
   * crossing a `maxSize` window — and shelf-packs them, tallest first, into
   * consecutive passes of that buffer. A tile starts on the `ALIGN` grid of
   * its job, so its job's corner keeps the buffer phase every piece has.
   * Returns the pieces in pass order, or null when a rect needs tiling and
   * tiling is off (a test-only plant) or the buffer is too small to tile.
   */
  private plan(rects: ArrayLike<{ width: number; height: number }>, bufW: number, bufH: number): Piece[] | null {
    return plan(rects, bufW, bufH, this.maxSize, this.tiling, this.stats);
  }

  /** The buffer sides this module will use: `maxSize`, or a test cap below it. */
  private get limitW(): number {
    return Math.floor(Math.min(this.maxSize, this.testWidth) / ALIGN) * ALIGN;
  }

  private get limitH(): number {
    return Math.floor(Math.min(this.maxSize, this.testHeight) / ALIGN) * ALIGN;
  }

  /**
   * Makes the drawing buffer hold at least `width` × `height`, growing it
   * grow-only and quantized, and returns whether it does — as granted, not as
   * asked. A growth the browser grants only in part is undone (the previous
   * size was granted in full) and its area remembered, so a zoom held past
   * the cap declines each frame without reallocating the buffer twice per
   * frame. Resizing clears the buffer, which is fine: every rect is cleared
   * and redrawn anyway.
   */
  private reserve(width: number, height: number): boolean {
    return reserveBuffer(this.canvas, this.gl, width, height, this.limitW, this.limitH,
      this.refusedArea, this.testArea, this.refuse);
  }

  /**
   * Grows the buffer toward `width` × `height` as far as the browser grants
   * in full, for a batch that one buffer cannot hold. The request is shrunk a
   * quantum at a time, larger side first, never below the buffer already
   * held, past every area the browser has refused; each refusal lowers that
   * area, so the search ends — at worst on the buffer already held. Returns
   * false only when even that is not granted in full.
   */
  private acquire(width: number, height: number): boolean {
    return acquireBuffer(this.canvas, width, height, this.limitW, this.limitH,
      this.refused, this.tryReserve);
  }

  /**
   * Test-only limits: `area` caps the drawing-buffer area this module will
   * take as granted (a browser that grants less), `width` and `height` cap
   * its sides below `maxSize`, and `tiling: false` is the planted control that declines a job
   * larger than the buffer instead of tiling it. Setting limits drops the
   * buffer held so far, so they hold from the next flush; null lifts them.
   * Viewport windows stay `maxSize`: the caps stand for a smaller grant, not
   * a different GPU.
   *
   * @internal Read by the test harness; not part of the package API.
   */
  limitForTesting(limits: { area?: number; width?: number; height?: number; tiling?: boolean } | null): void {
    this.testArea = limits?.area ?? Number.POSITIVE_INFINITY;
    this.testWidth = limits?.width ?? Number.POSITIVE_INFINITY;
    this.testHeight = limits?.height ?? Number.POSITIVE_INFINITY;
    this.tiling = limits?.tiling ?? true;
    this.refusedArea = Number.POSITIVE_INFINITY;
    if (limits) {
      this.canvas.width = 1;
      this.canvas.height = 1;
    }
  }

  /**
   * Draws one player's frame (the canvas render mode) and blits it onto
   * `job.canvas`, whose full backing is cleared first. Returns null on success
   * or a canvas2d fallback reason. The frame is one job, drawn into one rect
   * if it fits, otherwise tiled through passes exactly as flush() tiles a mesh.
   * Every tile re-issues the frame's runs under its own scissor.
   */
  flushFrame(job: FrameJob): FlushFallback | null {
    this.stats.jobs = 1;
    this.stats.passes = this.stats.pieces = this.stats.tiledJobs = 0;
    if (this.hasLostContext()) return 'context-lost';
    if (!validExtent(job.width, job.height) || (job.stride !== 8 && job.stride !== 11)) return this.bufferFallback();
    for (const run of job.runs) {
      if (!pageReady(run.page)) return this.bufferFallback();
    }
    let pieces: Piece[];
    if (this.reserve(job.width + GUTTER * 2, job.height + GUTTER * 2)) {
      pieces = this.framePieces;
      pieces[0].tw = job.width;
      pieces[0].th = job.height;
    } else {
      if (!this.acquire(job.width + GUTTER * 2, job.height + GUTTER * 2)) return this.bufferFallback();
      const planned = this.plan([job], this.canvas.width, this.canvas.height);
      if (!planned) return this.bufferFallback();
      pieces = planned;
    }
    const bufH = this.canvas.height;
    this.bindFrame(job.stride);

    const floats = frameFloats(job.data, job.stride, job.runs);
    if (floats < 0 || !this.uploadVertices(job.data, floats)) return this.bufferFallback();

    this.framePass.stats = this.stats;
    const complete = framePasses(this.framePass, pieces, bufH, job);
    return complete ? null : this.bufferFallback();
  }

  /** The mesh tier's layout, [x, y, u, v], and its premultiplied source-over. */
  private bindMesh(): void {
    if (this.bound === 'mesh') return;
    const gl = this.gl;
    this.bound = null;
    gl.useProgram(this.meshProgram);
    this.disableAttributes();
    gl.enableVertexAttribArray(this.meshPos);
    gl.enableVertexAttribArray(this.meshUV);
    gl.vertexAttribPointer(this.meshPos, 2, gl.FLOAT, false, 16, 0);
    gl.vertexAttribPointer(this.meshUV, 2, gl.FLOAT, false, 16, 8);
    // Frame runs can leave a different blend on the shared context.
    if (this.blend.current !== 'Normal') {
      this.blend.current = null;
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      this.blend.current = 'Normal';
    }
    this.bound = 'mesh';
  }

  /** The frame layout: [x, y, u, v, r, g, b, a], and [dr, dg, db] at stride 11. */
  private bindFrame(stride: 8 | 11): void {
    if (this.bound === stride) return;
    const gl = this.gl;
    const switchingProgram = this.bound === null || this.bound === 'mesh';
    this.bound = null;
    if (switchingProgram) gl.useProgram(this.frameProgram);
    this.disableAttributes();
    frameAttributes(gl, stride, this.framePos, this.frameUV, this.frameColor, this.frameDark);
    this.bound = stride;
  }

  private disableAttributes(): void {
    const gl = this.gl;
    for (const location of this.attributes) gl.disableVertexAttribArray(location);
  }

  private link(vertex: string, fragment: string): WebGLProgram {
    return link(this.gl, (type, source) => this.compile(type, source), vertex, fragment);
  }

  /**
   * Declares one more user of `page`. The upload itself stays lazy (the first
   * flush that binds the page does it) — this only counts, so that the last
   * release() can free the texture instead of the module holding it forever.
   * Callers retain once per page and hand the same page back exactly once;
   * DomRenderer and CanvasRenderer each keep that ledger and settle it in dispose().
   */
  retain(page: HTMLImageElement): void {
    if (this.lost) return;
    const entry = this.textures.get(page);
    if (entry) entry.users++;
    else this.textures.set(page, { texture: null, users: 1, pma: false });
  }

  /**
   * Gives back one retain(). The GL texture goes when the last user of the
   * page is gone; a later job for the same page simply uploads it again. A
   * page the cache does not know (a release after a context loss dropped
   * everything, or a double dispose) is a no-op, so this is safe to call
   * unconditionally.
   */
  release(page: HTMLImageElement): void {
    const entry = this.textures.get(page);
    if (!entry || this.hasLostContext()) return;
    if (--entry.users > 0) return;
    this.textures.delete(page);
    if (!entry.texture) return;
    this.gl.deleteTexture(entry.texture);
    this.liveTextureCount--;
  }

  /** @internal Check before choosing a backend, even when the raster may be reused. */
  hasLostContext(): boolean {
    if (!this.lost && this.gl.isContextLost()) this.markLost();
    return this.lost;
  }

  /**
   * Context loss invalidates every texture handle at once. Drop the cache and
   * the count instead of carrying dead handles (deleting them is pointless —
   * the GPU side is already gone) and let the next frames re-upload if the
   * caller keeps drawing; the renderer meanwhile falls back to canvas2d.
   */
  private markLost(): void {
    if (this.lost) return;
    this.lost = true;
    this.bound = null;
    this.blend.current = null;
    this.meshPrefix.view = undefined;
    this.vertexCapacityBytes = 0;
    this.textures = new WeakMap();
    this.liveTextureCount = 0;
  }

  private compile(type: number, source: string): WebGLShader {
    return compile(this.gl, type, source);
  }

  /**
   * The page's GL texture, uploaded on demand.
   *
   * `pma` is a property of the page's *pixels*, so one image cannot honestly be
   * both: two atlases naming the same image with different `pma:` lines are not
   * a mixed page, one of them is simply wrong about the file. The cache is keyed
   * by the image, so rather than trusting that, a flag that disagrees with the
   * live upload re-uploads under the new one — the pathological case stays
   * correct (at the price of re-uploading while it lasts) instead of silently
   * drawing one of the two atlases wrong.
   */
  private textureFor(page: HTMLImageElement, pma: boolean): WebGLTexture | null {
    let entry = this.textures.get(page);
    const source = page.currentSrc || page.src;
    const width = page.naturalWidth;
    const height = page.naturalHeight;
    if (entry?.texture) {
      if (entry.pma === pma && entry.source === source
        && entry.width === width && entry.height === height) return entry.texture;
      this.gl.deleteTexture(entry.texture);
      entry.texture = null;
      this.liveTextureCount--;
    }
    const texture = uploadPage(this.gl, page, pma);
    if (!texture) return null;
    if (!entry) {
      // Nobody retained this page — not a path this package takes, since the
      // renderer retains as it queues each job. Cache it anyway so the batch
      // does not re-upload per flush; with no users only a context loss (or
      // the image being collected, which takes the weak entry with it) clears
      // it, which is exactly the old behavior for a caller that opts out.
      entry = { texture: null, users: 0, pma };
      this.textures.set(page, entry);
    }
    entry.pma = pma;
    entry.source = source;
    entry.width = width;
    entry.height = height;
    entry.texture = texture;
    this.liveTextureCount++;
    return texture;
  }
}

let shared: MeshGlBlitter | null | undefined;

/**
 * The module-level blitter, created on first use. Returns null when WebGL is
 * unavailable or the shared context has been lost — callers then stay on the
 * canvas2d path.
 */
export function getMeshGlBlitter(): MeshGlBlitter | null {
  if (shared === undefined) {
    try {
      shared = new MeshGlBlitter();
    } catch {
      shared = null;
    }
  }
  return shared && !shared.hasLostContext() ? shared : null;
}

/** The reason for a null result from getMeshGlBlitter(). */
export function meshGlUnavailableReason(): 'creation-failed' | 'context-lost' {
  return shared?.lost ? 'context-lost' : 'creation-failed';
}
