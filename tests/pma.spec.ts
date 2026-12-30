import { expect, test } from '@playwright/test';

import { CHANNEL_TOLERANCE, diffInPage } from './pixelDiff';
import { capture, openHarness } from './pma/capture.js';
import { registerDerivationTests } from './pma/derivation.js';

/**
 * Premultiplied atlas pages (`pma: true`) — one picture, whatever the page's
 * alpha convention is.
 *
 * Spine's texture packer premultiplies by default, so a consumer atlas usually
 * carries `pma: true`: the page's RGB is already multiplied by its alpha. The
 * DOM and canvas 2D have no such mode — an <img> and `drawImage` composite
 * straight alpha by definition — and the GL mesh backend used to premultiply
 * every upload. Both multiplied such a page a second time, and every
 * semi-transparent texel came out darker than it was authored: soft edges, soft
 * shadows, glows (#37). The defect is one-directional by construction, which is
 * what the counts below are built around.
 *
 * ## The fixture
 *
 * Built in the test, not committed: the shared page of the figure test rig's
 * `--pack` build (tests/rigs/figure — soft halos, so every alpha band is
 * populated), with `rgb = round(rgb * a / 255)` written into it, served under
 * the same page layout declared `pma: true` and drawn from the same frame with
 * every slot's `pma` set, which is what a premultiplied document hands the
 * renderer. Rendered correctly the twin and the original are the same picture,
 * so every cell here is an A/B of two encodings of one artwork — no golden,
 * nothing platform-specific, exactly the parity suite's strategy. (rigc's own
 * packer writes `pma: false`; a premultiplied page reaches a rigc build only
 * through `--atlas-in`, so the twin is made here rather than built.)
 *
 * The twin's PNG is encoded byte by byte in the harness rather than through
 * `canvas.toBlob`, because a 2D canvas stores premultiplied colour and would
 * quantize the values on the way out — by the same order as the residue being
 * measured, and by *more* than that on a coarser rasterizer. The fixture would
 * then be carrying the error it exists to detect, in a platform-dependent
 * amount. See `pmaFixtureProbe`, which measures that the twin is exact where a
 * canvas can see it at all (every opaque texel) and reports what the canvas
 * costs everywhere else as the control the rest is judged against.
 *
 * ## What the residue is
 *
 * The DOM and canvas2d tiers read a straight-alpha derivation of the page,
 * produced with `rgb = round(rgb * 255 / a)`. That division happens in 8 bits
 * and starts from a canvas read, which has already quantized the premultiplied
 * texel — and **how coarsely it quantized is the rasterizer's business, not
 * this package's**: Linux WebKit round-trips premultiplied storage several
 * times more coarsely than macOS does.
 *
 * So the per-texel precision tests assert nothing absolute. Each measures that
 * platform's own round trip in the same run, on the same fixture, as a
 * *control* — the premultiplied texels drawn into a canvas and read back, with
 * no un-premultiply by us — and then bounds this package's numbers relative to
 * it, plus the rounding of `round(rgb * 255 / a)` stated exactly at each site.
 * What remains asserted absolutely is only what is true on any rasterizer:
 * opaque texels untouched, alpha never divided, alpha 0 with no colour, and the
 * direction of the error.
 *
 * (Two absolute ceilings stood here first, both calibrated on macOS, and Linux
 * WebKit reddened them on two separate CI runs with the repair working
 * perfectly — every tier cell green on those same runs. A precision number read
 * off one platform is that platform's, however carefully it was derived. The
 * second one survived the first pass because that pass converted the numbers
 * that had already failed rather than every number of the kind; hence the note
 * above, and hence: no number here describes a browser this suite cannot run.)
 *
 * The GL backend has none of this cost — a `pma` page is uploaded unconverted,
 * which is lossless — so cell (b) below, canvas2d against webgl on the twin, is
 * the direct measurement of what the 8-bit un-premultiply loses. It is budgeted
 * against the parity suite's own ratio-of-content limit, which is platform
 * independent by construction.
 */

/** The parity suite's BAD_RATIO_LIMIT — not to be tuned here, only measured against. */
const BAD_RATIO_LIMIT = 0.005;
/**
 * Above this per-channel move, a pixel counts as darker or lighter than the
 * reference.
 *
 * It is the parity suite's tolerance, reused rather than calibrated: one
 * constant for the file, and a threshold the repository already trusts across
 * platforms. It is a *classification* knob, not a precision bound on anything
 * this package produces — the assertions below are on which side the pixels
 * fall and on ratios of drawn content.
 *
 * It sits above the derivation's residue with room to spare (the tier cells
 * measure a peak channel move of 4–11 locally and 11–14 on the Linux WebKit CI
 * runner) and far below the defect, which darkens by ~38 luma on average and
 * up to ~76 — with the flag ignored, 2,229 pixels of one cell move past this.
 */
const DIRECTIONAL_TOLERANCE = CHANNEL_TOLERANCE;
/**
 * Directional pixels allowed, as a fraction of drawn content. Measured: the
 * repair leaves zero on either engine, at either page scale, on every tier;
 * ignoring the flag paints 9.2–10.6% of content, all on the one side. The limit
 * sits 45× under that and above a floor of nothing, so it is headroom against a
 * browser-raster change rather than a calibration against either population.
 */
const DIRECTIONAL_LIMIT = 0.002;

/**
 * What this suite asks of the shared differ (`tests/pixelDiff.ts`): the
 * directional split. A doubled premultiply can only darken, so which *side*
 * the differences fall on is the signature, not their count. The harness
 * stage is one flat colour, so there is no floor strip to exclude.
 */
const PMA_DIFF = { directional: DIRECTIONAL_TOLERANCE } as const;

/** Every tier that reads a page, and the page scales they must compose with. */
const CELLS = [
  { name: 'rigid tier (figure, rigid slots)', skeleton: 'ess', backend: 'canvas2d', pageScale: 1 },
  { name: 'canvas2d mesh tier (figure)', skeleton: 'pro', backend: 'canvas2d', pageScale: 1 },
  { name: 'webgl mesh tier (figure)', skeleton: 'pro', backend: 'webgl', pageScale: 1 },
  // The two rules compose: un-premultiply the image, then cut in its own frame.
  { name: 'rigid tier, 0.5× page', skeleton: 'ess', backend: 'canvas2d', pageScale: 0.5 },
  { name: 'canvas2d mesh tier, 0.5× page', skeleton: 'pro', backend: 'canvas2d', pageScale: 0.5 },
] as const;

for (const cell of CELLS) {
  test(`a premultiplied page draws the same picture: ${cell.name}`, async ({
    page,
  }, testInfo) => {
    await openHarness(page);
    const options = {
      skeleton: cell.skeleton,
      backend: cell.backend,
      pageScale: cell.pageScale,
    };
    // Thrown away, both of them: the stage keeps its bitmaps, so this leaves
    // each side's raster settled before either is measured. A first capture is
    // otherwise a cold raster, and cold-against-warm is a difference between
    // captures rather than between pages.
    await capture(page, { ...options, page: 'straight' });
    await capture(page, { ...options, page: 'pma' });

    const straight = await capture(page, { ...options, page: 'straight' });
    const pma = await capture(page, { ...options, page: 'pma' });
    const m = await diffInPage(page, straight, pma, PMA_DIFF);

    const badRatio = m.bad / Math.max(1, m.contentUnion);
    const darkerRatio = m.darker / Math.max(1, m.contentUnion);
    console.log(
      `[pma] ${testInfo.project.name} ${cell.name}: content=${m.contentUnion}, ` +
        `bad=${m.bad} of ${m.rawBad} raw (${(badRatio * 100).toFixed(3)}%, ch>${CHANNEL_TOLERANCE}), ` +
        `maxDelta=${m.maxDelta}, darker=${m.darker} (${(darkerRatio * 100).toFixed(3)}%, ` +
        `mean ${m.darkerMean} / max ${m.darkerMax} luma) lighter=${m.lighter} ` +
        `at ch>${DIRECTIONAL_TOLERANCE}`,
    );

    expect(m.contentUnion).toBeGreaterThan(5000);
    expect(badRatio).toBeLessThanOrEqual(BAD_RATIO_LIMIT);
    // The signature of a doubled premultiply is *asymmetry*: it can only darken.
    // This form carries no magnitude at all, so it survives any rasterizer —
    // symmetric rounding noise, however coarse, keeps the two sides level,
    // while the defect puts thousands on one side and zero on the other.
    expect(m.darker, 'darker pixels outnumber lighter ones').toBeLessThanOrEqual(
      m.lighter + Math.ceil(DIRECTIONAL_LIMIT * m.contentUnion),
    );
    // And the magnitudes, as ratios of drawn content — the repository's own way
    // of budgeting a diff. Both sides, so an over-correction reds out too.
    expect(darkerRatio).toBeLessThanOrEqual(DIRECTIONAL_LIMIT);
    expect(m.lighter / Math.max(1, m.contentUnion)).toBeLessThanOrEqual(DIRECTIONAL_LIMIT);
  });
}

test('canvas2d and webgl agree on a premultiplied page', async ({ page }, testInfo) => {
  // The two backends reach a `pma` page by different routes: the 2d path reads
  // an 8-bit un-premultiplied derivation, the GL path uploads the texels
  // unconverted. This is what the derivation costs against the lossless side,
  // measured against the parity suite's own limit rather than a new one.
  await openHarness(page);
  const options = { skeleton: 'pro', page: 'pma', pageScale: 1 } as const;
  // One warm-up is enough here: both captures are the same page variant, so
  // they share the stage's cached rigid bitmaps, and the mesh tier rasters into
  // canvases, which have no cold-bitmap escalation to settle.
  await capture(page, { ...options, backend: 'canvas2d' });

  const canvas2d = await capture(page, { ...options, backend: 'canvas2d' });
  const webgl = await capture(page, { ...options, backend: 'webgl' });
  const m = await diffInPage(page, canvas2d, webgl, PMA_DIFF);

  const badRatio = m.bad / Math.max(1, m.contentUnion);
  console.log(
    `[pma] ${testInfo.project.name} canvas2d vs webgl on the pma page: ` +
      `content=${m.contentUnion}, bad=${m.bad} of ${m.rawBad} raw ` +
      `(${(badRatio * 100).toFixed(3)}% of content), maxDelta=${m.maxDelta}, ` +
      `darker=${m.darker} lighter=${m.lighter} at ch>${DIRECTIONAL_TOLERANCE}`,
  );

  expect(m.contentUnion).toBeGreaterThan(5000);
  expect(badRatio).toBeLessThanOrEqual(BAD_RATIO_LIMIT);
});

registerDerivationTests();
