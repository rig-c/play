import { CanvasRenderer, type PosedSlot } from '../../src/index.js';
import { renderFrameOf } from '../../src/liveFrameSource.js';
import { digest } from './source.js';
import type { Backend, Size } from './types.js';

export type Draw = ReturnType<typeof capture>['draw'];

export const output = { width: 128, height: 128 };
export const vertices = (slot: PosedSlot) => slot.kind === 'region' ? slot.corners : slot.vertices;
const context = (canvas: HTMLCanvasElement) => {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Readback requires Canvas2D on the output canvas');
  return ctx;
};

export function capture(renderer: CanvasRenderer, action: () => void, output: Size) {
  const original = CanvasRenderer.prototype.render;
  const draws: Array<{
    slots: { name: string; kind: PosedSlot['kind']; points: number[]; clip: number[] | null }[];
    backend: Backend; triangles: number; clipCount: number; reused: number;
    viewport: NonNullable<CanvasRenderer['viewport']>; ratio: number;
  }> = [];
  CanvasRenderer.prototype.render = function (input) {
    if (this !== renderer) return original.call(this, input);
    const frame = renderFrameOf(input);
    original.call(this, input);
    const viewport = this.viewport;
    if (!viewport) throw new Error('Camera draw did not set a viewport');
    // Read the canvas renderer's public viewport and ratio at the draw call.
    // Undo the backing conversion to compare authored output pixels with Parts.
    const left = Math.floor(viewport.x);
    const top = Math.floor(-(viewport.y + viewport.height));
    const sx = this.pixelRatio * output.width / this.canvas.width;
    const sy = this.pixelRatio * output.height / this.canvas.height;
    const points = (values: readonly number[]) => values.map((value, i) => i % 2 === 0 ? (value - left) * sx : (-value - top) * sy);
    draws.push({
      slots: frame.order.map(slot => ({
        name: slot.slot, kind: slot.kind, points: points(vertices(slot)),
        clip: slot.clip ? points(slot.clip.polygon) : null,
      })),
      viewport: { ...viewport }, ratio: this.pixelRatio,
      backend: this.backendActive, triangles: this.trianglesDrawn,
      clipCount: this.clipCount, reused: this.framesReused,
    });
  };
  try { action(); }
  finally { CanvasRenderer.prototype.render = original; }
  if (draws.length !== 1) throw new Error(`Expected one output draw, got ${draws.length}`);
  const { width, height } = renderer.canvas;
  const image = context(renderer.canvas).getImageData(0, 0, width, height);
  const draw = { ...draws[0], width, height };
  return { draw, image };
}

export async function readback({ data, width }: ImageData) {
  let visible = 0;
  let opaque = 0;
  let rightEdgeVisible = 0;
  for (let i = 3; i < data.length; i += 4) {
    visible += Number(data[i] > 0);
    opaque += Number(data[i] === 255);
  }
  for (let alpha = 4 * width - 1; alpha < data.length; alpha += 4 * width) {
    rightEdgeVisible += Number(data[alpha] > 0);
  }
  return { visible, opaque, rightEdgeVisible, sha256: await digest(data) };
}

export function diff(a: ImageData, b: ImageData) {
  if (a.width !== b.width || a.height !== b.height) throw new Error('Different backing sizes');
  let pixels = 0;
  let maxChannelDelta = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    let delta = 0;
    for (let c = 0; c < 4; c++) delta = Math.max(delta, Math.abs(a.data[i + c] - b.data[i + c]));
    pixels += Number(delta !== 0);
    maxChannelDelta = Math.max(maxChannelDelta, delta);
  }
  return { pixels, maxChannelDelta };
}
