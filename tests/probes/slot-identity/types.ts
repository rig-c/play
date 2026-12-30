import { type SlotIdentity, type SlotIdentitySnapshot } from '../../../src/index';

export interface SlotIdentityProbeResult {
  setsFixtures: Array<{
    rig: string;
    setupBase: SlotIdentitySnapshot;
    setupSmile: SlotIdentitySnapshot;
    setupWink: SlotIdentitySnapshot;
    setupRestored: SlotIdentitySnapshot;
    danceBase: SlotIdentitySnapshot;
    danceSmile: SlotIdentitySnapshot;
    danceWink: SlotIdentitySnapshot;
    danceRestored: SlotIdentitySnapshot;
    tracksDanceSmile: SlotIdentitySnapshot;
    tracksDanceWink: SlotIdentitySnapshot;
    coherenceDiffs: string[];
    generations: number[];
    generationsStrictlyIncreasing: boolean;
  }>;
  reasonsAndSkins: {
    noSkinEmblem: SlotIdentity;
    altSkinEmblem: SlotIdentity;
    altSkinTorso: SlotIdentity;
    filteredTorso: SlotIdentity;
    filteredHead: SlotIdentity;
    filteredArmBack: SlotIdentity;
    filteredEmblemNoSkin: SlotIdentity;
    timelineNullBefore: SlotIdentity;
    timelineNullAt: SlotIdentity;
    squashOpenEyes: SlotIdentity;
    squashShutEyes: SlotIdentity;
    coherenceDiffs: string[];
  };
  heldRead1000: {
    pixelDiffs: number;
    physicsDiffs: string[];
    boneDiffs: number;
    extraPoses: number;
    generationChanged: boolean;
    allSameRef: boolean;
    isFrozen: boolean;
  };
  mutants: {
    realSetsDanceDiffs: string[];
    staleSetsDanceDiffs: string[];
    realSquashBounceDiffs: string[];
    staleSquashBounceDiffs: string[];
  };
}
