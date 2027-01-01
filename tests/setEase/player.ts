import type { RigPlayer as RigPlayerType, SlotIdentitySnapshot } from '../../src/index';

export const STEP = 1 / 60;

export const WAVE_BONES = ['sleeve_r0', 'sleeve_r1'];
export const WAVE_SET = 'wave_r';

/** A set call made as a caller would, the options argument absent when `options` is the string 'absent'. */
export function setSets(p: RigPlayerType, names: string[], options: unknown): void {
  if (options === 'absent') p.setSets(names);
  else (p.setSets as (n: string[], o: unknown) => void).call(p, names, options);
}

export function removeSet(p: RigPlayerType, name: string, options: unknown): void {
  if (options === 'absent') p.removeSet(name);
  else (p.removeSet as (n: string, o: unknown) => void).call(p, name, options);
}

export function normDeg(deg: number): number {
  let v = ((deg % 360) + 360) % 360;
  if (v > 180) v -= 360;
  return v;
}

/** `adjust` that records the named bones' locals as the pose leaves them (after the player's drawn rotations). */
export function recordLocals(p: RigPlayerType, bones: readonly string[]): Map<string, number> {
  const last = new Map<string, number>();
  p.adjust = (locals) => {
    for (const b of bones) last.set(b, locals.bone(b).rotation);
  };
  return last;
}

export function worldAngle(p: RigPlayerType, bone: string): number {
  const w = p.bone(bone);
  return (Math.atan2(w.c, w.a) * 180) / Math.PI;
}

export function identityKey(s: SlotIdentitySnapshot): string {
  return JSON.stringify(s.slots.map((x) => [x.slot, x.attachment, x.reason]));
}
