import { frameAt, loadRig, poseAt } from '../rigFrames';
import { RigPlayer } from '../../src/index';
import { frameOf, frameSource, type PosedFrame } from '../../src/posedFrame';
import type { ReadDocument } from '../../src/loadModel';
import { openTracks, type RawPose, underNoSkin } from '@rig-c/core/core';
import { CanvasRenderer } from '../../src/CanvasRenderer';
import { DomRenderer } from '../../src/DomRenderer';

export interface TrackModeProbeResult {
  /** Poses the core walked (adjust calls) across the first composing call: with `tracks: true`, and without. */
  posesOnComposeTracks: number;
  posesOnComposeDefault: number;
  stepsPlayedBefore: number;
  /** A player on the tracks from the start, plain play + seek, against the single-track walk: bones and vertices. */
  tracksSeekBoneMismatches: string[];
  tracksSeekFrameSame: boolean;
  /** Under `tracks: true`, seek and skin still work before any layering, and refuse after. */
  seekBeforeLayerOk: boolean;
  skinBeforeLayerEmblem: string | null;
  seekAfterLayerRefusal: string;
  /** Events and completes on the tracks from the start. */
  stepEventTracks: number[];
  completeTracks: number[];
}

export interface SlotFilterProbeResult {
  /** The filtered frame against the unfiltered frame with the other slots removed, as JSON. */
  filteredSlots: string[];
  filteredEqualsRemoved: boolean;
  unfilteredCount: number;
  /** Under `mask`'s clip: slots the clip covers with the clip slot kept, and with it filtered out. */
  coveredWithClipKept: number;
  coveredWithClipOut: number;
  clipKeptSameAsUnfiltered: boolean;
  /** `bounds()` under the filter equals the box of the filtered frame; it differs from the unfiltered box. */
  boundsMatchFiltered: boolean;
  boundsDiffer: boolean;
  /** Both modes draw the filtered set: `<img>`s in the DOM mode, draw calls in the canvas mode. */
  domImages: number;
  domImagesAfterLive: number;
  canvasDrew: boolean;
  /** An unknown slot name is refused by name; a predicate filter works. */
  unknownError: string;
  predicateSlots: string[];
  /** A second renderer over the same assets drawing this player's pose under its own filter. */
  secondRootImages: number;
  /** The whole rig is still posed: a bone the filtered-out slots hang on reads the same. */
  boneSameUnderFilter: boolean;
}

export interface TracksProbeResult {
  /** A plain `play` + `seek`: the single track, every bone bit-equal to the probe's own `openTrack` walk. */
  singleBoneMismatches: string[];
  /** The composition — base, a one-shot over it mixed in and queued out, the base cleared over a mix — against the probe's own `openTracks` driven by the same calls at the same steps: bones and frame geometry at every checkpoint. */
  checkpoints: number;
  composedBoneMismatches: string[];
  composedFrameMismatches: number;
  /** The composed pose differs from the base alone while the one-shot plays (the layer reached the pose). */
  layerVisible: boolean;
  /** Events and completes the player fired over the composition, with their tracks. */
  events: Array<{ name: string; track: number | undefined; at: number }>;
  completes: Array<{ animation: string; track: number; at: number }>;
  /** Track 1's entry after the queued empty has mixed out, and track 0's after the clear. */
  entry1AtEnd: unknown;
  entry0AtEnd: unknown;
  currentAtEnd: string | null;
  /** `seek` and `skin` after composing: refused by name. */
  seekRefusal: string;
  skinRefusal: string;
  /** A gallery rig whose animation keys an ik timeline: a plain play runs, composing is refused in the core's words. */
  constraintPlainPlays: boolean;
  constraintComposeRefusal: string;
  /** Before `play`: `queue` opens the tracks itself and `entry(0)` reads it. */
  queueFirstEntry: unknown;
}

export interface SkinProbeResult {
  skins: string[];
  /** What the emblem slot draws under no skin, after `player.skin = 'alt'`, and back. */
  emblemNoSkin: string | null;
  emblemAlt: string | null;
  emblemBack: string | null;
  /** The switch keeps the animation and the track time. */
  animationKept: boolean;
  timeBefore: number;
  timeAfter: number;
  /** The switched pose equals a player constructed with that skin and seeked to the same time: bones and every drawn vertex. */
  boneMismatches: string[];
  frameSame: boolean;
  /** The pose after the switch is what the next draw shows. */
  drawnAfterSwitch: string | null;
  /** An unknown skin: refused by name, player unchanged. */
  unknownError: string;
  skinAfterUnknown: string | undefined;
  emblemAfterUnknown: string | null;
  /** A skin set before `play`: the first pose of the track `play` then opens. */
  setupEmblemAlt: string | null;
}

/**
 * `RigPlayer.skin` (#74, item 3): the skin changed on a live player. The
 * figure test rig's `alt` skin alone fills the `emblem` slot (with the visor
 * art), so a switch is visible as that slot drawing or not. The oracle for
 * the pose after the switch is a player constructed under that skin and
 * seeked to the same time.
 */
export async function skinProbe(): Promise<SkinProbeResult> {
  const assets = await loadRig('figure');
  const root = document.getElementById('root');
  if (!root) throw new Error('#root missing');
  root.replaceChildren();
  const emblemOf = (player: RigPlayer): string | null => {
    const slot = player.posedFrame().order.find((s) => s.slot === 'emblem');
    return slot && slot.kind === 'region' ? slot.region : null;
  };
  const time = 0.7;

  // A skin set before `play` is the one the track `play` opens poses under.
  const setupPlayer = new RigPlayer(root, assets);
  setupPlayer.skin = 'alt';
  setupPlayer.play('walk');
  const setupEmblemAlt = emblemOf(setupPlayer);
  setupPlayer.dispose();

  const player = new RigPlayer(root, assets);
  player.play('walk');
  player.seek(time);
  const emblemNoSkin = emblemOf(player);
  const timeBefore = player.time;
  player.skin = 'alt';
  const emblemAlt = emblemOf(player);
  const timeAfter = player.time;
  const animationKept = player.current === 'walk';
  player.draw();
  const drawnAfterSwitch = emblemOf(player);

  const oracle = new RigPlayer(root, assets, { skin: 'alt' });
  oracle.play('walk');
  oracle.seek(time);
  const boneMismatches: string[] = [];
  for (const name of ['hip', 'head', 'leg_f', 'arm_f_lo']) {
    const a = player.bone(name);
    const b = oracle.bone(name);
    for (const f of ['x', 'y', 'a', 'b', 'c', 'd', 'scaleX', 'scaleY', 'active'] as const) {
      if (!Object.is(a[f], b[f])) boneMismatches.push(`${name}.${f}`);
    }
  }
  const geometry = (frame: PosedFrame) =>
    JSON.stringify(frame.order.map((s) => [s.slot, s.kind === 'region' ? s.region : s.page, s.kind === 'region' ? s.corners : s.vertices]));
  const frameSame = geometry(player.posedFrame()) === geometry(oracle.posedFrame());
  oracle.dispose();

  let unknownError = '';
  try {
    player.skin = 'no_such_skin';
  } catch (error) {
    unknownError = error instanceof Error ? error.message : String(error);
  }
  const skinAfterUnknown = player.skin;
  const emblemAfterUnknown = emblemOf(player);

  player.skin = undefined;
  const emblemBack = emblemOf(player);
  player.dispose();
  assets.dispose();
  return {
    skins: [...assets.skins],
    emblemNoSkin,
    emblemAlt,
    emblemBack,
    animationKept,
    timeBefore,
    timeAfter,
    boneMismatches,
    frameSame,
    drawnAfterSwitch,
    unknownError,
    skinAfterUnknown,
    emblemAfterUnknown,
    setupEmblemAlt,
  };
}

/**
 * `RigPlayer`'s tracks (#87): a plain `play` stays on the single live track
 * (held to `openTrack`), and the first composing call moves the player onto
 * `openTracks`, held to the probe's own tracks driven by the same calls at the
 * same step boundaries — rig-c holds that state to the Spine runtime; this
 * holds the player to rig-c. Events are read with the track the player
 * attributes them to, on the figure rig's `walk` (`step` at 0.4 and 1.2) and
 * `nudge` (`hit` at 0.5).
 */
export async function tracksProbe(): Promise<TracksProbeResult> {
  const assets = await loadRig('figure');
  const read = assets.document as ReadDocument;
  const view = underNoSkin(read.doc);
  const source = frameSource(view, read.parsed);
  const root = document.getElementById('root');
  if (!root) throw new Error('#root missing');
  root.replaceChildren();
  const dt = 1 / 60;
  const boneDiff = (player: RigPlayer, pose: RawPose, label: string): string[] => {
    const out: string[] = [];
    for (const bone of pose.bones) {
      const r = player.bone(bone.name);
      const pairs: Array<[string, number | boolean, number | boolean]> = [
        ['active', r.active, bone.active], ['x', r.x, bone.worldX], ['y', r.y, bone.worldY],
        ['a', r.a, bone.a], ['b', r.b, bone.b], ['c', r.c, bone.c], ['d', r.d, bone.d],
        ['scaleX', r.scaleX, bone.scaleX], ['scaleY', r.scaleY, bone.scaleY],
      ];
      for (const [f, got, want] of pairs) if (!Object.is(got, want)) out.push(`${label} ${bone.name}.${f}`);
    }
    return out;
  };
  const geometry = (frame: PosedFrame) => JSON.stringify(frame.order.map((s) => [s.slot, s.kind === 'region' ? s.corners : s.vertices]));

  // A. The single track, unchanged.
  const single = new RigPlayer(root, assets);
  single.play('walk');
  single.seek(0.7);
  const singleBoneMismatches = boneDiff(single, poseAt(assets, 'walk', 0.7).pose, 'single');
  single.dispose();

  // B/C. The composition, mirrored on the probe's own tracks.
  const player = new RigPlayer(root, assets);
  const events: TracksProbeResult['events'] = [];
  const completes: TracksProbeResult['completes'] = [];
  player.on('event', (e) => events.push({ name: e.name, track: e.track, at: player.time }));
  player.on('complete', (c) => completes.push({ animation: c.animation, track: c.track, at: player.time }));
  const own = openTracks(view, { reset: 'animation' });
  let ownPose: RawPose;
  const composedBoneMismatches: string[] = [];
  let composedFrameMismatches = 0;
  let checkpoints = 0;
  const check = (label: string) => {
    checkpoints++;
    composedBoneMismatches.push(...boneDiff(player, ownPose, label));
    if (geometry(player.posedFrame()) !== geometry(frameOf(source, ownPose, player.color))) composedFrameMismatches++;
  };
  const stepBoth = (n: number) => {
    for (let i = 0; i < n; i++) {
      player.advance(dt);
      ownPose = own.step(dt);
    }
  };

  player.play('walk'); // single track for now
  own.setAnimation(0, 'walk', { loop: true, mixDuration: 0 });
  ownPose = own.start();
  stepBoth(18); // 0.3 s on the single track; the probe's tracks are the same walk
  // The first composing call: the player replays its single track onto the tracks (18 steps of dt), then layers.
  player.play('nudge', { track: 1, loop: false, mix: 0.1 });
  own.setAnimation(1, 'nudge', { loop: false, mixDuration: 0.1 });
  ownPose = own.step(0);
  check('layer-set');
  player.queueClear(1, { mix: 0.1 });
  own.addEmptyAnimation(1, 0.1, 0);
  ownPose = own.step(0);
  check('queue-empty');
  const baseAlone = geometry(frameAt(assets, 'walk', player.time));
  stepBoth(6);
  check('t+0.1');
  const layerVisible = geometry(player.posedFrame()) !== geometry(frameAt(assets, 'walk', player.time));
  stepBoth(24);
  check('t+0.5');
  stepBoth(30);
  check('t+1.0');
  stepBoth(20);
  check('t+1.33');
  const entry1AtEnd = player.entry(1);
  player.clear(0, { mix: 0.2 });
  own.setEmptyAnimation(0, 0.2);
  ownPose = own.step(0);
  check('clear-0');
  stepBoth(20);
  check('cleared');
  const entry0AtEnd = player.entry(0);
  const currentAtEnd = player.current;
  void baseAlone;

  let seekRefusal = '';
  try {
    player.seek(0.1);
  } catch (error) {
    seekRefusal = error instanceof Error ? error.message : String(error);
  }
  let skinRefusal = '';
  try {
    player.skin = 'alt';
  } catch (error) {
    skinRefusal = error instanceof Error ? error.message : String(error);
  }
  player.dispose();

  // D. A queue before any play opens the tracks itself.
  const q = new RigPlayer(root, assets);
  q.queue('walk', { loop: true });
  const queueFirstEntry = q.entry(0);
  q.dispose();
  assets.dispose();

  // E. An animation keying an ik timeline: the single track poses it, the tracks refuse it by name.
  const walkRig = await loadRig('walk');
  const w = new RigPlayer(root, walkRig);
  let constraintPlainPlays = false;
  let constraintComposeRefusal = '';
  try {
    w.play('walk');
    w.frame(dt);
    constraintPlainPlays = w.posedFrame().order.length > 0;
    w.play('walk', { track: 1 });
  } catch (error) {
    constraintComposeRefusal = error instanceof Error ? error.message : String(error);
  }
  w.dispose();
  walkRig.dispose();

  return {
    singleBoneMismatches,
    checkpoints,
    composedBoneMismatches,
    composedFrameMismatches,
    layerVisible,
    events,
    completes,
    entry1AtEnd,
    entry0AtEnd,
    currentAtEnd,
    seekRefusal,
    skinRefusal,
    constraintPlainPlays,
    constraintComposeRefusal,
    queueFirstEntry,
  };
}

/**
 * `RigPlayer.slots` (#88): a draw filter. The pose is the whole rig's and the
 * frame record is the unfiltered record with the other slots removed — a clip
 * slot left out no longer clips — in both modes, with `bounds()` reading the
 * drawn slots, and a second renderer drawing the player's pose under another
 * filter on another root.
 */
export async function slotFilterProbe(): Promise<SlotFilterProbeResult> {
  const assets = await loadRig('figure');
  const root = document.getElementById('root');
  if (!root) throw new Error('#root missing');
  root.replaceChildren();
  const keep = ['hand_f', 'arm_f_lo', 'arm_f_up'];
  const strip = (frame: PosedFrame) => JSON.stringify(frame.order);

  const player = new RigPlayer(root, assets);
  player.play('walk');
  player.seek(0.7);
  const unfiltered = player.posedFrame();
  const boneBefore = JSON.stringify(player.bone('hand_f'));
  player.slots = keep;
  const filtered = player.posedFrame();
  const filteredSlots = filtered.order.map((s) => s.slot);
  const removed: PosedFrame = { order: unfiltered.order.filter((s) => keep.includes(s.slot)) };
  const filteredEqualsRemoved = strip(filtered) === strip(removed);
  const boneSameUnderFilter = JSON.stringify(player.bone('hand_f')) === boneBefore;

  // bounds under the filter
  const box = (frame: PosedFrame) => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const slot of frame.order) {
      const pts = slot.kind === 'region' ? slot.corners : slot.vertices;
      for (let i = 0; i < pts.length; i += 2) {
        minX = Math.min(minX, pts[i]); maxX = Math.max(maxX, pts[i]);
        minY = Math.min(minY, pts[i + 1]); maxY = Math.max(maxY, pts[i + 1]);
      }
    }
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  };
  const b = player.bounds();
  const boundsMatchFiltered = JSON.stringify(b) === JSON.stringify(box(filtered));
  const boundsDiffer = JSON.stringify(b) !== JSON.stringify(box(unfiltered));

  // DOM mode draws the filtered set, live.
  // The DOM tier keeps a slot's element and hides it (`display: none`) when a
  // frame no longer carries the slot, so what is counted is the visible ones.
  const visibleImages = () => [...root.querySelectorAll('img')].filter((el) => el.style.display !== 'none').length;
  player.draw();
  const domImages = visibleImages();
  player.slots = ['hand_f'];
  player.draw();
  const domImagesAfterLive = visibleImages();

  // Canvas mode.
  player.slots = keep;
  player.mode = 'canvas'; // the switch draws the held pose at once
  const canvasRenderer = player.renderer as CanvasRenderer;
  const drewOnSwitch = canvasRenderer.drawCalls > 0 && canvasRenderer.blits === 1;
  player.draw(); // the same record again: reused, nothing drawn
  const canvasDrew = drewOnSwitch && canvasRenderer.framesReused === 1 && player.posedFrame().order.length === keep.length;
  player.mode = 'dom';

  // Clipping: the mask animation's clip slot covers the head; left out, it no longer clips.
  player.slots = null;
  player.play('mask');
  player.seek(0.7);
  const maskAll = player.posedFrame();
  const coveredSlots = maskAll.order.filter((s) => s.clip !== undefined).map((s) => s.slot);
  player.slots = [...coveredSlots, 'clip'];
  const withClip = player.posedFrame();
  const coveredWithClipKept = withClip.order.filter((s) => s.clip !== undefined).length;
  const clipKeptSameAsUnfiltered = JSON.stringify(withClip.order.map((s) => [s.slot, s.clip ?? null])) === JSON.stringify(maskAll.order.filter((s) => coveredSlots.includes(s.slot)).map((s) => [s.slot, s.clip ?? null]));
  player.slots = coveredSlots;
  const coveredWithClipOut = player.posedFrame().order.filter((s) => s.clip !== undefined).length;

  let unknownError = '';
  try {
    player.slots = ['no_such_slot'];
  } catch (error) {
    unknownError = error instanceof Error ? error.message : String(error);
  }
  player.slots = (slot) => slot.startsWith('leg');
  const predicateSlots = player.posedFrame().order.map((s) => s.slot);

  // A second renderer on another root, drawing this player's pose under its own filter.
  const other = document.createElement('div');
  document.body.appendChild(other);
  const second = new DomRenderer(other, assets.regionImages, assets.pageImages);
  second.render(player.posedFrame(['hand_f']));
  const secondRootImages = other.querySelectorAll('img').length;
  second.dispose();
  other.remove();

  player.dispose();
  assets.dispose();
  return {
    filteredSlots,
    filteredEqualsRemoved,
    unfilteredCount: unfiltered.order.length,
    coveredWithClipKept,
    coveredWithClipOut,
    clipKeptSameAsUnfiltered,
    boundsMatchFiltered,
    boundsDiffer,
    domImages,
    domImagesAfterLive,
    canvasDrew,
    unknownError,
    predicateSlots,
    secondRootImages,
    boneSameUnderFilter,
  };
}

/**
 * `RigPlayerOptions.tracks` (#93): the player on rig-c's live tracks from the
 * first play. What is measured is the replay — poses the core walked across
 * the first composing call, counted by an `adjust` hook that runs once per
 * pose — and that the tracks pose a plain play as the single track does.
 */
export async function trackModeProbe(): Promise<TrackModeProbeResult> {
  const assets = await loadRig('figure');
  const root = document.getElementById('root');
  if (!root) throw new Error('#root missing');
  root.replaceChildren();
  const dt = 1 / 60;
  const stepsPlayedBefore = 45; // 0.75 s

  const posesAcrossCompose = (tracksOption: boolean): number => {
    let poses = 0;
    const p = new RigPlayer(root, assets, { tracks: tracksOption, adjust: () => { poses++; } });
    p.play('walk');
    for (let i = 0; i < stepsPlayedBefore; i++) p.advance(dt);
    const before = poses;
    p.play('nudge', { track: 1, loop: false, mix: 0.1 });
    const across = poses - before;
    p.dispose();
    return across;
  };
  const posesOnComposeTracks = posesAcrossCompose(true);
  const posesOnComposeDefault = posesAcrossCompose(false);

  const t = new RigPlayer(root, assets, { tracks: true });
  const stepEventTracks: number[] = [];
  const completeTracks: number[] = [];
  t.on('event', (e) => { if (e.name === 'step' && e.track !== undefined) stepEventTracks.push(e.track); });
  t.on('complete', (c) => completeTracks.push(c.track));
  t.play('walk');
  t.seek(0.7);
  const own = poseAt(assets, 'walk', 0.7);
  const tracksSeekBoneMismatches: string[] = [];
  for (const bone of own.pose.bones) {
    const r = t.bone(bone.name);
    for (const [f, got, want] of [['x', r.x, bone.worldX], ['y', r.y, bone.worldY], ['a', r.a, bone.a], ['b', r.b, bone.b], ['c', r.c, bone.c], ['d', r.d, bone.d]] as Array<[string, number, number]>) {
      if (!Object.is(got, want)) tracksSeekBoneMismatches.push(`${bone.name}.${f}`);
    }
  }
  const geometry = (frame: PosedFrame) => JSON.stringify(frame.order.map((s) => [s.slot, s.kind === 'region' ? s.corners : s.vertices]));
  const tracksSeekFrameSame = geometry(t.posedFrame()) === geometry(own.frame);
  let seekBeforeLayerOk = false;
  try {
    t.seek(0.2);
    seekBeforeLayerOk = Math.abs(t.time - 0.2) < 1e-9;
  } catch {
    seekBeforeLayerOk = false;
  }
  t.skin = 'alt';
  const skinBeforeLayerEmblem = t.posedFrame().order.find((s) => s.slot === 'emblem')?.slot ?? null;
  t.skin = undefined;
  // Events and a complete, stepping through 1.6 s of walk on the tracks.
  t.seek(0);
  for (let i = 0; i < 100; i++) t.advance(dt);
  t.play('nudge', { track: 1, loop: false, mix: 0.1 });
  let seekAfterLayerRefusal = '';
  try {
    t.seek(0.1);
  } catch (error) {
    seekAfterLayerRefusal = error instanceof Error ? error.message : String(error);
  }
  t.dispose();
  assets.dispose();
  return {
    posesOnComposeTracks,
    posesOnComposeDefault,
    stepsPlayedBefore,
    tracksSeekBoneMismatches,
    tracksSeekFrameSame,
    seekBeforeLayerOk,
    skinBeforeLayerEmblem,
    seekAfterLayerRefusal,
    stepEventTracks,
    completeTracks,
  };
}
