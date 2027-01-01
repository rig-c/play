import { mountComposedTake } from '../../src/composed-take.js';
import type { CanvasRenderer } from '../../src/index.js';
import { capture, diff, output, readback } from './capture.js';
import { refusal } from './source.js';
import type { MountOptions, Move, Take } from './types.js';

export const figure = ['actor:background', 'actor:torso', 'actor:lantern', 'actor:face', 'actor:eye_r', 'actor:eye_l'];
export const stage = document.querySelector<HTMLElement>('#stage')!;

export async function openTake({ backend, animation, loop, movingBackdrop, bakedForeground,
  camera, pointerTurn, maxDisplacement, autoSweep, ...source }: MountOptions) {
  if (!source.sceneReportUrl && !loop) throw new Error('A one-shot mount requires a scene report');
  const bound = source.sceneReportUrl === undefined
    ? { modelUrl: source.modelUrl, loop: true as const }
    : { modelUrl: source.modelUrl, loop, sceneReportUrl: source.sceneReportUrl };
  return mountComposedTake(stage, {
    ...bound, animation, backend, autoStart: false,
    ...(camera !== undefined && { camera }),
    ...(pointerTurn !== undefined && { pointerTurn }),
    ...(maxDisplacement !== undefined && { maxDisplacement }),
    ...(autoSweep !== undefined && { autoSweep }),
    planes: {
      backdrop: {
        role: 'backdrop', slots: ['backdrop'],
        ...(movingBackdrop && { baked: { bone: 'backdrop' } }),
      },
      figure: { role: 'figure', slots: figure },
      foreground: {
        role: 'overlay', slots: ['foreground'], gain: 0.55,
        ...(animation === 'idle' && bakedForeground !== false && { baked: { bone: 'foreground' } }),
      },
    },
  });
}

function move(take: Take, action: Move) {
  if (action.play) take.player.play(action.play.animation, { loop: action.play.loop });
  if (action.pause === true) take.player.pause();
  if (action.pause === false) take.player.resume();
  if (action.seek !== undefined) take.player.seek(action.seek);
  if (action.advance !== undefined) take.advance(action.advance, 0);
  const { camera, pointer } = action;
  const cameraRefusal = camera === undefined ? null : refusal(() => take.setCamera(camera));
  if (pointer) {
    const { left, top, width, height } = take.canvas.getBoundingClientRect();
    stage.dispatchEvent(new PointerEvent('pointermove', {
      bubbles: true, isPrimary: true, pointerType: 'mouse', pointerId: 1,
      clientX: left + pointer.x * width, clientY: top + pointer.y * height,
    }));
    take.advance(0, 120);
  }
  return cameraRefusal;
}

export async function mounted(options: MountOptions, actions: Move[]) {
  const take = await openTake(options);
  try {
    const readings = [];
    for (const action of actions) {
      const cameraRefusal = move(take, action);
      const { draw, image } = capture(take.player.renderer as CanvasRenderer, () => take.render(), output);
      const entry = take.player.entry(0);
      readings.push({
        draw, pixel: await readback(image), animation: entry?.animation, trackTime: entry?.trackTime, animationTime: entry?.animationTime,
        mode: take.mode, offsets: take.offsets, cameraTarget: take.cameraTarget, refusal: take.refusal?.code ?? null,
        refusalMessage: take.refusal?.message ?? null,
        cameraRefusal,
      });
    }
    return readings;
  } finally { take.dispose(); }
}

export async function legacy(options: MountOptions, at: number, reports: string[], raw: boolean) {
  const paint = async (sceneReportUrl?: string) => {
    const take = await openTake({ ...options, sceneReportUrl });
    try {
      take.advance(at, 0);
      const { draw, image } = capture(take.player.renderer as CanvasRenderer, () => take.render(), output);
      return { draw, image };
    } finally { take.dispose(); }
  };
  const plain = await paint();
  const comparisons = [];
  for (const url of reports) {
    const other = await paint(url);
    comparisons.push({ url, backend: other.draw.backend, ...diff(plain.image, other.image) });
  }
  return {
    backend: plain.draw.backend, width: plain.image.width, height: plain.image.height, dpr: devicePixelRatio,
    pixel: await readback(plain.image), comparisons,
    raw: raw ? Array.from(plain.image.data) : undefined,
  };
}
