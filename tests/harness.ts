import {
  physicsScopeAB,
  physicsScopeContracts,
  physicsScopeNativeAA,
  physicsScopeShow,
} from './physicsScopeProbe';
import { runtimeEventsProbe, runtimeSeekEventsProbe, runtimeSkinProbe } from './runtimeStage1Probe';
import {
  liveAttachmentPropertiesProbe,
  liveFrameNullIdentity,
  liveFrameProbe,
  liveFrameReuseProbe,
  liveFrameTransitions,
  runtimeClipRendererProbe,
  runtimeMetadataProbe,
  runtimePhysicsPolicyProbe,
} from './liveFrameProbe';
import {
  liveDrawMetadataProbe,
  liveFrameOwnKeysProbe,
  staleDrawMetadataProbe,
} from './liveDrawMetadataProbe';
import { batchContextInputProbe, batchContextProbe } from './batch-context';
import { step1ControlProbe } from './step1-control-probe';
import { liveCoreProbe } from './liveCoreProbe';
import { capIdentityProbe, zoomBufferProbe } from './zoomBufferProbe';
import { setupMeshGalleryProbe, setupMeshLookDiagnosisProbe, setupMeshPlayerProbe } from './setupMeshBrowser';
import { setupMeshLiteralProbe } from './setupMeshLiteral';
import {
  drawBoundsProbe,
  type DrawBoundsProbeResult,
  drawContractDispose,
  type DrawContractOptions,
  drawContractStage,
  type DrawContractStageResult,
  listenerRemovalProbe,
  type ListenerRemovalProbeResult,
  publicValuesProbe,
  type PublicValuesProbeResult,
  seekContractProbe,
  type SeekContractProbeResult,
} from './probes/drawContract';
import {
  canvasContractProbe,
  type CanvasContractProbeResult,
  canvasCountersProbe,
  type CanvasCountersProbeResult,
  canvasPmaStage,
  type CanvasPmaStageResult,
} from './probes/canvasContract';
import {
  passThroughProbe,
  type PassThroughProbeResult,
  rotatedCutProbe,
  type RotatedCutProbeResult,
  unpackFailureProbe,
  type UnpackFailureProbeResult,
  unpackProbe,
  type UnpackProbeResult,
} from './probes/regions';
import {
  adjustProbe,
  type AdjustProbeResult,
  boneBoundsProbe,
  type BoneBoundsProbeResult,
  regionGeometryProbe,
  type RegionGeometryProbeResult,
} from './probes/geometry';
import { atlasNativeRoundtrip } from './atlasNativeRoundtrip';
import { atlasLoadingProbe, type AtlasRigidOptions, atlasRigidStage } from './probes/atlas';
import {
  loaderFailureProbe,
  type LoaderFailureProbeResult,
  loaderProbe,
  type LoaderProbeResult,
  regionLoadingProbe,
  type RegionLoadingProbeResult,
  sharedAssetsProbe,
  type SharedAssetsProbeResult,
} from './probes/loading';
import { glTextureProbe, type GlTextureProbeResult } from './probes/glTextures';
import {
  backingProbe,
  type BackingProbeResult,
  heldMeshTranslateProbe,
  type HeldMeshTranslateProbeResult,
  meshRoundingDeformProbe,
  type MeshRoundingDeformProbeResult,
  meshSwitchProbe,
  type MeshSwitchProbeResult,
  movingMeshClipProbe,
  type MovingMeshClipProbeResult,
  scaledStageProbe,
  type ScaledStageProbeResult,
} from './probes/mesh';
import {
  cutConcurrencyProbe,
  type CutConcurrencyProbeResult,
  cutFlightFailureProbe,
  type CutFlightFailureProbeResult,
  cutOrderProbe,
  type CutOrderProbeResult,
} from './probes/cutConcurrency';
import {
  halfResRenderProbe,
  type HalfResRenderProbeResult,
  scaledPageProbe,
  type ScaledPageProbeResult,
} from './probes/scaledPages';
import {
  clipCountersProbe,
  type ClipCountersProbeResult,
  clipInverseProbe,
  type ClipInverseProbeResult,
  clipPartMaskProbe,
  type ClipPartMaskProbeResult,
  clipRigidProbe,
  type ClipRigidProbeResult,
  clipRootProbe,
  type ClipRootProbeResult,
} from './probes/clipping';
import { cutRuleStage, type CutRuleStageOptions, type CutRuleStageResult } from './probes/cutRule';
import {
  pmaCutProbe,
  type PmaCutProbeResult,
  pmaDerivationProbe,
  type PmaDerivationProbeResult,
  pmaFixtureProbe,
  type PmaFixtureProbeResult,
  pmaStage,
  type PmaStageOptions,
  type PmaStageResult,
} from './probes/pma';
import {
  canvasModeProbe,
  type CanvasModeProbeResult,
  canvasScaledStageProbe,
  type CanvasScaledStageProbeResult,
} from './probes/canvas';
import {
  skinProbe,
  type SkinProbeResult,
  slotFilterProbe,
  type SlotFilterProbeResult,
  trackModeProbe,
  type TrackModeProbeResult,
  tracksProbe,
  type TracksProbeResult,
} from './probes/tracks';
import {
  alphaAdditiveProbe,
  type AlphaAdditiveProbeResult,
  darkDomPose,
  darkTintProbe,
  type DarkTintProbeResult,
} from './probes/tint';
import { trackFadeProbe, type TrackFadeProbeResult } from './trackFadeProbe';
import { glCreationFallbackProbe, glGrantFallbackProbe, glLossFallbackProbe } from './probes/glFallback';
import { playerBasicsProbe, type PlayerBasicsProbeResult } from './probes/player';
import {
  environmentProbe,
  type EnvironmentProbeResult,
  physicsClockProbe,
  type PhysicsClockProbeResult,
  runtimeScheduledSeekProbe,
  scheduledSeekProbe,
} from './probes/environment';
import {
  type DrawnMatchCombo,
  drawnMatchProbe,
  drawnRulesProbe,
  type DrawnRulesProbeResult,
  multiSetsProbe,
  type MultiSetsProbeFixture,
  setsProbe,
  type SetsProbeResult,
} from './probes/sets';
import { setPhysicsProbe, type SetPhysicsProbeResult } from './setPhysicsProbe';
import { heldClockProbe, type HeldClockProbeResult } from './heldClockProbe';
import { type B5Hashes, setEaseB5Probe, setEaseProbe, type SetEaseProbeResult } from './setEaseProbe';
import { seekSnapshotProbe, type SeekSnapshotProbeResult } from './probes/seekSnapshot';
import { slotIdentityProbe, type SlotIdentityProbeResult } from './probes/slotIdentity';
import {
  posedFrameInputContractProbe,
  type PosedFrameInputContractProbeResult,
  posedFrameTrianglesProbe,
  type PosedFrameTrianglesProbeResult,
} from './probes/posedFrame';

export type {
  RegionEntry,
  UnpackProbeResult,
  PassThroughProbeResult,
  UnpackFailureProbeResult,
  PixelGrid,
  RotatedCutSample,
  RotatedCutProbeResult,
} from './probes/regions';
export type {
  LoaderProbeResult,
  LoaderFailure,
  LoaderFailureProbeResult,
  SharedAssetsProbeResult,
  RegionLoadingProbeResult,
} from './probes/loading';
export type {
  BackingSnapshot,
  BackingProbeResult,
  MeshContractSnapshot,
  MeshSwitchProbeResult,
  MovingMeshClipProbeResult,
  HeldMeshTranslateProbeResult,
  MeshRoundingDeformProbeResult,
  ScaledStageSnapshot,
  SyncResidue,
  HeldRatioCase,
  ScaledStageProbeResult,
} from './probes/mesh';
export type { RegionGeometryProbeResult, AdjustProbeResult, BoneBoundsProbeResult } from './probes/geometry';
export type { PosedFrameTrianglesProbeResult, PosedFrameInputContractProbeResult } from './probes/posedFrame';
export type { SlotIdentityProbeResult } from './probes/slotIdentity';
export type { SeekSnapshotProbeResult } from './probes/seekSnapshot';
export type {
  MultiSetsProbeFixture,
  DrawnMatchCombo,
  DrawnRulesProbeResult,
  SetsProbeResult,
} from './probes/sets';
export type {
  DrawContractOptions,
  DrawContractStageResult,
  DrawBoundsProbeResult,
  SeekContractProbeResult,
  ListenerRemovalProbeResult,
  PublicValuesProbeResult,
} from './probes/drawContract';
export type {
  CanvasCountersProbeResult,
  CanvasPmaStageResult,
  CanvasContractProbeResult,
} from './probes/canvasContract';
export type { EnvironmentProbeResult, PhysicsClockProbeResult } from './probes/environment';
export type { PlayerBasicsProbeResult } from './probes/player';
export type { GlFallbackSample } from './probes/glFallback';
export type { DarkTintProbeResult, AlphaAdditiveProbeResult } from './probes/tint';
export type {
  TrackModeProbeResult,
  SlotFilterProbeResult,
  TracksProbeResult,
  SkinProbeResult,
} from './probes/tracks';
export type {
  CanvasStageSnapshot,
  CanvasScaledStageProbeResult,
  CanvasModeProbeResult,
} from './probes/canvas';
export type {
  GlCycleSample,
  GlSharingSample,
  GlIdempotenceSample,
  GlCanvas2dSample,
  GlReuseSample,
  GlTextureProbeResult,
} from './probes/glTextures';
export type {
  CutTrapReport,
  CutConcurrencySample,
  CutConcurrencyProbeResult,
  CutOrderProbeResult,
  CutFlightFailureProbeResult,
} from './probes/cutConcurrency';
export type {
  ScaledCutEntry,
  ScaledPageSample,
  ScaledPageProbeResult,
  RigidBox,
  HalfResRenderProbeResult,
} from './probes/scaledPages';
export type { CutRule, CutRuleStageOptions, CutRuleStageResult } from './probes/cutRule';
export type {
  ClipCapture,
  ClipElementReport,
  ClipCounters,
  ClipPartMaskProbeResult,
  ClipRigidProbeResult,
  ClipRootStyleContract,
  ClipRootProbeResult,
  ClipCounterStep,
  ClipCountersProbeResult,
  ClipInverseProbeResult,
} from './probes/clipping';
export type {
  PmaControlBand,
  PmaBand,
  PmaFixtureProbeResult,
  PmaCutSample,
  PmaCutProbeResult,
  PmaDerivationProbeResult,
  PmaStageOptions,
  PmaStageResult,
} from './probes/pma';

/**
 * Browser-side test harness (see harness.html).
 *
 * The specs drive the library through `window.rigPlayHarness` instead of
 * reading the demo's stats line, because the loading path — blob URL
 * ownership above all — is not observable from a rendered frame. Each probe
 * returns a plain JSON-serializable result; the assertions live in the specs.
 */

export interface RigPlayHarness {
  physicsScopeNativeAA: typeof physicsScopeNativeAA;
  physicsScopeAB: typeof physicsScopeAB;
  physicsScopeContracts: typeof physicsScopeContracts;
  physicsScopeShow: typeof physicsScopeShow;
  runtimeEventsProbe: typeof runtimeEventsProbe;
  runtimeSeekEventsProbe: typeof runtimeSeekEventsProbe;
  runtimeSkinProbe: typeof runtimeSkinProbe;
  liveAttachmentPropertiesProbe: typeof liveAttachmentPropertiesProbe;
  liveFrameProbe: typeof liveFrameProbe;
  liveDrawMetadataProbe: typeof liveDrawMetadataProbe;
  liveFrameOwnKeysProbe: typeof liveFrameOwnKeysProbe;
  staleDrawMetadataProbe: typeof staleDrawMetadataProbe;
  liveFrameReuseProbe: typeof liveFrameReuseProbe;
  runtimeMetadataProbe: typeof runtimeMetadataProbe;
  runtimePhysicsPolicyProbe: typeof runtimePhysicsPolicyProbe;
  runtimeClipRendererProbe: typeof runtimeClipRendererProbe;
  liveFrameTransitions: typeof liveFrameTransitions;
  liveFrameNullIdentity: typeof liveFrameNullIdentity;
  batchContextInputProbe: typeof batchContextInputProbe;
  batchContextProbe: typeof batchContextProbe;
  step1ControlProbe: typeof step1ControlProbe;
  liveCoreProbe: typeof liveCoreProbe;
  zoomBufferProbe: typeof zoomBufferProbe;
  capIdentityProbe: typeof capIdentityProbe;
  setupMeshLookDiagnosisProbe: typeof setupMeshLookDiagnosisProbe;
  setupMeshLiteralProbe: typeof setupMeshLiteralProbe;
  setupMeshGalleryProbe: typeof setupMeshGalleryProbe;
  setupMeshPlayerProbe: typeof setupMeshPlayerProbe;
  drawContractStage(options: DrawContractOptions): Promise<DrawContractStageResult>;
  drawContractDispose(): void;
  drawBoundsProbe(): Promise<DrawBoundsProbeResult>;
  seekContractProbe(): Promise<SeekContractProbeResult>;
  listenerRemovalProbe(): Promise<ListenerRemovalProbeResult>;
  publicValuesProbe(): Promise<PublicValuesProbeResult>;
  canvasCountersProbe(): Promise<CanvasCountersProbeResult>;
  canvasPmaStage(page: 'straight' | 'pma', backend: 'webgl' | 'canvas2d'): Promise<CanvasPmaStageResult>;
  canvasContractProbe(): Promise<CanvasContractProbeResult>;
  unpackProbe(): Promise<UnpackProbeResult>;
  regionGeometryProbe(): Promise<RegionGeometryProbeResult>;
  passThroughProbe(): Promise<PassThroughProbeResult>;
  rotatedCutProbe(): Promise<RotatedCutProbeResult>;
  unpackFailureProbe(): Promise<UnpackFailureProbeResult>;
  atlasNativeRoundtrip: typeof atlasNativeRoundtrip;
  atlasLoadingProbe(): Promise<{ defaultMode: string; defaultRegions: number; atlasMode: string; urls: number; descriptors: number; minted: number; encodes: number; initialRasters: number; repeatRasters: number; inBandRasters: number; crossedRasters: number; nativeRasters: number; sharedSurvives: boolean }>;
  atlasRigidStage(options: AtlasRigidOptions): Promise<{ regions: number; minted: number; meshBacking: number; nativeChanged: number; nativeGateChanged: number; nativeChannels: number; rigidRasters: number; repeatRasters: number }>;
  loaderProbe(): Promise<LoaderProbeResult>;
  loaderFailureProbe(): Promise<LoaderFailureProbeResult>;
  glTextureProbe(): Promise<GlTextureProbeResult>;
  backingProbe(): Promise<BackingProbeResult>;
  meshSwitchProbe(): Promise<MeshSwitchProbeResult>;
  movingMeshClipProbe(): Promise<MovingMeshClipProbeResult>;
  heldMeshTranslateProbe(options?: { startX?: number; moveX?: number; moveY?: number }): Promise<HeldMeshTranslateProbeResult>;
  meshRoundingDeformProbe(): Promise<MeshRoundingDeformProbeResult>;
  scaledStageProbe(): Promise<ScaledStageProbeResult>;
  sharedAssetsProbe(): Promise<SharedAssetsProbeResult>;
  cutConcurrencyProbe(): Promise<CutConcurrencyProbeResult>;
  cutOrderProbe(): Promise<CutOrderProbeResult>;
  cutFlightFailureProbe(): Promise<CutFlightFailureProbeResult>;
  scaledPageProbe(): Promise<ScaledPageProbeResult>;
  halfResRenderProbe(): Promise<HalfResRenderProbeResult>;
  clipPartMaskProbe(): Promise<ClipPartMaskProbeResult>;
  clipRigidProbe(): Promise<ClipRigidProbeResult>;
  clipRootProbe(): Promise<ClipRootProbeResult>;
  clipCountersProbe(): Promise<ClipCountersProbeResult>;
  clipInverseProbe(): Promise<ClipInverseProbeResult>;
  cutRuleStage(options: CutRuleStageOptions): Promise<CutRuleStageResult>;
  pmaFixtureProbe(): Promise<PmaFixtureProbeResult>;
  pmaCutProbe(): Promise<PmaCutProbeResult>;
  pmaDerivationProbe(): Promise<PmaDerivationProbeResult>;
  pmaStage(options: PmaStageOptions): Promise<PmaStageResult>;
  canvasModeProbe(count: number): Promise<CanvasModeProbeResult>;
  boneBoundsProbe(): Promise<BoneBoundsProbeResult>;
  adjustProbe(): Promise<AdjustProbeResult>;
  canvasScaledStageProbe(): Promise<CanvasScaledStageProbeResult>;
  regionLoadingProbe(): Promise<RegionLoadingProbeResult>;
  skinProbe(): Promise<SkinProbeResult>;
  tracksProbe(): Promise<TracksProbeResult>;
  slotFilterProbe(): Promise<SlotFilterProbeResult>;
  trackModeProbe(): Promise<TrackModeProbeResult>;
  alphaAdditiveProbe(): Promise<AlphaAdditiveProbeResult>;
  trackFadeProbe(): Promise<TrackFadeProbeResult>;
  glCreationFallbackProbe: typeof glCreationFallbackProbe;
  glLossFallbackProbe: typeof glLossFallbackProbe;
  glGrantFallbackProbe: typeof glGrantFallbackProbe;
  playerBasicsProbe(): Promise<PlayerBasicsProbeResult>;
  physicsClockProbe(): Promise<PhysicsClockProbeResult>;
  environmentProbe(): Promise<EnvironmentProbeResult>;
  scheduledSeekProbe(rig: 'cloth' | 'held', tracks: boolean): ReturnType<typeof scheduledSeekProbe>;
  runtimeScheduledSeekProbe(): ReturnType<typeof runtimeScheduledSeekProbe>;
  darkTintProbe(): Promise<DarkTintProbeResult>;
  darkDomPose(time: number): Promise<number>;
  setsProbe(): Promise<SetsProbeResult>;
  multiSetsProbe(): Promise<MultiSetsProbeFixture[]>;
  drawnMatchProbe(rig: string, combos: Array<{ sets: string[]; still: string }>): Promise<DrawnMatchCombo[]>;
  drawnRulesProbe(): Promise<DrawnRulesProbeResult>;
  setPhysicsProbe(): Promise<SetPhysicsProbeResult>;
  heldClockProbe(): Promise<HeldClockProbeResult>;
  setEaseProbe(): Promise<SetEaseProbeResult>;
  setEaseB5Probe(): Promise<B5Hashes>;
  seekSnapshotProbe(): Promise<SeekSnapshotProbeResult>;
  slotIdentityProbe(): Promise<SlotIdentityProbeResult>;
  posedFrameTrianglesProbe(): Promise<PosedFrameTrianglesProbeResult>;
  posedFrameInputContractProbe(): Promise<PosedFrameInputContractProbeResult>;
}

declare global {
  interface Window {
    rigPlayHarness: RigPlayHarness;
  }
}

window.rigPlayHarness = {
  atlasNativeRoundtrip,
  atlasLoadingProbe,
  atlasRigidStage,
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
  drawContractStage,
  drawContractDispose,
  drawBoundsProbe,
  seekContractProbe,
  listenerRemovalProbe,
  publicValuesProbe,
  canvasCountersProbe,
  canvasPmaStage,
  canvasContractProbe,
  physicsScopeNativeAA, physicsScopeAB, physicsScopeContracts, physicsScopeShow,
  environmentProbe,
  scheduledSeekProbe,
  runtimeScheduledSeekProbe,
  physicsClockProbe,
  playerBasicsProbe,
  darkTintProbe,
  darkDomPose,
  glCreationFallbackProbe,
  glLossFallbackProbe,
  glGrantFallbackProbe,
  alphaAdditiveProbe,
  trackModeProbe,
  trackFadeProbe,
  slotFilterProbe,
  tracksProbe,
  regionLoadingProbe,
  skinProbe,
  canvasScaledStageProbe,
  adjustProbe,
  boneBoundsProbe,
  canvasModeProbe,
  unpackProbe,
  regionGeometryProbe,
  passThroughProbe,
  rotatedCutProbe,
  unpackFailureProbe,
  loaderProbe,
  loaderFailureProbe,
  glTextureProbe,
  backingProbe,
  meshSwitchProbe,
  movingMeshClipProbe,
  heldMeshTranslateProbe,
  meshRoundingDeformProbe,
  scaledStageProbe,
  sharedAssetsProbe,
  cutConcurrencyProbe,
  cutOrderProbe,
  cutFlightFailureProbe,
  scaledPageProbe,
  halfResRenderProbe,
  clipPartMaskProbe,
  clipRigidProbe,
  clipRootProbe,
  clipCountersProbe,
  clipInverseProbe,
  cutRuleStage,
  pmaFixtureProbe,
  pmaCutProbe,
  pmaDerivationProbe,
  pmaStage,
  setsProbe,
  multiSetsProbe,
  drawnMatchProbe,
  drawnRulesProbe,
  setPhysicsProbe,
  heldClockProbe,
  setEaseProbe,
  setEaseB5Probe,
  seekSnapshotProbe,
  slotIdentityProbe,
  posedFrameTrianglesProbe,
  posedFrameInputContractProbe,
};
