import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { underNoSkin } from '@rig-c/core/core';
import { CanvasRenderer } from '../src/CanvasRenderer.js';
import { RuntimeFrames } from '../src/liveFrame.js';
import { readModelText } from '../src/loadModel.js';
import { frameSource } from '../src/posedFrame.js';

function idle() {
  const file = 'tests/fixtures/composed-direction/overscan/skeleton.model.json';
  const { doc, parsed } = readModelText(readFileSync(file, 'utf8'), file);
  const frames = new RuntimeFrames(frameSource(underNoSkin(doc), parsed));
  frames.pose.setAnimation('idle');
  frames.pose.apply(0);
  frames.update(1, [1, 1, 1, 1], () => true);
  return frames;
}

// No raster or GL implementation. Observe the backing sizes and the actual
// upload plan without creating a browser context.
function rendererFor(pages: Map<string, HTMLImageElement>) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const canvas = { style: {}, getContext: () => null, remove() {} };
  const root = { appendChild() {} } as unknown as HTMLElement;
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => canvas } });
  try {
    const renderer = new CanvasRenderer(root, pages);
    renderer.backend = 'canvas2d';
    renderer.pixelRatio = 1;
    return renderer;
  } finally {
    if (original) Object.defineProperty(globalThis, 'document', original);
    else Reflect.deleteProperty(globalThis, 'document');
  }
}

test('an unrepresentable automatic backing cannot strand subsequent valid frames at zero', () => {
  const renderer = rendererFor(new Map());
  const frame = idle().live;
  renderer.render(frame);
  const { width, height } = renderer.canvas;
  assert.ok(width > 0 && height > 0);
  renderer.reserve({ x: 0, y: 0, width: 2 ** 32, height: 1 });
  renderer.render(frame);
  assert.equal(renderer.canvas.width, 0);
  assert.equal(renderer.framesReused, 0);
  renderer.render(frame);
  assert.deepEqual([renderer.canvas.width, renderer.canvas.height, renderer.framesReused], [width, height, 0]);
  renderer.render(frame);
  assert.equal(renderer.framesReused, 1);
  renderer.dispose();
});

test('changed canvas batches reuse run records, reset their ranges and premultiply once per slot', () => {
  const { order } = idle().snapshot();
  const region = order.find(slot => slot.kind === 'region')!;
  const mesh = order.find(slot => slot.kind === 'mesh')!;
  assert.equal(region.page, mesh.page);
  const page = { complete: true, naturalWidth: 128, naturalHeight: 128 } as HTMLImageElement;
  const renderer = rendererFor(new Map([[region.page, page]]));
  assert.equal(renderer['piecesOf'](mesh, new Map()), mesh);
  let retains = 0;
  const blitter = { retain(image: HTMLImageElement) { assert.equal(image, page); retains++; } };
  mesh.blend = 'Additive';
  renderer['buildVertices']([region, mesh], blitter);
  const runs = renderer['runs'];
  const [first, second] = runs;
  assert.deepEqual(runs.map(r => [r.first, r.count]), [[0, 6], [6, mesh.triangles.length]]);
  let reads = 0;
  mesh.dark = [0.5, 0.25, 1];
  Object.defineProperty(mesh.dark, 0, { get() { reads++; return 0.5; } });
  mesh.tint = [1, 0.5, 0.25, 0.5];
  renderer['buildVertices']([mesh, region], blitter);
  assert.equal(runs[0], first);
  assert.equal(runs[1], second);
  assert.equal(reads, 1);
  assert.deepEqual(runs.map(r => [r.blend, r.first, r.count]), [
    ['Additive', 0, mesh.triangles.length], ['Normal', mesh.triangles.length, 6],
  ]);
  const data = renderer['data'];
  for (let i = 0; i < mesh.triangles.length; i++) {
    assert.deepEqual([...data.slice(i * 11 + 4, i * 11 + 11)], [0.5, 0.25, 0.125, 0.5, 0.25, 0.125, 0.5]);
  }
  region.pma = !region.pma;
  renderer['buildVertices']([region], blitter);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].pma, region.pma);
  assert.equal(runs[0].count, 6);
  assert.equal(retains, 1);
  renderer['buildVertices']([], blitter);
  assert.equal(runs.length, 0);
});

test('runtime snapshots detach changing rows but preserve frozen mappings and filtered z', () => {
  const frames = idle();
  const snapshot = frames.snapshot(slot => slot !== 'backdrop');
  const kept = JSON.stringify(snapshot);
  const live = frames.renderFrame.order;
  assert.equal(snapshot.order.length, live.length - 1);
  assert.ok(snapshot.order.some(slot => slot.kind === 'mesh'));
  for (const [i, slot] of snapshot.order.entries()) {
    const row = live[i + 1];
    assert.equal(JSON.stringify(slot), JSON.stringify(row));
    assert.notEqual(slot, row);
    assert.notEqual(slot.tint, row.tint);
    assert.equal(slot.uvs, row.uvs);
    if (slot.kind === 'mesh' && row.kind === 'mesh') {
      assert.notEqual(slot.vertices, row.vertices);
      assert.equal(slot.triangles, row.triangles);
    } else if (slot.kind === 'region' && row.kind === 'region') {
      assert.notEqual(slot.corners, row.corners);
    }
  }
  frames.pose.apply(0.5);
  frames.update(2, [0.25, 1, 1, 1], () => true);
  assert.notEqual(live[1].tint[0], snapshot.order[0].tint[0]);
  assert.equal(JSON.stringify(snapshot), kept);
});
