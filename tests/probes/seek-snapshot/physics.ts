import { type RigPlayer } from '../../../src/index';

export interface InternalPhysicsState {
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

const PHYSICS_STATE_KEYS: ReadonlyArray<keyof InternalPhysicsState> = [
  'pending', 'lastTime', 'remaining', 'ux', 'uy', 'cx', 'cy', 'tx', 'ty',
  'xOffset', 'xLag', 'xVelocity', 'yOffset', 'yLag', 'yVelocity',
  'rotateOffset', 'rotateLag', 'rotateVelocity', 'scaleOffset', 'scaleLag', 'scaleVelocity',
];

interface InternalPhysicsCtx {
  phase: 'reset' | 'update';
  time: number;
  last: number;
  states: Map<string, InternalPhysicsState>;
}

export interface InternalTrackObj {
  track: {
    trackTime: number;
    last: number;
    ctx: InternalPhysicsCtx;
  };
}

export interface InternalTracksObj {
  path: {
    ctx: InternalPhysicsCtx;
  };
}

export interface InternalPlayerObj {
  track: InternalTrackObj | null;
  tracks: InternalTracksObj | null;
  seekCache: {
    grid: Map<number, { state: { ctx: { states: Map<string, InternalPhysicsState> } } }>;
    exact: Map<number, { state: { ctx: { states: Map<string, InternalPhysicsState> } } }>;
  } | null;
}

export interface PhysicsSnapshot {
  phase: 'reset' | 'update';
  time: number;
  last: number;
  states: Map<string, InternalPhysicsState>;
}

export const clonePhysicsCtx = (ctx: InternalPhysicsCtx): PhysicsSnapshot => {
  const states = new Map<string, InternalPhysicsState>();
  for (const [k, v] of ctx.states) states.set(k, { ...v });
  return {
    phase: ctx.phase,
    time: ctx.time,
    last: ctx.last,
    states,
  };
};

export const readPlayerPhysics = (p: RigPlayer): PhysicsSnapshot => {
  const internal = p as unknown as InternalPlayerObj;
  const ctx = internal.tracks ? internal.tracks.path.ctx : internal.track?.track.ctx;
  if (!ctx) throw new Error('RigPlayer has no active track/tracks physics context');
  return clonePhysicsCtx(ctx);
};

export const physicsWordCount = (snap: PhysicsSnapshot): number =>
  3 + snap.states.size * PHYSICS_STATE_KEYS.length;

export const diffPhysicsSnapshots = (actual: PhysicsSnapshot, expected: PhysicsSnapshot): string[] => {
  const diffs: string[] = [];
  if (actual.phase !== expected.phase) {
    diffs.push(`ctx.phase=${actual.phase} (expected ${expected.phase})`);
  }
  if (!Object.is(actual.time, expected.time)) {
    diffs.push(`ctx.time=${actual.time} (expected ${expected.time})`);
  }
  if (!Object.is(actual.last, expected.last)) {
    diffs.push(`ctx.last=${actual.last} (expected ${expected.last})`);
  }
  if (actual.states.size !== expected.states.size) {
    diffs.push(`ctx.states.size=${actual.states.size} (expected ${expected.states.size})`);
  }
  for (const [name, expState] of expected.states) {
    const actState = actual.states.get(name);
    if (!actState) {
      diffs.push(`${name}=missing`);
      continue;
    }
    for (const key of PHYSICS_STATE_KEYS) {
      if (!Object.is(actState[key], expState[key])) {
        diffs.push(`${name}.${key}=${String(actState[key])} (expected ${String(expState[key])})`);
      }
    }
  }
  return diffs;
};
