import type { PosedFrame, PosedSlot } from '../../src/index.js';

function coords(slot: PosedSlot): number[] {
  return slot.kind === 'mesh' ? slot.vertices : slot.corners;
}

export function geometry(frame: PosedFrame) {
  const clips = new Map<object, number>();
  return frame.order.map(slot => {
    const clip = slot.clip;
    if (clip && !clips.has(clip)) clips.set(clip, clips.size);
    return {
      slot: slot.slot,
      kind: slot.kind,
      z: slot.z,
      coords: [...coords(slot)],
      triangles: slot.kind === 'mesh' ? slot.triangles.length / 3 : 2,
      clip: clip ? { id: clips.get(clip), polygon: [...clip.polygon], inverse: clip.inverse } : null,
    };
  });
}

export function pixels(canvas: HTMLCanvasElement): ImageData {
  return canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
}

export function alpha({ data, width, height }: ImageData) {
  let nonOpaque = 0;
  let transparent = 0;
  for (let i = 3; i < data.length; i += 4) {
    nonOpaque += Number(data[i] < 255);
    transparent += Number(data[i] === 0);
  }
  const corners = [0, width - 1, width * (height - 1), width * height - 1].map(i => data[i * 4 + 3]);
  return { width, height, nonOpaque, transparent, corners };
}

export function compare(actual: ImageData, expected: ImageData) {
  if (actual.width !== expected.width || actual.height !== expected.height) {
    throw new Error(`Different backing sizes: ${actual.width}x${actual.height} vs ${expected.width}x${expected.height}`);
  }
  let changed = 0;
  let alphaChanged = 0;
  let maxChannelDelta = 0;
  for (let i = 0; i < actual.data.length; i += 4) {
    const delta = Math.max(...[0, 1, 2, 3].map(c => Math.abs(actual.data[i + c] - expected.data[i + c])));
    changed += Number(delta > 0);
    alphaChanged += Number(actual.data[i + 3] !== expected.data[i + 3]);
    maxChannelDelta = Math.max(maxChannelDelta, delta);
  }
  return { changed, alphaChanged, maxChannelDelta };
}

export function subset(frame: PosedFrame, slots: readonly string[]): PosedFrame {
  return { order: frame.order.filter(slot => slots.includes(slot.slot)) };
}
