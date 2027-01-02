import type { ClipCapture } from '../probes/clipping';

export interface MaskInput {
  aB64: string;
  bB64: string;
  capture: ClipCapture;
  polygon: number[];
  tolerance: number;
  rim: number;
  contentAlpha: number;
  evenOdd: boolean;
  withDump: boolean;
}

export interface MaskMetrics {
  width: number;
  height: number;
  /** Pixels differing from the oracle by more than the tolerance, directly. */
  rawBad: number;
  /** Of those, the ones with no in-tolerance match in the other image's 3×3. */
  bad: number;
  /** Of those, the ones further than RIM_PX from the polygon outline. */
  badOutsideRim: number;
  maxDelta: number;
  /** Largest distance-to-outline among disagreeing pixels. */
  maxBadDistance: number;
  /** Disagreeing pixels bucketed by distance to the outline: index = px. */
  rimHistogram: number[];
  /** Artwork pixels in the clipped capture — a vacuity guard. */
  content: number;
  /** Raw pixels where the clipped and unclipped captures differ at all. */
  cutPixels: number;
  /**
   * Of the disagreeing pixels outside the rim, how many sit on a silhouette —
   * a neighbourhood the unclipped capture itself already paints with a hard
   * edge. Those are a rasterizer difference between two pictures of the same
   * geometry, not a clip landing in the wrong place.
   */
  badOutsideRimOnEdge: number;
  /**
   * Content the clip should have REMOVED and did not: artwork in the clipped
   * capture at a point the world polygon excludes, further than RIM_PX from
   * its outline. Absolute — nothing is compared against another rasterization
   * to decide it, so no tolerance applies. Must be 0.
   */
  contentOutsideClip: number;
  /**
   * Content the clip should have KEPT and did not: a point the polygon
   * includes, further than RIM_PX from the outline, where the unclipped
   * capture has artwork in its 3×3 and the clipped capture has none in its
   * own. Must be 0.
   */
  contentMissingInsideClip: number;
  /** Distance-to-outline buckets for the two counts above: index = px. */
  occupancyHistogram: number[];
  /** CLIP_DUMP only: the pictures behind the counts, PNG base64. */
  dump?: { oracle: string; mask: string };
}
