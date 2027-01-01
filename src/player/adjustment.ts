import type { LocalAdjust } from '@rig-c/core/core';
import type { RigSet } from '../loadModel.js';
import type { SetEase } from './sets.js';
import type { PlayerState } from './state.js';

type Locals = Parameters<LocalAdjust>[0];

// A scheduled replay can supply a different ease from the live one. Always
// apply the caller's adjustment last, with the original player as receiver.
export function adjustLocals(player: PlayerState, locals: Locals, ctx: Parameters<LocalAdjust>[1], easing: SetEase | null): void {
  if (easing !== null) player.applyEase(easing, locals);
  else if (player.drawnPose !== null) {
    for (const [bone, rotation] of player.drawnPose) locals.bone(bone).rotation = rotation;
  }
  if (player.adjustFn !== null) player.adjustFn(locals, ctx);
}

export function applyEase(player: PlayerState, easing: SetEase, locals: Locals): void {
  const drawn = player.drawnPose;
  for (const bone of easing.bones.keys()) easing.clip.set(bone, locals.bone(bone).rotation);
  if (drawn !== null) {
    for (const [bone, rotation] of drawn) if (!easing.bones.has(bone)) locals.bone(bone).rotation = rotation;
  }
  for (const [bone, { from, to }] of easing.bones) {
    locals.bone(bone).rotation = player.easedLocal(easing, from, to, easing.clip.get(bone) as number);
  }
}

export function shownSet(player: PlayerState): RigSet | null {
  const easing = player.easing;
  return easing === null || easing.swapped ? player.activeSet : easing.fromSet;
}

// At the midpoint a tie within 1e-9 belongs to the later frame.
export function swapsNow(u: number, next: number): boolean {
  if (u >= 0.5) return true;
  return next > u && 0.5 - u < next - 0.5 - 1e-9;
}
