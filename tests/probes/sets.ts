import { loadRig } from '../rigFrames';
import { loadModel, type ModelAssets, RigPlayer } from '../../src/index';
import { makeGlRoot } from './stage';
import { frameOf, frameSource, type PosedFrame } from '../../src/posedFrame';
import { CanvasRenderer } from '../../src/CanvasRenderer';
import type { ReadDocument } from '../../src/loadModel';
import { poseRawSetup, underNoSkin } from '@rig-c/core/core';

export interface MultiSetsProbeFixture {
  fixture: string;
  /** Per pose (setup, chat@0.5 single track, chat@0.5 tracks): slots whose entry in both-active differs from its source (viseme alone, gesture alone, or base). */
  unionDiffs: Record<string, string[]>;
  /** Slot names drawn with both sets active, setup pose. */
  unionSlots: string[];
  /** Canvas bytes with both active equal a direct setup pose carrying both overrides. */
  unionPixelsMatchDirect: boolean;
  /** Orderings whose frame or canvas bytes differ from setSets([viseme_o, gesture_chin]). */
  orderDiffs: string[];
  activeSetsAfterEachOrdering: string[][];
  /** For each overlapping pair and route: the error and whether state stayed the same. */
  overlaps: Array<{ pair: string; route: string; error: string; unchanged: boolean }>;
  duplicateError: string;
  unknownError: string;
  /** Restores: frame JSON / canvas bytes equal to base. */
  restoreEmptyFrame: boolean;
  restoreEmptyPixels: boolean;
  restoreNullFrame: boolean;
  restoreNullPixels: boolean;
  midTrackRestoreNextFrame: boolean;
  tracksModeRestoreNextFrame: boolean;
  identity: {
    both: { set: string | null; sets: readonly string[]; hidden: string[] };
    afterRemove: { set: string | null; sets: readonly string[]; activeSets: readonly string[] };
    afterSetSet: { set: string | null; sets: readonly string[] };
    noneSets: readonly string[];
  };
  inactiveZeroPoseDiffs: number;
}

export interface DrawnMatchCombo {
  sets: string[];
  still: string;
  /** Bones the two poses name differently (should be none). */
  boneNameDiffs: string[];
  /** Max |Δ| over every bone's a, b, c, d (matrix) and worldX, worldY (world units). */
  matrixMaxAbs: number;
  positionMaxAbs: number;
  /** Max |Δ| of every bone's world rotation atan2(c, a), degrees. */
  rotationMaxDeg: number;
  /** The worst bone by rotation, `name: play vs still`. */
  worstBone: string;
  /** Slot identity (slot → attachment key, or why not drawn) in posed draw order, where the two differ. */
  slotDiffs: string[];
  drawnSlots: number;
  /** The same with `drawn` stripped from sets.json (a planted copy): must not match. */
  stripped: { rotationMaxDeg: number; worstBone: string; slotDiffs: number };
  /** The frame with drawnLength / registration / threshold / focus stripped equals the frame with them. */
  notPosedKeysIgnored: boolean;
}

export interface DrawnRulesProbeResult {
  overlapError: string;
  overlapUnchanged: boolean;
  unknownSetKeyError: string;
  unknownDocumentKeyError: string;
  unknownBoneError: string;
  malformedFocusErrors: Record<string, string>;
  parts163Control: {
    setsEqual: boolean;
    setKeys: string[];
    poseEqual: boolean;
  };
  declaredDrawn: Record<string, Record<string, number> | null>;
  /** Mid-clip (`swing` at 0.5) with `wave`: undrawn bones vs a control player, max |Δ| matrix and position. */
  midClipUndrawnMaxAbs: number;
  /** shoulder world rotation less torso's, degrees (the drawn local, 42, overriding the clip's key). */
  midClipShoulderOverTorso: number;
  midClipRestoreNextFrame: boolean;
  tracksModeRestoreNextFrame: boolean;
  /** Setup pose after setSets([]) equals a fresh player's setup pose after setSets([]) (and a never-set draw). */
  setupRestore: boolean;
  /** No set and slot-only sets on `gesture` give the same frame as before #170 would: a stripped-drawn copy, whole frame JSON. */
  slotOnlyIdentical: boolean;
  /** `adjust` runs after drawn: an adjust writing shoulder rotation wins. */
  adjustAfterDrawn: number;
  /** A skin change before play keeps the drawn pose: frame JSON equal to a player that never changed skin. */
  skinChangeKeepsDrawn: boolean;
}

export interface SetsProbeResult {
  declaredSets: Array<{ name: string; slots: Record<string, string>; hides: string[] }>;
  emptySetsOnWalk: number;
  nullSetsUrlCount: number;
  spineSpecArraySets: Array<{ name: string; slots: Record<string, string>; hides: string[] }>;
  invalidSpecError: string;
  unknownSlotError: string;
  unknownAttachmentError: string;
  noSetsSetError: string;
  unknownSetError: string;
  setAfterUnknownError: string | null;
  setupBaseRegions: Array<{ slot: string; kind: string; region: string }>;
  setupSmileRegions: Array<{ slot: string; kind: string; region: string }>;
  setupWinkRegions: Array<{ slot: string; kind: string; region: string }>;
  setupRestoredByteIdentical: boolean;
  setupSmileMatchesDirectPose: boolean;
  setupCanvasRestoredPixelIdentical: boolean;
  setupCanvasSmileMatchesDirectPixels: boolean;
  midTrackBaseRegions: Array<{ slot: string; kind: string; region: string }>;
  midTrackSmileRegions: Array<{ slot: string; kind: string; region: string }>;
  midTrackWinkRegions: Array<{ slot: string; kind: string; region: string }>;
  midTrackClearedRegions: Array<{ slot: string; kind: string; region: string }>;
  midTrackClearedNextFrameByteIdentical: boolean;
  tracksModeMidTrackByteIdentical: boolean;
  inactiveSetZeroPoseDiffs: number;
}

export async function setsProbe(): Promise<SetsProbeResult> {
  const setsAssets = await loadRig('sets-packed');
  const walkAssets = await loadRig('walk');
  const nullSetsAssets = await loadModel({
    modelUrl: '/rigs/sets-packed/skeleton.model.json',
    setsUrl: null,
    regions: 'none',
  });
  const spineSpecArrayAssets = await loadModel({
    modelUrl: '/rigs/sets-packed/skeleton.model.json',
    setsUrl: '/rigs/sets-packed/sets-spine-array.json',
    regions: 'none',
    fetch: (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('/sets-spine-array.json')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              spec: 'spine-parts-sets/1',
              sets: [
                { name: 'smile', slots: { face: 'face_smile', prop: 'prop_star' }, hides: [] },
                { name: 'wink', slots: { face: 'face_wink' }, hides: ['prop'] },
              ],
            }),
            { status: 200 },
          ),
        );
      }
      return fetch(input, init);
    },
  });

  const catchLoadError = async (body: unknown): Promise<string> => {
    try {
      const a = await loadModel({
        modelUrl: '/rigs/sets-packed/skeleton.model.json',
        setsUrl: '/rigs/sets-packed/bad-sets.json',
        regions: 'none',
        fetch: (input, init) => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          if (url.endsWith('/bad-sets.json')) {
            return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
          }
          return fetch(input, init);
        },
      });
      a.dispose();
      return '';
    } catch (e) {
      return (e as Error).message;
    }
  };

  const invalidSpecError = await catchLoadError({ spec: 'wrong-spec/1', sets: {} });
  const unknownSlotError = await catchLoadError({
    spec: 'rig-parts-sets/1',
    sets: { bad: { slots: { no_such_slot: 'face_smile' } } },
  });
  const unknownAttachmentError = await catchLoadError({
    spec: 'rig-parts-sets/1',
    sets: { bad: { slots: { face: 'no_such_attachment' } } },
  });

  const root = makeGlRoot();
  const walkPlayer = new RigPlayer(root, walkAssets);
  let noSetsSetError = '';
  try {
    walkPlayer.setSet('smile');
  } catch (e) {
    noSetsSetError = (e as Error).message;
  }
  walkPlayer.dispose();

  const slotSummary = (frame: PosedFrame): Array<{ slot: string; kind: string; region: string }> =>
    frame.order.map((s) => ({
      slot: s.slot,
      kind: s.kind,
      region: s.kind === 'region' ? s.region : `mesh:${s.page}`,
    }));

  const player = new RigPlayer(root, setsAssets, { mode: 'canvas' });
  const canvasRenderer = player.renderer as CanvasRenderer;
  canvasRenderer.backend = 'canvas2d';
  canvasRenderer.pixelRatio = 1;
  canvasRenderer.viewport = { x: -120, y: 0, width: 240, height: 260 };

  const readPixels = (): Uint8ClampedArray => {
    const ctx = canvasRenderer.canvas.getContext('2d');
    if (!ctx) throw new Error('no 2d context');
    return new Uint8ClampedArray(
      ctx.getImageData(0, 0, canvasRenderer.canvas.width, canvasRenderer.canvas.height).data,
    );
  };
  const sameBytes = (a: Uint8ClampedArray, b: Uint8ClampedArray): boolean => {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  };

  try {
    // Setup pose before play:
    player.setSet(null);
    player.draw();
    const setupBaseFrame = player.posedFrame();
    const setupBaseJson = JSON.stringify(setupBaseFrame);
    const setupBasePixels = readPixels();
    const setupBaseRegions = slotSummary(setupBaseFrame);

    player.setSet('smile');
    player.draw();
    const setupSmileFrame = player.posedFrame();
    const setupSmilePixels = readPixels();
    const setupSmileRegions = slotSummary(setupSmileFrame);

    // Direct setup pose oracle with smile's slot overrides:
    const read = setsAssets.document as ReadDocument;
    const directSmileView = underNoSkin({
      ...read.doc,
      slots: read.doc.slots.map((s) => {
        if (s.name === 'face') return { ...s, setup: 'face_smile' };
        if (s.name === 'prop') return { ...s, setup: 'prop_star' };
        if (s.name === 'face_still') return { ...s, setup: null };
        return s;
      }),
    });
    const directSmilePose = poseRawSetup(directSmileView);
    const directSmileFrame = frameOf(frameSource(directSmileView, read.parsed), directSmilePose);
    const setupSmileMatchesDirectPose = JSON.stringify(setupSmileFrame) === JSON.stringify(directSmileFrame);
    canvasRenderer.render(directSmileFrame);
    const directSmilePixels = readPixels();
    const setupCanvasSmileMatchesDirectPixels = sameBytes(setupSmilePixels, directSmilePixels);

    player.setSet('wink');
    const setupWinkRegions = slotSummary(player.posedFrame());

    let unknownSetError = '';
    try {
      player.setSet('no_such_set');
    } catch (e) {
      unknownSetError = (e as Error).message;
    }
    const setAfterUnknownError = player.set;

    player.setSet(null);
    player.draw();
    const setupRestoredFrame = player.posedFrame();
    const setupRestoredPixels = readPixels();
    const setupRestoredByteIdentical = JSON.stringify(setupRestoredFrame) === setupBaseJson;
    const setupCanvasRestoredPixelIdentical = sameBytes(setupRestoredPixels, setupBasePixels);

    // Mid-track switching (Bar 2):
    const control = new RigPlayer(makeGlRoot(), setsAssets, { mode: 'canvas' });
    player.play('dance');
    control.play('dance');
    player.advance(0.5);
    control.advance(0.5);
    const midTrackBaseRegions = slotSummary(player.posedFrame());

    player.setSet('smile');
    const midTrackSmileRegions = slotSummary(player.posedFrame());

    player.setSet('wink');
    const midTrackWinkRegions = slotSummary(player.posedFrame());

    player.setSet(null);
    const midTrackClearedRegions = slotSummary(player.posedFrame());
    player.advance(1 / 60);
    control.advance(1 / 60);
    const midTrackClearedNextFrameByteIdentical =
      JSON.stringify(player.posedFrame()) === JSON.stringify(control.posedFrame());
    control.dispose();

    // Multi-track mode (tracks: true):
    const tracksPlayer = new RigPlayer(makeGlRoot(), setsAssets, { mode: 'canvas', tracks: true });
    const tracksControl = new RigPlayer(makeGlRoot(), setsAssets, { mode: 'canvas', tracks: true });
    tracksPlayer.play('dance');
    tracksControl.play('dance');
    tracksPlayer.advance(0.5);
    tracksControl.advance(0.5);
    tracksPlayer.setSet('smile');
    tracksPlayer.advance(1 / 60);
    tracksControl.advance(1 / 60);
    tracksPlayer.setSet(null);
    tracksPlayer.advance(1 / 60);
    tracksControl.advance(1 / 60);
    const tracksModeMidTrackByteIdentical =
      JSON.stringify(tracksPlayer.posedFrame()) === JSON.stringify(tracksControl.posedFrame());
    tracksPlayer.dispose();
    tracksControl.dispose();

    // Bar 4: zero pose diff across 60 steps when no set is active
    const pA = new RigPlayer(makeGlRoot(), setsAssets, { mode: 'canvas' });
    const pB = new RigPlayer(makeGlRoot(), setsAssets, { mode: 'canvas' });
    pA.play('dance');
    pB.play('dance');
    let inactiveSetZeroPoseDiffs = 0;
    for (let i = 0; i < 60; i++) {
      pA.advance(1 / 60);
      pB.advance(1 / 60);
      if (JSON.stringify(pA.posedFrame()) !== JSON.stringify(pB.posedFrame())) {
        inactiveSetZeroPoseDiffs++;
      }
    }
    pA.dispose();
    pB.dispose();

    return {
      declaredSets: player.sets().map((s) => ({ name: s.name, slots: { ...s.slots }, hides: [...s.hides] })),
      emptySetsOnWalk: walkAssets.sets.length,
      nullSetsUrlCount: nullSetsAssets.sets.length,
      spineSpecArraySets: spineSpecArrayAssets.sets.map((s) => ({
        name: s.name,
        slots: { ...s.slots },
        hides: [...s.hides],
      })),
      invalidSpecError,
      unknownSlotError,
      unknownAttachmentError,
      noSetsSetError,
      unknownSetError,
      setAfterUnknownError,
      setupBaseRegions,
      setupSmileRegions,
      setupWinkRegions,
      setupRestoredByteIdentical,
      setupSmileMatchesDirectPose,
      setupCanvasRestoredPixelIdentical,
      setupCanvasSmileMatchesDirectPixels,
      midTrackBaseRegions,
      midTrackSmileRegions,
      midTrackWinkRegions,
      midTrackClearedRegions,
      midTrackClearedNextFrameByteIdentical,
      tracksModeMidTrackByteIdentical,
      inactiveSetZeroPoseDiffs,
    };
  } finally {
    player.dispose();
    root.remove();
    setsAssets.dispose();
    walkAssets.dispose();
    nullSetsAssets.dispose();
    spineSpecArrayAssets.dispose();
  }
}

/**
 * Several attachment sets active at once (#168) on the public `talk` rig
 * (`talk`, `talk-packed`): a mouth viseme set and an arm gesture set compose
 * as the union of each alone; every overlapping pair is refused by name with
 * nothing changed; the empty list and `setSet(null)` restore the base.
 * Each set's touched slots are read here from `sets()` (covers, hides and the
 * `<base>_still` companions), independently of the player's own bookkeeping.
 */
export async function multiSetsProbe(): Promise<MultiSetsProbeFixture[]> {
  const out: MultiSetsProbeFixture[] = [];
  for (const fixture of ['talk', 'talk-packed']) {
    const assets = await loadRig(fixture);
    const root = makeGlRoot();
    const players: RigPlayer[] = [];
    const make = (tracks = false): RigPlayer => {
      const p = new RigPlayer(makeGlRoot(), assets, { mode: 'canvas', tracks });
      players.push(p);
      return p;
    };
    const player = new RigPlayer(root, assets, { mode: 'canvas' });
    players.push(player);
    const canvas = player.renderer as CanvasRenderer;
    canvas.backend = 'canvas2d';
    canvas.pixelRatio = 1;
    canvas.viewport = { x: -160, y: 0, width: 320, height: 460 };
    const readPixels = (): Uint8ClampedArray => {
      const ctx = canvas.canvas.getContext('2d');
      if (!ctx) throw new Error('no 2d context');
      return new Uint8ClampedArray(ctx.getImageData(0, 0, canvas.canvas.width, canvas.canvas.height).data);
    };
    const drawPixels = (p: RigPlayer): Uint8ClampedArray => {
      canvas.render(p.posedFrame());
      return readPixels();
    };
    const sameBytes = (a: Uint8ClampedArray, b: Uint8ClampedArray): boolean =>
      a.length === b.length && a.every((v, i) => v === b[i]);
    const frameJson = (p: RigPlayer): string => {
      const { generation: _generation, ...rest } = p.posedFrame();
      return JSON.stringify(rest);
    };
    const entries = (p: RigPlayer): Map<string, string> =>
      new Map(p.posedFrame().order.map((e) => [e.slot, JSON.stringify(e)]));

    const read = assets.document as ReadDocument;
    const slotNames = read.doc.slots.map((s) => s.name);
    const byName = new Map(player.sets().map((s) => [s.name, s]));
    const touched = (name: string): Set<string> => {
      const set = byName.get(name);
      if (set === undefined) throw new Error(`fixture has no set ${name}`);
      const t = new Set<string>([...Object.keys(set.slots), ...set.hides]);
      for (const base of [...t]) {
        const still = `${base}_still`;
        if (slotNames.includes(still) && !(still in set.slots)) t.add(still);
      }
      return t;
    };
    // The base at setup comes from the untouched document posed directly: a
    // player that has neither played nor set a set holds no pose yet.
    const baseView = underNoSkin(read.doc);
    const setupBase = frameOf(frameSource(baseView, read.parsed), poseRawSetup(baseView));
    const V = 'viseme_o';
    const G = 'gesture_chin';
    const tV = touched(V);
    const tG = touched(G);

    // B1: union, at setup and mid-track, on one track and on tracks.
    const unionDiffs: Record<string, string[]> = {};
    const poses: Array<[string, (p: RigPlayer) => void, boolean]> = [
      ['setup', () => {}, false],
      ['chat@0.5', (p) => { p.play('chat'); p.advance(0.5); }, false],
      ['chat@0.5 tracks', (p) => { p.play('chat'); p.advance(0.5); }, true],
    ];
    for (const [label, drive, tracks] of poses) {
      const [base, v, g, both] = [make(tracks), make(tracks), make(tracks), make(tracks)];
      for (const p of [base, v, g, both]) drive(p);
      v.setSets([V]);
      g.setSets([G]);
      both.setSets([V, G]);
      const eb = tracks || label !== 'setup' ? entries(base) : new Map(setupBase.order.map((e) => [e.slot, JSON.stringify(e)]));
      const ev = entries(v);
      const eg = entries(g);
      const e2 = entries(both);
      const diffs: string[] = [];
      for (const slot of slotNames) {
        const source = tV.has(slot) ? ev : tG.has(slot) ? eg : eb;
        if (source.get(slot) !== e2.get(slot)) diffs.push(`${slot}: ${String(e2.get(slot))} != ${String(source.get(slot))}`);
      }
      const drawnOrder = both.posedFrame().order.map((e) => e.slot);
      const expectedOrder = [...eb.keys()];
      const unionOrder = slotNames.filter((slot) => (tV.has(slot) ? ev : tG.has(slot) ? eg : eb).has(slot));
      const sortByDraw = (names: string[]): string[] =>
        [...names].sort((a, b) => read.doc.slots.findIndex((s) => s.name === a) - read.doc.slots.findIndex((s) => s.name === b));
      if (JSON.stringify(sortByDraw(drawnOrder)) !== JSON.stringify(sortByDraw(unionOrder))) {
        diffs.push(`drawn ${drawnOrder.join(',')} != union ${unionOrder.join(',')} (base ${expectedOrder.join(',')})`);
      }
      unionDiffs[label] = diffs;
    }

    player.setSets([V, G]);
    const unionSlots = player.posedFrame().order.map((e) => e.slot);
    const bothPixels = drawPixels(player);
    const directView = underNoSkin({
      ...read.doc,
      slots: read.doc.slots.map((s) => {
        if (s.name === 'mouth') return { ...s, setup: 'mouth_o' };
        if (s.name === 'mouth_still') return { ...s, setup: null };
        if (s.name === 'arm_upper') return { ...s, setup: 'arm_upper_raised' };
        if (s.name === 'arm_lower') return { ...s, setup: 'arm_lower_chin' };
        return s;
      }),
    });
    canvas.render(frameOf(frameSource(directView, read.parsed), poseRawSetup(directView)));
    const unionPixelsMatchDirect = sameBytes(bothPixels, readPixels());

    // B2: order independence.
    const refJson = frameJson(player);
    const orderDiffs: string[] = [];
    const activeSetsAfterEachOrdering: string[][] = [];
    const orderings: Array<[string, (p: RigPlayer) => void]> = [
      ['setSets([G, V])', (p) => p.setSets([G, V])],
      ['addSet(V), addSet(G)', (p) => { p.addSet(V); p.addSet(G); }],
      ['addSet(G), addSet(V)', (p) => { p.addSet(G); p.addSet(V); }],
      ['setSet(V), addSet(G)', (p) => { p.setSet(V); p.addSet(G); }],
    ];
    activeSetsAfterEachOrdering.push([...player.activeSets]);
    for (const [label, how] of orderings) {
      const p = make();
      how(p);
      activeSetsAfterEachOrdering.push([...p.activeSets]);
      if (frameJson(p) !== refJson) orderDiffs.push(`${label}: frame`);
      if (!sameBytes(drawPixels(p), bothPixels)) orderDiffs.push(`${label}: pixels`);
    }

    // B3: overlaps refused by name, nothing changed.
    const overlaps: MultiSetsProbeFixture['overlaps'] = [];
    const pairs: Array<[string, string]> = [
      ['viseme_o', 'viseme_a'],
      ['viseme_o', 'mouth_rest'],
      ['gesture_chin', 'arm_hide'],
      ['viseme_o', 'talk_point'],
      ['gesture_chin', 'talk_point'],
    ];
    for (const [a, b] of pairs) {
      for (const route of ['setSets', 'addSet'] as const) {
        const p = make();
        p.play('chat');
        p.advance(0.25);
        if (route === 'addSet') p.setSets([a]);
        const before = { sets: [...p.activeSets], frame: frameJson(p), gen: p.generation };
        let error = '';
        try {
          if (route === 'setSets') p.setSets([a, b]);
          else p.addSet(b);
        } catch (e) {
          error = (e as Error).message;
        }
        const unchanged =
          JSON.stringify(p.activeSets) === JSON.stringify(before.sets) && frameJson(p) === before.frame && p.generation === before.gen;
        overlaps.push({ pair: `${a}+${b}`, route, error, unchanged });
      }
    }
    let duplicateError = '';
    try { make().setSets([V, V]); } catch (e) { duplicateError = (e as Error).message; }
    let unknownError = '';
    try { make().setSets([V, 'no_such_set']); } catch (e) { unknownError = (e as Error).message; }

    // B4: restore.
    const baseJson = JSON.stringify(setupBase);
    canvas.render(setupBase);
    const basePixels = readPixels();
    const r1 = make();
    r1.setSets([V, G]);
    r1.setSets([]);
    const restoreEmptyFrame = frameJson(r1) === baseJson;
    const restoreEmptyPixels = sameBytes(drawPixels(r1), basePixels);
    const r2 = make();
    r2.setSets([V, G]);
    r2.setSet(null);
    const restoreNullFrame = frameJson(r2) === baseJson;
    const restoreNullPixels = sameBytes(drawPixels(r2), basePixels);
    const midTrack = (tracks: boolean): boolean => {
      const p = make(tracks);
      const c = make(tracks);
      for (const q of [p, c]) { q.play('chat'); q.advance(0.5); }
      p.setSets([V, G]);
      p.advance(1 / 60);
      c.advance(1 / 60);
      p.setSets([]);
      p.advance(1 / 60);
      c.advance(1 / 60);
      return frameJson(p) === frameJson(c);
    };
    const midTrackRestoreNextFrame = midTrack(false);
    const tracksModeRestoreNextFrame = midTrack(true);

    // B5: identity.
    const idp = make();
    const noneSets = idp.slotIdentity().sets;
    idp.setSets([G, V]);
    const snapBoth = idp.slotIdentity();
    const both = {
      set: snapBoth.set,
      sets: snapBoth.sets,
      hidden: snapBoth.slots.filter((x) => x.reason === 'set-hide').map((x) => x.slot),
    };
    idp.removeSet(V);
    const afterRemove = { set: idp.slotIdentity().set, sets: idp.slotIdentity().sets, activeSets: idp.activeSets };
    idp.addSet(V);
    idp.setSet('viseme_a');
    const afterSetSet = { set: idp.slotIdentity().set, sets: idp.slotIdentity().sets };

    // No set: zero pose difference against a player that never touched sets.
    const zA = make();
    const zB = make();
    zA.setSets([V, G]);
    zA.setSets([]);
    zA.play('chat');
    zB.play('chat');
    let inactiveZeroPoseDiffs = 0;
    for (let i = 0; i < 60; i++) {
      zA.advance(1 / 60);
      zB.advance(1 / 60);
      if (frameJson(zA) !== frameJson(zB)) inactiveZeroPoseDiffs++;
    }

    out.push({
      fixture,
      unionDiffs,
      unionSlots,
      unionPixelsMatchDirect,
      orderDiffs,
      activeSetsAfterEachOrdering,
      overlaps,
      duplicateError,
      unknownError,
      restoreEmptyFrame,
      restoreEmptyPixels,
      restoreNullFrame,
      restoreNullPixels,
      midTrackRestoreNextFrame,
      tracksModeRestoreNextFrame,
      identity: { both, afterRemove, afterSetSet, noneSets },
      inactiveZeroPoseDiffs,
    });
    for (const p of players) p.dispose();
    root.remove();
    assets.dispose();
  }
  return out;
}

/** Loads `rig` with its sets.json rewritten by `edit` (a planted copy; nothing on disk changes). */
async function loadRigWithSets(rig: string, edit: (sets: Record<string, unknown>) => unknown): Promise<ModelAssets> {
  return loadRig(rig, {
    fetch: async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const response = await fetch(input, init);
      if (!url.endsWith('/sets.json') || !response.ok) return response;
      return new Response(JSON.stringify(edit((await response.json()) as Record<string, unknown>)), { status: 200 });
    },
  });
}

/** Strips `keys` from every set of a sets.json document. */
function withoutSetKeys(doc: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const sets = doc.sets as Record<string, Record<string, unknown>>;
  const out: Record<string, unknown> = {};
  for (const [name, set] of Object.entries(sets)) {
    const copy = { ...set };
    for (const key of keys) delete copy[key];
    out[name] = copy;
  }
  const top: Record<string, unknown> = { ...doc, sets: out };
  if (keys.includes('threshold')) delete top.threshold;
  return top;
}

/**
 * A set's `drawn` bones (#170): for each combination, `rig` with `setSets`
 * against the setup pose of the reference still made by @rig-c/parts'
 * `stillRigForSet` (`check --set`'s still), bone by bone and slot by slot;
 * then the same against a planted copy with `drawn` stripped, which must not
 * match.
 */
export async function drawnMatchProbe(rig: string, combos: Array<{ sets: string[]; still: string }>): Promise<DrawnMatchCombo[]> {
  const out: DrawnMatchCombo[] = [];
  const assets = await loadRig(rig);
  const stripped = await loadRigWithSets(rig, (doc) => withoutSetKeys(doc, ['drawn']));
  const unposed = await loadRigWithSets(rig, (doc) => withoutSetKeys(doc, ['drawnLength', 'registration', 'threshold', 'focus']));
  const roots: HTMLElement[] = [];
  const players: RigPlayer[] = [];
  const make = (a: ModelAssets): RigPlayer => {
    const root = makeGlRoot();
    roots.push(root);
    const p = new RigPlayer(root, a, { mode: 'canvas' });
    players.push(p);
    return p;
  };
  const rotationOf = (b: { a: number; c: number }): number => (Math.atan2(b.c, b.a) * 180) / Math.PI;
  const angleDiff = (x: number, y: number): number => Math.abs((((x - y) % 360) + 540) % 360 - 180);
  // Slot identity: every slot in posed draw order with its resolved attachment key and why it is not drawn.
  const describe = (p: RigPlayer): Array<{ slot: string; what: string }> =>
    p.slotIdentity().slots.map((e) => ({ slot: e.slot, what: e.attachment ?? `(${e.reason})` }));
  const stillsLoaded: ModelAssets[] = [];
  try {
    for (const combo of combos) {
      const stillAssets = await loadRig(combo.still);
      stillsLoaded.push(stillAssets);
      const read = stillAssets.document as ReadDocument;
      const stillView = underNoSkin(read.doc);
      const stillPose = poseRawSetup(stillView);
      const stillOrder = describe(make(stillAssets));
      const compare = (a: ModelAssets) => {
        const p = make(a);
        p.setSets(combo.sets);
        const boneNameDiffs: string[] = [];
        let matrixMaxAbs = 0;
        let positionMaxAbs = 0;
        let rotationMaxDeg = 0;
        let worstBone = '';
        for (const ref of stillPose.bones) {
          let got;
          try {
            got = p.bone(ref.name);
          } catch {
            boneNameDiffs.push(ref.name);
            continue;
          }
          matrixMaxAbs = Math.max(matrixMaxAbs, Math.abs(got.a - ref.a), Math.abs(got.b - ref.b), Math.abs(got.c - ref.c), Math.abs(got.d - ref.d));
          positionMaxAbs = Math.max(positionMaxAbs, Math.abs(got.x - ref.worldX), Math.abs(got.y - ref.worldY));
          const d = angleDiff(rotationOf(got), rotationOf(ref));
          if (d > rotationMaxDeg) {
            rotationMaxDeg = d;
            worstBone = `${ref.name}: ${rotationOf(got).toFixed(4)} vs ${rotationOf(ref).toFixed(4)}`;
          }
        }
        const mine = describe(p);
        const slotDiffs: string[] = [];
        const n = Math.max(mine.length, stillOrder.length);
        for (let i = 0; i < n; i++) {
          const x = mine[i];
          const y = stillOrder[i];
          if (x?.slot !== y?.slot || x?.what !== y?.what) slotDiffs.push(`#${i}: ${x?.slot}=${x?.what} vs ${y?.slot}=${y?.what}`);
        }
        return { p, boneNameDiffs, matrixMaxAbs, positionMaxAbs, rotationMaxDeg, worstBone, slotDiffs };
      };
      const main = compare(assets);
      const plant = compare(stripped);
      const unposedPlayer = make(unposed);
      unposedPlayer.setSets(combo.sets);
      const json = (p: RigPlayer): string => JSON.stringify(p.posedFrame());
      out.push({
        sets: combo.sets,
        still: combo.still,
        boneNameDiffs: main.boneNameDiffs,
        matrixMaxAbs: main.matrixMaxAbs,
        positionMaxAbs: main.positionMaxAbs,
        rotationMaxDeg: main.rotationMaxDeg,
        worstBone: main.worstBone,
        slotDiffs: main.slotDiffs,
        drawnSlots: stillOrder.length,
        stripped: { rotationMaxDeg: plant.rotationMaxDeg, worstBone: plant.worstBone, slotDiffs: plant.slotDiffs.length },
        notPosedKeysIgnored: json(unposedPlayer) === json(main.p),
      });
    }
  } finally {
    for (const p of players) p.dispose();
    for (const r of roots) r.remove();
    for (const a of stillsLoaded) a.dispose();
    assets.dispose();
    stripped.dispose();
    unposed.dispose();
  }
  return out;
}

/** The rules around `drawn` on the public `gesture` rig (#170). */
export async function drawnRulesProbe(): Promise<DrawnRulesProbeResult> {
  const assets = await loadRig('gesture');
  const slotOnly = await loadRigWithSets('gesture', (doc) => withoutSetKeys(doc, ['drawn']));
  const roots: HTMLElement[] = [];
  const players: RigPlayer[] = [];
  const make = (a: ModelAssets = assets, tracks = false): RigPlayer => {
    const root = makeGlRoot();
    roots.push(root);
    const p = new RigPlayer(root, a, { mode: 'canvas', tracks });
    players.push(p);
    return p;
  };
  const json = (p: RigPlayer): string => JSON.stringify(p.posedFrame());
  const catchLoad = async (edit: (doc: Record<string, unknown>) => unknown): Promise<string> => {
    try {
      (await loadRigWithSets('gesture', edit)).dispose();
      return '';
    } catch (e) {
      return (e as Error).message;
    }
  };
  try {
    // Two sets drawing one bone are refused by name, nothing changed.
    const o = make();
    o.setSets(['wave']);
    const before = { sets: [...o.activeSets], frame: json(o), gen: o.generation };
    let overlapError = '';
    try { o.setSets(['wave', 'elbow_only']); } catch (e) { overlapError = (e as Error).message; }
    const overlapUnchanged = JSON.stringify(o.activeSets) === JSON.stringify(before.sets) && json(o) === before.frame && o.generation === before.gen;

    const sets = (doc: Record<string, unknown>) => doc.sets as Record<string, Record<string, unknown>>;
    const unknownSetKeyError = await catchLoad((doc) => ({ ...doc, sets: { ...sets(doc), wave: { ...sets(doc).wave, bogus: 1 } } }));
    const unknownDocumentKeyError = await catchLoad((doc) => ({ ...doc, bogus: 1 }));
    const unknownBoneError = await catchLoad((doc) => ({ ...doc, sets: { ...sets(doc), wave: { ...sets(doc).wave, drawn: { no_such_bone: 1 } } } }));
    const malformedFocusErrors: Record<string, string> = {};
    for (const [label, value] of [
      ['short', [1]],
      ['long', [1, 2, 3]],
      ['string', ['1', 2]],
      ['nullItem', [1, null]],
      ['nullValue', null],
      ['object', { x: 1, y: 2 }],
    ] as const) {
      malformedFocusErrors[label] = await catchLoad((doc) => ({
        ...doc,
        sets: { ...sets(doc), wave: { ...sets(doc).wave, focus: value } },
      }));
    }
    try {
      const nonFiniteAssets = await loadRig('gesture', {
        fetch: async (input, init) => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          const response = await fetch(input, init);
          if (!url.endsWith('/sets.json') || !response.ok) return response;
          const doc = (await response.json()) as Record<string, unknown>;
          const next = { ...doc, sets: { ...sets(doc), wave: { ...sets(doc).wave, focus: [-999999, 0] } } };
          return new Response(JSON.stringify(next).replace('[-999999,0]', '[1e309,2]'), { status: 200 });
        },
      });
      nonFiniteAssets.dispose();
      malformedFocusErrors.nonFinite = '';
    } catch (e) {
      malformedFocusErrors.nonFinite = (e as Error).message;
    }

    // Control loading the sets.json written by published @rig-c/parts 1.63.0 for its wind-wave example,
    // both as published and with the authored focus tuple [x, y] that parts 1.62+ writes (#195, parts #722).
    const wavePublished = await loadRig('wind-wave');
    const waveWithFocus = await loadRig('wind-wave', {
      fetch: async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        const response = await fetch(input, init);
        if (!url.endsWith('/sets.json') || !response.ok) return response;
        return new Response(
          JSON.stringify(
            {
              spec: 'rig-parts-sets/1',
              sets: {
                wave_r: {
                  slots: {
                    forearm_r_front: 'wave_r_forearm_r',
                    upperarm_r: 'wave_r_upperarm_r',
                  },
                  focus: [26.9736328125, 62.872983870967744],
                  hides: ['forearm_r'],
                  drawn: {
                    sleeve_r0: -110,
                    sleeve_r1: -112,
                  },
                },
              },
            },
            null,
            1,
          ) + '\n',
          { status: 200 },
        );
      },
    });
    let parts163Control: DrawnRulesProbeResult['parts163Control'];
    try {
      const pPub = make(wavePublished);
      const pFoc = make(waveWithFocus);
      pPub.setSets(['wave_r']);
      pFoc.setSets(['wave_r']);
      parts163Control = {
        setsEqual: JSON.stringify(waveWithFocus.sets) === JSON.stringify(wavePublished.sets),
        setKeys: Object.keys(waveWithFocus.sets[0]),
        poseEqual: json(pFoc) === json(pPub),
      };
    } finally {
      wavePublished.dispose();
      waveWithFocus.dispose();
    }

    const declaredDrawn = Object.fromEntries(make().sets().map((s) => [s.name, s.drawn === undefined ? null : { ...s.drawn }]));

    // Mid-clip.
    const midClip = (tracks: boolean) => {
      const p = make(assets, tracks);
      const c = make(assets, tracks);
      for (const q of [p, c]) { q.play('swing'); q.advance(0.5); }
      p.setSets(['wave']);
      let undrawnMax = 0;
      for (const name of ['root', 'torso', 'head']) {
        const x = p.bone(name);
        const y = c.bone(name);
        undrawnMax = Math.max(undrawnMax, Math.abs(x.a - y.a), Math.abs(x.b - y.b), Math.abs(x.c - y.c), Math.abs(x.d - y.d), Math.abs(x.x - y.x), Math.abs(x.y - y.y));
      }
      const rot = (b: { a: number; c: number }): number => (Math.atan2(b.c, b.a) * 180) / Math.PI;
      const shoulderOverTorso = rot(p.bone('shoulder')) - rot(p.bone('torso'));
      p.advance(1 / 60);
      c.advance(1 / 60);
      p.setSets([]);
      p.advance(1 / 60);
      c.advance(1 / 60);
      return { undrawnMax, shoulderOverTorso, restored: json(p) === json(c) };
    };
    const single = midClip(false);
    const tracksMode = midClip(true);

    // Setup restore: drawn on and off before play equals a player that only cleared.
    const r = make();
    r.setSets(['wave', 'nod']);
    r.setSets([]);
    const fresh = make();
    fresh.setSets([]);
    const setupRestore = json(r) === json(fresh);

    // Slot-only sets: a drawn-stripped copy behaves exactly as sets did before #170 (same frame as a set with no bones).
    const a1 = make(slotOnly);
    const a2 = make(slotOnly);
    a1.setSets(['wave']);
    a2.play('swing');
    a2.advance(0.25);
    a2.setSets(['wave', 'nod']);
    const b1 = make(slotOnly);
    b1.setSet('wave');
    const b2 = make(slotOnly);
    b2.play('swing');
    b2.advance(0.25);
    b2.setSet('wave');
    b2.addSet('nod');
    const slotOnlyIdentical = json(a1) === json(b1) && json(a2) === json(b2);

    // adjust runs after drawn.
    const adj = make();
    adj.adjust = (bones) => { bones.bone('shoulder').rotation = 0; };
    adj.setSets(['wave']);
    adj.play('swing');
    adj.advance(0.5);
    const rot = (b: { a: number; c: number }): number => (Math.atan2(b.c, b.a) * 180) / Math.PI;
    const adjustAfterDrawn = rot(adj.bone('shoulder')) - rot(adj.bone('torso'));

    // A skin change before play re-poses the setup pose with the drawn bones still drawn.
    const sk = make();
    sk.setSets(['wave']);
    sk.skin = 'default';
    sk.skin = undefined;
    const skRef = make();
    skRef.setSets(['wave']);
    const skinChangeKeepsDrawn = json(sk) === json(skRef);

    return {
      overlapError,
      overlapUnchanged,
      unknownSetKeyError,
      unknownDocumentKeyError,
      unknownBoneError,
      malformedFocusErrors,
      parts163Control,
      declaredDrawn,
      midClipUndrawnMaxAbs: Math.max(single.undrawnMax, tracksMode.undrawnMax),
      midClipShoulderOverTorso: single.shoulderOverTorso,
      midClipRestoreNextFrame: single.restored,
      tracksModeRestoreNextFrame: tracksMode.restored,
      setupRestore,
      slotOnlyIdentical,
      adjustAfterDrawn,
      skinChangeKeepsDrawn,
    };
  } finally {
    for (const p of players) p.dispose();
    for (const r of roots) r.remove();
    assets.dispose();
    slotOnly.dispose();
  }
}
