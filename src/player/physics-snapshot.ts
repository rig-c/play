import type { LiveTrack, LiveTracks, PhysicsEnvironment, PhysicsParameters, RawPose } from '@rig-c/core/core';

export interface PhysicsStateInternal {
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

export interface PhysicsContextInternal {
  phase: 'reset' | 'update';
  time: number;
  states: Map<string, PhysicsStateInternal>;
  last: number;
  loop?: boolean;
  env?: PhysicsEnvironment;
}

export interface TrackInternal {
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

export interface TracksInternal {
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
export function physicsContextOf(stepper: LiveTrack | LiveTracks): PhysicsContextInternal {
  return 'first' in stepper ? (stepper as unknown as TrackInternal).track.ctx : (stepper as unknown as TracksInternal).path.ctx;
}

export function copyPhysicsStates(source: ReadonlyMap<string, PhysicsStateInternal>): Map<string, PhysicsStateInternal> {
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
export function copyCoreObject<T extends object>(source: T, fields: Partial<T>): T {
  return Object.assign(Object.create(Object.getPrototypeOf(source)) as T, source, fields);
}

export function copyMixer(mixer: TracksInternal['mixer']): TracksInternal['mixer'] {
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

export function isSingleTrack(live: TrackInternal | TracksInternal): live is TrackInternal {
  return Object.hasOwn(live, 'first');
}
