import type { RuntimeHarness } from './runtime';
import type { AssetsHarness } from './assets';
import type { RenderingHarness } from './rendering';
import type { PlaybackHarness } from './playback';

export type { AtlasRigidOptions } from '../probes/atlas';
export type {
  RegionEntry,
  UnpackProbeResult,
  PassThroughProbeResult,
  UnpackFailureProbeResult,
  PixelGrid,
  RotatedCutSample,
  RotatedCutProbeResult,
} from '../probes/regions';
export type {
  LoaderProbeResult,
  LoaderFailure,
  LoaderFailureProbeResult,
  SharedAssetsProbeResult,
  RegionLoadingProbeResult,
} from '../probes/loading';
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
} from '../probes/mesh';
export type { RegionGeometryProbeResult, AdjustProbeResult, BoneBoundsProbeResult } from '../probes/geometry';
export type { PosedFrameTrianglesProbeResult, PosedFrameInputContractProbeResult } from '../probes/posedFrame';
export type { SlotIdentityProbeResult } from '../probes/slotIdentity';
export type { SeekSnapshotProbeResult } from '../probes/seekSnapshot';
export type {
  MultiSetsProbeFixture,
  DrawnMatchCombo,
  DrawnRulesProbeResult,
  SetsProbeResult,
} from '../probes/sets';
export type {
  DrawContractOptions,
  DrawContractStageResult,
  DrawBoundsProbeResult,
  SeekContractProbeResult,
  ListenerRemovalProbeResult,
  PublicValuesProbeResult,
} from '../probes/drawContract';
export type {
  CanvasCountersProbeResult,
  CanvasPmaStageResult,
  CanvasContractProbeResult,
} from '../probes/canvasContract';
export type { EnvironmentProbeResult, PhysicsClockProbeResult } from '../probes/environment';
export type { PlayerBasicsProbeResult } from '../probes/player';
export type { GlFallbackSample } from '../probes/glFallback';
export type { DarkTintProbeResult, AlphaAdditiveProbeResult } from '../probes/tint';
export type {
  TrackModeProbeResult,
  SlotFilterProbeResult,
  TracksProbeResult,
  SkinProbeResult,
} from '../probes/tracks';
export type {
  CanvasStageSnapshot,
  CanvasScaledStageProbeResult,
  CanvasModeProbeResult,
} from '../probes/canvas';
export type {
  GlCycleSample,
  GlSharingSample,
  GlIdempotenceSample,
  GlCanvas2dSample,
  GlReuseSample,
  GlTextureProbeResult,
} from '../probes/glTextures';
export type {
  CutTrapReport,
  CutConcurrencySample,
  CutConcurrencyProbeResult,
  CutOrderProbeResult,
  CutFlightFailureProbeResult,
} from '../probes/cutConcurrency';
export type {
  ScaledCutEntry,
  ScaledPageSample,
  ScaledPageProbeResult,
  RigidBox,
  HalfResRenderProbeResult,
} from '../probes/scaledPages';
export type { CutRule, CutRuleStageOptions, CutRuleStageResult } from '../probes/cutRule';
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
} from '../probes/clipping';
export type {
  PmaControlBand,
  PmaBand,
  PmaFixtureProbeResult,
  PmaCutSample,
  PmaCutProbeResult,
  PmaDerivationProbeResult,
  PmaStageOptions,
  PmaStageResult,
} from '../probes/pma';

export type RigPlayHarness = RuntimeHarness & AssetsHarness & RenderingHarness & PlaybackHarness;
