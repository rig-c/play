export interface PosedFrameTrianglesProbeResult {
  canonicalRigs: Array<{
    rig: string;
    frames: number;
    meshSlotsPerFrame: number;
    triangleIndicesPerFrame: number;
    frameDiffs: number;
    allFrozen: boolean;
    allCanonicalRefEqual: boolean;
    valueScanElementReads: number;
    domWebglPixelDiffs: number;
    domCanvas2dPixelDiffs: number;
    canvasModePixelDiffs: number;
    heldMeshReused: number;
  }>;
  readonlyOutput: {
    canonicalFrozen: boolean;
    mutateCanonicalThrew: boolean;
    reverseCanonicalThrew: boolean;
    retainedUnchangedAfterAttempt: boolean;
    nextFrameUnchangedAfterAttempt: boolean;
  };
  topologyCases: {
    skinSwapSamePlaceholder: {
      defaultTriangles: number[];
      altTriangles: number[];
      restoredDefaultSameRef: boolean;
      sharedSourceDefaultTriangles: number[];
      sharedSourceAltTriangles: number[];
      sharedSourceRestoredSameRef: boolean;
    };
    linkedMesh: {
      linkedQuadTriangles: number[];
      linkedMatchesSourceRef: boolean;
      linkedTriTriangles: number[];
      linkedSwitchRestoredSameRef: boolean;
    };
    attachmentSwap: {
      baseTriangles: number[];
      quadTriangles: number[];
      restoredBaseSameRef: boolean;
      domSwapDrawn: number;
      domHeldReused: number;
    };
    distinctFrozen: {
      distinctFrozenEqualReused: boolean;
      distinctFrozenWarmScanReads: number;
    };
    lookupFallbacks: {
      reorderedDrawOrderDiffs: number;
      clippedMaskDiffs: number;
    };
  };
  plants: {
    realDiffs: string[];
    slotOnlyMutantDiffs: string[];
    slotAttachmentFirstMutantDiffs: string[];
  };
}

/** `posedFrameInputContractProbe`: `frameOf` on a rigc-built pose cloned or with its rows reordered (#198). */
export interface PosedFrameInputContractProbeResult {
  /** Whether a cloned pose's triangle array is frozen — false, which is what puts it on the fallback. */
  cloneInputFrozen: boolean;
  mutableFallbackFrozen: boolean;
  mutateFallbackThrew: boolean;
  /** No frame hands out a cloned pose's own triangle array. */
  fallbackIsCopy: boolean;
  /** How many cloned arrays the identity cache keyed — 0: a mutable array is never trusted by identity. */
  clonedInputsKeptByRef: number;
  mutableRefReused: boolean;
  changedTopologyNewRef: boolean;
  reorderedSlotsDiffs: number;
  reorderedRegionsDiffs: number;
}
