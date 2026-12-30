import { RigPlayer, type ModelAssets } from '../../../src/index';
import { type ReadDocument } from '../../../src/loadModel';
import { type CanvasRenderer } from '../../../src/CanvasRenderer';
import { type SlotIdentityProbeResult } from './types';

export function checkHeldReads(root: HTMLElement, cloth: ModelAssets): SlotIdentityProbeResult['heldRead1000'] {
  // 3. Bar 2: Reading slotIdentity() 1000x on a held pose changes no pixel and no physics word
  let heldPoses = 0;
  const heldPlayer = new RigPlayer(root, cloth, {
    mode: 'canvas',
    adjust: () => {
      heldPoses++;
    },
  });
  const heldRenderer = heldPlayer.renderer as CanvasRenderer;
  heldRenderer.backend = 'canvas2d';
  heldRenderer.pixelRatio = 1;
  heldRenderer.viewport = { x: -120, y: -220, width: 240, height: 260 };
  heldPlayer.play('hang');
  heldPlayer.advance(0.5);
  heldPlayer.draw();

  const readCanvasBytes = (r: CanvasRenderer): Uint8ClampedArray => {
    const ctx = r.canvas.getContext('2d');
    if (!ctx) throw new Error('no 2d context');
    return new Uint8ClampedArray(ctx.getImageData(0, 0, r.canvas.width, r.canvas.height).data);
  };

  const PHYSICS_KEYS = [
    'pending', 'lastTime', 'remaining', 'ux', 'uy', 'cx', 'cy', 'tx', 'ty',
    'xOffset', 'xLag', 'xVelocity', 'yOffset', 'yLag', 'yVelocity',
    'rotateOffset', 'rotateLag', 'rotateVelocity', 'scaleOffset', 'scaleLag', 'scaleVelocity',
  ] as const;
  type PhysState = Record<(typeof PHYSICS_KEYS)[number], number | boolean>;
  interface PhysCtx {
    phase: string;
    time: number;
    last: number;
    states: Map<string, PhysState>;
  }
  const readPhys = (p: RigPlayer): PhysCtx => {
    const internal = p as unknown as { track: { track: { ctx: PhysCtx } } | null };
    const ctx = internal.track?.track.ctx;
    if (!ctx) throw new Error('missing physics ctx');
    const states = new Map<string, PhysState>();
    for (const [k, v] of ctx.states) states.set(k, { ...v });
    return { phase: ctx.phase, time: ctx.time, last: ctx.last, states };
  };
  const clothBoneNames = (cloth.document as ReadDocument).doc.bones.map((b) => b.name);
  const readBones = (p: RigPlayer): number[] =>
    clothBoneNames.flatMap((name) => {
      const b = p.bone(name);
      return [b.x, b.y, b.a, b.b, b.c, b.d, b.rotationX, b.rotationY, b.scaleX, b.scaleY];
    });

  const pixelsBefore = readCanvasBytes(heldRenderer);
  const physBefore = readPhys(heldPlayer);
  const bonesBefore = readBones(heldPlayer);
  const genBefore = heldPlayer.generation;
  heldPoses = 0;

  const firstSnap = heldPlayer.slotIdentity();
  let allSameRef = true;
  for (let i = 0; i < 1000; i++) {
    const s = heldPlayer.slotIdentity();
    if (s !== firstSnap) allSameRef = false;
  }

  const extraPoses = heldPoses;
  const generationChanged = heldPlayer.generation !== genBefore;
  const isFrozen =
    Object.isFrozen(firstSnap) &&
    Object.isFrozen(firstSnap.slots) &&
    firstSnap.slots.every((s) => Object.isFrozen(s));

  // Re-draw after 1000 reads to verify pixels on canvas are untouched
  heldPlayer.draw();
  const pixelsAfter = readCanvasBytes(heldRenderer);
  let pixelDiffs = 0;
  for (let i = 0; i < pixelsBefore.length; i++) {
    if (pixelsBefore[i] !== pixelsAfter[i]) pixelDiffs++;
  }

  const physAfter = readPhys(heldPlayer);
  const physicsDiffs: string[] = [];
  if (physAfter.phase !== physBefore.phase) physicsDiffs.push(`phase=${physAfter.phase}`);
  if (!Object.is(physAfter.time, physBefore.time)) physicsDiffs.push(`time=${physAfter.time}`);
  if (!Object.is(physAfter.last, physBefore.last)) physicsDiffs.push(`last=${physAfter.last}`);
  for (const [name, exp] of physBefore.states) {
    const act = physAfter.states.get(name);
    if (!act) {
      physicsDiffs.push(`${name}=missing`);
      continue;
    }
    for (const key of PHYSICS_KEYS) {
      if (!Object.is(act[key], exp[key])) {
        physicsDiffs.push(`${name}.${key}=${String(act[key])} != ${String(exp[key])}`);
      }
    }
  }

  const bonesAfter = readBones(heldPlayer);
  let boneDiffs = 0;
  for (let i = 0; i < bonesBefore.length; i++) {
    if (!Object.is(bonesBefore[i], bonesAfter[i])) boneDiffs++;
  }
  heldPlayer.dispose();
  return {
    pixelDiffs,
    physicsDiffs,
    boneDiffs,
    extraPoses,
    generationChanged,
    allSameRef,
    isFrozen,
  };
}
