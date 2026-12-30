import { RigPlayer, type SlotIdentityReason, type SlotIdentitySnapshot } from '../../../src/index';
import { type PosedFrame } from '../../../src/posedFrame';

export const checkCoherence = (
  label: string,
  player: RigPlayer,
  snap: SlotIdentitySnapshot,
  frame: PosedFrame,
  expectedAttachments?: Readonly<Record<string, { attachment: string | null; reason: SlotIdentityReason | null }>>,
): string[] => {
  const diffs: string[] = [];
  if (snap.generation !== player.generation) {
    diffs.push(`${label}: snap.generation=${snap.generation} != player.generation=${player.generation}`);
  }
  if (frame.generation !== snap.generation) {
    diffs.push(`${label}: frame.generation=${String(frame.generation)} != snap.generation=${snap.generation}`);
  }
  if (snap.set !== player.set) {
    diffs.push(`${label}: snap.set=${String(snap.set)} != player.set=${String(player.set)}`);
  }
  if (snap.skin !== (player.skin ?? null)) {
    diffs.push(`${label}: snap.skin=${String(snap.skin)} != player.skin=${String(player.skin ?? null)}`);
  }
  for (let i = 0; i < snap.slots.length; i++) {
    const s = snap.slots[i];
    if (s.z !== i) {
      diffs.push(`${label}: slot "${s.slot}" z=${s.z} != index ${i}`);
    }
    if (s.reason === null) {
      if (s.attachment === null || s.skin === null) {
        diffs.push(`${label}: drawn slot "${s.slot}" has null attachment/skin`);
      }
    } else {
      if (s.attachment !== null || s.skin !== null) {
        diffs.push(`${label}: hidden slot "${s.slot}" (${s.reason}) has non-null attachment=${String(s.attachment)} skin=${String(s.skin)}`);
      }
    }
    if (expectedAttachments && s.slot in expectedAttachments) {
      const exp = expectedAttachments[s.slot];
      if (s.attachment !== exp.attachment) {
        diffs.push(`${label}: slot "${s.slot}" attachment=${String(s.attachment)} != expected=${String(exp.attachment)}`);
      }
      if (s.reason !== exp.reason) {
        diffs.push(`${label}: slot "${s.slot}" reason=${String(s.reason)} != expected=${String(exp.reason)}`);
      }
    }
  }
  const drawnInSnap = snap.slots.filter((s) => s.reason === null);
  if (drawnInSnap.length !== frame.order.length) {
    diffs.push(`${label}: drawnInSnap.length=${drawnInSnap.length} != frame.order.length=${frame.order.length}`);
  } else {
    const doc = (player as unknown as { view: { skins: ReadonlyArray<{ name: string; attachments: Record<string, Record<string, { path?: string }>> }> } }).view;
    for (let i = 0; i < drawnInSnap.length; i++) {
      const s = drawnInSnap[i];
      const f = frame.order[i];
      if (s.slot !== f.slot || s.z !== f.z) {
        diffs.push(`${label}: drawn[${i}] snap=(${s.slot}, z=${s.z}) != frame=(${f.slot}, z=${f.z})`);
      }
      const attEntry = s.skin && s.attachment ? doc.skins.find((sk) => sk.name === s.skin)?.attachments[s.slot]?.[s.attachment] : undefined;
      const expectedRegion = attEntry?.path ?? s.attachment;
      if (f.kind === 'region' && expectedRegion !== f.region) {
        diffs.push(`${label}: slot "${s.slot}" snap.attachment=${String(s.attachment)} != frame.region=${f.region}`);
      }
    }
  }
  return diffs;
};

export const cloneSnap = (s: SlotIdentitySnapshot): SlotIdentitySnapshot => ({
  generation: s.generation,
  set: s.set,
  sets: s.sets,
  skin: s.skin,
  slots: s.slots.map((entry) => ({ ...entry })),
});
