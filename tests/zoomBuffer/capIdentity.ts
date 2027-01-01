import { CanvasRenderer } from '../../src/CanvasRenderer';
import { DomRenderer } from '../../src/DomRenderer';
import { getMeshGlBlitter } from '../../src/MeshGlBlitter';
import type { PosedFrame } from '../../src/posedFrame';
import { frameAt, loadRig } from '../rigFrames';
import { POSE, RIG, ZOOM_SLOT, makeRoot, squareBox } from './fixture';
import { diffRoots } from './pixels';

/**
 * Past the grant, the blitter draws in passes and tiles instead of falling to
 * canvas2d (#245) — and a pixel must not depend on either (#187's rule: each
 * job is rastered in its own rect). This draws the same frames twice, on two
 * renderers of one kind: once with the blitter's real limits, which hold every
 * frame in one pass, and once under a test-only cap on the granted buffer
 * (`limitForTesting`) far below the fixture's size. The capped renderer must
 * stay on WebGL on every frame and its canvases must be the uncapped ones,
 * exactly.
 *
 * The caps are derived from a dry run's jobs, never written as numbers:
 *
 * - **passes**: the buffer's width and height just hold the largest job with
 *   its gutter (on the blitter's 32 px placement grid), so every job fits
 *   whole and the batch cannot fit one buffer.
 * - **tile**: the buffer's area is that of a square half the largest job's
 *   long side, so that job is tiled; the blitter finds the buffer itself, as
 *   it does under a browser's area cap. The batch is that job alone (the DOM
 *   mode), or the whole frame, which the canvas mode draws as one job.
 * - **mixed**: the DOM mode's whole frame in a buffer that just holds the
 *   second-largest job (on the same grid) and not the largest, so a tiled job
 *   and a whole one share the passes.
 *
 * `plant: 'no-tiling'` is the planted control: the blitter declines a job
 * larger than the buffer instead of tiling it, which is what it did before
 * #245, so the checks must fail by name.
 */
export type CapCase = 'passes' | 'tile' | 'mixed';

export interface CapCheck {
  name: string;
  pass: boolean;
  detail: string;
}

interface Size {
  width: number;
  height: number;
}

export interface CapIdentityResult {
  mode: 'dom' | 'canvas';
  cap: CapCase;
  plant: 'none' | 'no-tiling';
  /** The cap applied to the capped renderer's buffer. */
  limits: { area?: number; width?: number; height?: number };
  /** The largest job of the dry run, and the largest smaller than it, device px. */
  largest: Size;
  second: Size;
  /** Per frame: the capped draw's backend, jobs, passes, pieces and tiled jobs, the reference's passes, and the comparison. */
  perFrame: {
    time: number;
    backend: string;
    jobs: number;
    passes: number;
    pieces: number;
    tiledJobs: number;
    referencePasses: number;
    diff: number;
    pixels: number;
    maxDelta: number;
  }[];
  checks: CapCheck[];
}

const CAP_TIMES = [0, 0.3, 0.6, 0.9, 1.2];
/** A fractional ratio, so that the vertices sit off the pixel grid. */
const CAP_RATIO = 1.75;
const GUTTERS = 2;
/** The blitter's placement grid (ALIGN in MeshGlBlitter.ts): a side cap below it is floored to it. */
const GRID = 32;

const longOf = (s: Size): number => Math.max(s.width, s.height);

export async function capIdentityProbe(mode: 'dom' | 'canvas', cap: CapCase, plant: 'none' | 'no-tiling' = 'none'): Promise<CapIdentityResult> {
  const gpu = getMeshGlBlitter();
  if (!gpu) throw new Error('capIdentityProbe: WebGL unavailable');
  if (mode === 'canvas' && cap !== 'tile') throw new Error(`capIdentityProbe: the canvas mode draws one job; no ${cap} case`);
  const assets = await loadRig(RIG);
  const roots: HTMLElement[] = [];
  const disposers: Array<() => void> = [];
  const originalFlush = gpu.flush;
  const originalFlushFrame = gpu.flushFrame;
  try {
    const frames = CAP_TIMES.map((time) => frameAt(assets, POSE.animation, time));
    const select = (f: PosedFrame): PosedFrame =>
      mode === 'dom' && cap === 'tile' ? { order: f.order.filter((slot) => slot.kind === 'mesh' && slot.slot === ZOOM_SLOT) } : f;

    const make = () => {
      const r = makeRoot();
      roots.push(r);
      if (mode === 'dom') {
        const renderer = new DomRenderer(r, assets.regionImages, assets.pageImages);
        disposers.push(() => renderer.dispose());
        renderer.pixelRatio = CAP_RATIO;
        return { root: r, draw: (f: PosedFrame) => (renderer.render(f), renderer.meshBackendActive as string) };
      }
      const renderer = new CanvasRenderer(r, assets.pageImages);
      disposers.push(() => renderer.dispose());
      renderer.pixelRatio = CAP_RATIO;
      // One stage box, so the canvas is one size on every frame.
      renderer.viewport = squareBox(frames[frames.length - 1]);
      return { root: r, draw: (f: PosedFrame) => (renderer.render(f), renderer.backendActive as string) };
    };

    // A dry run on a throwaway renderer measures the jobs the caps are derived from.
    const sizes: Size[] = [];
    gpu.flush = function (jobs) {
      for (const job of jobs) sizes.push({ width: job.width, height: job.height });
      return originalFlush.call(this, jobs);
    };
    gpu.flushFrame = function (job) {
      sizes.push({ width: job.width, height: job.height });
      return originalFlushFrame.call(this, job);
    };
    gpu.limitForTesting(null);
    const dry = make();
    for (const f of frames) dry.draw(select(f));
    gpu.flush = originalFlush;
    gpu.flushFrame = originalFlushFrame;

    const empty: Size = { width: 0, height: 0 };
    const largest = sizes.reduce((a, b) => (longOf(b) > longOf(a) ? b : a), empty);
    const long = longOf(largest);
    const second = sizes.filter((s) => longOf(s) < long).reduce((a, b) => (longOf(b) > longOf(a) ? b : a), empty);
    const grid = (v: number) => Math.ceil(v / GRID) * GRID;
    const limits: CapIdentityResult['limits'] =
      cap === 'passes'
        ? { width: grid(largest.width + GUTTERS), height: grid(largest.height + GUTTERS) }
        : cap === 'tile'
          ? { area: (Math.ceil(long / 2) + GUTTERS) ** 2 }
          : { width: grid(second.width + GUTTERS), height: grid(second.height + GUTTERS) };

    const reference = make();
    const capped = make();
    const perFrame: CapIdentityResult['perFrame'] = [];
    for (let i = 0; i < frames.length; i++) {
      const f = select(frames[i]);
      gpu.limitForTesting(null);
      gpu.stats = { jobs: 0, passes: 0, pieces: 0, tiledJobs: 0 };
      reference.draw(f);
      const referencePasses = gpu.stats.passes;
      gpu.limitForTesting({ ...limits, tiling: plant !== 'no-tiling' });
      gpu.stats = { jobs: 0, passes: 0, pieces: 0, tiledJobs: 0 };
      const backend = capped.draw(f);
      const stats = { ...gpu.stats };
      gpu.limitForTesting(null);
      const d = diffRoots(reference.root, capped.root);
      perFrame.push({ time: CAP_TIMES[i], backend, ...stats, referencePasses, diff: d.diff, pixels: d.pixels, maxDelta: d.maxDelta });
    }

    const checks: CapCheck[] = [];
    const check = (name: string, pass: boolean, detail: string) => checks.push({ name, pass, detail });
    const first = perFrame[0];
    check('reference: one pass on every frame that drew', perFrame.every((p) => p.referencePasses <= 1), perFrame.map((p) => p.referencePasses).join(','));
    check(
      'cap: below what the uncapped draw used',
      (limits.area ?? Infinity) < (largest.width + GUTTERS) * (largest.height + GUTTERS) || (limits.width ?? Infinity) < 512 || (limits.height ?? Infinity) < largest.height + GUTTERS,
      JSON.stringify({ limits, largest, second }),
    );
    check('webgl on every frame', perFrame.every((p) => p.backend === 'webgl'), perFrame.map((p) => p.backend).join(','));
    if (cap === 'passes') {
      check('passes: the first frame is drawn in several passes', first.passes > 1, `passes ${first.passes}`);
      check('passes: no job is tiled', perFrame.every((p) => p.tiledJobs === 0), perFrame.map((p) => p.tiledJobs).join(','));
    } else {
      check(`${cap}: the first frame tiles a job`, first.tiledJobs >= 1 && first.pieces >= 4, `tiled ${first.tiledJobs}, pieces ${first.pieces}, passes ${first.passes}`);
    }
    if (cap === 'mixed') {
      check('mixed: tiles and whole jobs share the passes', second.width > 0 && first.tiledJobs < first.jobs && first.passes > 1, `jobs ${first.jobs}, tiled ${first.tiledJobs}, passes ${first.passes}`);
    }
    check('identical: part canvases', perFrame.every((p) => p.diff === 0 && p.pixels > 0), perFrame.map((p) => `${p.diff}/${p.pixels}`).join(','));
    return { mode, cap, plant, limits, largest, second, perFrame, checks };
  } finally {
    gpu.flush = originalFlush;
    gpu.flushFrame = originalFlushFrame;
    gpu.limitForTesting(null);
    for (const dispose of disposers) dispose();
    for (const r of roots) r.remove();
    assets.dispose();
  }
}
