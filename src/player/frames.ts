import { frameBounds } from './geometry.js';
import { openTrack, physicsClockStep, poseRawSetup, type RawPose } from '@rig-c/core/core';
import { checkedLiveFrame, oracleLiveFrame, type LiveFrame } from '../liveFrame.js';
import { frameOf, type PosedFrame } from '../posedFrame.js';
import { applySetToPose } from './sets.js';
import { collectSlotIdentities, predicateOf, selectSlots, timelineClearsSlot } from './slots.js';

import type { PlayerState, SlotFilter, SlotIdentitySnapshot } from './state.js';

export function draw(player: PlayerState): void {
  if (player.runtimeFrames !== null) {
    player.runtimeFrames.update(player.poseGeneration, player.color, player.draws, false);
    player.renderer.render(player.runtimeFrames.live);
    return;
  }
  if (player.pose === null) return;
  player.renderer.render(player.posedFrame());
}

export function posed(player: PlayerState): RawPose {
  if (player.runtimeFrames !== null && player.animation !== null) {
    if (player.runtimeReadback === null) {
      const track = openTrack(player.view, player.animation, { loop: player.loop, reset: 'animation', clock: physicsClockStep });
      player.runtimeReadback = player.time > 0 ? track.step(player.time) : track.first;
    }
    return player.runtimeReadback;
  }
  if (player.pose !== null) return player.pose;
  if (player.setup === null) player.setup = poseRawSetup(player.view);
  return player.activeSet === null ? player.setup : applySetToPose(player.view, player.setup, player.activeSet);
}

export function liveFrame(player: PlayerState): LiveFrame {
  if (player.liveDisposed) throw new Error('LIVE_FRAME_DISPOSED: cannot borrow a frame after dispose');
  let frame: LiveFrame;
  if (player.runtimeFrames !== null) {
    // A caller's predicate can change what it draws without a setter or pose step.
    player.runtimeFrames.update(player.poseGeneration, player.color, player.draws, false, typeof player.slotFilter !== 'function');
    frame = player.runtimeFrames.live;
  } else {
    const identities = new Map(player.slotIdentity().slots.map(slot => [slot.slot, slot]));
    frame = oracleLiveFrame(player.posedFrame(), identities, player.source.slotIndex);
  }
  return player.liveChecks ? player.checkedFrame(frame) : frame;
}

export function posedFrame(player: PlayerState, slots?: SlotFilter | null): PosedFrame {
  const draws = slots === undefined ? player.draws : slots === null ? () => true : typeof slots === 'function' ? slots : predicateOf(slots);
  if (player.runtimeFrames !== null) player.runtimeFrames.update(player.poseGeneration, player.color, player.draws, false);
  const frame: PosedFrame = player.runtimeFrames !== null ? player.runtimeFrames.snapshot(draws) : player.pose === null ? { order: [] } : frameOf(player.source, player.pose, player.color, draws);
  Object.defineProperty(frame, 'generation', {
    value: player.poseGeneration,
    enumerable: false,
    configurable: true,
  });
  return frame;
}

export function slotIdentity(player: PlayerState): SlotIdentitySnapshot {
  if (player.cachedIdentity !== null && player.cachedIdentityGen === player.poseGeneration) {
    return player.cachedIdentity;
  }
  const setupPose = player.setup ?? (player.setup = poseRawSetup(player.view));
  const pose = player.posed();
  const raw = player.runtimeFrames !== null ? pose : player.rawPose ?? setupPose;
  // The attachments the pose draws: before an ease's swap (#174), the composition it eases from.
  const slots = collectSlotIdentities(setupPose, pose, raw, player.shownSet(), slotName => {
    const bone = player.source.boneOf.get(slotName);
    const boneActive = bone !== undefined && player.source.active.has(bone);
    return player.draws(slotName) && boneActive;
  }, (slotName, animationTime) => player.isSlotKeyedNullByTimeline(slotName, animationTime));
  const snapshot: SlotIdentitySnapshot = Object.freeze({
    generation: player.poseGeneration,
    set: player.set,
    sets: Object.freeze(player.activeSets),
    skin: player.skinName ?? null,
    slots: Object.freeze(slots),
  });
  player.cachedIdentity = snapshot;
  player.cachedIdentityGen = player.poseGeneration;
  return snapshot;
}

export function dispose(player: PlayerState): void {
  player.runtimeFrames = null;
  player.runtimeReadback = null;
  player.liveDisposed = true;
  player.poseGeneration++;
  player.renderer.dispose();
  player.clearSeekCache();
  player.cachedIdentity = null;
  player.easing = null;
  // seek() can reopen a named animation even when its live track is gone.
  player.animation = null;
  player.tracks = null;
  player.track = null;
  player.pose = null;
  player.rawPose = null;
}

export function bounds(player: PlayerState) {
  const frame = player.runtimeFrames === null && player.pose === null
    ? frameOf(player.source, player.posed(), player.color, player.draws)
    : player.posedFrame();
  return frameBounds(frame);
}

export function checkedFrame(player: PlayerState, frame: LiveFrame): LiveFrame {
  const generation = player.poseGeneration;
  const state = player.runtimeFrames;
  const revision = state?.revision;
  return checkedLiveFrame(frame, () => player.poseGeneration === generation && (state === null || state.revision === revision) ? generation : -1);
}

export function setSlots(player: PlayerState, filter: SlotFilter | null): void {
  const selection = selectSlots(player.read.doc, filter);
  player.slotFilter = selection.filter;
  player.draws = selection.draws;
  player.poseGeneration++;
  player.cachedIdentity = null;
}

export function isSlotKeyedNullByTimeline(player: PlayerState, slotName: string, animationTime: number): boolean {
  const single = player.track !== null || player.runtimeFrames !== null ? player.animation : null;
  return timelineClearsSlot(player.view, player.tracks, player.trackCount, single, slotName, animationTime);
}
