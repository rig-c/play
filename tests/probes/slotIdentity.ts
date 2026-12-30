import {
  type ModelAssets,
  RigPlayer,
  type SlotIdentity,
  type SlotIdentitySnapshot,
} from '../../src/index';
import { loadRig } from '../rigFrames';
import { makeGlRoot } from './stage';
import type { ReadDocument } from '../../src/loadModel';
import { checkCoherence, cloneSnap } from './slot-identity/coherence';
import { checkSets } from './slot-identity/sets';
import { checkHeldReads } from './slot-identity/held';
import type { SlotIdentityProbeResult } from './slot-identity/types';

export type { SlotIdentityProbeResult } from './slot-identity/types';

export async function slotIdentityProbe(): Promise<SlotIdentityProbeResult> {
  const setsUnpacked = await loadRig('sets');
  const setsPacked = await loadRig('sets-packed');
  const figure = await loadRig('figure');
  const squash = await loadRig('squash');
  const cloth = await loadRig('cloth');
  const root = makeGlRoot();

  try {
    const setsFixtures = checkSets(root, setsUnpacked, setsPacked);

    // 2. Reasons ('no-attachment', 'hidden', 'timeline-null') and skin ownership ('default' vs 'alt') + squash timeline switch
    const reasonDiffs: string[] = [];
    const figPlayer = new RigPlayer(root, figure, { mode: 'canvas' });
    figPlayer.play('walk');
    const noSkinSnap = figPlayer.slotIdentity();
    reasonDiffs.push(...checkCoherence('figure:noSkin', figPlayer, noSkinSnap, figPlayer.posedFrame()));
    const noSkinEmblem = { ...(noSkinSnap.slots.find((s) => s.slot === 'emblem') as SlotIdentity) };

    figPlayer.skin = 'alt';
    const altSkinSnap = figPlayer.slotIdentity();
    reasonDiffs.push(...checkCoherence('figure:altSkin', figPlayer, altSkinSnap, figPlayer.posedFrame()));
    const altSkinEmblem = { ...(altSkinSnap.slots.find((s) => s.slot === 'emblem') as SlotIdentity) };
    const altSkinTorso = { ...(altSkinSnap.slots.find((s) => s.slot === 'torso') as SlotIdentity) };

    figPlayer.skin = undefined;
    figPlayer.slots = ['torso', 'head'];
    const filteredSnap = figPlayer.slotIdentity();
    reasonDiffs.push(...checkCoherence('figure:filtered', figPlayer, filteredSnap, figPlayer.posedFrame()));
    const filteredTorso = { ...(filteredSnap.slots.find((s) => s.slot === 'torso') as SlotIdentity) };
    const filteredHead = { ...(filteredSnap.slots.find((s) => s.slot === 'head') as SlotIdentity) };
    const filteredArmBack = { ...(filteredSnap.slots.find((s) => s.slot === 'arm_b_up') as SlotIdentity) };
    const filteredEmblemNoSkin = { ...(filteredSnap.slots.find((s) => s.slot === 'emblem') as SlotIdentity) };
    figPlayer.dispose();

    // Timeline-null test on a synthetic clone of `figure` where `walk` keys `head` attachment to `null` at t = 0.25
    const figRead = figure.document as ReadDocument;
    const nullKeyedDoc = {
      ...figRead.doc,
      animations: figRead.doc.animations.map((a) =>
        a.name !== 'walk'
          ? a
          : {
              ...a,
              timelines: {
                ...a.timelines,
                slots: [
                  ...a.timelines.slots,
                  {
                    name: 'head',
                    timelines: [
                      {
                        kind: 'attachment' as const,
                        keys: [
                          { time: 0, name: 'head' },
                          { time: 0.25, name: null },
                        ],
                      },
                    ],
                  },
                ],
              },
            },
      ),
    };
    const nullKeyedAssets: ModelAssets = {
      ...figure,
      document: { doc: nullKeyedDoc, parsed: figRead.parsed } as unknown as ModelAssets['document'],
    };
    const tlNullPlayer = new RigPlayer(root, nullKeyedAssets, { mode: 'canvas' });
    tlNullPlayer.play('walk');
    const timelineNullBefore = { ...(tlNullPlayer.slotIdentity().slots.find((s) => s.slot === 'head') as SlotIdentity) };
    tlNullPlayer.seek(0.25);
    const tlNullSnap = tlNullPlayer.slotIdentity();
    reasonDiffs.push(...checkCoherence('figure:timelineNull', tlNullPlayer, tlNullSnap, tlNullPlayer.posedFrame()));
    const timelineNullAt = { ...(tlNullSnap.slots.find((s) => s.slot === 'head') as SlotIdentity) };
    tlNullPlayer.dispose();

    const squashPlayer = new RigPlayer(root, squash, { mode: 'canvas' });
    squashPlayer.play('bounce');
    const squashOpenSnap = squashPlayer.slotIdentity();
    reasonDiffs.push(...checkCoherence('squash:t0', squashPlayer, squashOpenSnap, squashPlayer.posedFrame()));
    const squashOpenEyes = { ...(squashOpenSnap.slots.find((s) => s.slot === 'eyes') as SlotIdentity) };
    squashPlayer.seek(0.42);
    const squashShutSnap = squashPlayer.slotIdentity();
    reasonDiffs.push(...checkCoherence('squash:t0.42', squashPlayer, squashShutSnap, squashPlayer.posedFrame()));
    const squashShutEyes = { ...(squashShutSnap.slots.find((s) => s.slot === 'eyes') as SlotIdentity) };

    const heldRead1000 = checkHeldReads(root, cloth);

    // 4. Bar 3: Mutant — timeline attachment key applied (`dance` at t = 0.5 on `sets-packed`, and `bounce` at t = 0.25 on `squash` where `eyes -> eyes_shut`),
    //    but snapshot still naming the setup attachment -> fails by slot name
    const mutSetsPlayer = new RigPlayer(root, setsPacked, { mode: 'canvas' });
    const mutSetsSetupSnap = cloneSnap(mutSetsPlayer.slotIdentity());
    mutSetsPlayer.play('dance');
    mutSetsPlayer.advance(0.5);
    const realSetsDanceSnap = mutSetsPlayer.slotIdentity();
    const setsDanceFrame = mutSetsPlayer.posedFrame();
    const realSetsDanceDiffs = checkCoherence('sets:dance', mutSetsPlayer, realSetsDanceSnap, setsDanceFrame);
    const staleSetsDanceSnap: SlotIdentitySnapshot = {
      ...realSetsDanceSnap,
      slots: mutSetsSetupSnap.slots,
    };
    const staleSetsDanceDiffs = checkCoherence('sets:dance', mutSetsPlayer, staleSetsDanceSnap, setsDanceFrame);
    mutSetsPlayer.dispose();

    const squashBounceFrame = squashPlayer.posedFrame();
    const realSquashBounceDiffs = checkCoherence(
      'squash:bounce',
      squashPlayer,
      squashShutSnap,
      squashBounceFrame,
      { eyes: { attachment: 'eyes_shut', reason: null } },
    );
    const staleSquashBounceSnap: SlotIdentitySnapshot = {
      ...squashShutSnap,
      slots: squashOpenSnap.slots,
    };
    const staleSquashBounceDiffs = checkCoherence(
      'squash:bounce',
      squashPlayer,
      staleSquashBounceSnap,
      squashBounceFrame,
      { eyes: { attachment: 'eyes_shut', reason: null } },
    );
    squashPlayer.dispose();

    return {
      setsFixtures,
      reasonsAndSkins: {
        noSkinEmblem,
        altSkinEmblem,
        altSkinTorso,
        filteredTorso,
        filteredHead,
        filteredArmBack,
        filteredEmblemNoSkin,
        timelineNullBefore,
        timelineNullAt,
        squashOpenEyes,
        squashShutEyes,
        coherenceDiffs: reasonDiffs,
      },
      heldRead1000,
      mutants: {
        realSetsDanceDiffs,
        staleSetsDanceDiffs,
        realSquashBounceDiffs,
        staleSquashBounceDiffs,
      },
    };
  } finally {
    root.remove();
    setsUnpacked.dispose();
    setsPacked.dispose();
    figure.dispose();
    squash.dispose();
    cloth.dispose();
  }
}
