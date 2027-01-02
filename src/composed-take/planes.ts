import type { PosedClip, PosedFrame, PosedSlot } from '../posedFrame.js';
import type { ModelAssets, ReadDocument } from '../loadModel.js';
import { bindPlateTracks } from './plate-tracks.js';
import type { NamedPlanes, Plate } from './motion.js';

type Bindings = { background: readonly string[]; figure: readonly string[]; foreground?: readonly string[] };

interface ComposedPlane {
  slots: readonly string[];
  role: 'backdrop' | 'overlay' | 'figure';
  gain?: number;
  /** The bound region slot's direct root-child bone and its compiled translate timeline. */
  baked?: { bone: string };
}

type Planes = Readonly<Record<string, ComposedPlane>>;
type PlaneOptions = { planes?: Planes; slots?: Bindings; autoSweep?: object };
type PlaneError = new (code: 'COMPOSED_SLOT_PARTITION' | 'COMPOSED_CROSS_PLANE_CLIP' | 'COMPOSED_INVALID_DISPLACEMENT'
  | 'COMPOSED_BACKDROP_COVERAGE' | 'COMPOSED_PLATE_TRACK', detail: string) => Error;
const PLANES = ['background', 'figure', 'foreground'] as const;

function finiteList(values: number[], length: number): boolean {
  if (!Array.isArray(values) || values.length !== length) return false;
  for (let i = 0; i < length; i++) {
    if (!Object.hasOwn(values, i) || !Number.isFinite(values[i])) return false;
  }
  return true;
}

function validLayer(slot: PosedSlot): boolean {
  if (!slot || typeof slot !== 'object' || Array.isArray(slot)
    || !Object.hasOwn(slot, 'slot') || typeof slot.slot !== 'string'
    || !Object.hasOwn(slot, 'z') || !Number.isSafeInteger(slot.z) || slot.z < 0
    || !Object.hasOwn(slot, 'kind') || !Object.hasOwn(slot, 'blend')
    || !Object.hasOwn(slot, 'page') || typeof slot.page !== 'string'
    || !Object.hasOwn(slot, 'pma') || typeof slot.pma !== 'boolean'
    || !Object.hasOwn(slot, 'uvs') || !Array.isArray(slot.uvs)
    || !Object.hasOwn(slot, 'tint') || !finiteList(slot.tint, 4)
    || ('dark' in slot && (!Object.hasOwn(slot, 'dark') || (slot.dark !== undefined && !finiteList(slot.dark, 3))))
    || ('clip' in slot && !Object.hasOwn(slot, 'clip'))) return false;
  const { blend } = slot;
  if (blend !== 'Normal' && blend !== 'Additive' && blend !== 'Multiply' && blend !== 'Screen') return false;
  if (slot.kind === 'region') return Object.hasOwn(slot, 'corners') && finiteList(slot.corners, 8) && finiteList(slot.uvs, 8);
  if (slot.kind !== 'mesh' || !Object.hasOwn(slot, 'vertices') || !Array.isArray(slot.vertices)
    || slot.vertices.length % 2 || !finiteList(slot.vertices, slot.vertices.length) || !finiteList(slot.uvs, slot.vertices.length)
    || !Object.hasOwn(slot, 'triangles') || !Array.isArray(slot.triangles) || slot.triangles.length % 3) return false;
  for (let i = 0; i < slot.triangles.length; i++) {
    const index = slot.triangles[i];
    if (!Object.hasOwn(slot.triangles, i) || !Number.isInteger(index) || index < 0 || index * 2 >= slot.vertices.length) return false;
  }
  return true;
}

function validClip(clip: PosedClip): boolean {
  // Short or degenerate polygons still go through the renderer's skip rules.
  return !!clip && typeof clip === 'object' && !Array.isArray(clip)
    && Object.hasOwn(clip, 'inverse') && typeof clip.inverse === 'boolean'
    && Object.hasOwn(clip, 'convex') && typeof clip.convex === 'boolean'
    && Object.hasOwn(clip, 'polygon') && Array.isArray(clip.polygon)
    && clip.polygon.length % 2 === 0 && finiteList(clip.polygon, clip.polygon.length);
}

export function planeBindings(ComposedTakeError: PlaneError, backdropDefault: number) {
  function slotLists(assets: ModelAssets, options: PlaneOptions) {
    // A player with no explicit skin resolves attachments from the default skin.
    // Count drawable attachment kinds even when the take hides a slot at t=0.
    const { doc } = assets.document as ReadDocument;
    const skin = doc.skins.find(skin => skin.name === 'default');
    const drawable = new Set(doc.slots.filter(({ name }) => {
      if (!skin || !Object.hasOwn(skin.attachments, name)) return false;
      const entries = Object.values(skin.attachments[name] ?? {});
      return entries.some(({ kind }) => kind === 'region' || kind === 'mesh' || kind === 'linkedmesh');
    }).map(slot => slot.name));
    const named = options.planes;
    if ((named === undefined) === (options.slots === undefined)
      || !Object.hasOwn(options, named === undefined ? 'slots' : 'planes')) {
      throw new ComposedTakeError('COMPOSED_SLOT_PARTITION', 'declare either slots or named planes');
    }
    if (named !== undefined && (!named || typeof named !== 'object' || Array.isArray(named))) {
      throw new ComposedTakeError('COMPOSED_SLOT_PARTITION', 'named planes must be a record keyed by plane ID');
    }
    const entries: [string, readonly string[]][] = [];
    if (named !== undefined) {
      let backdrops = 0, figures = 0;
      for (const [id, plane] of Object.entries(named)) {
        if (!plane || typeof plane !== 'object' || Array.isArray(plane)
          || !Object.hasOwn(plane, 'role') || !Object.hasOwn(plane, 'slots')
          || ('gain' in plane && !Object.hasOwn(plane, 'gain')) || ('baked' in plane && !Object.hasOwn(plane, 'baked'))) {
          throw new ComposedTakeError('COMPOSED_SLOT_PARTITION', `${JSON.stringify(id)} needs an explicit plane record`);
        }
        if (plane.baked !== undefined && (!plane.baked || typeof plane.baked !== 'object' || Array.isArray(plane.baked)
          || !Object.hasOwn(plane.baked, 'bone') || typeof plane.baked.bone !== 'string')) {
          throw trackError(id, 'needs an explicit baked bone');
        }
        if (plane.role === 'backdrop') backdrops++;
        if (plane.role === 'figure') figures++;
        entries.push([id, plane.slots]);
      }
      if (backdrops !== 1 || figures !== 1) {
        throw new ComposedTakeError('COMPOSED_SLOT_PARTITION', 'named planes need one backdrop and one figure');
      }
    } else {
      const bindings = options.slots;
      if (!bindings || typeof bindings !== 'object' || Array.isArray(bindings)) {
        throw new ComposedTakeError('COMPOSED_SLOT_PARTITION', 'slots must be a record of slot lists');
      }
      for (const id of PLANES) {
        if (id === 'foreground' && bindings[id] === undefined) continue;
        if (!Object.hasOwn(bindings, id)) throw new ComposedTakeError('COMPOSED_SLOT_PARTITION', `${id} needs an explicit slot list`);
        entries.push([id, bindings[id]!]);
      }
    }
    // Validate each list just before binding it so the first bad slot wins.
    function* lists() {
      for (const [plane, slots] of entries) {
        const role = named?.[plane]?.role;
        if (named && (!plane.trim() || (role !== 'backdrop' && role !== 'overlay' && role !== 'figure'))) {
          throw new ComposedTakeError('COMPOSED_SLOT_PARTITION', `${JSON.stringify(plane)} needs a valid plane ID and role`);
        }
        if (!Array.isArray(slots) || (named ? slots.length === 0 : plane !== 'foreground' && slots.length === 0)) {
          throw new ComposedTakeError('COMPOSED_SLOT_PARTITION', `${plane} needs an explicit slot list`);
        }
        if (named && role !== 'figure' && slots.length !== 1) {
          throw new ComposedTakeError('COMPOSED_SLOT_PARTITION', `${plane} must bind exactly one compiled plate slot`);
        }
        yield { plane, slots: slots as readonly string[] };
      }
    }
    return { drawable, lists: lists() };
  }

  function trackError(id: string, detail: string): Error {
    return new ComposedTakeError('COMPOSED_PLATE_TRACK', `plane ${JSON.stringify(id)} ${detail}`);
  }

  function namedPlanes(assets: ModelAssets, options: PlaneOptions, animationName: string,
    inheritedGain: (backdropGain: number, baked: NonNullable<Plate['baked']>, reference: NonNullable<Plate['baked']>) => number,
  ): NamedPlanes | undefined {
    if (!options.planes) return undefined;
    const { doc, setupFrame, trackFor } = bindPlateTracks(assets.document as ReadDocument, animationName, trackError);
    const gains = new Map<string, number>();
    const plates: Plate[] = [];
    const figureSlots = new Set<string>();

    for (const [id, { role, slots, gain, baked }] of Object.entries(options.planes)) {
      if (gain !== undefined && !Number.isFinite(gain)) {
        throw new ComposedTakeError('COMPOSED_INVALID_DISPLACEMENT', `plane ${JSON.stringify(id)} needs a finite gain`);
      }
      if (role === 'figure') {
        if (baked !== undefined || (gain !== undefined && gain !== 0)) {
          throw trackError(id, 'must stay at focal gain 0 without a baked camera track');
        }
        gains.set(id, 0);
        for (const slot of slots) figureSlots.add(slot);
        continue;
      }

      const slot = doc.slots.find(slot => slot.name === slots[0])!;
      const region = setupFrame.order.find(drawn => drawn.slot === slot.name);
      if (region?.kind !== 'region') {
        throw new ComposedTakeError('COMPOSED_BACKDROP_COVERAGE', `plane ${JSON.stringify(id)} has no rigid setup quad (all edges)`);
      }
      const plate: Plate = { id, role, setup: region };
      plates.push(plate);
      if (gain !== undefined || role === 'backdrop') gains.set(id, gain ?? backdropDefault);
      if (role === 'overlay' && baked === undefined) continue;
      const track = trackFor(id, slot, baked);
      if (track !== undefined) plate.baked = track;
    }

    const backdrop = plates.find(plate => plate.role === 'backdrop')!;
    const backdropGain = gains.get(backdrop.id)!;
    const reference = backdrop.baked;
    if (options.autoSweep && plates.some(plate => plate.baked)) {
      throw trackError(backdrop.id, 'cannot combine a camera-only autoSweep with baked plate motion');
    }
    for (const { id, baked } of plates) {
      if (gains.has(id)) continue;
      // Compare X signs only at identical key times across the validated linear loops.
      const comparable = baked && reference && reference.horizontalRoot !== undefined && baked.horizontalRoot === reference.horizontalRoot
        && reference.amplitudeX > 0 && baked.amplitudeX > 0
        && baked.keys.length === reference.keys.length
        && baked.keys.every((key, i) => key.time === reference.keys[i].time
          && Math.sign(key.values[0]) === Math.sign(reference.keys[i].values[0]));
      const gain = comparable ? inheritedGain(backdropGain, baked, reference) : NaN;
      if (!Number.isFinite(gain)) {
        throw trackError(id, `needs an explicit gain for motion relative to backdrop plane ${JSON.stringify(backdrop.id)}`);
      }
      gains.set(id, gain);
    }
    const plateIndex = new Map(plates.map((plate, i) => [plate.id, i]));
    return { plates, plateIndex, backdrop: backdrop.id, figureSlots, gains };
  }

  function keyedPlaneGains(planes: Planes | undefined): ReadonlyMap<string, number> | undefined {
    if (!planes) return undefined;
    const gains = new Map<string, number>();
    for (const [id, { role, gain, baked }] of Object.entries(planes)) {
      if (gain !== undefined && !Number.isFinite(gain)) {
        throw new ComposedTakeError('COMPOSED_INVALID_DISPLACEMENT', `plane ${JSON.stringify(id)} needs a finite gain`);
      }
      if (role === 'figure' && (baked !== undefined || (gain !== undefined && gain !== 0))) {
        throw trackError(id, 'must stay at focal gain 0 without a baked camera track');
      }
      // Keyed draws retain all posed plate motion. Gains control only the
      // additive screen-space pointer and sweep layer.
      gains.set(id, gain ?? (role === 'backdrop' ? backdropDefault : 0));
    }
    return gains;
  }

  function bindPlanes(assets: ModelAssets, options: PlaneOptions, inheritedGain: Parameters<typeof namedPlanes>[3]) {
    const namedInput = options.planes !== undefined;
    const backdropPlane = Object.entries(options.planes ?? {}).find(([, plane]) => plane.role === 'backdrop')?.[0] ?? 'background';
    const legacyPlanes = new Map<string, NamedPlanes>();
    function planesFor(animation: string): NamedPlanes | undefined {
      if (!namedInput) return undefined;
      let named = legacyPlanes.get(animation);
      if (!named) {
        named = namedPlanes(assets, options, animation, inheritedGain)!;
        legacyPlanes.set(animation, named);
      }
      return named;
    }
    return { namedInput, backdropPlane, planesFor };
  }

  function bindSlots(assets: ModelAssets, options: PlaneOptions): Map<string, string> {
    const { drawable, lists } = slotLists(assets, options);
    const planes = new Map<string, string>();
    for (const { plane, slots } of lists) {
      for (let i = 0; i < slots.length; i++) {
        if (!Object.hasOwn(slots, i) || typeof slots[i] !== 'string') {
          throw new ComposedTakeError('COMPOSED_SLOT_PARTITION', `${plane} needs an explicit slot name at index ${i}`);
        }
        const slot = slots[i];
        if (!drawable.has(slot) || planes.has(slot)) {
          throw new ComposedTakeError('COMPOSED_SLOT_PARTITION', `${plane} has a non-drawable or duplicate slot ${JSON.stringify(slot)}`);
        }
        planes.set(slot, plane);
      }
    }
    const missing = [...drawable].filter(slot => !planes.has(slot));
    if (missing.length) {
      throw new ComposedTakeError('COMPOSED_SLOT_PARTITION', `unbound drawable slots ${missing.join(', ')}`);
    }
    return planes;
  }

  const seenSlots = new Set<string>();
  const clipPlanes = new Map<PosedClip, string>();

  function checkFrame(frame: PosedFrame, planes?: ReadonlyMap<string, string>, backdropPlane = 'background', allowSharedClip = false): PosedSlot[] {
    if (!frame || typeof frame !== 'object' || Array.isArray(frame) || !Object.hasOwn(frame, 'order') || !Array.isArray(frame.order)) {
      throw new ComposedTakeError('COMPOSED_SLOT_PARTITION', 'expected a posed frame with a draw order');
    }
    const checkDup = frame.order.length > 1;
    const backdrop: PosedSlot[] = [];
    try {
      for (let i = 0; i < frame.order.length; i++) {
        if (!Object.hasOwn(frame.order, i) || !validLayer(frame.order[i])) {
          throw new ComposedTakeError('COMPOSED_SLOT_PARTITION', `invalid posed layer at draw index ${i}`);
        }
        const slot = frame.order[i];
        const plane = planes ? planes.get(slot.slot) : '';
        if (plane === undefined || (checkDup && seenSlots.has(slot.slot))) {
          throw new ComposedTakeError('COMPOSED_SLOT_PARTITION', `unbound or repeated posed slot ${JSON.stringify(slot.slot)}`);
        }
        if (checkDup) seenSlots.add(slot.slot);
        if (slot.clip !== undefined) {
          const owner = clipPlanes.get(slot.clip);
          if (owner === undefined) {
            if (!validClip(slot.clip)) {
              throw new ComposedTakeError('COMPOSED_SLOT_PARTITION', `invalid clip at ${JSON.stringify(slot.slot)}`);
            }
            clipPlanes.set(slot.clip, plane);
          }
          if (!allowSharedClip) {
            if (owner !== undefined && owner !== plane) {
              throw new ComposedTakeError('COMPOSED_CROSS_PLANE_CLIP', `one clip covers ${owner} and ${plane} at ${JSON.stringify(slot.slot)}`);
            }
          }
        }
        if (plane === backdropPlane) backdrop.push(slot);
      }
    } finally {
      if (seenSlots.size) seenSlots.clear();
      if (clipPlanes.size) clipPlanes.clear();
    }
    return backdrop;
  }

  return { bindSlots, checkFrame, bindPlanes, keyedPlaneGains };
}
