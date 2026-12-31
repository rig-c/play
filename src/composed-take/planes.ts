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

export function planeBindings(ComposedTakeError: PlaneError, backdropDefault: number) {
  function slotLists(assets: ModelAssets, options: PlaneOptions) {
    // A player with no explicit skin resolves attachments from the default skin.
    // Count drawable attachment kinds even when the take hides a slot at t=0.
    const { doc } = assets.document as ReadDocument;
    const skin = doc.skins.find(skin => skin.name === 'default');
    const drawable = new Set(doc.slots.filter(({ name }) => {
      const entries = Object.values(skin?.attachments[name] ?? {});
      return entries.some(({ kind }) => kind === 'region' || kind === 'mesh' || kind === 'linkedmesh');
    }).map(slot => slot.name));
    const named = options.planes;
    if ((named === undefined) === (options.slots === undefined)) {
      throw new ComposedTakeError('COMPOSED_SLOT_PARTITION', 'declare either slots or named planes');
    }
    if (named !== undefined && (!named || typeof named !== 'object' || Array.isArray(named))) {
      throw new ComposedTakeError('COMPOSED_SLOT_PARTITION', 'named planes must be a record keyed by plane ID');
    }
    const entries = named === undefined
      ? PLANES.map(id => [id, options.slots?.[id]] as const).filter(([id, slots]) => id !== 'foreground' || slots !== undefined)
      : Object.entries(named).map(([id, plane]) => [id, plane?.slots] as const);
    if (named !== undefined) {
      const records = Object.values(named);
      if (records.filter(record => record?.role === 'backdrop').length !== 1
        || records.filter(record => record?.role === 'figure').length !== 1) {
        throw new ComposedTakeError('COMPOSED_SLOT_PARTITION', 'named planes need one backdrop and one figure');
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
    return { plates, backdrop: backdrop.id, figureSlots, gains };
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
      for (const slot of slots) {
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

  function checkFrame(frame: PosedFrame, planes: ReadonlyMap<string, string>, backdropPlane = 'background', allowSharedClip = false): PosedSlot[] {
    const seen = new Set<string>();
    const clipPlanes = new Map<PosedClip, string>();
    const backdrop: PosedSlot[] = [];
    for (const slot of frame.order) {
      const plane = planes.get(slot.slot);
      if (plane === undefined || seen.has(slot.slot)) {
        throw new ComposedTakeError('COMPOSED_SLOT_PARTITION', `unbound or repeated posed slot ${JSON.stringify(slot.slot)}`);
      }
      seen.add(slot.slot);
      if (slot.clip && !allowSharedClip) {
        const owner = clipPlanes.get(slot.clip);
        if (owner !== undefined && owner !== plane) {
          throw new ComposedTakeError('COMPOSED_CROSS_PLANE_CLIP', `one clip covers ${owner} and ${plane} at ${JSON.stringify(slot.slot)}`);
        }
        clipPlanes.set(slot.clip, plane);
      }
      if (plane === backdropPlane) backdrop.push(slot);
    }
    return backdrop;
  }

  return { bindSlots, checkFrame, bindPlanes, keyedPlaneGains };
}
