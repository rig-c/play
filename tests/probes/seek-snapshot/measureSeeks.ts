import { RigPlayer, type ModelAssets } from '../../../src/index';
import { type ReadDocument } from '../../../src/loadModel';
import { type SeekSnapshotProbeResult } from './types';
import { type InternalPhysicsState, type InternalPlayerObj, type PhysicsSnapshot, readPlayerPhysics, physicsWordCount, diffPhysicsSnapshots } from './physics';
import { coldReplay111, readBoneWords, sameWords } from './replay';

export function measureSeeks(root: HTMLElement, cloth: ModelAssets, look: ModelAssets): SeekSnapshotProbeResult['rigs'] {
  const rigs: SeekSnapshotProbeResult['rigs'] = [];
  const N = 180;
  const dt = 1 / 60;

  for (const [rigName, assets, anim] of [
    ['cloth', cloth, 'hang'],
    ['look', look, 'tilt'],
  ] as const) {
    const boneNames = (assets.document as ReadDocument).doc.bones.map((b) => b.name);

    for (const tracks of [false, true]) {
      // Compute 1.11.1 reference cold-replay oracle for each frame i = 0..N-1
      const oracleBones: number[][] = [];
      const oraclePhysics: PhysicsSnapshot[] = [];
      const oracleFrames: string[] = [];

      for (let i = 0; i < N; i++) {
        const ref = coldReplay111(assets, anim, tracks, i * dt);
        oracleBones.push(ref.bones);
        oraclePhysics.push(ref.physics);
        oracleFrames.push(ref.frameJson);
      }

      const physicsConstraintCount = oraclePhysics[1].states.size;
      const physicsWordsPerFrame = physicsWordCount(oraclePhysics[1]);

      let poses = 0;
      const player = new RigPlayer(root, assets, {
        mode: 'canvas',
        tracks,
        adjust: () => { poses++; },
      });
      player.play(anim);

      // 1. Forward pass (warming up cache)
      let forwardBoneDiffs = 0;
      const forwardPhysicsDiffs: string[] = [];
      let forwardFrameDiffs = 0;
      for (let i = 0; i < N; i++) {
        player.seek(i * dt);
        if (!sameWords(readBoneWords(player, boneNames), oracleBones[i])) forwardBoneDiffs++;
        const pDiffs = diffPhysicsSnapshots(readPlayerPhysics(player), oraclePhysics[i]);
        if (pDiffs.length > 0 && forwardPhysicsDiffs.length < 5) {
          forwardPhysicsDiffs.push(`f${i}: ${pDiffs.join(', ')}`);
        }
        if (JSON.stringify(player.posedFrame()) !== oracleFrames[i]) forwardFrameDiffs++;
      }

      // 2. Warm backward pass
      let warmBackwardBoneDiffs = 0;
      const warmBackwardPhysicsDiffs: string[] = [];
      let maxWarmPosesPerSeek = 0;
      const warmTimesMs: number[] = [];
      for (let i = N - 1; i >= 0; i--) {
        poses = 0;
        const t0 = performance.now();
        player.seek(i * dt);
        warmTimesMs.push(performance.now() - t0);
        maxWarmPosesPerSeek = Math.max(maxWarmPosesPerSeek, poses);
        if (!sameWords(readBoneWords(player, boneNames), oracleBones[i])) warmBackwardBoneDiffs++;
        const pDiffs = diffPhysicsSnapshots(readPlayerPhysics(player), oraclePhysics[i]);
        if (pDiffs.length > 0 && warmBackwardPhysicsDiffs.length < 5) {
          warmBackwardPhysicsDiffs.push(`f${i}: ${pDiffs.join(', ')}`);
        }
      }

      // 3. Seeded random permutation
      const perm = Array.from({ length: N }, (_, i) => i);
      let seed = 0x9e3779b9;
      for (let i = N - 1; i > 0; i--) {
        seed ^= seed << 13;
        seed ^= seed >>> 17;
        seed ^= seed << 5;
        const j = (seed >>> 0) % (i + 1);
        const tmp = perm[i];
        perm[i] = perm[j];
        perm[j] = tmp;
      }

      // Warm random pass
      let warmRandomBoneDiffs = 0;
      const warmRandomPhysicsDiffs: string[] = [];
      for (const idx of perm) {
        poses = 0;
        const t0 = performance.now();
        player.seek(idx * dt);
        warmTimesMs.push(performance.now() - t0);
        maxWarmPosesPerSeek = Math.max(maxWarmPosesPerSeek, poses);
        if (!sameWords(readBoneWords(player, boneNames), oracleBones[idx])) warmRandomBoneDiffs++;
        const pDiffs = diffPhysicsSnapshots(readPlayerPhysics(player), oraclePhysics[idx]);
        if (pDiffs.length > 0 && warmRandomPhysicsDiffs.length < 5) {
          warmRandomPhysicsDiffs.push(`f${idx}: ${pDiffs.join(', ')}`);
        }
      }

      // 4. Repeated seeks
      let repeatedDiffs = 0;
      for (const idx of [0, 37, 99, 142, N - 1]) {
        for (let r = 0; r < 3; r++) {
          poses = 0;
          player.seek(idx * dt);
          maxWarmPosesPerSeek = Math.max(maxWarmPosesPerSeek, poses);
          if (!sameWords(readBoneWords(player, boneNames), oracleBones[idx])) repeatedDiffs++;
          if (diffPhysicsSnapshots(readPlayerPhysics(player), oraclePhysics[idx]).length > 0) repeatedDiffs++;
        }
      }

      // 5. Off-grid unvisited fractional times (warm grid + 1 remainder step)
      let offGridDiffs = 0;
      for (const idx of [12, 65, 118, 171]) {
        const tOff = (idx + 0.37) * dt;
        const ref = coldReplay111(assets, anim, tracks, tOff);
        poses = 0;
        player.seek(tOff);
        maxWarmPosesPerSeek = Math.max(maxWarmPosesPerSeek, poses);
        if (!sameWords(readBoneWords(player, boneNames), ref.bones)) offGridDiffs++;
        if (diffPhysicsSnapshots(readPlayerPhysics(player), ref.physics).length > 0) offGridDiffs++;
      }

      // 6. Cold backward pass on a brand-new player
      const coldBackPlayer = new RigPlayer(root, assets, { mode: 'canvas', tracks });
      coldBackPlayer.play(anim);
      let coldBackwardBoneDiffs = 0;
      const coldBackwardPhysicsDiffs: string[] = [];
      for (let i = N - 1; i >= 0; i--) {
        coldBackPlayer.seek(i * dt);
        if (!sameWords(readBoneWords(coldBackPlayer, boneNames), oracleBones[i])) coldBackwardBoneDiffs++;
        const pDiffs = diffPhysicsSnapshots(readPlayerPhysics(coldBackPlayer), oraclePhysics[i]);
        if (pDiffs.length > 0 && coldBackwardPhysicsDiffs.length < 5) {
          coldBackwardPhysicsDiffs.push(`f${i}: ${pDiffs.join(', ')}`);
        }
      }
      coldBackPlayer.dispose();

      // 7. Cold random pass on a brand-new player
      const coldRandPlayer = new RigPlayer(root, assets, { mode: 'canvas', tracks });
      coldRandPlayer.play(anim);
      let coldRandomBoneDiffs = 0;
      const coldRandomPhysicsDiffs: string[] = [];
      for (const idx of perm) {
        coldRandPlayer.seek(idx * dt);
        if (!sameWords(readBoneWords(coldRandPlayer, boneNames), oracleBones[idx])) coldRandomBoneDiffs++;
        const pDiffs = diffPhysicsSnapshots(readPlayerPhysics(coldRandPlayer), oraclePhysics[idx]);
        if (pDiffs.length > 0 && coldRandomPhysicsDiffs.length < 5) {
          coldRandomPhysicsDiffs.push(`f${idx}: ${pDiffs.join(', ')}`);
        }
      }
      coldRandPlayer.dispose();

      // 8. Cost vs t table (1.11.1 cold replay from 0 vs warm grid 1-step vs warm exact)
      const costTable: SeekSnapshotProbeResult['rigs'][number]['costTable'] = [];
      for (const frame of [0, 45, 90, 135, 179]) {
        const t = frame * dt;
        const coldRef = coldReplay111(assets, anim, tracks, t);

        // Warm grid 1-step (unvisited fractional offset from grid point)
        const tGrid = (frame + 0.25) * dt;
        poses = 0;
        const tGrid0 = performance.now();
        player.seek(tGrid);
        const warmGridStepMs = performance.now() - tGrid0;
        const warmGridPoses = poses;

        // Warm exact hit
        poses = 0;
        const tExact0 = performance.now();
        player.seek(t);
        const warmExactMs = performance.now() - tExact0;
        const warmExactPoses = poses;

        costTable.push({
          frame,
          time: Number(t.toFixed(4)),
          coldReplayMs: Number(coldRef.elapsedMs.toFixed(4)),
          warmGridStepMs: Number(warmGridStepMs.toFixed(4)),
          warmExactMs: Number(warmExactMs.toFixed(4)),
          coldPoses: coldRef.poses,
          warmGridPoses,
          warmExactPoses,
        });
      }

      // 9. Positive control on physics comparator: perturb a single physics field
      // (`rotateVelocity`) in the cached snapshot for frame 45 and verify that
      // seeking to frame 45 fails by constraint and field name.
      const perturbFrame = 45;
      const perturbTime = perturbFrame * dt;
      const internalHolder = player as unknown as InternalPlayerObj;
      internalHolder.seekCache?.exact.delete(perturbTime);
      const gridSnap = internalHolder.seekCache?.grid.get(perturbFrame);
      if (!gridSnap) throw new Error(`missing grid snapshot at frame ${perturbFrame}`);
      const firstConstraint = gridSnap.state.ctx.states.keys().next().value as string;
      const savedState = { ...(gridSnap.state.ctx.states.get(firstConstraint) as InternalPhysicsState) };
      (gridSnap.state.ctx.states.get(firstConstraint) as InternalPhysicsState).rotateVelocity =
        savedState.rotateVelocity + 0.125;
      player.seek(perturbTime);
      const mutantPhysicsPerturbDiffs = diffPhysicsSnapshots(
        readPlayerPhysics(player),
        oraclePhysics[perturbFrame],
      );
      // Restore unperturbed state
      gridSnap.state.ctx.states.set(firstConstraint, savedState);
      internalHolder.seekCache?.exact.delete(perturbTime);

      const sortedWarm = [...warmTimesMs].sort((a, b) => a - b);
      const warmP95Ms = sortedWarm[Math.min(sortedWarm.length - 1, Math.floor(sortedWarm.length * 0.95))];

      rigs.push({
        rig: rigName,
        tracks,
        frames: N,
        physicsConstraintCount,
        physicsWordsPerFrame,
        forwardBoneDiffs,
        forwardPhysicsDiffs,
        forwardFrameDiffs,
        warmBackwardBoneDiffs,
        warmBackwardPhysicsDiffs,
        coldBackwardBoneDiffs,
        coldBackwardPhysicsDiffs,
        warmRandomBoneDiffs,
        warmRandomPhysicsDiffs,
        coldRandomBoneDiffs,
        coldRandomPhysicsDiffs,
        repeatedDiffs,
        offGridDiffs,
        mutantPhysicsPerturbDiffs,
        maxWarmPosesPerSeek,
        warmP95Ms: Number(warmP95Ms.toFixed(4)),
        costTable,
      });

      player.dispose();
    }
  }

  return rigs;
}
