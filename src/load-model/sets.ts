import type { CompiledDocument } from '@rig-c/core/core';
import { type FetchModel, fetchText, resolveAgainstModel } from './resources.js';

const SETS_SPECS = ['spine-parts-sets/1', 'rig-parts-sets/1'] as const;

/**
 * Keys `@rig-c/parts` writes that place nothing: `check --set` poses a set by
 * its `slots`, `hides` and `drawn` alone, so these are read past by name and
 * given no meaning here (#170, #195). `drawnLength` and `registration` record
 * how a skeleton-placed set's painting was measured; `threshold` is the
 * yaw/pitch band a pose dial switches a face set at; `focus` is the set's
 * authored focus point `[x, y]` in setup-pose coordinates (parts #722). Any
 * other key is refused by name.
 */
const SET_KEYS_NOT_POSED = ['drawnLength', 'registration', 'threshold', 'focus'] as const;
const SET_KEYS = ['slots', 'hides', 'drawn', ...SET_KEYS_NOT_POSED] as const;
const SETS_DOCUMENT_KEYS = ['spec', 'sets', 'threshold'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

interface ParsedSet {
  readonly name: string;
  readonly slots: Readonly<Record<string, string>>;
  readonly hides: readonly string[];
  readonly drawn?: Readonly<Record<string, number>>;
}

export function parseSets(text: string, where: string, doc: CompiledDocument): ReadonlyArray<ParsedSet> {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new Error(`${where}: not JSON — ${(error as Error).message}`);
  }
  if (!isRecord(raw)) {
    throw new Error(`${where}: sets document must be a JSON object`);
  }
  if (raw.spec !== SETS_SPECS[0] && raw.spec !== SETS_SPECS[1]) {
    throw new Error(
      `${where}: spec is ${JSON.stringify(raw.spec)}, not "${SETS_SPECS[0]}" or "${SETS_SPECS[1]}"`,
    );
  }
  for (const key of Object.keys(raw)) {
    if (!(SETS_DOCUMENT_KEYS as readonly string[]).includes(key)) {
      throw new Error(`${where}: unknown key ${JSON.stringify(key)} (known: ${SETS_DOCUMENT_KEYS.join(', ')})`);
    }
  }
  if (!isRecord(raw.sets) && !Array.isArray(raw.sets)) {
    throw new Error(`${where}: "sets" must be an object or an array`);
  }
  const knownSlots = new Set(doc.slots.map((slot) => slot.name));
  const knownBones = new Set(doc.bones.map((bone) => bone.name));
  const attachmentsBySlot = new Map<string, Set<string>>();
  for (const skin of doc.skins) {
    for (const [slotName, table] of Object.entries(skin.attachments)) {
      let set = attachmentsBySlot.get(slotName);
      if (!set) {
        set = new Set<string>();
        attachmentsBySlot.set(slotName, set);
      }
      for (const attName of Object.keys(table)) set.add(attName);
    }
  }

  const entries: Array<[string, Record<string, unknown>]> = [];
  if (Array.isArray(raw.sets)) {
    for (let i = 0; i < raw.sets.length; i++) {
      const item = raw.sets[i];
      if (!isRecord(item) || typeof item.name !== 'string' || item.name.length === 0) {
        throw new Error(`${where}: sets[${i}] must be an object with a non-empty "name"`);
      }
      entries.push([item.name, item]);
    }
  } else {
    for (const [name, item] of Object.entries(raw.sets)) {
      if (name.length === 0 || !isRecord(item)) {
        throw new Error(`${where}: set "${name}" must be an object`);
      }
      entries.push([name, item]);
    }
  }

  const out: ParsedSet[] = [];
  const seenNames = new Set<string>();
  for (const [name, item] of entries) {
    if (seenNames.has(name)) {
      throw new Error(`${where}: duplicate set "${name}"`);
    }
    seenNames.add(name);
    for (const key of Object.keys(item)) {
      if (Array.isArray(raw.sets) && key === 'name') continue;
      if (!(SET_KEYS as readonly string[]).includes(key)) {
        throw new Error(`${where}: set "${name}" has unknown key ${JSON.stringify(key)} (known: ${SET_KEYS.join(', ')})`);
      }
    }
    if (!isRecord(item.slots)) {
      throw new Error(`${where}: set "${name}" must have a "slots" object`);
    }
    const slots: Record<string, string> = {};
    for (const [slotName, attName] of Object.entries(item.slots)) {
      if (!knownSlots.has(slotName)) {
        throw new Error(`${where}: set "${name}" names unknown slot "${slotName}"`);
      }
      if (typeof attName !== 'string' || attName.length === 0) {
        throw new Error(`${where}: set "${name}" slot "${slotName}" attachment must be a non-empty string`);
      }
      if (!attachmentsBySlot.get(slotName)?.has(attName)) {
        throw new Error(`${where}: set "${name}" maps slot "${slotName}" to unknown attachment "${attName}"`);
      }
      slots[slotName] = attName;
    }
    const hides: string[] = [];
    if (item.hides !== undefined) {
      if (!Array.isArray(item.hides)) {
        throw new Error(`${where}: set "${name}" "hides" must be an array of slot names`);
      }
      for (const hidden of item.hides) {
        if (typeof hidden !== 'string' || hidden.length === 0) {
          throw new Error(`${where}: set "${name}" "hides" entries must be non-empty strings`);
        }
        if (!knownSlots.has(hidden)) {
          throw new Error(`${where}: set "${name}" hides unknown slot "${hidden}"`);
        }
        if (Object.prototype.hasOwnProperty.call(slots, hidden)) {
          throw new Error(`${where}: set "${name}" both replaces and hides slot "${hidden}"`);
        }
        if (!hides.includes(hidden)) hides.push(hidden);
      }
    }
    let drawn: Record<string, number> | undefined;
    if (item.drawn !== undefined) {
      if (!isRecord(item.drawn)) {
        throw new Error(`${where}: set "${name}" "drawn" must be an object of bone name → degrees`);
      }
      drawn = {};
      for (const [boneName, degrees] of Object.entries(item.drawn)) {
        if (!knownBones.has(boneName)) {
          throw new Error(`${where}: set "${name}" draws unknown bone "${boneName}"`);
        }
        if (typeof degrees !== 'number' || !Number.isFinite(degrees)) {
          throw new Error(`${where}: set "${name}" drawn bone "${boneName}" must be a finite number of degrees`);
        }
        drawn[boneName] = degrees;
      }
    }
    if (item.focus !== undefined) {
      if (
        !Array.isArray(item.focus) ||
        item.focus.length !== 2 ||
        typeof item.focus[0] !== 'number' ||
        !Number.isFinite(item.focus[0]) ||
        typeof item.focus[1] !== 'number' ||
        !Number.isFinite(item.focus[1])
      ) {
        throw new Error(`${where}: set "${name}" "focus" must be [x, y] of two finite numbers`);
      }
    }
    out.push(
      Object.freeze({
        name,
        slots: Object.freeze(slots),
        hides: Object.freeze(hides),
        ...(drawn === undefined || Object.keys(drawn).length === 0 ? {} : { drawn: Object.freeze(drawn) }),
      }),
    );
  }
  return Object.freeze(out);
}

export async function loadSets(
  fetchImpl: FetchModel,
  modelUrl: string,
  setsUrlOption: string | null | undefined,
  doc: CompiledDocument,
): Promise<ReadonlyArray<ParsedSet>> {
  if (setsUrlOption === null) return Object.freeze([]);
  if (typeof setsUrlOption === 'string') {
    const text = await fetchText(fetchImpl, setsUrlOption);
    return parseSets(text, setsUrlOption, doc);
  }
  const url = resolveAgainstModel('sets.json', modelUrl);
  let response: Response;
  try {
    response = await fetchImpl(url);
  } catch {
    return Object.freeze([]);
  }
  if (!response.ok) return Object.freeze([]);
  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.includes('text/html')) return Object.freeze([]);
  const text = await response.text();
  const trimmed = text.trimStart();
  if (trimmed.length === 0 || trimmed.startsWith('<')) return Object.freeze([]);
  // When an unconfigured fetch double echoes the model document back for every URL,
  // ignore it rather than mistaking the model document for sets.json.
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (isRecord(parsed) && typeof parsed.spec === 'string' && parsed.spec.startsWith('rigc-compiled/')) {
      return Object.freeze([]);
    }
  } catch {
    // Let parseSets report malformed JSON in a real sets.json.
  }
  return parseSets(text, url, doc);
}
