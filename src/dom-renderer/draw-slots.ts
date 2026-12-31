import type { PosedClip, PosedMesh, PosedRegion, PosedSlot } from '../posedFrame.js';
import type { SlotView } from './slot-view.js';

// Keep the frame sweep paired with stamping. An undrawn slot can still
// have a view left over from an earlier frame.
export function drawSlots<T>(
  renderer: T, order: readonly PosedSlot[], stamp: number, views: ReadonlyMap<string, SlotView>,
  useClip: ((this: T, clip: PosedClip | undefined) => void) | null,
  renderRegion: (this: T, slot: PosedRegion) => SlotView | null,
  renderMesh: (this: T, slot: PosedMesh) => SlotView | null,
  hide: (this: T, view: SlotView) => void,
): void {
  for (let i = 0, n = order.length; i < n; i++) {
    const slot = order[i];
    useClip?.call(renderer, slot.clip);
    const drawn = slot.kind === 'region' ? renderRegion.call(renderer, slot) : renderMesh.call(renderer, slot);
    if (drawn) drawn.drawnIn = stamp;
  }
  for (const view of views.values()) if (view.drawnIn !== stamp) hide.call(renderer, view);
}
