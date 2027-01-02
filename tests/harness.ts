import { assetProbes } from './harness/assets';
import { playbackProbes } from './harness/playback';
import { renderingProbes } from './harness/rendering';
import { runtimeProbes } from './harness/runtime';
import type { RigPlayHarness } from './harness/types';

export type * from './harness/types';

/**
 * Browser-side test harness (see harness.html).
 *
 * The specs drive the library through `window.rigPlayHarness` instead of
 * reading the demo's stats line, because the loading path — blob URL
 * ownership above all — is not observable from a rendered frame. Each probe
 * returns a plain JSON-serializable result; the assertions live in the specs.
 */
declare global {
  interface Window {
    rigPlayHarness: RigPlayHarness;
  }
}

window.rigPlayHarness = {
  ...runtimeProbes,
  ...assetProbes,
  ...renderingProbes,
  ...playbackProbes,
};
