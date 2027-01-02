import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test, type TestContext } from 'node:test';
import { openTrack, readModel, underNoSkin } from '@rig-c/core/core';
import { DomRenderer } from '../src/DomRenderer.js';
import { createAtlasRegions, type RegionImage } from '../src/DomTexture.js';
import { frameOf, frameSource, type PosedClip } from '../src/posedFrame.js';

const modelText = readFileSync(new URL('./fixtures/composed-direction/original/skeleton.model.json', import.meta.url), 'utf8');
const doc = underNoSkin(readModel(modelText));
const source = frameSource(doc, JSON.parse(modelText) as unknown);
const frame = frameOf(source, openTrack(doc, 'idle', { loop: true, reset: 'animation' }).first);
const region = required(frame.order.find(slot => slot.kind === 'region'));
const mesh = required(frame.order.find(slot => slot.kind === 'mesh'));
const layout = required(doc.pages);
assert.equal(region.page, mesh.page);

function required<T>(value: T | null | undefined): T {
  assert.ok(value != null);
  return value;
}

class TestStyle {
  display = '';
  transform = '';
  private value = '';
  private priority = '';

  get clipPath() { return this.value; }
  set clipPath(value: string) { this.setProperty('clip-path', value); }
  setProperty(name: string, value: string, priority = '') {
    assert.equal(name, 'clip-path');
    this.value = value;
    this.priority = priority;
  }
  getPropertyPriority(name: string) {
    assert.equal(name, 'clip-path');
    return this.priority;
  }
}

class TestElement {
  readonly style = new TestStyle();
  readonly children: TestElement[] = [];
  parentElement: TestElement | null = null;

  appendChild(child: TestElement) {
    this.children.push(child);
    child.parentElement = this;
  }

  remove() {
    const parent = this.parentElement;
    if (parent) parent.children.splice(parent.children.indexOf(this), 1);
    this.parentElement = null;
  }

  setAttribute() {}
}

class TestImage extends TestElement {
  complete = true;
  naturalWidth = layout[0].width;
  naturalHeight = layout[0].height;
  width = this.naturalWidth;
  height = this.naturalHeight;
  src = 'first.png';
  currentSrc = 'first.png';
}

class TestCanvas extends TestElement {
  width = 300;
  height = 150;
  readonly uploads: string[] = [];
  failure: Error | null = null;
  readonly context = {
    reset() {}, scale() {}, rotate() {}, translate() {},
    setTransform() {}, transform() {}, clearRect() {},
    save() {}, restore() {}, clip() {},
    beginPath() {}, moveTo() {}, lineTo() {}, closePath() {},
    drawImage: (image: TestImage) => {
      if (this.failure) throw this.failure;
      assert.ok(image.complete && image.naturalWidth > 0 && image.naturalHeight > 0);
      this.uploads.push(image.currentSrc);
    },
  };

  getContext(kind: string) {
    assert.equal(kind, '2d');
    return this.context;
  }
}

function harness(t: TestContext, atlas = false) {
  // These doubles record DOM and raster operations. Geometry comes from rig-c.
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const previousImage = Object.getOwnPropertyDescriptor(globalThis, 'HTMLImageElement');
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      createElement: (tag: string) => tag === 'img' ? new TestImage() : new TestCanvas(),
      createElementNS: () => new TestElement(),
    },
  });
  Object.defineProperty(globalThis, 'HTMLImageElement', { configurable: true, value: TestImage });
  t.after(() => {
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else Reflect.deleteProperty(globalThis, 'document');
    if (previousImage) Object.defineProperty(globalThis, 'HTMLImageElement', previousImage);
    else Reflect.deleteProperty(globalThis, 'HTMLImageElement');
  });

  const root = new TestElement();
  const page = new TestImage();
  const pages = new Map([[mesh.page, page as unknown as HTMLImageElement]]);
  const regionLayout = required(layout[0].regions.find(entry => entry.name === region.region));
  const part: RegionImage = { url: 'part.png', width: regionLayout.width, height: regionLayout.height };
  const images = new Map([[region.region, part]]);
  const renderer = new DomRenderer(root as unknown as HTMLElement, images, pages,
    atlas ? createAtlasRegions(layout, pages) : undefined);
  renderer.meshBackend = 'canvas2d';
  renderer.meshSourceRect = 'page';
  renderer.pixelRatio = 1;
  return { renderer, root, page, pages, part };
}

test('an atlas region waits for pixels and redraws when the same page element changes', t => {
  const { renderer, root, page } = harness(t, true);
  const input = { order: [region] };

  page.complete = false;
  const width = page.naturalWidth;
  page.naturalWidth = 0;
  renderer.render(input);
  assert.equal(root.children.length, 0);
  assert.equal(renderer.rigidRasterCount, 0);

  page.naturalWidth = width;
  page.complete = true;
  renderer.render(input);
  const canvas = root.children[0];
  assert.ok(canvas instanceof TestCanvas);
  assert.equal(renderer.rigidRasterCount, 1);
  renderer.render(input);
  assert.equal(renderer.rigidRasterCount, 0);

  page.complete = false;
  renderer.render(input);
  assert.equal(canvas.style.display, 'none');
  renderer.render(input);
  assert.deepEqual(canvas.uploads, ['first.png']);

  page.complete = true;
  page.currentSrc = 'second.png';
  renderer.render(input);
  assert.deepEqual(canvas.uploads, ['first.png', 'second.png']);

  // A new decode size can arrive on the same URL.
  page.naturalWidth *= 2;
  renderer.render(input);
  assert.deepEqual(canvas.uploads, ['first.png', 'second.png', 'second.png']);
  assert.equal(canvas.style.display, '');
});

test('mesh cache follows the decoded source even when the mesh and image identities hold still', t => {
  const { renderer, root, page, pages } = harness(t);
  const input = { order: [mesh] };
  renderer.render(input);
  const canvas = root.children[0];
  assert.ok(canvas instanceof TestCanvas);
  assert.ok(canvas.uploads.length > 0);
  renderer.render(input);
  assert.equal(renderer.meshReuseCount, 1);

  page.currentSrc = 'second.png';
  renderer.render(input);
  assert.equal(renderer.meshCount, 1);
  assert.equal(renderer.canvasReallocCount, 0);
  assert.equal(canvas.uploads.at(-1), 'second.png');

  page.naturalHeight *= 2;
  page.height = page.naturalHeight;
  renderer.render(input);
  assert.equal(renderer.meshCount, 1);
  assert.equal(renderer.canvasReallocCount, 0);

  const key = mesh.page;
  const image = required(pages.get(key));
  pages.delete(key);
  renderer.render(input);
  assert.equal(canvas.style.display, 'none');
  assert.equal(renderer.meshCount, 0);
  pages.set(key, image);
  page.naturalHeight = 0;
  renderer.render(input);
  assert.equal(renderer.meshCount, 0);
  page.naturalHeight = page.height;
  renderer.render(input);
  assert.equal(renderer.meshCount, 1);
  assert.equal(canvas.style.display, '');
});

test('malformed rigid dimensions hide the slot and permit recovery on the same element', t => {
  const { renderer, root, part } = harness(t);
  const input = { order: [region] };
  const { width, height, url } = part;
  renderer.render(input);
  const image = root.children[0];
  const transform = image.style.transform;
  for (const change of [
    { width: 0 }, { width: -1 }, { width: Infinity }, { width: NaN },
    { height: Infinity }, { height: Number.MIN_VALUE }, { url: '' },
  ]) {
    Object.assign(part, { width, height, url }, change);
    renderer.render(input);
    assert.equal(image.style.display, 'none', JSON.stringify(change));
    assert.equal(image.style.transform, transform);
  }
  Object.assign(part, { width, height, url });
  renderer.render(input);
  assert.equal(root.children[0], image);
  assert.equal(image.style.display, '');
});

test('root clip restores the caller rule and priority after disposal and redraw', t => {
  const { renderer, root } = harness(t, true);
  const caller = new TestElement();
  root.appendChild(caller);
  const ownClip = 'inset(2px)';
  root.style.setProperty('clip-path', ownClip, 'important');
  const clip: PosedClip = { polygon: region.corners, inverse: false, convex: true };
  const tint: [number, number, number, number] = [0.5, 1, 1, 1];
  const tinted = { order: [{ ...region, clip, tint }] };

  renderer.render(tinted);
  assert.equal(renderer.clipCount, 1);
  assert.equal(renderer.clipWriteCount, 1);
  assert.equal(root.style.getPropertyPriority('clip-path'), 'important');
  renderer.render(tinted);
  assert.equal(renderer.clipWriteCount, 0);
  const canvas = root.children[1];
  assert.ok(canvas instanceof TestCanvas);
  assert.equal(root.children.length, 3); // caller, region canvas, tint defs

  renderer.dispose();
  renderer.dispose();
  assert.deepEqual(root.children, [caller]);
  assert.equal(root.style.clipPath, ownClip);
  assert.equal(root.style.getPropertyPriority('clip-path'), 'important');

  renderer.render(tinted);
  const remounted = root.children[1];
  assert.ok(remounted instanceof TestCanvas);
  assert.notEqual(remounted, canvas);
  assert.equal(root.children.length, 3);
  assert.deepEqual(remounted.uploads, ['first.png']);
  renderer.render({ order: [] });
  assert.equal(root.style.clipPath, ownClip);
  assert.equal(root.style.getPropertyPriority('clip-path'), 'important');
});

test('a failed raster releases the root clip and the next frame retries', t => {
  const { renderer, root } = harness(t, true);
  const ownClip = 'inset(2px)';
  root.style.setProperty('clip-path', ownClip, 'important');
  const clip: PosedClip = { polygon: region.corners, inverse: false, convex: true };
  const input = { order: [{ ...region, clip }] };
  renderer.render(input);
  const canvas = root.children[0];
  assert.ok(canvas instanceof TestCanvas);

  renderer.pixelRatio = 1 / 16; // Cross a scale band even on the baseline.
  const failure = new Error('canvas draw interrupted');
  canvas.failure = failure;
  assert.throws(() => renderer.render(input), error => error === failure);
  assert.equal(root.style.clipPath, ownClip);
  assert.equal(root.style.getPropertyPriority('clip-path'), 'important');
  canvas.failure = null;
  renderer.render(input);
  assert.equal(renderer.rigidRasterCount, 1);
  assert.deepEqual(canvas.uploads, ['first.png', 'first.png']);
  assert.match(root.style.clipPath, /^polygon\(/);
});

test('a rejected whole-frame clip polygon is checked once per frame and can recover', t => {
  const { renderer, root } = harness(t);
  const polygon = region.corners.map(() => 0);
  let reads = 0;
  const watched = new Proxy(polygon, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
      return Reflect.get(target, key, receiver);
    },
  });
  const clip: PosedClip = { polygon: watched, inverse: false, convex: true };
  renderer.render({ order: [{ ...region, clip }] });
  const soloReads = reads;
  assert.ok(soloReads > 0);
  reads = 0;
  renderer.render({ order: frame.order.map(slot => ({ ...slot, clip })) });
  assert.equal(reads, soloReads);
  assert.equal(renderer.clipSkipCount, 1);
  assert.equal(root.style.clipPath, '');

  polygon.splice(0, polygon.length, ...region.corners, 1);
  renderer.render({ order: [{ ...region, clip }] });
  assert.equal(renderer.clipSkipCount, 1);
  assert.equal(root.style.clipPath, '');

  polygon.splice(0, polygon.length, ...region.corners);
  renderer.render({ order: [{ ...region, clip }] });
  assert.equal(renderer.clipCount, 1);
  assert.match(root.style.clipPath, /^polygon\(/);
});

test('a clip that overflows Float32 clears the root mask and counts as skipped', t => {
  const { renderer, root } = harness(t);
  const clip: PosedClip = { polygon: region.corners.slice(), inverse: false, convex: true };
  const input = { order: [{ ...region, clip }] };
  renderer.render(input);
  assert.match(root.style.clipPath, /^polygon\(/);
  clip.polygon = region.corners.map(value => value * 1e40);
  renderer.render(input);
  assert.equal(renderer.clipCount, 0);
  assert.equal(renderer.clipSkipCount, 1);
  assert.equal(root.style.clipPath, '');
});

test('dispose zeroes detached canvas backing and shared pages read metadata once per frame', t => {
  const { renderer, root, page } = harness(t, true);
  const input = { order: [region, { ...region, slot: 'second', z: 1 }] };
  renderer.render(input);

  let widthReads = 0;
  let heightReads = 0;
  let currentSrcReads = 0;
  const rawW = page.naturalWidth;
  const rawH = page.naturalHeight;
  const rawSrc = page.currentSrc;
  Object.defineProperties(page, {
    naturalWidth: { configurable: true, get: () => { widthReads++; return rawW; } },
    naturalHeight: { configurable: true, get: () => { heightReads++; return rawH; } },
    currentSrc: { configurable: true, get: () => { currentSrcReads++; return rawSrc; } },
  });
  renderer.render(input);
  assert.deepEqual([widthReads, heightReads, currentSrcReads], [1, 1, 1]);

  const firstCanvas = root.children[0] as unknown as TestCanvas;
  const secondCanvas = root.children[1] as unknown as TestCanvas;
  assert.ok(firstCanvas.width > 0 && secondCanvas.width > 0);
  renderer.dispose();
  assert.deepEqual([firstCanvas.width, firstCanvas.height, secondCanvas.width, secondCanvas.height], [0, 0, 0, 0]);
});

test('toggling a tint off and back to the same rgb reuses feColorMatrix values', t => {
  const { renderer, root } = harness(t);
  renderer.render({ order: [{ ...region, tint: [0.5, 0.25, 0.75, 1] }] });
  const matrix = (root.children[1] as unknown as { children: Array<{ children: Array<{ setAttribute: (k: string, v: string) => void }> }> }).children[0].children[0];
  const writes: string[] = [];
  const orig = matrix.setAttribute.bind(matrix);
  matrix.setAttribute = (k: string, v: string) => { if (k === 'values') writes.push(v); orig(k, v); };

  renderer.render({ order: [{ ...region, tint: [1, 1, 1, 1] }] });
  renderer.render({ order: [{ ...region, tint: [0.5, 0.25, 0.75, 1] }] });
  assert.deepEqual(writes, []);
  renderer.render({ order: [{ ...region, tint: [0.2, 0.25, 0.75, 1] }] });
  assert.deepEqual(writes, ['0.2 0 0 0 0 0 0.25 0 0 0 0 0 0.75 0 0 0 0 0 1 0']);
});
