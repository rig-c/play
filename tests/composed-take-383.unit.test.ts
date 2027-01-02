import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { CanvasRenderer } from '../src/CanvasRenderer.js';
import {
  bindSceneCamera, ComposedTakeError, mountComposedTake, renderSceneCameraFrame,
  type ComposedTakeOptions, type SceneCameraFrame,
} from '../src/composed-take.js';
import type { PosedFrame, PosedRegion } from '../src/posedFrame.js';

const stage = { x: -64, y: 0, width: 128, height: 128 };
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const hasCode = (code: ComposedTakeError['code']) => (error: unknown) =>
  error instanceof ComposedTakeError && error.code === code;
const fixture = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const jsonUrl = (source: unknown) => 'data:application/json,' + encodeURIComponent(JSON.stringify(source));

function reportFor(sha256: string) {
  const report = JSON.parse(fixture('./fixtures/scene-camera/linear.report.json'));
  report.camera.model_sha256 = sha256;
  return report;
}

test('a parsed report must declare its format and camera on the report itself', () => {
  const model = { sha256: digest('model'), stage, animations: [{ name: 'idle', duration: 4 }] };
  const report = reportFor(model.sha256);
  assert.equal(bindSceneCamera({ spec: 'spine-parts-scene-report/1' }, model), null);
  for (const value of [
    Object.create({ spec: 'spine-parts-scene-report/1' }),
    Object.assign(Object.create({ camera: report.camera }), { spec: report.spec, canvas: report.canvas }),
    Object.assign(Object.create({ canvas: report.canvas }), { spec: report.spec, camera: report.camera }),
  ]) {
    assert.throws(() => bindSceneCamera(value, model), hasCode('SCENE_CAMERA_REPORT_INVALID'));
  }
});

test('own prototype-like animation names wrap and retain the terminal endpoint', () => {
  const names = ['__proto__', 'constructor'];
  const model = { sha256: digest('model'), stage, animations: names.map(name => ({ name, duration: 4 })) };
  const report = reportFor(model.sha256);
  const track = report.camera.tracks.idle;
  report.camera.tracks = Object.fromEntries(names.map(name => [name, track]));
  const camera = bindSceneCamera(report, model);
  assert.ok(camera);
  for (const name of names) {
    const at = (seconds: number): SceneCameraFrame | null => camera.sample(name, { basis: 'compiled', seconds });
    assert.deepEqual(at(4.25), at(0.25));
    assert.equal(at(4)?.compiledSeconds, 0);
    assert.equal(camera.sample(name, { endpoint: 'terminal' })?.compiledSeconds, 4);
    for (const seconds of [NaN, Infinity, -1]) {
      assert.throws(() => at(seconds), hasCode('SCENE_CAMERA_CLOCK_INVALID'));
    }
  }
  const sparse = new Array<typeof model.animations[number]>(1);
  const invalidLists = [[], sparse, ...[-1, NaN, Infinity].map(duration => [{ name: names[0], duration }])];
  for (const animations of invalidLists) {
    assert.throws(() => bindSceneCamera(report, { ...model, animations }), hasCode('SCENE_CAMERA_CLIP_MISMATCH'));
  }
});

const renderView: SceneCameraFrame = {
  animation: 'idle', authoredSeconds: 0, compiledSeconds: 0, loop: true,
  pan: [0, 0], zoom: 2, viewWorld: { x: -32, y: 32, width: 64, height: 64 },
  output: { width: 128, height: 128 },
};
const region: PosedRegion = {
  slot: 'plate', kind: 'region', region: 'plate', z: 0, blend: 'Normal',
  page: 'page', pma: false, tint: [1, 1, 1, 1], uvs: [0, 1, 0, 0, 1, 0, 1, 1],
  corners: [0, 0, 0, 1, 1, 1, 1, 0],
};

test('scene rendering refuses projection overflow before touching the renderer', () => {
  const renders: PosedFrame[] = [];
  const renderer = { viewport: stage, pixelRatio: 3, render: (pose: PosedFrame) => renders.push(pose) };
  const draw = (pose: PosedFrame, view = renderView, backing?: { width: number; height: number }) =>
    renderSceneCameraFrame(renderer as unknown as CanvasRenderer, pose, view, backing);
  draw({ order: [] });
  draw({ order: [region] });
  assert.deepEqual(renders[1].order[0], { ...region, corners: [64, -192, 64, -190, 66, -190, 66, -192] });
  assert.throws(() => draw({ order: new Array(1) }), hasCode('COMPOSED_SLOT_PARTITION'));
  for (const width of [0, -1, NaN, Infinity, 2 ** 32]) {
    assert.throws(() => draw({ order: [] }, renderView, { width, height: 128 }), hasCode('SCENE_CAMERA_VIEW_INVALID'));
  }
  assert.throws(() => draw({ order: [{ ...region, corners: [Number.MAX_VALUE, ...region.corners.slice(1)] }] }),
    hasCode('SCENE_CAMERA_VIEW_INVALID'));
  const clip = { inverse: false, convex: true, polygon: [0, 0, Number.MAX_VALUE, 0, 0, 1] };
  assert.throws(() => draw({ order: [{ ...region, clip }] }), hasCode('SCENE_CAMERA_VIEW_INVALID'));
  assert.equal(renders.length, 2);
  assert.equal(renderer.viewport, stage);
  assert.equal(renderer.pixelRatio, 3);
});

test('explicit displacement axes survive the validation boundary as own data', async () => {
  const inherited = Object.create({ x: 2, y: 1 });
  const options = { animation: 'idle', loop: true, sceneReportUrl: '', modelUrl: '', planes: {} } as const;
  const root = {} as HTMLElement;
  await assert.rejects(mountComposedTake(root, { ...options, maxDisplacement: inherited }),
    hasCode('COMPOSED_INVALID_DISPLACEMENT'));
  await assert.rejects(mountComposedTake(root, { ...options, autoSweep: { periodSeconds: 1, maxDisplacement: inherited } }),
    hasCode('COMPOSED_INVALID_DISPLACEMENT'));
  await assert.rejects(mountComposedTake(root, { ...options, maxDisplacement: { x: 0, y: 0 } }),
    hasCode('SCENE_CAMERA_REPORT_INVALID'));
});

function mountOptions(): ComposedTakeOptions {
  const model = JSON.parse(fixture('./fixtures/composed-direction/overscan/skeleton.model.json'));
  model.pages[0].name = 'data:image/png,fixture';
  const modelText = JSON.stringify(model);
  const planes = {
    ['__proto__']: { role: 'backdrop', slots: ['backdrop'] },
    constructor: { role: 'figure', slots: model.slots.map((slot: { name: string }) => slot.name).filter((name: string) => name !== 'backdrop') },
  } as const;
  return {
    modelUrl: jsonUrl(model), sceneReportUrl: jsonUrl(reportFor(digest(modelText))), animation: 'idle',
    loop: true, backend: 'canvas2d', pointerTurn: false, maxDisplacement: { x: 4, y: 0 }, planes,
  };
}

class TrackedTarget extends EventTarget {
  readonly listeners = new Set<string>();

  override addEventListener(...args: Parameters<EventTarget['addEventListener']>) {
    this.listeners.add(args[0]);
    super.addEventListener(...args);
  }

  override removeEventListener(...args: Parameters<EventTarget['removeEventListener']>) {
    this.listeners.delete(args[0]);
    super.removeEventListener(...args);
  }
}

async function withMountEnvironment(run: (env: {
  root: HTMLElement;
  children: ReadonlySet<{ layoutReads: number }>;
  listenerCount: () => number;
  failObserve: (error: Error) => void;
  observed: ReadonlySet<object>;
  frames: ReadonlyMap<number, FrameRequestCallback>;
  tick: (now: number) => void;
}) => Promise<void>) {
  const frames = new Map<number, FrameRequestCallback>();
  const observed = new Set<object>();
  let nextFrame = 0;
  let observeError: Error | undefined;
  const defaultView = Object.assign(new TrackedTarget(), {
    devicePixelRatio: 1,
    performance: { now: () => 0 },
    requestAnimationFrame(callback: FrameRequestCallback) { frames.set(++nextFrame, callback); return nextFrame; },
    cancelAnimationFrame(id: number) { frames.delete(id); },
  });
  const document = {
    baseURI: 'https://fixture.invalid/',
    defaultView,
    createElement: (): TestElement => new TestElement(),
  };
  class TestElement extends TrackedTarget {
    readonly ownerDocument = document;
    readonly children = new Set<TestElement>();
    readonly style = {};
    layoutReads = 0;
    private parent?: TestElement;
    appendChild(child: TestElement) { this.children.add(child); child.parent = this; return child; }
    remove() { this.parent?.children.delete(this); }
    getContext() { return null; }
    getBoundingClientRect() { this.layoutReads++; return { left: 0, top: 0, width: 128, height: 128 }; }
  }
  class TestImage {
    onload?: () => void;
    set src(_src: string) { this.onload?.(); }
  }
  class TestResizeObserver {
    private target?: object;
    observe(target: object) {
      this.target = target;
      observed.add(target);
      if (observeError) throw observeError;
    }
    disconnect() { if (this.target) observed.delete(this.target); }
  }
  const root = new TestElement();
  const globals = { document, Image: TestImage, ResizeObserver: TestResizeObserver };
  const original = Object.keys(globals).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  try {
    for (const [name, value] of Object.entries(globals)) {
      Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    }
    await run({
      root: root as unknown as HTMLElement, children: root.children,
      listenerCount: () => root.listeners.size + defaultView.listeners.size,
      failObserve: error => { observeError = error; },
      observed, frames,
      tick(now) {
        const next = frames.entries().next();
        assert.equal(next.done, false);
        const [id, callback] = next.value!;
        frames.delete(id);
        callback(now);
      },
    });
  } finally {
    for (const [name, descriptor] of original) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
}

test('a nonfinite camera delta does not change offsets or block a finite rig step', async () => {
  await withMountEnvironment(async ({ root }) => {
    const take = await mountComposedTake(root, { ...mountOptions(), autoStart: false, camera: 'pan' });
    try {
      root.dispatchEvent(Object.assign(new Event('pointermove'), {
        isPrimary: true, pointerType: 'mouse', pointerId: 1, clientX: 128, clientY: 64,
      }));
      assert.equal(take.cameraTarget.x, 4);
      for (const invalid of [NaN, Infinity, -1]) {
        take.advance(0.125, invalid);
        take.render();
        assert.equal(take.offsets.__proto__.x, 0);
      }
      assert.equal(take.player.time, 0.375);
      assert.ok(Object.hasOwn(take.offsets, '__proto__'));
      assert.ok(Object.hasOwn(take.offsets, 'constructor'));
      take.advance(0, 0.12);
      take.render();
      assert.ok(take.offsets.__proto__.x < 0);
      assert.equal(take.player.time, 0.375);
    } finally {
      take.dispose();
    }
  });
});

test('a failed observer setup releases a partial mount', async () => {
  await withMountEnvironment(async ({ root, failObserve, listenerCount, observed, children, frames }) => {
    const failed = new Error('observer setup failed');
    failObserve(failed);
    await assert.rejects(mountComposedTake(root, mountOptions()), error => error === failed);
    assert.equal(children.size, 0);
    assert.equal(listenerCount(), 0);
    assert.equal(observed.size, 0);
    assert.equal(frames.size, 0);
  });
});

test('disposing in a playback callback ends the current animation frame', async () => {
  await withMountEnvironment(async ({ root, children, listenerCount, observed, frames, tick }) => {
    const take = await mountComposedTake(root, mountOptions());
    const [surface] = children;
    const layoutReads = surface.layoutReads;
    let completed = 0;
    try {
      take.player.seek(3.99);
      take.player.on('complete', () => {
        completed++;
        take.dispose();
      });
      tick(20);
      assert.equal(completed, 1);
      assert.equal(surface.layoutReads, layoutReads);
      assert.equal(take.refusal, null);
      assert.equal(listenerCount(), 0);
      assert.equal(children.size, 0);
      assert.equal(observed.size, 0);
      assert.equal(frames.size, 0);
    } finally {
      take.dispose();
    }
  });
});

test('nonfinite animation frame timestamps do not poison playback or easing', async () => {
  await withMountEnvironment(async ({ root, tick }) => {
    const take = await mountComposedTake(root, mountOptions());
    try {
      tick(NaN);
      const before = take.player.time;
      tick(20);
      assert.ok(Number.isFinite(take.player.time));
      assert.ok(take.player.time > before);
    } finally {
      take.dispose();
    }
  });
});

test('measureLayout, sweepAt, and pointerTarget tolerate invalid numeric inputs', async () => {
  const { measureLayout } = await import('../src/composed-take/layout.js');
  const { motionInput } = await import('../src/composed-take/motion.js');
  const { pointerTarget, createCameraHandoff } = await import('../src/composed-camera.js');
  const surface = { getBoundingClientRect: () => ({ width: -10, height: Infinity }) } as unknown as HTMLElement;
  const layout = measureLayout(surface, NaN, stage, undefined);
  assert.deepEqual([layout.cssWidth, layout.cssHeight, layout.dpr, layout.width, layout.height], [128, 128, 1, 128, 128]);
  const handoff = createCameraHandoff(0.12);
  const input = motionInput('parallax', 'parallax', { x: 0, y: 0 }, { x: 4, y: 4 }, handoff, NaN, 4, { x: 10, y: 5 });
  assert.deepEqual(input.sweep, { x: 0, y: 0 });
  const target = pointerTarget(50, 50, { left: NaN, top: Infinity, width: 100, height: 100 } as DOMRectReadOnly);
  assert.deepEqual(target, { x: 0, y: 0 });
});

test('keyedMotion preserves __proto__ as an own property and ignores non-positive sweep periods', async () => {
  const { keyedMotion, motionInput } = await import('../src/composed-take/motion.js');
  const { createCameraHandoff } = await import('../src/composed-camera.js');
  const gains = new Map([['__proto__', -0.5], ['front', 0.5]]);
  const input = motionInput('parallax', 'parallax', { x: 0, y: 0 }, { x: 10, y: 10 }, createCameraHandoff(0.12), 1, 0, { x: 5, y: 5 });
  assert.deepEqual(input.sweep, { x: 0, y: 0 });
  const offsets = keyedMotion(gains, 'fixed', input);
  assert.equal(Object.hasOwn(offsets, '__proto__'), true);
  assert.deepEqual(offsets.__proto__, { x: 0, y: 0 });
  assert.deepEqual(offsets.front, { x: 0, y: 0 });
});

test('dispose continues cleaning up remaining resources when player.dispose throws', async () => {
  await withMountEnvironment(async ({ root, children, listenerCount, observed, frames }) => {
    const take = await mountComposedTake(root, mountOptions());
    const originalDispose = take.player.dispose.bind(take.player);
    take.player.dispose = () => {
      originalDispose();
      throw new Error('player dispose failure');
    };
    assert.throws(() => take.dispose(), /player dispose failure/);
    assert.equal(children.size, 0);
    assert.equal(listenerCount(), 0);
    assert.equal(observed.size, 0);
    assert.equal(frames.size, 0);
  });
});

test('keyedDrawing throws ComposedTakeError on nonfinite world-to-CSS scale', async () => {
  const { keyedDrawing, cameraDrawing } = await import('../src/composed-take/projection.js');
  const { ComposedTakeError } = await import('../src/composed-take.js');
  const refuse = (code: string, detail: string): never => { throw new ComposedTakeError(code as never, detail); };
  const drawCamera = cameraDrawing(pose => pose, refuse);
  const keyed = keyedDrawing(
    {} as never,
    new Map([['slot', 'figure']]),
    'backdrop',
    null,
    { x: 0, y: 0 },
    (id, mode, detail) => new Error(`${id}:${mode}:${detail}`),
    drawCamera,
    -0.55,
    refuse,
  );
  assert.throws(
    () => keyed.draw(
      { order: [] },
      'parallax',
      { x: 0, y: 0 },
      { animation: 'idle', zoom: 0, output: { width: 128, height: 128 } } as never,
      { cssWidth: 128, cssHeight: 128, width: 128, height: 128, dpr: 1, excursion: { x: 0, y: 0 }, native: true },
      { x: 0, y: 0 },
      undefined,
      () => ({ active: false, phase: 0, sweep: { x: 0, y: 0 }, target: { x: 0, y: 0 }, camera: { x: 0, y: 0 } }) as never,
    ),
    error => error instanceof ComposedTakeError && error.code === 'SCENE_CAMERA_VIEW_INVALID',
  );
});

test('mountComposedTake and displacementLimits reject malformed, null, and inherited options', async () => {
  const { displacementLimits } = await import('../src/composed-take/layout.js');
  const { ComposedTakeError } = await import('../src/composed-take.js');
  const invalid = (detail: string) => new Error(`INVALID:${detail}`);
  const inheritedLimit = Object.create({ x: 1, y: 2 });
  assert.throws(() => displacementLimits({ maxDisplacement: inheritedLimit }, invalid), /INVALID:/);
  assert.throws(() => displacementLimits({ autoSweep: Object.create({ periodSeconds: 2, maxDisplacement: { x: 1, y: 1 } }) }, invalid), /INVALID:/);
  assert.throws(() => displacementLimits({ transitionMs: Object.create(null) as never }, invalid), /INVALID:/);

  const root = {} as HTMLElement;
  await assert.rejects(
    mountComposedTake(root, null as never),
    error => error instanceof ComposedTakeError && error.code === 'COMPOSED_INVALID_CAMERA',
  );
  await assert.rejects(
    mountComposedTake(root, { ...mountOptions(), camera: null as never }),
    error => error instanceof ComposedTakeError && error.code === 'COMPOSED_INVALID_CAMERA',
  );
  await assert.rejects(
    mountComposedTake(root, { ...mountOptions(), hoverHold: 'yes' as never }),
    error => error instanceof ComposedTakeError && error.code === 'COMPOSED_INVALID_CAMERA',
  );
  await assert.rejects(
    mountComposedTake(root, { ...mountOptions(), backend: null as never }),
    error => error instanceof ComposedTakeError && error.code === 'COMPOSED_INVALID_CAMERA',
  );
  await assert.rejects(
    mountComposedTake(root, { ...mountOptions(), modelUrl: '   ' }),
    error => error instanceof ComposedTakeError && error.code === 'COMPOSED_STAGE_REQUIRED',
  );
});
