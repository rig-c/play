/** Root units added round the drawn bounds when the automatic viewport grows. */
export const GROW_PAD = 16;

export interface ViewportRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ViewportSlot {
  readonly kind: 'region' | 'mesh';
  readonly corners?: ArrayLike<number>;
  readonly vertices?: ArrayLike<number>;
}

export interface ViewportState {
  left: number;
  top: number;
  right: number;
  bottom: number;
  hasRect: boolean;
  backingW: number;
  backingH: number;
  backingRatio: number;
}

export function backingSize(span: number, ratio: number): number {
  const pixels = Math.ceil(span * ratio);
  return pixels > 0 && pixels <= 0xffffffff ? pixels : 0;
}

export function setRect(
  state: ViewportState, canvas: HTMLCanvasElement,
  left: number, top: number, right: number, bottom: number,
): void {
  if (!Number.isFinite(left) || !Number.isFinite(top) || !Number.isFinite(right) || !Number.isFinite(bottom)) {
    state.hasRect = false;
    return;
  }
  if (state.hasRect && left === state.left && top === state.top && right === state.right && bottom === state.bottom) return;
  const moved = !state.hasRect || left !== state.left || top !== state.top;
  state.left = left;
  state.top = top;
  state.right = Math.max(left, right);
  state.bottom = Math.max(top, bottom);
  state.hasRect = true;
  if (moved) canvas.style.transform = `translate(${left}px,${top}px)`;
}

export function growRect(
  state: ViewportState, canvas: HTMLCanvasElement,
  minX: number, minY: number, maxX: number, maxY: number,
): void {
  if (!Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(maxX) || !Number.isFinite(maxY)) return;
  if (state.hasRect && minX >= state.left && minY >= state.top && maxX <= state.right && maxY <= state.bottom) return;
  if (!state.hasRect) {
    setRect(state, canvas, Math.floor(minX) - GROW_PAD, Math.floor(minY) - GROW_PAD, Math.ceil(maxX) + GROW_PAD, Math.ceil(maxY) + GROW_PAD);
    return;
  }
  // Grow with slack on the side that was outgrown, so a pose sampled sparsely
  // does not reallocate on every new extreme it finds.
  const slackX = Math.max(GROW_PAD, Math.round((state.right - state.left) / 4));
  const slackY = Math.max(GROW_PAD, Math.round((state.bottom - state.top) / 4));
  setRect(
    state, canvas,
    minX < state.left ? Math.floor(minX) - slackX : state.left,
    minY < state.top ? Math.floor(minY) - slackY : state.top,
    maxX > state.right ? Math.ceil(maxX) + slackX : state.right,
    maxY > state.bottom ? Math.ceil(maxY) + slackY : state.bottom,
  );
}

export function reserveViewport(state: ViewportState, canvas: HTMLCanvasElement, box: ViewportRect): void {
  if (!(box.width > 0 && box.height > 0)) return;
  growRect(state, canvas, box.x, -(box.y + box.height), box.x + box.width, -box.y);
}

export function fitFrameRect(
  state: ViewportState, canvas: HTMLCanvasElement,
  viewport: ViewportRect | null,
  order: readonly { kind: 'region'; corners: ArrayLike<number> }[] | readonly ({ kind: 'region'; corners: ArrayLike<number> } | { kind: 'mesh'; vertices: ArrayLike<number> })[],
): void {
  if (viewport) {
    const left = Math.floor(viewport.x);
    const bottom = Math.ceil(-viewport.y);
    setRect(
      state, canvas, left,
      viewport.height > 0 ? Math.floor(-(viewport.y + viewport.height)) : bottom,
      viewport.width > 0 ? Math.ceil(viewport.x + viewport.width) : left,
      bottom,
    );
    return;
  }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < order.length; i++) {
    const slot = order[i];
    const v = slot.kind === 'region' ? slot.corners : slot.vertices;
    for (let k = 0; k + 1 < v.length; k += 2) {
      const x = v[k];
      const y = -v[k + 1];
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (minX <= maxX && minY <= maxY) growRect(state, canvas, minX, minY, maxX, maxY);
}

/** The backing store at `rect × pixelRatio`; returns true when reallocated. */
export function syncBacking(state: ViewportState, canvas: HTMLCanvasElement, pixelRatio: number): boolean {
  const ratio = Number.isFinite(pixelRatio) && pixelRatio > 0 ? pixelRatio : 0;
  const w = state.hasRect ? backingSize(state.right - state.left, ratio) : 0;
  const h = state.hasRect ? backingSize(state.bottom - state.top, ratio) : 0;
  const resizeX = w !== canvas.width;
  const resizeY = h !== canvas.height;
  if (!resizeX && !resizeY && w === state.backingW && h === state.backingH && ratio === state.backingRatio) return false;
  // Either dimension write resets the whole backing and context.
  if (resizeX) canvas.width = w;
  if (resizeY) canvas.height = h;
  if (w !== state.backingW || ratio !== state.backingRatio) canvas.style.width = `${ratio ? w / ratio : 0}px`;
  if (h !== state.backingH || ratio !== state.backingRatio) canvas.style.height = `${ratio ? h / ratio : 0}px`;
  state.backingW = w;
  state.backingH = h;
  state.backingRatio = ratio;
  return true;
}
