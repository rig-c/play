import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { build } from 'vite';

// Keep private probes in this spec. Bundle the checkout once per worker without
// writing to dist, which the demo server is already serving.
declare global {
  interface Window {
    edges: typeof import('../src/DomTexture') & typeof import('../src/MeshGlBlitter') &
      typeof import('../src/DomRenderer') & typeof import('./rigFrames');
  }
}

let bundle: string;
test.beforeAll(async () => {
  const entry = resolve('tests/renderer-edges-entry.ts');
  const output = await build({
    configFile: false, logLevel: 'error',
    plugins: [{
      name: 'renderer-edges',
      resolveId: id => id === entry ? entry : undefined,
      load: id => id === entry ? [
        'export * from "../src/DomTexture.ts";',
        'export * from "../src/MeshGlBlitter.ts";',
        'export * from "../src/DomRenderer.ts";',
        'export * from "./rigFrames.ts";',
      ].join('\n') : undefined,
    }],
    build: { write: false, lib: { entry, formats: ['iife'], name: 'edges' } },
  });
  const result = Array.isArray(output) ? output[0] : output;
  if (!('output' in result)) throw new Error('Missing browser bundle');
  const chunk = result.output[0];
  if (chunk.type !== 'chunk') throw new Error('Missing renderer probe');
  bundle = chunk.code;
});

test.beforeEach(async ({ page }) => {
  await page.goto('/tests/harness.html');
  await page.addScriptTag({ content: bundle });
});

test('nonpositive page sizes use native pixels, oversized declarations cut at least one pixel', async ({ page }) => {
  expect(await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 4;
    canvas.height = 3;
    const image = new Image();
    image.src = canvas.toDataURL();
    await image.decode();
    const region = { name: 'r', x: 0, y: 0, width: 4, height: 3, degrees: 0 };
    return [0, -3, Number.MAX_SAFE_INTEGER].map(size => {
      const layout = { name: 'p', width: size, height: size, regions: [region] };
      window.edges.drawAtlasRegion(canvas, { image, page: layout, region });
      return [canvas.width, canvas.height];
    });
  })).toEqual([[4, 3], [4, 3], [1, 1]]);
});

test('a truncated PNG does not poison the PMA cache before a successful decode', async ({ page }) => {
  expect(await page.evaluate(async () => {
    const { straightAlphaSource, straightAlphaDerivations } = window.edges;
    const image = new Image();
    image.src = 'data:image/png;base64,iVBORw0KGgo=';
    const failed = await image.decode().then(() => false, () => true);
    const before = straightAlphaDerivations();
    const unchanged = straightAlphaSource(image, true) === image;
    image.src = document.createElement('canvas').toDataURL();
    await image.decode();
    const derived = straightAlphaSource(image, true);
    return [failed, unchanged, derived !== image, straightAlphaSource(image, true) === derived,
      straightAlphaDerivations() - before];
  })).toEqual([true, true, true, true, 1]);
});

test('repeated revocation frees only the encoded cut', async ({ page }) => {
  expect(await page.evaluate(async () => {
    const { unpackRegions, revokeRegions } = window.edges;
    const image = new Image();
    image.src = document.createElement('canvas').toDataURL();
    await image.decode();
    const region = { name: 'r', x: 0, y: 0, width: 2, height: 2, degrees: 0 };
    const cuts = await unpackRegions([{ name: 'p', width: 4, height: 4, regions: [region] }], new Map([['p', image]]));
    const url = cuts.get('r')!.url;
    const before = (await fetch(url)).ok;
    revokeRegions(cuts);
    revokeRegions(cuts);
    return [before, await fetch(url).then(() => true, () => false), (await fetch(image.src)).ok];
  })).toEqual([true, false, true]);
});

test('fractional vertices rasterize and Float32 overflow leaves the previous blit intact', async ({ page }) => {
  expect(await page.evaluate(async () => {
    const gl = window.edges.getMeshGlBlitter()!;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 9;
    const ctx = canvas.getContext('2d')!;
    ctx.fillRect(0, 0, 9, 9);
    const image = new Image();
    image.src = canvas.toDataURL();
    await image.decode();
    ctx.clearRect(0, 0, 9, 9);
    const vertices = new Float64Array([0.25, 0.25, 8.75, 0.25, 0.25, 8.75]);
    const job = { canvas, page: image, pma: false, vertices, uvs: [0, 0, 1, 0, 0, 1],
      triangles: [0, 1, 2], ratio: 1, width: 9, height: 9 };
    gl.retain(image);
    const first = gl.flush([job]);
    const alpha = () => ctx.getImageData(1, 1, 1, 1).data[3];
    const before = alpha();
    vertices[0] = Number.MAX_VALUE;
    const second = gl.flush([job]);
    gl.release(image);
    return [first, before, second, alpha(), gl.liveTextureCount];
  })).toEqual([null, 255, 'over-grant', 255, 0]);
});

for (const phase of ['resize', 'upload'] as const) {
  test(`context loss during ${phase} survives a late restored event`, async ({ page }) => {
    expect(await page.evaluate(async stage => {
      const { getMeshGlBlitter, meshGlUnavailableReason } = window.edges;
      const blitter = getMeshGlBlitter()!;
      const { gl } = blitter as unknown as { gl: WebGLRenderingContext };
      const canvas = gl.canvas as HTMLCanvasElement;
      const extension = gl.getExtension('WEBGL_lose_context');
      if (!extension) throw new Error('Missing WEBGL_lose_context');
      const restored = new Promise<void>(resolve => {
        canvas.addEventListener('webglcontextlost', event => {
          event.preventDefault();
          setTimeout(() => extension.restoreContext(), 0);
        }, { once: true });
        canvas.addEventListener('webglcontextrestored', () => resolve(), { once: true });
      });
      if (stage === 'resize') {
        const width = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'width')!;
        Object.defineProperty(canvas, 'width', { get: width.get, set(value) {
          width.set!.call(canvas, value);
          if (!gl.isContextLost()) extension.loseContext();
        } });
      } else {
        const upload = gl.bufferSubData.bind(gl);
        gl.bufferSubData = (target, offset, data) => {
          upload(target, offset, data);
          extension.loseContext();
        };
      }
      const image = new Image();
      image.src = document.createElement('canvas').toDataURL();
      await image.decode();
      const result = blitter.flushFrame({
        canvas: document.createElement('canvas'), width: 513, height: 17, stride: 8,
        data: new Float32Array(24), runs: [{ page: image, pma: false, blend: 'Normal', first: 0, count: 3 }],
      });
      if (!gl.isContextLost()) throw new Error('Context loss was not triggered');
      await restored;
      return [!gl.isContextLost(), result, getMeshGlBlitter() === null, meshGlUnavailableReason(), blitter.liveTextureCount];
    }, phase)).toEqual([true, 'context-lost', true, 'context-lost', 0]);
  });
}

test('clip and blend churn releases the root and hides a missing region', async ({ page }) => {
  expect(await page.evaluate(async () => {
    const { loadRig, frameAt, DomRenderer } = window.edges;
    const assets = await loadRig('figure');
    const slot = frameAt(assets, 'mask', 0.6).order.find(s => s.kind === 'region' && s.clip);
    if (slot?.kind !== 'region') throw new Error('Expected a clipped region');
    const root = document.createElement('div');
    root.style.clipPath = 'inset(2px)';
    const images = new Map(assets.regionImages);
    const renderer = new DomRenderer(root, images);
    for (let i = 0; i < 12; i++) {
      renderer.render({ order: [{ ...slot, blend: 'Multiply' }] });
      const img = root.querySelector('img')!;
      if (!root.style.clipPath.startsWith('polygon(') || img.style.mixBlendMode !== 'multiply') return false;
      renderer.render({ order: [{ ...slot, clip: undefined, blend: 'Normal' }] });
      if (root.style.clipPath !== 'inset(2px)' || String(img.style.mixBlendMode) !== '') return false;
      images.delete(slot.region);
      renderer.render({ order: [slot] });
      if (img.style.display !== 'none') return false;
      images.set(slot.region, assets.regionImages.get(slot.region)!);
    }
    renderer.dispose();
    return root.childElementCount === 0 && root.style.clipPath === 'inset(2px)';
  })).toBe(true);
});

test('dispose twice and redraw creates fresh views from caller-owned assets', async ({ page }) => {
  expect(await page.evaluate(async () => {
    const { loadRig, frameAt, DomRenderer } = window.edges;
    const assets = await loadRig('figure');
    const frame = frameAt(assets, 'walk', 0.2);
    const root = document.createElement('div');
    const renderer = new DomRenderer(root, assets.regionImages, assets.pageImages);
    renderer.render(frame);
    const first = root.querySelector('img')!;
    renderer.dispose();
    renderer.dispose();
    const empty = root.childElementCount === 0;
    renderer.render(frame);
    const next = root.querySelector('img')!;
    renderer.dispose();
    return [empty, first !== next, first.src === next.src, root.childElementCount];
  })).toEqual([true, true, true, 0]);
});
