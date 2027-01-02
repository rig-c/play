import {
  drawBoundsProbe,
  drawContractDispose,
  drawContractStage,
  listenerRemovalProbe,
  publicValuesProbe,
  seekContractProbe,
} from '../probes/drawContract';
import {
  canvasContractProbe,
  canvasCountersProbe,
  canvasPmaStage,
} from '../probes/canvasContract';
import { glTextureProbe } from '../probes/glTextures';
import {
  backingProbe,
  heldMeshTranslateProbe,
  meshRoundingDeformProbe,
  meshSwitchProbe,
  movingMeshClipProbe,
  scaledStageProbe,
} from '../probes/mesh';
import {
  clipCountersProbe,
  clipInverseProbe,
  clipPartMaskProbe,
  clipRigidProbe,
  clipRootProbe,
} from '../probes/clipping';
import {
  canvasModeProbe,
  canvasScaledStageProbe,
} from '../probes/canvas';
import {
  alphaAdditiveProbe,
  darkDomPose,
  darkTintProbe,
} from '../probes/tint';
import { glCreationFallbackProbe, glGrantFallbackProbe, glLossFallbackProbe } from '../probes/glFallback';

export const renderingProbes = {
  drawContractStage,
  drawContractDispose,
  drawBoundsProbe,
  seekContractProbe,
  listenerRemovalProbe,
  publicValuesProbe,
  canvasCountersProbe,
  canvasPmaStage,
  canvasContractProbe,
  glTextureProbe,
  backingProbe,
  meshSwitchProbe,
  movingMeshClipProbe,
  heldMeshTranslateProbe,
  meshRoundingDeformProbe,
  scaledStageProbe,
  clipPartMaskProbe,
  clipRigidProbe,
  clipRootProbe,
  clipCountersProbe,
  clipInverseProbe,
  canvasModeProbe,
  canvasScaledStageProbe,
  alphaAdditiveProbe,
  darkTintProbe,
  darkDomPose,
  glCreationFallbackProbe,
  glLossFallbackProbe,
  glGrantFallbackProbe,
};

export type RenderingHarness = typeof renderingProbes;
