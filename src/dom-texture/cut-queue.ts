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


export async function cutAll<T extends { region: { name: string } }, R extends { url: string }>(
  regions: readonly T[],
  charge: (region: T) => number,
  cutRegion: (region: T) => Promise<R>,
  revokeOwned: (url: string) => void,
): Promise<Map<string, R>> {
  const cuts = new Array<R | undefined>(regions.length);

  // The earliest-in-atlas-order failure is the one that propagates, so that a
  // broken atlas reports the same region whichever encode happens to land
  // first.
  let failedIndex = -1;
  let failure: unknown;

  /** One in-flight cut: `done` is set before its promise resolves. */
  interface Job {
    promise: Promise<void>;
    done: boolean;
  }
  let inFlight: Job[] = [];
  let inFlightPixels = 0;

  for (let index = 0; index < regions.length && failedIndex === -1; index++) {
    const region = regions[index];
    if (!region) continue;
    // A pass-through allocates no canvas, but it also resolves without waiting
    // for anything, so charging it the page's area costs at most one drain.
    const pixels = charge(region);

    while (inFlight.length > 0 && inFlightPixels + pixels > CUT_BACKING_BUDGET_PX) {
      await Promise.race(inFlight.map((job) => job.promise));
      inFlight = inFlight.filter((job) => !job.done);
      if (failedIndex !== -1) break;
    }
    if (failedIndex !== -1) break;

    inFlightPixels += pixels;
    const job: Job = { done: false, promise: Promise.resolve() };
    // Jobs settle, they never reject: the failure is recorded here so that
    // nothing is left for an unhandled-rejection handler to find.
    job.promise = (async () => {
      try {
        cuts[index] = await cutRegion(region);
      } catch (error) {
        if (failedIndex === -1 || index < failedIndex) {
          failedIndex = index;
          failure = error;
        }
      } finally {
        inFlightPixels -= pixels;
        job.done = true;
      }
    })();
    inFlight.push(job);
  }

  // Every cut this call started is settled after this, so the cleanup below
  // reaches the blobs that arrived after the first failure too.
  await Promise.all(inFlight.map((job) => job.promise));

  if (failedIndex !== -1) {
    for (const cut of cuts) if (cut) revokeOwned(cut.url);
    throw failure;
  }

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
