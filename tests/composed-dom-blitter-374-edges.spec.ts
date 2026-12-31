import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { model, SLOTS } from './composed-take/fixtures.js';
import { build } from 'vite';

type Library = typeof import('../src/index.js') & typeof import('../src/composed-take.js')
  & typeof import('../src/MeshGlBlitter.js')
  & Pick<typeof import('./rigFrames.js'), 'loadRig' | 'frameAt'>;
declare global {
  interface Window { probeComposedDomBlitter374Edges: Library }
}

let script: string;
test.beforeAll(async () => {
  const entry = resolve('tests/composed-dom-blitter-374-entry.ts');
  const result = await build({
    configFile: false, logLevel: 'silent',
    plugins: [{
      name: 'composed-dom-blitter-374-entry',
      resolveId: id => id === entry ? entry : null,
      load: id => id === entry ? `
        export * from '../src/index.ts';
        export * from '../src/MeshGlBlitter.ts';
        export * from '../src/composed-take.ts';
        export { loadRig, frameAt } from './rigFrames.ts';
      ` : null,
    }],
    build: { write: false, lib: { entry, name: 'probeComposedDomBlitter374Edges', formats: ['iife'] } },
  });
  const output = Array.isArray(result) ? result[0] : result;
  if (!('output' in output)) throw new Error('Expected a browser bundle');
  const chunk = output.output.find(item => item.type === 'chunk' && item.isEntry);
  if (chunk?.type !== 'chunk') throw new Error('Missing browser entry');
  script = chunk.code;
});

test.beforeEach(async ({ page }) => {
  await page.route('**/composed-dom-blitter-374.html', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' }));
  await page.goto('/composed-dom-blitter-374.html');
  await page.addScriptTag({ content: script });
});

test('composed offsets preserve own plane names and reject sparse slot lists', async ({ page }) => {
  const result = await page.evaluate(async ({ modelUrl, slots }) => {
    const { mountComposedTake, ComposedTakeError } = window.probeComposedDomBlitter374Edges;
    const root = document.body.appendChild(document.createElement('div'));
    root.style.cssText = 'width:128px;height:128px';
    const options = { modelUrl, animation: 'idle', loop: true, autoStart: false, backend: 'canvas2d' } as const;
    const planes = {
      ['__proto__']: { role: 'backdrop', slots: slots.background },
      constructor: { role: 'figure', slots: slots.figure },
      toString: { role: 'overlay', slots: slots.foreground, gain: 0.5 },
    } as const;
    const take = await mountComposedTake(root, { ...options, planes });
    const names = Object.keys(take.offsets).sort();
    take.dispose();
    const codes = [];
    for (const list of [[], new Array<string>(1)]) {
      try {
        (await mountComposedTake(root, { ...options, planes: { ...planes, constructor: { role: 'figure' as const, slots: list } } })).dispose();
        codes.push('accepted');
      } catch (error) {
        if (!(error instanceof ComposedTakeError)) throw error;
        codes.push(error.code);
      }
    }
    return { names, codes, children: root.childElementCount };
  }, { modelUrl: model('overscan'), slots: SLOTS });
  expect(result).toEqual({ names: ['__proto__', 'constructor', 'toString'], codes: Array(2).fill('COMPOSED_SLOT_PARTITION'), children: 0 });
});

test('composed projection refuses invalid viewport sides', async ({ page }) => {
  expect(await page.evaluate(() => {
    const { sceneCameraProjection, ComposedTakeError } = window.probeComposedDomBlitter374Edges;
    const output = { x: 0, y: 0, width: 16, height: 16 };
    return [NaN, Infinity, -Infinity, -1, 0].map(width => {
      try {
        sceneCameraProjection({ animation: 'idle', authoredSeconds: 0, compiledSeconds: 0, loop: true,
          pan: [0, 0], zoom: 1, viewWorld: { ...output, width }, output });
        return 'accepted';
      } catch (error) {
        if (!(error instanceof ComposedTakeError)) throw error;
        return error.code;
      }
    });
  })).toEqual(Array(5).fill('SCENE_CAMERA_VIEW_INVALID'));
});

for (const backend of ['canvas2d', 'webgl'] as const) {
  test(backend + ' skips unloaded DOM pages and paints after decode', async ({ page }) => {
    const result = await page.evaluate(async backend => {
      const { DomRenderer, loadRig, frameAt } = window.probeComposedDomBlitter374Edges;
      const assets = await loadRig('named');
      const mesh = frameAt(assets, 'tilt', 1.2).order.find(slot => slot.kind === 'mesh')!;
      const pages = new Map<string, HTMLImageElement>();
      const root = document.createElement('div');
      const renderer = new DomRenderer(root, assets.regionImages, pages);
      renderer.meshBackend = backend;
      const draw = () => {
        renderer.render({ order: [mesh] });
        const canvas = root.querySelector('canvas');
        return canvas && canvas.style.display !== 'none'
          ? canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data.some((v, i) => i % 4 === 3 && v > 0)
          : false;
      };
      try {
        const missing = draw();
        const image = new Image();
        pages.set(mesh.page, image);
        const unloaded = draw();
        image.src = assets.pageImages.get(mesh.page)!.src;
        await image.decode();
        return [missing, unloaded, draw(), renderer.meshCount, renderer.meshBackendActive];
      } finally { renderer.dispose(); assets.dispose(); }
    }, backend);
    expect(result).toEqual([false, false, true, 1, backend]);
  });
}

test('DOM suppresses invalid mesh ratios and overflow before allocating a backing', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { DomRenderer, loadRig, frameAt } = window.probeComposedDomBlitter374Edges;
    const assets = await loadRig('named');
    const mesh = frameAt(assets, 'tilt', 1.2).order.find(slot => slot.kind === 'mesh')!;
    const renderer = new DomRenderer(document.createElement('div'), assets.regionImages, assets.pageImages);
    renderer.meshBackend = 'canvas2d';
    try {
      return [0, -1, NaN, Infinity, -Infinity, Number.MAX_VALUE, 1, 1].map((ratio, i) => {
        renderer.pixelRatio = ratio;
        const vertices = mesh.vertices.slice();
        if (i === 6) vertices[0] = Number.MAX_VALUE;
        renderer.render({ order: [{ ...mesh, vertices }] });
        return [renderer.meshCount, renderer.canvasReallocCount];
      });
    } finally { renderer.dispose(); assets.dispose(); }
  });
  expect(result).toEqual([...Array(7).fill([0, 0]), [1, 1]]);
});

test('DOM skips malformed topology instead of recording a successful fallback', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { DomRenderer, loadRig, frameAt } = window.probeComposedDomBlitter374Edges;
    const assets = await loadRig('named');
    const mesh = frameAt(assets, 'tilt', 1.2).order.find(slot => slot.kind === 'mesh')!;
    const renderer = new DomRenderer(document.createElement('div'), assets.regionImages, assets.pageImages);
    try {
      return [[0, 1], [0, 0.5, 2], [-1, 1, 2], [0, 1, mesh.vertices.length / 2], new Array<number>(3), mesh.triangles].map(triangles => {
        renderer.render({ order: [{ ...mesh, triangles }] });
        return renderer.meshCount;
      });
    } finally { renderer.dispose(); assets.dispose(); }
  });
  expect(result).toEqual([0, 0, 0, 0, 0, 1]);
});

test('DOM hides a stale rigid transform after Float32 overflow and recovers', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { DomRenderer, loadRig, frameAt } = window.probeComposedDomBlitter374Edges;
    const assets = await loadRig('figure');
    const region = frameAt(assets, 'walk', 0).order.find(slot => slot.kind === 'region')!;
    const root = document.createElement('div');
    const renderer = new DomRenderer(root, assets.regionImages);
    try {
      return [region.corners, region.corners.map(() => 0), region.corners, region.corners.map(() => Number.MAX_VALUE),
        new Array<number>(8), region.corners].map(corners => {
        renderer.render({ order: [{ ...region, corners }] });
        const img = root.querySelector('img')!;
        return img.style.display === 'none' ? 'hidden' : new DOMMatrix(img.style.transform).a === 0 ? 'collapsed' : 'drawn';
      });
    } finally { renderer.dispose(); assets.dispose(); }
  });
  expect(result).toEqual(['drawn', 'collapsed', 'drawn', 'hidden', 'hidden', 'drawn']);
});

test('blitter refuses malformed triangles, ratios and missing backing before blitting', async ({ page }) => {
  const results = await page.evaluate(async () => {
    const gpu = window.probeComposedDomBlitter374Edges.getMeshGlBlitter()!;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 8;
    const ctx = canvas.getContext('2d')!;
    ctx.fillRect(0, 0, 8, 8);
    const image = new Image();
    image.src = canvas.toDataURL();
    await image.decode();
    const job = { canvas, page: image, pma: false, width: 8, height: 8, ratio: 1,
      vertices: new Float64Array([0, 0, 8, 0, 0, 8]), uvs: [0, 0, 1, 0, 0, 1], triangles: [0, 1, 2] };
    const controls = {
      fractionalWidth: { width: 7.5 }, fractional: { triangles: [0, 0.5, 2] }, truncated: { triangles: [0, 1] },
      negative: { triangles: [-1, 1, 2] }, outside: { triangles: [0, 1, 3] },
      sparse: { triangles: new Array<number>(3) }, uv: { uvs: [0, 0, 1, 0] },
      overflow: { uvs: [0, 0, Number.MAX_VALUE, 0, 0, 1] },
      zero: { ratio: 0 }, reflected: { ratio: -1 }, unloaded: { page: new Image() },
    };
    const failures = [];
    for (const [key, change] of Object.entries(controls)) {
      ctx.fillRect(0, 0, 8, 8);
      const reason = gpu.flush([{ ...job, ...change }]);
      if (reason !== 'over-grant' || ctx.getImageData(7, 7, 1, 1).data[3] !== 255) failures.push(key);
    }
    const run = { page: image, pma: false, blend: 'Normal' as const, first: 0, count: 2 };
    const frame = { canvas, width: 8, height: 8, stride: 8 as const, data: new Float32Array(24), runs: [run] };
    if (gpu.flushFrame(frame) !== 'over-grant') failures.push('short run');
    if (gpu.flushFrame({ ...frame, runs: [{ ...run, count: 3, page: new Image() }] }) !== 'over-grant') failures.push('unloaded run');
    if (gpu.flush([{ ...job, triangles: [] }]) !== null || ctx.getImageData(0, 0, 1, 1).data[3]) failures.push('empty');
    if (gpu.flush([job]) !== null || !ctx.getImageData(1, 1, 1, 1).data[3]) failures.push('recovery');
    return failures;
  });
  expect(results).toEqual([]);
});

test('a lost WebGL context retires the shared blitter', async ({ page }) => {
  expect(await page.evaluate(() => {
    const lib = window.probeComposedDomBlitter374Edges;
    const gpu = lib.getMeshGlBlitter()!;
    const { canvas } = gpu as unknown as { canvas: HTMLCanvasElement };
    canvas.dispatchEvent(new Event('webglcontextlost'));
    return [gpu.flush([]), lib.getMeshGlBlitter(), lib.meshGlUnavailableReason()];
  })).toEqual(['context-lost', null, 'context-lost']);
});
