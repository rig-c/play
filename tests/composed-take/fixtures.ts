import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import type { TranslationDial } from '../composed-take-harness.js';

export const FIXTURES = 'tests/fixtures/composed-direction';
export const model = (name: string) => `/${FIXTURES}/${name}/skeleton.model.json`;
export const SLOTS = {
  background: ['backdrop'],
  figure: ['actor:background', 'actor:torso', 'actor:lantern', 'actor:face', 'actor:eye_r', 'actor:eye_l'],
  foreground: ['foreground'],
} as const;
export const STAGE = { x: -64, y: 0, width: 128, height: 128 };

export async function alterModel(page: Page, name: string, change: (doc: CompiledControl) => void, alphaHole?: { region: string; offset: number }): Promise<string> {
  const [sourceDoc, sourcePng] = await Promise.all([
    readFile(join(FIXTURES, 'overscan/skeleton.model.json'), 'utf8'),
    readFile(join(FIXTURES, 'overscan/skeleton.png')),
  ]);
  const doc = JSON.parse(sourceDoc) as CompiledControl;
  change(doc);
  // Give every derived document its own in-memory inputs. Both the embed and
  // the ordinary player still go through loadModel and the browser image decoder.
  return page.evaluate(async ({ doc, source, name, alphaHole }) => {
    let pageUrl = source;
    if (alphaHole) {
      const plate = doc.pages[0].regions.find(region => region.name === alphaHole.region);
      if (!plate) throw new Error(`Missing atlas region ${alphaHole.region} for the alpha-hole control`);
      const image = new Image();
      image.src = source;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext('2d')!;
      context.drawImage(image, 0, 0);
      context.clearRect(plate.x + alphaHole.offset, plate.y + alphaHole.offset, 8, 8);
      pageUrl = canvas.toDataURL();
    }
    doc.pages[0].name = pageUrl;
    return URL.createObjectURL(new File([JSON.stringify(doc)], `${name}.model.json`, { type: 'application/json' }));
  }, { doc, source: `data:image/png;base64,${sourcePng.toString('base64')}`, name, alphaHole });
}

interface CompiledControl {
  stage?: { x: number; y: number; width: number; height: number } | null;
  bones: { name: string; parent?: string; x: number; y: number }[];
  slots: { name: string; bone?: string; setup?: string }[];
  animations: { name: string; duration: number; bones: { name: string; timelines: object[] }[]; slots?: { name: string }[] }[];
  constraints: { kind: string; name: string; bone: string; [parameter: string]: string | number | boolean }[];
  skins: { attachments: Record<string, Record<string, CompiledRegion | CompiledClip>> }[];
  pages: { name: string; regions: { name: string; x: number; y: number; width: number; height: number }[] }[];
  editorOrder: { skins: { name: string; slots: string[] }[]; animations: string[] };
  rig?: { slotOrder: string[] };
}

interface CompiledRegion {
  kind: 'region';
  path: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface CompiledClip {
  kind: 'clipping';
  end: string;
  convex: true;
  vertexCount: number;
  vertices: { weighted: false; xy: number[] };
}

export function attachmentClip(page: Page, crossPlane: boolean, stage?: typeof STAGE) {
  return alterModel(page, crossPlane ? 'cross-plane' : 'figure-clip', doc => {
    if (stage) doc.stage = stage;
    const name = 'test-attachment-clip';
    doc.slots.splice(crossPlane ? 0 : 1, 0, { name, bone: 'root', setup: name });
    doc.rig?.slotOrder.splice(crossPlane ? 0 : 1, 0, name);
    doc.editorOrder.skins.find(skin => skin.name === 'default')!.slots.push(name);
    doc.skins[0].attachments[name] = {
      [name]: {
        kind: 'clipping', end: 'actor:eye_l', convex: true, vertexCount: 4,
        vertices: { weighted: false, xy: [-40, 20, 30, 20, 30, 103, -40, 103] },
      },
    };
  });
}

export async function withoutForeground(page: Page) {
  return alterModel(page, 'without-foreground', doc => {
    doc.slots = doc.slots.filter(slot => slot.name !== 'foreground');
    for (const skin of doc.skins) delete skin.attachments.foreground;
    for (const skin of doc.editorOrder.skins) skin.slots = skin.slots.filter(slot => slot !== 'foreground');
    for (const animation of doc.animations) {
      animation.bones = animation.bones.filter(row => row.name !== 'foreground');
      if (animation.slots) animation.slots = animation.slots.filter(row => row.name !== 'foreground');
    }
    if (doc.rig) doc.rig.slotOrder = doc.rig.slotOrder.filter(name => name !== 'foreground');
  });
}

export async function shortPlate(page: Page, axis: 'x' | 'y') {
  return alterModel(page, `short-${axis}`, doc => {
    const plate = doc.skins[0].attachments.backdrop.backdrop as { width: number; height: number };
    if (axis === 'x') plate.width = 146;
    else plate.height = 146;
  });
}

export function transparentPlate(page: Page) {
  return alterModel(page, 'transparent', () => {}, { region: 'scene-plate.0', offset: 25 });
}

export const TABLES_SLOT = 'tables';
export const NAMED_PLANES = {
  backdrop: { role: 'backdrop', slots: SLOTS.background, baked: { bone: 'backdrop' } },
  tables: { role: 'overlay', slots: [TABLES_SLOT], baked: { bone: 'tables' } },
  figure: { role: 'figure', slots: SLOTS.figure },
  foreground: { role: 'overlay', slots: SLOTS.foreground, gain: 0.55 },
} as const;
export const NAMED_IDS = Object.keys(NAMED_PLANES) as (keyof typeof NAMED_PLANES)[];
export const STILL_PLANES = {
  ...NAMED_PLANES,
  backdrop: { role: 'backdrop', slots: SLOTS.background },
  tables: { role: 'overlay', slots: [TABLES_SLOT], gain: -0.55 * 28 / 24 },
} as const;

type FourPlaneVariant = 'still' | 'live-physics' | 'left-edge' | 'alpha-hole' | 'tables-edge' | 'covered-hole' | 'visible-hole'
  | 'opposite-tables-track' | 'no-dials' | 'turn-dials';

export const TRANSLATION_DIALS = [
  { bone: 'synthetic:yaw_dial', channel: 'x', range: 8, setup: 1.25, slot: 'actor:face', turn: 18, baked: 4 },
  { bone: 'synthetic:pitch_dial', channel: 'y', range: 16, setup: 3.25, slot: 'actor:lantern', turn: 24 },
  { bone: 'synthetic:body_yaw_dial', channel: 'x', range: 32, setup: -1.5, slot: 'actor:background', turn: 12, baked: -8 },
] as const satisfies readonly (TranslationDial & { range: number; setup: number; slot: string; turn: number; baked?: number })[];

function addTurnDials(doc: CompiledControl, idle: CompiledControl['animations'][number]): void {
  const template = doc.animations.find(animation => animation.name === 'actor:body_turn')!;
  for (const dial of TRANSLATION_DIALS) {
    const { bone, channel, range, setup, slot, turn } = dial;
    const target = `${bone}-target`;
    const animation = `${bone}-turn`;
    doc.bones.push({ name: bone, parent: 'root', x: 0, y: 0, [channel]: setup });
    doc.bones.push({ name: target, parent: 'actor:body', x: 0, y: 0 });
    doc.slots.find(row => row.name === slot)!.bone = target;
    doc.constraints.push({
      kind: 'slider', name: animation, animation, declaredIn: 'rig', bone, property: channel,
      local: true, from: -range, scale: 1 / range, max: 2 * range,
    });
    doc.animations.push({ ...template, name: animation, duration: 2, bones: [{ name: target, timelines: [{
      name: 'rotate', keys: [{ time: 0, value: -turn }, { time: 2, value: turn }],
    }] }] });
    doc.editorOrder.animations.push(animation);
    if ('baked' in dial) {
      idle.bones.push({ name: bone, timelines: [{ name: `translate${channel}`, keys: [
        { time: 0, value: 0 }, { time: 2, value: dial.baked }, { time: 4, value: 0 },
      ] }] });
    }
  }
}

export function fourPlaneModel(page: Page, variant?: FourPlaneVariant) {
  const composite = variant === 'covered-hole' || variant === 'visible-hole';
  return alterModel(page, `four-plane${variant ? `-${variant}` : ''}`, doc => {
    const attachments = doc.skins[0].attachments;
    const backdrop = attachments.backdrop.backdrop as CompiledRegion;
    backdrop.width = variant === 'left-edge' ? 240 : 320;
    backdrop.x = variant === 'left-edge' ? 48 : 0;
    const foreground = attachments.foreground.foreground as CompiledRegion;
    attachments[TABLES_SLOT] = {
      [TABLES_SLOT]: composite
        // The center of the diamond is opaque. Moving it below the same
        // base hole leaves the composite geometry valid but exposes the hole.
        ? { ...foreground, x: 0, y: variant === 'covered-hole' ? 64 : 16, width: 112, height: 48 }
        : { ...foreground, width: variant === 'tables-edge' ? 0 : 12, height: 12 },
    };
    doc.bones.push({ name: 'tables', parent: 'root', x: 0, y: 0 });
    doc.slots.splice(1, 0, { name: TABLES_SLOT, bone: 'tables', setup: TABLES_SLOT });
    doc.rig?.slotOrder.splice(1, 0, TABLES_SLOT);
    doc.editorOrder.skins.find(skin => skin.name === 'default')!.slots.push(TABLES_SLOT);
    const idle = doc.animations.find(animation => animation.name === 'idle')!;
    if (variant !== 'still' && !composite) {
      for (const [name, amplitude] of [['backdrop', 24], ['tables', variant === 'opposite-tables-track' ? -28 : 28]] as const) {
        idle.bones.push({ name, timelines: [{
          name: 'translate', keys: [0, amplitude, 0, -amplitude, 0].map((x, time) => ({ time, x, y: 0 })),
        }] });
      }
    }
    if (variant === 'live-physics') {
      idle.bones.push({ name: 'actor:body_yaw_dial', timelines: [{
        name: 'rotate', keys: [{ time: 0, value: 0 }, { time: 1, value: -12 }, { time: 4, value: 0 }],
      }] });
      doc.constraints.push({
        kind: 'physics', name: 'actor:follow', declaredIn: 'rig', bone: 'actor:body', x: 1, wind: 30, strength: 35,
      });
    }
    if (variant === 'no-dials' || variant === 'turn-dials') doc.constraints = [];
    if (variant === 'turn-dials') addTurnDials(doc, idle);
  }, variant === 'alpha-hole' || composite ? { region: 'scene-plate.0', offset: 75 } : undefined);
}
