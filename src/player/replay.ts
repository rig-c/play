import { type LiveTrack, type LiveTracks, openTrack, openTracks, type RawPose } from '@rig-c/core/core';
import { createSeekCache, replayClock, type SeekCache, seekPose } from './seek.js';
import { applySetToPose } from './sets.js';

import type { PlayerState, RigEnvironmentSchedule } from './state.js';

export function seek(player: PlayerState, time: number, environmentAt?: RigEnvironmentSchedule): void {
  if (player.animation === null) throw new Error('seek before play: no animation is open');
  if (!(time >= 0) || !Number.isFinite(time)) throw new Error(`seek time must be a finite time at or above 0, got ${String(time)}`);
  if (player.beyondBase) throw new Error('seek is defined for a single animation on track 0; after a mix, another track, a queue or a clear the player cannot replay to a time — step it forward with frame/advance instead');
  if (player.runtimeFrames !== null) {
    // Keep the documented replay clock, including floating-point accumulation.
    // A direct jump to `time` can differ from the old seek's last pose by ulps.
    const replayTime = replayClock(time, player.seekStep);
    player.runtimeFrames.pose.trackTime = replayTime;
    player.applyRuntimeTime();
    return;
  }
  if (environmentAt !== undefined) {
    player.seekWithEnvironment(time, environmentAt);
    return;
  }
  // A replay has no history to ease through: an eased switch in flight lands at once.
  player.easing = null;
  const cache = player.ensureSeekCache();
  if (cache === null) return;
  const stepper = player.tracks ?? player.track!;
  const previous = player.rawPose;
  const entry = seekPose(cache, stepper, time, player.seekStep,
    live => player.readParameters(live), () => player.rawPose === previous,
    raw => player.activeSet === null ? raw : applySetToPose(player.view, raw, player.activeSet));
  if (entry === null) return;
  player.rawPose = entry.rawPose;
  player.pose = entry.pose;
  player.heldParameters = entry.parameters;
  player.poseGeneration++;
  player.cachedIdentity = null;
}

export function seekWithEnvironment(player: PlayerState, time: number, environmentAt: RigEnvironmentSchedule): void {
  // Replay with the active set's final locals. Once published, the same track
  // must also support new eases during live playback.
  const previous = player.rawPose;
  let replaying = true;
  const { stepper, firstPose } = player.openReplay((locals, ctx) => player.adjustLocals(locals, ctx, replaying ? null : player.easing));
  const standing = stepper.environment;
  let rawPose = firstPose;
  player.replaySteps(stepper, time, (dt) => {
    if (player.rawPose !== previous) return;
    const environment = environmentAt(stepper.trackTime);
    if (player.rawPose !== previous) return;
    stepper.setEnvironment(environment);
    rawPose = stepper.step(dt);
  });
  if (player.rawPose !== previous) return;
  // A refused stepper cannot accept setEnvironment. Restore only after a
  // successful replay, then publish the pose and the integrated state.
  stepper.setEnvironment(standing);
  player.setRawPose(rawPose, player.activeSet);
  player.easing = null;
  replaying = false;
  if ('first' in stepper) player.track = stepper;
  else player.tracks = stepper;
}

export function ensureSeekCache(player: PlayerState): SeekCache | null {
  const mode = player.tracks !== null ? 'tracks' : 'track';
  if (player.seekCache !== null && player.seekCache.mode === mode) {
    return player.seekCache;
  }
  if (player.tracks === null && player.track === null) {
    player.reopen();
  }
  const previous = player.rawPose;
  const { stepper: frontier, firstPose } = player.openReplay();
  if (player.rawPose !== previous) return null;
  player.seekCache = createSeekCache(mode, frontier, firstPose, live => player.readParameters(live));
  return player.seekCache;
}

export function openReplay(player: PlayerState, adjust = player.adjustHook): { stepper: LiveTrack | LiveTracks; firstPose: RawPose } {
  if (player.tracks !== null) {
    const tracks = openTracks(player.view, { reset: 'animation', adjust, clock: player.clockHook });
    tracks.setAnimation(0, player.animation as string, { loop: player.loop, mixDuration: 0 });
    const firstPose = tracks.start();
    player.applyPhysicsParameters(tracks);
    player.applyEnvironment(tracks);
    return { stepper: tracks, firstPose };
  }
  const track = openTrack(player.view, player.animation as string, { loop: player.loop, reset: 'animation', adjust, clock: player.clockHook });
  const firstPose = player.initializeSingle(track);
  player.applyEnvironment(track);
  return { stepper: track, firstPose };
}

export function reopen(player: PlayerState): void {
  if (player.tracks !== null) {
    const tracks = openTracks(player.view, { reset: 'animation', adjust: player.adjustHook, clock: player.clockHook });
    tracks.setAnimation(0, player.animation as string, { loop: player.loop, mixDuration: 0 });
    player.trackCount = 1;
    player.tracks = tracks;
    player.setRawPose(tracks.start());
    player.applyPhysicsParameters(tracks);
    player.applyEnvironment(tracks);
    return;
  }
  player.track = openTrack(player.view, player.animation as string, { loop: player.loop, reset: 'animation', adjust: player.adjustHook, clock: player.clockHook });
  player.setRawPose(player.initializeSingle(player.track));
  player.applyEnvironment(player.track);
}

export function stepTo(player: PlayerState, time: number): void {
  const stepper = player.tracks ?? (player.track as LiveTrack);
  const previous = player.rawPose;
  let rawPose = previous;
  player.replaySteps(stepper, time, (dt) => {
    if (player.rawPose !== previous) return;
    rawPose = stepper.step(dt);
  });
  if (player.rawPose !== previous || rawPose === null) return;
  player.setRawPose(rawPose);
}
