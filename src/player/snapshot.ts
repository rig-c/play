import { detachRow } from '../liveFrame.js';
import { frameOf, type PosedFrame, type PosedSlot } from '../posedFrame.js';
import { refresh } from './frames.js';
import { drawEverySlot } from './setup.js';
import { predicateOf } from './slots.js';
import type { PlayerState, SlotFilter } from './state.js';

function copyUnclipped(slot: PosedSlot): PosedSlot {
  return detachRow(slot, slot.z);
}

export function snapshot(player: PlayerState, slots?: SlotFilter | null): PosedFrame {
  const draws = slots === undefined ? player.draws : slots === null ? drawEverySlot : typeof slots === 'function' ? slots : predicateOf(slots);
  const frames = player.runtimeFrames;
  if (frames) refresh(player, frames);
  const generation = player.poseGeneration;

  // A colour accessor can re-enter and change the pose or filter during
  // refresh. Preserve the original selection over the resulting pose.
  let frame: PosedFrame;
  if (frames && frames === player.runtimeFrames && frames.live.generation === generation &&
      slots === undefined && player.draws === draws && typeof player.slotFilter !== 'function' && frames.pose.clipping === null) {
    frame = { order: frames.renderFrame.order.map(copyUnclipped) };
  } else if (player.runtimeFrames) {
    // Alternate filters and clip spans require a walk of the full draw order.
    frame = player.runtimeFrames.snapshot(draws);
  } else {
    frame = player.pose === null ? { order: [] } : frameOf(player.source, player.pose, player.color, draws);
  }
  Object.defineProperty(frame, 'generation', { value: generation, enumerable: false, configurable: true });
  return frame;
}
