import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { build } from 'vite';

type Library = typeof import('../src/index.js') & typeof import('../src/composed-take.js');
const origin = 'http://localhost:48348';
const fixture = 'tests/fixtures/composed-direction/overscan';
let source: string;

test.beforeAll(async () => {
  // Serve both public entries in one module without changing the demo or its harness.
  const entry = resolve('tests/dom-camera-entry.ts');
  const result = await build({
    configFile: false, logLevel: 'silent',
    plugins: [{
      name: 'dom-camera',
      resolveId: id => id === entry ? entry : null,
      load: id => id === entry ? 'export * from "../src/index.ts"; export * from "../src/composed-take.ts";' : null,
    }],
    build: { write: false, lib: { entry, formats: ['es'] } },
  });
  const output = Array.isArray(result) ? result[0] : result;
  if (!('output' in output)) throw new Error('Missing browser bundle');
  const chunk = output.output.find(item => item.type === 'chunk' && item.isEntry);
  if (chunk?.type !== 'chunk') throw new Error('Missing browser entry');
  source = chunk.code;
});

test.beforeEach(async ({ page }) => {
  await page.route(origin + '/**', route => {
    switch (new URL(route.request().url()).pathname) {
      case '/': return route.fulfill({ contentType: 'text/html', body: '<!doctype html><main></main>' });
      case '/library.js': return route.fulfill({ contentType: 'text/javascript', body: source });
      case '/skeleton.model.json': return route.fulfill({ path: fixture + '/skeleton.model.json' });
      case '/report.json': return route.fulfill({ path: 'tests/fixtures/scene-camera/linear.report.json' });
      case '/skeleton.png': return route.fulfill({ path: fixture + '/skeleton.png' });
      default: return route.fulfill({ status: 404 });
    }
  });
  await page.goto(origin);
});

test('extreme camera offsets preserve the output corners and Y direction', async ({ page }) => {
  const rows = await page.evaluate(async () => {
    const url = '/library.js';
    const { bindSceneCamera, sceneCameraProjection }: Library = await import(url);
    const report = await (await fetch('/report.json')).json();
    const model = {
      sha256: report.camera.model_sha256, stage: { x: -64, y: 0, width: 128, height: 128 },
      animations: [{ name: 'idle', duration: 4 }],
    };
    return [2 ** -20, 2 ** 20].map(zoom => {
      // Change only the middle key. Compute expected corners from the authored
      // center and field of view, independently of the sampled world rectangle.
      report.camera.tracks.idle.keys[1] = { t: 2, pan: [2 ** 32, 2 ** 32], zoom };
      const frame = bindSceneCamera(report, model)!.sample('idle', { basis: 'authored', seconds: 2 })!;
      const map = sceneCameraProjection(frame);
      const x = 2 ** 32, y = 64 - 2 ** 32, half = 64 / zoom;
      return [map.worldToOutput({ x: x - half, y: y - half }), map.worldToOutput({ x: x + half, y: y + half }),
        map.outputToWorld({ x: 64, y: 64 })];
    });
  });
  for (const row of rows) expect(row).toEqual([{ x: 0, y: 128 }, { x: 128, y: 0 }, { x: 2 ** 32, y: 64 - 2 ** 32 }]);
});

test('camera rejects zero and numerically collapsed viewports', async ({ page }) => {
  const codes = await page.evaluate(async () => {
    const url = '/library.js';
    const { sceneCameraProjection, ComposedTakeError }: Library = await import(url);
    const view = { x: 0, y: 0, width: 128, height: 64 };
    return [{ width: 0 }, { height: 0 }, { x: 2 ** 60, width: 1 }].map(change => {
      try {
        sceneCameraProjection({
          animation: 'idle', authoredSeconds: 0, compiledSeconds: 0, loop: true,
          pan: [0, 0], zoom: 1, viewWorld: { ...view, ...change }, output: view,
        });
        return 'accepted';
      } catch (error) {
        if (!(error instanceof ComposedTakeError)) throw error;
        return error.code;
      }
    });
  });
  expect(codes).toEqual(Array(3).fill('SCENE_CAMERA_VIEW_INVALID'));
});

test('a missing region and an omitted slot hide and restore the same DOM view', async ({ page }) => {
  const states = await page.evaluate(async () => {
    const url = '/library.js';
    const { loadModel, RigPlayer, DomRenderer }: Library = await import(url);
    const assets = await loadModel({ modelUrl: '/skeleton.model.json', setsUrl: null });
    const player = new RigPlayer(document.createElement('div'), assets);
    const root = document.querySelector('main')!;
    const regions = new Map(assets.regionImages);
    const renderer = new DomRenderer(root, regions, assets.pageImages);
    try {
      player.play('idle');
      const frame = player.posedFrame();
      const slot = frame.order.find(row => row.slot === 'backdrop');
      if (slot?.kind !== 'region') throw new Error('Expected the backdrop region');
      const single = { ...frame, order: [slot] };
      renderer.render(single);
      const element = root.querySelector('img')!;
      const read = () => [root.querySelector('img') === element, getComputedStyle(element).display !== 'none'];
      const rows = [read()];
      regions.delete(slot.region);
      renderer.render(single);
      rows.push(read());
      regions.set(slot.region, assets.regionImages.get(slot.region)!);
      renderer.render(single);
      rows.push(read());
      renderer.render({ ...frame, order: [] });
      rows.push(read());
      renderer.render(single);
      rows.push(read());
      return rows;
    } finally {
      renderer.dispose();
      player.dispose();
      assets.dispose();
    }
  });
  expect(states).toEqual([true, false, true, false, true].map(visible => [true, visible]));
});

test('synchronous resize and camera swaps return to the same fixed pixels', async ({ page }) => {
  const rows = await page.evaluate(async () => {
    const url = '/library.js';
    const { mountComposedTake }: Library = await import(url);
    const root = document.querySelector('main')!;
    root.style.cssText = 'width:128px;height:128px';
    const take = await mountComposedTake(root, {
      modelUrl: '/skeleton.model.json', animation: 'idle', loop: true, autoStart: false,
      backend: 'canvas2d', camera: 'fixed',
      planes: {
        backdrop: { role: 'backdrop', slots: ['backdrop'] },
        figure: { role: 'figure', slots: ['background', 'torso', 'lantern', 'face', 'eye_r', 'eye_l'].map(name => 'actor:' + name) },
        foreground: { role: 'overlay', slots: ['foreground'], gain: 0.55, baked: { bone: 'foreground' } },
      },
    });
    try {
      const { canvas } = take;
      const pixels = canvas.getContext('2d')!.getImageData(0, 0, 128, 128).data;
      if (pixels.some((value, i) => i % 4 === 3 && value !== 255)) throw new Error('Incomplete initial backdrop');
      const initial = canvas.toDataURL();
      return (['fixed', 'pan', 'parallax', 'fixed', 'fixed'] as const).map((mode, i) => {
        root.style.width = [128, 256, 192, 0, 128][i] + 'px';
        root.style.height = [128, 192, 256, 0, 128][i] + 'px';
        take.setCamera(mode);
        take.render();
        return [take.mode, canvas.width, canvas.height, take.refusal?.code ?? null, canvas.toDataURL() === initial];
      });
    } finally { take.dispose(); }
  });
  expect(rows).toEqual([
    ['fixed', 128, 128, null, true], ['pan', 256, 192, null, false],
    ['parallax', 192, 256, null, false],
    // A zero-size host falls back to the authored stage until layout resumes.
    ['fixed', 128, 128, null, true], ['fixed', 128, 128, null, true],
  ]);
});
