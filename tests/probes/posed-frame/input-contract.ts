import { frameOf, frameSource, type PosedFrame, type PosedSlot } from '../../../src/posedFrame';
import { openTrack, type RawPose, underSkin } from '@rig-c/core/core';
import { loadRig } from '../../rigFrames';
import { type ReadDocument } from '../../../src/loadModel';
import { type PosedFrameInputContractProbeResult } from './results';
import { referenceFrameOfOracle } from './oracle';

/**
 * #198: `frameOf`'s contract on input no rigc build hands it, kept apart from
 * the renderer probes, which read frames of rigc builds alone (CLAUDE.md,
 * *Testing*). Nothing here renders. Every pose is one rig-c/core's live track
 * posed off the topology fixture's build, passed through one named operation
 * and nothing else: a structured clone — the same numbers with no array
 * frozen, which is what a pose is after crossing a worker boundary — or its
 * slot rows or drawn rows reversed. Each case is held to the pre-#198
 * reference frame or to the triangle cache's own state.
 */
export async function posedFrameInputContractProbe(): Promise<PosedFrameInputContractProbeResult> {
  const assets = await loadRig('topology');
  try {
    const read = assets.document as ReadDocument;
    const baseView = underSkin(read.doc, 'base');
    const altView = underSkin(read.doc, 'alt');
    const basePose = openTrack(baseView, 'swap', { loop: false, reset: 'animation' }).first;
    const altPose = openTrack(altView, 'swap', { loop: false, reset: 'animation' }).first;
    const meshOf = (frame: PosedFrame, slot: string): Extract<PosedSlot, { kind: 'mesh' }> => frame.order.find((s) => s.slot === slot) as Extract<PosedSlot, { kind: 'mesh' }>;
    const trianglesIn = (pose: RawPose, slot: string): readonly number[] | undefined => pose.drawn.find((d) => d.slot === slot)?.triangles;

    // Cloned poses: the value-checked fallback. Two clones of one pose are served one kept list; a clone
    // of the `alt` pose, whose `s`/`base` is the two-triangle mesh under the same key, is a new one.
    const source = frameSource(baseView, read.parsed);
    const clone1 = structuredClone(basePose);
    const clone2 = structuredClone(basePose);
    const cloneAlt = structuredClone(altPose);
    const cloneInputFrozen = Object.isFrozen(trianglesIn(clone1, 's'));
    const m1 = meshOf(frameOf(source, clone1), 's').triangles;
    const m2 = meshOf(frameOf(source, clone2), 's').triangles;
    const m3 = meshOf(frameOf(source, cloneAlt), 's').triangles;
    const cache = source.triangles.get('s')?.get('base');
    const clonedArrays = [clone1, clone2, cloneAlt].map((p) => trianglesIn(p, 's'));
    let mutateFallbackThrew = false;
    try {
      m1.push(3);
    } catch {
      mutateFallbackThrew = true;
    }

    // Reordered rows: the lookups' fallbacks, against the reference frame.
    const oracleSource = frameSource(baseView, read.parsed);
    const legacyTris = new Map<string, number[][]>();
    const checkSource = frameSource(baseView, read.parsed);
    const differs = (pose: RawPose): number => (JSON.stringify(frameOf(checkSource, pose)) === JSON.stringify(referenceFrameOfOracle(oracleSource, pose, legacyTris)) ? 0 : 1);

    return {
      cloneInputFrozen,
      mutableFallbackFrozen: Object.isFrozen(m1),
      mutateFallbackThrew,
      fallbackIsCopy: clonedArrays.every((a) => a !== m1 && a !== m3),
      clonedInputsKeptByRef: clonedArrays.filter((a) => a !== undefined && cache?.byRef.has(a) === true).length,
      mutableRefReused: m1 === m2,
      changedTopologyNewRef: m3 !== m1 && JSON.stringify(m3) === JSON.stringify([0, 1, 2, 0, 2, 3]) && Object.isFrozen(m3),
      reorderedSlotsDiffs: differs({ ...basePose, slots: [...basePose.slots].reverse() }),
      reorderedRegionsDiffs: differs({ ...basePose, drawn: [...basePose.drawn].reverse() }),
    };
  } finally {
    assets.dispose();
  }
}
