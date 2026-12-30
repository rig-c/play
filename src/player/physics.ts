import type { CompiledDocument, LiveTrack, LiveTracks, RawPose } from '@rig-c/core/core';
import type { PhysicsMotion, PhysicsMotionScope, RigEnvironment } from '../player.js';

interface PhysicsStateInternal {
  pending: boolean;
  lastTime: number;
  remaining: number;
  ux: number;
  uy: number;
  cx: number;
  cy: number;
  tx: number;
  ty: number;
  xOffset: number;
  xLag: number;
  xVelocity: number;
  yOffset: number;
  yLag: number;
  yVelocity: number;
  rotateOffset: number;
  rotateLag: number;
  rotateVelocity: number;
  scaleOffset: number;
  scaleLag: number;
  scaleVelocity: number;
}

interface PhysicsContextInternal {
  phase: 'reset' | 'update';
  time: number;
  states: Map<string, PhysicsStateInternal>;
  last: number;
  loop?: boolean;
  env?: RigEnvironment;
}

interface TrackInternal {
  readonly first: RawPose;
  readonly track: {
    trackTime: number;
    last: number;
    readonly ctx: PhysicsContextInternal;
  };
  steps: number;
  latest: number;
  refused: string | null;
}

interface MixerEntryInternal {
  delay: number;
  trackTime: number;
  trackLast: number;
  nextTrackLast: number;
  trackEnd: number;
  animationLast: number;
  nextAnimationLast: number;
  mixTime: number;
  mixDuration: number;
  totalAlpha: number;
  alpha: number;
  additive: boolean;
  keepHold: boolean;
  timelineMode: number[];
  timelineHoldMix: unknown[];
  timelinesRotation: number[];
}

interface TracksInternal {
  started: boolean;
  steps: number;
  time: number;
  refused: string | null;
  readonly path: {
    readonly ctx: PhysicsContextInternal;
  };
  readonly mixer: {
    readonly tracks: Array<MixerEntryInternal | null>;
    animationsChanged: boolean;
    readonly propertyIds: Map<string, number>;
  };
}

interface PhysicsContextSnapshot {
  readonly phase: 'reset' | 'update';
  readonly time: number;
  readonly last: number;
  readonly loop: boolean | undefined;
  readonly env: RigEnvironment | undefined;
  readonly states: ReadonlyMap<string, PhysicsStateInternal>;
}

interface TrackStateSnapshot {
  readonly kind: 'track';
  readonly steps: number;
  readonly latest: number;
  readonly refused: string | null;
  readonly trackTime: number;
  readonly last: number;
  readonly ctx: PhysicsContextSnapshot;
}

interface TracksStateSnapshot {
  readonly kind: 'tracks';
  readonly started: boolean;
  readonly steps: number;
  readonly time: number;
  readonly refused: string | null;
  readonly animationsChanged: boolean;
  readonly propertyIds: ReadonlyMap<string, number>;
  readonly entry: {
    readonly delay: number;
    readonly trackTime: number;
    readonly trackLast: number;
    readonly nextTrackLast: number;
    readonly trackEnd: number;
    readonly animationLast: number;
    readonly nextAnimationLast: number;
    readonly mixTime: number;
    readonly mixDuration: number;
    readonly totalAlpha: number;
    readonly alpha: number;
    readonly additive: boolean;
    readonly keepHold: boolean;
    readonly timelineMode: readonly number[];
    readonly timelineHoldMix: readonly unknown[];
    readonly timelinesRotation: readonly number[];
  } | null;
  readonly ctx: PhysicsContextSnapshot;
}

export type StepperStateSnapshot = TrackStateSnapshot | TracksStateSnapshot;

/** The physics context a live stepper carries from step to step. */
function physicsContextOf(stepper: LiveTrack | LiveTracks): PhysicsContextInternal {
  return 'first' in stepper ? (stepper as unknown as TrackInternal).track.ctx : (stepper as unknown as TracksInternal).path.ctx;
}

function capturePhysicsContext(ctx: PhysicsContextInternal): PhysicsContextSnapshot {
  const states = new Map<string, PhysicsStateInternal>();
  for (const [name, s] of ctx.states) states.set(name, { ...s });
  return {
    phase: ctx.phase,
    time: ctx.time,
    last: ctx.last,
    loop: ctx.loop,
    env: ctx.env,
    states,
  };
}

function restorePhysicsContext(ctx: PhysicsContextInternal, snap: PhysicsContextSnapshot): void {
  ctx.phase = snap.phase;
  ctx.time = snap.time;
  ctx.last = snap.last;
  if (snap.loop === undefined) delete ctx.loop;
  else ctx.loop = snap.loop;
  if (snap.env === undefined) delete ctx.env;
  else ctx.env = snap.env;
  ctx.states.clear();
  for (const [name, s] of snap.states) ctx.states.set(name, { ...s });
}

export function captureStepperState(stepper: LiveTrack | LiveTracks): StepperStateSnapshot {
  if ('first' in stepper) {
    const internal = stepper as unknown as TrackInternal;
    return {
      kind: 'track',
      steps: internal.steps,
      latest: internal.latest,
      refused: internal.refused,
      trackTime: internal.track.trackTime,
      last: internal.track.last,
      ctx: capturePhysicsContext(internal.track.ctx),
    };
  }
  const internal = stepper as unknown as TracksInternal;
  const entry = internal.mixer.tracks[0] ?? null;
  return {
    kind: 'tracks',
    started: internal.started,
    steps: internal.steps,
    time: internal.time,
    refused: internal.refused,
    animationsChanged: internal.mixer.animationsChanged,
    propertyIds: new Map(internal.mixer.propertyIds),
    entry:
      entry === null
        ? null
        : {
            delay: entry.delay,
            trackTime: entry.trackTime,
            trackLast: entry.trackLast,
            nextTrackLast: entry.nextTrackLast,
            trackEnd: entry.trackEnd,
            animationLast: entry.animationLast,
            nextAnimationLast: entry.nextAnimationLast,
            mixTime: entry.mixTime,
            mixDuration: entry.mixDuration,
            totalAlpha: entry.totalAlpha,
            alpha: entry.alpha,
            additive: entry.additive,
            keepHold: entry.keepHold,
            timelineMode: [...entry.timelineMode],
            timelineHoldMix: [...entry.timelineHoldMix],
            timelinesRotation: [...entry.timelinesRotation],
          },
    ctx: capturePhysicsContext(internal.path.ctx),
  };
}

export function restoreStepperState(stepper: LiveTrack | LiveTracks, snap: StepperStateSnapshot): void {
  if (snap.kind === 'track') {
    const internal = stepper as unknown as TrackInternal;
    internal.steps = snap.steps;
    internal.latest = snap.latest;
    internal.refused = snap.refused;
    internal.track.trackTime = snap.trackTime;
    internal.track.last = snap.last;
    restorePhysicsContext(internal.track.ctx, snap.ctx);
    return;
  }
  const internal = stepper as unknown as TracksInternal;
  internal.started = snap.started;
  internal.steps = snap.steps;
  internal.time = snap.time;
  internal.refused = snap.refused;
  internal.mixer.animationsChanged = snap.animationsChanged;
  internal.mixer.propertyIds.clear();
  for (const [k, v] of snap.propertyIds) internal.mixer.propertyIds.set(k, v);
  const entry = internal.mixer.tracks[0] ?? null;
  if (entry !== null && snap.entry !== null) {
    entry.delay = snap.entry.delay;
    entry.trackTime = snap.entry.trackTime;
    entry.trackLast = snap.entry.trackLast;
    entry.nextTrackLast = snap.entry.nextTrackLast;
    entry.trackEnd = snap.entry.trackEnd;
    entry.animationLast = snap.entry.animationLast;
    entry.nextAnimationLast = snap.entry.nextAnimationLast;
    entry.mixTime = snap.entry.mixTime;
    entry.mixDuration = snap.entry.mixDuration;
    entry.totalAlpha = snap.entry.totalAlpha;
    entry.alpha = snap.entry.alpha;
    entry.additive = snap.entry.additive;
    entry.keepHold = snap.entry.keepHold;
    entry.timelineMode = [...snap.entry.timelineMode];
    entry.timelineHoldMix = [...snap.entry.timelineHoldMix];
    entry.timelinesRotation = [...snap.entry.timelinesRotation];
  }
  restorePhysicsContext(internal.path.ctx, snap.ctx);
}

export function resolveMotion(view: CompiledDocument, scope: PhysicsMotionScope, motion: PhysicsMotion) {
  const object = (value: unknown, fields: readonly string[], where: string): Record<string, unknown> => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error(`physicsMoved: ${where} must be an object`);
    for (const key of Reflect.ownKeys(value)) if (typeof key !== 'string' || !fields.includes(key)) throw new Error(`physicsMoved: unknown ${where} field ${String(key)}`);
    return value as Record<string, unknown>;
  };
  const finite = (value: unknown, field: string): number => {
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`physicsMoved: ${field} must be a finite number, got ${String(value)}`);
    return value;
  };
  const selection = object(scope, ['bone', 'subtree', 'constraints'], 'scope');
  const keys = Object.keys(selection);
  if (keys.length !== 1) throw new Error('physicsMoved: scope must name exactly one of bone, subtree, constraints');
  const kind = keys[0];
  let names: string[];
  if (kind === 'constraints') {
    if (!Array.isArray(selection.constraints)) throw new Error('physicsMoved: constraints must be an array of exact physics names');
    names = [];
    for (const name of selection.constraints) {
      if (typeof name !== 'string') throw new Error(`physicsMoved: constraint name ${String(name)} must be a string`);
      const c = view.constraints.find((c) => c.kind === 'physics' && c.name === name)
        ?? view.constraints.find((c) => c.name === name);
      if (c === undefined) throw new Error(`physicsMoved: no constraint ${JSON.stringify(name)}`);
      if (c.kind !== 'physics') throw new Error(`physicsMoved: constraint ${JSON.stringify(name)} is ${c.kind}, not physics`);
      if (!names.includes(name)) names.push(name);
    }
  } else {
    const name = selection[kind];
    if (typeof name !== 'string' || !view.bones.some((b) => b.name === name)) throw new Error(`physicsMoved: no bone ${JSON.stringify(name)}`);
    const parents = new Map(view.bones.map((b) => [b.name, b.parent]));
    const includes = (bone: string | undefined): boolean => {
      if (kind === 'bone') return bone === name;
      for (let at = bone; at !== undefined; at = parents.get(at)) if (at === name) return true;
      return false;
    };
    names = view.constraints.filter((c) => c.kind === 'physics' && includes((c.record as { bone?: string } | undefined)?.bone)).map((c) => c.name);
  }
  const input = object(motion, ['translation', 'rotation'], 'motion');
  if (Object.keys(input).length !== 1) throw new Error('physicsMoved: motion must name exactly one of translation, rotation');
  let x: number, y: number, degrees: number | undefined;
  if ('translation' in input) {
    const t = object(input.translation, ['x', 'y'], 'translation');
    x = finite(t.x, 'translation.x'); y = finite(t.y, 'translation.y');
  } else {
    const r = object(input.rotation, ['degrees', 'pivot'], 'rotation');
    degrees = finite(r.degrees, 'rotation.degrees');
    if (!Array.isArray(r.pivot) || r.pivot.length !== 2) throw new Error('physicsMoved: rotation.pivot must be two finite world coordinates');
    x = finite(r.pivot[0], 'rotation.pivot[0]'); y = finite(r.pivot[1], 'rotation.pivot[1]');
  }
  // Validate even zero/before-play calls, then preserve the exact no-op path.
  if (names.length === 0 || (degrees === undefined ? x === 0 && y === 0 : degrees === 0)) return null;
  return { names, x, y, degrees };
}

export function transferPhysics(
  stepper: LiveTrack | LiveTracks, view: CompiledDocument, rawPose: RawPose,
  changed: ReadonlySet<string>, mode: 'carry' | 'reset', carryPlant: boolean,
): void {
  if (changed.size === 0) return;
  const parentOf = new Map(view.bones.map((b) => [b.name, b.parent]));
  /** The deepest changed bone on the way from `bone` to the root (itself included). */
  const anchorOf = (bone: string): string | undefined => {
    for (let b: string | undefined = bone; b !== undefined; b = parentOf.get(b)) if (changed.has(b)) return b;
    return undefined;
  };
  const ctx = physicsContextOf(stepper);
  const affected: Array<{ name: string; anchor: string }> = [];
  for (const c of view.constraints) {
    if (c.kind !== 'physics') continue;
    const bone = (c.record as { bone?: string } | undefined)?.bone;
    const anchor = bone === undefined ? undefined : anchorOf(bone);
    if (anchor === undefined) continue;
    const state = ctx.states.get(c.name);
    // A constraint not updated yet, or pending, takes its bone as it finds it on its next update.
    if (state === undefined || state.pending) continue;
    affected.push({ name: c.name, anchor });
  }
  if (affected.length === 0) return;
  if (mode === 'reset') {
    for (const { name } of affected) {
      const s = ctx.states.get(name) as PhysicsStateInternal;
      s.remaining = 0;
      s.lastTime = ctx.time;
      s.pending = true;
      s.xOffset = s.xLag = s.xVelocity = 0;
      s.yOffset = s.yLag = s.yVelocity = 0;
      s.rotateOffset = s.rotateLag = s.rotateVelocity = 0;
      s.scaleOffset = s.scaleLag = s.scaleVelocity = 0;
    }
    return;
  }
  // carry: W_old from the held pose, W_new from a trial step(0) under the new drawn rotations, undone.
  const anchors = new Set(affected.map((a) => a.anchor));
  const worlds = (pose: RawPose): Map<string, RawPose['bones'][number]> => {
    const out = new Map<string, RawPose['bones'][number]>();
    for (const b of pose.bones) if (anchors.has(b.name)) out.set(b.name, b);
    return out;
  };
  const old = worlds(rawPose);
  const snapshot = captureStepperState(stepper);
  const now = worlds(stepper.step(0));
  // The restore puts copies back: the states are read again by name below.
  restoreStepperState(stepper, snapshot);
  const maps = new Map<string, readonly [number, number, number, number, number, number]>();
  for (const anchor of anchors) {
    const o = old.get(anchor);
    const n = now.get(anchor);
    if (o === undefined || n === undefined) continue;
    if (carryPlant) {
      maps.set(anchor, [1, 0, 0, 1, 0, 0]);
      continue;
    }
    // M = W_new ∘ W_old⁻¹, as [a, b, c, d, x, y].
    const det = o.a * o.d - o.b * o.c;
    // A zero-scale anchor has no inverse: its chains are left as they are, as without the option, rather than written NaN.
    if (!Number.isFinite(det) || det === 0) continue;
    const ia = o.d / det;
    const ib = -o.b / det;
    const ic = -o.c / det;
    const id = o.a / det;
    const a = n.a * ia + n.b * ic;
    const b = n.a * ib + n.b * id;
    const c = n.c * ia + n.d * ic;
    const d = n.c * ib + n.d * id;
    maps.set(anchor, [a, b, c, d, n.worldX - (a * o.worldX + b * o.worldY), n.worldY - (c * o.worldX + d * o.worldY)]);
  }
  const states = physicsContextOf(stepper).states;
  for (const { name, anchor } of affected) {
    const m = maps.get(anchor);
    const s = states.get(name);
    if (m === undefined || s === undefined) continue;
    const [a, b, c, d, x, y] = m;
    const ux = s.ux;
    s.ux = a * ux + b * s.uy + x;
    s.uy = c * ux + d * s.uy + y;
    const cx = s.cx;
    s.cx = a * cx + b * s.cy + x;
    s.cy = c * cx + d * s.cy + y;
    const tx = s.tx;
    s.tx = a * tx + b * s.ty;
    s.ty = c * tx + d * s.ty;
  }
}
