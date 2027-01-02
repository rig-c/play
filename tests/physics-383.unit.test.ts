import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openTrack, openTracks, physicsClockStep, readModel, type LocalAdjust } from '@rig-c/core/core';
import { captureStepperState, resolveMotion, restoreStepperState, transferPhysics } from '../src/player/physics.js';

const model = readModel(JSON.stringify({
  spec: 'rigc-compiled/3', referenceScale: 100, stage: null,
  bones: [{ name: 'root' }, { name: 'tip', parent: 'root', x: 2 }],
  slots: [], skins: [], events: [],
  constraints: [{ kind: 'physics', name: 'spring', declaredIn: 'rig', bone: 'tip', x: 1 }],
  animations: ['idle', 'queued', 'reset'].map(name => ({
    name, duration: name === 'idle' ? 0 : 0.25, slots: [], attachments: [], drawOrder: [], events: [],
    bones: name === 'queued' ? [
      { name: 'root', timelines: [{ name: 'rotate', keys: [{ time: 0, value: 0 }, { time: 0.25, value: 90 }] }] },
    ] : [],
    constraints: {
      ik: [], transform: [], path: [], slider: [], physics: name === 'reset' ? [
        { name: 'spring', timelines: [{ name: 'reset', keys: [{ time: 0.0625 }, { time: 0.25 }] }] },
      ] : [],
    },
  })),
  editorOrder: { skins: [], animations: ['idle', 'queued', 'reset'] },
  images: [], pageGrids: [], droppedStates: [], absentParts: [], meshBones: [], meshes: [], physics: [],
  deformTransforms: [], trackDerivations: [], rig: {}, pages: [], spine: { sha256: '0'.repeat(64) },
}));
const changed = new Set(['root']);
const options = { reset: 'animation', clock: physicsClockStep } as const;

test('scoped physics motion validates exact own fields and allows zero motion', () => {
  const constraints = { constraints: ['spring', 'spring'] };
  assert.deepEqual(resolveMotion(model, constraints, { translation: { x: -2, y: 0 } }), {
    names: ['spring'], x: -2, y: 0, degrees: undefined,
  });
  assert.equal(resolveMotion(model, { bone: 'root' }, { translation: { x: 1, y: 0 } }), null);
  assert.equal(resolveMotion(model, { subtree: 'root' }, { rotation: { degrees: -0, pivot: [1, 2] } }), null);
  for (const x of [NaN, Infinity, -Infinity]) {
    assert.throws(() => resolveMotion(model, constraints, { translation: { x, y: 0 } }), /translation\.x.*finite/);
  }
  for (const key of ['__proto__', 'constructor']) {
    assert.throws(() => resolveMotion(model, constraints, { translation: { x: 1, y: 0, [key]: {} } }), /unknown translation field/);
  }
});

test('scoped physics motion cannot borrow variants or coordinates from prototypes', () => {
  const scope = { bone: 'tip' };
  const rotation = { degrees: 90, pivot: [0, 0] };
  const motion = Object.assign(Object.create({ translation: { x: 2, y: 3 } }), { rotation });
  assert.deepEqual(resolveMotion(model, scope, motion), { names: ['spring'], x: 0, y: 0, degrees: 90 });
  const translation = Object.assign(Object.create({ x: 2 }), { y: 0 });
  assert.throws(() => resolveMotion(model, scope, { translation }), /translation\.x.*finite/);
  const inheritedPivot = Object.assign(Object.create({ pivot: [0, 0] }), { degrees: 90 });
  assert.throws(() => resolveMotion(model, scope, { rotation: inheritedPivot }), /rotation\.pivot/);
});

test('scoped physics motion rejects sparse lists even with inherited entries', () => {
  const names = Array<string>(1);
  const pivot = Array<number>(2);
  pivot[0] = 0;
  const translation = { translation: { x: 1, y: 0 } };
  const rotation = { rotation: { pivot, degrees: 90 } };
  assert.throws(() => resolveMotion(model, { constraints: names }, translation), /constraint name/);
  assert.throws(() => resolveMotion(model, { bone: 'tip' }, rotation), /rotation\.pivot/);
  Object.setPrototypeOf(names, Object.assign(Object.create(Array.prototype), { 0: 'spring' }));
  Object.setPrototypeOf(pivot, Object.assign(Object.create(Array.prototype), { 1: 0 }));
  assert.throws(() => resolveMotion(model, { constraints: names }, translation), /constraint name/);
  assert.throws(() => resolveMotion(model, { bone: 'tip' }, rotation), /rotation\.pivot/);
});

test('a refused carry trial leaves the live track usable', () => {
  let refuse = false;
  const track = openTrack(model, 'idle', {
    ...options, loop: true, adjust: () => { if (refuse) throw new Error('adjustment refused'); },
  });
  const control = openTrack(model, 'idle', { ...options, loop: true });
  const pose = track.step(0.125);
  control.step(0.125);
  refuse = true;
  assert.throws(() => transferPhysics(track, model, pose, changed, 'carry', false), /adjustment refused/);
  refuse = false;
  assert.deepEqual(track.step(0.125), control.step(0.125));
});

test('a carry trial leaves queued entries on both tracks for the real step', () => {
  function queued() {
    const tracks = openTracks(model, options);
    for (const index of [0, 1]) {
      tracks.setAnimation(index, 'idle', { loop: true, mixDuration: 0 });
      tracks.addAnimation(index, 'queued', { loop: true, mixDuration: 0.0625, delay: 0.125 });
    }
    tracks.start();
    return { tracks, pose: tracks.step(0.125) };
  }
  const { tracks, pose } = queued();
  const { tracks: control } = queued();
  transferPhysics(tracks, model, pose, changed, 'carry', false);
  assert.deepEqual([tracks.current(0), tracks.current(1)], [control.current(0), control.current(1)]);
  assert.deepEqual(tracks.step(0), control.step(0));
  assert.deepEqual([tracks.current(0), tracks.current(1)], [control.current(0), control.current(1)]);
  assert.equal(tracks.current(1)?.animation, 'queued');
  assert.deepEqual(tracks.step(0.0625), control.step(0.0625));
});

test('a carry trial keeps effective physics readback until the real step', () => {
  const track = openTrack(model, 'idle', { ...options, loop: true });
  track.setPhysicsParameters('spring', { damping: 0 });
  const before = track.readPhysicsParameters('spring');
  assert.notEqual(before.effective?.damping, 0);
  transferPhysics(track, model, track.first, changed, 'carry', false);
  assert.deepEqual(track.readPhysicsParameters('spring'), before);
  track.step(0);
  assert.equal(track.readPhysicsParameters('spring').effective?.damping, 0);
});

test('an adjustment in a carry trial can deliberately update the live tracks', () => {
  let duringAdjust: (() => void) | undefined;
  const tracks = openTracks(model, { ...options, adjust: () => duringAdjust?.() });
  tracks.setAnimation(0, 'idle', { loop: true, mixDuration: 0 });
  const pose = tracks.start();
  duringAdjust = () => {
    duringAdjust = undefined;
    tracks.setAnimation(0, 'queued', { loop: true, mixDuration: 0 });
    tracks.setPhysicsParameters('spring', { damping: 0 });
    tracks.step(0.0625);
  };
  transferPhysics(tracks, model, pose, changed, 'carry', false);
  assert.equal(tracks.trackTime, 0.0625);
  assert.equal(tracks.current(0)?.animation, 'queued');
  assert.equal(tracks.current(0)?.trackTime, 0.0625);
  assert.equal(tracks.readPhysicsParameters('spring').effective?.damping, 0);
});

test('carry translates remembered origins without advancing either live track clock', () => {
  for (const mode of ['track', 'tracks'] as const) {
    let translated = false;
    const adjust: LocalAdjust = bones => {
      if (!translated) return;
      const root = bones.bone('root');
      root.x = 8;
      root.y = -4;
    };
    const live = mode === 'track'
      ? openTrack(model, 'idle', { ...options, loop: true, adjust })
      : openTracks(model, { ...options, adjust });
    if (!('first' in live)) {
      live.setAnimation(0, 'idle', { loop: true, mixDuration: 0 });
      live.start();
    }

    const pose = live.step(0.125);
    const before = captureStepperState(live);
    const origin = before.ctx.states.get('spring');
    assert.deepEqual([origin?.ux, origin?.uy, origin?.cx, origin?.cy], [2, 0, 2, 0], mode);
    translated = true;
    transferPhysics(live, model, pose, changed, 'carry', false);
    const after = captureStepperState(live);
    const carried = after.ctx.states.get('spring');
    assert.deepEqual([carried?.ux, carried?.uy, carried?.cx, carried?.cy], [10, -4, 10, -4], mode);
    assert.deepEqual([live.trackTime, after.ctx.time, after.steps], [pose.trackTime, before.ctx.time, before.steps], mode);
  }
});

test('carry keeps a chain intact when a finite anchor produces an overflowing inverse', () => {
  const track = openTrack(model, 'idle', { ...options, loop: true });
  const pose = track.step(0.125);
  const nearSingularPose = { ...pose, bones: pose.bones.map(bone => bone.name === 'root'
    ? { ...bone, a: Number.MIN_VALUE, b: 0, c: 0, d: 1 }
    : bone) };
  const before = captureStepperState(track);
  transferPhysics(track, model, nearSingularPose, changed, 'carry', false);
  assert.deepEqual(captureStepperState(track), before);
});

test('carry commits none of a chain when a transformed coordinate overflows', () => {
  let scale = 1;
  const track = openTrack(model, 'idle', {
    ...options, loop: true, adjust: bones => { bones.bone('root').scaleX = scale; },
  });
  track.physicsTranslate(-Number.MAX_VALUE, -1, ['spring']);
  const before = captureStepperState(track);
  scale = 2;
  transferPhysics(track, model, track.first, changed, 'carry', false);
  assert.deepEqual(captureStepperState(track), before);
});

test('a zero-duration loop retains the unwrapped physics clock through reset and snapshot replay', () => {
  const track = openTrack(model, 'idle', { ...options, loop: true });
  track.setPhysicsParameters('spring', { wind: 1 });
  const pose = track.step(0.125);
  assert.equal(pose.animationTime, 0);
  const before = captureStepperState(track);
  assert.equal(before.ctx.time, physicsClockStep(0.125));
  transferPhysics(track, model, pose, changed, 'reset', false);
  const reset = captureStepperState(track);
  assert.equal(reset.ctx.states.get('spring')?.pending, true);
  assert.equal(reset.ctx.states.get('spring')?.lastTime, before.ctx.time);
  assert.equal(reset.ctx.states.get('spring')?.remaining, 0);
  const continued = track.step(0.125);
  restoreStepperState(track, reset);
  assert.deepEqual(track.step(0.125), continued);
});

test('a snapshot before wrap preserves reset key crossing and continuation', () => {
  const track = openTrack(model, 'reset', { ...options, loop: true });
  track.setPhysicsParameters('spring', { wind: 1 });
  track.step(0.1875);
  const before = captureStepperState(track);
  const wrapped = track.step(0.125);
  assert.equal(wrapped.animationTime, 0.0625);
  assert.equal(captureStepperState(track).ctx.states.get('spring')?.xVelocity, 0);
  const next = track.step(0.0625);
  restoreStepperState(track, before);
  assert.deepEqual(track.step(0.125), wrapped);
  assert.deepEqual(track.step(0.0625), next);
});

test('resolveMotion formats null-prototype values safely and bounds parent cycles', () => {
  const nullProto = Object.create(null);
  assert.throws(
    () => resolveMotion(model, { bone: model.bones[0].name }, { translation: { x: nullProto, y: 0 } }),
    /physicsMoved: translation\.x must be a finite number, got \[object null\]/,
  );
  const cyclic = {
    ...model,
    bones: [
      { ...model.bones[0], name: 'a', parent: 'b' },
      { ...model.bones[0], name: 'b', parent: 'a' },
    ],
  };
  assert.equal(resolveMotion(cyclic, { subtree: 'a' }, { translation: { x: 1, y: 0 } }), null);
});
