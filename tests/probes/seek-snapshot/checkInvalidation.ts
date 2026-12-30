import { RigPlayer, type ModelAssets } from '../../../src/index';
import { type ReadDocument } from '../../../src/loadModel';
import { type PosedFrame } from '../../../src/posedFrame';
import { type SeekSnapshotProbeResult } from './types';
import { type InternalPlayerObj, readPlayerPhysics, diffPhysicsSnapshots } from './physics';
import { coldReplay111, readBoneWords, sameWords } from './replay';

export function checkInvalidation(root: HTMLElement, setsAssets: ModelAssets, cloth: ModelAssets, figure: ModelAssets): SeekSnapshotProbeResult['invalidation'] {
  const dt = 1 / 60;
  // Bar 4: Mutant — snapshot taken after an attachment-set switch (setSet)
  // not invalidated -> oracle differs by name.
  const describeSlots = (frame: PosedFrame): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const s of frame.order) {
      out[s.slot] = s.kind === 'region' ? s.region : `mesh:${s.page}`;
    }
    return out;
  };
  const diffSlotMaps = (actual: Record<string, string>, expected: Record<string, string>): string[] => {
    const keys = new Set([...Object.keys(actual), ...Object.keys(expected)]);
    const diffs: string[] = [];
    for (const k of [...keys].sort()) {
      const a = actual[k] ?? 'hidden';
      const e = expected[k] ?? 'hidden';
      if (a !== e) diffs.push(`${k}=${a} (expected ${k}=${e})`);
    }
    return diffs;
  };

  // Independent advance-stepped oracle for 'wink' at t = 0.25 (15 steps of 1/60, never calling seek):
  const setOracle = new RigPlayer(root, setsAssets, { mode: 'canvas' });
  setOracle.play('dance');
  setOracle.setSet('wink');
  for (let i = 0; i < 15; i++) setOracle.advance(dt);
  const expectedWinkSlots = describeSlots(setOracle.posedFrame());
  setOracle.dispose();

  // Valid player: seek under 'smile', switch to 'wink', seek again
  const validSetPlayer = new RigPlayer(root, setsAssets, { mode: 'canvas' });
  validSetPlayer.play('dance');
  validSetPlayer.setSet('smile');
  validSetPlayer.seek(0.25);
  const staleSmileCache = (validSetPlayer as unknown as InternalPlayerObj).seekCache;
  validSetPlayer.setSet('wink');
  validSetPlayer.seek(0.25);
  const validSetSwitchDiffs = diffSlotMaps(describeSlots(validSetPlayer.posedFrame()), expectedWinkSlots);

  // Mutant: restore the pre-setSet cache so setSet fails to invalidate snapshots
  (validSetPlayer as unknown as InternalPlayerObj).seekCache = staleSmileCache;
  validSetPlayer.seek(0.25);
  const mutantStaleSetCacheDiffs = diffSlotMaps(describeSlots(validSetPlayer.posedFrame()), expectedWinkSlots);
  validSetPlayer.dispose();

  // Also verify invalidation on environment, skin, and adjust switches against 1.11.1 oracle:
  const envPlayer = new RigPlayer(root, cloth, { mode: 'canvas' });
  envPlayer.play('hang');
  envPlayer.environment({ wind: [0, 0] });
  envPlayer.seek(1.0);
  envPlayer.environment({ wind: [2, 0] });
  envPlayer.seek(1.0);
  const envRef = coldReplay111(cloth, 'hang', false, 1.0, { env: { wind: [2, 0] } });
  const clothBones = (cloth.document as ReadDocument).doc.bones.map((b) => b.name);
  const validEnvSwitchDiffs =
    sameWords(readBoneWords(envPlayer, clothBones), envRef.bones) &&
    diffPhysicsSnapshots(readPlayerPhysics(envPlayer), envRef.physics).length === 0
      ? 0
      : 1;
  envPlayer.dispose();

  const skinPlayer = new RigPlayer(root, figure, { mode: 'canvas' });
  skinPlayer.play('walk');
  skinPlayer.seek(0.5);
  skinPlayer.skin = 'alt';
  skinPlayer.seek(0.5);
  const skinRef = coldReplay111(figure, 'walk', false, 0.5, { skin: 'alt' });
  const validSkinSwitchDiffs = JSON.stringify(skinPlayer.posedFrame()) === skinRef.frameJson ? 0 : 1;
  skinPlayer.dispose();

  const adjPlayer = new RigPlayer(root, figure, { mode: 'canvas' });
  adjPlayer.play('walk');
  adjPlayer.seek(0.5);
  adjPlayer.adjust = (bones) => { bones.bone('hip').x += 15; };
  adjPlayer.seek(0.5);
  const adjRef = coldReplay111(figure, 'walk', false, 0.5, {
    adjust: (bones) => { bones.bone('hip').x += 15; },
  });
  const validAdjustSwitchDiffs = JSON.stringify(adjPlayer.posedFrame()) === adjRef.frameJson ? 0 : 1;
  adjPlayer.dispose();

  return {
    validSetSwitchDiffs,
    mutantStaleSetCacheDiffs,
    validEnvSwitchDiffs,
    validSkinSwitchDiffs,
    validAdjustSwitchDiffs,
  };
}
