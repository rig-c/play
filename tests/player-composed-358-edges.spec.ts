import { expect, test } from '@playwright/test';
import { build } from 'vite';
import { model, SLOTS } from './composed-take/fixtures.js';

const modules = new Map<string, string>();
test.beforeAll(async () => {
  const result = await build({
    configFile: false, publicDir: false, logLevel: 'silent',
    build: {
      write: false,
      lib: { entry: { player: 'src/index.ts', take: 'src/composed-take.ts' }, formats: ['es'], fileName: (_, name) => name + '.js' },
    },
  });
  const bundle = Array.isArray(result) ? result[0] : result;
  if (!('output' in bundle)) throw new Error('Expected browser modules');
  for (const item of bundle.output) if (item.type === 'chunk') modules.set(item.fileName, item.code);
});

test.beforeEach(async ({ page }) => {
  await page.route('**/edges.html', route => route.fulfill({ contentType: 'text/html', body: '<body></body>' }));
  for (const [file, body] of modules) {
    await page.route('**/' + file, route => route.fulfill({ contentType: 'text/javascript', body }));
  }
  await page.goto('/edges.html');
});

const options = {
  modelUrl: model('overscan'), animation: 'idle', loop: true, autoStart: false, backend: 'canvas2d',
  planes: {
    sky: { role: 'backdrop', slots: SLOTS.background },
    actor: { role: 'figure', slots: [...SLOTS.figure, ...SLOTS.foreground] },
  },
} as const;

test('renderer swaps and refused DOM switches preserve independent camera and pose state', async ({ page }) => {
  const cycles = await page.evaluate(async options => {
    const playerUrl = '/player.js';
    const takeUrl = '/take.js';
    const { loadModel, RigPlayer }: typeof import('../src/index.js') = await import(playerUrl);
    const { mountComposedTake }: typeof import('../src/composed-take.js') = await import(takeUrl);
    const stage = document.body.appendChild(document.createElement('div'));
    stage.style.cssText = 'width:128px;height:128px';
    const root = document.body.appendChild(document.createElement('div'));
    const assets = await loadModel({ modelUrl: options.modelUrl });
    const player = new RigPlayer(root, assets, { mode: 'canvas' });
    player.play('idle', { loop: true });
    player.advance(0.25);
    player.renderer.pixelRatio = 2;
    player.renderer.clipping = false;
    const pose = JSON.stringify(player.posedFrame());
    const bounds = JSON.stringify(player.bounds());
    const observations = [];
    try {
      for (const mode of ['dom', 'canvas'] as const) {
        const take = await mountComposedTake(stage, options);
        try {
          take.setCamera('pan');
          const box = take.canvas.getBoundingClientRect();
          take.canvas.dispatchEvent(new PointerEvent('pointermove', {
            isPrimary: true, bubbles: true, pointerType: 'mouse', clientX: box.right + 500, clientY: box.top,
          }));
          take.advance(0.125, 100);
          take.render();
          const before = take.canvas.toDataURL();
          const beforeOffsets = take.offsets;
          const old = player.renderer;
          player.mode = mode;
          const next = player.renderer;
          player.mode = mode;
          let refusal = '';
          try { take.player.mode = 'dom'; } catch (error) { refusal = String(error); }
          take.render();
          const stable = take.canvas.isConnected && take.canvas.toDataURL() === before;
          take.setCamera('fixed');
          observations.push({
            swapped: old !== next && player.renderer === next && player.mode === mode,
            knobs: [next.pixelRatio, next.clipping],
            retained: JSON.stringify(player.posedFrame()) === pose && JSON.stringify(player.bounds()) === bounds,
            clocks: [player.time, take.player.time], stable, refused: refusal.includes("regions: 'none'"),
            pan: beforeOffsets.sky.x, fixed: take.offsets.sky.x,
          });
        } finally {
          take.dispose();
          take.dispose();
        }
      }
      return observations;
    } finally {
      player.dispose();
      assets.dispose();
      stage.remove();
      root.remove();
    }
  }, options);
  expect(cycles).toEqual(Array(2).fill({
    swapped: true, knobs: [2, false], retained: true, clocks: [0.25, 0.125],
    stable: true, refused: true, pan: -12.8, fixed: 0,
  }));
});

test('invalid displacement and slot failures leave a live sibling mount untouched', async ({ page }) => {
  const result = await page.evaluate(async options => {
    const url = '/take.js';
    const { mountComposedTake }: typeof import('../src/composed-take.js') = await import(url);
    const root = document.body.appendChild(document.createElement('div'));
    root.style.cssText = 'width:128px;height:128px';
    const live = await mountComposedTake(root, options);
    const errors = [];
    try {
      for (const patch of [
        { maxDisplacement: { x: NaN, y: 0 } }, { transitionMs: Infinity },
        { planes: { ...options.planes, sky: { ...options.planes.sky, gain: NaN } } },
        { planes: { sky: { ...options.planes.sky, slots: ['unknown'] }, actor: { ...options.planes.actor, slots: [] } } },
      ]) {
        try {
          (await mountComposedTake(root, { ...options, ...patch })).dispose();
          errors.push('accepted');
        } catch (error) { errors.push(String(error)); }
      }
      live.setCamera('parallax');
      live.advance(0.125);
      live.render();
      return { errors, count: root.childElementCount, connected: live.canvas.isConnected, time: live.player.time, mode: live.mode };
    } finally {
      live.dispose();
      root.remove();
    }
  }, options);
  expect(result).toEqual({
    errors: [...Array(3).fill(expect.stringContaining('COMPOSED_INVALID_DISPLACEMENT')),
      expect.stringContaining('COMPOSED_SLOT_PARTITION: sky has a non-drawable or duplicate slot "unknown"')],
    count: 1, connected: true, time: 0.125, mode: 'parallax',
  });
});
