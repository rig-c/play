import { CanvasRenderer, type CanvasViewport } from '../src/CanvasRenderer';
import { DomRenderer } from '../src/DomRenderer';
import { getMeshGlBlitter } from '../src/MeshGlBlitter';
import type { PosedFrame } from '../src/posedFrame';
import { frameAt, loadRig } from './rigFrames';
import { POSE, RIG, ZOOM_SLOT, extent, makeRoot, squareBox } from './zoomBuffer/fixture';
import { canvasesOf, diffRoots, ink } from './zoomBuffer/pixels';

/**
 * A zoomed-in stage asks the shared WebGL buffer for more pixels than the
 * browser will give it (#332 in rig-c/review).
 *
 * The mesh tier and the canvas mode draw through one offscreen WebGL canvas
 * that grows with the jobs it packs (MeshGlBlitter). A zoom raises the pixel
 * ratio, the jobs grow with it, and the buffer is asked for a size the browser
 * may not grant: the WebGL spec lets it hand back a smaller drawing buffer
 * than the canvas's width × height, and Chromium does — 5760 × 5760 for an
 * 8192 × 8192 request, an area cap, measured on the CI engine. Drawing and
 * blitting through the canvas's size rather than the buffer's copied the
 * wrong texels into the part canvases: axis-aligned rectangles of another
 * part's texture, and cloth cut along straight edges. #241 then declined such
 * a batch to canvas2d, whose seams show at screen scale; since #245 the
 * blitter keeps it on WebGL, in passes and tiles through the buffer it was
 * granted.
 *
 * Two comparisons, each exact where it is held:
 *
 * - **zoomed**: one mesh (the canvas mode: the frame, on a square stage box)
 *   drawn with its long side at `ZOOMED_LONG_SIDE` device px — past the area
 *   such an engine grants — must stay on WebGL, through a buffer granted in
 *   full, and must be the same pixels as the same frame drawn under a
 *   test-only cap a quarter of that buffer's area, which tiles it
 *   differently. A wrong texel depends on where its tile sat in which buffer,
 *   so two tilings cannot share one; that a tiling is the single-pass draw is
 *   `capIdentityProbe`'s claim, at a size every engine grants.
 * - **after**: the full frame at ratio 1 on a fresh renderer, drawn after the
 *   zoom, against the same frame at ratio 1 drawn before it: 0 pixels. The
 *   zoom grows the buffer, which moves every rect's window position (rects
 *   are placed from its top edge). Since #245 the blitter places every rect
 *   on a 32 px phase of the window, which is what headless WebKit on macOS
 *   needs to draw a mesh job the same after such a move (582 differing pixels
 *   here before). Both comparisons are held at 0 on Chromium; WebKit differs
 *   in both, by host and mode, and the spec reports it there rather than
 *   holding it (`identityHeld` in tests/zoom-buffer.spec.ts).
 */

/**
 * Device px on the zoomed drawing's long side: past a 5760² area cap once the
 * blitter quantizes the request (the cape: 5120 × 7168, 36.7 M px), and no
 * larger, because every pixel of it is rastered twice and read back on a
 * software rasterizer in CI.
 */
const ZOOMED_LONG_SIDE = 6900;

export interface ZoomBufferCase {
  /** The backend the renderer under test reported for the zoomed frame. */
  backend: string;
  /** Device px of the zoomed drawing: the mesh's raster rect, or the frame canvas. */
  width: number;
  height: number;
  /** Whether a throwaway WebGL canvas of that size plus the blitter's gutter got a drawing buffer that large. */
  granted: boolean;
  /** The drawing buffer that throwaway canvas got. */
  grantedWidth: number;
  grantedHeight: number;
  /** The blitter's buffer after the zoomed draw, and whether its drawing buffer is all of it. */
  bufferWidth: number;
  bufferHeight: number;
  bufferGranted: boolean;
  /** The zoomed draw's passes, pieces and tiled jobs. */
  passes: number;
  pieces: number;
  tiledJobs: number;
  /** The same frame under the test cap: its backend, cap, passes, pieces and tiled jobs. */
  cappedBackend: string;
  cappedArea: number;
  cappedPasses: number;
  cappedPieces: number;
  cappedTiledJobs: number;
  /** Pixels that differ between the two zoomed draws. */
  zoomedDiff: number;
  /** Pixels compared there, and the largest per-channel difference among them. */
  zoomedPixels: number;
  zoomedMaxDelta: number;
  /** Pixels of the ratio-1 frame after the zoom that differ from the same frame before it. */
  afterDiff: number;
  /** Pixels compared there, and canvases. */
  afterPixels: number;
  afterCanvases: number;
  afterMaxDelta: number;
  /** Non-transparent pixels of the ratio-1 reference: the comparison is not of empty canvases. */
  referenceInk: number;
}

/** What a WebGL canvas of this size is actually given, read off a throwaway context. */
function grantedBuffer(width: number, height: number): { width: number; height: number } {
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl');
  if (!gl) return { width: 0, height: 0 };
  canvas.width = width;
  canvas.height = height;
  const granted = { width: gl.drawingBufferWidth, height: gl.drawingBufferHeight };
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return granted;
}

/** The blitter packs a rect with a 1 px gutter on each side. */
const GUTTER = 1;

export async function zoomBufferProbe(mode: 'dom' | 'canvas'): Promise<ZoomBufferCase> {
  const gpu = getMeshGlBlitter();
  if (!gpu) throw new Error('zoomBufferProbe: WebGL unavailable');
  const blitter = gpu as unknown as { canvas: HTMLCanvasElement; gl: WebGLRenderingContext };
  const assets = await loadRig(RIG);
  const frame = frameAt(assets, POSE.animation, POSE.time);
  const roots: HTMLElement[] = [];
  const disposers: Array<() => void> = [];
  const root = (): HTMLElement => {
    const r = makeRoot();
    roots.push(r);
    return r;
  };

  type Draw = (r: HTMLElement, ratio: number, f: PosedFrame, box?: CanvasViewport) => string;
  const draw: Draw =
    mode === 'dom'
      ? (r, ratio, f) => {
          const renderer = new DomRenderer(r, assets.regionImages, assets.pageImages);
          disposers.push(() => renderer.dispose());
          renderer.pixelRatio = ratio;
          renderer.render(f);
          return renderer.meshBackendActive;
        }
      : (r, ratio, f, box) => {
          const renderer = new CanvasRenderer(r, assets.pageImages);
          disposers.push(() => renderer.dispose());
          if (box) renderer.viewport = box;
          renderer.pixelRatio = ratio;
          renderer.render(f);
          return renderer.backendActive;
        };

  try {
    // The DOM mode zooms one mesh, so the batch is that mesh alone; the canvas
    // mode draws the whole frame as one job.
    const zoomFrame: PosedFrame =
      mode === 'dom' ? { order: frame.order.filter((slot) => slot.kind === 'mesh' && slot.slot === ZOOM_SLOT) } : frame;
    if (zoomFrame.order.length === 0) throw new Error(`zoomBufferProbe: ${RIG} has no mesh ${ZOOM_SLOT}`);

    // Before: the full frame at ratio 1.
    const before = root();
    draw(before, 1, frame);
    const referenceInk = ink(before);

    // The zoom, through what this engine grants.
    const box = mode === 'canvas' ? squareBox(zoomFrame) : undefined;
    const size = box ?? extent(zoomFrame);
    const ratio = ZOOMED_LONG_SIDE / Math.max(size.width, size.height);
    const zoomed = root();
    const backend = draw(zoomed, ratio, zoomFrame, box);
    const stats = { ...gpu.stats };
    const buffer = {
      width: blitter.canvas.width,
      height: blitter.canvas.height,
      granted: blitter.gl.drawingBufferWidth === blitter.canvas.width && blitter.gl.drawingBufferHeight === blitter.canvas.height,
    };

    // The same zoom under a cap a quarter of that buffer's area: another tiling.
    const cappedArea = Math.floor((buffer.width * buffer.height) / 4);
    const capped = root();
    gpu.limitForTesting({ area: cappedArea });
    let cappedBackend: string;
    let cappedStats: typeof stats;
    try {
      cappedBackend = draw(capped, ratio, zoomFrame, box);
      cappedStats = { ...gpu.stats };
    } finally {
      gpu.limitForTesting(null);
    }
    const zoomedCompare = diffRoots(zoomed, capped);
    // The rect the blitter is asked for: the DOM mode's mesh raster (its canvas
    // carries 25% slack beyond it), the canvas mode's whole backing.
    const largest =
      mode === 'dom'
        ? { width: Math.ceil(size.width * ratio), height: Math.ceil(size.height * ratio) }
        : { width: canvasesOf(zoomed)[0].width, height: canvasesOf(zoomed)[0].height };
    const want = { width: largest.width + GUTTER * 2, height: largest.height + GUTTER * 2 };
    // Give the zoomed canvases' memory back before anything else is drawn:
    // two of them hold over 200 MB, and the next draws do not need them.
    for (const canvas of [...canvasesOf(zoomed), ...canvasesOf(capped)]) {
      canvas.width = 0;
      canvas.height = 0;
    }
    const got = grantedBuffer(want.width, want.height);

    // After: the same ratio-1 frame on a fresh renderer, so every part is rastered again.
    const after = root();
    draw(after, 1, frame);
    const afterCompare = diffRoots(before, after);

    return {
      backend,
      width: largest.width,
      height: largest.height,
      granted: got.width >= want.width && got.height >= want.height,
      grantedWidth: got.width,
      grantedHeight: got.height,
      bufferWidth: buffer.width,
      bufferHeight: buffer.height,
      bufferGranted: buffer.granted,
      passes: stats.passes,
      pieces: stats.pieces,
      tiledJobs: stats.tiledJobs,
      cappedBackend,
      cappedArea,
      cappedPasses: cappedStats.passes,
      cappedPieces: cappedStats.pieces,
      cappedTiledJobs: cappedStats.tiledJobs,
      zoomedDiff: zoomedCompare.diff,
      zoomedPixels: zoomedCompare.pixels,
      zoomedMaxDelta: zoomedCompare.maxDelta,
      afterDiff: afterCompare.diff,
      afterPixels: afterCompare.pixels,
      afterCanvases: afterCompare.canvases,
      afterMaxDelta: afterCompare.maxDelta,
      referenceInk,
    };
  } finally {
    for (const dispose of disposers) dispose();
    for (const r of roots) r.remove();
    assets.dispose();
  }
}

export { type CapCase, type CapCheck, type CapIdentityResult, capIdentityProbe } from './zoomBuffer/capIdentity';
