/**
 * Backing pixels the cuts still waiting for their PNG encode may hold at once.
 *
 * A started cut keeps its canvas alive until `toBlob` calls back, so starting
 * every region at once peaks at Σ(cut area) of canvas backing — on top of the
 * decoded pages, which stay resident throughout. A cut is allocated at the
 * page image's own resolution, so what is charged here is that area, not the
 * region's atlas-unit area: a half-resolution page costs a quarter of it, an
 * @2x page four times it. Measured by counting the simultaneously-alive cut
 * canvases and their backing at `toBlob` (chromium, 1:1 pages):
 * the demo's 40-region 1024×256 atlas peaks at all 40 cuts and 194,742 px
 * (0.19 Mpx ≈ 0.74 MiB), which is nothing; a synthetic 256-region atlas on
 * four 2048×2048 pages peaks at 16.78 Mpx ≈ 64 MiB, which doubles that
 * atlas's resident cost for the length of the load.
 *
 * So the cuts are started against a budget rather than all at once. 4 Mpx is
 * one 2048×2048 page's worth (≈ 16 MiB at 4 bytes/px): small atlases still run
 * every region concurrently (spineboy: all 40, budget never engaged), and the
 * synthetic one runs 64 cuts at a time — 4 waves instead of 256 serial
 * encodes, for a quarter of the peak. A single region bigger than the budget
 * is started anyway when nothing else is in flight, so the budget can never
 * starve a cut.
 */
const CUT_BACKING_BUDGET_PX = 4 * 1024 * 1024;

export async function cutAll<
  T extends { region: { name: string } },
  P extends { pixels: number },
  R extends { url: string },
>(
  regions: readonly T[],
  prepare: (region: T) => P,
  cutRegion: (region: T, prepared: P) => R | Promise<R>,
  revokeOwned: (url: string) => void,
): Promise<Map<string, R>> {
  const cuts = new Array<R>(regions.length);
  let failedIndex = -1;
  let failure: unknown;
  let inFlightPixels = 0;
  let active = 0;

  // Only one producer waits for space. A single notification avoids racing
  // every outstanding encode again each time a canvas becomes available.
  let wake: (() => void) | undefined;
  function waitForCut(): Promise<void> {
    return new Promise(resolve => { wake = resolve; });
  }

  function fail(index: number, error: unknown): void {
    if (failedIndex === -1 || index < failedIndex) {
      failedIndex = index;
      failure = error;
    }
  }

  async function settle(index: number, pixels: number, cut: Promise<R>): Promise<void> {
    active++;
    inFlightPixels += pixels;
    try {
      cuts[index] = await cut;
    } catch (error) {
      fail(index, error);
    } finally {
      active--;
      inFlightPixels -= pixels;
      wake?.();
      wake = undefined;
    }
  }

  for (let index = 0; index < regions.length && failedIndex === -1; index++) {
    const region = regions[index];
    try {
      let prepared = prepare(region);
      while (active && inFlightPixels + prepared.pixels > CUT_BACKING_BUDGET_PX) {
        await waitForCut();
        if (failedIndex !== -1) break;
        // The caller's image or its natural size may have changed during the wait.
        prepared = prepare(region);
      }
      if (failedIndex !== -1) break;
      const cut = cutRegion(region, prepared);
      if (cut instanceof Promise) void settle(index, prepared.pixels, cut);
      else cuts[index] = cut;
    } catch (error) {
      // Synchronous lookup, paint and encoding failures also need a full drain.
      fail(index, error);
    }
  }

  while (active) await waitForCut();
  if (failedIndex !== -1) throw failure;

  const result = new Map<string, R>();
  for (let index = 0; index < regions.length; index++) {
    const placed = regions[index];
    const cut = cuts[index];
    if (!placed || !cut) continue;
    // Duplicate region names would otherwise strand the shadowed URL in the
    // ledger with nothing left pointing at it. Map.set keeps the key where it
    // first appeared, so atlas order survives the overwrite.
    const shadowed = result.get(placed.region.name);
    if (shadowed) revokeOwned(shadowed.url);
    result.set(placed.region.name, cut);
  }
  return result;
}
