import { RigPlayer, type ModelAssets, type AdjustableBones } from '../../../src/index';
import { type ReadDocument } from '../../../src/loadModel';
import { openTrack, openTracks, physicsClockStep, underNoSkin, underSkin } from '@rig-c/core/core';
import { frameOf, frameSource } from '../../../src/posedFrame';
import { type InternalTrackObj, type InternalTracksObj, type PhysicsSnapshot, clonePhysicsCtx } from './physics';

/**
 * 1.11.1 reference implementation of `reopen()` + `stepTo(time)`:
 * Opens a fresh `openTrack` (or `openTracks` when `tracks === true`) at 0,
 * steps `Math.floor(time / seekStep)` times by `seekStep`, and steps any
 * remaining `rest = time - stepper.trackTime` > 0.
 */
export const coldReplay111 = (
  assets: ModelAssets,
  anim: string,
  tracksMode: boolean,
  time: number,
  options: {
    seekStep?: number;
    skin?: string;
    adjust?: (bones: AdjustableBones) => void;
    env?: { wind?: readonly [number, number]; gravity?: readonly [number, number] };
  } = {},
): {
  bones: number[];
  physics: PhysicsSnapshot;
  frameJson: string;
  poses: number;
  elapsedMs: number;
} => {
  const read = assets.document as ReadDocument;
  const view = options.skin === undefined ? underNoSkin(read.doc) : underSkin(read.doc, options.skin);
  const src = frameSource(view, read.parsed);
  const seekStep = options.seekStep ?? 1 / 60;
  let poses = 0;
  const adjustHook = (bones: AdjustableBones): void => {
    poses++;
    options.adjust?.(bones);
  };
  const t0 = performance.now();
  const target = Math.max(0, time);
  if (tracksMode) {
    const tracks = openTracks(view, { reset: 'animation', adjust: adjustHook, clock: physicsClockStep });
    tracks.setAnimation(0, anim, { loop: true, mixDuration: 0 });
    let rawPose = tracks.start();
    if (options.env) tracks.setEnvironment(options.env);
    const steps = Math.floor(target / seekStep);
    for (let i = 0; i < steps; i++) rawPose = tracks.step(seekStep);
    const rest = target - tracks.trackTime;
    if (rest > 0) rawPose = tracks.step(rest);
    const elapsedMs = performance.now() - t0;
    const ctx = (tracks as unknown as InternalTracksObj).path.ctx;
    const bones = rawPose.bones.flatMap((b) => [
      b.worldX, b.worldY, b.a, b.b, b.c, b.d, b.rotationX, b.rotationY, b.scaleX, b.scaleY,
    ]);
    return {
      bones,
      physics: clonePhysicsCtx(ctx),
      frameJson: JSON.stringify(frameOf(src, rawPose)),
      poses,
      elapsedMs,
    };
  }
  const track = openTrack(view, anim, { loop: true, reset: 'animation', adjust: adjustHook, clock: physicsClockStep });
  let rawPose = track.first;
  if (options.env) track.setEnvironment(options.env);
  const steps = Math.floor(target / seekStep);
  for (let i = 0; i < steps; i++) rawPose = track.step(seekStep);
  const rest = target - track.trackTime;
  if (rest > 0) rawPose = track.step(rest);
  const elapsedMs = performance.now() - t0;
  const ctx = (track as unknown as InternalTrackObj).track.ctx;
  const bones = rawPose.bones.flatMap((b) => [
    b.worldX, b.worldY, b.a, b.b, b.c, b.d, b.rotationX, b.rotationY, b.scaleX, b.scaleY,
  ]);
  return {
    bones,
    physics: clonePhysicsCtx(ctx),
    frameJson: JSON.stringify(frameOf(src, rawPose)),
    poses,
    elapsedMs,
  };
};

export const readBoneWords = (p: RigPlayer, boneNames: readonly string[]): number[] => {
  const out: number[] = [];
  for (const name of boneNames) {
    const b = p.bone(name);
    out.push(b.x, b.y, b.a, b.b, b.c, b.d, b.rotationX, b.rotationY, b.scaleX, b.scaleY);
  }
  return out;
};

export const sameWords = (a: readonly number[], b: readonly number[]): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!Object.is(a[i], b[i])) return false;
  }
  return true;
};
