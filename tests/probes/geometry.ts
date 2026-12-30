import { loadRig, poseAt } from '../rigFrames';
import { type AdjustableBones, RigPlayer } from '../../src/index';
import { frameOf, frameSource, type PosedFrame } from '../../src/posedFrame';
import type { ReadDocument } from '../../src/loadModel';
import { type LiveTrack, openTrack, type RawPose, underNoSkin } from '@rig-c/core/core';

/**
 * Where a rigid slot's four corners and page UVs come from, read off the model
 * side: the `turned` test rig (tests/rigs/turned) poses two 2 × 1 regions on
 * its root at the identity, one packed straight and one turned 90° on its
 * hand-packed page, built by `rigc build --atlas-in`. That is the convention
 * the renderer builds its CSS matrix from (three of the four corners, in
 * order) and the rigid cut turns a packed rect back against.
 *
 * Read twice for each region: `drawn` is rig-c's own `RawDrawn.vertices` off
 * the pose (`Quad.world` in rigc states the order bl, ul, ur, br), and `frame`
 * is what the package's adapter hands the renderer — its `corners` and `uvs`.
 * The expectations are written by hand in `tests/invariants.spec.ts`, from the
 * region sizes and the page placement in the rig's atlas, never from code.
 */
export interface RegionGeometryProbeResult {
  /** The region packed straight: `s`, at (4, 4) on an 8 × 8 page. */
  straight: { drawn: number[]; corners: number[]; uvs: number[] };
  /** The region packed turned: `r`, at (1, 2), occupying 1 × 2 on the page. */
  rotated: { drawn: number[]; corners: number[]; uvs: number[] };
}

export interface AdjustProbeResult {
  /** A player with an adjust writing `hip.scaleY = 1.3`, seeked to 0.7 s, against the probe's own track opened with the same function: bones and frame geometry. */
  adjustedBoneMismatches: string[];
  adjustedFrameSame: boolean;
  /** The adjusted pose differs from the unadjusted one (the hook reached the pose). */
  adjustedDiffersFromPlain: boolean;
  /** An adjust that writes nothing: every field of every bone and the frame equal to no adjust. */
  noopBoneMismatches: string[];
  noopFrameSame: boolean;
  /** The first pose after `play` is adjusted (reset: 'animation'). */
  firstPoseAdjusted: boolean;
  /** `seek` and a `mode` change keep the adjustment. */
  keptAcrossSeek: boolean;
  keptAcrossMode: boolean;
  /** Paused: setting `adjust` re-poses at once; a closure's state change shows after `repose()`, not before. */
  pausedSetSeen: boolean;
  closureBeforeRepose: number;
  closureAfterRepose: number;
  trackTimeAfterRepose: number;
  /** rig-c's refusals, in its words. */
  nanError: string;
  unknownBoneError: string;
  thrownError: string;
}

export interface BoneBoundsProbeResult {
  /** Bones in the document, and how many of them the player read with every field bit-equal to the probe's own pose. */
  boneCount: number;
  boneMismatches: string[];
  /** The player's reads before `play`: the setup pose. */
  setupBone: { x: number; y: number } | null;
  setupBounds: { x: number; y: number; width: number; height: number } | null;
  /** A frame with no clip: the player's bounds against the probe's own box over the frame's corners and vertices. */
  walkHasClip: boolean;
  walkBounds: { x: number; y: number; width: number; height: number } | null;
  walkExpected: { x: number; y: number; width: number; height: number } | null;
  /** The `mask` animation: a clip covers slots, so the bounds may only shrink against the unclipped box. */
  maskHasClip: boolean;
  maskBounds: { x: number; y: number; width: number; height: number } | null;
  maskUnclipped: { x: number; y: number; width: number; height: number } | null;
  /** The same reads after switching the player to the canvas mode, compared field by field. */
  canvasSame: boolean;
  unknownBoneError: string;
}

/**
 * The corner order and the region UVs, off the model side (see
 * `RegionGeometryProbeResult`): the `turned` rig's `hold` pose, its two
 * regions on the root at the identity.
 */
export async function regionGeometryProbe(): Promise<RegionGeometryProbeResult> {
  const assets = await loadRig('turned');
  try {
    const { pose, frame } = poseAt(assets, 'hold', 0);
    const read = (slot: string): { drawn: number[]; corners: number[]; uvs: number[] } => {
      const drawn = pose.drawn.find((d) => d.slot === slot);
      const posed = frame.order.find((s) => s.slot === slot);
      if (!drawn || drawn.kind !== 'region' || !posed || posed.kind !== 'region') {
        throw new Error(`slot ${slot} did not draw a region`);
      }
      return { drawn: [...drawn.vertices], corners: [...posed.corners], uvs: [...posed.uvs] };
    };
    return { straight: read('s'), rotated: read('r') };
  } finally {
    assets.dispose();
  }
}

/**
 * `RigPlayer.bone` and `RigPlayer.bounds` (#73): read off the pose the player
 * holds, held to the probe's own pose of the same walk (`poseAt`, the walk
 * `seek` takes) and to the probe's own box over the frame record.
 */
export async function boneBoundsProbe(): Promise<BoneBoundsProbeResult> {
  const assets = await loadRig('figure');
  const root = document.getElementById('root');
  if (!root) throw new Error('#root missing');
  root.replaceChildren();
  const player = new RigPlayer(root, assets);

  const setupBone = (() => {
    const b = player.bone('hip');
    return { x: b.x, y: b.y };
  })();
  const setupBounds = player.bounds();

  const boxOf = (frame: PosedFrame) => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const slot of frame.order) {
      const pts = slot.kind === 'region' ? slot.corners : slot.vertices;
      for (let i = 0; i < pts.length; i += 2) {
        minX = Math.min(minX, pts[i]); maxX = Math.max(maxX, pts[i]);
        minY = Math.min(minY, pts[i + 1]); maxY = Math.max(maxY, pts[i + 1]);
      }
    }
    return minX === Infinity ? null : { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  };

  const time = 0.7;
  player.play('walk');
  player.seek(time);
  const own = poseAt(assets, 'walk', time);
  const boneMismatches: string[] = [];
  for (const bone of own.pose.bones) {
    const read = player.bone(bone.name);
    const pairs: Array<[string, number | boolean, number | boolean]> = [
      ['active', read.active, bone.active], ['x', read.x, bone.worldX], ['y', read.y, bone.worldY],
      ['a', read.a, bone.a], ['b', read.b, bone.b], ['c', read.c, bone.c], ['d', read.d, bone.d],
      ['rotationX', read.rotationX, bone.rotationX], ['rotationY', read.rotationY, bone.rotationY],
      ['scaleX', read.scaleX, bone.scaleX], ['scaleY', read.scaleY, bone.scaleY],
    ];
    for (const [field, got, want] of pairs) if (!Object.is(got, want)) boneMismatches.push(`${bone.name}.${field}: ${String(got)} != ${String(want)}`);
  }
  const walkHasClip = own.frame.order.some((slot) => slot.clip !== undefined);
  const walkBounds = player.bounds();
  const walkExpected = boxOf(own.frame);

  player.play('mask');
  player.seek(time);
  const mask = poseAt(assets, 'mask', time);
  const maskHasClip = mask.frame.order.some((slot) => slot.clip !== undefined);
  const maskBounds = player.bounds();
  const maskUnclipped = boxOf(mask.frame);

  const domReads = JSON.stringify([player.bone('hip'), player.bone('leg_f'), player.bounds()]);
  player.mode = 'canvas';
  const canvasSame = JSON.stringify([player.bone('hip'), player.bone('leg_f'), player.bounds()]) === domReads;

  let unknownBoneError = '';
  try {
    player.bone('no_such_bone');
  } catch (error) {
    unknownBoneError = error instanceof Error ? error.message : String(error);
  }
  player.dispose();
  assets.dispose();
  return {
    boneCount: own.pose.bones.length,
    boneMismatches,
    setupBone,
    setupBounds,
    walkHasClip,
    walkBounds,
    walkExpected,
    maskHasClip,
    maskBounds,
    maskUnclipped,
    canvasSame,
    unknownBoneError,
  };
}

/**
 * `RigPlayer.adjust` (#79): the core's bone-local hook passed through the
 * player — held to the probe's own `openTrack({ adjust })` walk at tolerance
 * 0, to a no-op hook changing nothing, and to the player's own rules for a
 * held pose (`repose`).
 */
export async function adjustProbe(): Promise<AdjustProbeResult> {
  const assets = await loadRig('figure');
  const read = assets.document as ReadDocument;
  const view = underNoSkin(read.doc);
  const root = document.getElementById('root');
  if (!root) throw new Error('#root missing');
  root.replaceChildren();
  const time = 0.7;
  const step = 1 / 60;
  const walkTo = (track: LiveTrack): RawPose => {
    let pose = track.first;
    const steps = Math.floor(time / step);
    for (let i = 0; i < steps; i++) pose = track.step(step);
    const rest = time - track.trackTime;
    if (rest > 0) pose = track.step(rest);
    return pose;
  };
  const boneDiff = (player: RigPlayer, pose: RawPose): string[] => {
    const out: string[] = [];
    for (const bone of pose.bones) {
      const r = player.bone(bone.name);
      const pairs: Array<[string, number | boolean, number | boolean]> = [
        ['active', r.active, bone.active], ['x', r.x, bone.worldX], ['y', r.y, bone.worldY],
        ['a', r.a, bone.a], ['b', r.b, bone.b], ['c', r.c, bone.c], ['d', r.d, bone.d],
        ['rotationX', r.rotationX, bone.rotationX], ['rotationY', r.rotationY, bone.rotationY],
        ['scaleX', r.scaleX, bone.scaleX], ['scaleY', r.scaleY, bone.scaleY],
      ];
      for (const [f, got, want] of pairs) if (!Object.is(got, want)) out.push(`${bone.name}.${f}: ${String(got)} != ${String(want)}`);
    }
    return out;
  };
  const geometry = (frame: PosedFrame) => JSON.stringify(frame.order.map((s) => (s.kind === 'region' ? s.corners : s.vertices)));

  const scaleHip = (bones: { bone(name: string): { scaleY: number } }) => {
    bones.bone('hip').scaleY = 1.3;
  };

  // The adjusted walk against the probe's own.
  const player = new RigPlayer(root, assets, { adjust: scaleHip });
  player.play('walk');
  const firstAdjusted = player.bone('hip');
  const ownFirst = openTrack(view, 'walk', { loop: true, reset: 'animation', adjust: scaleHip }).first;
  const firstPoseAdjusted = Object.is(firstAdjusted.scaleY, ownFirst.bones.find((b) => b.name === 'hip')?.scaleY ?? NaN)
    && !Object.is(firstAdjusted.scaleY, openTrack(view, 'walk', { loop: true, reset: 'animation' }).first.bones.find((b) => b.name === 'hip')?.scaleY ?? NaN);
  player.seek(time);
  const own = walkTo(openTrack(view, 'walk', { loop: true, reset: 'animation', adjust: scaleHip }));
  const adjustedBoneMismatches = boneDiff(player, own);
  const adjustedFrameSame = geometry(player.posedFrame()) === geometry(frameOf(frameSource(view, read.parsed), own, player.color));
  const plain = poseAt(assets, 'walk', time);
  const adjustedDiffersFromPlain = geometry(player.posedFrame()) !== geometry(plain.frame);
  const keptAcrossSeek = adjustedBoneMismatches.length === 0; // seek reopened the track with the hook
  const domHip = player.bone('hip').scaleY;
  player.mode = 'canvas';
  const keptAcrossMode = Object.is(player.bone('hip').scaleY, domHip);
  player.dispose();

  // A hook that writes nothing.
  const noop = new RigPlayer(root, assets, { adjust: () => {} });
  noop.play('walk');
  noop.seek(time);
  const noopBoneMismatches = boneDiff(noop, plain.pose);
  const noopFrameSame = geometry(noop.posedFrame()) === geometry(plain.frame);
  noop.dispose();

  // Held pose: the setter re-poses; a closure's state needs repose().
  const held = new RigPlayer(root, assets);
  held.play('walk');
  held.seek(time);
  held.pause();
  held.frame(1); // paused: no step
  held.adjust = scaleHip;
  const pausedSetSeen = Object.is(held.bone('hip').scaleY, own.bones.find((b) => b.name === 'hip')?.scaleY ?? NaN);
  let mouth = 1.1;
  held.adjust = (bones) => {
    bones.bone('hip').scaleY = mouth;
  };
  mouth = 1.7;
  const closureBeforeRepose = held.bone('hip').scaleY;
  held.repose();
  const closureAfterRepose = held.bone('hip').scaleY;
  const trackTimeAfterRepose = held.time;
  held.dispose();

  // Refusals, in rig-c's words.
  const refusal = (fn: (bones: AdjustableBones) => void): string => {
    const p = new RigPlayer(root, assets);
    try {
      p.adjust = fn;
      p.play('walk');
      p.frame(step);
      return '';
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    } finally {
      p.dispose();
    }
  };
  const nanError = refusal((bones) => { bones.bone('hip').scaleY = NaN; });
  const unknownBoneError = refusal((bones) => { bones.bone('no_such_bone').x = 1; });
  const thrownError = refusal(() => { throw new Error('the caller\'s own failure'); });

  assets.dispose();
  return {
    adjustedBoneMismatches,
    adjustedFrameSame,
    adjustedDiffersFromPlain,
    noopBoneMismatches,
    noopFrameSame,
    firstPoseAdjusted,
    keptAcrossSeek,
    keptAcrossMode,
    pausedSetSeen,
    closureBeforeRepose,
    closureAfterRepose,
    trackTimeAfterRepose,
    nanError,
    unknownBoneError,
    thrownError,
  };
}
