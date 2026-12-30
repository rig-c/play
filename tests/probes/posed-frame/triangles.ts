import { type PosedFrameTrianglesProbeResult } from './results';
import { probeCanonicalRigs } from './canonical';
import { probeTopology } from './topology';

/**
 * #198 probe: frozen-topology identity fast path, mutable/custom value-checked
 * fallback, `Object.freeze` readonly output, per-generation slot/order lookup
 * preparation fallbacks, and the stale-cache mutant plants.
 */
export async function posedFrameTrianglesProbe(): Promise<PosedFrameTrianglesProbeResult> {
  return probeTopology(await probeCanonicalRigs());
}
