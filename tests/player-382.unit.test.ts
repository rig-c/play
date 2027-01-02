import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { RuntimeFrames } from '../src/liveFrame.js';
import { readModelText, type ModelAssets } from '../src/loadModel.js';
import { RigPlayer } from '../src/player.js';
import { createListeners, subscribe } from '../src/player/subscriptions.js';

const fixture = new URL('./fixtures/composed-direction/original/skeleton.model.json', import.meta.url);
const document = readModelText(readFileSync(fixture, 'utf8'), 'composed-direction fixture');

function assets(dispose = () => {}): ModelAssets {
  return {
    spec: document.spec, document, animations: [], skins: ['default'], sets: [], stage: null,
    regions: 'blob', regionImages: new Map(), atlasRegions: new Map(), pageImages: new Map(), dispose,
  };
}

// The DOM renderer constructor doesn't touch the root. Draw tests intercept
// its public render method and inspect only frames posed by the real core.
const root = {} as HTMLElement;

test('constructor validation, setup reads and draw remain lazy', () => {
  assert.throws(() => new RigPlayer(root, assets(), { poser: 'bad' as 'auto' }), /poser must be auto or oracle/);
  assert.throws(() => new RigPlayer(root, assets(), { seekStep: 0 }), /seekStep must be a positive number/);
  assert.throws(() => new RigPlayer(root, assets(), { slots: ['absent'] }), /no slot named "absent"/);
  assert.throws(() => new RigPlayer(root, { ...assets(), regions: 'none' }), /regions: 'none'/);
  const player = new RigPlayer(root, assets(), { skin: 'default', slots: ['backdrop'], poser: 'oracle' });
  let draws = 0;
  player.renderer.render = () => { draws++; };
  assert.equal(player.skin, 'default');
  assert.equal(player.poser, 'oracle: explicitly selected');
  assert.deepEqual(player.slots, ['backdrop']);
  assert.equal(player.generation, 0);
  assert.equal(player.current, null);
  assert.ok(player.bounds());
  assert.deepEqual(player.posedFrame().order, []);
  player.draw();
  assert.equal(draws, 0);
  player.play('idle');
  assert.deepEqual(player.posedFrame().order.map(slot => slot.slot), ['backdrop']);
  player.draw();
  assert.equal(draws, 1);
  player.dispose();
});

test('stable runtime snapshots reuse draw rows and detach pose data', () => {
  const player = new RigPlayer(root, assets(), { liveFrameChecks: true, slots: ['backdrop', 'actor:torso'] });
  player.play('idle');
  assert.equal(player.poser, 'runtime');
  let walks = 0;
  const snapshot = RuntimeFrames.prototype.snapshot;
  RuntimeFrames.prototype.snapshot = function (draws) { walks++; return snapshot.call(this, draws); };
  try {
    const retained = player.posedFrame();
    const expected = player.posedFrame(['backdrop', 'actor:torso']);
    assert.equal(walks, 1);
    assert.deepEqual(retained, expected);
    assert.equal(JSON.stringify(retained), JSON.stringify(expected));
    assert.deepEqual(Object.getOwnPropertyDescriptor(retained, 'generation'), {
      value: player.generation, enumerable: false, writable: false, configurable: true,
    });
    const rigid = retained.order.find(slot => slot.kind === 'region');
    const mesh = retained.order.find(slot => slot.kind === 'mesh');
    const secondMesh = expected.order.find(slot => slot.kind === 'mesh');
    assert.ok(rigid && mesh && secondMesh);
    assert.strictEqual(mesh.uvs, secondMesh.uvs);
    assert.strictEqual(mesh.triangles, secondMesh.triangles);
    assert.notStrictEqual(mesh.vertices, secondMesh.vertices);
    const original = JSON.stringify(retained);
    const lease = player.liveFrame();
    player.color[3] = 0.5;
    assert.equal(player.posedFrame().order[0].tint[3], retained.order[0].tint[3] * 0.5);
    assert.throws(() => lease.count, /LIVE_FRAME_STALE/);
    player.advance(0.125);
    assert.equal(player.posedFrame().generation, player.generation);
    assert.equal(JSON.stringify(retained), original);
    assert.equal(walks, 1);
  } finally {
    RuntimeFrames.prototype.snapshot = snapshot;
    player.dispose();
  }
});

test('dynamic and explicit runtime filters retain their own draw selection', () => {
  let enabled = 'backdrop';
  let visits = 0;
  const player = new RigPlayer(root, assets(), { slots: slot => { visits++; return slot === enabled; } });
  player.play('idle');
  assert.equal(player.poser, 'runtime');
  assert.deepEqual(player.posedFrame().order.map(slot => slot.slot), ['backdrop']);
  enabled = 'foreground';
  visits = 0;
  assert.deepEqual(player.posedFrame().order.map(slot => slot.slot), ['foreground']);
  assert.equal(visits, 2 * document.doc.slots.length);
  assert.deepEqual(player.posedFrame(['backdrop']).order.map(slot => slot.slot), ['backdrop']);
  assert.equal(player.posedFrame(null).order.length, document.doc.slots.length);
  player.dispose();
});

test('clipped runtime snapshots retain shared, detached clip polygons', () => {
  const model = JSON.parse(readFileSync(fixture, 'utf8')) as {
    skins: Array<{ attachments: Record<string, Record<string, unknown>> }>;
  };
  // Replace one authored attachment. The core still computes every pose.
  model.skins[0].attachments.backdrop.backdrop = {
    kind: 'clipping', end: 'foreground', convex: true,
    vertices: { weighted: false, xy: [-64, 0, 64, 0, 64, 128, -64, 128] },
  };
  const subject = readModelText(JSON.stringify(model), 'composed-direction with clipping');
  const player = new RigPlayer(root, { ...assets(), document: subject });
  player.play('idle');
  assert.equal(player.poser, 'runtime');
  const first = player.posedFrame();
  const second = player.posedFrame();
  const clip = first.order[0].clip;
  assert.ok(first.order.length > 1 && clip && clip.polygon.length === 8);
  assert.ok(first.order.every(slot => slot.clip === clip));
  assert.deepEqual(second, first);
  assert.notStrictEqual(second.order[0].clip?.polygon, clip.polygon);
  player.dispose();
});

test('a reentrant colour read preserves the original snapshot filter', () => {
  const player = new RigPlayer(root, assets(), { slots: ['backdrop'] });
  player.play('idle');
  assert.equal(player.poser, 'runtime');
  let reentered = false;
  Object.defineProperty(player.color, '0', { get() {
    if (!reentered) {
      reentered = true;
      player.slots = ['foreground'];
    }
    return 1;
  } });
  const first = player.posedFrame();
  assert.equal(reentered, true);
  assert.equal(first.generation, player.generation);
  assert.deepEqual(first.order.map(slot => slot.slot), ['backdrop']);
  assert.deepEqual(player.posedFrame().order.map(slot => slot.slot), ['foreground']);
  player.dispose();
});

test('subscriptions allocate storage only for the subscribed topic', () => {
  const first = createListeners();
  const second = createListeners();
  assert.strictEqual(first.event, second.event);
  assert.strictEqual(first.complete, second.complete);
  const unsub = subscribe(first, 'event', () => {});
  assert.equal(first.event.size, 1);
  assert.equal(second.event.size, 0);
  assert.notStrictEqual(first.event, second.event);
  assert.strictEqual(first.complete, second.complete);
  const registered = first.event;
  unsub();
  unsub();
  assert.strictEqual(first.event, registered);
  assert.equal(first.event.size, 0);
});

test('late and reentrant subscriptions stay isolated across players', () => {
  const first = new RigPlayer(root, assets());
  const second = new RigPlayer(root, assets());
  first.play('idle');
  second.play('idle');
  const duration = first.entry()!.duration;
  assert.ok(duration > 0);
  const deliveries: string[] = [];
  let removeAgain = () => {};
  const remove = first.on('complete', ({ animation, track }) => {
    deliveries.push(`${animation}/${track}`);
    remove();
    removeAgain = first.on('complete', () => { deliveries.push('added during delivery'); });
  });
  second.advance(duration);
  assert.deepEqual(deliveries, []);
  first.advance(duration);
  assert.deepEqual(deliveries, ['idle/0', 'added during delivery']);
  removeAgain();
  first.advance(duration);
  assert.equal(deliveries.length, 2);
  first.dispose();
  second.dispose();
});

test('double disposal ends borrowing and replay without disposing shared assets', () => {
  let disposals = 0;
  const shared = assets(() => { disposals++; });
  const player = new RigPlayer(root, shared, { liveFrameChecks: true });
  const peer = new RigPlayer(root, shared);
  player.play('idle');
  peer.play('idle');
  const frame = player.posedFrame();
  const lease = player.liveFrame();
  player.dispose();
  player.dispose();
  assert.throws(() => lease.count, /LIVE_FRAME_STALE/);
  assert.throws(() => player.liveFrame(), /LIVE_FRAME_DISPOSED/);
  assert.throws(() => player.seek(0), /seek before play/);
  assert.equal(player.current, null);
  assert.equal(player.time, 0);
  assert.deepEqual(player.posedFrame().order, []);
  assert.ok(frame.order.length > 0);
  assert.ok(peer.posedFrame().order.length > 0);
  assert.equal(disposals, 0);
  peer.dispose();
  shared.dispose();
  assert.equal(disposals, 1);
});

test('failing oracle play leaves animation metadata unchanged', () => {
  const player = new RigPlayer(root, assets(), { poser: 'oracle' });
  player.play('idle');
  const before = player.entry()!;
  assert.throws(() => player.play('no-such-animation'));
  assert.equal(player.current, 'idle');
  assert.equal(player.entry()?.animation, before.animation);
  player.dispose();
});

test('runtime advance handles reentrant dispose and restores trackTime on thrown colour read', () => {
  const throwing = new RigPlayer(root, assets());
  throwing.play('idle');
  assert.equal(throwing.poser, 'runtime');
  let fail = true;
  Object.defineProperty(throwing.color, '0', {
    configurable: true,
    get() {
      if (fail) throw new Error('boom');
      return 1;
    },
  });
  const start = throwing.time;
  assert.throws(() => throwing.advance(0.1), /boom/);
  assert.equal(throwing.time, start);
  fail = false;
  throwing.advance(0.1);
  assert.equal(throwing.time, start + 0.1);
  throwing.dispose();

  const disposing = new RigPlayer(root, assets());
  disposing.play('idle');
  let disposed = false;
  Object.defineProperty(disposing.color, '0', {
    configurable: true,
    get() {
      if (!disposed) {
        disposed = true;
        disposing.dispose();
      }
      return 1;
    },
  });
  disposing.advance(0.1);
  assert.equal(disposed, true);
  assert.equal(disposing.current, null);
});

test('slotIdentity re-evaluates dynamic slot predicates without stale cache', () => {
  const player = new RigPlayer(root, assets());
  player.play('idle');
  let allow = true;
  player.slots = () => allow;
  const first = player.slotIdentity();
  assert.ok(first.slots.some(slot => slot.reason === null));
  allow = false;
  const second = player.slotIdentity();
  assert.ok(second.slots.every(slot => slot.reason === 'hidden'));
  player.dispose();
});

test('liveFrame snapshots colour once per walk', () => {
  const player = new RigPlayer(root, assets());
  player.play('idle');
  let reads = 0;
  Object.defineProperty(player.color, '0', {
    configurable: true,
    get() {
      reads++;
      return 0.5;
    },
  });
  const live = player.liveFrame();
  assert.equal(reads, 1);
  const firstDrawn = live.attachments[live.drawOrder[0]];
  assert.equal(live.tint[firstDrawn.slotIndex * 4], 0.5);
  player.dispose();
});

test('read-only environment query keeps the runtime poser active and activeSets stays frozen', () => {
  const player = new RigPlayer(root, assets());
  player.play('idle');
  assert.equal(player.poser, 'runtime');
  const env = player.environment();
  assert.deepEqual(env.wind, [1, 0]);
  assert.equal(player.poser, 'runtime');
  assert.equal(Object.isFrozen(player.activeSets), true);
  assert.strictEqual(player.activeSets, player.slotIdentity().sets);
  player.dispose();
});
