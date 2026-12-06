import { CanvasRenderer, DomRenderer, loadModel, RigPlayer, type LiveFrame, type ModelAssets, type PosedFrame, type SlotFilter } from '../src/index';
import { renderFrameOf } from '../src/liveFrameSource';
import { loadRig } from './rigFrames';

export function measureLiveFrameReuse(root: HTMLElement, assets: ModelAssets) {
  const player = new RigPlayer(root, assets, { liveFrameChecks: false });
  const checked = new RigPlayer(root, assets, { liveFrameChecks: true });
  const slots = (frame: LiveFrame) => Array.from({ length: frame.count }, (_, i) => frame.attachments[frame.drawOrder[i]].slot);
  try {
    player.play('hold');
    checked.play('hold');
    if (player.poser !== 'runtime' || checked.poser !== 'runtime') throw new Error('LIVE_FRAME_REUSE_FIXTURE: turned/hold needs the runtime poser');
    const initial = player.liveFrame();
    const index = initial.drawOrder[0];
    const templates = player['runtimeFrames']!['templates'];
    const template = Object.getOwnPropertyDescriptor(templates, index);
    if (initial.count !== 2 || !template?.value) throw new Error('LIVE_FRAME_REUSE_FIXTURE: expected two drawn templates');
    // The walk reads this template once. The core's pose evaluation never reads it.
    let visits = 0;
    Object.defineProperty(templates, index, { get: () => { visits++; return template.value; } });
    const walkVisits: number[] = [];
    let buffersReused: boolean;
    try {
      player.advance(1 / 60);
      walkVisits.push(visits);
      const first = player.liveFrame();
      walkVisits.push(visits);
      const second = player.liveFrame();
      walkVisits.push(visits);
      buffersReused = first === second && initial.drawOrder === second.drawOrder && initial.vertices === second.vertices && initial.tint === second.tint;
    } finally {
      Object.defineProperty(templates, index, template);
    }

    const generation = checked.generation;
    const old = checked.liveFrame();
    const offset = old.attachments[old.drawOrder[0]].slotIndex * 4;
    const tint = (frame: LiveFrame) => Array.from({ length: 4 }, (_, i) => frame.tint[offset + i]);
    checked.color = [1, 1, 1, 1];
    const unchanged = tint(checked.liveFrame());
    const leaseStillValid = old.tint[offset] === unchanged[0];
    const nested = old.tint;
    checked.color = [0.75, 0.5, 0.25, 0.875];
    const replaced = tint(checked.liveFrame());
    let oldLeaseError: string | null = null;
    try { void nested[offset]; } catch (error) { oldLeaseError = String(error); }
    const edited = [0.125, 0.25, 0.5, 0.625].map((value, i) => {
      checked.color[i] = value;
      return tint(checked.liveFrame());
    });
    const color = { unchanged, leaseStillValid, replaced, oldLeaseError, edited, sameGeneration: checked.generation === generation };

    const filterStart = player.generation;
    const filters = (['s', 'r'] as const).map(name => [name]);
    const selections: Array<SlotFilter | null> = [...filters, slot => slot === 's', slot => slot === 'r', null];
    const filterReads = selections.map(filter => {
      player.slots = filter;
      const frame = player.liveFrame();
      return { slots: slots(frame), generationDelta: frame.generation - filterStart };
    });

    let selected = 's';
    let calls = 0;
    const predicate = (slot: string) => { calls++; return slot === selected; };
    player.slots = predicate;
    const predicateGeneration = player.generation;
    const read = () => {
      const frame = player.liveFrame();
      return { slots: slots(frame), calls, sameGeneration: frame.generation === predicateGeneration, samePredicate: player.slots === predicate };
    };
    const before = read();
    selected = 'r';
    const predicateReads = [before, read(), read()];

    let nestedSlots: string[] = [];
    player.slots = slot => {
      if (slot !== 's') throw new Error('PREDICATE_INTERRUPTED');
      player.slots = ['r'];
      nestedSlots = slots(player.liveFrame());
      return true;
    };
    let interrupted: string | null = null;
    try { player.liveFrame(); } catch (error) { interrupted = String(error); }
    const recovery = { nestedSlots, interrupted, slots: slots(player.liveFrame()) };
    return { walkVisits, buffersReused, color, filterReads, predicateReads, recovery };
  } finally { player.dispose(); checked.dispose(); }
}

export async function liveFrameReuseProbe() {
  const assets = await loadModel({ modelUrl: '/rigs/turned/skeleton.model.json' });
  try { return measureLiveFrameReuse(document.createElement('div'), assets); }
  finally { assets.dispose(); }
}

export function mismatch(a: unknown, b: unknown, path = 'frame'): string | null {
  if (typeof a === 'number' && typeof b === 'number') return Object.is(a, b) ? null : `${path}: ${a} != ${b}`;
  if (a === b) return null;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return `${path}: ${String(a)} != ${String(b)}`;
  const left = Object.keys(a), right = Object.keys(b);
  if (left.length !== right.length || left.some(key => !right.includes(key))) return `${path}: different keys`;
  for (const key of left) {
    const found = mismatch((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key], `${path}.${key}`);
    if (found) return found;
  }
  return null;
}

/** Compare all rows at the compact index the renderer and the lease share. */
function compareDrawMetadata(view: LiveFrame, snapshot: PosedFrame, path: string, differences: string[]): void {
  const read = view.drawMetadata;
  if (typeof read !== 'function') {
    differences.push(`${path}: drawMetadata capability missing`);
    return;
  }
  const { order } = renderFrameOf(view);
  if (view.count !== order.length || view.count !== snapshot.order.length) {
    differences.push(`${path}: live/render/snapshot row counts ${view.count}/${order.length}/${snapshot.order.length}`);
    return;
  }
  for (let index = 0; index < view.count; index++) {
    const live = read.call(view, index);
    const attachment = view.attachments[view.drawOrder[index]];
    const row = `${path} row ${index} (${attachment.slot})`;
    for (const [source, slot] of [['render', order[index]], ['posedFrame', snapshot.order[index]]] as const) {
      if (attachment.slot !== slot.slot || attachment.kind !== slot.kind) {
        differences.push(`${row}: ${source} has ${slot.slot} (${slot.kind}); live kind is ${attachment.kind}`);
      }
      const sequence = slot.kind === 'mesh' ? slot.sequence : undefined;
      const difference = mismatch({ z: live.z, sequence: live.sequence }, { z: slot.z, sequence }, `${row} vs ${source}`);
      if (difference) differences.push(difference);
    }
  }
}

function pixels(player: RigPlayer): Uint8ClampedArray {
  const renderer = player.renderer as CanvasRenderer;
  const canvas = renderer.canvas;
  const copy = document.createElement('canvas');
  copy.width = canvas.width; copy.height = canvas.height;
  const ctx = copy.getContext('2d')!;
  ctx.drawImage(canvas, 0, 0);
  return ctx.getImageData(0, 0, copy.width, copy.height).data;
}

export async function liveFrameProbe(rig: string, mutant: 'none' | 'vertices' | 'snapshot' | 'lease' = 'none') {
  const assets = await loadModel({ modelUrl: `/rigs/${rig}/skeleton.model.json` });
  const rows: Array<{ animation: string; poser: string; frames: number; numeric: string[]; pixelDifferences: number; pixelValues: number; contentPixels: number; snapshotKept: boolean; stale: boolean; nestedStale: boolean; rendererStale: boolean; readonly: boolean; drawIdentity: boolean | null }> = [];
  try {
    for (const animation of assets.animations) {
      const roots = [document.createElement('div'), document.createElement('div')];
      roots.forEach(root => document.body.append(root));
      const runtime = new RigPlayer(roots[0], assets, { mode: 'canvas', liveFrameChecks: mutant !== 'lease' });
      const oracle = new RigPlayer(roots[1], assets, { mode: 'canvas', poser: 'oracle' });
      try {
        runtime.play(animation.name); oracle.play(animation.name);
        if (mutant === 'snapshot' && runtime.poser === 'runtime') {
          runtime.posedFrame = () => (Reflect.get(runtime, 'runtimeFrames') as { renderFrame: PosedFrame }).renderFrame;
        }
        const numeric: string[] = [];
        let pixelDifferences = 0, pixelValues = 0, contentPixels = 0;
        let stale = false, nestedStale = false, rendererStale = false, readonly = false;
        let drawIdentity: boolean | null = null;
        const held = runtime.posedFrame();
        const kept = JSON.stringify(held);
        let count = 0;
        for (const step of [0, 0.125, 0.375, 0.75]) {
          const lease = runtime.liveFrame();
          const nested = lease.vertices;
          runtime.advance(step); oracle.advance(step);
          if (step > 0) {
            try { void lease.count; } catch (error) { stale = String(error).includes('LIVE_FRAME_STALE'); }
            try { void nested.length; } catch (error) { nestedStale = String(error).includes('LIVE_FRAME_STALE'); }
            try { runtime.renderer.render(lease); } catch (error) { rendererStale = String(error).includes('LIVE_FRAME_STALE'); }
          }
          if (mutant === 'vertices' && runtime.poser === 'runtime') {
            const raw = (Reflect.get(runtime, 'runtimeFrames') as { pose: { vertices: Float64Array } }).pose.vertices;
            for (let i = 0; i < raw.length; i += 2) Reflect.set(raw, String(i), raw[i] + 20);
          }
          const a = runtime.posedFrame(), b = oracle.posedFrame();
          const difference = mismatch(a, b);
          if (difference) numeric.push(difference);
          const identityDifference = mismatch(runtime.slotIdentity(), oracle.slotIdentity(), 'identity');
          if (identityDifference) numeric.push(identityDifference);
          const view = runtime.liveFrame();
          if (view.count !== a.order.length) numeric.push(`live count ${view.count} != snapshot ${a.order.length}`);
          for (let i = 0; i < view.count; i++) {
            const attachment = view.attachments[view.drawOrder[i]];
            const slot = a.order[i];
            if (attachment.slot !== slot.slot) numeric.push(`live slot ${attachment.slot} != snapshot ${slot.slot}`);
            const points = slot.kind === 'region' ? slot.corners : slot.vertices;
            for (let c = 0; c < points.length; c++) if (!Object.is(view.vertices[attachment.offset + c], points[c])) numeric.push(`live vertex ${attachment.slot}[${c}] differs`);
            for (let c = 0; c < 4; c++) if (!Object.is(view.tint[attachment.slotIndex * 4 + c], slot.tint[c])) numeric.push(`live tint ${attachment.slot}[${c}] differs`);
            const darkDifference = mismatch(attachment.dark, slot.dark ?? null, `live dark ${slot.slot}`);
            if (darkDifference) numeric.push(darkDifference);
            const clipDifference = mismatch(attachment.clip, slot.clip ?? null, `live clip ${slot.slot}`);
            if (clipDifference) numeric.push(clipDifference);
            const expected = b.order[i];
            if (expected) {
              const oracleDark = mismatch(attachment.dark, expected.dark ?? null, `oracle live dark ${slot.slot}`);
              if (oracleDark) numeric.push(oracleDark);
              const oracleClip = mismatch(attachment.clip, expected.clip ?? null, `oracle live clip ${slot.slot}`);
              if (oracleClip) numeric.push(oracleClip);
            }
            for (let j = 0; j < i; j++) {
              const previous = a.order[j], previousAttachment = view.attachments[view.drawOrder[j]];
              if (slot.clip && slot.clip === previous.clip && attachment.clip !== previousAttachment.clip) numeric.push(`live shared clip ${slot.slot} differs`);
            }
          }
          // The standing specs and runtime-corpus-browser both gate on numeric.
          if (mutant === 'none') {
            compareDrawMetadata(view, a, `drawMetadata selected (${runtime.poser}) step ${count} dt=${step}`, numeric);
            compareDrawMetadata(oracle.liveFrame(), b, `drawMetadata forced oracle step ${count} dt=${step}`, numeric);
          }
          try { Reflect.set(view.vertices, '0', 123); } catch (error) { readonly = String(error).includes('LIVE_FRAME_READONLY'); }
          const bounds = oracle.bounds();
          if (bounds) {
            const viewport = { x: Math.floor(bounds.x) - 2, y: Math.floor(bounds.y) - 2, width: Math.ceil(bounds.width) + 5, height: Math.ceil(bounds.height) + 5 };
            (runtime.renderer as CanvasRenderer).viewport = viewport;
            (oracle.renderer as CanvasRenderer).viewport = viewport;
            runtime.draw(); oracle.draw();
            const pa = pixels(runtime), pb = pixels(oracle);
            if (pa.length !== pb.length) numeric.push('pixel dimensions differ');
            else { pixelValues += pa.length; for (let i = 0; i < pa.length; i++) if (pa[i] !== pb[i]) pixelDifferences++; for (let i = 3; i < pb.length; i += 4) if (pb[i] > 0) contentPixels++; }
          }
          count++;
        }
        if (runtime.poser === 'runtime') {
          const productionRoot = document.createElement('div'); document.body.append(productionRoot);
          const production = new RigPlayer(productionRoot, assets, { mode: 'canvas', liveFrameChecks: false });
          try {
            production.play(animation.name);
            const before = production.liveFrame();
            const vertices = before.vertices, tint = before.tint, order = before.drawOrder, attachments = before.attachments;
            production.advance(0.1);
            const after = production.liveFrame();
            drawIdentity = before === after && vertices === after.vertices && tint === after.tint && order === after.drawOrder && attachments === after.attachments;
          } finally { production.dispose(); productionRoot.remove(); }
        } else drawIdentity = null; // Not measurable on the oracle fallback.
        rows.push({ animation: animation.name, poser: runtime.poser, frames: count, numeric, pixelDifferences, pixelValues, contentPixels, snapshotKept: JSON.stringify(held) === kept, stale, nestedStale, rendererStale, readonly, drawIdentity });
      } finally { runtime.dispose(); oracle.dispose(); roots.forEach(root => root.remove()); }
    }
    return { rig, rows };
  } finally { assets.dispose(); }
}

/** Dynamic metadata stays borrowed in live views and detached in snapshots. */
export async function runtimeMetadataProbe() {
  const results = [];
  for (const [rig, animation] of [['figure', 'tilted_moved'], ['duo', 'shift'], ['draw', 'reorder'], ['topology', 'swap']]) {
    const assets = await loadModel({ modelUrl: `/rigs/${rig}/skeleton.model.json` });
    const roots = [document.createElement('div'), document.createElement('div')];
    const players = [new RigPlayer(roots[0], assets, { liveFrameChecks: true }), new RigPlayer(roots[1], assets, { poser: 'oracle' })];
    try {
      players.forEach(player => player.play(animation));
      players.forEach(player => player.advance(.125));
      const snapshot = players[0].posedFrame(), kept = JSON.stringify(snapshot);
      const live = players[0].liveFrame();
      const clip = live.attachments[live.drawOrder[0]]?.clip;
      const polygon = clip?.polygon;
      const clips = snapshot.order.filter(slot => slot.clip).map(slot => slot.clip!);
      const shared = clips.length > 1 ? clips.every(value => value === clips[0]) : null;
      const filtered = players.map(player => player.posedFrame(slot => slot !== 'clip'));
      const filterDifference = mismatch(filtered[0], filtered[1]);
      const afterFilterDifference = mismatch(players[0].posedFrame(), players[1].posedFrame());
      let readonly = polygon === undefined;
      if (polygon) try { Reflect.set(polygon, '0', 10); } catch (error) { readonly = String(error).includes('LIVE_FRAME_READONLY'); }
      players.forEach(player => player.advance(.375));
      let nestedStale = polygon === undefined;
      if (polygon) try { void polygon[0]; } catch (error) { nestedStale = String(error).includes('LIVE_FRAME_STALE'); }
      results.push({ rig, poser: players[0].poser, shared, readonly, nestedStale,
        snapshotKept: kept === JSON.stringify(snapshot), filterDifference, afterFilterDifference,
        difference: mismatch(players[0].posedFrame(), players[1].posedFrame()) });
    } finally { players.forEach(player => player.dispose()); assets.dispose(); }
  }
  return results;
}

/** Check the actual metadata objects, including attachments outside the draw order. */
export async function liveAttachmentPropertiesProbe(rig: string, animation: string) {
  const hasFastProperties = new Function('attachment', 'return %HasFastProperties(attachment);') as (attachment: object) => boolean;
  const assets = await loadRig(rig, { regions: 'none' });
  try {
    // Checked leases wrap metadata in proxies; inspect the production objects.
    const player = new RigPlayer(document.createElement('div'), assets, { mode: 'canvas', liveFrameChecks: false });
    try {
      player.play(animation);
      const frame = player.liveFrame();
      let clipped = 0;
      for (let i = 0; i < frame.count; i++) {
        if (frame.attachments[frame.drawOrder[i]].clip !== null) clipped++;
      }
      const attachments = frame.attachments.map(attachment => ({
        slot: attachment.slot,
        placeholder: attachment.placeholder,
        fast: hasFastProperties(attachment),
      }));
      return { poser: player.poser, drawn: frame.count, clipped, attachments };
    } finally {
      player.dispose();
    }
  } finally {
    assets.dispose();
  }
}

/** Physics keeps the existing clock, clamp, replay and movement path by name. */
export async function runtimePhysicsPolicyProbe() {
  const assets = await loadModel({ modelUrl: '/rigs/cloth/skeleton.model.json' });
  const roots = [document.createElement('div'), document.createElement('div')];
  const players = [new RigPlayer(roots[0], assets), new RigPlayer(roots[1], assets, { poser: 'oracle' })];
  try {
    const rows: Array<{ operation: string; poser: string; difference: string | null; timeDifference: string | null }> = [];
    const record = (operation: string) => rows.push({ operation, poser: players[0].poser,
      difference: mismatch(players[0].posedFrame(), players[1].posedFrame()),
      timeDifference: mismatch(players[0].time, players[1].time) });
    for (const player of players) { player.timeScale = .5; player.play('hang', { loop: false }); }
    record('play nonloop');
    for (const dt of [.125, .375, 8]) { players.forEach(player => player.advance(dt)); record(`advance ${dt}`); }
    players.forEach(player => player.seek(.25)); record('seek backward');
    players.forEach(player => { player.moved({ x: 3, y: 1, rotation: 2 }); player.advance(1 / 60); }); record('moved');
    players.forEach(player => { player.skin = 'default'; player.advance(.125); }); record('skin replay');
    return rows;
  } finally { players.forEach(player => player.dispose()); assets.dispose(); }
}

/** The live adapter's changing clip must not invalidate a stationary mesh. */
export async function runtimeClipRendererProbe() {
  const assets = await loadModel({ modelUrl: '/rigs/figure/skeleton.model.json' });
  const root = document.createElement('div');
  root.style.clipPath = 'inset(0px)';
  document.body.append(root);
  const player = new RigPlayer(root, assets);
  const renderer = player.renderer as DomRenderer;
  const rows = [];
  try {
    for (const animation of ['tilted', 'tilted', 'tilted_moved', 'inverse', 'bare']) {
      player.play(animation, { loop: false });
      player.draw();
      rows.push({ animation, poser: player.poser, meshes: renderer.meshCount, reused: renderer.meshReuseCount,
        clipCount: renderer.clipCount, clipWrites: renderer.clipWriteCount, rootClip: root.style.clipPath,
        elementPaths: [...root.querySelectorAll<HTMLElement>('img,canvas')].map(element => element.style.clipPath),
        frameHasClip: player.posedFrame().order.some(slot => slot.clip !== undefined) });
    }
    return rows;
  } finally { player.dispose(); root.remove(); assets.dispose(); }
}

export async function liveFrameTransitions() {
  const assets = await loadModel({ modelUrl: '/rigs/turned/skeleton.model.json' });
  const root = document.createElement('div'); document.body.append(root);
  const runtime = new RigPlayer(root, assets, { mode: 'canvas', liveFrameChecks: true });
  try {
    const name = assets.animations[0].name;
    runtime.play(name);
    runtime.advance(0.35);
    const before = runtime.posedFrame();
    const live = runtime.liveFrame();
    const at = runtime.time;
    runtime.setAlpha(0, 0.5);
    const composedReason = runtime.poser;
    let oldStale = false;
    try { void live.count; } catch (error) { oldStale = String(error).includes('LIVE_FRAME_STALE'); }
    const composedTime = runtime.time;
    runtime.dispose();
    let disposed = false;
    try { runtime.liveFrame(); } catch (error) { disposed = String(error).includes('LIVE_FRAME_DISPOSED'); }
    return { beforeCount: before.order.length, at, composedTime, composedReason, oldStale, disposed };
  } finally { runtime.dispose(); root.remove(); assets.dispose(); }
}

/** Identity control: the test route supplies a null-keyed slot with no setup attachment. */
export async function liveFrameNullIdentity(plantOldCheck = false) {
  const assets = await loadModel({ modelUrl: '/rigs/turned/skeleton.model.json' });
  const roots = [document.createElement('div'), document.createElement('div')];
  roots.forEach(root => document.body.append(root));
  const runtime = new RigPlayer(roots[0], assets, { liveFrameChecks: true });
  const oracle = new RigPlayer(roots[1], assets, { poser: 'oracle' });
  try {
    runtime.play(assets.animations[0].name); oracle.play(assets.animations[0].name);
    if (plantOldCheck) Reflect.set(runtime, 'isSlotKeyedNullByTimeline', () => false);
    const rows = [];
    for (const time of [0, 0.125, 0.25, 0.5, 1.25]) {
      runtime.seek(time); oracle.seek(time);
      const actual = runtime.slotIdentity(), expected = oracle.slotIdentity();
      rows.push({ time, poser: runtime.poser, actual: actual.slots.find(slot => slot.slot === 's')?.reason,
        expected: expected.slots.find(slot => slot.slot === 's')?.reason, difference: mismatch(actual, expected, 'identity') });
    }
    return rows;
  } finally { runtime.dispose(); oracle.dispose(); assets.dispose(); roots.forEach(root => root.remove()); }
}
