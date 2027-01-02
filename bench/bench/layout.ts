import type { BenchStage, Cell, Layout, Rect, SceneSpec } from './types';

/** Where a rig's stage box bottom sits inside its cell, as a fraction of the cell's height. */
export const FLOOR = 0.96;

/**
 * Where the N rigs go — **one derivation, read by all sides**. A rig's stage
 * box (the document's own framing) is centred across its cell with its bottom
 * at `FLOOR`, so the origin follows from the box, whatever the rig.
 */
export function layoutFor(width: number, height: number, stage: BenchStage, scene: SceneSpec): Layout {
  const n = scene.count;
  const columns = Math.ceil(Math.sqrt(n));
  const rows = Math.ceil(n / columns);
  const cellW = width / columns;
  const cellH = height / rows;
  const scale = scene.scale / columns;
  const box = stage ?? { x: 0, y: 0, width: 0, height: 0 };
  const cells: Cell[] = [];
  for (let i = 0; i < n; i++) {
    const left = (i % columns) * cellW;
    const top = Math.floor(i / columns) * cellH;
    cells.push({
      left,
      top,
      width: cellW,
      height: cellH,
      // World Y is up and CSS Y is down: the box's bottom edge (world y) sits
      // on the floor, and its horizontal middle on the cell's.
      originX: left + cellW / 2 - (box.x + box.width / 2) * scale,
      originY: top + cellH * FLOOR + box.y * scale,
    });
  }
  const pane: Rect = { left: 0, top: 0, width, height };
  return {
    columns,
    rows,
    scale,
    cells,
    clipOf: (index) => (scene.clip === 'pane' ? pane : cells[index]),
    clipTarget: scene.clip,
  };
}
