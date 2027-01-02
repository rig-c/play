import type { CompiledDocument, LiveTrack, LiveTracks, PhysicsEnvironment, PhysicsParameters, RawPose } from '@rig-c/core/core';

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
  env?: PhysicsEnvironment;
}

interface TrackInternal {
  readonly first: RawPose;
  readonly parameters: PhysicsParametersInternal;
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
  previous: MixerEntryInternal | null;
  next: MixerEntryInternal | null;
  mixingFrom: MixerEntryInternal | null;
  mixingTo: MixerEntryInternal | null;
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
  readonly parameters: PhysicsParametersInternal;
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

interface PhysicsParametersInternal {
  readonly evaluated: Map<string, PhysicsParameters>;
}

interface PhysicsContextSnapshot {
  readonly phase: 'reset' | 'update';
  readonly time: number;
  readonly last: number;
  readonly loop: boolean | undefined;
  readonly env: PhysicsEnvironment | undefined;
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

function copyPhysicsStates(source: ReadonlyMap<string, PhysicsStateInternal>): Map<string, PhysicsStateInternal> {
  const states = new Map<string, PhysicsStateInternal>();
  for (const [name, state] of source) states.set(name, { ...state });
  return states;
}

function capturePhysicsContext(ctx: PhysicsContextInternal): PhysicsContextSnapshot {
  return {
    phase: ctx.phase,
    time: ctx.time,
    last: ctx.last,
    loop: ctx.loop,
    env: ctx.env,
    states: copyPhysicsStates(ctx.states),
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

/** Core's live wrappers and mixer use prototype methods and own mutable fields. */
function copyCoreObject<T extends object>(source: T, fields: Partial<T>): T {
  return Object.assign(Object.create(Object.getPrototypeOf(source)) as T, source, fields);
}

function copyMixer(mixer: TracksInternal['mixer']): TracksInternal['mixer'] {
  const entries = new Map<MixerEntryInternal, MixerEntryInternal>();
  const copyEntry = (entry: MixerEntryInternal | null): MixerEntryInternal | null => {
    if (entry === null) return null;
    let copy = entries.get(entry);
    if (copy === undefined) {
      copy = { ...entry, timelineMode: entry.timelineMode.slice(), timelinesRotation: entry.timelinesRotation.slice() };
      entries.set(entry, copy);
    }
    return copy;
  };
  const tracks: Array<MixerEntryInternal | null> = new Array(mixer.tracks.length);
  for (let i = 0; i < mixer.tracks.length; i++) tracks[i] = copyEntry(mixer.tracks[i]);
  // The map iterator also visits entries discovered through queues and mixes.
  for (const [entry, copy] of entries) {
    copy.previous = copyEntry(entry.previous);
    copy.next = copyEntry(entry.next);
    copy.mixingFrom = copyEntry(entry.mixingFrom);
    copy.mixingTo = copyEntry(entry.mixingTo);
    const holdMix = entry.timelineHoldMix;
    if (holdMix.length === 0) {
      copy.timelineHoldMix = [];
    } else {
      const copied = new Array(holdMix.length);
      for (let i = 0; i < holdMix.length; i++) {
        const held = holdMix[i];
        copied[i] = held === null || held === undefined ? held : copyEntry(held as MixerEntryInternal);
      }
      copy.timelineHoldMix = copied;
    }
  }
  return copyCoreObject(mixer, { tracks, propertyIds: new Map(mixer.propertyIds) });
}

function isSingleTrack(live: TrackInternal | TracksInternal): live is TrackInternal {
  return Object.hasOwn(live, 'first');
}

/** Isolate the speculative pose from the live track, including during user adjustment. */
function carryTrial(stepper: LiveTrack | LiveTracks): RawPose {
  const live = stepper as unknown as TrackInternal | TracksInternal;
  const source = physicsContextOf(stepper);
  const parameters = copyCoreObject(live.parameters, { evaluated: new Map(live.parameters.evaluated) });
  const ctx = { ...source, parameters, states: copyPhysicsStates(source.states) };
  if (isSingleTrack(live)) {
    const track = copyCoreObject(live, { parameters, track: { ...live.track, ctx } });
    return (track as unknown as LiveTrack).step(0);
  }
  // Core's started Tracks.step always calls path.step with first=false. Its
  // world evaluation uses path.ctx, and the path's reset closure is unused.
  const tracks = copyCoreObject(live, { parameters, path: { ...live.path, ctx }, mixer: copyMixer(live.mixer) });
  return (tracks as unknown as LiveTracks).step(0);
}

const SCOPE_FIELDS = ['bone', 'subtree', 'constraints'] as const;
const MOTION_FIELDS = ['translation', 'rotation'] as const;
const TRANSLATION_FIELDS = ['x', 'y'] as const;
const ROTATION_FIELDS = ['degrees', 'pivot'] as const;

function safeText(value: unknown): string {
  if (typeof value === 'symbol') return value.toString();
  try {
    return String(value);
  } catch {
    return '[object null]';
  }
}

function assertMotionObject(value: unknown, fields: readonly string[], where: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error(`physicsMoved: ${where} must be an object`);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || !fields.includes(key)) throw new Error(`physicsMoved: unknown ${where} field ${safeText(key)}`);
  }
  return value as Record<string, unknown>;
}

function assertFiniteNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`physicsMoved: ${field} must be a finite number, got ${safeText(value)}`);
  return value;
}

function ownProperty(value: object, key: PropertyKey): unknown {
  return Object.hasOwn(value, key) ? Reflect.get(value, key) : undefined;
}

export function resolveMotion(view: CompiledDocument, scope: unknown, motion: unknown) {
  const selection = assertMotionObject(scope, SCOPE_FIELDS, 'scope');
  const keys = Object.getOwnPropertyNames(selection);
  if (keys.length !== 1) throw new Error('physicsMoved: scope must name exactly one of bone, subtree, constraints');
  const kind = keys[0];
  let names: string[];
  if (kind === 'constraints') {
    const constraints = ownProperty(selection, 'constraints');
    if (!Array.isArray(constraints)) throw new Error('physicsMoved: constraints must be an array of exact physics names');
    const seen = new Set<string>();
    names = [];
    for (let index = 0, length = constraints.length; index < length; index++) {
      const name = ownProperty(constraints, index);
      if (typeof name !== 'string') throw new Error(`physicsMoved: constraint name ${safeText(name)} must be a string`);
      if (seen.has(name)) continue;
      let matched = view.constraints.find((c) => c.kind === 'physics' && c.name === name);
      if (matched === undefined) matched = view.constraints.find((c) => c.name === name);
      if (matched === undefined) throw new Error(`physicsMoved: no constraint ${JSON.stringify(name)}`);
      if (matched.kind !== 'physics') throw new Error(`physicsMoved: constraint ${JSON.stringify(name)} is ${matched.kind}, not physics`);
      seen.add(name);
      names.push(name);
    }
  } else {
    const name = ownProperty(selection, kind);
    const parents = new Map<string, string | undefined>();
    for (let i = 0; i < view.bones.length; i++) {
      const bone = view.bones[i];
      parents.set(bone.name, bone.parent);
    }
    if (typeof name !== 'string' || !parents.has(name)) throw new Error(`physicsMoved: no bone ${JSON.stringify(name)}`);
    const maxDepth = view.bones.length;
    names = [];
    for (let i = 0; i < view.constraints.length; i++) {
      const c = view.constraints[i];
      if (c.kind !== 'physics') continue;
      const bone = (c.record as { bone?: string } | undefined)?.bone;
      let match = false;
      if (kind === 'bone') {
        match = bone === name;
      } else {
        let steps = 0;
        for (let at = bone; at !== undefined && steps <= maxDepth; at = parents.get(at), steps++) {
          if (at === name) {
            match = true;
            break;
          }
        }
      }
      if (match) names.push(c.name);
    }
  }
  const input = assertMotionObject(motion, MOTION_FIELDS, 'motion');
  const motionKeys = Object.getOwnPropertyNames(input);
  if (motionKeys.length !== 1) throw new Error('physicsMoved: motion must name exactly one of translation, rotation');
  let x: number, y: number, degrees: number | undefined;
  if (motionKeys[0] === 'translation') {
    const t = assertMotionObject(ownProperty(input, 'translation'), TRANSLATION_FIELDS, 'translation');
    x = assertFiniteNumber(ownProperty(t, 'x'), 'translation.x');
    y = assertFiniteNumber(ownProperty(t, 'y'), 'translation.y');
  } else {
    const r = assertMotionObject(ownProperty(input, 'rotation'), ROTATION_FIELDS, 'rotation');
    degrees = assertFiniteNumber(ownProperty(r, 'degrees'), 'rotation.degrees');
    const pivot = ownProperty(r, 'pivot');
    if (!Array.isArray(pivot) || pivot.length !== 2) throw new Error('physicsMoved: rotation.pivot must be two finite world coordinates');
    x = assertFiniteNumber(ownProperty(pivot, 0), 'rotation.pivot[0]');
    y = assertFiniteNumber(ownProperty(pivot, 1), 'rotation.pivot[1]');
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
  const parentOf = new Map<string, string | undefined>();
  for (let i = 0; i < view.bones.length; i++) {
    const bone = view.bones[i];
    parentOf.set(bone.name, bone.parent);
  }
  const maxDepth = view.bones.length;
  /** The deepest changed bone on the way from `bone` to the root (itself included). */
  const anchorOf = (bone: string): string | undefined => {
    let steps = 0;
    for (let b: string | undefined = bone; b !== undefined && steps <= maxDepth; b = parentOf.get(b), steps++) {
      if (changed.has(b)) return b;
    }
    return undefined;
  };
  const ctx = physicsContextOf(stepper);
  const affected: Array<{ name: string; anchor: string; state: PhysicsStateInternal }> = [];
  for (const c of view.constraints) {
    if (c.kind !== 'physics') continue;
    const bone = (c.record as { bone?: string } | undefined)?.bone;
    const anchor = bone === undefined ? undefined : anchorOf(bone);
    if (anchor === undefined) continue;
    const state = ctx.states.get(c.name);
    // A constraint not updated yet, or pending, takes its bone as it finds it on its next update.
    if (state === undefined || state.pending) continue;
    affected.push({ name: c.name, anchor, state });
  }
  if (affected.length === 0) return;
  if (mode === 'reset') {
    for (const { state: s } of affected) {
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
  // Carry compares the held pose with a trial step(0) under the new drawn rotations.
  const anchors = new Set<string>();
  for (let i = 0; i < affected.length; i++) anchors.add(affected[i].anchor);
  const old = new Map<string, RawPose['bones'][number]>();
  for (let i = 0; i < rawPose.bones.length; i++) {
    const b = rawPose.bones[i];
    if (anchors.has(b.name)) old.set(b.name, b);
  }
  const live = stepper as unknown as TrackInternal | TracksInternal;
  const { steps, refused } = live;
  const trialPose = carryTrial(stepper);
  // An adjustment callback may itself step the live track. Its new state
  // belongs to the new pose, so the held pose is no longer a carry source.
  if (live.steps !== steps || live.refused !== refused) return;
  const now = new Map<string, RawPose['bones'][number]>();
  for (let i = 0; i < trialPose.bones.length; i++) {
    const b = trialPose.bones[i];
    if (anchors.has(b.name)) now.set(b.name, b);
  }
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
    // A singular anchor has no inverse. Leave its chains as they are.
    if (!Number.isFinite(det) || det === 0) continue;
    const ia = o.d / det;
    const ib = -o.b / det;
    const ic = -o.c / det;
    const id = o.a / det;
    const a = n.a * ia + n.b * ic;
    const b = n.a * ib + n.b * id;
    const c = n.c * ia + n.d * ic;
    const d = n.c * ib + n.d * id;
    const tx = n.worldX - (a * o.worldX + b * o.worldY);
    const ty = n.worldY - (c * o.worldX + d * o.worldY);
    if (Number.isFinite(a) && Number.isFinite(b) && Number.isFinite(c)
      && Number.isFinite(d) && Number.isFinite(tx) && Number.isFinite(ty)) {
      maps.set(anchor, [a, b, c, d, tx, ty]);
    }
  }
  for (const { name, anchor, state: s } of affected) {
    const m = maps.get(anchor);
    if (m === undefined || ctx.states.get(name) !== s || s.pending) continue;
    const a = m[0], b = m[1], c = m[2], d = m[3], x = m[4], y = m[5];
    const ux = a * s.ux + b * s.uy + x;
    const uy = c * s.ux + d * s.uy + y;
    const cx = a * s.cx + b * s.cy + x;
    const cy = c * s.cx + d * s.cy + y;
    const tx = a * s.tx + b * s.ty;
    const ty = c * s.tx + d * s.ty;
    // Publish the three transformed vectors together after checking their coordinates.
    if (Number.isFinite(ux) && Number.isFinite(uy) && Number.isFinite(cx)
      && Number.isFinite(cy) && Number.isFinite(tx) && Number.isFinite(ty)) {
      s.ux = ux;
      s.uy = uy;
      s.cx = cx;
      s.cy = cy;
      s.tx = tx;
      s.ty = ty;
    }
  }
}
