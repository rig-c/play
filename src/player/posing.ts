import { openTrack, underNoSkin, underSkin } from '@rig-c/core/core';
import { RuntimeFrames } from '../liveFrame.js';
import { frameSource } from '../posedFrame.js';
import { runtimeAnimationRefusal, runtimeAnimationTime, selectRuntimeModel } from './runtime.js';

import type { PlayerState } from './state.js';

export function changeSkin(player: PlayerState, name: string | undefined): void {
  if (name === player.skinName) return;
  if (player.beyondBase) throw new Error('skin cannot change after a mix, another track, a queue or a clear: the player cannot replay those to the current time — set it before composing, or play again');
  const view = name === undefined ? underNoSkin(player.read.doc) : underSkin(player.read.doc, name);
  const wasRuntime = player.runtimeFrames !== null;
  const savedTime = wasRuntime ? player.time : 0;
  const savedAnimation = player.animation;
  const savedAnimationTime = wasRuntime ? player.entry(0)?.animationTime ?? 0 : 0;
  if (wasRuntime) {
    player.runtimeFrames = null;
    player.runtimeReadback = null;
  } else {
    player.oracle('skin change');
  }
  player.view = view;
  player.source = frameSource(view, player.read.parsed);
  player.selectRuntime();
  player.skinName = name;
  player.setup = null;
  player.easing = null;
  player.clearSeekCache();
  if (savedAnimation !== null && (wasRuntime || player.track !== null || player.tracks !== null)) {
    const time = wasRuntime ? savedTime : player.time;
    const animation = savedAnimation;
    const animationTime = wasRuntime ? savedAnimationTime : player.entry(0)!.animationTime;
    if (player.tryRuntimePlay(animation, player.loop)) {
      const frames = player.runtimeFrames!;
      frames.pose.restore(animation, time, animationTime);
      player.poseGeneration++;
      player.cachedIdentity = null;
      player.runtimeReadback = null;
      frames.update(player.poseGeneration, player.color, player.draws);
      return;
    }
    player.reopen();
    player.stepTo(time);
  } else if (player.rawPose !== null) {
    player.setRawPose(player.drawnSetup());
  } else {
    player.poseGeneration++;
    player.cachedIdentity = null;
  }
}

export function selectRuntime(player: PlayerState): void {
  player.runtimeModel = null;
  if (player.oracleOnly) { player.poserLabel = 'oracle: explicitly selected'; return; }
  const selection = selectRuntimeModel(player.view);
  if ('reason' in selection) {
    player.poserLabel = `oracle: ${selection.reason}`;
    return;
  }
  player.runtimeModel = selection.model;
  player.poserLabel = player.trackMode ? 'oracle: track composition' : player.adjustFn !== null ? 'oracle: local adjustment' : 'runtime';
}

export function tryRuntimePlay(player: PlayerState, name: string, loop: boolean): boolean {
  if (player.runtimeModel === null) return false;
  const blocked = player.trackMode ? 'track composition' : player.adjustFn !== null ? 'local adjustment' : player.activeSet !== null ? 'attachment sets' : player.easing !== null ? 'set easing' : player.env !== null ? 'environment configuration' : null;
  if (blocked !== null) { player.poserLabel = `oracle: ${blocked}`; return false; }
  if (!player.runtimeModel.animations.has(name)) {
    const reason = runtimeAnimationRefusal(player.runtimeModel, name);
    if (reason !== undefined) player.poserLabel = `oracle: ${reason}`;
    return false;
  }
  const frames = player.runtimeFrames ?? new RuntimeFrames(player.source, player.runtimeModel);
  frames.pose.setAnimation(name);
  frames.pose.apply(0);
  player.runtimeFrames = frames;
  player.runtimeCompletionClock = { trackTime: 0 };
  player.animation = name;
  player.loop = loop;
  player.track = null;
  player.tracks = null;
  player.pose = null;
  player.rawPose = null;
  player.poserLabel = 'runtime';
  player.poseGeneration++;
  player.cachedIdentity = null;
  player.runtimeReadback = null;
  frames.update(player.poseGeneration, player.color, player.draws);
  return true;
}

export function applyRuntimeTime(player: PlayerState): void {
  const frames = player.runtimeFrames!;
  const duration = frames.model.animations.get(player.animation as string)!.duration;
  const time = frames.pose.trackTime;
  player.runtimeCompletionClock.trackTime = time;
  frames.pose.apply(runtimeAnimationTime(time, duration, player.loop));
  player.poseGeneration++;
  player.cachedIdentity = null;
  player.runtimeReadback = null;
  frames.update(player.poseGeneration, player.color, player.draws);
}

export function oracle(player: PlayerState, reason: string): void {
  if (player.runtimeFrames === null || player.animation === null) return;
  const time = player.runtimeFrames.pose.trackTime;
  const generation = player.poseGeneration;
  player.runtimeFrames = null;
  player.runtimeReadback = null;
  if (player.poserLabel === 'runtime') player.poserLabel = `oracle: ${reason}`;
  player.track = openTrack(player.view, player.animation, { loop: player.loop, reset: 'animation', adjust: player.adjustHook, clock: player.clockHook });
  player.setRawPose(player.track.first);
  if (time > 0) player.setRawPose(player.track.step(time));
  player.poseGeneration = generation;
  player.applyEnvironment(player.track);
}

export function repose(player: PlayerState): void {
  if (player.runtimeFrames !== null) { player.applyRuntimeTime(); return; }
  player.clearSeekCache();
  const stepper = player.tracks ?? player.track;
  if (stepper === null || player.pose === null) return;
  player.setRawPose(stepper.step(0));
}

export function setAdjustment(player: PlayerState, fn: PlayerState['adjustFn']): void {
  if (fn !== null && typeof fn !== 'function') throw new Error(`adjust must be a function or null, got ${typeof fn}`);
  player.oracle('local adjustment');
  player.adjustFn = fn;
  player.clearSeekCache();
  player.repose();
}
