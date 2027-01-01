import { bindSceneCamera, renderSceneCameraFrame } from '../../src/composed-take.js';
import { type CanvasRenderer, loadModel, type PosedClip, type PosedFrame, RigPlayer } from '../../src/index.js';
import { capture, diff, output, readback, vertices } from './capture.js';
import { readBinding, required } from './source.js';
import type { Backend, Source } from './types.js';

// Put the existing figure rig's posed geometry in the public example's world units.
// This is caller-supplied render geometry. The figure rig still poses its authored clip.
function fitFigure(pose: PosedFrame): PosedFrame {
  const clips = new Map<PosedClip, PosedClip>();
  const fit = (points: number[]) => points.map((value, i) => value / 5 + (i % 2 === 0 ? 12 : 0));
  return { order: pose.order.flatMap(slot => {
    if (!slot.clip) return [];
    const source = slot.clip;
    if (!clips.has(source)) clips.set(source, { ...source, polygon: fit(source.polygon) });
    const clip = clips.get(source)!;
    return [slot.kind === 'region'
      ? { ...slot, clip, corners: fit(slot.corners) }
      : { ...slot, clip, vertices: fit(slot.vertices) }];
  }) };
}

function clipPixels(cut: ImageData, full: ImageData, polygon: number[]) {
  const { width, height } = full;
  let removed = 0;
  let retained = 0;
  let leaked = 0;
  let missing = 0;
  // The authored window is an axis-aligned quad. Exclude a four-backing-pixel
  // rim from texel and edge AA comparisons.
  const xs = polygon.filter((_, i) => i % 2 === 0).map(x => x * width / output.width);
  const ys = polygon.filter((_, i) => i % 2 !== 0).map(y => y * height / output.height);
  const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = 4 * (y * width + x) + 3;
      const wasOpaque = full.data[offset] >= 240;
      const shows = cut.data[offset] > 64;
      if (x < left - 4 || x > right + 4 || y < top - 4 || y > bottom + 4) {
        if (wasOpaque && !shows) removed++;
        if (shows) leaked++;
      } else if (x > left + 4 && x < right - 4 && y > top + 4 && y < bottom - 4 && wasOpaque) {
        if (shows) retained++;
        else missing++;
      }
    }
  }
  return { removed, retained, leaked, missing };
}

export async function clipping(cameraSource: Source, figureUrl: string, backend: Backend, bounds: { view: number[]; zoom: number }) {
  const { report, model, assets } = await readBinding(cameraSource);
  const figureAssets = await loadModel({ modelUrl: figureUrl, regions: 'none', setsUrl: null });
  const player = new RigPlayer(document.createElement('div'), figureAssets, { mode: 'canvas' });
  const renderer = player.renderer as CanvasRenderer;
  renderer.backend = backend;
  try {
    player.play('window', { loop: true });
    const pose = fitFigure(player.posedFrame());
    if (!pose.order.some(slot => slot.kind === 'mesh') || !pose.order.some(slot => slot.kind === 'region')) {
      throw new Error('The clip must cover actual region and mesh slots');
    }
    const clip = pose.order[0].clip!;
    if (pose.order.some(slot => slot.clip !== clip)) throw new Error('The figure window must be shared');
    // Parts expresses view in stage pixels, Y-down, with this fixture's stage
    // origin at world (-64, 0). This oracle does not call the camera projection.
    const expected = (values: number[]) => values.map((value, i) => i % 2 === 0
      ? (value + 64 - bounds.view[0]) * bounds.zoom : (128 - value - bounds.view[1]) * bounds.zoom);
    const camera = required(bindSceneCamera(report, model), 'scene camera');
    const frame = required(camera.sample('idle', { basis: 'authored', seconds: 2 }), 'keyed sample');
    const backing = { width: 256, height: 192 };
    const callerViewport = { x: -31, y: 9, width: 41, height: 57 };
    const callerRatio = 1.75;
    renderer.viewport = callerViewport;
    renderer.pixelRatio = callerRatio;
    const restoration: { sameViewport: boolean; viewport: CanvasRenderer['viewport']; ratio: number }[] = [];
    const paint = (input: PosedFrame) => {
      const result = capture(renderer, () => renderSceneCameraFrame(renderer, input, frame, backing), output);
      restoration.push({ sameViewport: renderer.viewport === callerViewport,
        viewport: renderer.viewport, ratio: renderer.pixelRatio });
      return result;
    };
    const real = paint(pose);
    const unclipped = paint({ order: pose.order.map(({ clip: _clip, ...slot }) => slot) });
    // Move only the clip by 24 authored pixels relative to the posed figure.
    const moved = { ...clip, polygon: clip.polygon.map((value, i) => value + (i % 2 === 0 ? 24 : 0)) };
    const mutant = paint({ order: pose.order.map(slot => ({ ...slot, clip: moved })) });
    const polygon = expected(clip.polygon);
    return {
      draw: real.draw, renderPixel: await readback(real.image), expectedPolygon: polygon, restoration,
      expectedSlots: pose.order.map(slot => ({ name: slot.slot, points: expected(vertices(slot)) })),
      correct: clipPixels(real.image, unclipped.image, polygon),
      mutant: clipPixels(mutant.image, unclipped.image, polygon),
      mutantDiff: diff(real.image, mutant.image),
    };
  } finally { player.dispose(); figureAssets.dispose(); assets.dispose(); }
}
