import type { CanvasViewport } from '../../src/CanvasRenderer';
import type { PosedFrame } from '../../src/posedFrame';

export const RIG = 'figure-packed';
export const POSE = { animation: 'walk', time: 1.2 } as const;
/** The mesh the zoom is applied to: the rig's largest. */
export const ZOOM_SLOT = 'cape';

/**
 * The frame's slots' bounding box in root units (Y down), widened the way the
 * DOM mode sizes a mesh's raster: whole units, one unit of pad on each side.
 * Times the ratio, rounded up, it is that raster's size in device px — the
 * rect the shared buffer is asked to hold.
 */
export function extent(frame: PosedFrame): { width: number; height: number } {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const slot of frame.order) {
    const v = slot.kind === 'region' ? slot.corners : slot.vertices;
    for (let k = 0; k + 1 < v.length; k += 2) {
      minX = Math.min(minX, v[k]);
      maxX = Math.max(maxX, v[k]);
      minY = Math.min(minY, -v[k + 1]);
      maxY = Math.max(maxY, -v[k + 1]);
    }
  }
  return { width: Math.ceil(maxX) - Math.floor(minX) + 2, height: Math.ceil(maxY) - Math.floor(minY) + 2 };
}

/**
 * A square world box (Y up) round the frame, for the canvas mode's zoomed
 * draw: the frame's own cover is tall and narrow, so at the blitter's 8192 px
 * axis limit it never asks for more than an area cap of 5760² would grant.
 * Pinning the canvas to a square stage box is what a zoomed-in stage does.
 */
export function squareBox(frame: PosedFrame): CanvasViewport {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const slot of frame.order) {
    const v = slot.kind === 'region' ? slot.corners : slot.vertices;
    for (let k = 0; k + 1 < v.length; k += 2) {
      minX = Math.min(minX, v[k]);
      maxX = Math.max(maxX, v[k]);
      minY = Math.min(minY, v[k + 1]);
      maxY = Math.max(maxY, v[k + 1]);
    }
  }
  const side = Math.ceil(Math.max(maxX - minX, maxY - minY));
  return { x: Math.floor((minX + maxX - side) / 2), y: Math.floor((minY + maxY - side) / 2), width: side, height: side };
}

export function makeRoot(): HTMLElement {
  const root = document.createElement('div');
  root.style.position = 'absolute';
  root.style.left = '0';
  root.style.top = '0';
  document.body.appendChild(root);
  return root;
}
