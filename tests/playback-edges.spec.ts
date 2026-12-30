import { expect, test } from '@playwright/test';
import { build } from 'vite';
import type { RigComplete, RigEvent, RigPlayer, TrackEntry } from '../src/index.js';

type PlaybackLibrary = typeof import('../src/index.js');
type Delivery = { event: RigEvent } | { complete: RigComplete };
type Reading = {
  composed: boolean;
  current: string | null;
  entry: TrackEntry | null;
  generation: number;
  held: boolean;
  time: number;
  x: number;
};

declare global {
  interface Window {
    playbackEdges: {
      player: RigPlayer;
      deliveries: Delivery[];
      read: () => Reading;
      dispose: () => void;
    };
  }
}

type Key = { time: number; value: number };
type Clip = {
  name: string;
  duration: number;
  bones: Array<{ name: string; timelines: Array<{ name: string; keys: Key[] }> }>;
  slots: unknown[];
  events: Array<{ name: string; time: number }>;
};

const modelUrl = '/rigs/turned/skeleton.model.json';
const moduleUrl = '/playback-edges.js';
let moduleSource: string;

test.beforeAll(async () => {
  // Bundle the public entry in memory for the browser, as the preview serves the demo.
  const bundle = await build({
    configFile: false,
    logLevel: 'silent',
    build: { write: false, lib: { entry: 'src/index.ts', formats: ['es'] } },
  });
  const output = Array.isArray(bundle) ? bundle[0] : bundle;
  if (!('output' in output)) throw new Error('Expected the player bundle');
  const entry = output.output.find(item => item.type === 'chunk' && item.isEntry);
  if (entry?.type !== 'chunk') throw new Error('Missing the player bundle entry');
  moduleSource = entry.code;
});

for (const poser of ['auto', 'oracle'] as const) test.describe(poser, () => playbackCases(poser));

function playbackCases(poser: 'auto' | 'oracle'): void {
  test.beforeEach(async ({ page }) => {
    await page.route('**/playback-edges.html', route =>
      route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>RigPlayer playback edges</title>' }));
    await page.route(`**${moduleUrl}`, route =>
      route.fulfill({ contentType: 'text/javascript', body: moduleSource }));
    await page.route(`**${modelUrl}`, async route => {
      const response = await route.fetch();
      const model: {
        animations: Clip[];
        editorOrder: { animations: string[] };
        events: Array<{ name: string; int: number; float: number; string: string }>;
      } = await response.json();
      const template = model.animations.find(clip => clip.name === 'hold');
      if (!template) throw new Error('The turned fixture must have the hold clip');
      const clip = (name: string, duration: number, keys: Key[]): Clip => ({
        ...template, name, duration, slots: [], events: [],
        bones: [{ name: 'root', timelines: [{ name: 'translatex', keys }] }],
      });
      // Keep the compiled rig and atlas. Give its clips exact binary-fraction keys.
      const move = clip('move', 1, [{ time: 0, value: 0 }, { time: 1, value: 8 }]);
      move.events = [{ name: 'second', time: 0.25 }, { name: 'first', time: 0.25 }, { name: 'late', time: 0.75 }];
      model.events = [
        { name: 'second', int: 2, float: 0.5, string: 'two' },
        { name: 'first', int: 1, float: 0.25, string: 'one' },
        { name: 'late', int: 3, float: 0.75, string: 'three' },
      ];
      model.animations = [move,
        clip('alternate', 1, [{ time: 0, value: -8 }, { time: 1, value: -8 }]),
        clip('instant', 0, [{ time: 0, value: 16 }]),
      ];
      model.editorOrder.animations = model.animations.map(clip => clip.name);
      await route.fulfill({ response, json: model });
    });

    await page.goto('/playback-edges.html');
    await page.evaluate(async ({ moduleUrl, modelUrl, poser }) => {
      const { loadModel, RigPlayer }: PlaybackLibrary = await import(moduleUrl);
      const assets = await loadModel({ modelUrl, regions: 'atlas', setsUrl: null });
      const root = document.body.appendChild(document.createElement('div'));
      const player = new RigPlayer(root, assets, { seekStep: 0.125, poser });
      const deliveries: Delivery[] = [];
      player.on('event', event => deliveries.push({ event }));
      player.on('complete', complete => deliveries.push({ complete }));
      window.playbackEdges = {
        player, deliveries,
        read: () => ({
          composed: player.composed, current: player.current, entry: player.entry(), generation: player.generation,
          held: player.held, time: player.time, x: player.bone('root').x,
        }),
        dispose: () => {
          player.dispose();
          assets.dispose();
          root.remove();
        },
      };
    }, { moduleUrl, modelUrl, poser });
  });

  test.afterEach(async ({ page }) => {
    await page.evaluate(() => window.playbackEdges?.dispose());
  });

  test('looping seek wraps exact multiples and rejects a negative seek atomically', async ({ page }) => {
    const result = await page.evaluate(() => {
      const { player, read, deliveries } = window.playbackEdges;
      player.play('move');
      const start = player.posedFrame().order;
      const positions = [-0, 1, 3, 3.25, 0.75, 1.25].map(target => {
        player.seek(target);
        return {
          time: player.time, phase: player.entry()?.animationTime, x: player.bone('root').x,
          slots: player.posedFrame().order,
        };
      });
      const beforeRefusal = read();
      let refusal = '';
      try { player.seek(-0.25); } catch (error) { refusal = error instanceof Error ? error.message : String(error); }
      return { positions, start, beforeRefusal, afterRefusal: read(), refusal, deliveries };
    });

    expect(result.positions.map(({ time, phase, x }) => [time, phase, x])).toEqual([
      [0, 0, 0], [1, 0, 0], [3, 0, 0], [3.25, 0.25, 2], [0.75, 0.75, 6], [1.25, 0.25, 2],
    ]);
    for (const position of result.positions.slice(0, 3)) expect(position.slots).toEqual(result.start);
    expect(result.positions[3].slots).toEqual(result.positions[5].slots);
    expect(result.positions[3].slots).not.toEqual(result.start);
    expect(result.refusal).toBe('seek time must be a finite time at or above 0, got -0.25');
    expect(result.afterRefusal).toEqual(result.beforeRefusal);
    expect(result.deliveries).toEqual([]);
  });

  test('a zero-duration clip keeps its authored pose for looping and one-shot playback', async ({ page }) => {
    const rows = await page.evaluate(() => {
      const { player, deliveries } = window.playbackEdges;
      return [true, false].map(loop => {
        player.play('instant', { loop });
        deliveries.length = 0;
        const take = () => ({ entry: player.entry(), time: player.time, x: player.bone('root').x });
        const start = take();
        player.advance(0.5);
        player.advance(0.75);
        const advanced = take();
        const events = deliveries.slice();
        deliveries.length = 0;
        player.seek(2);
        const sought = take();
        player.seek(0);
        return { start, advanced, sought, reset: take(), events, seekDeliveries: deliveries.slice() };
      });
    });

    for (const [index, loop] of [true, false].entries()) {
      const at = (time: number) => ({
        entry: { animation: 'instant', loop, trackTime: time, animationTime: 0, duration: 0, alpha: 1, additive: false },
        time, x: 16,
      });
      expect(rows[index]).toEqual({
        start: at(0), advanced: at(1.25), sought: at(2), reset: at(0), seekDeliveries: [],
        events: loop ? Array(2).fill({ complete: { animation: 'instant', track: 0 } }) : [],
      });
    }
  });

  test('rapid play and clear discard queued entries and composed seek leaves the pose intact', async ({ page }) => {
    const result = await page.evaluate(() => {
      const { player, read, deliveries } = window.playbackEdges;
      const trySeek = () => {
        const before = read();
        let refusal = '';
        try { player.seek(0.5); } catch (error) { refusal = error instanceof Error ? error.message : String(error); }
        return { before, after: read(), refusal };
      };
      player.play('move');
      player.seek(0.125);
      player.queue('move', { delay: 0.25 });
      const queued = trySeek();
      player.play('alternate', { loop: false });
      for (const step of [0.25, 0.25, 0.125]) player.advance(step);
      const replaced = read();
      player.queue('move', { delay: 1 });
      player.clear();
      const cleared = trySeek();
      for (const step of [0.5, 0.5, 0.5]) player.advance(step);
      const afterDelay = read();
      player.play('move');
      const restarted = read();
      return { queued, replaced, cleared, afterDelay, restarted, deliveries };
    });

    for (const { before, after, refusal } of [result.queued, result.cleared]) {
      expect(refusal).toContain('seek is defined for a single animation on track 0');
      expect(after).toEqual(before);
    }
    expect(result.queued.before).toMatchObject({
      composed: true, current: 'move', entry: { trackTime: 0.125, animationTime: 0.125 }, x: 1,
    });
    expect(result.replaced.current).toBe('alternate');
    expect(result.replaced.entry).toEqual({
      animation: 'alternate', loop: false, trackTime: 0.625, animationTime: 0.625, duration: 1, alpha: 1, additive: false,
    });
    expect(result.replaced.x).toBe(-8);
    expect(result.cleared.before.current).toBeNull();
    expect(result.cleared.before.x).toBe(0);
    expect(result.afterDelay.current).toBeNull();
    expect(result.afterDelay.entry).toBeNull();
    expect(result.afterDelay.x).toBe(0);
    expect(result.restarted).toMatchObject({
      composed: true, current: 'move', entry: { trackTime: 0, animationTime: 0 }, x: 0,
    });
    expect(result.deliveries).toEqual([]);
  });

  test('equal-time keys keep their order and a wrap delivers events before completion', async ({ page }) => {
    const result = await page.evaluate(() => {
      const { player, deliveries } = window.playbackEdges;
      player.play('move');
      return [0.25, 0, 0.375, 0.625, 0, 0.125].map(step => {
        player.advance(step);
        return { time: player.time, deliveries: deliveries.splice(0) };
      });
    });

    const second = { event: { name: 'second', time: 0.25, int: 2, float: 0.5, string: 'two', track: 0 } };
    const first = { event: { name: 'first', time: 0.25, int: 1, float: 0.25, string: 'one', track: 0 } };
    const late = { event: { name: 'late', time: 0.75, int: 3, float: 0.75, string: 'three', track: 0 } };
    expect(result).toEqual([
      { time: 0.25, deliveries: [second, first] },
      { time: 0.25, deliveries: [] },
      { time: 0.625, deliveries: [] },
      { time: 1.25, deliveries: [late, second, first, { complete: { animation: 'move', track: 0 } }] },
      { time: 1.25, deliveries: [] },
      { time: 1.375, deliveries: [] },
    ]);
  });

  test('completion names the one-shot that reached its end when an event listener replaces it', async ({ page }) => {
    const result = await page.evaluate(() => {
      const { player, read, deliveries } = window.playbackEdges;
      player.play('move', { loop: false });
      player.seek(0.625);
      const removeListener = player.on('event', event => {
        if (event.name === 'late') player.play('alternate', { loop: false });
      });
      player.advance(0.375);
      removeListener();
      return { replacement: read(), deliveries, poser: player.poser };
    });

    expect(result.poser).toBe(poser === 'auto' ? 'runtime' : 'oracle: explicitly selected');
    expect(result.replacement).toMatchObject({ current: 'alternate', time: 0, x: -8 });
    expect(result.replacement.entry).toEqual({
      animation: 'alternate', loop: false, trackTime: 0, animationTime: 0, duration: 1, alpha: 1, additive: false,
    });
    expect(result.deliveries).toEqual([
      { event: { name: 'late', time: 0.75, int: 3, float: 0.75, string: 'three', track: 0 } },
      { complete: { animation: 'move', track: 0 } },
    ]);
  });

  test('zero scale and repeated hold toggles preserve the pose and do not replay keys', async ({ page }) => {
    const result = await page.evaluate(() => {
      const { player, read, deliveries } = window.playbackEdges;
      player.play('move', { loop: false });
      player.advance(0.125);
      const initial = read();
      player.timeScale = 0;
      player.advance(2);
      const frozen = read();
      player.hold();
      player.hold();
      player.timeScale = 1;
      player.advance(2);
      const held = read();
      player.seek(0.625);
      const sought = read();
      player.advance(2);
      const stillHeld = read();
      const silent = deliveries.splice(0);
      player.hold(false);
      player.hold(false);
      player.advance(0.375);
      const terminal = read();
      player.advance(0.5);
      return { initial, frozen, held, sought, stillHeld, silent, terminal, pastEnd: read(), deliveries };
    });

    expect(result.initial).toMatchObject({ held: false, time: 0.125, x: 1 });
    expect(result.frozen).toEqual(result.initial);
    expect(result.held).toEqual({ ...result.initial, held: true });
    expect(result.sought).toMatchObject({ held: true, time: 0.625, x: 5 });
    expect(result.stillHeld).toEqual(result.sought);
    expect(result.silent).toEqual([]);
    expect(result.terminal).toMatchObject({ held: false, time: 1, entry: { animationTime: 1 }, x: 8 });
    expect(result.pastEnd).toMatchObject({ held: false, time: 1.5, entry: { animationTime: 1 }, x: 8 });
    expect(result.deliveries).toEqual([
      { event: { name: 'late', time: 0.75, int: 3, float: 0.75, string: 'three', track: 0 } },
      { complete: { animation: 'move', track: 0 } },
    ]);
  });

  test('a listener opening a higher track cannot extend the completion batch', async ({ page }) => {
    const result = await page.evaluate(() => {
      const { player, deliveries } = window.playbackEdges;
      player.play('move', { loop: false });
      player.play('alternate', { track: 1, loop: false });
      player.on('event', event => {
        if (event.name === 'late') player.play('alternate', { track: 2 });
      });
      player.advance(1);
      return { deliveries, opened: player.entry(2) };
    });
    expect(result.opened).toMatchObject({ animation: 'alternate', trackTime: 0 });
    expect(result.deliveries.filter(row => 'complete' in row)).toEqual([
      { complete: { animation: 'move', track: 0 } },
      { complete: { animation: 'alternate', track: 1 } },
    ]);
  });
}
