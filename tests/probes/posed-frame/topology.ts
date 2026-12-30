import { frameOf, frameSource, type FrameSource, type PosedFrame, type PosedSlot } from '../../../src/posedFrame';
import { openTrack, type RawPose, underNoSkin, underSkin } from '@rig-c/core/core';
import { loadRig } from '../../rigFrames';
import { type ReadDocument } from '../../../src/loadModel';
import { makeGlRoot } from '../stage';
import { DomRenderer } from '../../../src/DomRenderer';
import { type PosedFrameTrianglesProbeResult } from './results';
import { referenceFrameOfOracle } from './oracle';

export async function probeTopology(
  canonicalRigs: PosedFrameTrianglesProbeResult['canonicalRigs'],
): Promise<PosedFrameTrianglesProbeResult> {
  // The topology fixture (`tests/rigs/topology/`, built by rigc through
  // `scripts/fetch-assets.sh` like every test rig) carries every topology case
  // the canonical rigs do not: slot `s` shows a one-triangle mesh (`base`, in
  // the `base` skin) and from 0.5 a two-triangle one (`quad`); slot `t` shows a
  // link to `quad` and from 0.5 a link to `base`, drawn under `s` from 0.5; the
  // `alt` skin fills `s`/`base` with the two-triangle mesh, and `twin` with
  // another one-triangle mesh whose triangle list equals `base`'s. Every pose
  // below is one rig-c/core's live track posed off that build.
  const topologyAssets = await loadRig('topology');
  try {
    const topologyRead = topologyAssets.document as ReadDocument;
    const parsed = topologyRead.parsed;
    const baseView = underSkin(topologyRead.doc, 'base');
    const altView = underSkin(topologyRead.doc, 'alt');
    const twinView = underSkin(topologyRead.doc, 'twin');
    const firstPose = (view: typeof baseView): RawPose => openTrack(view, 'swap', { loop: false, reset: 'animation' }).first;
    const basePose = firstPose(baseView);
    const altPose = firstPose(altView);
    const twinPose = firstPose(twinView);
    const meshOf = (frame: PosedFrame, slot: string): Extract<PosedSlot, { kind: 'mesh' }> => frame.order.find((s) => s.slot === slot) as Extract<PosedSlot, { kind: 'mesh' }>;

    // 2. Readonly output (`Object.freeze`): a frame's triangles cannot be written, by index or in place.
    const roSource = frameSource(baseView, parsed);
    const canonicalMesh = meshOf(frameOf(roSource, basePose), 's');
    const canonicalFrozen = Object.isFrozen(canonicalMesh.triangles);
    const snapshotBefore = [...canonicalMesh.triangles];
    let mutateCanonicalThrew = false;
    try {
      canonicalMesh.triangles[0] = 999;
    } catch {
      mutateCanonicalThrew = true;
    }
    let reverseCanonicalThrew = false;
    try {
      canonicalMesh.triangles.reverse();
    } catch {
      reverseCanonicalThrew = true;
    }
    const retainedUnchangedAfterAttempt = JSON.stringify(canonicalMesh.triangles) === JSON.stringify(snapshotBefore);
    const nextCanonicalMesh = meshOf(frameOf(roSource, basePose), 's');
    const nextFrameUnchangedAfterAttempt =
      nextCanonicalMesh.triangles === canonicalMesh.triangles &&
      JSON.stringify(nextCanonicalMesh.triangles) === JSON.stringify(snapshotBefore);

    // 3a. Skin swap with the same placeholder (`s`/`base`: one triangle under `base`, two under `alt`).
    const srcBase = frameSource(baseView, parsed);
    const srcAlt = frameSource(altView, parsed);
    const fBase1 = meshOf(frameOf(srcBase, basePose), 's');
    const fAlt = meshOf(frameOf(srcAlt, altPose), 's');
    const fBase2 = meshOf(frameOf(srcBase, basePose), 's');
    const defaultTriangles = [...fBase1.triangles];
    const altTriangles = [...fAlt.triangles];
    const restoredDefaultSameRef = fBase2.triangles === fBase1.triangles;

    // The same on one shared `FrameSource`, where (`s`, `base`) receives both skins' topologies.
    const sharedSkinSource = frameSource(baseView, parsed);
    const sharedBase1 = meshOf(frameOf(sharedSkinSource, basePose), 's');
    const sharedAlt = meshOf(frameOf(sharedSkinSource, altPose), 's');
    const sharedBase2 = meshOf(frameOf(sharedSkinSource, basePose), 's');
    const sharedSourceDefaultTriangles = [...sharedBase1.triangles];
    const sharedSourceAltTriangles = [...sharedAlt.triangles];
    const sharedSourceRestoredSameRef = sharedBase2.triangles === sharedBase1.triangles;

    // 3b. Linked meshes (`t` shows `linked` → `s`/`quad` at 0, then `linked_tri` → `s`/`base` at 0.5).
    const swapTrack = openTrack(baseView, 'swap', { loop: false, reset: 'animation' });
    const swapPose0 = swapTrack.first;
    const swapPoseHalf = swapTrack.step(0.5);
    const swapSource = frameSource(baseView, parsed);
    const swapFrame0 = frameOf(swapSource, swapPose0);
    const swapFrameHalf = frameOf(swapSource, swapPoseHalf);
    const swapFrame0Again = frameOf(swapSource, swapPose0);
    const slotS0 = meshOf(swapFrame0, 's');
    const slotT0 = meshOf(swapFrame0, 't');
    const slotSHalf = meshOf(swapFrameHalf, 's');
    const slotTHalf = meshOf(swapFrameHalf, 't');
    const slotS0Again = meshOf(swapFrame0Again, 's');
    const slotT0Again = meshOf(swapFrame0Again, 't');

    // A link draws its source's frozen triangle array, so `t`'s at 0 is `s`'s at 0.5 and the reverse.
    const linkedQuadTriangles = [...slotT0.triangles];
    const linkedMatchesSourceRef = slotT0.triangles === slotSHalf.triangles && slotTHalf.triangles === slotS0.triangles;
    const linkedTriTriangles = [...slotTHalf.triangles];
    const linkedSwitchRestoredSameRef = slotT0Again.triangles === slotT0.triangles;

    // 3c. Attachment swap on slot `s` (`base` → `quad` → `base`), and the DOM mesh tier's dirty check across it.
    const baseTriangles = [...slotS0.triangles];
    const quadTriangles = [...slotSHalf.triangles];
    const restoredBaseSameRef = slotS0Again.triangles === slotS0.triangles;
    const domRoot = makeGlRoot();
    const domRen = new DomRenderer(domRoot, topologyAssets.regionImages, topologyAssets.pageImages);
    domRen.pixelRatio = 1;
    domRen.meshBackend = 'canvas2d';
    let domSwapDrawn = 0;
    let domHeldReused = 0;
    try {
      domRen.render({ order: [slotS0] });
      domRen.render({ order: [slotSHalf] });
      domSwapDrawn = domRen.meshCount;
      domRen.render({ order: [slotSHalf] });
      domHeldReused = domRen.meshReuseCount;
    } finally {
      domRen.dispose();
      domRoot.remove();
    }

    // 3d. Two distinct frozen arrays with one triangle list on one (slot, attachment): `s`/`base` under
    // `base` and under `twin` are two meshes, so the core hands each its own frozen array. The second is
    // served the first's kept list, and a warm frame of it reads no index of any kept list.
    const distinctFrozenSource = frameSource(baseView, parsed);
    const df1 = meshOf(frameOf(distinctFrozenSource, basePose), 's').triangles;
    const df2 = meshOf(frameOf(distinctFrozenSource, twinPose), 's').triangles;
    const twinArraysDistinct = basePose.drawn.find((d) => d.slot === 's')?.triangles !== twinPose.drawn.find((d) => d.slot === 's')?.triangles;
    const distinctFrozenEqualReused = twinArraysDistinct && df1 === df2 && df1 === basePose.drawn.find((d) => d.slot === 's')?.triangles;
    let distinctFrozenWarmScanReads = 0;
    for (const byAttachment of distinctFrozenSource.triangles.values()) {
      for (const cache of byAttachment.values()) {
        cache.lists = cache.lists.map(
          (list) =>
            new Proxy(list, {
              get(target, prop, receiver) {
                if (typeof prop === 'string' && /^\d+$/.test(prop)) distinctFrozenWarmScanReads++;
                return Reflect.get(target, prop, receiver);
              },
            }),
        );
      }
    }
    const df3 = meshOf(frameOf(distinctFrozenSource, twinPose), 's').triangles;
    if (df3 !== df1) distinctFrozenWarmScanReads += 1000;

    // 3e. Lookup fallbacks the core's poses reach: the draw-order key reorders the frame at 0.5, and the
    // figure's `mask` clips. (The reorderings no build produces are `posedFrameInputContractProbe`'s.)
    let reorderedDrawOrderDiffs = 0;
    const fallbackCheckSource = frameSource(baseView, parsed);
    const fallbackOracleSource = frameSource(baseView, parsed);
    const fallbackLegacyTris = new Map<string, number[][]>();
    const drawOrderMoved = swapPoseHalf.drawOrder.join() !== swapPose0.drawOrder.join();
    if (!drawOrderMoved || JSON.stringify(frameOf(fallbackCheckSource, swapPoseHalf)) !== JSON.stringify(referenceFrameOfOracle(fallbackOracleSource, swapPoseHalf, fallbackLegacyTris))) {
      reorderedDrawOrderDiffs++;
    }

    let clippedMaskDiffs = 0;
    const figureAssets = await loadRig('figure');
    try {
      const figRead = figureAssets.document as ReadDocument;
      const figView = underNoSkin(figRead.doc);
      const figSource = frameSource(figView, figRead.parsed);
      const figOracleSource = frameSource(figView, figRead.parsed);
      const figLegacyTris = new Map<string, number[][]>();
      const figTrack = openTrack(figView, 'mask', { loop: true, reset: 'animation' });
      for (let i = 0; i < 10; i++) {
        const p = i === 0 ? figTrack.first : figTrack.step(0.12);
        if (JSON.stringify(frameOf(figSource, p)) !== JSON.stringify(referenceFrameOfOracle(figOracleSource, p, figLegacyTris))) {
          clippedMaskDiffs++;
        }
      }
    } finally {
      figureAssets.dispose();
    }

    // 4. Stale-cache plants: slot-name-only mutant and (slot, attachment)-first-win mutant.
    const realDiffs: string[] = [];
    const slotOnlyMutantDiffs: string[] = [];
    const slotAttachmentFirstMutantDiffs: string[] = [];

    const runPlantSequence = (
      runner: (src: FrameSource, p: RawPose) => PosedFrame,
      diffsOut: string[],
    ): void => {
      const src = frameSource(baseView, parsed);
      // Step 1: slot 's' shows 'base' ([0, 1, 2])
      const s1 = meshOf(runner(src, swapPose0), 's').triangles;
      if (JSON.stringify(s1) !== JSON.stringify([0, 1, 2])) {
        diffsOut.push(`step1 s/base: expected [0,1,2], got ${JSON.stringify(s1)}`);
      }
      // Step 2: slot 's' switches to 'quad' ([0, 1, 2, 0, 2, 3])
      const s2 = meshOf(runner(src, swapPoseHalf), 's').triangles;
      if (JSON.stringify(s2) !== JSON.stringify([0, 1, 2, 0, 2, 3])) {
        diffsOut.push(`step2 s/quad attachment swap: expected [0,1,2,0,2,3], got ${JSON.stringify(s2)}`);
      }
      // Step 3: skin swap to 'alt' where slot 's' placeholder 'base' has quad topology ([0, 1, 2, 0, 2, 3])
      const s3 = meshOf(runner(src, altPose), 's').triangles;
      if (JSON.stringify(s3) !== JSON.stringify([0, 1, 2, 0, 2, 3])) {
        diffsOut.push(`step3 alt skin s/base same-placeholder swap: expected [0,1,2,0,2,3], got ${JSON.stringify(s3)}`);
      }
    };

    runPlantSequence((src, p) => frameOf(src, p), realDiffs);
    const slotOnlyMap = new Map<string, number[][]>();
    runPlantSequence((src, p) => referenceFrameOfOracle(src, p, slotOnlyMap, 'slot-only'), slotOnlyMutantDiffs);
    const slotAttachmentMap = new Map<string, number[][]>();
    runPlantSequence(
      (src, p) => referenceFrameOfOracle(src, p, slotAttachmentMap, 'slot-attachment-first'),
      slotAttachmentFirstMutantDiffs,
    );

    return {
      canonicalRigs,
      readonlyOutput: {
        canonicalFrozen,
        mutateCanonicalThrew,
        reverseCanonicalThrew,
        retainedUnchangedAfterAttempt,
        nextFrameUnchangedAfterAttempt,
      },
      topologyCases: {
        skinSwapSamePlaceholder: {
          defaultTriangles,
          altTriangles,
          restoredDefaultSameRef,
          sharedSourceDefaultTriangles,
          sharedSourceAltTriangles,
          sharedSourceRestoredSameRef,
        },
        linkedMesh: {
          linkedQuadTriangles,
          linkedMatchesSourceRef,
          linkedTriTriangles,
          linkedSwitchRestoredSameRef,
        },
        attachmentSwap: {
          baseTriangles,
          quadTriangles,
          restoredBaseSameRef,
          domSwapDrawn,
          domHeldReused,
        },
        distinctFrozen: {
          distinctFrozenEqualReused,
          distinctFrozenWarmScanReads,
        },
        lookupFallbacks: {
          reorderedDrawOrderDiffs,
          clippedMaskDiffs,
        },
      },
      plants: {
        realDiffs,
        slotOnlyMutantDiffs,
        slotAttachmentFirstMutantDiffs,
      },
    };
  } finally {
    topologyAssets.dispose();
  }
}
