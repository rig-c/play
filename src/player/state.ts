import type { CompiledDocument, LiveTrack, LiveTracks, LocalAdjust as CoreLocalAdjust, PhysicsParameterRead, RawPose, TrackEntryView } from '@rig-c/core/core';
import type { RuntimeModel } from '@rig-c/core/runtime';
import type { LiveFrame, RuntimeFrames } from '../liveFrame.js';
import type { CanvasRenderer } from '../CanvasRenderer.js';
import type { DomRenderer } from '../DomRenderer.js';
import type { ReadDocument, RigSet } from '../loadModel.js';
import type { FrameSource, PosedFrame } from '../posedFrame.js';
import type { SeekCache } from './seek.js';
import type { SetEase } from './sets.js';

export type { PhysicsParameterRead };
export type PhysicsParameterPatch = Parameters<LiveTrack['setPhysicsParameters']>[1];
export type RigEnvironment = LiveTrack['environment'];
export type RigEnvironmentSchedule = (replayTime: number) => RigEnvironment;
export type PlayOptions = { loop?: boolean; track?: number; mix?: number; alpha?: number; additive?: boolean };
export type QueueOptions = PlayOptions & { delay?: number };
export type SetActivationOptions = { physics?: 'carry' | 'reset'; ease?: number };
type BoneAdjust = CoreLocalAdjust;
export type PhysicsMotionScope = { bone: string } | { subtree: string } | { constraints: readonly string[] };
export type PhysicsMotion =
  | { translation: { x: number; y: number } }
  | { rotation: { degrees: number; pivot: readonly [number, number] } };
export interface RigEvent {
  name: string;
  time: number;
  int: number;
  float: number;
  string: string | null;
  track?: number;
}
export interface RigComplete {
  animation: string;
  track: number;
}
export interface TrackEntry {
  animation: string | null;
  loop: boolean;
  trackTime: number;
  animationTime: number;
  duration: number;
  alpha: number;
  additive: boolean;
}
export type SlotFilter = readonly string[] | ((slot: string) => boolean);
export type SlotIdentityReason = 'hidden' | 'no-attachment' | 'timeline-null' | 'set-hide';
export interface SlotIdentity {
  readonly slot: string;
  readonly z: number;
  readonly attachment: string | null;
  readonly skin: string | null;
  readonly reason: SlotIdentityReason | null;
}
export interface SlotIdentitySnapshot {
  readonly generation: number;
  readonly set: string | null;
  readonly sets: readonly string[];
  readonly skin: string | null;
  readonly slots: readonly SlotIdentity[];
}

// Only members used by the extracted operations. The facade checks this view.
export interface PlayerState {
  readonly renderer: DomRenderer | CanvasRenderer;
  timeScale: number;
  color: [number, number, number, number];
  view: CompiledDocument;
  source: FrameSource;
  readonly read: ReadDocument;
  skinName: string | undefined;
  readonly seekStep: number;
  env: RigEnvironment | null;
  track: LiveTrack | null;
  tracks: LiveTracks | null;
  animation: string | null;
  loop: boolean;
  trackCount: number;
  readonly trackMode: boolean;
  beyondBase: boolean;
  paused: boolean;
  holding: boolean;
  heldClockStep: number | null;
  heldPlant: 'advance' | 'freeze' | 'reset' | null;
  readonly clockHook: (dt: number) => number;
  pose: RawPose | null;
  rawPose: RawPose | null;
  setup: RawPose | null;
  seekCache: SeekCache | null;
  poseGeneration: number;
  runtimeModel: RuntimeModel | null;
  runtimeFrames: RuntimeFrames | null;
  runtimeReadback: RawPose | null;
  runtimeCompletionClock: { trackTime: number };
  poserLabel: string;
  readonly oracleOnly: boolean;
  readonly liveChecks: boolean;
  liveDisposed: boolean;
  cachedIdentity: SlotIdentitySnapshot | null;
  cachedIdentityGen: number;
  readonly setList: readonly RigSet[];
  readonly setsByName: ReadonlyMap<string, RigSet>;
  activeList: readonly RigSet[];
  activeSet: RigSet | null;
  readonly touchedSets: Map<string, ReadonlySet<string>>;
  drawnPose: ReadonlyMap<string, number> | null;
  easing: SetEase | null;
  lastStep: number;
  easePlant: 'swap-at-0' | 'overshoot' | null;
  adjustFn: BoneAdjust | null;
  readonly physicsPatches: Map<string, PhysicsParameterPatch>;
  heldParameters: ReadonlyMap<string, PhysicsParameterRead> | null;
  slotFilter: SlotFilter | null;
  draws: (slot: string) => boolean;
  readonly adjustHook: CoreLocalAdjust;
  adjustLocals(locals: Parameters<CoreLocalAdjust>[0], ctx: Parameters<CoreLocalAdjust>[1], easing: SetEase | null): void;
  applyEase(easing: SetEase, locals: Parameters<CoreLocalAdjust>[0]): void;
  readonly listeners: { event: Set<(event: RigEvent) => void>; complete: Set<(event: RigComplete) => void> };
  readonly set: string | null;
  readonly time: number;
  entry(track?: number): TrackEntry | null;
  compose(): LiveTracks;
  setRawPose(raw: RawPose, set?: RigSet | null): void;
  requirePhysicsTrack(operation: string, name: string): LiveTrack | LiveTracks;
  readParameters(live: LiveTrack | LiveTracks): ReadonlyMap<string, PhysicsParameterRead>;
  applyPhysicsParameters(live: LiveTrack | LiveTracks): void;
  initializeSingle(live: LiveTrack): RawPose;
  heldStep(step: number): void;
  seek(time: number, environmentAt?: RigEnvironmentSchedule): void;
  seekWithEnvironment(time: number, environmentAt: RigEnvironmentSchedule): void;
  clearSeekCache(): void;
  ensureSeekCache(): SeekCache | null;
  openReplay(adjust?: CoreLocalAdjust): { stepper: LiveTrack | LiveTracks; firstPose: RawPose };
  reopen(): void;
  stepper(): LiveTrack | LiveTracks | null;
  applyEnvironment(live: LiveTrack | LiveTracks): void;
  stepTo(time: number): void;
  replaySteps(stepper: LiveTrack | LiveTracks, time: number, step: (dt: number) => void): void;
  readonly activeSets: readonly string[];
  namedSet(name: string): RigSet;
  reposeDrawn(): void;
  drawnSetup(): RawPose;
  touched(set: RigSet): ReadonlySet<string>;
  handOverPhysics(changed: ReadonlySet<string>, mode: 'carry' | 'reset'): void;
  shownSet(): RigSet | null;
  easedLocal(easing: SetEase, from: number | null, to: number | null, clip: number): number;
  startEase(duration: number, shownBefore: RigSet | null, drawn: Readonly<Record<string, number>> | undefined, physics: 'carry' | 'reset' | undefined): boolean;
  swapsNow(u: number, next: number): boolean;
  advanceEase(easing: SetEase, step: number): void;
  activate(sets: readonly RigSet[], physics?: 'carry' | 'reset', ease?: number): void;
  posed(): RawPose;
  selectRuntime(): void;
  tryRuntimePlay(name: string, loop: boolean): boolean;
  repose(): void;
  applyRuntimeTime(): void;
  oracle(reason: string): void;
  checkedFrame(frame: LiveFrame): LiveFrame;
  posedFrame(slots?: SlotFilter | null): PosedFrame;
  slotIdentity(): SlotIdentitySnapshot;
  isSlotKeyedNullByTimeline(slotName: string, animationTime: number): boolean;
  dispatchSingle(pose: RawPose, before: number, track: LiveTrack): void;
  dispatch(pose: RawPose, before: ReadonlyArray<TrackEntryView | null>, tracks: LiveTracks): void;
}
