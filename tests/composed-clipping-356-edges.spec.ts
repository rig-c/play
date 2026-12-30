import { expect, test } from '@playwright/test';
import { build } from 'vite';
import { model, SLOTS } from './composed-take/fixtures.js';
import type * as Browser from './clipping/browser.js';

declare global {
  interface Window {
    edgeProbe: typeof Browser;
    clips: Awaited<ReturnType<typeof Browser.openClips>>;
  }
}

let script: string;
test.beforeAll(async () => {
  const bundle = await build({
    configFile: false, logLevel: 'silent',
    build: { write: false, lib: { entry: 'tests/clipping/browser.ts', formats: ['iife'], name: 'edgeProbe' } },
  });
  const output = Array.isArray(bundle) ? bundle[0] : bundle;
  if (!('output' in output)) throw new Error('Missing edge probe bundle');
  script = output.output[0].code;
});

test.beforeEach(async ({ page }) => {
  await page.route('**/edges.html', route => route.fulfill({ contentType: 'text/html', body: '<body style="margin:0">' }));
  await page.goto('/edges.html');
  await page.addScriptTag({ content: script });
});

test('clip transitions agree on interior pixels and retain rejection counts on reuse', async ({ page }) => {
  await page.evaluate(async url => { window.clips = await window.edgeProbe.openClips(url); }, model('overscan'));
  const left = [-64, 0, 0, 0, 0, 128, -64, 128];
  const right = [0, 0, 64, 0, 64, 128, 0, 128];
  async function check(name: string, polygon: number[] | null, mask: string, skip = false, drop = false) {
    const result = await page.evaluate(({ polygon, drop }) => window.clips.draw(polygon, drop), { polygon, drop });
    const capture = await page.screenshot({ clip: { x: 0, y: 0, width: 128, height: 128 } });
    const masks = await page.evaluate(async sources => Promise.all(sources.map(async source => {
      const image = new Image();
      image.src = source;
      await image.decode();
      const ctx = document.createElement('canvas').getContext('2d')!;
      ctx.fillRect(0, 0, 128, 128);
      ctx.drawImage(image, 0, 0);
      // Probe away from antialiased edges on the opaque overscan plate.
      return [20, 44, 84, 108].map(x => Number(ctx.getImageData(x, 64, 1, 1).data.slice(0, 3).some(v => v > 0))).join('');
    })), ['data:image/png;base64,' + capture.toString('base64'), result.pixels]);
    expect.soft(masks, name).toEqual([drop ? '1111' : mask, mask]);
    if (drop) {
      expect(masks[0], 'dropped DOM clip must break parity').not.toBe(masks[1]);
      return;
    }
    const counts = skip ? [0, 1] : [Number(Boolean(polygon)), 0];
    expect.soft(result.first, name).toEqual([...counts, ...counts]);
    expect.soft(result.framesReused, name).toBe(1);
    expect.soft(result.reused, name + ' reused').toEqual(result.first);
  }
  try {
    await check('left', left, '1100');
    await check('clear', null, '1111');
    await check('right', right, '0011');
    await check('outside', [80, 0, 90, 0, 90, 128, 80, 128], '0000');
    await check('empty', [], '1111', true);
    await check('two points', [0, 0, 10, 10], '1111', true);
    await check('zero area', [-40, 0, 0, 64, 40, 128], '1111', true);
    await check('crossing', [-64, 0, 64, 128, -64, 128, 64, 0], '1111', true);
    await check('unequal crossing', [-64, 0, 64, 128, -32, 128, 64, 0], '1111', true);
    await check('planted omission', left, '1100', false, true);
  } finally {
    await page.evaluate(() => window.clips.dispose());
  }
});

test('mount refusals and repeated disposal release listeners, surfaces and frame requests', async ({ page }) => {
  const audit = await page.evaluate(async ({ modelUrl, slots }) => {
    const root = document.createElement('div');
    root.style.cssText = 'width:128px;height:128px';
    document.body.append(root);
    const active = new Map<string, Set<EventListenerOrEventListenerObject>>();
    const add = EventTarget.prototype.addEventListener;
    const remove = EventTarget.prototype.removeEventListener;
    const frames = new Map<number, FrameRequestCallback>();
    let serial = 0;
    const request = window.requestAnimationFrame;
    const cancel = window.cancelAnimationFrame;
    window.requestAnimationFrame = cb => { frames.set(++serial, cb); return serial; };
    window.cancelAnimationFrame = id => { frames.delete(id); };
    function listeners(target: EventTarget, type: string, capture: boolean) {
      const key = [target === root ? 'root' : 'window', type, capture].join('/');
      if (!active.has(key)) active.set(key, new Set());
      return active.get(key)!;
    }
    EventTarget.prototype.addEventListener = function(type, listener, options) {
      if (listener && (this === root || this === window)) listeners(this, type, typeof options === 'boolean' ? options : !!options?.capture).add(listener);
      add.call(this, type, listener, options);
    };
    EventTarget.prototype.removeEventListener = function(type, listener, options) {
      if (listener && (this === root || this === window)) listeners(this, type, typeof options === 'boolean' ? options : !!options?.capture).delete(listener);
      remove.call(this, type, listener, options);
    };
    const state = () => [root.childElementCount, [...active.values()].reduce((n, set) => n + set.size, 0), frames.size];
    const options = { modelUrl, loop: true, animation: 'idle', backend: 'canvas2d', planes: {
      background: { role: 'backdrop', slots: slots.background },
      actor: { role: 'figure', slots: [...slots.figure, ...slots.foreground] },
    } } as const;
    const mount = window.edgeProbe.mountComposedTake;
    const errors = [];
    const cycles = [];
    try {
      for (const change of [{ transitionMs: -1 }, { animation: 'absent' }, { planes: {} },
        { planes: { ...options.planes, actor: { role: 'figure' as const, slots: ['backdrop'] } } }]) {
        try {
          (await mount(root, { ...options, ...change })).dispose();
          errors.push('accepted');
        } catch (error) {
          errors.push((error as { code: string }).code);
        }
      }
      let previous: Awaited<ReturnType<typeof mount>> | undefined;
      for (let i = 0; i < 5; i++) {
        const take = await mount(root, options);
        previous?.dispose();
        previous?.render();
        const before = take.player.time;
        for (const [id, tick] of [...frames]) {
          frames.delete(id);
          tick(performance.now() + 16);
        }
        take.advance(0.05);
        take.render();
        const mounted = state();
        const time = take.player.time;
        take.dispose();
        const disposedTime = take.player.time;
        take.advance(1);
        take.render();
        take.setCamera('pan');
        take.dispose();
        cycles.push({ mounted, released: state(), advanced: time > before, inert: take.player.time === disposedTime && take.mode === 'fixed' && !take.canvas.isConnected });
        previous = take;
      }
      return { errors, cycles };
    } finally {
      EventTarget.prototype.addEventListener = add;
      EventTarget.prototype.removeEventListener = remove;
      window.requestAnimationFrame = request;
      window.cancelAnimationFrame = cancel;
      root.remove();
    }
  }, { modelUrl: model('overscan'), slots: SLOTS });
  expect(audit.errors).toEqual(['COMPOSED_INVALID_DISPLACEMENT', 'COMPOSED_LOOP_REQUIRED', 'COMPOSED_SLOT_PARTITION', 'COMPOSED_SLOT_PARTITION']);
  expect(audit.cycles).toEqual(Array(5).fill({ mounted: [1, 7, 1], released: [0, 0, 0], advanced: true, inert: true }));
});
