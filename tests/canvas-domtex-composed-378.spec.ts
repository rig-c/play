import type { PosedSlot } from '../src/posedFrame.js';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { build } from 'vite';
import { model, SLOTS, STAGE } from './composed-take/fixtures.js';

declare global {
  interface Window {
    probeCanvasDomTexComposed378: typeof import('../src/index.js') & typeof import('../src/composed-take.js')
      & typeof import('../src/DomTexture.js') & typeof import('../src/MeshGlBlitter.js')
      & typeof import('../src/composed-take/transform.js') & typeof import('./rigFrames.js') & typeof import('./probes/images.js');
  }
}

let script: string;
test.beforeAll(async () => {
  const entry = resolve('tests/canvas-domtex-composed-378-entry.ts');
  const bundle = await build({
    configFile: false, publicDir: false, logLevel: 'error',
    plugins: [{
      name: 'canvas-domtex-composed-378',
      resolveId: id => id === entry ? id : null,
      load: id => id === entry ? `
        export * from '../src/index.ts';
        export * from '../src/composed-take.ts';
        export * from '../src/DomTexture.ts';
        export * from '../src/MeshGlBlitter.ts';
        export * from '../src/composed-take/transform.ts';
        export * from './rigFrames.ts';
        export * from './probes/images.ts';
      ` : null,
    }],
    build: { write: false, lib: { entry, formats: ['iife'], name: 'probeCanvasDomTexComposed378' } },
  });
  const result = Array.isArray(bundle) ? bundle[0] : bundle;
  if (!('output' in result)) throw Error('Missing browser bundle');
  script = result.output[0].code;
});

test.beforeEach(async ({ page }) => {
  await page.route('**/probe378.html', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' }));
  await page.goto('/probe378.html');
  await page.addScriptTag({ content: script });
});

for (const backend of ['canvas2d', 'webgl'] as const) {
  test(backend + ' refreshes decoded pixels and PMA on one retained image', async ({ page }) => {
    const result = await page.evaluate(async ({ backend, modelUrl, stage }) => {
      const lib = window.probeCanvasDomTexComposed378;
      const assets = await lib.loadModel({ modelUrl });
      const slot = lib.frameAt(assets, 'idle', 0).order.find(s => s.slot === 'backdrop')!;
      const page = new Image();
      const renderer = new lib.CanvasRenderer(document.body, new Map([[slot.page, page]]));
      renderer.viewport = stage;
      renderer.pixelRatio = 1;
      renderer.backend = backend;
      const gpu = backend === 'webgl' ? lib.getMeshGlBlitter()! : null;
      const before = gpu?.liveTextureCount ?? 0;
      const paint = async (color: string) => {
        const src = document.createElement('canvas');
        src.width = src.height = 32;
        const ctx = src.getContext('2d')!;
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 32, 32);
        page.src = src.toDataURL();
        await page.decode();
      };
      function draw(pma: boolean) {
        renderer.render({ order: [{ ...slot, pma }] });
        if (renderer.backendActive !== backend) throw Error('Unexpected fallback');
        const [r, , b, a] = renderer.canvas.getContext('2d')!.getImageData(64, 64, 1, 1).data;
        return { r, b, a, reused: renderer.framesReused };
      }
      try {
        await paint('#80000080');
        const red = draw(true);
        const repeat = draw(true);
        await paint('#00008080');
        const blue = draw(true);
        const straight = draw(false);
        const restored = draw(true);
        const live = (gpu?.liveTextureCount ?? 0) - before;
        renderer.dispose();
        renderer.dispose();
        const disposed = (gpu?.liveTextureCount ?? 0) - before;
        const detached = !renderer.canvas.isConnected;
        renderer.render({ order: [slot] });
        const after = (gpu?.liveTextureCount ?? 0) - before;
        const draws = renderer.drawCalls;
        const connected = renderer.canvas.isConnected;
        renderer.dispose();
        const cleaned = (gpu?.liveTextureCount ?? 0) - before;
        return { red, repeat, blue, straight, restored, live, disposed, detached, after, draws, connected, cleaned };
      } finally { renderer.dispose(); assets.dispose(); }
    }, { backend, modelUrl: model('overscan'), stage: STAGE });
    const { red, repeat, blue, straight, restored } = result;
    expect(red.r).toBeGreaterThan(red.b);
    expect(red.a).toBeGreaterThan(0);
    expect(repeat).toEqual({ ...red, reused: 1 });
    expect(blue.b).toBeGreaterThan(blue.r);
    expect(blue.b).toBeGreaterThan(straight.b);
    expect(straight.a).toBe(blue.a);
    expect(restored).toEqual(blue);
    expect([red, blue, straight].map(row => row.reused)).toEqual([0, 0, 0]);
    expect([result.live, result.disposed, result.detached, result.after, result.draws, result.connected, result.cleaned])
      .toEqual([Number(backend === 'webgl'), 0, true, Number(backend === 'webgl'), 1, false, 0]);
  });
}

test('a borrowed cut survives pass-through cleanup and failed unpack until its owner releases it', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { makePageImage, loadImage, unpackRegions, revokeRegions, alive } = window.probeCanvasDomTexComposed378;
    const { image, url } = await makePageImage(8, 8);
    const region = { name: 'r', x: 0, y: 0, width: 4, height: 4, degrees: 0 };
    const layout = { name: 'p', width: 8, height: 8, regions: [region] };
    const owner = await unpackRegions([layout], new Map([['p', image]]));
    const cut = owner.get('r')!.url;
    try {
      const images = new Map([['p', await loadImage(cut)]]);
      const whole = { ...layout, width: 4, height: 4 };
      const pass = await unpackRegions([whole], images);
      const isBorrowed = pass.get('r')!.url === cut;
      const state = async () => (await alive([cut]))[cut];
      const failure = await unpackRegions([whole, { ...layout, name: 'missing' }], images)
        .then(() => 'accepted', error => error.message);
      const afterFailure = await state();
      const shadow = await unpackRegions([whole, layout], images);
      const afterShadow = await state();
      revokeRegions(shadow);
      revokeRegions(pass);
      const afterPass = await state();
      revokeRegions(owner);
      revokeRegions(owner);
      return { isBorrowed, failure, afterFailure, afterShadow, afterPass, afterOwner: await state() };
    } finally { revokeRegions(owner); URL.revokeObjectURL(url); }
  });
  expect(result).toEqual({ isBorrowed: true, failure: 'Missing page image: missing',
    afterFailure: true, afterShadow: true, afterPass: true, afterOwner: false });
});

test('PMA derivations recover from a resized backing and atlas redraw clears old pixels', async ({ page }) => {
  const rows = await page.evaluate(async () => {
    const lib = window.probeCanvasDomTexComposed378;
    const { image, url } = await lib.makePageImage(8, 4);
    const canvas = document.createElement('canvas');
    const region = { name: 'r', x: 0, y: 0, width: 4, height: 8, degrees: 90 };
    const entry = { page: { name: 'p', width: 0, height: 0, regions: [region], pma: true }, region, image };
    try {
      const before = lib.straightAlphaDerivations();
      const first = lib.straightAlphaSource(image, true);
      if (!(first instanceof HTMLCanvasElement)) throw Error('Missing derived canvas');
      first.width = 1;
      lib.drawAtlasRegion(canvas, entry);
      const next = lib.straightAlphaSource(image, true);
      const ctx = canvas.getContext('2d')!;
      const alpha = () => ctx.getImageData(2, 4, 1, 1).data[3];
      const opaque = alpha();
      const clear = document.createElement('canvas');
      clear.width = 8;
      clear.height = 4;
      image.src = clear.toDataURL();
      await image.decode();
      lib.drawAtlasRegion(canvas, entry);
      return [next !== first, next.width, next.height, canvas.width, canvas.height, opaque, alpha(),
        lib.straightAlphaDerivations() - before];
    } finally { URL.revokeObjectURL(url); }
  });
  expect(rows).toEqual([true, 8, 4, 4, 8, 255, 0, 3]);
});

test('an edited region map still releases every cut exactly once', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const lib = window.probeCanvasDomTexComposed378;
    const { image, url } = await lib.makePageImage(8, 4);
    try {
      const region = { name: 'partial', x: 0, y: 0, width: 4, height: 4, degrees: 0 };
      const layout = { name: 'p', width: 8, height: 4, regions: [region] };
      const { created, revoked } = await lib.trackObjectUrls(async () => {
        const cuts = await lib.unpackRegions([layout], new Map([['p', image]]));
        cuts.clear();
        lib.revokeRegions(cuts);
        lib.revokeRegions(cuts);
      });
      return [created.length, revoked.length, created[0] === revoked[0], (await lib.alive([url]))[url]];
    } finally { URL.revokeObjectURL(url); }
  });
  expect(result).toEqual([1, 1, true, true]);
});

test('dirty checks follow mutable mappings, fractional empty views and failed draws', async ({ page }) => {
  const result = await page.evaluate(async ({ modelUrl, stage }) => {
    const lib = window.probeCanvasDomTexComposed378;
    const assets = await lib.loadModel({ modelUrl });
    const renderer = new lib.CanvasRenderer(document.body, assets.pageImages);
    renderer.backend = 'canvas2d';
    renderer.viewport = stage;
    renderer.pixelRatio = 1;
    try {
      const mesh = lib.frameAt(assets, 'idle', 0).order.find(s => s.kind === 'mesh')!;
      const slot = { ...mesh, uvs: mesh.uvs.slice(), triangles: mesh.triangles.slice() };
      const draw = () => { renderer.render({ order: [slot] }); return renderer.framesReused; };
      const reuse = [draw(), draw()];
      slot.uvs[0] += 0.001;
      reuse.push(draw(), draw());
      slot.triangles.splice(0, 3);
      reuse.push(draw(), draw());
      renderer.viewport = { ...stage, x: 0.25, width: 0 };
      draw();
      const empty = [renderer.canvas.width, renderer.drawCalls, draw()];
      renderer.viewport = stage;
      draw();
      renderer.canvas.width = 0;
      const resized = [draw(), renderer.canvas.width];
      const ctx = renderer.canvas.getContext('2d')!;
      ctx.globalAlpha = 0.25;
      ctx.globalCompositeOperation = 'multiply';
      ctx.translate(2, 3);
      const clear = ctx.clearRect;
      const failure = new Error('interrupted raster');
      let interrupted = false;
      ctx.clearRect = () => { throw failure; };
      slot.vertices = slot.vertices.map(x => x + 1);
      try { draw(); } catch (error) { if (error !== failure) throw error; interrupted = true; }
      finally { ctx.clearRect = clear; }
      const retry = [draw(), draw()];
      return { reuse, empty, resized, interrupted, retry, state: [ctx.globalAlpha, ctx.globalCompositeOperation, ctx.getTransform().e] };
    } finally { renderer.dispose(); assets.dispose(); }
  }, { modelUrl: model('overscan'), stage: STAGE });
  expect(result).toEqual({ reuse: [0, 1, 0, 1, 0, 1], empty: [0, 0, 0], resized: [0, 128], interrupted: true, retry: [0, 1],
    state: [0.25, 'multiply', 2] });
});

test('plane records require own fields and slot names even under shadowed keys', async ({ page }) => {
  const result = await page.evaluate(async ({ modelUrl, slots }) => {
    const { mountComposedTake, ComposedTakeError } = window.probeCanvasDomTexComposed378;
    const root = document.body.appendChild(document.createElement('div'));
    root.style.cssText = 'width:128px;height:128px';
    const actor = { role: 'figure', slots: [...slots.figure, ...slots.foreground] } as const;
    const inherited = actor.slots.slice();
    delete inherited[0];
    Object.setPrototypeOf(inherited, Object.assign(Object.create(Array.prototype), { 0: actor.slots[0] }));
    const results = [];
    for (const record of [Object.create(actor), { ...actor, slots: inherited }, actor]) {
      const planes = { ['__proto__']: { role: 'backdrop' as const, slots: slots.background }, constructor: record };
      try {
        const take = await mountComposedTake(root, { modelUrl, planes, animation: 'idle', loop: true,
          backend: 'canvas2d', autoStart: false });
        try {
          const first = take.offsets;
          const held = JSON.stringify(first);
          take.advance(0.25);
          take.render();
          results.push(Object.hasOwn(first, '__proto__') && Object.hasOwn(first, 'constructor') && JSON.stringify(first) === held);
        } finally { take.dispose(); }
      } catch (error) {
        if (!(error instanceof ComposedTakeError)) throw error;
        results.push(error.code);
      }
    }
    return [results, root.childElementCount];
  }, { modelUrl: model('overscan'), slots: SLOTS });
  expect(result).toEqual([['COMPOSED_SLOT_PARTITION', 'COMPOSED_SLOT_PARTITION', true], 0]);
});

test('scene camera rejects malformed layers before drawing and isolates centered quads', async ({ page }) => {
  const result = await page.evaluate(async ({ modelUrl, stage }) => {
    const lib = window.probeCanvasDomTexComposed378;
    const assets = await lib.loadModel({ modelUrl });
    const renderer = new lib.CanvasRenderer(document.body, assets.pageImages);
    renderer.backend = 'canvas2d';
    const view = { animation: 'idle', authoredSeconds: 0, compiledSeconds: 0, loop: true,
      pan: [0, 0], zoom: 1, viewWorld: stage, output: stage } as const;
    try {
      const pose = lib.frameAt(assets, 'idle', 0);
      const slot = pose.order.find(s => s.kind === 'region')!;
      const mesh = pose.order.find(s => s.kind === 'mesh')!;
      const clip = { polygon: [0, 0, 1, 0, 0, 1], inverse: false, convex: true };
      const draw = (order: unknown[]) => {
        try {
          lib.renderSceneCameraFrame(renderer, { order: order as PosedSlot[] }, view);
          return 'accepted';
        } catch (error) { return error instanceof lib.ComposedTakeError ? error.code : String(error); }
      };
      const invalid = [new Array(1), [Object.create(slot)], [{ ...slot, blend: 'constructor' }],
        [{ ...slot, z: NaN }], [{ ...slot, uvs: undefined }], [{ ...mesh, triangles: [0, 0.5, 1] }],
        [{ ...mesh, uvs: [0, 1] }], [{ ...slot, clip: { ...clip, polygon: [0, 0, 1, 0, 0, Infinity] } }],
        [{ ...slot, clip: { ...clip, inverse: 1 } }]].map(draw);
      const untouched = renderer.canvas.width === 0;
      const blends = ['Normal', 'Additive', 'Multiply', 'Screen'].map(blend => draw([{ ...slot, blend }]));
      const centered = new Map([[slot.slot, slot]]);
      const project = () => lib.transformFrame({ order: [slot] }, () => ({ x: 1, y: 0 }), { centered }).order[0];
      const first = project();
      if (first.kind !== 'region') throw Error('Missing centered quad');
      const original = slot.corners[0];
      first.corners[0]++;
      const second = project();
      return { invalid, untouched, blends, isolated: second.kind === 'region' && second.corners[0] === original };
    } finally { renderer.dispose(); assets.dispose(); }
  }, { modelUrl: model('overscan'), stage: STAGE });
  expect(result).toEqual({ invalid: Array(9).fill('COMPOSED_SLOT_PARTITION'), untouched: true,
    blends: Array(4).fill('accepted'), isolated: true });
});

test('PMA boundaries split WebGL runs independently of blend changes', async ({ page }) => {
  const result = await page.evaluate(async modelUrl => {
    const lib = window.probeCanvasDomTexComposed378;
    const assets = await lib.loadModel({ modelUrl });
    const renderer = new lib.CanvasRenderer(document.body, assets.pageImages);
    try {
      const regions = lib.frameAt(assets, 'idle', 0).order.filter(slot => slot.kind === 'region').slice(0, 3);
      const order = regions.map((slot, i) => ({ ...slot, pma: i === 1, blend: 'Normal' as const }));
      renderer.render({ order });
      return [renderer.backendActive, new Set(order.map(s => s.page)).size, renderer.drawCalls, renderer.blendFlushes];
    } finally { renderer.dispose(); assets.dispose(); }
  }, model('overscan'));
  expect(result).toEqual(['webgl', 1, 3, 0]);
});
