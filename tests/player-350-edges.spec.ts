import { expect, test } from '@playwright/test';
import { build } from 'vite';
import type { RigPlayer, RigPlayerOptions } from '../src/index.js';

type Library = typeof import('../src/index.js');

declare global {
  interface Window {
    playerEdges: {
      open: (rig: string, options?: RigPlayerOptions) => Promise<RigPlayer>;
      refusal: (call: () => void) => string | null;
      close: () => void;
    };
  }
}

// As in playback-edges.spec, serve the actual public entry from this checkout.
// The preview server supplies the compiled rigs, sidecars and atlas pages.
let source: string;
test.beforeAll(async () => {
  const bundle = await build({
    configFile: false, publicDir: false, logLevel: 'silent',
    build: { write: false, lib: { entry: 'src/index.ts', formats: ['es'] } },
  });
  const output = Array.isArray(bundle) ? bundle[0] : bundle;
  if (!('output' in output)) throw new Error('Expected an in-memory player bundle');
  const entry = output.output.find(item => item.type === 'chunk' && item.isEntry);
  if (entry?.type !== 'chunk') throw new Error('Missing the player entry');
  source = entry.code;
});

test.beforeEach(async ({ page }) => {
  const url = '/player-edges.js';
  await page.route('**/player-edges.html', route => route.fulfill({
    contentType: 'text/html', body: '<!doctype html><title>Player edge cases</title>',
  }));
  await page.route(`**${url}`, route => route.fulfill({ contentType: 'text/javascript', body: source }));
  await page.goto('/player-edges.html');
  await page.evaluate(async url => {
    const { RigPlayer, loadModel }: Library = await import(url);
    const cleanup: Array<() => void> = [];
    window.playerEdges = {
      async open(rig, options) {
        const assets = await loadModel({ modelUrl: `/rigs/${rig}/skeleton.model.json`, regions: 'atlas' });
        cleanup.push(() => assets.dispose());
        const root = document.body.appendChild(document.createElement('div'));
        cleanup.push(() => root.remove());
        const player = new RigPlayer(root, assets, { liveFrameChecks: true, seekStep: 0.125, ...options });
        cleanup.push(() => player.dispose());
        return player;
      },
      refusal(call) {
        try { call(); } catch (error) { return error instanceof Error ? error.message : String(error); }
        return null;
      },
      close() { for (const release of cleanup.reverse()) release(); },
    };
  }, url);
});

test.afterEach(async ({ page }) => {
  await page.evaluate(() => window.playerEdges?.close());
});

for (const operation of ['advance', 'seek', 'scheduled seek'] as const) {
  test(`${operation} cannot overwrite a play made inside pose evaluation`, async ({ page }) => {
    const result = await page.evaluate(async operation => {
      const { open } = window.playerEdges;
      let armed = false;
      const player: RigPlayer = await open('figure', {
        poser: 'oracle',
        adjust: (_, ctx) => {
          if (armed && ctx.trackTime === 0.125) {
            armed = false;
            player.play('nudge');
          }
        },
      });
      const reference = await open('figure', { poser: 'oracle' });
      reference.play('nudge');
      player.play('walk');
      const differentStart = JSON.stringify(player.posedFrame()) !== JSON.stringify(reference.posedFrame());
      if (operation === 'scheduled seek') {
        player.seek(0.25, time => {
          if (time === 0) player.play('nudge');
          return { wind: [1, 0], gravity: [0, 1] };
        });
      } else {
        armed = true;
        if (operation === 'advance') player.advance(0.125);
        else player.seek(0.25);
      }
      const read = (p: RigPlayer) => ({
        current: p.current, time: p.time, entry: p.entry(), badge: p.bone('badge'), frame: p.posedFrame().order,
      });
      const actual = read(player), expected = read(reference);
      player.advance(0.125);
      reference.advance(0.125);
      return { differentStart, actual, expected, next: read(player), continued: read(reference) };
    }, operation);
    expect(result.differentStart).toBe(true);
    expect(result.expected.current).toBe('nudge');
    expect(result.actual).toEqual(result.expected);
    expect(result.next).toEqual(result.continued);
  });
}

test('event replacement keeps the stepped completion and a completion may change the active set', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { open } = window.playerEdges;
    const player = await open('figure');
    const log: string[] = [];
    player.on('event', key => {
      log.push(key.name);
      player.play('walk');
    });
    player.on('complete', entry => log.push(entry.animation));
    player.play('nudge', { loop: false });
    player.advance(1);

    const sets = await open('sets');
    sets.play('dance');
    sets.on('complete', () => {
      sets.setSet('smile');
      sets.setSet('wink');
    });
    sets.advance(1);
    const face = () => sets.slotIdentity().slots.find(slot => slot.slot === 'face')?.attachment;
    const first = face();
    sets.seek(0.5);
    sets.setSet('smile');
    sets.seek(0.5);
    const smile = face();
    sets.setSet(null);
    return { log, entry: player.entry(), first, smile, uncovered: face() };
  });
  expect(result.log).toEqual(['hit', 'nudge']);
  expect(result.entry).toMatchObject({ animation: 'walk', trackTime: 0 });
  expect([result.first, result.smile, result.uncovered]).toEqual(['face_wink', 'face_smile', 'face_track']);
});

test('set changes inside adjust apply to the stepped pose and invalidate cached seeks', async ({ page }) => {
  const rows = await page.evaluate(async () => {
    let next: string | null = null;
    const player: RigPlayer = await window.playerEdges.open('sets', {
      adjust: (_, ctx) => {
        if (ctx.trackTime === 0.5 && next !== null) {
          const name = next;
          next = null;
          player.setSet(name);
        }
      },
    });
    player.play('dance');
    const read = () => {
      const slots = player.slotIdentity().slots;
      return [player.time, player.set, ...['body', 'face'].map(name => slots.find(s => s.slot === name)?.attachment)];
    };
    next = 'smile';
    player.advance(0.5);
    const advanced = read();
    next = 'wink';
    player.seek(0.5);
    const sought = read();
    player.seek(0);
    player.seek(0.5);
    return [advanced, sought, read()];
  });
  expect(rows).toEqual([
    [0.5, 'smile', 'body_track', 'face_smile'],
    [0.5, 'wink', 'body_track', 'face_wink'],
    [0.5, 'wink', 'body_track', 'face_wink'],
  ]);
});

test('invalid clock inputs preserve entry, lease and pose on both posers', async ({ page }) => {
  const rows = await page.evaluate(async () => {
    const { open, refusal } = window.playerEdges;
    const rows = [];
    for (const poser of ['auto', 'oracle'] as const) {
      const player = await open('turned', { poser });
      player.play('hold');
      const lease = player.liveFrame();
      const read = () => ({ time: player.time, generation: player.generation, count: lease.count,
        entry: player.entry(), frame: player.posedFrame().order });
      const before = read();
      const inputs = [-1, NaN, -Infinity, Infinity];
      const advance = inputs.map(dt => refusal(() => player.advance(dt)));
      const seek = inputs.map(time => refusal(() => player.seek(time)));
      rows.push({ poser: player.poser, advance, seek, before, after: read() });
    }
    return rows;
  });
  expect(rows.map(row => row.poser)).toEqual(['runtime', 'oracle: explicitly selected']);
  for (const row of rows) {
    expect(row.advance).toEqual([null, null, null, row.poser === 'runtime'
      ? 'advance step must be finite, got Infinity'
      : "the live track's step 1 is Infinity, not a finite time at or above 0"]);
    expect(row.seek).toEqual(['-1', 'NaN', '-Infinity', 'Infinity'].map(
      value => `seek time must be a finite time at or above 0, got ${value}`,
    ));
    expect(row.after).toEqual(row.before);
  }
});

test('a refused step cannot finish an ease or change the predicted attachment swap', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { open, refusal } = window.playerEdges;
    const read = (p: RigPlayer) => [p.time, p.bone('shoulder').rotationX,
      p.slotIdentity().slots.find(slot => slot.slot === 'arm_upper')?.attachment];
    const run = async (when: 'before' | 'during' | 'control') => {
      const player = await open('gesture', { poser: 'oracle' });
      player.play('swing');
      const reject = () => refusal(() => player.advance(Infinity));
      const before = when === 'before' ? reject() : null;
      player.setSet('wave', { ease: 1 });
      const start = read(player);
      const during = when === 'during' ? reject() : null;
      player.advance(0.125);
      const early = read(player);
      player.advance(0.875);
      return { error: before ?? during, frames: [start, early, read(player)] };
    };
    return { control: await run('control'), before: await run('before'), during: await run('during') };
  });
  expect(result.control.frames.map(frame => frame[2])).toEqual(['arm_upper', 'arm_upper', 'arm_upper_wave']);
  for (const row of [result.before, result.during]) {
    expect(row.error).toContain('is Infinity, not a finite time');
    expect(row.frames).toEqual(result.control.frames);
  }
});

test('rapid replacements drop queues and a zero-duration empty entry clears without completion', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const player = await window.playerEdges.open('figure', { tracks: true });
    const completed: string[] = [];
    player.on('complete', value => completed.push(value.animation));
    player.play('walk');
    player.play('nudge', { track: 1 });
    player.queue('walk', { track: 1, delay: 0.125 });
    player.play('cover', { track: 1 });
    player.setAlpha(1, 0.5);
    player.advance(0.25);
    player.advance(0.25);
    const replacement = player.entry(1);
    player.clear(1);
    const empty = player.entry(1);
    player.advance(0.125);
    player.advance(0.125);
    return { replacement, empty, layer: player.entry(1), base: player.entry(), completed };
  });
  expect(result.replacement).toMatchObject({ animation: 'cover', trackTime: 0.5, alpha: 0.5 });
  expect(result.empty).toMatchObject({ animation: null, duration: 0, animationTime: 0 });
  expect(result.layer).toBeNull();
  expect(result.base).toMatchObject({ animation: 'walk', trackTime: 0.75 });
  expect(result.completed).toEqual([]);
});

test('rapid skin switches replace the mesh without changing time or retained geometry', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const player = await window.playerEdges.open('topology', { skin: 'base' });
    player.play('swap');
    player.seek(0.25);
    const held = player.posedFrame();
    const original = JSON.stringify(held);
    const rows = ['alt', 'twin', 'base', 'alt'].map(skin => {
      player.skin = skin;
      const frame = player.posedFrame();
      const mesh = frame.order.find(item => item.slot === 's');
      const identity = player.slotIdentity().slots.find(slot => slot.slot === 's');
      return [player.time, identity?.skin, mesh?.kind === 'mesh' ? mesh.triangles.length : -1,
        frame.generation === player.liveFrame().generation];
    });
    return { rows, retained: JSON.stringify(held) === original };
  });
  expect(result.retained).toBe(true);
  expect(result.rows).toEqual([
    [0.25, 'alt', 6, true], [0.25, 'twin', 3, true], [0.25, 'base', 3, true], [0.25, 'alt', 6, true],
  ]);
});

test('double disposal invalidates a lease and seek cannot silently reopen the discarded track', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { open, refusal } = window.playerEdges;
    const player = await open('turned');
    player.play('hold');
    player.advance(0.25);
    const lease = player.liveFrame();
    const retained = player.posedFrame();
    player.dispose();
    player.dispose();
    const stale = refusal(() => lease.count);
    const borrow = refusal(() => player.liveFrame());
    const empty = player.posedFrame().order;
    const seek = refusal(() => player.seek(0.5));
    player.advance(0.125);
    return { stale, borrow, empty, seek, current: player.current, entry: player.entry(), time: player.time,
      after: player.posedFrame().order, retained: retained.order.length };
  });
  expect(result.stale).toContain('LIVE_FRAME_STALE');
  expect(result.borrow).toBe('LIVE_FRAME_DISPOSED: cannot borrow a frame after dispose');
  expect(result.empty).toEqual([]);
  expect(result.seek).toBe('seek before play: no animation is open');
  expect(result).toMatchObject({ current: null, entry: null, time: 0, after: [], retained: 2 });
});
