import type { PosedFrame } from '../posedFrame.js';

// Shared by the producer and renderer without importing either implementation.
export const liveDrawings = new WeakMap<object, PosedFrame>();
