import { expect, test } from '@playwright/test';
import { build } from 'vite';
import { captureMode, captureStage } from './parity/capture.js';
import { BAD_RATIO_LIMIT, CONTENT_MISMATCH_LIMIT, PARITY_DIFF } from './parity/limits.js';
import { MODE_BAD_RATIO_LIMIT_TEST_RIGS, MODE_CONTENT_MISMATCH_LIMIT } from './parityCases.js';
import { diffInPage } from './pixelDiff.js';

declare global {
  interface Window {
    edgePlayer: typeof import('../src/index.js');
  }
}

const modelUrl = '/rigs/flex-packed/skeleton.model.json';

test.describe('loader and cut ownership', () => {
  let script: string;
  test.beforeAll(async () => {
    const result = await build({
      configFile: false, publicDir: false, logLevel: 'error',
      build: { write: false, lib: { entry: 'src/index.ts', formats: ['iife'], name: 'edgePlayer' } },
    });
    const bundle = Array.isArray(result) ? result[0] : result;
    if (!('output' in bundle) || bundle.output[0].type !== 'chunk') throw new Error('Missing player bundle');
    script = bundle.output[0].code;
  });

  test.beforeEach(async ({ page }) => {
    await page.goto('/tests/harness.html');
    await page.addScriptTag({ content: script });
  });

  for (const [label, body] of [['truncated', '{"spec":'], ['non-object', 'null']]) {
    test(`${label} model fails before page resolution`, async ({ page }) => {
      const result = await page.evaluate(async ({ modelUrl, body }) => {
        let pages = 0;
        const message = await window.edgePlayer.loadModel({
          modelUrl, fetch: async () => new Response(body),
          resolvePage: () => { pages++; return '/unexpected.png'; },
        }).then(() => 'accepted', error => String(error));
        return { pages, message };
      }, { modelUrl, body });
      expect(result.pages).toBe(0);
      expect(result.message).toContain('rigc build');
    });
  }

  test('a nonfinite focus in an explicit sidecar is refused', async ({ page }) => {
    const message = await page.evaluate(async modelUrl => window.edgePlayer.loadModel({
      modelUrl, setsUrl: 'focus.json',
      fetch: async url => url === 'focus.json'
        ? new Response('{"spec":"rig-parts-sets/1","sets":{"pose":{"slots":{},"focus":[0,1e999]}}}')
        : fetch(url),
    }).then(() => 'accepted', error => String(error)), modelUrl);
    expect(message).toContain('"focus" must be [x, y] of two finite numbers');
  });

  test('Response decodes only the offset UTF-8 view of an oversized buffer', async ({ page }) => {
    const names = await page.evaluate(async modelUrl => {
      const body = new TextEncoder().encode('{"spec":"rig-parts-sets/1","sets":{"été":{"slots":{}}}}');
      const bytes = new Uint8Array(1024 * 1024).fill(255);
      bytes.set(body, 17);
      const assets = await window.edgePlayer.loadModel({
        modelUrl, setsUrl: 'offset.json',
        fetch: async url => url === 'offset.json' ? new Response(bytes.subarray(17, 17 + body.length)) : fetch(url),
      });
      try { return assets.sets.map(set => set.name); } finally { assets.dispose(); }
    }, modelUrl);
    expect(names).toEqual(['été']);
  });

  test('aborted and failed requests and corrupt pages leave a clean retry', async ({ page }) => {
    await page.route('**/absent.png', route => route.fulfill({ status: 404, body: '' }));
    const result = await page.evaluate(async modelUrl => {
      const { loadModel } = window.edgePlayer;
      const create = URL.createObjectURL;
      const urls: string[] = [];
      URL.createObjectURL = blob => {
        const url = create.call(URL, blob);
        urls.push(url);
        return url;
      };
      try {
        const errors = [];
        for (const options of [
          { fetch: async () => { throw new DOMException('cancelled', 'AbortError'); } },
          { fetch: async () => new Response('', { status: 503 }) },
          { resolvePage: () => '/absent.png' },
          { resolvePage: () => 'data:image/png;base64,AAAA' },
        ]) {
          errors.push(await loadModel({ modelUrl, setsUrl: null, ...options }).then(() => 'accepted', e => String(e)));
        }
        const before = urls.length;
        const assets = await loadModel({ modelUrl, setsUrl: null });
        assets.dispose();
        assets.dispose();
        const alive = await Promise.all(urls.map(url => fetch(url).then(() => true, () => false)));
        return { errors, before, alive };
      } finally { URL.createObjectURL = create; }
    }, modelUrl);
    expect(result.errors).toEqual([
      expect.stringContaining('AbortError'), expect.stringContaining('503'),
      expect.stringContaining('Failed to load page image: /absent.png'),
      expect.stringContaining('Failed to load page image: data:image/png'),
    ]);
    expect(result.before).toBe(0);
    expect(result.alive.length).toBeGreaterThan(0);
    expect(result.alive).not.toContain(true);
  });

  test('missing page fails both atlas lookup and cut, empty layout owns nothing', async ({ page }) => {
    const result = await page.evaluate(async () => {
      const { createAtlasRegions, unpackRegions } = window.edgePlayer;
      const layout = [{ name: 'absent', width: 2, height: 1, regions: [
        { name: 'cut', x: 0, y: 0, width: 1, height: 1, degrees: 0 },
      ] }];
      let atlas = 'accepted';
      try { createAtlasRegions(layout, new Map()); } catch (error) { atlas = String(error); }
      const cut = await unpackRegions(layout, new Map()).then(() => 'accepted', e => String(e));
      return [atlas, cut, (await unpackRegions([], new Map())).size];
    });
    expect(result).toEqual(['Error: Missing page image: absent', 'Error: Missing page image: absent', 0]);
  });

  test('overlapping and degenerate cuts cannot contaminate or revoke a second unpack', async ({ page }) => {
    const result = await page.evaluate(async () => {
      const { unpackRegions, revokeRegions } = window.edgePlayer;
      const canvas = document.createElement('canvas');
      canvas.width = 3;
      canvas.height = 1;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#ff0000';
      ctx.fillRect(1, 0, 1, 1);
      const image = new Image();
      image.src = canvas.toDataURL();
      await image.decode();
      const regions = [['left', 0, 2], ['right', 1, 2], ['outside', -2, 1], ['empty', 2, 0]] as const;
      const unpack = () => unpackRegions([{ name: 'page', width: 3, height: 1,
        regions: regions.map(([name, x, width]) => ({ name, x, width, y: 0, height: 1, degrees: 0 })),
      }], new Map([['page', image]]));
      const first = await unpack();
      const second = await unpack();
      revokeRegions(first);
      revokeRegions(first);
      try {
        const pixels = [];
        for (const [name, offset] of [['left', 1], ['right', 0], ['outside', 0], ['empty', 0]] as const) {
          const cut = new Image();
          cut.src = second.get(name)!.url;
          await cut.decode();
          ctx.clearRect(0, 0, 3, 1);
          ctx.drawImage(cut, 0, 0);
          pixels.push([cut.naturalWidth, ...ctx.getImageData(offset, 0, 1, 1).data]);
        }
        const dead = await Promise.all([...first.values()].map(({ url }) => fetch(url).then(() => false, () => true)));
        return { pixels, dead };
      } finally { revokeRegions(second); }
    });
    expect(result.dead).toEqual([true, true, true, true]);
    expect(result.pixels).toEqual([
      [2, 255, 0, 0, 255], [2, 255, 0, 0, 255], [1, 0, 0, 0, 0], [1, 0, 0, 0, 0],
    ]);
  });
});

for (const scene of ['rig=glow&anim=burn', 'rig=figure&anim=mask']) {
  test(`odd viewport with translucent artwork: ${scene}`, async ({ page }) => {
    await page.setViewportSize({ width: 901, height: 641 });
    const query = scene + '&time=1.2&timescale=0&count=1&dpr=1';
    const dom = await captureMode(page, '/', query, 'dom');
    const mesh = await captureStage(page, '/', query, 'canvas2d');
    const canvas = await captureMode(page, '/', query, 'canvas');
    for (const [other, bad, mismatch] of [
      [mesh, BAD_RATIO_LIMIT, CONTENT_MISMATCH_LIMIT],
      [canvas, MODE_BAD_RATIO_LIMIT_TEST_RIGS, MODE_CONTENT_MISMATCH_LIMIT],
    ] as const) {
      const m = await diffInPage(page, dom, other, PARITY_DIFF);
      expect(Math.min(m.contentA, m.contentB)).toBeGreaterThan(0);
      expect(m.bad / m.contentUnion).toBeLessThanOrEqual(bad);
      expect(Math.abs(m.contentA - m.contentB) / Math.max(m.contentA, m.contentB)).toBeLessThanOrEqual(mismatch);
    }
  });
}
