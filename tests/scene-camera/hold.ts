import { bindSceneCamera, mountComposedTake, renderSceneCameraFrame } from '../../src/composed-take.js';
import { type CanvasRenderer, RigPlayer } from '../../src/index.js';
import { capture, type Draw, output, readback, vertices } from './capture.js';
import { figure, stage } from './mount.js';
import { readBinding, refusal, required } from './source.js';
import type { MountOptions, Move, Source } from './types.js';

// The scene-hold probe shares the existing capture and loader. Its independent
// stock player never installs the mount's scene or pointer local adjustment.
type HoldOptions = Pick<MountOptions, 'animation' | 'loop' | 'camera' | 'maxDisplacement' | 'pointerTurn' | 'autoSweep'>
  & Pick<Parameters<typeof mountComposedTake>[1], 'hoverHold' | 'transitionMs'> & Source & {
  pointerScenePhase?: 'horizontal';
  bakedPlates?: boolean;
  legacySlots?: boolean;
};
type HoldAction = Move & {
  pointerEvent?: 'pointerenter' | 'pointermove' | 'pointerleave' | 'pointerdown' | 'pointercancel';
  pointerType?: 'mouse' | 'touch';
  cameraElapsed?: number;
  timeScale?: number;
  externalAdjust?: boolean;
};
type HoldClock = { animation: string; loop: boolean; poseTime: number; sceneTime: number };
const placement = 'actor:placement';
const life = 'actor:body_ctl';
const holdBones = ['backdrop', 'foreground', placement, life];
const origins = (player: RigPlayer) => Object.fromEntries(holdBones.map(name => {
  const { x, y } = player.bone(name);
  return [name, [x, y]];
}));

// Recover the camera from the stock world quad and the corners sent to the
// renderer. The phase readout and report sampler do not enter this measurement.
function measureFixedView(player: RigPlayer, draw: Draw) {
  const slot = player.posedFrame(['backdrop']).order[0];
  const projected = required(draw.slots.find(row => row.name === 'backdrop') ?? null, 'drawn backdrop');
  if (slot?.kind !== 'region') throw new Error('Expected a rigid backdrop in the phase fixture');
  const [blX, blY, , , urX, urY] = slot.corners;
  const [drawBlX, drawBlY, , , drawUrX, drawUrY] = projected.points;
  const zoom = (drawUrX - drawBlX) / (urX - blX);
  const zoomY = (drawBlY - drawUrY) / (urY - blY);
  return {
    x: blX + (output.width / 2 - drawBlX) / zoom,
    y: blY + (drawBlY - output.height / 2) / zoomY,
    zoom,
  };
}

export async function holdTrace({ bakedPlates, legacySlots, ...options }: HoldOptions, actions: HoldAction[]) {
  const { sceneReportUrl, loop, ...mount } = options;
  if (!sceneReportUrl && !loop) throw new Error('A one-shot mount requires a scene report');
  const take = await mountComposedTake(stage, {
    ...mount, ...(sceneReportUrl ? { sceneReportUrl, loop } : { loop: true as const }),
    backend: 'canvas2d', autoStart: false,
    // Legacy slots are supported at runtime but absent from the named-plane overload.
    ...(legacySlots ? { slots: { background: ['backdrop'], figure: [...figure], foreground: ['foreground'] } } : {
      transitionMs: mount.transitionMs ?? (mount.pointerScenePhase === undefined ? 200 : undefined),
      planes: {
        backdrop: { role: 'backdrop', slots: ['backdrop'], gain: -1, ...(bakedPlates && { baked: { bone: 'backdrop' } }) },
        figure: { role: 'figure', slots: figure },
        foreground: { role: 'overlay', slots: ['foreground'], gain: 0.55, ...(bakedPlates && { baked: { bone: 'foreground' } }) },
      },
    }),
  } as Parameters<typeof mountComposedTake>[1]);
  try {
    const readings = [];
    for (const action of actions) {
      const { player } = take;
      if (action.play) player.play(action.play.animation, { loop: action.play.loop });
      if (action.seek !== undefined) player.seek(action.seek);
      if (action.pause === true) player.pause();
      if (action.pause === false) player.resume();
      if (action.timeScale !== undefined) player.timeScale = action.timeScale;
      if (action.externalAdjust !== undefined) {
        player.adjust = action.externalAdjust ? bones => { bones.bone('backdrop').x += 1; } : null;
      }
      const cameraRefusal = action.camera === undefined ? null : refusal(() => take.setCamera(action.camera!));
      if (action.pointerEvent) {
        const { left, top, width, height } = take.canvas.getBoundingClientRect();
        const { x, y } = action.pointer ?? { x: 0.75, y: 0.5 };
        const pointerType = action.pointerType ?? 'mouse';
        stage.dispatchEvent(new PointerEvent(action.pointerEvent, {
          bubbles: action.pointerEvent !== 'pointerenter' && action.pointerEvent !== 'pointerleave',
          isPrimary: true, pointerType, pointerId: pointerType === 'touch' ? 2 : 1,
          buttons: action.pointerEvent === 'pointerdown' ? 1 : 0,
          clientX: left + x * width, clientY: top + y * height,
        }));
      }
      if (action.advance !== undefined || action.cameraElapsed !== undefined) {
        take.advance(action.advance ?? 0, action.cameraElapsed);
      }
      const { draw, image } = capture(player.renderer as CanvasRenderer, () => take.render(), output);
      readings.push({
        draw, bones: origins(player), entry: required(player.entry(0), 'track 0'), poser: player.poser,
        sameRigPlayer: player.constructor === RigPlayer && Object.getPrototypeOf(player) === RigPlayer.prototype,
        hasAdjust: player.adjust !== null,
        handoff: { ...take.sceneHandoff }, mode: take.mode, offsets: take.offsets, target: take.cameraTarget,
        turns: take.turnReadouts, dialRotation: player.bone('actor:body_yaw_dial').rotationX,
        refusal: take.refusal?.code ?? null, refusalMessage: take.refusal?.message ?? null,
        cameraRefusal, pixel: await readback(image),
        ...(mount.pointerScenePhase === 'horizontal' && { view: measureFixedView(player, draw) }),
      });
    }
    return readings;
  } finally { take.dispose(); }
}

export async function holdReference(source: Source, clocks: HoldClock[]) {
  const { model, report, assets } = await readBinding(source);
  const player = new RigPlayer(document.createElement('div'), assets, { mode: 'canvas' });
  try {
    const camera = required(bindSceneCamera(report, model), 'scene camera');
    const readings = [];
    for (const { animation, loop, poseTime, sceneTime } of clocks) {
      const view = required(camera.sample(animation, { basis: 'compiled', seconds: sceneTime }), 'keyed view');
      player.play(animation, { loop });
      player.seek(poseTime);
      const live = player.posedFrame();
      const liveParent = player.bone(placement);
      player.seek(view.compiledSeconds);
      const scene = player.posedFrame();
      const sceneParent = player.bone(placement);

      // Carry the live pose through placement-local space using the two stock
      // world matrices. The fixture puts its character below this one parent.
      const { a, b, c, d } = liveParent;
      const det = a * d - b * c;
      if (Math.abs(det) < 1e-8) throw new Error('The stock placement matrix must be invertible');
      const carry = (x: number, y: number) => {
        const dx = x - liveParent.x, dy = y - liveParent.y;
        const u = (d * dx - b * dy) / det, v = (-c * dx + a * dy) / det;
        return [sceneParent.x + sceneParent.a * u + sceneParent.b * v, sceneParent.y + sceneParent.c * u + sceneParent.d * v];
      };
      const project = (x: number, y: number) => [
        (x - view.viewWorld.x) * (view.output.width / view.viewWorld.width),
        (view.viewWorld.y + view.viewWorld.height - y) * (view.output.height / view.viewWorld.height),
      ];
      const slots = scene.order.map(slot => {
        const isFigure = figure.includes(slot.slot);
        const source = isFigure ? required(live.order.find(row => row.slot === slot.slot) ?? null, slot.slot) : slot;
        const points = vertices(source);
        const projected = [];
        for (let i = 0; i < points.length; i += 2) {
          const [x, y] = isFigure ? carry(points[i], points[i + 1]) : [points[i], points[i + 1]];
          projected.push(...project(x, y));
        }
        return { name: slot.slot, points: projected };
      });
      const bones = origins(player);
      player.seek(poseTime);
      const child = player.bone(life);
      bones[life] = carry(child.x, child.y);
      readings.push({ slots, bones, view: view.viewWorld });
    }
    return readings;
  } finally { player.dispose(); assets.dispose(); }
}

export async function measureRow13Hazard(source: Source, liveTime: number) {
  const { model, report, assets } = await readBinding(source);
  const player = new RigPlayer(document.createElement('div'), assets, { mode: 'canvas' });
  const renderer = player.renderer as CanvasRenderer;
  renderer.backend = 'canvas2d';
  try {
    const camera = required(bindSceneCamera(report, model), 'scene camera');
    const view = required(camera.sample('idle', { basis: 'compiled', seconds: 0 }), 'row zero view');
    player.play('idle', { loop: true });
    const paint = async (at: number) => {
      player.seek(at);
      const backdrop = player.posedFrame().order.find(slot => slot.slot === 'backdrop');
      if (backdrop?.kind !== 'region') throw new Error('Expected the original rigid backdrop');
      // The same +14 output px excursion is applied to both quads. Change
      // only the backdrop's phase to reproduce the withdrawn mixed clock.
      const corners = backdrop.corners.map((value, axis) => value + (axis % 2 === 0 ? 14 / view.zoom : 0));
      const { draw, image } = capture(renderer, () => renderSceneCameraFrame(renderer,
        { order: [{ ...backdrop, corners }] }, view, { width: 256, height: 256 }), output);
      const left = Math.max(draw.slots[0].points[0], draw.slots[0].points[2]);
      return { outsideBacking: Math.max(0, left) * 2, pixel: await readback(image) };
    };
    return { held: await paint(0), mixed: await paint(liveTime) };
  } finally { player.dispose(); assets.dispose(); }
}

export async function sampleCompiledKey(source: Source, report: unknown, animation: string, seconds: number[]) {
  const { model, assets } = await readBinding(source);
  try {
    const camera = required(bindSceneCamera(report, model), 'keyed camera');
    return seconds.map(time => camera.sample(animation, { basis: 'compiled', seconds: time }));
  } finally { assets.dispose(); }
}
