/**
 * Scenes cover the element-level features both backends must agree on. The
 * test-rig scenes (tests/rigs/) carry what no gallery build does — additive
 * blend, clipping — and the whole-rig tint; the gallery scenes put contour,
 * grid and deform meshes under the same two backends, one part per page and
 * packed. Every scene goes through the model path: loadModel, RigPlayer, the
 * frame adapter.
 */


/**
 * Bad (shift-tolerant, see below) pixels allowed, as a fraction of the union
 * of drawn-content pixels. Recalibrated 2026-08-22 after the texel-addressing
 * fix, on macOS (chromium 1234 / webkit 2336): honest backend noise now
 * measures 0.000–0.011% on chromium and 0.025–0.049% on webkit (it was
 * 0.29–1.30% before the fix), while a dropped tint still scores ~87% and a
 * blanked mesh its full area share.
 *
 * 0.005 keeps ~10× headroom over the worst floor. Ten, not the previous ~3×,
 * because the measured spread between raster flavors on one scene reaches
 * ~7.8× (pre-fix walk+tint: macOS WebKit 0.72% vs linux WebKit 5.59%) — a
 * limit under ~10× the floor would be one browser-raster change away from
 * red. Chromium's floor is platform-independent — ubuntu CI post-fix reads
 * 0.000% / 0.009% / 0.000%, matching macOS — so it keeps the strict limit
 * everywhere.
 *
 * Verified red, not just green: re-introducing the `- 1` texel offset takes
 * both hoverboard cells (1.25% / 1.29%) and webkit walk+tint (0.72%) past
 * this limit, so a relapse fails the suite.
 *
 * ## One limit, every project — there used to be two
 *
 * `BAD_RATIO_LIMIT_WEBKIT_LINUX = 0.13`, 26× looser, carried linux WebKit
 * alone, whose floors on ubuntu CI (run 32580117738, 2026-08-22,
 * post-texel-fix) read hoverboard 4.77%, walk+tint 4.32%, portal 0.53%
 * (contentMismatch ≤ 0.40%, seam canary rawBad=90). It was written up as a
 * noisier raster flavor, with additive blend and premultiplied alpha as the
 * unmeasured suspects.
 *
 * The evidence against that reading was already in the numbers: the texel fix
 * had halved this platform's raw diff (3422 → 1580 on hoverboard) while the
 * shift-tolerant count stood still (1049 → 1042), at maxDelta ~233. Pixels with
 * no in-tolerance match anywhere in the other backend's 3×3 are not sub-pixel
 * noise. PARITY_DUMP put them on the map: whole triangles of the head, goggles
 * and foot meshes, carrying displaced texture, while the webgl capture of the
 * same pose was clean. The canvas2d backend was the broken side, and the
 * platform limit had been absorbing a rendering bug for months.
 *
 * What triggers it is drawing the WHOLE atlas page under each triangle's steep
 * affine; drawing a source sub-rect instead — same mapping, same texture-space
 * position, see drawTriangle — takes those floors to hoverboard 2 bad pixels
 * (0.009%, maxDelta 233 → 30), portal 4, walk+tint 3, with every Chromium
 * capture byte-identical. [measured on the ubuntu CI runner through
 * PARITY_DUMP: run 35209262693 with a fixed 2-texel pad, run 35213286993 with
 * the derived pad that shipped — identical counts, and the whole suite green
 * there under this one limit; the mechanism inside that rasterizer is still
 * not identified.]
 *
 * ## The scenes those numbers were read on are gone
 *
 * Every figure above (hoverboard, portal, walk + tint) was measured on Spine's
 * own example export, drawn through a spine-core skeleton. Since #63 the
 * repository links no Spine runtime and fetches no example asset, and the
 * three scenes are the test rigs' (tests/rigs/): glow (additive), figure mask
 * (clipping), figure walk + tint. MEASURED, macOS chromium 1234, one run:
 * 0.007% / 0.000% / 0.000%, maxDelta 36 / 15 / 7 — the floor the limit was
 * calibrated against, with the same ~10× and more. WebKit is not measured
 * locally (CI runs it), and the `- 1` relapse was not re-run on these scenes.
 */
/*
 * ## The gallery scenes sit much closer to it — measured, not yet re-calibrated
 *
 * The gallery scenes (added with the model path, #60) run under this same
 * limit, and their floors are an order of magnitude above the test rigs': macOS
 * chromium / webkit, flex 0.191% / 0.313%, flex packed 0.197% / 0.320%, look
 * packed 0.290% / 0.485%, squash and portrait 0.000%. The contour meshes'
 * hard outlines are where the two rasterizers' edge antialiasing disagrees.
 * That leaves webkit's look-packed cell 1.03× under the limit, and Linux WebKit
 * is unmeasured. The limit was not moved to make room: if a gallery cell
 * reddens, dump it (PARITY_DUMP=1) and read the mask — residue on outlines is
 * AA and calls for a gallery limit calibrated with mutants the way this one
 * was; residue on whole triangles is a defect.
 */
export const BAD_RATIO_LIMIT = 0.005;
/**
 * Allowed relative difference in drawn-content pixel counts — the
 * missing-part guard. Measured noise ≤ 0.22%, except linux WebKit at ≤ 0.40%;
 * blanking even the smallest mesh of the Spine example export these limits
 * were first read on moved it past ~1.6%, a dropped tint ~6%. On the test
 * rigs (macOS chromium) the noise reads 0.000–0.038%.
 */
export const CONTENT_MISMATCH_LIMIT = 0.015;

/**
 * What this suite asks of the shared differ (`tests/pixelDiff.ts`): the demo
 * stage paints a floor strip along its bottom edge, which is backdrop and not
 * artwork, so it must not be counted as content.
 */
export const PARITY_DIFF = { floorStrip: true } as const;
/** The two source rects under one clip: the same picture, so no more raw differences than the seam canary calls alive. */
export const SOURCE_RECT_RAW_LIMIT = 10;
