import { type CompiledDocument, type LiveTrack, type LiveTracks, type LocalAdjust as CoreLocalAdjust, physicsClockStep, poseRawSetup, type RawPose, type TrackEntryView, underNoSkin, underSkin } from '@rig-c/core/core';
import type { RuntimeModel } from '@rig-c/core/runtime';
import { checkedLiveFrame, RuntimeFrames, type LiveFrame } from './liveFrame.js';
import { CanvasRenderer } from './CanvasRenderer.js';
import { DomRenderer, type MeshBackend } from './DomRenderer.js';
import type { ModelAssets, ReadDocument, RigSet } from './loadModel.js';
import { type FrameSource, frameOf, frameSource, type PosedFrame } from './posedFrame.js';
import { boneWorld, frameBounds } from './player/geometry.js';
import { transferPhysics } from './player/physics.js';
import { createRenderer } from './player/renderer.js';
import { replaySteps, type SeekCache } from './player/seek.js';
import { applyEasedLocals, easeRotation, poseWithDrawnLocals, type SetEase } from './player/sets.js';
import { selectSlots, timelineClearsSlot } from './player/slots.js';
import { currentEntry } from './player/tracks.js';
import * as playback from './player/playback.js';
import * as physics from './player/motion.js';
import * as replay from './player/replay.js';
import * as frames from './player/frames.js';
import * as posing from './player/posing.js';
import * as activation from './player/activation.js';
import type { PlayerState } from './player/state.js';

// A live view, never a copy: callbacks can re-enter the player mid-step.
// Check every internal key in both directions before bridging private visibility.
type StateFields = Pick<RigPlayer, keyof RigPlayer & keyof PlayerState> & {
  view: RigPlayer['view']; source: RigPlayer['source']; read: RigPlayer['read']; skinName: RigPlayer['skinName'];
  seekStep: RigPlayer['seekStep']; env: RigPlayer['env']; track: RigPlayer['track']; tracks: RigPlayer['tracks'];
  animation: RigPlayer['animation']; loop: RigPlayer['loop']; trackCount: RigPlayer['trackCount']; trackMode: RigPlayer['trackMode'];
  beyondBase: RigPlayer['beyondBase']; paused: RigPlayer['paused']; holding: RigPlayer['holding']; heldClockStep: RigPlayer['heldClockStep'];
  heldPlant: RigPlayer['heldPlant']; clockHook: RigPlayer['clockHook']; pose: RigPlayer['pose']; rawPose: RigPlayer['rawPose'];
  setup: RigPlayer['setup']; seekCache: RigPlayer['seekCache']; poseGeneration: RigPlayer['poseGeneration'];
  runtimeModel: RigPlayer['runtimeModel']; runtimeFrames: RigPlayer['runtimeFrames']; runtimeReadback: RigPlayer['runtimeReadback'];
  runtimeCompletionClock: RigPlayer['runtimeCompletionClock']; poserLabel: RigPlayer['poserLabel']; oracleOnly: RigPlayer['oracleOnly'];
  liveChecks: RigPlayer['liveChecks']; liveDisposed: RigPlayer['liveDisposed']; cachedIdentity: RigPlayer['cachedIdentity'];
  cachedIdentityGen: RigPlayer['cachedIdentityGen']; setList: RigPlayer['setList']; setsByName: RigPlayer['setsByName'];
  activeList: RigPlayer['activeList']; activeSet: RigPlayer['activeSet']; touchedSets: RigPlayer['touchedSets'];
  drawnPose: RigPlayer['drawnPose']; easing: RigPlayer['easing']; lastStep: RigPlayer['lastStep']; easePlant: RigPlayer['easePlant'];
  adjustFn: RigPlayer['adjustFn']; physicsPatches: RigPlayer['physicsPatches']; heldParameters: RigPlayer['heldParameters'];
  slotFilter: RigPlayer['slotFilter']; draws: RigPlayer['draws']; adjustHook: RigPlayer['adjustHook']; adjustLocals: RigPlayer['adjustLocals'];
  listeners: RigPlayer['listeners']; compose: RigPlayer['compose']; setRawPose: RigPlayer['setRawPose'];
  requirePhysicsTrack: RigPlayer['requirePhysicsTrack']; readParameters: RigPlayer['readParameters'];
  applyPhysicsParameters: RigPlayer['applyPhysicsParameters']; initializeSingle: RigPlayer['initializeSingle']; heldStep: RigPlayer['heldStep'];
  seekWithEnvironment: RigPlayer['seekWithEnvironment']; clearSeekCache: RigPlayer['clearSeekCache'];
  ensureSeekCache: RigPlayer['ensureSeekCache']; openReplay: RigPlayer['openReplay']; reopen: RigPlayer['reopen'];
  stepper: RigPlayer['stepper']; applyEnvironment: RigPlayer['applyEnvironment']; stepTo: RigPlayer['stepTo'];
  replaySteps: RigPlayer['replaySteps']; namedSet: RigPlayer['namedSet']; reposeDrawn: RigPlayer['reposeDrawn'];
  drawnSetup: RigPlayer['drawnSetup']; touched: RigPlayer['touched']; handOverPhysics: RigPlayer['handOverPhysics'];
  shownSet: RigPlayer['shownSet']; easedLocal: RigPlayer['easedLocal']; startEase: RigPlayer['startEase']; swapsNow: RigPlayer['swapsNow'];
  advanceEase: RigPlayer['advanceEase']; activate: RigPlayer['activate']; posed: RigPlayer['posed']; selectRuntime: RigPlayer['selectRuntime'];
  tryRuntimePlay: RigPlayer['tryRuntimePlay']; applyRuntimeTime: RigPlayer['applyRuntimeTime']; oracle: RigPlayer['oracle'];
  checkedFrame: RigPlayer['checkedFrame']; isSlotKeyedNullByTimeline: RigPlayer['isSlotKeyedNullByTimeline'];
  dispatchSingle: RigPlayer['dispatchSingle']; dispatch: RigPlayer['dispatch'];
};
function state(player: PlayerState extends StateFields ? RigPlayer : never): PlayerState {
  return player as unknown as StateFields;
}

/**
 * Plays a rig built by `rigc build` on a DOM root.
 *
 * The player owns the track and the renderer: `play` opens an animation on a
 * live track (`openTrack` from `rig-c/core`), each `frame(dt)` steps it by
 * `dt × timeScale`, turns the pose into a `PosedFrame` and hands that to its
 * renderer — a `DomRenderer` (`mode: 'dom'`, the default) or a
 * `CanvasRenderer` (`mode: 'canvas'`). Everything the pose holds is computed by
 * the core from the compiled model document; this class schedules and draws.
 */

/**
 * How a player draws: `'dom'` — elements, the rigid tier as `<img>` and the
 * mesh tier on per-part canvases (`DomRenderer`); `'canvas'` — the whole frame
 * into one `<canvas>` through the shared WebGL context (`CanvasRenderer`).
 */
export type RenderMode = 'dom' | 'canvas';

export interface RigPlayerOptions {
  /** Auto selects covered runtime features; oracle is the comparison/control path. */
  poser?: 'auto' | 'oracle';
  /** Development stale/read-only lease checks; defaults to the development build setting. */
  liveFrameChecks?: boolean;
  /**
   * The skin to pose under. Absent is the runtime's "no skin set" — a fresh
   * skeleton whose `setSkin` was never called (`underNoSkin`): no skin's bones
   * or constraints applied, every slot resolved through the default skin.
   */
  skin?: string;
  /** The per-pose adjustment of bone locals (`player.adjust`), set from the first pose. */
  adjust?: BoneAdjust | null;
  /** Which slots this player draws (`player.slots`); every slot when absent. */
  slots?: SlotFilter | null;
  /** How the player draws (see `RenderMode`). Default `'dom'`. Can be changed later through `mode`. */
  mode?: RenderMode;
  /** The mesh tier's rasterizer (see `DomRenderer.meshBackend`) — the DOM mode only. */
  meshBackend?: MeshBackend;
  /**
   * The step `seek` walks the track forward with, in seconds. A seek is
   * "reopen, then step to the time", never a jump: a physics rig has history,
   * and the pose at a time depends on the steps taken to reach it.
   */
  seekStep?: number;
  /**
   * Stand the player on rig-c's live tracks from the first `play`, so the
   * first composing call — a mix, another track, a queue, a clear — never
   * replays. Without it a plain `play` runs on the single live track, and the
   * first composing call carries it over by replaying the time played in
   * `seekStep` increments (there is no hand-over of a live track's physics
   * state in the core), which on a stage that idled a while is one long
   * frame. Pick the single track for a rig whose animations key what the
   * tracks do not mix (constraints, sequences, the draw order, a path's
   * deform); pick the tracks for layering.
   */
  tracks?: boolean;
}

/** What `on('event', …)` hands a listener: one event key the step crossed. */
/**
 * The world a rig's physics answers (`RigPlayer.environment`): spine-core's
 * skeleton-level wind and gravity, x to the right and y down.
 */
export interface RigEnvironment {
  readonly wind: readonly [number, number];
  readonly gravity: readonly [number, number];
}

/** Wind and gravity for a seek step, sampled at its starting track time in seconds. */
export type RigEnvironmentSchedule = (replayTime: number) => RigEnvironment;

/** Select constraint owners by exact bone, inclusive subtree, or exact physics names. */
export type PhysicsMotionScope = { bone: string } | { subtree: string } | { constraints: readonly string[] };
/** Additional apparent movement in skeleton world units (Y up), or XY roll in degrees CCW. */
export type PhysicsMotion =
  | { translation: { x: number; y: number } }
  | { rotation: { degrees: number; pivot: readonly [number, number] } };

export interface RigEvent {
  name: string;
  /** The key's time in the animation. */
  time: number;
  int: number;
  float: number;
  string: string | null;
  /**
   * The track whose current entry fired it. The core's pose lists a step's
   * events in track order without naming the track, so the player attributes
   * them by counting what each track's current entry fires over the step;
   * when that count does not match the pose (an entry replaced inside the
   * step), the step's events carry no track rather than a guessed one.
   */
  track?: number;
}

/** What `on('complete', …)` hands a listener: the entry that completed, and its track. */
export interface RigComplete {
  animation: string;
  track: number;
}

/** How `play` starts an entry, and `queue` queues one. */
export interface PlayOptions {
  /** Loop; true by default. */
  loop?: boolean;
  /** The track; 0 by default. A base on 0, a layer over it on 1, a one-shot on 2. */
  track?: number;
  /** Seconds the entry this one replaces mixes out over; 0 (the default) cuts. */
  mix?: number;
  /**
   * The entry's weight, from 0 to 1 (1 by default), multiplied into every
   * timeline it applies — the same clip at 0.6 and at 0.85. Change it while
   * the entry plays with `setAlpha`. It does not touch events (fired at any
   * alpha, 0 included) or attachments (kept at any alpha).
   */
  alpha?: number;
  /**
   * The entry adds its keyed bone and deform values to what the tracks below
   * posed, rather than replacing them — a layer keying the same bone channels
   * as the base without covering its motion (false by default). Fixed when the
   * entry is set or queued. A rotation is added as it stands, with no
   * shortest-angle wrap; mixing out, an additive entry fades with its alpha
   * and is never held.
   */
  additive?: boolean;
}

export interface QueueOptions extends PlayOptions {
  /**
   * At or below 0 (the default 0): the entry starts when the one before it
   * completes, less this entry's `mix` — a one-shot then mixes into the next
   * over its last `mix` seconds. Above 0: that many seconds after the entry
   * before it starts.
   */
  delay?: number;
}

/** A track's current entry as the player reads it (`entry(track)`). */
export interface TrackEntry {
  /** What it plays; null for the empty animation a `clear` left. */
  animation: string | null;
  loop: boolean;
  /** The entry's own track time, from its start. */
  trackTime: number;
  /** The animation time it applies at now: the track time wrapped, or held at the duration. */
  animationTime: number;
  duration: number;
  /** The entry's weight as it stands (`PlayOptions.alpha`, `setAlpha`). */
  alpha: number;
  /** Whether the entry adds (`PlayOptions.additive`). */
  additive: boolean;
}

type Listener<T> = (payload: T) => void;

/**
 * One rig on one root.
 *
 * ```ts
 * const player = new RigPlayer(root, assets);
 * player.play('walk');
 * requestAnimationFrame(function tick(now) { player.frame(dt); requestAnimationFrame(tick); });
 * ```
 */
/**
 * One bone's local values at a pose, read and written in place: the seven
 * channels the runtime's bone has, in its units (degrees, world-unit
 * translation, scale factors, shear in degrees). What `BoneAdjust` receives
 * through `AdjustableBones.bone`.
 */
export interface BoneLocals {
  rotation: number;
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
  shearX: number;
  shearY: number;
}

/** The bones of one pose, by name, as a `BoneAdjust` sees them. */
export interface AdjustableBones {
  /** The document's bones, in its order. */
  readonly names: readonly string[];
  /** One bone's locals, read and written in place; a name the document has no bone for is refused by name. */
  bone(name: string): BoneLocals;
}

/** The evaluation identity supplied by the core, independent of the displayed player clock. */
export interface BoneAdjustContext {
  /** Current track-0 entry's unwrapped seconds; null when there is no entry. */
  readonly trackTime: number | null;
  /** Current entry's animation; null also for an explicit empty entry (whose time is numeric). */
  readonly animation: string | null;
  /** Running sum of core steps in seconds, independent of the physics clock. */
  readonly globalTime: number;
}

/**
 * A caller's adjustment of a pose's bone locals — a breath's scale, a look's
 * rotation, a mouth's `scaleY` — called once per pose after the animation's
 * timelines and before the world transforms, constraints and physics (the
 * core's `openTrack({ adjust })`, held to the Spine runtime at tolerance 0
 * by rig-c). **A write lasts one pose**: the core poses every step from the
 * setup pose, so a value the caller wants held is written again each pose,
 * and nothing compounds. A non-finite value, an unknown bone, or an error the
 * function throws refuses that step in the core's words.
 */
export type BoneAdjust = (bones: AdjustableBones, ctx: BoneAdjustContext) => void;

/** Runtime scalar responses; the core performs no unit conversion or clamping. */
export interface PhysicsParameters {
  readonly strength: number;
  readonly damping: number;
  readonly inertia: number;
  readonly wind: number;
  readonly gravity: number;
  readonly mix: number;
}

/** Omitted fields retain their pending override. */
export type PhysicsParameterPatch = Partial<PhysicsParameters>;

/** Detached pending patch and last active evaluation (null until evaluated). */
export interface PhysicsParameterRead {
  readonly override: PhysicsParameterPatch | null;
  readonly effective: PhysicsParameters | null;
}

/**
 * Where a bone is in the pose the player holds — world units, Y up, the
 * numbers `rig-c/core` posed (`RawBone`): the world matrix `a b c d`, the
 * world position, the world rotation of each axis in degrees and the world
 * scale of each, and whether the bone is active under the player's skin.
 */
export interface BoneWorld {
  name: string;
  active: boolean;
  x: number;
  y: number;
  a: number;
  b: number;
  c: number;
  d: number;
  rotationX: number;
  rotationY: number;
  scaleX: number;
  scaleY: number;
}

/**
 * Which slots a player draws: an allow list of slot names, or a predicate
 * over the name. The pose is the whole rig's whatever the filter — bones,
 * constraints, physics, `bone()` and `adjust` are untouched — and only the
 * draw is filtered. A clipping slot the filter leaves out does not clip.
 */
export type SlotFilter = readonly string[] | ((slot: string) => boolean);

/**
 * What a set call (`setSet`, `setSets`, `addSet`, `removeSet`) does with the
 * physics hung under the bones the switch re-poses (#173). Only a switch that
 * changes a set's `drawn` re-poses bones, so only then does it apply.
 *
 * - absent: nothing — the constraints read the jump as motion, as before.
 * - `'carry'`: each affected constraint's state is moved by the rigid turn its
 *   deepest re-posed ancestor makes, so the chain keeps its pose relative to
 *   the bone and does not snap.
 * - `'reset'`: each affected constraint starts again at the new pose, as a
 *   physics `reset` key restarts it.
 */
export interface SetActivationOptions {
  physics?: 'carry' | 'reset';
  /**
   * Seconds over which the switch eases the bones it re-poses (#174), instead
   * of snapping them: each covered bone whose drawn rotation this call adds,
   * removes or changes turns from the local it shows to its new one (the
   * drawn local, or the clip's value when its set goes) along the shorter
   * way, by smoothstep(elapsed / ease), and the attachments swap on the frame
   * nearest the middle. A finite number at or above 0; `0` or absent is the
   * instant switch. See `setSets`.
   */
  ease?: number;
}

/** A box in world units, Y up: `y` is the bottom edge. */
export interface PoseBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Why a slot in `SlotIdentitySnapshot.slots` is not drawn (`reason !== null`),
 * or `null` when it is drawn in `posedFrame().order`:
 * - `'set-hide'`: hidden by an active attachment set (`set.hides` or a
 *   `<base>_still` companion of a slot an active set covers or hides).
 * - `'timeline-null'`: an attachment timeline (or slider attachment timeline)
 *   keyed the slot to `null` at the current time.
 * - `'no-attachment'`: the slot has no drawable attachment at this pose
 *   (its setup placeholder is `null` with no timeline/set override, its
 *   placeholder is absent from the active and default skins, or its attachment
 *   is non-visual such as a clipping polygon, bounding box, or path).
 * - `'hidden'`: excluded from rendering by the player's `slots` filter or
 *   because its bone is inactive under the active skin.
 */
export type SlotIdentityReason = 'hidden' | 'no-attachment' | 'timeline-null' | 'set-hide';

/** One slot's resolved identity at `z` in the posed draw order (`SlotIdentitySnapshot.slots`). */
export interface SlotIdentity {
  /** The slot's name in `skeleton.model.json`. */
  readonly slot: string;
  /** Index (`0 .. slots.length - 1`) in the posed draw order. */
  readonly z: number;
  /** Resolved attachment key (`string`) when drawn, or `null` when not drawn. */
  readonly attachment: string | null;
  /** Owning skin name (`'default'`, named skin, etc.) for `attachment`, or `null` when `attachment === null`. */
  readonly skin: string | null;
  /** `null` when drawn in `posedFrame().order`; otherwise why the slot is not drawn. */
  readonly reason: SlotIdentityReason | null;
}

/**
 * Read-only slot identity snapshot coherent with the player's current pose
 * and `posedFrame()` (#144).
 */
export interface SlotIdentitySnapshot {
  /** Monotonic pose generation counter matching `player.generation` and `player.posedFrame().generation`. */
  readonly generation: number;
  /** The one active attachment set (`player.set`), or `null` when none or several are active. */
  readonly set: string | null;
  /** Every active attachment set (`player.activeSets`), in `sets.json` declaration order. */
  readonly sets: readonly string[];
  /** Currently active skin (`player.skin ?? null`), or `null` when only `'default'` is active. */
  readonly skin: string | null;
  /** Every slot of the skeleton in the posed draw order (`z = 0 .. slots.length - 1`), hidden/null ones included. */
  readonly slots: readonly SlotIdentity[];
}

export class RigPlayer {
  /**
   * The renderer this player draws through — its knobs and counters are the
   * caller's to read and set. A `DomRenderer` in the DOM mode, a
   * `CanvasRenderer` in the canvas mode; a new object after `mode` changes.
   */
  get renderer(): DomRenderer | CanvasRenderer { return this.active; }
  /** Multiplies every step. 0 holds the pose (nothing is re-posed); negative is refused by the track. */
  timeScale = 1;
  /** The player's whole-rig colour, r g b a — multiplied into every slot's tint. Not a document value. */
  color: [number, number, number, number] = [1, 1, 1, 1];
  private active: DomRenderer | CanvasRenderer;
  private readonly root: HTMLElement;
  private readonly assets: ModelAssets;
  private readonly meshBackend: MeshBackend | undefined;
  private view: CompiledDocument;
  private source: FrameSource;
  private readonly read: ReadDocument;
  private skinName: string | undefined;
  private readonly seekStep: number;
  /** The environment the page set, or null for the runtime's start values (`environment`). */
  private env: RigEnvironment | null = null;
  /**
   * The single live track (`openTrack`): what a plain `play` on track 0 runs
   * on, as every 1.x player did — one animation, every construct the core
   * poses, `seek` and a skin change by reopening. Null once the player is
   * composed.
   */
  private track: LiveTrack | null = null;
  /**
   * The live tracks (`openTracks`): opened by the first composing call — a
   * `play` with a mix or on another track, a `queue`, a `clear` — from the
   * single track's animation stepped to its time. The mixing is the Spine
   * runtime's, which does not mix a constraint, sequence, draw-order or
   * path-deform timeline, so such an animation is refused here and plays on
   * the single track only.
   */
  private tracks: LiveTracks | null = null;
  /** Track 0's animation and loop as `play` last set them — what `seek` and a skin change reopen. */
  private animation: string | null = null;
  private loop = true;
  /** One past the highest track touched — how many `current(track)` reads a step takes. */
  private trackCount = 0;
  /** `RigPlayerOptions.tracks`: every play opens the live tracks, never the single track. */
  private readonly trackMode: boolean;
  /** Set once anything beyond a plain play on track 0 happened: a mix, another track, a queue, a clear. `seek` and `skin` then cannot replay and refuse. */
  private beyondBase = false;
  private paused = false;
  /** `hold(true)`: `advance` moves the physics clock and re-poses at the same track time (#248). */
  private holding = false;
  /** Set only while a held step is in flight: the step the physics clock moves by in place of the track's zero step. */
  private heldClockStep: number | null = null;
  /** Test-only (#248's planted controls): the held step as a plain advance, as nothing, or a release that replays the time as `seek` does. Not API. */
  private heldPlant: 'advance' | 'freeze' | 'reset' | null = null;
  /** Handed to every track the player opens as its physics clock: rig-c's render clock of the step, or of the held step while one is in flight. */
  private readonly clockHook = (dt: number): number => physicsClockStep(this.heldClockStep ?? dt);
  private pose: RawPose | null = null;
  /** The un-overridden pose from the track/tracks (or setup pose when `setSet` is called before `play`). */
  private rawPose: RawPose | null = null;
  private setup: RawPose | null = null;
  private seekCache: SeekCache | null = null;
  private poseGeneration = 0;
  private runtimeModel: RuntimeModel | null = null;
  private runtimeFrames: RuntimeFrames | null = null;
  private runtimeReadback: RawPose | null = null;
  private runtimeCompletionClock = { trackTime: 0 };
  private poserLabel = 'oracle: not selected';
  private readonly oracleOnly: boolean;
  private readonly liveChecks: boolean;
  private liveDisposed = false;
  private cachedIdentity: SlotIdentitySnapshot | null = null;
  private cachedIdentityGen = -1;
  private readonly setList: readonly RigSet[];
  private readonly setsByName: ReadonlyMap<string, RigSet>;
  /** The active sets in declaration order (#168); `activeSet` is their composition. */
  private activeList: readonly RigSet[] = [];
  private activeSet: RigSet | null = null;
  private readonly touchedSets = new Map<string, ReadonlySet<string>>();
  /** The active sets' drawn bones as local rotations, applied before `adjust` on every pose (#170); null when none draws. */
  private drawnPose: ReadonlyMap<string, number> | null = null;
  /** Test-only (#173's planted control): `carry` maps every state through the identity instead of the anchor's turn. Not API. */
  private carryPlant = false;
  /** An eased set switch in flight (#174), or null. */
  private easing: SetEase | null = null;
  /** The last positive step `advance` took: what predicts the next one when an ease starts. */
  private lastStep = 0;
  /** Test-only (#174's planted controls): swap the attachments at u = 0, or ease by w = 1.2u (1 at u = 1). Not API. */
  private easePlant: 'swap-at-0' | 'overshoot' | null = null;
  private adjustFn: BoneAdjust | null = null;
  /** Current preview patches, reapplied through the public core API on replay; no edit history. */
  private readonly physicsPatches = new Map<string, PhysicsParameterPatch>();
  /** Public read snapshots belonging to a restored seek pose, not the core's private evaluation cache. */
  private heldParameters: ReadonlyMap<string, PhysicsParameterRead> | null = null;
  private slotFilter: SlotFilter | null = null;
  /** `slotFilter` as a predicate; every slot when null. */
  private draws: (slot: string) => boolean = () => true;
  /** Reads the current `adjust` and set ease during live evaluation. */
  private readonly adjustHook: CoreLocalAdjust = (locals, ctx) => this.adjustLocals(locals, ctx, this.easing);
  private adjustLocals(locals: Parameters<CoreLocalAdjust>[0], ctx: Parameters<CoreLocalAdjust>[1], easing: SetEase | null): void {
    if (easing !== null) this.applyEase(easing, locals);
    else if (this.drawnPose !== null) for (const [bone, rotation] of this.drawnPose) locals.bone(bone).rotation = rotation;
    if (this.adjustFn !== null) this.adjustFn(locals, ctx);
  }
  private readonly listeners = {
    event: new Set<Listener<RigEvent>>(),
    complete: new Set<Listener<RigComplete>>(),
  };

  constructor(root: HTMLElement, assets: ModelAssets, options: RigPlayerOptions = {}) {
    const read = assets.document as ReadDocument;
    this.read = read;
    if (options.poser !== undefined && options.poser !== 'auto' && options.poser !== 'oracle') throw new Error(`poser must be auto or oracle, got ${String(options.poser)}`);
    this.oracleOnly = options.poser === 'oracle';
    this.liveChecks = options.liveFrameChecks ?? (import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV === true;
    this.skinName = options.skin;
    this.view = options.skin === undefined ? underNoSkin(read.doc) : underSkin(read.doc, options.skin);
    this.source = frameSource(this.view, read.parsed);
    this.seekStep = options.seekStep ?? 1 / 60;
    this.trackMode = options.tracks === true;
    if (!(this.seekStep > 0)) throw new Error(`seekStep must be a positive number of seconds, got ${String(options.seekStep)}`);
    this.root = root;
    this.assets = assets;
    this.setList = assets.sets ?? [];
    this.setsByName = new Map(this.setList.map((s) => [s.name, s]));
    this.meshBackend = options.meshBackend;
    this.adjustFn = options.adjust ?? null;
    if (options.slots !== undefined && options.slots !== null) this.slots = options.slots;
    this.poseGeneration = 0;
    this.cachedIdentity = null;
    this.active = this.create(options.mode ?? 'dom');
    this.selectRuntime();
  }

  /**
   * How the player draws. Setting it swaps the renderer without reloading
   * anything: the old one is disposed (its elements removed, its GPU pages
   * handed back), the new one is created over the same root and the same
   * assets, `pixelRatio` and `clipping` carry over, and the pose the player
   * holds is drawn again at once.
   */
  get mode(): RenderMode { return this.active instanceof CanvasRenderer ? 'canvas' : 'dom'; }
  set mode(mode: RenderMode) {
    if (mode !== 'dom' && mode !== 'canvas') throw new Error(`mode must be 'dom' or 'canvas', got ${String(mode)}`);
    if (mode === this.mode) return;
    const old = this.active;
    const next = this.create(mode);
    next.pixelRatio = old.pixelRatio;
    next.clipping = old.clipping;
    old.dispose();
    this.active = next;
    this.draw();
  }
  private create(mode: RenderMode): DomRenderer | CanvasRenderer { return createRenderer(mode, this.root, this.assets, this.meshBackend); }
  /** What track 0 plays, or null before `play` and after a `clear` of track 0 has mixed out. */
  get current(): string | null { return this.tracks !== null ? (this.tracks.current(0)?.animation ?? null) : this.animation; }
  /** The player's time — the running sum of the steps since `play` (or the last `seek`). */
  get time(): number { return this.runtimeFrames?.pose.trackTime ?? this.tracks?.trackTime ?? this.track?.trackTime ?? 0; }

  /**
   * Plays `name` on a track — track 0 by default, which is what `play(name)`
   * has always meant: the first `play` opens the tracks at their first pose
   * with the physics reset there, and the pose is drawn on the next `frame`.
   * Later calls replace what the track plays: the entry it replaces mixes out
   * over `mix` seconds (0 cuts), and every entry queued on that track is
   * dropped. The pose the player holds is re-posed at once, so a held player
   * shows the change on its next `draw`. The mixing is the Spine runtime's,
   * which rig-c holds at tolerance 0; an animation keying what the tracks do
   * not mix — a constraint, a sequence, the draw order, a path's deform — is
   * refused here, by name, in the core's words.
   */
  play(name: string, options: PlayOptions = {}): void { playback.play(state(this), name, options); }

  /**
   * Queues `name` after the last entry on `track` (`QueueOptions`): with
   * `delay` at or below 0 it starts when that entry completes less its own
   * `mix`, so a one-shot hands over to it across a mix; on an empty track it
   * is set. Before any `play`, the tracks are opened for it.
   */
  queue(name: string, options: QueueOptions = {}): void { playback.queue(state(this), name, options); }

  /**
   * Mixes `track` out to nothing over `mix` seconds — the layer or one-shot
   * gone and the tracks below showing through. Track 0 cleared shows the
   * setup pose. The pose the player holds is re-posed at once.
   */
  clear(track = 0, options: { mix?: number } = {}): void { playback.clear(state(this), track, options); }

  /**
   * Queues a mix out to nothing after the last entry on `track`, over `mix`
   * seconds; with `delay` 0 (the default) the mix ends as that entry
   * completes, so a one-shot queued this way plays once and fades out over
   * its last `mix` seconds.
   */
  queueClear(track = 0, options: { mix?: number; delay?: number } = {}): void { playback.queueClear(state(this), track, options); }

  /**
   * Sets the weight of `track`'s current entry, from 0 to 1, from the next pose
   * on — the pose the player holds is re-posed at once, so a held player shows
   * it on its next `draw`. An entry it is mixing from keeps its own weight. A
   * track playing nothing, or a weight outside 0..1, is refused in the core's
   * words. On the single track this composes: the player moves onto the tracks.
   */
  setAlpha(track: number, alpha: number): void { playback.setAlpha(state(this), track, alpha); }
  /** `track`'s current entry, or null where it plays nothing (and before `play`). */
  entry(track = 0): TrackEntry | null { return currentEntry(track, this.animation, this.loop, this.runtimeFrames, this.tracks, this.track); }
  /** Whether the player is composed: on the live tracks rather than the single track. */
  get composed(): boolean { return this.tracks !== null; }

  /**
   * The live tracks, opened by the first composing call (or by the first
   * `play` under `tracks: true`). A single track in play is carried over by
   * replay: track 0 set to its animation, pose 0 taken by `start()` (the
   * player's — nothing steps before it) and the tracks stepped to the single
   * track's time in `seekStep` increments, so a physics rig's history
   * restarts there and nothing is fired on the way. The core offers no
   * hand-over of a live track's state, so that replay costs one pose per
   * `seekStep` of time played — which `tracks: true` avoids entirely.
   */
  private compose(): LiveTracks { return playback.compose(state(this)); }
  /** Stores `raw` and applies the shown set (`activeSet`, or before an ease's swap the composition it eases from). Zero work when none. */
  private setRawPose(raw: RawPose, set = this.shownSet()): void { playback.setRawPose(state(this), raw, set); }

  /**
   * Sets a named physics constraint's pending patch, after keyed/slider values
   * and before the integrator on the next evaluation. No pose or clock change.
   * Unknown names/kinds/fields and non-finite values are refused atomically by
   * the core. Requires a live track (call play/queue first).
   */
  setPhysicsParameters(name: string, patch: PhysicsParameterPatch): void { physics.setPhysicsParameters(state(this), name, patch); }
  /** Pending override and the held pose's last active evaluation, detached. Does not evaluate a pose. */
  readPhysicsParameters(name: string): PhysicsParameterRead { return physics.readPhysicsParameters(state(this), name); }
  /** Removes only the patch; authored values resume next evaluation. Physics history is retained. */
  clearPhysicsParameters(name: string): void { physics.clearPhysicsParameters(state(this), name); }
  private requirePhysicsTrack(operation: string, name: string): LiveTrack | LiveTracks { return physics.requirePhysicsTrack(state(this), operation, name); }
  /** No private parameter state is copied into the core's seek snapshots. */
  private readParameters(live: LiveTrack | LiveTracks): ReadonlyMap<string, PhysicsParameterRead> {
    return new Map(this.view.constraints.filter((c) => c.kind === 'physics')
      .map((c) => [c.name, live.readPhysicsParameters(c.name)]));
  }
  private applyPhysicsParameters(live: LiveTrack | LiveTracks): void { for (const [name, patch] of this.physicsPatches) live.setPhysicsParameters(name, patch); }
  /** Like the environment, standing patches are pending after the ordinary first pose; no extra evaluation. */
  private initializeSingle(live: LiveTrack): RawPose {
    this.applyPhysicsParameters(live);
    return live.first;
  }

  /**
   * The world the rig's physics answers (#121): `wind` and `gravity`, as
   * spine-core's skeleton-level `windX/windY` and `gravityX/gravityY` — x to
   * the right and **y down**, the runtime's axes — to which each physics
   * constraint's authored `wind` / `gravity` is the response. The runtime's
   * start values are `{ wind: [1, 0], gravity: [0, 1] }`; a player never given
   * one poses exactly as it did without this method. A half left out keeps its
   * standing value, `null` returns both to the start values, and the call
   * applies from the next step on, at any time, with no ramp of the player's
   * own — the springs are the smoothing. It is the player's, not a track's:
   * every track and layer answers the same world, and ordinary replays use the
   * environment as it stands (no history is kept). `seek` accepts a schedule
   * for that replay alone. Returns the environment now standing.
   */
  environment(environment?: Partial<RigEnvironment> | null): RigEnvironment { return physics.environment(state(this), environment); }

  /**
   * The page moved or turned the whole rig since the last step (#121), in the
   * skeleton's world — units, y up, degrees counter-clockwise — so physics
   * sees it the way spine-core's `Skeleton.physicsTranslate` /
   * `physicsRotate(0, 0, Δ)` make it: a rig dragged across the page trails
   * its cloth. The root element's layout stays the caller's; this tells the
   * physics what the caller did to it (a page-pixel delta divided by the
   * root's scale, its y negated). Applies to the next step; before `play`
   * there is nothing to move.
   */
  moved(motion: { x?: number; y?: number; rotation?: number }): void { physics.moved(state(this), motion); }

  /**
   * Extra apparent motion for selected physics, synchronously before evaluation.
   * World distances are X right/Y up; rotation is XY roll around an explicit
   * world pivot, not yaw/pitch. Does not move bones or draw. A step(0), reset,
   * seek/skin replay or track promotion may consume/discard external history.
   * Writes outside the selection are untouched; solver dependencies still apply.
   */
  physicsMoved(scope: PhysicsMotionScope, motion: PhysicsMotion): void { physics.physicsMoved(state(this), scope, motion); }
  /** Stops stepping; `frame` keeps drawing the pose it holds. */
  pause(): void { this.paused = true; }
  /** Resumes stepping after `pause`. */
  resume(): void { this.paused = false; }

  /**
   * Holds the track time while the physics keeps running (#248). While held,
   * `advance(dt)` and `frame(dt)` move the physics clock by `dt × timeScale`
   * (on rig-c's render clock, as a plain step does) and re-pose at the
   * **same** track time: every animation timeline — bone keys, slot colour,
   * attachments, deform, draw order — reads what it read, and only what the
   * physics drives moves, so a rig settles and stays alive on a held frame.
   * No event or complete fires, `time` stands, and an eased set switch holds
   * where it is. `hold(false)` releases it: the next step continues from the
   * physics state the held steps left, with no reset. A rig with no physics
   * constraint ignores held steps outright — nothing is re-posed. `pause()`
   * still stops everything, held or not; `play` releases the hold, as it
   * releases a pause; `seek` keeps it, and replays the time as it always does.
   */
  hold(on = true): void { physics.hold(state(this), on); }
  /** Whether `hold(true)` is in force. */
  get held(): boolean { return this.holding; }
  /** One held step (`hold`): the open track or tracks stepped by 0 while their physics clock moves by `step`. */
  private heldStep(step: number): void { physics.heldStep(state(this), step); }

  /**
   * Moves a single animation on track 0 to `time` with the pose and physics
   * state of reopening at 0 and stepping in `seekStep` increments (the last
   * one can be shorter). Ordinary seeks reuse snapshots (#141). Events and
   * completes crossed on the way are not fired.
   * It has a meaning for one animation on one track only — the player cannot
   * replay when a mix, a second track or a queue was asked for — so after any
   * of those it refuses by name; step the player forward instead.
   * On the oracle, `environmentAt` runs an uncached replay and supplies wind
   * and gravity at the start of each positive step, including a shorter last
   * step. On success the resulting physics state continues under the standing
   * environment. A failed replay leaves the held state in place. The runtime
   * poser seeks as usual and does not call `environmentAt`.
   */
  seek(time: number, environmentAt?: RigEnvironmentSchedule): void { replay.seek(state(this), time, environmentAt); }
  private seekWithEnvironment(time: number, environmentAt: RigEnvironmentSchedule): void { replay.seekWithEnvironment(state(this), time, environmentAt); }
  private clearSeekCache(): void { this.seekCache = null; }
  private ensureSeekCache(): SeekCache | null { return replay.ensureSeekCache(state(this)); }
  /** Opens a separate stepper at pose 0 for a seek, without publishing it. */
  private openReplay(adjust = this.adjustHook): { stepper: LiveTrack | LiveTracks; firstPose: RawPose } { return replay.openReplay(state(this), adjust); }
  /** Whatever is open, opened again with track 0's animation as `play` last set it, at pose 0: the single track, or the tracks under `tracks: true`. */
  private reopen(): void { replay.reopen(state(this)); }
  /** What is open: the tracks, the single track, or nothing before `play`. */
  private stepper(): LiveTrack | LiveTracks | null {
    this.oracle('oracle track operation');
    return this.tracks ?? this.track;
  }
  /** A newly opened track or tracks answer the environment the player stands in; one never set leaves it untouched. */
  private applyEnvironment(live: LiveTrack | LiveTracks): void { if (this.env !== null) live.setEnvironment(this.env); }
  /** Steps whatever is open forward to `time` in `seekStep` increments, the last one shorter. */
  private stepTo(time: number): void { replay.stepTo(state(this), time); }
  private replaySteps(stepper: LiveTrack | LiveTracks, time: number, step: (dt: number) => void): void { replaySteps(stepper, time, this.seekStep, step); }
  /** Adds a listener; returns a function that removes it. */
  on(type: 'event', listener: Listener<RigEvent>): () => void;
  on(type: 'complete', listener: Listener<RigComplete>): () => void;
  on(type: 'event' | 'complete', listener: Listener<never>): () => void {
    const set = this.listeners[type] as Set<Listener<never>>;
    set.add(listener);
    return () => set.delete(listener);
  }

  /**
   * Advances the track by `dt × timeScale` seconds and draws the pose —
   * `advance(dt)` then `draw()`.
   */
  frame(dt: number): void {
    this.advance(dt);
    this.draw();
  }

  /**
   * Steps the track by `dt × timeScale` seconds and fires the step's listeners,
   * without drawing. A paused player, or a step of zero, keeps the pose it
   * holds without re-posing it, so a held rig costs the renderer's dirty
   * checks and nothing else. The physics clock moves by `physicsClockStep`
   * of the step — the step and 2⁻³⁰ of it more, rig-c's render clock — so a
   * caller stepping at a fixed rate whose frame is a whole number of physics
   * steps (`frame(1/60)`, a capture) shows no spring jump; the animation time,
   * the events and `time` stay on the steps themselves (#103).
   */
  advance(dt: number): void { playback.advance(state(this), dt); }
  /** Draws the pose the player holds. */
  draw(): void { frames.draw(state(this)); }

  /**
   * The skin the rig is posed under — `RigPlayerOptions.skin`, or undefined
   * for no skin set. Setting it re-resolves the pose under the new skin
   * (which attachment each slot shows, which bones and constraints are
   * active) and keeps the animation, its loop and its track time: the track
   * is reopened under the new skin and stepped to the same time the way
   * `seek` does, so a physics rig's history restarts there and nothing is
   * fired on the way. The pose is drawn on the next `draw`/`frame`. An
   * unknown skin is refused by name, and the player is left as it was.
   */
  get skin(): string | undefined { return this.skinName; }
  set skin(name: string | undefined) { posing.changeSkin(state(this), name); }

  /**
   * The named attachment sets declared in `sets.json` (`ModelAssets.sets`),
   * with the slots each covers (`slots`) and hides (`hides`). Empty (`[]`)
   * when the build has no `sets.json`.
   */
  sets(): readonly RigSet[] { return this.setList; }

  /**
   * The active attachment set's name when exactly one is active; `null` when
   * the base attachments are active or when several sets are (read
   * `activeSets` for the list).
   */
  get set(): string | null { return this.activeList.length === 1 ? this.activeList[0].name : null; }
  /** Every active attachment set's name, in `sets.json` declaration order (`[]` when none). */
  get activeSets(): readonly string[] { return this.activeList.map((s) => s.name); }

  /**
   * Switches the active attachment set (#134): every slot the set covers takes
   * the set's attachment (`null` restores the base / track attachments), and
   * every slot the set `hides` (plus any `<base>_still` slot of a covered or
   * hidden base slot) is hidden. Applied immediately to the pose the player
   * holds (including the setup pose before `play`) and after track evaluation
   * on every subsequent `advance`, so a track key on a covered slot is
   * overridden while the set is active and restored when cleared (`setSet(null)`).
   * Uncovered slots keep their track attachments, mesh deforms and sequence
   * frames untouched; when no set is active (`null`), track evaluation runs
   * with zero overhead and produces byte-identical poses.
   *
   * A set with `drawn` (#170) also poses its bones at those world angles, as
   * `@rig-c/parts check --set` does, replacing a clip's rotation of them.
   *
   * `setSet(name)` means exactly this one set: any other active sets are
   * cleared (`setSets([name])`), and `setSet(null)` is `setSets([])`.
   *
   * A name not in `sets.json` throws by name; a build without `sets.json` has
   * `sets()` empty and `setSet` throws.
   */
  setSet(name: string | null, options?: SetActivationOptions): void { activation.setSet(state(this), name, options); }

  /**
   * Makes exactly `names` the active attachment sets (#168), together: each
   * set covers and hides its slots as it does alone, provided no two of them
   * touch the same slot (cover it, hide it, or hide it as a `<base>_still`
   * companion). Composition does not depend on the order of `names`. An
   * unknown name, a repeated name or two sets touching one slot throw by name
   * and leave the active sets as they were; `[]` restores the base.
   *
   * `options.physics` (#173) decides what a switch that re-poses `drawn` bones
   * does to the physics constraints hung under them — on a bone whose drawn
   * rotation this call adds, removes or changes, or on a descendant of one:
   * `'carry'` moves each one's remembered state (where its bone was and
   * pointed) by the rigid turn of its deepest re-posed ancestor, so the chain
   * keeps its pose relative to the bone; `'reset'` restarts each one at the
   * new pose, as a physics `reset` key does. Absent, the constraints read the
   * jump as motion and kick, as they always have. Anything else throws before
   * anything changes. Nothing to do before `play` or when no physics hangs
   * under a re-posed bone. A later `seek` replays from the start with the sets
   * then active and does not reproduce a carried switch. `setSet`, `addSet`
   * and `removeSet` take the same option.
   *
   * `options.ease` (#174, seconds, a finite number at or above 0) eases the
   * bones the call re-poses instead of snapping them. Each bone whose drawn
   * rotation the call adds, removes or changes turns from what it shows to
   * its new local rotation along the shorter way, as
   * `start + shortestΔ(start, end) · smoothstep(elapsed / ease)`: going on,
   * from the clip's value at the time to the drawn local; going off, from the
   * drawn local to the clip's value. The attachments the pose draws stay the
   * previous ones until the frame whose `elapsed / ease` is nearest ½ (the
   * next step predicted from the current one; a tie goes to the later frame),
   * then become the call's; `activeSets` and `slotIdentity().sets` name the
   * call's sets at once, while `slotIdentity().slots` follows what is drawn.
   * On the frame the elapsed time reaches `ease` the player is in exactly the
   * instant switch's state. The elapsed time is the player's step
   * (`dt × timeScale`), so a paused player or a zero step holds the ease;
   * before `play`, or when no bone's rotation changes, the switch is instant.
   * A call during an ease eases again from the angles shown (a call without
   * `ease` lands it at once), and `seek` or a skin change lands it at once.
   * With `physics: 'carry'` the chains under the eased bones are carried on
   * every eased frame, by the turn that frame's blend makes; with `'reset'`
   * they restart once, at the call. `0` or absent is the instant switch on
   * the same code path; anything else throws by name before anything changes.
   */
  setSets(names: readonly string[], options?: SetActivationOptions): void { activation.setSets(state(this), names, options); }

  /**
   * Activates `name` beside the sets already active (#168): a set already
   * active is left as it is; one touching a slot an active set touches throws
   * by name (the slot and both sets) and changes nothing.
   */
  addSet(name: string, options?: SetActivationOptions): void { activation.addSet(state(this), name, options); }

  /**
   * Deactivates `name`, keeping every other active set (#168). An unknown name
   * throws by name; a set that is not active is left as it is.
   */
  removeSet(name: string, options?: SetActivationOptions): void { activation.removeSet(state(this), name, options); }
  /** The declared set named `name`, or a throw naming it and the available sets. */
  private namedSet(name: string): RigSet { return activation.namedSet(state(this), name); }

  /**
   * Poses again after the drawn bones changed (#170): through the tracks at
   * the same time when the player has played, else the setup pose with the
   * drawn bones at their rotations.
   */
  private reposeDrawn(): void { activation.reposeDrawn(state(this)); }
  /** The setup pose with the active sets' drawn bones at their rotations (#170); the plain setup pose when none draws. */
  private drawnSetup(): RawPose {
    const setup = this.setup ?? (this.setup = poseRawSetup(this.view));
    return this.drawnPose === null ? setup : poseWithDrawnLocals(this.view, this.drawnPose);
  }
  /** The slots `set` touches, computed once per set. */
  private touched(set: RigSet): ReadonlySet<string> { return activation.touched(state(this), set); }

  /**
   * The physics under the bones a set switch re-poses (#173), before the
   * repose step: the `changed` bones' rotations went from what the held pose
   * shows to what the player now applies (`drawnPose`, or an ease's next
   * blend, #174), and every physics constraint whose bone is one of the
   * changed bones or a descendant of one is carried or reset. Nothing to do
   * before `play` (the setup pose carries no physics state) or when no
   * constraint hangs under a changed bone.
   */
  private handOverPhysics(changed: ReadonlySet<string>, mode: 'carry' | 'reset'): void {
    const stepper = this.tracks ?? this.track;
    if (stepper === null || this.pose === null || this.rawPose === null) return;
    transferPhysics(stepper, this.view, this.rawPose, changed, mode, this.carryPlant);
  }

  /**
   * The composition the held pose draws: `activeSet`, except before an ease's
   * swap (#174), when it is the composition the ease started from.
   */
  private shownSet(): RigSet | null {
    const easing = this.easing;
    return easing === null || easing.swapped ? this.activeSet : easing.fromSet;
  }
  /** The local an eased bone shows at the ease's current progress, given the clip's local `clip`. */
  private easedLocal(easing: SetEase, from: number | null, to: number | null, clip: number): number { return easeRotation(easing, from, to, clip, this.easePlant === 'overshoot'); }

  /**
   * The ease's part of `adjustHook` (#174): every drawn bone the ease does not
   * turn takes its drawn local, as without an ease; every eased bone reads
   * the clip's local (what the timelines left) and then takes its blend.
   */
  private applyEase(easing: SetEase, locals: Parameters<CoreLocalAdjust>[0]): void { applyEasedLocals(easing, locals, this.drawnPose, (ease, from, to, clip) => this.easedLocal(ease, from, to, clip)); }

  /**
   * Starts an eased switch (#174) to the sets already made active, from what
   * the held pose shows: an eased bone's start is the local it shows (fixed),
   * or the clip's value for a bone that showed the clip's; its end is the new
   * drawn local, or the clip's value for a bone whose set went. Returns false,
   * changing nothing, when there is nothing to ease — before `play` (no step
   * to ease over) or when no bone's rotation changes — and the call is then
   * an instant one.
   */
  private startEase(duration: number, shownBefore: RigSet | null, drawn: Readonly<Record<string, number>> | undefined, physics: 'carry' | 'reset' | undefined): boolean { return activation.startEase(state(this), duration, shownBefore, drawn, physics); }

  /**
   * Whether the frame at progress `u` is the one nearest ½, the next frame
   * being at `next`: it is when `u` reached ½ or the next one would be
   * farther from it; a tie (within 1e-9) goes to the later frame.
   */
  private swapsNow(u: number, next: number): boolean {
    if (u >= 0.5) return true;
    return next > u && 0.5 - u < next - 0.5 - 1e-9;
  }

  /**
   * One step of an eased switch (#174), before the track steps: the elapsed
   * time advances by the step, the attachments swap when this is the frame
   * nearest ½ (`swapsNow`, the next step predicted by this one), and the
   * ease ends — the instant switch's state, `drawnPose` alone — on the frame
   * it reaches its duration. With `physics: 'carry'`, the chains under the
   * eased bones are carried by the turn this frame's blend makes, read by a
   * trial `step(0)` at the previous time (`handOverPhysics`).
   */
  private advanceEase(easing: SetEase, step: number): void { activation.advanceEase(state(this), easing, step); }

  /**
   * Makes `sets` (distinct) the active sets: refuses any two touching one slot
   * before changing anything, then applies their composition to the held pose.
   */
  private activate(sets: readonly RigSet[], physics?: 'carry' | 'reset', ease = 0): void { activation.activate(state(this), sets, physics, ease); }

  /**
   * Which slots this player draws (`SlotFilter`), or null for every slot.
   * Settable on a live player: the next `draw` shows it, and `bounds()` reads
   * the drawn slots. An allow list naming a slot the document does not have
   * is refused by name. The pose is the whole rig's: `bone()`, `adjust`, the
   * events and the tracks see no filter.
   */
  get slots(): SlotFilter | null { return this.slotFilter; }
  set slots(filter: SlotFilter | null) {
    const selection = selectSlots(this.read.doc, filter);
    this.slotFilter = selection.filter;
    this.draws = selection.draws;
    this.poseGeneration++;
    this.cachedIdentity = null;
  }

  /**
   * The per-pose adjustment of bone locals (`BoneAdjust`), or null for none.
   * It is applied by every track the player opens — `play`, the reopen inside
   * `seek` — and by the pose drawn again after `mode` changes, on every pose
   * the animation is applied to, the first one included. Setting it re-poses
   * the pose the player holds at once (`repose`), so a held or paused player
   * shows the change on its next `draw` without a step.
   */
  get adjust(): BoneAdjust | null { return this.adjustFn; }
  set adjust(fn: BoneAdjust | null) {
    if (fn !== null && typeof fn !== 'function') throw new Error(`adjust must be a function or null, got ${typeof fn}`);
    this.oracle('local adjustment');
    this.adjustFn = fn;
    this.clearSeekCache();
    this.repose();
  }

  /**
   * Poses the held pose again at the same track time, through the current
   * `adjust`, without stepping, firing or drawing. A paused player and a zero
   * step re-pose nothing, so a caller whose adjustment reads its own state
   * (a mouth driven while the body is held) calls this when that state
   * changed, then `draw`. Nothing before `play`.
   */
  repose(): void {
    if (this.runtimeFrames !== null) { this.applyRuntimeTime(); return; }
    this.clearSeekCache();
    const stepper = this.tracks ?? this.track;
    if (stepper === null || this.pose === null) return;
    this.setRawPose(stepper.step(0));
  }

  /**
   * Where `name` is in the pose the player holds — the pose of the last
   * `advance`/`frame`/`seek`, or the setup pose before `play`. Read off the
   * core's pose, so it is the same in `dom` and `canvas` mode and costs nothing
   * until called. An unknown bone is refused by name.
   */
  bone(name: string): BoneWorld { return boneWorld(this.posed(), name); }

  /**
   * The box of what the pose the player holds draws, in world units, Y up:
   * every region's four corners and every mesh's vertices, in the same frame
   * record the renderer takes (`posedFrame`). A slot under a clip counts only
   * inside the clip polygon's own box (an inverse clip removes nothing from
   * the count); bounding boxes, paths and points are not drawn and do not
   * count. `null` when nothing draws. The same numbers in `dom` and `canvas`
   * mode; nothing is computed until called.
   */
  bounds(): PoseBounds | null {
    const frame = this.runtimeFrames !== null ? this.posedFrame() : this.pose === null ? frameOf(this.source, this.posed(), this.color, this.draws) : this.posedFrame();
    return frameBounds(frame);
  }
  /** The pose the reads above see: the track's, or the setup pose before `play` (posed once). */
  private posed(): RawPose { return frames.posed(state(this)); }
  /** Selected poser, including the named reason when the oracle is required. */
  get poser(): string { return this.runtimeFrames !== null ? 'runtime' : this.poserLabel === 'runtime' ? 'oracle: no runtime animation is active' : this.poserLabel; }
  private selectRuntime(): void { posing.selectRuntime(state(this)); }
  private tryRuntimePlay(name: string, loop: boolean): boolean { return posing.tryRuntimePlay(state(this), name, loop); }
  private applyRuntimeTime(): void { posing.applyRuntimeTime(state(this)); }
  /** Materialize the old track only at an operation stage 0 cannot execute. */
  private oracle(reason: string): void { posing.oracle(state(this), reason); }
  /** Borrow buffers until the next pose mutation. Request posedFrame() to retain a snapshot. */
  liveFrame(): LiveFrame { return frames.liveFrame(state(this)); }
  /** Keep lease closures out of the production borrow's call environment. */
  private checkedFrame(frame: LiveFrame): LiveFrame {
    const generation = this.poseGeneration;
    const state = this.runtimeFrames;
    const revision = state?.revision;
    return checkedLiveFrame(frame, () => this.poseGeneration === generation && (state === null || state.revision === revision) ? generation : -1);
  }
  /** Monotonic pose generation counter matching `posedFrame().generation` and `slotIdentity().generation`. */
  get generation(): number { return this.poseGeneration; }

  /**
   * The pose the player holds, as the frame record the renderer draws — under
   * this player's `slots` filter, or under `slots` given here instead (a
   * second renderer over the same assets drawing this player's pose on
   * another root: `other.render(player.posedFrame(['hand_f']))`, the one rig
   * posed once).
   */
  posedFrame(slots?: SlotFilter | null): PosedFrame { return frames.posedFrame(state(this), slots); }

  /**
   * A read-only slot identity snapshot coherent with `posedFrame()` (#144):
   * for every slot in the posed draw order (`z = 0 .. slots.length - 1`, hidden
   * and null slots included), its resolved attachment key (`string | null`),
   * the skin that owns that attachment (`string | null`), and `reason` (`null`
   * when drawn in `posedFrame().order`, or `'hidden' | 'no-attachment' | 'timeline-null' | 'set-hide'`
   * when not drawn), together with the active `set`, active `skin`, and frame
   * `generation`. Read off the held pose without `seek`, `repose`, or physics
   * restart.
   */
  slotIdentity(): SlotIdentitySnapshot { return frames.slotIdentity(state(this)); }
  /** Whether an active animation's attachment timeline explicitly keyed `null` on `slotName` at `animationTime`. */
  private isSlotKeyedNullByTimeline(slotName: string, animationTime: number): boolean {
    const single = this.track !== null || this.runtimeFrames !== null ? this.animation : null;
    return timelineClearsSlot(this.view, this.tracks, this.trackCount, single, slotName, animationTime);
  }
  /** Removes the renderer's elements and hands its GPU pages back. The assets stay the caller's. */
  dispose(): void { frames.dispose(state(this)); }
  /** The single track's step: its events (track 0) and its complete, as every 1.x player fired them. */
  private dispatchSingle(pose: RawPose, before: number, track: LiveTrack): void { playback.dispatchSingle(state(this), pose, before, track); }

  /**
   * The step's events, then its completes, each with its track. The core
   * fires a track's keys from its current entry (`pose.events`, in track
   * order and in the runtime's order across a wrap) — an entry mixing out
   * fires none — and leaves `complete` to the player, which derives it per
   * track from that track's current entry: on a looping entry, once on a step
   * whose whole cycles rose; on a held one, on the step that reaches its
   * duration. An entry replaced inside the step — by `play`, or by a queued
   * entry starting at its completion less the mix — is no longer current and
   * completes no more than it fires, which is the runtime's rule too.
   */
  private dispatch(pose: RawPose, before: ReadonlyArray<TrackEntryView | null>, tracks: LiveTracks): void { playback.dispatch(state(this), pose, before, tracks); }
}
