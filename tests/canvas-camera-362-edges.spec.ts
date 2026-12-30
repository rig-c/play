import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { build } from 'vite';

type Library = typeof import('../src/index.js') & typeof import('../src/composed-take.js')
  & Pick<typeof import('./rigFrames.js'), 'loadRig' | 'frameAt'>;
declare global {
  interface Window { canvasCamera: Library }
}

let script: string;
test.beforeAll(async () => {
  const entry = resolve('tests/canvas-camera-entry.ts');
  const result = await build({
    configFile: false, logLevel: 'silent',
    plugins: [{
      name: 'canvas-camera-entry',
      resolveId: id => id === entry ? entry : null,
      load: id => id === entry ? `
        export * from '../src/index.ts';
        export * from '../src/composed-take.ts';
        export { loadRig, frameAt } from './rigFrames.ts';
      ` : null,
    }],
    build: { write: false, lib: { entry, name: 'canvasCamera', formats: ['iife'] } },
  });
  const output = Array.isArray(result) ? result[0] : result;
  if (!('output' in output)) throw new Error('Expected a browser bundle');
  const chunk = output.output.find(item => item.type === 'chunk' && item.isEntry);
  if (chunk?.type !== 'chunk') throw new Error('Missing browser entry');
  script = chunk.code;
});

test.beforeEach(async ({ page }) => {
  await page.route('**/canvas-camera.html', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' }));
  await page.goto('/canvas-camera.html');
  await page.addScriptTag({ content: script });
});

for (const field of ['width', 'height', 'pixelRatio'] as const) {
  test(`invalid ${field} suppresses drawing and recovers on the next valid frame`, async ({ page }) => {
    const rows = await page.evaluate(async field => {
      const { CanvasRenderer, loadRig, frameAt } = window.canvasCamera;
      const assets = await loadRig('named');
      const frame = frameAt(assets, 'tilt', 0);
      const renderer = new CanvasRenderer(document.body, assets.pageImages);
      renderer.backend = 'canvas2d';
      try {
        return [0, -1, NaN, 1].map(value => {
          renderer.viewport = { x: 0, y: 0, width: 8, height: 8 };
          renderer.pixelRatio = 1;
          if (field === 'pixelRatio') renderer.pixelRatio = value;
          else renderer.viewport[field] = value;
          renderer.render(frame);
          return [renderer.canvas.width * renderer.canvas.height, renderer.drawCalls > 0];
        });
      } finally { renderer.dispose(); }
    }, field);
    expect(rows).toEqual([[0, false], [0, false], [0, false], [field === 'pixelRatio' ? 64 : 8, true]]);
  });
}

for (const backend of ['webgl', 'canvas2d'] as const) {
  test(`${backend} redraws a missing page when the same unloaded image decodes`, async ({ page }) => {
    const result = await page.evaluate(async backend => {
      const { CanvasRenderer, loadRig, frameAt } = window.canvasCamera;
      const assets = await loadRig('named');
      const frame = frameAt(assets, 'tilt', 0);
      const key = frame.order[0].page;
      const pages = new Map<string, HTMLImageElement>();
      const renderer = new CanvasRenderer(document.body, pages);
      renderer.backend = backend;
      renderer.pixelRatio = 1;
      const draw = () => {
        renderer.render(frame);
        const canvas = renderer.canvas;
        const bytes = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
        return bytes.some((v, i) => i % 4 === 3 && v > 0);
      };
      try {
        const missing = draw();
        const image = new Image();
        pages.set(key, image);
        const unloaded = draw();
        image.src = assets.pageImages.get(key)!.src;
        await image.decode();
        return { missing, unloaded, loaded: draw(), backend: renderer.backendActive, reused: renderer.framesReused };
      } finally { renderer.dispose(); }
    }, backend);
    expect(result).toEqual({ missing: false, unloaded: false, loaded: true, backend, reused: 0 });
  });

  test(`${backend} invalidates reuse on blend, dark tint and clipping changes and disposes twice`, async ({ page }) => {
    const result = await page.evaluate(async backend => {
      const { CanvasRenderer, loadRig, frameAt } = window.canvasCamera;
      const assets = await loadRig('figure');
      const frame = frameAt(assets, 'mask', 1.2);
      const renderer = new CanvasRenderer(document.body, assets.pageImages);
      renderer.backend = backend;
      const draw = () => {
        renderer.render(frame);
        return [renderer.framesReused, renderer.clipCount, renderer.clipSkipCount, renderer.backendActive];
      };
      const rows = [draw(), draw()];
      const slot = frame.order[0];
      slot.blend = slot.blend === 'Screen' ? 'Multiply' : 'Screen';
      rows.push(draw());
      slot.dark = [0.3, 0.2, 0.1];
      rows.push(draw());
      renderer.clipping = false;
      rows.push(draw(), draw());
      renderer.dispose();
      renderer.dispose();
      return { rows, connected: renderer.canvas.isConnected };
    }, backend);
    expect(result.connected).toBe(false);
    expect(result.rows).toEqual([
      [0, 1, 0, backend], [1, 1, 0, backend], [0, 1, 0, backend], [0, 1, 0, backend],
      [0, 0, 1, backend], [1, 0, 1, backend],
    ]);
  });
}

const reportText = readFileSync('tests/fixtures/scene-camera/linear.report.json', 'utf8');
test('camera rejects collapsed pan and zoom, unsupported rotation and nonpositive stages', async ({ page }) => {
  const codes = await page.evaluate(text => {
    const { bindSceneCamera } = window.canvasCamera;
    function probe(key: object, width = 128, height = 128) {
      const report = JSON.parse(text);
      Object.assign(report.camera.tracks.idle.keys[0], key);
      try {
        bindSceneCamera(report, {
          sha256: report.camera.model_sha256, stage: { x: -64, y: 0, width, height },
          animations: [{ name: 'idle', duration: 4 }],
        });
        return 'ok';
      } catch (error) { return (error as { code: string }).code; }
    }
    return [probe({}), probe({ pan: [1e100, 0] }), probe({ zoom: 1e100 }), probe({ rotation: 1e100 }),
      probe({}, 0), probe({}, 128, -1)];
  }, reportText);
  const invalid = 'SCENE_CAMERA_VIEW_INVALID';
  expect(codes).toEqual(['ok', invalid, invalid, 'SCENE_CAMERA_REPORT_INVALID', invalid, invalid]);
});

test('camera applies the report cap to the exact byte view before parsing invalid UTF-8', async ({ page }) => {
  const result = await page.evaluate(() => {
    const { bindSceneCamera, SCENE_CAMERA_REPORT_MAX_BYTES: cap } = window.canvasCamera;
    const bytes = new Uint8Array(cap + 2);
    bytes[1] = 255;
    return [cap, cap + 1].map(length => {
      try {
        bindSceneCamera(bytes.subarray(1, length + 1), { sha256: '', stage: null, animations: [] });
        return 'ok';
      } catch (error) { return (error as { code: string }).code; }
    });
  });
  expect(result).toEqual(['SCENE_CAMERA_REPORT_INVALID', 'SCENE_CAMERA_REPORT_TOO_LARGE']);
});
