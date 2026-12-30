import { expect, test } from '@playwright/test';
import { openHarness } from './capture.js';

/** One line per band: the control, which is reported and never bounded. */
function controlLine(bands: ReadonlyArray<{
  label: string;
  pixels: number;
  maxError: number;
  meanError: number;
}>): string {
  return bands
    .map((band) => `${band.label} n=${band.pixels} max=${band.maxError} mean=${band.meanError}`)
    .join(' | ');
}

/** The same, for a measurement that is bounded relative to that control. */
function boundedLine(bands: ReadonlyArray<{
  label: string;
  pixels: number;
  maxError: number;
  meanError: number;
  overBound: number;
  worstExcess: number;
  vacuous: number;
}>): string {
  return bands
    .map(
      (band) =>
        `${band.label} n=${band.pixels} max=${band.maxError} mean=${band.meanError} ` +
        `over=${band.overBound} headroom=${(-band.worstExcess).toFixed(2)}` +
        (band.vacuous ? ` unbounded=${band.vacuous}` : ''),
    )
    .join(' | ');
}

export function registerDerivationTests(): void {
  test('the premultiplied fixture is exact, and the derivation does not re-premultiply', async ({
    page,
  }, testInfo) => {
    await openHarness(page);
    const result = await page.evaluate(() => window.rigPlayHarness.pmaFixtureProbe());
    console.log(
      `[pma] ${testInfo.project.name} fixture: ${result.pngBytes} B PNG\n` +
        `      control    ${controlLine(result.control)}\n` +
        `      put/get    ${controlLine(result.putGet)}\n` +
        `      composite  ${boundedLine(result.composite)}\n` +
        `      drift      ${boundedLine(result.derivedDrift)}\n` +
        `      derived mismatches=${result.derivedMismatches}, drift max=${result.derivedMaxDrift}; ` +
        `composite maxErr=${result.compositeMaxError}\n` +
        `      worst: ${result.compositeWorst.join(' ; ')}`,
    );

    // The hand-encoded PNG decodes, at the right size.
    expect(result.decodedSize).toEqual(result.pageSize);
    // Where a canvas read is lossless — opaque texels — the twin holds exactly
    // what was written. That is the read-back proof that the fixture is the
    // artwork premultiplied, and not an artefact of some canvas round trip.
    //
    // Every exact `0` in this file is of that kind: at alpha 255 premultiplying
    // and un-premultiplying are both the identity, and at alpha 0 there is no
    // colour to carry, so these hold on any rasterizer however coarse its 8-bit
    // storage is. The quantities that *do* depend on the rasterizer are bounded
    // against a control measured on it, never against a number.
    expect(result.opaquePixels).toBeGreaterThan(10000);
    expect(result.opaqueMismatches).toBe(0);
    // The control is reported, never bounded: how coarsely a 2D canvas round-trips
    // premultiplied storage is the platform's business, and it differs by
    // rasterizer. What is asserted is only what this package adds to it.
    expect(result.control[0].maxError, 'opaque texels round-trip exactly').toBe(0);
    for (const band of result.control) {
      expect(band.pixels, `${band.label} is empty`).toBeGreaterThan(0);
    }
    // Alpha 0 keeps no colour, on any platform: there is nothing to divide by.
    expect(result.zeroAlphaNonBlack).toBe(0);
    // putImageData stored the un-premultiplied values; it did not multiply them
    // back in. Two ways, neither of them a number about this browser:
    //
    // 1. Exactly: the derived canvas must read back the same as a scratch canvas
    //    this test filled with the values the derivation was supposed to write.
    //    Same storage, same platform, so equality holds on any rasterizer — and a
    //    library that wrote something it did not compute breaks it.
    expect(result.derivedMismatches, 'the derivation wrote values it did not compute').toBe(0);
    // 2. Relatively: what the canvas then did to those values is bounded by the
    //    write-then-read control at that alpha, with an arithmetic term of zero —
    //    the derivation writes a value of exactly the class the control was
    //    measured on, and nothing touches it afterwards but that same storage.
    //
    // An absolute `≤ 1` stood here, taken from macOS, and Linux WebKit read 8 (CI
    // run 35362070508). The comparison that replaced it went red there as well
    // (run 35365368471), and that is what found the cause: the 8 was never the
    // storage. The harness read the page through a `willReadFrequently` canvas,
    // the library reads it through a plain one, and on that rasterizer the two
    // disagree by one level on a few hundred channels — which `× 255/a` carries
    // to 8 at alpha ~32. Both checks now start from the library's kind of canvas
    // (`libraryKindContext` in the harness), where run 35365862520 measured the
    // derived canvas equal to the scratch one on every channel.
    for (const band of result.derivedDrift) {
      expect(band.overBound, `${band.label}: the derivation drifted more than storage does`).toBe(0);
    }
    // And composited — the premultiplied product the screen gets — it reproduces
    // what the page holds, to within what the control already cost *that texel*
    // plus DERIVATION_SLACK (0.5 for `round(rgb * 255 / a)` arriving back through
    // × a/255, plus 1 for the canvas's own premultiply on the way in; see the
    // harness). A second premultiply moves a mid-alpha texel by up to half its
    // value, which no control excuses.
    expect(result.composite[0].maxError, 'opaque texels composite exactly').toBe(0);
    for (const band of result.composite) {
      expect(band.overBound, `${band.label}: the derivation added more than rounding`).toBe(0);
    }
  });

  test('rigid cuts from a premultiplied page decode to straight alpha', async ({
    page,
  }, testInfo) => {
    await openHarness(page);
    const result = await page.evaluate(() => window.rigPlayHarness.pmaCutProbe());
    console.log(
      `[pma] ${testInfo.project.name} cuts\n` +
        `      control  ${controlLine(result.control)}\n` +
        `      cuts     ${boundedLine(result.bands)}\n` +
        `      alpha maxErr=${result.maxAlphaError}, ` +
        `pass-through straight=${result.straight.wholePassedThrough} pma=${result.pma.wholePassedThrough}, ` +
        `minted straight=${result.straight.mintedCount} pma=${result.pma.mintedCount}`,
    );

    // A cut of a premultiplied page comes back straight. How *close* to the
    // straight page's own cut it comes is not a number to write down: both sides
    // are read through this platform's canvas, and the un-premultiply then
    // multiplies whatever that read already cost by 255/a. So the bound is the
    // control for that very texel, carried through the same division, plus the
    // rounding of the conversions (see `cutBound` in the harness) — and the
    // amplification is why a barely-visible texel's *stored* colour may be far
    // off while what it composites to stays within a few levels of 255 (the
    // fixture test above measures that end).
    //
    // An absolute ±2 stood here and was calibrated on macOS; Linux WebKit, whose
    // canvas round trip is several times coarser, read 6 and turned it red
    // without anything being wrong with the repair. A number read off one
    // platform fails on the next one.
    expect(result.bands[0].maxError, 'opaque texels are exact').toBe(0);
    for (const band of result.bands) {
      // Every band has to be populated, or its limit is a statement about nothing.
      expect(band.pixels, `${band.label} is empty`).toBeGreaterThan(0);
      expect(band.overBound, `${band.label}: the cut added more than rounding`).toBe(0);
    }
    // Where that bound bites: everywhere above alpha ~10. Below it the 255/a
    // amplification carries the bound past 255 and no 8-bit error could fail it
    // (`unbounded=` in the line above counts exactly those texels). They are not
    // unmeasured — the fixture test bounds what they composite to, at every
    // alpha — but this comparison is not what holds them, and the three upper
    // bands must stay fully bounded or this test has quietly stopped asserting.
    for (const band of result.bands.slice(0, 3)) {
      expect(band.vacuous, `${band.label}: the bound stopped biting`).toBe(0);
    }
    // Alpha is carried, never divided.
    expect(result.maxAlphaError).toBe(0);

    // The whole-page pass-through: still taken on a straight page (no blob for
    // that region), never on a premultiplied one — that URL holds premultiplied
    // pixels and an <img> would composite them as straight alpha.
    expect(result.straight.wholePassedThrough).toBe(true);
    expect(result.pma.wholePassedThrough).toBe(false);
    expect(result.pma.mintedCount).toBe(result.straight.mintedCount + 1);
    // And the blob it mints is owned like any other: alive until revokeRegions.
    expect(result.pma.wholeAliveBefore).toBe(true);
    expect(result.pma.wholeAliveAfter).toBe(false);
    // The caller's page image is never revoked, on either page.
    expect(result.straight.pageAliveAfter).toBe(true);
    expect(result.pma.pageAliveAfter).toBe(true);
  });

  test('one straight-alpha derivation per page image, none without the flag', async ({
    page,
  }, testInfo) => {
    await openHarness(page);
    const result = await page.evaluate(() => window.rigPlayHarness.pmaDerivationProbe());
    console.log(
      `[pma] ${testInfo.project.name} derivations: straight=${result.straightDerivations} ` +
        `pma=${result.pmaDerivations}, backends=${result.backendsActive.join(',')}, ` +
        `meshes=${result.meshesDrawn.join(',')}`,
    );

    // A page with no pma line allocates nothing — requirement of "unchanged".
    expect(result.straightDerivations).toBe(0);
    // unpackRegions and two renderers, both backends, over one page image: one
    // derivation between them. Deriving per consumer would read 2 or 3.
    expect(result.pmaDerivations).toBe(1);
    // The count only proves that much if both backends actually drew.
    expect(result.backendsActive).toEqual(['canvas2d', 'webgl']);
    for (const drawn of result.meshesDrawn) expect(drawn).toBeGreaterThan(0);
  });
}
