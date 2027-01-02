import { type Page } from '@playwright/test';
import type { ClipCapture } from '../probes/clipping';
import { measureMask } from './mask-page';
import type { MaskMetrics } from './mask-types';

export type { MaskMetrics } from './mask-types';

/**
 * Clipping attachments as element-level CSS clip-paths.
 *
 * ## The oracle
 *
 * A clip-path is a string, and a string is not evidence: a polygon put through
 * the wrong transform still parses, still applies, and still counts as a clip
 * applied. So nothing here asserts on the strings the renderer writes (beyond
 * their presence or absence, which is a different claim). The oracle is pixels,
 * built so that it CANNOT agree with the implementation by sharing its
 * mistake — it never touches an element's local frame:
 *
 *   clipped_capture  ==  mask(unclipped_capture, world_polygon)
 *
 * where `mask` clips a 2d context to the world polygon mapped through the
 * capture's stage transform (origin + scale, both reported by the harness) and
 * draws the unclipped capture into it, over nothing — the capture boxes are
 * transparent and screenshotted with `omitBackground`, so "no artwork here" is
 * alpha 0 rather than a color that has to be told apart from the artwork. The
 * renderer reaches that same picture by inverting each element's own matrix,
 * per element; the oracle reaches it once, in screen space. A forgotten Y flip,
 * a world polygon used as a local one, a missed inverse — each of those moves
 * the renderer's picture and leaves the oracle's where it was.
 *
 * Both captures come from the same pose and the same slots (the probes hide
 * everything the clip does not cover), so the clip is the only variable.
 *
 * ## What is asserted, and why it is not a pixel budget
 *
 * Comparing the two captures pixel VALUE by pixel value does not work, and the
 * reason was measured rather than guessed. A clipped element and an unclipped
 * one are the same geometry, but the browser draws the clipped one through a
 * mask, and the artwork's own antialiased silhouettes come out a shade
 * different all over the picture — 590 such pixels on the rigid cell, every
 * single one of them on a silhouette, as far as 52 px from the clip. So a
 * value comparison, even the shift-tolerant one parity.spec.ts uses, measures
 * the rasterizer rather than the clip.
 *
 * What is NOT the cause, also measured: the mere presence of a clip-path. The
 * `control` capture is clipped by a polygon so large it removes nothing, and
 * it comes back byte-identical to the unclipped capture (rawBad 0, maxDelta 0).
 * Only a clip that actually cuts changes anything, and what it changes is the
 * silhouettes, not where the artwork is.
 *
 * So the assertions are about OCCUPANCY — is there artwork at this point? —
 * which is the question a clip actually answers, and they are absolute rather
 * than budgeted. Outside a RIM_PX band around the polygon's outline, where the
 * two rasterizers legitimately disagree about the boundary itself:
 *
 * 1. `contentOutsideClip` — artwork surviving at a point the polygon excludes.
 *    Nothing is compared against another rasterization to decide this, so no
 *    tolerance applies at all. Must be 0.
 * 2. `contentMissingInsideClip` — artwork the unclipped capture has and the
 *    clipped one lost, at a point the polygon includes. Must be 0.
 *
 * Both are 0 on both engines today. A clip that landed somewhere else fails
 * the first by the whole area it should have removed; a clip that ate too much
 * fails the second the same way. The mutation table in the pull request is the
 * evidence that they do.
 *
 * The value-level numbers are still computed and logged — they are the drift
 * signal over time, the way parity.spec.ts's are — and `CLIP_DUMP=1` writes
 * the pictures behind them.
 */

/**
 * `CLIP_DUMP=1` turns every cell below into an instrument, the way
 * `PARITY_DUMP` does for parity.spec.ts: it writes the clipped capture, the
 * unclipped one, the oracle built from it, and a mask painting each
 * disagreeing pixel over a dimmed silhouette of the clipped capture: magenta
 * where occupancy disagrees (the shape a clip in the wrong place has), red and
 * orange where only the value does, yellow inside the rim. The counts say how
 * many pixels disagree and never where, and "where" is the whole question when
 * a clip is wrong — the magenta wedge that identified `polygon()` as unable to
 * carry an inverse clip's second ring was found this way and no other.
 * Left unset, none of it is computed and nothing is written.
 */
const DUMP = process.env.CLIP_DUMP === '1';

/** Max per-channel delta before a pixel counts as disagreeing. */
export const CHANNEL_TOLERANCE = 24;
/**
 * Band around the polygon's outline, in capture pixels, where the occupancy
 * checks stand down. Two rasterizers draw that boundary — the browser's
 * clip-path and the canvas `ctx.clip()` the oracle uses — and they antialias
 * it differently; where clipped elements overlap along it, the renderer's edge
 * is composited more than once. One pixel of antialiasing on each side, plus
 * one for that overlap.
 */
export const RIM_PX = 3;
/**
 * Alpha above which a pixel counts as ARTWORK for the occupancy checks. Not a
 * trace: the antialiasing fringe around a silhouette runs a few alpha units,
 * and the browser reproduces it a shade weaker once an element is drawn
 * through a clip mask, which is enough to flip any near-zero threshold along
 * every outline in the picture (measured: 92 such pixels on the rigid cell at
 * a threshold of 8, all of them a 1 px ring around the character, none of them
 * visible). A quarter-opaque floor asks the question that matters — is the
 * artwork here or not — instead of asking about the edge of its shadow.
 */
const CONTENT_ALPHA = 64;

/**
 * Builds the oracle and measures against it, entirely in the page (canvas
 * getImageData — no extra dependency, same approach as parity.spec.ts).
 */
export async function maskMetrics(
  page: Page,
  clipped: Buffer,
  unclipped: Buffer,
  capture: ClipCapture,
  polygon: number[],
  evenOdd: boolean,
): Promise<MaskMetrics> {
  return page.evaluate(measureMask, {
    aB64: clipped.toString('base64'),
    bB64: unclipped.toString('base64'),
    capture,
    polygon,
    tolerance: CHANNEL_TOLERANCE,
    rim: RIM_PX,
    contentAlpha: CONTENT_ALPHA,
    evenOdd,
    withDump: DUMP,
  });
}
