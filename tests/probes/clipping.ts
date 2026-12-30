/* --- clipping attachments -------------------------------------------------
 *
 * Clipping has no counter that can prove it is CORRECT — a clip-path that is
 * off by a transform still produces a string and still counts as applied. So
 * the oracle for these probes is pixels, and the specs build it without
 * touching the renderer's local-frame math: the clipped capture must equal the
 * UNCLIPPED capture of the same slots, masked in screen space by the world
 * polygon these probes hand back.
 *
 * Each pixel probe therefore leaves two capture boxes in the DOM for the spec
 * to screenshot — same size, same origin, same scale — differing in nothing
 * but `renderer.clipping`.
 */

export type {
  ClipCapture,
  ClipElementReport,
  ClipCounters,
  ClipPartMaskProbeResult,
  ClipRigidProbeResult,
  ClipRootStyleContract,
  ClipRootProbeResult,
  ClipCounterStep,
  ClipCountersProbeResult,
  ClipInverseProbeResult,
} from './clipping/types';
export { withTrailing } from './clipping/capture';
export { clipPartMaskProbe } from './clipping/partMask';
export { clipRigidProbe } from './clipping/rigid';
export { clipRootProbe } from './clipping/root';
export { clipCountersProbe } from './clipping/counters';
export { clipInverseProbe } from './clipping/inverse';
