import { unpackRegions } from '../../../src/index';
import { alive, trackObjectUrls } from '../images';
import { installCutTrap, type CutTrapReport } from './trap';
import { paintAtlas } from './atlas';

/** Four cuts; the first one is the one the trap answers with null. */
const IN_FLIGHT_FAIL_ATLAS = `part.png
size: 64, 32
boom
bounds: 0, 0, 16, 16
held-a
bounds: 16, 0, 16, 16
held-b
bounds: 32, 0, 16, 16
held-c
bounds: 48, 0, 16, 16
`;

export interface CutFlightFailureProbeResult {
  /** Message unpackRegions rejected with ('' if it resolved). */
  message: string;
  /** Cuts started but not yet delivered when the failing one came back null. */
  inFlightAtFailure: number;
  /** Cuts whose blob was still held when the failure had already been seen. */
  createdUrls: string[];
  revokedUrls: string[];
  /** Sampled after every held callback was delivered and the call settled. */
  aliveAfter: Record<string, boolean>;
  /** unhandledrejection events seen for the whole attempt. */
  unhandledRejections: number;
  cuts: CutTrapReport;
}

/**
 * A cut that fails while the others are still encoding.
 *
 * This is the failure the serial loop could not have: its blobs arrive after
 * the error is already known, and a load that walked away from them would mint
 * owned blob URLs with nothing left to revoke them. The trap answers the first
 * region with null (what a browser does when it cannot encode) and holds the
 * other three until the probe releases them, so the late arrivals are forced
 * rather than raced. Liveness is sampled only after they have landed.
 */
export async function cutFlightFailureProbe(): Promise<CutFlightFailureProbeResult> {
  const painted = await paintAtlas(IN_FLIGHT_FAIL_ATLAS, {});

  let unhandledRejections = 0;
  const onUnhandled = (): void => {
    unhandledRejections++;
  };
  window.addEventListener('unhandledrejection', onUnhandled);

  const trap = installCutTrap({ kind: 'failOne', nullAt: 0 });
  let inFlightAtFailure = 0;
  let attempt: { result: string; created: string[]; revoked: string[] };
  try {
    attempt = await trackObjectUrls(async () => {
      const settled = unpackRegions(painted.layout, painted.pageImages).then(
        () => '',
        (error) => (error instanceof Error ? error.message : String(error)),
      );
      await trap.nulled;
      inFlightAtFailure = trap.inFlight();
      // One macrotask for the failure path to get as far as it can, which is
      // as far as the cuts it still has to wait for.
      await new Promise((resolve) => setTimeout(resolve, 0));
      trap.release();
      return await settled;
    });
  } finally {
    trap.restore();
  }

  // An unhandled rejection is reported a task later than the rejection itself.
  await new Promise((resolve) => setTimeout(resolve, 50));
  window.removeEventListener('unhandledrejection', onUnhandled);

  const aliveAfter = await alive(attempt.created);
  for (const url of painted.pageUrls) URL.revokeObjectURL(url);

  return {
    message: attempt.result,
    inFlightAtFailure,
    createdUrls: attempt.created,
    revokedUrls: attempt.revoked,
    aliveAfter,
    unhandledRejections,
    cuts: trap.snapshot(),
  };
}
