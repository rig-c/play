import { bindSceneCamera, renderSceneCameraFrame, sceneCameraProjection } from '../../src/composed-take.js';
import { type CanvasRenderer, type PosedFrame, type PosedSlot, RigPlayer } from '../../src/index.js';
import { capture, diff, output, readback } from './capture.js';
import { readBinding, required } from './source.js';
import type { Backend, Clock, Size, Source } from './types.js';

type Frame = NonNullable<Parameters<typeof renderSceneCameraFrame>[2]>;

interface DirectOptions extends Source {
  backend: Backend;
  animation: string;
  clocks: Clock[];
  backing?: Size;
  backdropControlIndex?: number;
}

function projection(frame: Frame) {
  const projected = sceneCameraProjection(frame);
  const point = { x: -11.25, y: 24.5 };
  const outside = { x: -17.25, y: 141.75 };
  const device = projected.worldToOutput(point);
  const outsideWorld = projected.outputToWorld(outside);
  return {
    animation: frame.animation, authoredSeconds: frame.authoredSeconds, compiledSeconds: frame.compiledSeconds,
    loop: frame.loop, zoom: frame.zoom, outputClip: projected.outputClip,
    point, device, roundTrip: projected.outputToWorld(device),
    outside, outsideWorld, outsideRoundTrip: projected.worldToOutput(outsideWorld),
  };
}

export async function direct({ backend, animation, clocks, backing, backdropControlIndex, ...source }: DirectOptions) {
  const { model, report, assets } = await readBinding(source);
  const player = new RigPlayer(document.createElement('div'), assets, { mode: 'canvas' });
  const renderer = player.renderer as CanvasRenderer;
  renderer.backend = backend;
  try {
    const camera = required(bindSceneCamera(report, model), 'scene camera');
    const backdropSlot = (pose: PosedFrame) => required(pose.order.find(slot => slot.slot === 'backdrop') ?? null, 'backdrop');
    player.play(animation, { loop: false });
    const initialBackdrop = backdropControlIndex === undefined ? null : backdropSlot(player.posedFrame());
    const readings = [];
    for (const [index, clock] of clocks.entries()) {
      const frame = required(camera.sample(animation, clock), 'keyed sample');
      player.play(animation, { loop: false });
      player.seek(frame.compiledSeconds);
      const pose = player.posedFrame();
      const { draw, image } = capture(renderer, () => renderSceneCameraFrame(renderer, pose, frame, backing), output);
      let backdropControl: { actual: Awaited<ReturnType<typeof readback>>; difference: ReturnType<typeof diff> } | undefined;
      if (initialBackdrop && index === backdropControlIndex) {
        const paint = (slot: PosedSlot) => capture(renderer,
          () => renderSceneCameraFrame(renderer, { order: [slot] }, frame, backing), output).image;
        const actual = paint(backdropSlot(pose));
        const frozen = paint(initialBackdrop);
        backdropControl = { actual: await readback(actual), difference: diff(actual, frozen) };
      }
      readings.push({ ...projection(frame), draw, pixel: await readback(image), backdropControl });
    }
    return readings;
  } finally { player.dispose(); assets.dispose(); }
}
