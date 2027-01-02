import type { CompiledDocument } from '@rig-c/core/core';

const SCOPE_FIELDS = ['bone', 'subtree', 'constraints'] as const;
const MOTION_FIELDS = ['translation', 'rotation'] as const;
const TRANSLATION_FIELDS = ['x', 'y'] as const;
const ROTATION_FIELDS = ['degrees', 'pivot'] as const;

function safeText(value: unknown): string {
  if (typeof value === 'symbol') return value.toString();
  try {
    return String(value);
  } catch {
    return '[object null]';
  }
}

function assertMotionObject(value: unknown, fields: readonly string[], where: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error(`physicsMoved: ${where} must be an object`);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || !fields.includes(key)) throw new Error(`physicsMoved: unknown ${where} field ${safeText(key)}`);
  }
  return value as Record<string, unknown>;
}

function assertFiniteNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`physicsMoved: ${field} must be a finite number, got ${safeText(value)}`);
  return value;
}

function ownProperty(value: object, key: PropertyKey): unknown {
  return Object.hasOwn(value, key) ? Reflect.get(value, key) : undefined;
}

export function resolveMotion(view: CompiledDocument, scope: unknown, motion: unknown) {
  const selection = assertMotionObject(scope, SCOPE_FIELDS, 'scope');
  const keys = Object.getOwnPropertyNames(selection);
  if (keys.length !== 1) throw new Error('physicsMoved: scope must name exactly one of bone, subtree, constraints');
  const kind = keys[0];
  let names: string[];
  if (kind === 'constraints') {
    const constraints = ownProperty(selection, 'constraints');
    if (!Array.isArray(constraints)) throw new Error('physicsMoved: constraints must be an array of exact physics names');
    const seen = new Set<string>();
    names = [];
    for (let index = 0, length = constraints.length; index < length; index++) {
      const name = ownProperty(constraints, index);
      if (typeof name !== 'string') throw new Error(`physicsMoved: constraint name ${safeText(name)} must be a string`);
      if (seen.has(name)) continue;
      let matched = view.constraints.find((c) => c.kind === 'physics' && c.name === name);
      if (matched === undefined) matched = view.constraints.find((c) => c.name === name);
      if (matched === undefined) throw new Error(`physicsMoved: no constraint ${JSON.stringify(name)}`);
      if (matched.kind !== 'physics') throw new Error(`physicsMoved: constraint ${JSON.stringify(name)} is ${matched.kind}, not physics`);
      seen.add(name);
      names.push(name);
    }
  } else {
    const name = ownProperty(selection, kind);
    const parents = new Map<string, string | undefined>();
    for (let i = 0; i < view.bones.length; i++) {
      const bone = view.bones[i];
      parents.set(bone.name, bone.parent);
    }
    if (typeof name !== 'string' || !parents.has(name)) throw new Error(`physicsMoved: no bone ${JSON.stringify(name)}`);
    const maxDepth = view.bones.length;
    names = [];
    for (let i = 0; i < view.constraints.length; i++) {
      const c = view.constraints[i];
      if (c.kind !== 'physics') continue;
      const bone = (c.record as { bone?: string } | undefined)?.bone;
      let match = false;
      if (kind === 'bone') {
        match = bone === name;
      } else {
        let steps = 0;
        for (let at = bone; at !== undefined && steps <= maxDepth; at = parents.get(at), steps++) {
          if (at === name) {
            match = true;
            break;
          }
        }
      }
      if (match) names.push(c.name);
    }
  }
  const input = assertMotionObject(motion, MOTION_FIELDS, 'motion');
  const motionKeys = Object.getOwnPropertyNames(input);
  if (motionKeys.length !== 1) throw new Error('physicsMoved: motion must name exactly one of translation, rotation');
  let x: number, y: number, degrees: number | undefined;
  if (motionKeys[0] === 'translation') {
    const t = assertMotionObject(ownProperty(input, 'translation'), TRANSLATION_FIELDS, 'translation');
    x = assertFiniteNumber(ownProperty(t, 'x'), 'translation.x');
    y = assertFiniteNumber(ownProperty(t, 'y'), 'translation.y');
  } else {
    const r = assertMotionObject(ownProperty(input, 'rotation'), ROTATION_FIELDS, 'rotation');
    degrees = assertFiniteNumber(ownProperty(r, 'degrees'), 'rotation.degrees');
    const pivot = ownProperty(r, 'pivot');
    if (!Array.isArray(pivot) || pivot.length !== 2) throw new Error('physicsMoved: rotation.pivot must be two finite world coordinates');
    x = assertFiniteNumber(ownProperty(pivot, 0), 'rotation.pivot[0]');
    y = assertFiniteNumber(ownProperty(pivot, 1), 'rotation.pivot[1]');
  }
  // Validate even zero/before-play calls, then preserve the exact no-op path.
  if (names.length === 0 || (degrees === undefined ? x === 0 && y === 0 : degrees === 0)) return null;
  return { names, x, y, degrees };
}
