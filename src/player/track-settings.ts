import type { LiveTrack, LiveTracks, PhysicsParameterRead, RawPose } from '@rig-c/core/core';
import type { PlayerState } from './state.js';

type Stepper = LiveTrack | LiveTracks;

export function stepper(player: PlayerState): Stepper | null {
  player.oracle('oracle track operation');
  return player.tracks ?? player.track;
}

// A snapshot owns its readings. Do not reuse the map across seek grid points.
export function readParameters(player: PlayerState, live: Stepper): ReadonlyMap<string, PhysicsParameterRead> {
  const values = new Map<string, PhysicsParameterRead>();
  for (const constraint of player.view.constraints) {
    if (constraint.kind === 'physics') values.set(constraint.name, live.readPhysicsParameters(constraint.name));
  }
  return values;
}

export function applyPhysicsParameters(player: PlayerState, live: Stepper): void {
  for (const [name, patch] of player.physicsPatches) live.setPhysicsParameters(name, patch);
}

export function initializeSingle(player: PlayerState, live: LiveTrack): RawPose {
  player.applyPhysicsParameters(live);
  return live.first;
}

export function applyEnvironment(player: PlayerState, live: Stepper): void {
  if (player.env !== null) live.setEnvironment(player.env);
}
