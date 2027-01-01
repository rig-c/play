/** Rows read back per getImageData call, so a large canvas is never read whole. */
const STRIP_ROWS = 512;

export function canvasesOf(root: HTMLElement): HTMLCanvasElement[] {
  return [...root.querySelectorAll('canvas')];
}

/** Differing pixels between two canvases of one size; a size mismatch differs everywhere. */
function diffCanvases(a: HTMLCanvasElement, b: HTMLCanvasElement): Diff {
  const pixels = Math.max(a.width * a.height, b.width * b.height);
  if (a.width !== b.width || a.height !== b.height) return { diff: pixels, pixels, maxDelta: 255 };
  const ca = a.getContext('2d');
  const cb = b.getContext('2d');
  if (!ca || !cb) return { diff: pixels, pixels, maxDelta: 255 };
  let diff = 0;
  let maxDelta = 0;
  for (let y = 0; y < a.height; y += STRIP_ROWS) {
    const rows = Math.min(STRIP_ROWS, a.height - y);
    const da = ca.getImageData(0, y, a.width, rows).data;
    const db = cb.getImageData(0, y, b.width, rows).data;
    for (let i = 0; i < da.length; i += 4) {
      let delta = 0;
      for (let k = 0; k < 4; k++) delta = Math.max(delta, Math.abs(da[i + k] - db[i + k]));
      if (delta > 0) diff++;
      if (delta > maxDelta) maxDelta = delta;
    }
  }
  return { diff, pixels, maxDelta };
}

interface Diff {
  diff: number;
  pixels: number;
  /** Largest per-channel difference over the compared pixels, 0–255. */
  maxDelta: number;
}

export function diffRoots(a: HTMLElement, b: HTMLElement): Diff & { canvases: number } {
  const ca = canvasesOf(a);
  const cb = canvasesOf(b);
  let diff = 0;
  let pixels = 0;
  let maxDelta = 0;
  if (ca.length !== cb.length) return { diff: Number.POSITIVE_INFINITY, pixels: 0, maxDelta: 255, canvases: 0 };
  for (let i = 0; i < ca.length; i++) {
    const d = diffCanvases(ca[i], cb[i]);
    diff += d.diff;
    pixels += d.pixels;
    maxDelta = Math.max(maxDelta, d.maxDelta);
  }
  return { diff, pixels, maxDelta, canvases: ca.length };
}

export function ink(root: HTMLElement): number {
  let count = 0;
  for (const canvas of canvasesOf(root)) {
    const ctx = canvas.getContext('2d');
    if (!ctx || canvas.width === 0 || canvas.height === 0) continue;
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    for (let i = 3; i < data.length; i += 4) if (data[i] !== 0) count++;
  }
  return count;
}
