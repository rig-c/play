import { type LiveTrack, type LiveTracks, openTrack, openTracks, type RawPose, type TrackEntryView } from '@rig-c/core/core';
import { applySetToPose } from './sets.js';
import { dispatchCompletion, dispatchRuntimeEvents, dispatchSingleEvents, dispatchTrackCompletions, dispatchTrackEvents } from './tracks.js';

import type { PlayerState, PlayOptions, QueueOptions } from './state.js';

export function play(player: PlayerState, name: string, options: PlayOptions = {}): void {
  const track = options.track ?? 0;
  const loop = options.loop ?? true;
  const mix = options.mix ?? 0;
  const alpha = options.alpha ?? 1;
  const additive = options.additive ?? false;
  player.paused = false;
  player.holding = false;
  player.clearSeekCache();
  const plain = track === 0 && mix === 0 && alpha === 1 && !additive;
  if (!plain) player.beyondBase = true;
  if (player.tracks === null && plain && !player.trackMode) {
    if (player.tryRuntimePlay(name, loop)) return;
    player.oracle('animation not supported by the runtime');
    // A plain play on track 0: the single live track, reopened at the
    // animation's first pose with the physics reset there. Open first so an
    // invalid animation name does not leave stale animation/loop metadata behind.
    const nextTrack = openTrack(player.view, name, { loop, reset: 'animation', adjust: player.adjustHook, clock: player.clockHook });
    player.animation = name;
    player.loop = loop;
    player.track = nextTrack;
    player.setRawPose(player.initializeSingle(nextTrack));
    player.applyEnvironment(nextTrack);
    return;
  }
  const tracks = player.compose();
  tracks.setAnimation(track, name, { loop, mixDuration: mix, alpha, additive });
  player.trackCount = Math.max(player.trackCount, track + 1);
  if (track === 0) {
    player.animation = name;
    player.loop = loop;
  }
  player.setRawPose(tracks.step(0));
}

export function queue(player: PlayerState, name: string, options: QueueOptions = {}): void {
  const track = options.track ?? 0;
  player.beyondBase = true;
  player.clearSeekCache();
  const tracks = player.compose();
  tracks.addAnimation(track, name, { loop: options.loop ?? true, mixDuration: options.mix ?? 0, delay: options.delay ?? 0, alpha: options.alpha ?? 1, additive: options.additive ?? false });
  player.trackCount = Math.max(player.trackCount, track + 1);
  player.setRawPose(tracks.step(0));
}

export function clear(player: PlayerState, track = 0, options: { mix?: number } = {}): void {
  player.beyondBase = true;
  player.clearSeekCache();
  const tracks = player.compose();
  tracks.setEmptyAnimation(track, options.mix ?? 0);
  player.trackCount = Math.max(player.trackCount, track + 1);
  player.setRawPose(tracks.step(0));
}

export function queueClear(player: PlayerState, track = 0, options: { mix?: number; delay?: number } = {}): void {
  player.beyondBase = true;
  player.clearSeekCache();
  const tracks = player.compose();
  tracks.addEmptyAnimation(track, options.mix ?? 0, options.delay ?? 0);
  player.trackCount = Math.max(player.trackCount, track + 1);
  player.setRawPose(tracks.step(0));
}

export function setAlpha(player: PlayerState, track: number, alpha: number): void {
  player.beyondBase = true;
  player.clearSeekCache();
  const tracks = player.compose();
  tracks.setAlpha(track, alpha);
  player.setRawPose(tracks.step(0));
}

export function compose(player: PlayerState): LiveTracks {
  player.oracle('track composition');
  if (player.tracks !== null) return player.tracks;
  player.clearSeekCache();
  const tracks = openTracks(player.view, { reset: 'animation', adjust: player.adjustHook, clock: player.clockHook });
  const single = player.track;
  const time = single?.trackTime ?? 0;
  if (single !== null && player.animation !== null) {
    tracks.setAnimation(0, player.animation, { loop: player.loop, mixDuration: 0 });
    player.trackCount = 1;
  }
  player.tracks = tracks;
  player.track = null;
  player.setRawPose(tracks.start());
  player.applyPhysicsParameters(tracks);
  player.applyEnvironment(tracks);
  if (time > 0) player.stepTo(time);
  return tracks;
}

export function setRawPose(player: PlayerState, raw: RawPose, set = player.shownSet()): void {
  const pose = set === null ? raw : applySetToPose(player.view, raw, set);
  player.rawPose = raw;
  player.heldParameters = null;
  player.pose = pose;
  player.poseGeneration++;
  player.cachedIdentity = null;
}

export function advance(player: PlayerState, dt: number): void {
  if (player.runtimeFrames !== null) {
    const step = dt * player.timeScale;
    if (player.paused || !(step > 0)) return;
    if (!Number.isFinite(step)) throw new Error(`advance step must be finite, got ${String(step)}`);
    // The runtime poser carries no physics constraint, so a held step has nothing to move.
    if (player.holding && player.heldPlant !== 'advance') return;
    const frames = player.runtimeFrames;
    const completionClock = player.runtimeCompletionClock;
    const before = frames.pose.trackTime;
    const prevLastStep = player.lastStep;
    const animation = player.animation as string;
    const loop = player.loop;
    frames.pose.trackTime += step;
    player.lastStep = step;
    try {
      player.applyRuntimeTime();
    } catch (error) {
      frames.pose.trackTime = before;
      player.lastStep = prevLastStep;
      throw error;
    }
    if (player.runtimeFrames !== frames || player.runtimeCompletionClock !== completionClock) return;
    if (player.listeners.event.size > 0 && frames.pose.events.length > 0) {
      dispatchRuntimeEvents(frames.pose.events, player.listeners.event);
    }
    if (player.listeners.complete.size > 0) {
      const duration = frames.model.animations.get(animation)!.duration;
      // Retain this play entry, as dispatchSingle retains its LiveTrack.
      // seek/advance inside delivery changes its clock; play replaces it.
      dispatchCompletion(animation, 0, loop, duration, before, completionClock.trackTime, player.listeners.complete);
    }
    return;
  }
  if (player.pose === null) return;
  const step = dt * player.timeScale;
  if (player.paused || !(step > 0)) return;
  if (player.holding && player.heldPlant !== 'advance') {
    player.heldStep(step);
    return;
  }
  if (!Number.isFinite(step)) {
    // Let the core name the offending step before we change an ease or its predicted swap.
    (player.tracks ?? player.track)?.step(step);
    return;
  }
  player.lastStep = step;
  if (player.easing !== null) player.advanceEase(player.easing, step);
  // An adjust callback can play again, even on the same LiveTracks object.
  // A plain attachment override keeps the raw pose and still applies to this step.
  const previous = player.rawPose;
  const tracks = player.tracks;
  if (tracks !== null) {
    // current() allocates an entry view. An adjustment can register a
    // listener inside step(), so retain the pre-step clocks in that case.
    const before = player.adjustFn !== null || player.listeners.event.size > 0 || player.listeners.complete.size > 0
      ? currentEntries(tracks, player.trackCount) : null;
    const raw = tracks.step(step);
    if (player.rawPose !== previous) return;
    player.setRawPose(raw);
    if (before !== null) player.dispatch(raw, before, tracks);
    return;
  }
  const track = player.track;
  if (track === null) return;
  const before = track.trackTime;
  const raw = track.step(step);
  if (player.rawPose !== previous) return;
  player.setRawPose(raw);
  player.dispatchSingle(raw, before, track);
}

export function dispatchSingle(player: PlayerState, pose: RawPose, before: number, track: LiveTrack): void {
  // Keep the stepped entry's identity, but observe seeks on its clock during delivery.
  const animation = player.animation as string;
  const loop = player.loop;
  if (player.listeners.event.size > 0) {
    dispatchSingleEvents(pose, player.listeners.event);
  }
  if (player.listeners.complete.size > 0) {
    dispatchCompletion(animation, 0, loop, track.duration, before, track.trackTime, player.listeners.complete);
  }
}

function currentEntries(tracks: LiveTracks, count: number): Array<TrackEntryView | null> {
  const entries: Array<TrackEntryView | null> = [];
  for (let t = 0; t < count; t++) entries.push(tracks.current(t));
  return entries;
}

export function dispatch(player: PlayerState, pose: RawPose, before: ReadonlyArray<TrackEntryView | null>, tracks: LiveTracks): void {
  const events = player.listeners.event.size > 0 && pose.events.length > 0;
  if (!events && player.listeners.complete.size === 0) return;
  // Keep both snapshots local to this delivery. Listeners can step again
  // and install completion listeners during event delivery.
  const after = currentEntries(tracks, player.trackCount);
  if (events) {
    dispatchTrackEvents(player.view, pose, before, after, player.listeners.event);
  }
  if (player.listeners.complete.size > 0) {
    dispatchTrackCompletions(before, after, player.listeners.complete);
  }
}
