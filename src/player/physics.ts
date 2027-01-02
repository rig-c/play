import type { CompiledDocument, LiveTrack, LiveTracks, RawPose } from '@rig-c/core/core';
import {
  copyCoreObject,
  copyMixer,
  copyPhysicsStates,
  isSingleTrack,
  physicsContextOf,
  type PhysicsStateInternal,
  type TrackInternal,
  type TracksInternal,
} from './physics-snapshot.js';

export { captureStepperState, restoreStepperState, type StepperStateSnapshot } from './physics-snapshot.js';
export { resolveMotion } from './physics-motion.js';

/** Isolate the speculative pose from the live track, including during user adjustment. */
function carryTrial(stepper: LiveTrack | LiveTracks): RawPose {
  const live = stepper as unknown as TrackInternal | TracksInternal;
  const source = physicsContextOf(stepper);
  const parameters = copyCoreObject(live.parameters, { evaluated: new Map(live.parameters.evaluated) });
  const ctx = { ...source, parameters, states: copyPhysicsStates(source.states) };
  if (isSingleTrack(live)) {
    const track = copyCoreObject(live, { parameters, track: { ...live.track, ctx } });
    return (track as unknown as LiveTrack).step(0);
  }
  // Core's started Tracks.step always calls path.step with first=false. Its
  // world evaluation uses path.ctx, and the path's reset closure is unused.
  const tracks = copyCoreObject(live, { parameters, path: { ...live.path, ctx }, mixer: copyMixer(live.mixer) });
  return (tracks as unknown as LiveTracks).step(0);
}

export function transferPhysics(
  stepper: LiveTrack | LiveTracks, view: CompiledDocument, rawPose: RawPose,
  changed: ReadonlySet<string>, mode: 'carry' | 'reset', carryPlant: boolean,
): void {
  if (changed.size === 0) return;
  const parentOf = new Map<string, string | undefined>();
  for (let i = 0; i < view.bones.length; i++) {
    const bone = view.bones[i];
    parentOf.set(bone.name, bone.parent);
  }
  const maxDepth = view.bones.length;
  /** The deepest changed bone on the way from `bone` to the root (itself included). */
  const anchorOf = (bone: string): string | undefined => {
    let steps = 0;
    for (let b: string | undefined = bone; b !== undefined && steps <= maxDepth; b = parentOf.get(b), steps++) {
      if (changed.has(b)) return b;
    }
    return undefined;
  };
  const ctx = physicsContextOf(stepper);
  const affected: Array<{ name: string; anchor: string; state: PhysicsStateInternal }> = [];
  for (const c of view.constraints) {
    if (c.kind !== 'physics') continue;
    const bone = (c.record as { bone?: string } | undefined)?.bone;
    const anchor = bone === undefined ? undefined : anchorOf(bone);
    if (anchor === undefined) continue;
    const state = ctx.states.get(c.name);
    // A constraint not updated yet, or pending, takes its bone as it finds it on its next update.
    if (state === undefined || state.pending) continue;
    affected.push({ name: c.name, anchor, state });
  }
  if (affected.length === 0) return;
  if (mode === 'reset') {
    for (const { state: s } of affected) {
      s.remaining = 0;
      s.lastTime = ctx.time;
      s.pending = true;
      s.xOffset = s.xLag = s.xVelocity = 0;
      s.yOffset = s.yLag = s.yVelocity = 0;
      s.rotateOffset = s.rotateLag = s.rotateVelocity = 0;
      s.scaleOffset = s.scaleLag = s.scaleVelocity = 0;
    }
    return;
  }
  // Carry compares the held pose with a trial step(0) under the new drawn rotations.
  const anchors = new Set<string>();
  for (let i = 0; i < affected.length; i++) anchors.add(affected[i].anchor);
  const old = new Map<string, RawPose['bones'][number]>();
  for (let i = 0; i < rawPose.bones.length; i++) {
    const b = rawPose.bones[i];
    if (anchors.has(b.name)) old.set(b.name, b);
  }
  const live = stepper as unknown as TrackInternal | TracksInternal;
  const { steps, refused } = live;
  const trialPose = carryTrial(stepper);
  // An adjustment callback may itself step the live track. Its new state
  // belongs to the new pose, so the held pose is no longer a carry source.
  if (live.steps !== steps || live.refused !== refused) return;
  const now = new Map<string, RawPose['bones'][number]>();
  for (let i = 0; i < trialPose.bones.length; i++) {
    const b = trialPose.bones[i];
    if (anchors.has(b.name)) now.set(b.name, b);
  }
  const maps = new Map<string, readonly [number, number, number, number, number, number]>();
  for (const anchor of anchors) {
    const o = old.get(anchor);
    const n = now.get(anchor);
    if (o === undefined || n === undefined) continue;
    if (carryPlant) {
      maps.set(anchor, [1, 0, 0, 1, 0, 0]);
      continue;
    }
    // M = W_new ∘ W_old⁻¹, as [a, b, c, d, x, y].
    const det = o.a * o.d - o.b * o.c;
    // A singular anchor has no inverse. Leave its chains as they are.
    if (!Number.isFinite(det) || det === 0) continue;
    const ia = o.d / det;
    const ib = -o.b / det;
    const ic = -o.c / det;
    const id = o.a / det;
    const a = n.a * ia + n.b * ic;
    const b = n.a * ib + n.b * id;
    const c = n.c * ia + n.d * ic;
    const d = n.c * ib + n.d * id;
    const tx = n.worldX - (a * o.worldX + b * o.worldY);
    const ty = n.worldY - (c * o.worldX + d * o.worldY);
    if (Number.isFinite(a) && Number.isFinite(b) && Number.isFinite(c)
      && Number.isFinite(d) && Number.isFinite(tx) && Number.isFinite(ty)) {
      maps.set(anchor, [a, b, c, d, tx, ty]);
    }
  }
  for (const { name, anchor, state: s } of affected) {
    const m = maps.get(anchor);
    if (m === undefined || ctx.states.get(name) !== s || s.pending) continue;
    const a = m[0], b = m[1], c = m[2], d = m[3], x = m[4], y = m[5];
    const ux = a * s.ux + b * s.uy + x;
    const uy = c * s.ux + d * s.uy + y;
    const cx = a * s.cx + b * s.cy + x;
    const cy = c * s.cx + d * s.cy + y;
    const tx = a * s.tx + b * s.ty;
    const ty = c * s.tx + d * s.ty;
    // Publish the three transformed vectors together after checking their coordinates.
    if (Number.isFinite(ux) && Number.isFinite(uy) && Number.isFinite(cx)
      && Number.isFinite(cy) && Number.isFinite(tx) && Number.isFinite(ty)) {
      s.ux = ux;
      s.uy = uy;
      s.cx = cx;
      s.cy = cy;
      s.tx = tx;
      s.ty = ty;
    }
  }
}
