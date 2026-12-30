export interface SeekSnapshotProbeResult {
  rigs: Array<{
    rig: string;
    tracks: boolean;
    frames: number;
    physicsConstraintCount: number;
    physicsWordsPerFrame: number;
    forwardBoneDiffs: number;
    forwardPhysicsDiffs: string[];
    forwardFrameDiffs: number;
    warmBackwardBoneDiffs: number;
    warmBackwardPhysicsDiffs: string[];
    coldBackwardBoneDiffs: number;
    coldBackwardPhysicsDiffs: string[];
    warmRandomBoneDiffs: number;
    warmRandomPhysicsDiffs: string[];
    coldRandomBoneDiffs: number;
    coldRandomPhysicsDiffs: string[];
    repeatedDiffs: number;
    offGridDiffs: number;
    mutantPhysicsPerturbDiffs: string[];
    maxWarmPosesPerSeek: number;
    warmP95Ms: number;
    costTable: Array<{
      frame: number;
      time: number;
      coldReplayMs: number;
      warmGridStepMs: number;
      warmExactMs: number;
      coldPoses: number;
      warmGridPoses: number;
      warmExactPoses: number;
    }>;
  }>;
  twoRigClip: {
    frames: number;
    p50Ms: number;
    p95Ms: number;
    maxMs: number;
    deadlineMissPct: number;
  };
  invalidation: {
    validSetSwitchDiffs: string[];
    mutantStaleSetCacheDiffs: string[];
    validEnvSwitchDiffs: number;
    validSkinSwitchDiffs: number;
    validAdjustSwitchDiffs: number;
  };
}
