import {
  physicsScopeAB,
  physicsScopeContracts,
  physicsScopeNativeAA,
  physicsScopeShow,
} from '../physicsScopeProbe';
import { runtimeEventsProbe, runtimeSeekEventsProbe, runtimeSkinProbe } from '../runtimeStage1Probe';
import {
  liveAttachmentPropertiesProbe,
  liveFrameNullIdentity,
  liveFrameProbe,
  liveFrameReuseProbe,
  liveFrameTransitions,
  runtimeClipRendererProbe,
  runtimeMetadataProbe,
  runtimePhysicsPolicyProbe,
} from '../liveFrameProbe';
import {
  liveDrawMetadataProbe,
  liveFrameOwnKeysProbe,
  staleDrawMetadataProbe,
} from '../liveDrawMetadataProbe';
import { batchContextInputProbe, batchContextProbe } from '../batch-context';
import { step1ControlProbe } from '../step1-control-probe';
import { liveCoreProbe } from '../liveCoreProbe';
import { capIdentityProbe, zoomBufferProbe } from '../zoomBufferProbe';
import { setupMeshGalleryProbe, setupMeshLookDiagnosisProbe, setupMeshPlayerProbe } from '../setupMeshBrowser';
import { setupMeshLiteralProbe } from '../setupMeshLiteral';

export const runtimeProbes = {
  physicsScopeNativeAA,
  physicsScopeAB,
  physicsScopeContracts,
  physicsScopeShow,
  runtimeEventsProbe,
  runtimeSeekEventsProbe,
  runtimeSkinProbe,
  liveAttachmentPropertiesProbe,
  liveFrameProbe,
  liveDrawMetadataProbe,
  liveFrameOwnKeysProbe,
  staleDrawMetadataProbe,
  liveFrameReuseProbe,
  runtimeMetadataProbe,
  runtimePhysicsPolicyProbe,
  runtimeClipRendererProbe,
  liveFrameTransitions,
  liveFrameNullIdentity,
  batchContextInputProbe,
  batchContextProbe,
  step1ControlProbe,
  liveCoreProbe,
  zoomBufferProbe,
  capIdentityProbe,
  setupMeshLookDiagnosisProbe,
  setupMeshLiteralProbe,
  setupMeshGalleryProbe,
  setupMeshPlayerProbe,
};

export type RuntimeHarness = typeof runtimeProbes;
