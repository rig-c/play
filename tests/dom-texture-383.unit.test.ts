import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createAtlasRegions, drawAtlasRegion, type PageLayout, type PageRegion, revokeRegions,
  straightAlphaSource, unpackRegions,
} from '../src/DomTexture.js';

const part: PageRegion = { name: 'part', x: 0, y: 0, width: 2, height: 2, degrees: 0 };

function layout(name = 'page', regions = [part]): PageLayout {
  return { name, width: 4, height: 4, regions };
}

function image(name = 'page.png') {
  return { complete: true, naturalWidth: 4, naturalHeight: 4, currentSrc: name, src: name };
}

function images(...entries: [string, ReturnType<typeof image>][]): Map<string, HTMLImageElement> {
  return new Map(entries.map(([name, source]) => [name, source as HTMLImageElement]));
}

function surface(
  onDraw: (...args: unknown[]) => void = () => {},
  encode: (callback: BlobCallback) => void = () => { throw new Error('Unexpected encode'); },
) {
  let draws = 0;
  let lost = false;
  const ctx = {
    drawImage(...args: unknown[]) { draws++; onDraw(...args); },
    getImageData() { return { data: new Uint8ClampedArray([32, 0, 0, 64]) }; },
    putImageData() {},
    isContextLost: () => lost,
    reset() {},
    scale() {},
  };
  const canvas = { width: 0, height: 0, isConnected: false, getContext: () => ctx, toBlob: encode };
  return {
    canvas: canvas as unknown as HTMLCanvasElement,
    draws: () => draws,
    lose: () => { lost = true; },
    restore: () => { lost = false; },
  };
}

async function withCanvases(create: () => HTMLCanvasElement, run: () => Promise<void>): Promise<void> {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: create } });
  try {
    await run();
  } finally {
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else Reflect.deleteProperty(globalThis, 'document');
  }
}

test('atlas descriptors preserve layout order through sparse lists and special names', () => {
  const first = { ...part, name: '__proto__' };
  const second = { ...part, name: 'constructor' };
  const last = { ...first, width: 3 };
  const sparseRegions = new Array<PageRegion>(3);
  sparseRegions[1] = first;
  sparseRegions[2] = second;
  const pages = new Array<PageLayout>(3);
  pages[0] = layout('__proto__', sparseRegions);
  pages[2] = layout('constructor', [last]);
  const pageImages = images(['__proto__', image()], ['constructor', image('second.png')]);
  const atlas = createAtlasRegions(pages, pageImages);
  assert.deepEqual([...atlas.keys()], ['__proto__', 'constructor']);
  assert.equal(atlas.get('__proto__')?.region, last);
  assert.equal(atlas.get('__proto__')?.image, pageImages.get('constructor'));
  assert.equal(atlas.get('constructor')?.region, second);
});

test('atlas and encoded layouts ignore inherited array entries', async () => {
  const whole = { ...part, width: 4, height: 4 };
  const regions = [whole];
  regions.length = 2;
  Object.setPrototypeOf(regions, Object.assign(Object.create(Array.prototype), { 1: { ...whole, name: 'inherited region' } }));
  const pages = [layout('page', regions)];
  pages.length = 2;
  const inherited = layout('other', [{ ...whole, name: 'inherited page' }]);
  Object.setPrototypeOf(pages, Object.assign(Object.create(Array.prototype), { 1: inherited }));
  const pageImages = images(['page', image()], ['other', image('other.png')]);

  const atlas = createAtlasRegions(pages, pageImages);
  const encoded = await unpackRegions(pages, pageImages);
  assert.deepEqual([[...atlas.keys()], [...encoded.keys()]], [['part'], ['part']]);
});

test('encoded cuts retain zero atlas dimensions and negative source positions', async () => {
  const sourceRects: unknown[][] = [];
  const backing: number[][] = [];
  const regions = [
    { ...part, name: 'zero-width', x: 2, width: 0 },
    { ...part, name: 'zero-height', y: 2, height: 0 },
    { ...part, name: 'outside', x: -2, y: -1 },
  ];
  await withCanvases(() => {
    const target = surface((...args) => sourceRects.push(args.slice(1, 5)), callback => {
      backing.push([target.canvas.width, target.canvas.height]);
      callback(new Blob(['region']));
    });
    return target.canvas;
  }, async () => {
    const encoded = await unpackRegions([layout('page', regions)], images(['page', image()]));
    try {
      assert.deepEqual([...encoded].map(([name, { width, height }]) => [name, width, height]), [
        ['zero-width', 0, 2], ['zero-height', 2, 0], ['outside', 2, 2],
      ]);
      assert.deepEqual(sourceRects, [[2, 0, 1, 2], [0, 2, 2, 1], [-2, -1, 2, 2]]);
      assert.deepEqual(backing, [[1, 2], [2, 1], [2, 2]]);
    } finally {
      revokeRegions(encoded);
    }
  });
});

test('encoded cuts reject negative atlas dimensions before creating a canvas', async () => {
  let canvases = 0;
  const pageImages = images(['page', image()]);
  await withCanvases(() => {
    canvases++;
    return surface(undefined, callback => callback(new Blob(['region']))).canvas;
  }, async () => {
    for (const axis of ['width', 'height'] as const) {
      const region = { ...part, [axis]: -1 };
      const cut = unpackRegions([layout('page', [region])], pageImages).then(revokeRegions);
      await assert.rejects(cut, /Invalid region geometry: page\/part/);
    }
  });
  assert.equal(canvases, 0);
});

test('a pending replacement refuses pass-through and drains both started encodes', async () => {
  const whole = { ...part, name: 'whole', width: 4, height: 4 };
  const replacement = { ...image('old.png'), src: 'new.png', complete: false };
  const pageImages = images(['page', image()], ['replacement', replacement]);
  const callbacks: BlobCallback[] = [];
  const created: string[] = [];
  const revoked: string[] = [];
  const { createObjectURL, revokeObjectURL } = URL;
  URL.createObjectURL = blob => {
    const url = createObjectURL.call(URL, blob);
    created.push(url);
    return url;
  };
  URL.revokeObjectURL = url => {
    revoked.push(url);
    revokeObjectURL.call(URL, url);
  };
  try {
    await withCanvases(() => surface(undefined, callback => callbacks.push(callback)).canvas, async () => {
      const result = unpackRegions([layout('page', [part, { ...part, name: 'other' }]), layout('replacement', [whole])], pageImages);
      const rejected = assert.rejects(result, /Missing page pixels: replacement/);
      const started = callbacks.length;
      for (const callback of callbacks.reverse()) callback(new Blob(['region']));
      await rejected;
      assert.equal(started, 2);
      assert.equal(created.length, 2);
      assert.deepEqual(revoked, created);

      replacement.complete = true;
      replacement.currentSrc = replacement.src;
      const regions = await unpackRegions([layout('replacement', [whole])], pageImages);
      assert.equal(regions.get('whole')?.url, 'new.png');
      revokeRegions(regions);
      revokeRegions(regions);
      assert.deepEqual(revoked, created);
    });
  } finally {
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;
    for (const url of created) if (!revoked.includes(url)) revokeObjectURL.call(URL, url);
  }
});

test('invalid region geometry leaves the destination backing alone', () => {
  const target = surface();
  const source = image() as HTMLImageElement;
  for (const invalid of [0, -1, Infinity, NaN]) {
    for (const region of [{ ...part, width: invalid }, { ...part, height: invalid }]) {
      assert.throws(() => drawAtlasRegion(target.canvas, { image: source, page: layout(), region }), /Invalid region geometry/);
    }
  }
  for (const region of [{ ...part, x: Infinity }, { ...part, y: NaN }]) {
    assert.throws(() => drawAtlasRegion(target.canvas, { image: source, page: layout(), region }), /Invalid region geometry/);
  }
  assert.deepEqual([target.canvas.width, target.canvas.height, target.draws()], [0, 0, 0]);
});

test('invalid raster ratios leave the destination backing alone', () => {
  const target = surface();
  const entry = { image: image() as HTMLImageElement, page: layout(), region: part };
  for (const ratio of [0, -1, Infinity, NaN]) {
    assert.throws(() => drawAtlasRegion(target.canvas, entry, ratio), /Invalid region pixel ratio/);
  }
  assert.deepEqual([target.canvas.width, target.canvas.height, target.draws()], [0, 0, 0]);
});

test('an oversized backing fails before either canvas size write and can be scaled down', () => {
  const source = image() as HTMLImageElement;
  for (const oversized of ['width', 'height'] as const) {
    const target = surface();
    const writes: number[] = [];
    for (const axis of ['width', 'height'] as const) {
      let size = 5;
      Object.defineProperty(target.canvas, axis, {
        get: () => size,
        set: (value: number) => { writes.push(value); size = value >>> 0; },
      });
    }
    const entry = { image: source, page: layout(), region: { ...part, [oversized]: 2 ** 32 } };
    assert.throws(() => drawAtlasRegion(target.canvas, entry), /Invalid region backing size/);
    assert.deepEqual(writes, []);
    assert.deepEqual([target.canvas.width, target.canvas.height, target.draws()], [5, 5, 0]);

    drawAtlasRegion(target.canvas, entry, 2 ** -31);
    assert.deepEqual(writes, oversized === 'width' ? [2, 1] : [1, 2]);
    assert.equal(target.draws(), 1);
  }
});

test('an infinite declared page dimension cannot silently shrink the cut', () => {
  const target = surface();
  const source = image() as HTMLImageElement;
  for (const page of [{ ...layout(), width: Infinity }, { ...layout(), height: Infinity }]) {
    assert.throws(() => drawAtlasRegion(target.canvas, { image: source, page, region: part }), /Invalid declared page size/);
  }
  assert.deepEqual([target.canvas.width, target.canvas.height, target.draws()], [0, 0, 0]);
});

test('a lost 2D surface refuses a cut and a restored detached canvas can be painted', () => {
  let loseOnDraw = true;
  const target = surface(() => { if (loseOnDraw) target.lose(); });
  const entry = { image: image() as HTMLImageElement, page: layout(), region: part };
  assert.throws(() => drawAtlasRegion(target.canvas, entry), /2d context lost/);

  loseOnDraw = false;
  target.restore();
  const page = { ...entry.page, width: 0, height: -1 };
  drawAtlasRegion(target.canvas, { ...entry, page }, 0.5);
  assert.deepEqual([target.canvas.isConnected, target.canvas.width, target.canvas.height, target.draws()], [false, 1, 1, 2]);
});

test('a PMA page reuses its derivation until decoding or backing changes', async () => {
  const source = image();
  const page = source as HTMLImageElement;
  await withCanvases(() => surface().canvas, async () => {
    const first = straightAlphaSource(page, true);
    assert.notEqual(first, page);
    assert.equal(straightAlphaSource(page, true), first);
    source.complete = false;
    source.src = 'new.png';
    assert.equal(straightAlphaSource(page, true), page);
    source.complete = true;
    source.currentSrc = source.src;
    const next = straightAlphaSource(page, true);
    assert.notEqual(next, first);
    assert.equal(straightAlphaSource(page, true), next);
    next.width = 0;
    assert.notEqual(straightAlphaSource(page, true), next);
  });
});

for (const [state, complete] of [['pending', false], ['failed', true]] as const) {
  test(`rejecting a ${state} zero-sized page invalidates its same-URL PMA cache`, async () => {
    const source = image();
    const page = source as HTMLImageElement;
    const pageImages = images(['page', source]);
    const get = pageImages.get.bind(pageImages);
    let lookups = 0;
    pageImages.get = name => { lookups++; return get(name); };
    await withCanvases(() => surface().canvas, async () => {
      const first = straightAlphaSource(page, true);
      source.complete = complete;
      source.naturalWidth = 0;
      await assert.rejects(unpackRegions([{ ...layout(), pma: true }], pageImages), /Missing page pixels: page/);
      assert.equal(lookups, 1);
      source.complete = true;
      source.naturalWidth = 4;
      assert.notEqual(straightAlphaSource(page, true), first);
    });
  });
}

test('unpremultiply zeroes its scratch canvas when getImageData throws', async () => {
  const source = image();
  let created: ReturnType<typeof surface> | null = null;
  await withCanvases(() => {
    const s = surface();
    created = s;
    const orig = s.canvas.getContext.bind(s.canvas);
    s.canvas.getContext = ((type: string) => {
      const ctx = orig(type) as unknown as { getImageData: () => never } | null;
      if (ctx) ctx.getImageData = () => { throw new Error('tainted'); };
      return ctx;
    }) as typeof s.canvas.getContext;
    return s.canvas;
  }, async () => {
    assert.equal(straightAlphaSource(source as HTMLImageElement, true), source);
    assert.ok(created);
    assert.deepEqual([created.canvas.width, created.canvas.height], [0, 0]);
  });
});
