import { type LiveTrack, type LiveTracks, type RawPose } from '@rig-c/core/core';
import { resolveMotion } from './physics.js';

import type { PlayerState, PhysicsMotionScope, PhysicsMotion, PhysicsParameterPatch, PhysicsParameterRead, RigEnvironment } from './state.js';

const DEFAULT_ENVIRONMENT: RigEnvironment = Object.freeze({ wind: Object.freeze([1, 0] as const), gravity: Object.freeze([0, 1] as const) });

export function setPhysicsParameters(player: PlayerState, name: string, patch: PhysicsParameterPatch): void {
  const live = requirePhysicsTrack(player, 'setPhysicsParameters', name);
  live.setPhysicsParameters(name, patch);
  const standing = live.readPhysicsParameters(name).override;
  if (standing !== null) player.physicsPatches.set(name, standing);
  player.clearSeekCache();
}

export function readPhysicsParameters(player: PlayerState, name: string): PhysicsParameterRead {
  const read = requirePhysicsTrack(player, 'readPhysicsParameters', name).readPhysicsParameters(name);
  if (player.heldParameters === null) return read;
  const effective = player.heldParameters.get(name)?.effective ?? null;
  return { override: read.override, effective: effective === null ? null : { ...effective } };
}

export function clearPhysicsParameters(player: PlayerState, name: string): void {
  requirePhysicsTrack(player, 'clearPhysicsParameters', name).clearPhysicsParameters(name);
  player.physicsPatches.delete(name);
  player.clearSeekCache();
}

export function requirePhysicsTrack(player: PlayerState, operation: string, name: string): LiveTrack | LiveTracks {
  const live = player.stepper();
  if (live === null) throw new Error(`${operation}(${JSON.stringify(name)}) before play: no live track`);
  return live;
}

export function environment(player: PlayerState, environment?: Partial<RigEnvironment> | null): RigEnvironment {
  if (environment === null) {
    player.env = null;
    player.clearSeekCache();
    player.stepper()?.setEnvironment(DEFAULT_ENVIRONMENT);
  } else if (environment !== undefined) {
    player.clearSeekCache();
    const live = player.stepper();
    if (live) {
      live.setEnvironment(environment);
      player.env = live.environment;
    } else {
      const base = player.env ?? DEFAULT_ENVIRONMENT;
      player.env = { wind: environment.wind ?? base.wind, gravity: environment.gravity ?? base.gravity };
    }
  } else if (player.runtimeFrames !== null) {
    // A read-only query must not demote a runtime player onto the oracle.
    return player.env ?? DEFAULT_ENVIRONMENT;
  }
  return player.stepper()?.environment ?? player.env ?? DEFAULT_ENVIRONMENT;
}

export function moved(player: PlayerState, motion: { x?: number; y?: number; rotation?: number }): void {
  const x = motion.x ?? 0;
  const y = motion.y ?? 0;
  const rotation = motion.rotation ?? 0;
  if (player.runtimeFrames !== null && Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(rotation)) return;
  const live = player.stepper();
  if (!live) return;
  if (x !== 0 || y !== 0) live.physicsTranslate(x, y);
  if (rotation) live.physicsRotate(0, 0, rotation);
}

export function physicsMoved(player: PlayerState, scope: PhysicsMotionScope, motion: PhysicsMotion): void {
  const resolved = resolveMotion(player.view, scope, motion);
  if (resolved === null) return;
  const { names, x, y, degrees } = resolved;
  const live = player.stepper();
  if (live === null) return;
  if (degrees === undefined) live.physicsTranslate(x, y, names);
  else live.physicsRotate(x, y, degrees, names);
  player.clearSeekCache();
}

export function hold(player: PlayerState, on = true): void {
  if (on !== true && on !== false) throw new Error(`hold expects true or false, got ${JSON.stringify(on)}`);
  const releasing = player.holding && !on;
  player.holding = on;
  // The planted control replays the time on release, the way a seek-based workaround would.
  if (releasing && player.heldPlant === 'reset' && player.animation !== null && player.runtimeFrames === null && !player.beyondBase) player.seek(player.time);
}

export function heldStep(player: PlayerState, step: number): void {
  if (!Number.isFinite(step)) throw new Error(`advance step must be finite, got ${String(step)}`);
  if (player.heldPlant === 'freeze') return;
  if (!player.view.constraints.some((constraint) => constraint.kind === 'physics')) return;
  const live = player.tracks ?? player.track;
  if (live === null) return;
  const previous = player.rawPose;
  player.heldClockStep = step;
  let raw: RawPose;
  try {
    raw = live.step(0);
  } finally {
    player.heldClockStep = null;
  }
  if (player.rawPose === previous) player.setRawPose(raw);
}
