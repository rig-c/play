import { frameAt, loadRig, poseAt } from '../rigFrames';
import { makeGlRoot } from './stage';
import { CanvasRenderer } from '../../src/CanvasRenderer';
import { rigidPageSource } from './cutRule';
import { libraryKindContext, PMA_STAGE, pmaScene } from './pma';
import { withPmaSlots } from './pmaFixture';
import { type ModelAssets, RigPlayer } from '../../src/index';

export interface CanvasCountersProbeResult {
  topology: Array<{ slot: string; blend: string; triangles: number }>;
  expectedTriangles: number;
  cases: Array<{ backend: string; active: string; first: { blends: number; triangles: number }; held: { blends: number; triangles: number; reused: number }; changed: { blends: number; triangles: number }; authored: { blends: number; triangles: number } }>;
}

export interface CanvasPmaStageResult {
  backend: string;
  pagePma: boolean;
  allSlotsPma: boolean;
  regions: number;
  meshes: number;
  triangles: number;
  expectedTriangles: number;
  sourceAudit: { sources: number; mismatches: number; alphaMismatches: number; correctedTexels: number } | null;
}

export interface CanvasContractProbeResult {
  swaps: Array<{ mode: string; ratio: number; clipping: boolean; applied: number; skipped: number }>;
  viewport: Array<{ width: number; height: number; cssWidth: string; cssHeight: string; transform: string; realloc: number }>;
  reserved: CanvasContractProbeResult['viewport'];
  clips: Array<{ applied: number; skipped: number; reused: number; changedPixels: number }>;
  fallback: { backend: string; draws: number; triangles: number; changedPixels: number; samples: number[][]; frameTints: number[][] };
}

/** Exact counters over real un-clipped quads and meshes, including a held redraw. */
export async function canvasCountersProbe(): Promise<CanvasCountersProbeResult> {
  const assets = await loadRig('glow-packed', { regions: 'none' });
  const frame = frameAt(assets, 'burn', 0.2);
  const topology = frame.order.map((s) => ({ slot: s.slot, blend: s.blend, triangles: s.kind === 'region' ? 2 : s.triangles.length / 3 }));
  const expectedTriangles = topology.reduce((sum, s) => sum + s.triangles, 0);
  const cases: CanvasCountersProbeResult['cases'] = [];
  try {
    for (const backend of ['webgl', 'canvas2d'] as const) {
      const root = makeGlRoot();
      const renderer = new CanvasRenderer(root, assets.pageImages);
      renderer.backend = backend;
      try {
        renderer.render(frame);
        const first = { blends: renderer.blendFlushes, triangles: renderer.trianglesDrawn };
        renderer.render(frame);
        const held = { blends: renderer.blendFlushes, triangles: renderer.trianglesDrawn, reused: renderer.framesReused };
        renderer.render(frameAt(assets, 'burn', 0.3));
        const changed = { blends: renderer.blendFlushes, triangles: renderer.trianglesDrawn };
        const authored = frameAt(assets, 'canary', 0.2);
        renderer.render({ order: authored.order.filter((s) => ['halo', 'body', 'plate'].includes(s.slot)) });
        cases.push({ backend, active: renderer.backendActive, first, held, changed, authored: { blends: renderer.blendFlushes, triangles: renderer.trianglesDrawn } });
      } finally { renderer.dispose(); root.remove(); }
    }
  } finally { assets.dispose(); }
  return { topology, expectedTriangles, cases };
}

let publicPmaRenderer: CanvasRenderer | null = null;

/** The existing premultiplied artwork fixture through the one-canvas mode. */
export async function canvasPmaStage(page: 'straight' | 'pma', backend: 'webgl' | 'canvas2d'): Promise<CanvasPmaStageResult> {
  publicPmaRenderer?.dispose();
  const source = await rigidPageSource();
  const scene = await pmaScene({ page, backend, animation: 'walk', time: 1.2, skeleton: 'pro', pageScale: 1 });
  const posed = frameAt(source.assets, 'walk', 1.2);
  const frame = page === 'pma' ? withPmaSlots(posed) : posed;
  let stage = document.getElementById('public-pma-stage');
  if (!stage) {
    stage = document.createElement('div');
    stage.id = 'public-pma-stage';
    stage.style.cssText = `position: absolute; left: 0; top: 0; overflow: hidden; width: ${PMA_STAGE.width}px; height: ${PMA_STAGE.height}px; background: ${PMA_STAGE.background};`;
    document.body.append(stage);
  }
  stage.replaceChildren();
  const root = document.createElement('div');
  root.style.cssText = `position: absolute; left: ${PMA_STAGE.originX}px; top: ${PMA_STAGE.originY}px; transform-origin: 0 0; transform: scale(${PMA_STAGE.scale});`;
  stage.append(root);
  const sources = new Set<CanvasImageSource>();
  const renderer = new CanvasRenderer(root, scene.pageImages);
  publicPmaRenderer = renderer;
  try {
    renderer.backend = backend;
    renderer.pixelRatio = (window.devicePixelRatio || 1) * PMA_STAGE.scale;
    const ctx = renderer.canvas.getContext('2d');
    if (!ctx) throw new Error('canvas renderer has no 2d context');
    const drawImage = ctx.drawImage;
    const draw = drawImage.bind(ctx);
    if (backend === 'canvas2d') {
      ctx.drawImage = (image: CanvasImageSource, ...coordinates: number[]): void => {
        sources.add(image);
        if (coordinates.length === 2) draw(image, coordinates[0], coordinates[1]);
        else if (coordinates.length === 4) draw(image, coordinates[0], coordinates[1], coordinates[2], coordinates[3]);
        else if (coordinates.length === 8) draw(image, coordinates[0], coordinates[1], coordinates[2], coordinates[3], coordinates[4], coordinates[5], coordinates[6], coordinates[7]);
        else throw new Error(`drawImage received ${coordinates.length} coordinates`);
      };
    }
    try { renderer.render(frame); } finally { ctx.drawImage = drawImage; }
  } catch (error) {
    renderer.dispose();
    publicPmaRenderer = null;
    root.remove();
    throw error;
  }
  let sourceAudit: CanvasPmaStageResult['sourceAudit'] = null;
  if (backend === 'canvas2d') {
    // Independent of straightAlphaSource: read the PMA page through the
    // library's canvas kind, divide RGB mathematically, then let the same
    // browser store it. Compare against the source actually passed to
    // drawImage, rather than a reference drawn by another renderer sharing
    // the same missed flag. Reading a source canvas directly avoids another
    // canvas-to-canvas round trip and its platform-specific quantization.
    const width = scene.image.naturalWidth, height = scene.image.naturalHeight;
    const raw = libraryKindContext(width, height);
    raw.drawImage(scene.image, 0, 0);
    const input = raw.getImageData(0, 0, width, height);
    const expected = new Uint8ClampedArray(input.data);
    let correctedTexels = 0;
    if (page === 'pma') {
      for (let i = 0; i < expected.length; i += 4) {
        const alpha = expected[i + 3];
        let changed = false;
        for (let c = 0; c < 3; c++) {
          const before = expected[i + c];
          expected[i + c] = alpha === 0 ? 0 : Math.round(before * 255 / alpha);
          changed ||= expected[i + c] !== before;
        }
        if (changed) correctedTexels++;
      }
    }
    const scratch = libraryKindContext(width, height);
    scratch.putImageData(new ImageData(expected, width, height), 0, 0);
    const stored = page === 'pma' ? scratch.getImageData(0, 0, width, height).data : input.data;
    let mismatches = 0, alphaMismatches = 0;
    for (const source of sources) {
      let actual: Uint8ClampedArray;
      if (source instanceof HTMLCanvasElement) {
        const sourceCtx = source.getContext('2d');
        if (!sourceCtx) throw new Error('PMA source canvas has no 2d context');
        actual = sourceCtx.getImageData(0, 0, width, height).data;
      } else {
        const read = libraryKindContext(width, height);
        read.drawImage(source, 0, 0);
        actual = read.getImageData(0, 0, width, height).data;
      }
      for (let i = 0; i < actual.length; i++) {
        if (actual[i] !== stored[i]) mismatches++;
        if (i % 4 === 3 && actual[i] !== input.data[i]) alphaMismatches++;
      }
    }
    sourceAudit = { sources: sources.size, mismatches, alphaMismatches, correctedTexels };
  }
  return {
    backend: renderer.backendActive,
    pagePma: scene.layout[0].pma ?? false,
    allSlotsPma: frame.order.every((s) => s.pma),
    regions: frame.order.filter((s) => s.kind === 'region').length,
    meshes: frame.order.filter((s) => s.kind === 'mesh').length,
    triangles: renderer.trianglesDrawn,
    expectedTriangles: frame.order.reduce((sum, s) => sum + (s.kind === 'region' ? 2 : s.triangles.length / 3), 0),
    sourceAudit,
  };
}

/** Public canvas contracts left uncovered by the audit's items 6–9. */
export async function canvasContractProbe(): Promise<CanvasContractProbeResult> {
  const figure = await loadRig('figure');
  const duo = await loadRig('duo');
  const roots: HTMLElement[] = [];
  const renderers: CanvasRenderer[] = [];
  const root = (): HTMLElement => {
    const el = makeGlRoot();
    roots.push(el);
    return el;
  };
  const canvas = (assets: ModelAssets): CanvasRenderer => {
    const renderer = new CanvasRenderer(root(), assets.pageImages);
    renderer.backend = 'canvas2d';
    renderer.pixelRatio = 1;
    renderers.push(renderer);
    return renderer;
  };
  const player = new RigPlayer(root(), figure);
  try {
    player.play('window');
    player.seek(0.5);
    player.renderer.pixelRatio = 0.25;
    player.renderer.clipping = false;
    player.draw();
    const swaps: CanvasContractProbeResult['swaps'] = [];
    const swapRead = (): void => {
      const r = player.renderer;
      swaps.push({ mode: player.mode, ratio: r.pixelRatio, clipping: r.clipping, applied: r.clipCount, skipped: r.clipSkipCount });
    };
    swapRead();
    player.mode = 'canvas';
    swapRead();
    player.mode = 'dom';
    swapRead();
    player.renderer.pixelRatio = 0.5;
    player.renderer.clipping = true;
    player.mode = 'canvas';
    swapRead();
    player.mode = 'dom';
    swapRead();

    const snapshot = (r: CanvasRenderer): CanvasContractProbeResult['viewport'][number] => ({
      width: r.canvas.width, height: r.canvas.height,
      cssWidth: r.canvas.style.width, cssHeight: r.canvas.style.height,
      transform: r.canvas.style.transform, realloc: r.canvasReallocCount,
    });
    const frame = frameAt(duo, 'shift', 0);
    const pinned = canvas(duo);
    pinned.pixelRatio = 2;
    pinned.viewport = { x: -10.25, y: 20.25, width: 41.5, height: 31.5 };
    pinned.render(frame);
    const viewport = [snapshot(pinned)];
    pinned.render({ order: [] });
    viewport.push(snapshot(pinned));
    pinned.viewport = { x: -200, y: 0, width: 400, height: 200 };
    pinned.render(frame);
    viewport.push(snapshot(pinned));

    const preallocated = canvas(duo);
    preallocated.reserve({ x: -200, y: 0, width: 400, height: 200 });
    preallocated.render(frame);
    const reserved = [snapshot(preallocated)];
    preallocated.reserve({ x: 0, y: 90, width: 10, height: 10 });
    preallocated.render({ order: [] });
    reserved.push(snapshot(preallocated));
    preallocated.reserve({ x: -200, y: 0, width: 450, height: 200 });
    preallocated.render(frame);
    reserved.push(snapshot(preallocated));

    const pixels = (r: CanvasRenderer): Uint8ClampedArray => {
      const ctx = r.canvas.getContext('2d');
      if (!ctx) throw new Error('canvas contract probe needs canvas2d');
      return ctx.getImageData(0, 0, r.canvas.width, r.canvas.height).data;
    };
    const changed = (a: Uint8ClampedArray, b: Uint8ClampedArray): number => {
      if (a.length !== b.length) throw new Error('canvas contract raster sizes differ');
      let n = 0;
      for (let i = 0; i < a.length; i += 4) {
        if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2] || a[i + 3] !== b[i + 3]) n++;
      }
      return n;
    };
    const clipping = canvas(figure);
    const clippedFrame = frameAt(figure, 'window', 0.5);
    clipping.render(clippedFrame);
    const clippedPixels = pixels(clipping);
    const clips: CanvasContractProbeResult['clips'] = [];
    const clipRead = (): void => {
      clips.push({ applied: clipping.clipCount, skipped: clipping.clipSkipCount, reused: clipping.framesReused, changedPixels: changed(clippedPixels, pixels(clipping)) });
    };
    clipRead();
    clipping.render(clippedFrame);
    clipRead();
    clipping.clipping = false;
    clipping.render(clippedFrame);
    clipRead();
    clipping.render(clippedFrame);
    clipRead();
    clipping.clipping = true;
    clipping.render(clippedFrame);
    clipRead();

    const fallback = canvas(duo);
    fallback.viewport = { x: -200, y: 0, width: 400, height: 200 };
    fallback.render(frame);
    const untinted = pixels(fallback);
    const tintedFrame = poseAt(duo, 'shift', 0, { color: [0.25, 0.5, 0.75, 1] }).frame;
    fallback.render(tintedFrame);
    const tinted = pixels(fallback);
    // The authored ramp is opaque grey; sample its centre in each tier, well
    // inside the silhouettes, at world (-90,100) and (90,100).
    const samples = [110, 290].map((x) => Array.from(tinted.slice((100 * fallback.canvas.width + x) * 4, (100 * fallback.canvas.width + x) * 4 + 4)));
    return { swaps, viewport, reserved, clips, fallback: {
      backend: fallback.backendActive, draws: fallback.drawCalls, triangles: fallback.trianglesDrawn,
      changedPixels: changed(untinted, tinted), samples, frameTints: tintedFrame.order.map((s) => [...s.tint]),
    } };
  } finally {
    player.dispose();
    for (const r of renderers) r.dispose();
    for (const el of roots) el.remove();
    figure.dispose();
    duo.dispose();
  }
}
