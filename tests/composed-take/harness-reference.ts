import { CanvasRenderer, RigPlayer, loadModel, type CanvasViewport, type PosedFrame } from '../../src/index.js';
import { alpha, compare, geometry, pixels, subset } from './harness-pixels.js';
import type { Backend, Point, Take, TranslationDial } from './harness-types.js';

export type RenderedResult = {
  order: ReturnType<typeof geometry>;
  viewport: CanvasViewport | null;
  backend: Backend;
  clipCount: number;
  pixels: ImageData;
};

export interface ReferenceContext {
  take(): Take;
  rendered(ms?: number, isolate?: readonly string[]): RenderedResult;
  tick(ms: number): void;
  showCropReference(image: ImageData): void;
  poseBytes(player?: RigPlayer): string;
}

export async function makeOrdinary(modelUrl: string, animation: string, backend: Backend) {
  const assets = await loadModel({ modelUrl, regions: 'none', setsUrl: null, crossOrigin: 'anonymous' });
  if (!assets.stage) throw new Error('Reference control has no stage');
  const stage = assets.stage;
  const player = new RigPlayer(document.createElement('div'), assets, { mode: 'canvas' });
  const renderer = player.renderer as CanvasRenderer;
  renderer.backend = backend;
  renderer.pixelRatio = 1;
  renderer.viewport = stage;
  player.play(animation, { loop: true });

  return {
    assets,
    player,
    renderer,
    stage,
    dispose() {
      player.dispose();
      assets.dispose();
    },
  };
}

export type OrdinaryReference = Awaited<ReturnType<typeof makeOrdinary>>;

export function createReferenceHelpers(ctx: ReferenceContext, getOrdinary: () => OrdinaryReference | undefined) {
  const requireOrdinary = () => {
    const ordinary = getOrdinary();
    if (!ordinary) throw new Error('Open the reference first');
    return ordinary;
  };

  function referenceGeometry(time: number) {
    const ordinary = requireOrdinary();
    ordinary.player.seek(time);
    return geometry(ordinary.player.posedFrame());
  }

  function dialReference(time: number, dials: readonly (TranslationDial & { value: number })[]) {
    const { player } = requireOrdinary();
    player.adjust = locals => {
      for (const { bone, channel, value } of dials) locals.bone(bone)[channel] = value;
    };
    player.seek(time);
    return geometry(player.posedFrame());
  }

  function fixedReference(time: number) {
    const ordinary = requireOrdinary();
    ordinary.player.seek(time);
    ordinary.player.draw();
    return {
      ...compare(pixels(ctx.take().canvas), pixels(ordinary.renderer.canvas)),
      backend: ordinary.renderer.backendActive,
    };
  }

  function stockClipReference(time: number, figure: readonly string[]) {
    const { player, renderer: stock } = requireOrdinary();
    const composed = ctx.take().player.renderer as CanvasRenderer;
    player.seek(time);
    const source = player.posedFrame();
    return ([['figure', figure], ['scene', undefined]] as const).map(([view, slots]) => {
      stock.render(slots ? subset(source, slots) : source);
      const actual = ctx.rendered(0, slots);
      const expected = pixels(stock.canvas);
      return {
        view,
        viewport: actual.viewport,
        backends: [actual.backend, stock.backendActive],
        clipCounts: [actual.clipCount, stock.clipCount],
        reused: [composed.framesReused, stock.framesReused],
        ...compare(actual.pixels, expected),
        ...alpha(expected),
      };
    });
  }

  function livePose(bones: readonly string[], player = ctx.take().player) {
    return {
      trackTime: player.time,
      animationTime: player.entry(0)?.animationTime,
      bytes: ctx.poseBytes(player),
      bones: bones.map(name => player.bone(name)),
    };
  }

  function liveReference(frames: number, ms: number, bones: readonly string[]) {
    const { player } = requireOrdinary();
    for (let i = 0; i < frames; i++) player.advance(ms / 1000);
    return livePose(bones, player);
  }

  function planeReferences(time: number, planes: readonly { slots: readonly string[]; shift: Point }[]) {
    const { player, renderer, stage } = requireOrdinary();
    player.seek(time);
    const frame = player.posedFrame();
    try {
      return planes.map(({ slots, shift }) => {
        renderer.viewport = { ...stage, x: stage.x - shift.x, y: stage.y + shift.y };
        renderer.render(subset(frame, slots));
        const actual = ctx.rendered(0, slots);
        return {
          slots,
          shift,
          actualBackend: actual.backend,
          referenceBackend: renderer.backendActive,
          ...compare(actual.pixels, pixels(renderer.canvas)),
          ...alpha(actual.pixels),
        };
      });
    } finally {
      renderer.viewport = stage;
      ctx.tick(0);
    }
  }

  function cropComparison(actual: RenderedResult, wide: ImageData, wideBackend: Backend, stage?: ImageData) {
    return {
      ...compare(actual.pixels, wide),
      stage: stage ? compare(actual.pixels, stage) : null,
      actualBackend: actual.backend,
      wideBackend,
    };
  }

  function cropReference(time: number, shift: Point, figure: readonly string[]) {
    const ordinary = requireOrdinary();
    ordinary.player.seek(time);
    const original = ordinary.player.posedFrame();
    const { stage } = ordinary;
    const pad = 32;
    const wide = new CanvasRenderer(document.createElement('div'), ordinary.assets.pageImages);
    try {
      const view = { ...stage, x: stage.x - shift.x, y: stage.y + shift.y };
      wide.viewport = {
        x: view.x - pad,
        y: view.y - pad,
        width: view.width + 2 * pad,
        height: view.height + 2 * pad,
      };
      wide.pixelRatio = 1;
      wide.backend = ordinary.renderer.backend;
      const slice = () => wide.canvas.getContext('2d')!.getImageData(pad, pad, stage.width, stage.height);
      const stageControl = (frame: PosedFrame) => {
        if (wide.backend !== 'canvas2d') return undefined;
        ordinary.renderer.viewport = view;
        ordinary.renderer.render(frame);
        return pixels(ordinary.renderer.canvas);
      };
      wide.render(original);
      const full = slice();
      const actual = ctx.rendered();
      ctx.showCropReference(full);
      const scene = cropComparison(actual, full, wide.backendActive, stageControl(original));
      const isolated = ctx.rendered(0, figure);
      const sourceFigure = subset(original, figure);
      wide.render(sourceFigure);
      const fullFigure = slice();
      const actor = cropComparison(isolated, fullFigure, wide.backendActive, stageControl(sourceFigure));

      const early = new ImageData(new Uint8ClampedArray(fullFigure.data), fullFigure.width, fullFigure.height);
      for (let y = 0; y < early.height; y++) {
        for (let x = 0; x < early.width; x++) {
          if (x >= shift.x && x < shift.x + early.width && y >= shift.y && y < shift.y + early.height) continue;
          const start = (y * early.width + x) * 4;
          early.data.fill(0, start, start + 4);
        }
      }
      const earlyCrop = compare(early, fullFigure);
      ctx.tick(0);
      return { scene, actor, earlyCrop, source: geometry(original), alpha: alpha(fullFigure) };
    } finally {
      ordinary.renderer.viewport = stage;
      wide.dispose();
    }
  }

  return {
    referenceGeometry,
    dialReference,
    fixedReference,
    stockClipReference,
    livePose,
    liveReference,
    planeReferences,
    cropReference,
  };
}
