import {
  passThroughProbe,
  rotatedCutProbe,
  unpackFailureProbe,
  unpackProbe,
} from '../probes/regions';
import {
  adjustProbe,
  boneBoundsProbe,
  regionGeometryProbe,
} from '../probes/geometry';
import { atlasNativeRoundtrip } from '../atlasNativeRoundtrip';
import { atlasLoadingProbe, atlasRigidStage } from '../probes/atlas';
import {
  loaderFailureProbe,
  loaderProbe,
  regionLoadingProbe,
  sharedAssetsProbe,
} from '../probes/loading';
import {
  cutConcurrencyProbe,
  cutFlightFailureProbe,
  cutOrderProbe,
} from '../probes/cutConcurrency';
import {
  halfResRenderProbe,
  scaledPageProbe,
} from '../probes/scaledPages';
import { cutRuleStage } from '../probes/cutRule';
import {
  pmaCutProbe,
  pmaDerivationProbe,
  pmaFixtureProbe,
  pmaStage,
} from '../probes/pma';

export const assetProbes = {
  atlasNativeRoundtrip,
  atlasLoadingProbe,
  atlasRigidStage,
  unpackProbe,
  regionGeometryProbe,
  passThroughProbe,
  rotatedCutProbe,
  unpackFailureProbe,
  boneBoundsProbe,
  adjustProbe,
  loaderProbe,
  loaderFailureProbe,
  sharedAssetsProbe,
  regionLoadingProbe,
  cutConcurrencyProbe,
  cutOrderProbe,
  cutFlightFailureProbe,
  scaledPageProbe,
  halfResRenderProbe,
  cutRuleStage,
  pmaFixtureProbe,
  pmaCutProbe,
  pmaDerivationProbe,
  pmaStage,
};

export type AssetsHarness = typeof assetProbes;
