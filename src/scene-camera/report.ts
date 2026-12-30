import { durationValue, finite, isRecord, positive, usableZoom, type Refuse } from './validation.js';

type ReportRefusal = Refuse<'SCENE_CAMERA_REPORT_INVALID' | 'SCENE_CAMERA_MODEL_MISMATCH'>;

const SHA256 = /^[a-f0-9]{64}$/;
const isDigest = (value: unknown): value is string => typeof value === 'string' && SHA256.test(value);
const phaseKeyTimeUnits = new WeakMap<object, number>();

export function recordPhaseKeyTimeUnits(report: unknown, text: string): void {
  if (!isRecord(report) || report.spec !== 'spine-parts-scene-report/2' || !isRecord(report.camera)
    || !isRecord(report.camera.tracks)) return;

  // Quote t tokens with a fraction or exponent in the already validated JSON.
  // This preserves trailing zeroes without reviver context.source. The other
  // alternative consumes whole JSON strings, including escaped quotes.
  const quoted = text.replace(/("(?:t|\\u0074)"\s*:\s*)(-?\d+(?:\.\d+(?:[eE][+-]?\d+)?|[eE][+-]?\d+))|"[^"\\]*(?:\\[\s\S][^"\\]*)*"/g,
    (token, prefix: string | undefined, source: string | undefined) => source === undefined ? token : `${prefix}"${source}"`);
  if (quoted === text) return;
  const written = JSON.parse(quoted) as { camera: { tracks: Record<string, unknown> } };
  for (const [name, track] of Object.entries(report.camera.tracks)) {
    const writtenTrack = written.camera.tracks[name];
    if (!isRecord(track) || !Array.isArray(track.keys) || !isRecord(writtenTrack) || !Array.isArray(writtenTrack.keys)) continue;
    // Use the finest fractional place visible anywhere in this track. Bare
    // integer keys give no evidence of rounding and contribute no report unit.
    let place = 0;
    for (const [i, key] of track.keys.entries()) {
      if (!isRecord(key) || !finite(key.t)) continue;
      const writtenKey: unknown = writtenTrack.keys[i];
      if (!isRecord(writtenKey) || typeof writtenKey.t !== 'string') continue;
      const [mantissa, exponent = '0'] = writtenKey.t.split(/[eE]/);
      const fraction = mantissa.split('.')[1]?.length ?? 0;
      place = Math.min(place, Number(exponent) - fraction);
    }
    if (place < 0) phaseKeyTimeUnits.set(track, 10 ** place);
  }
}

export function observedPhaseKeyTimeUnit(track: object): number | undefined {
  return phaseKeyTimeUnits.get(track);
}

export function readCameraHeader(report: unknown, refuse: ReportRefusal) {
  if (isRecord(report) && report.spec === 'spine-parts-scene-report/1') return null;
  if (!isRecord(report) || report.spec !== 'spine-parts-scene-report/2' || !isRecord(report.camera)) {
    return refuse('SCENE_CAMERA_REPORT_INVALID', 'expected a scene report /1 or a scene report /2 with a camera record');
  }
  const { canvas, camera } = report;
  const { backdrop, fps, coverage, tracks, model_sha256: digest } = camera;
  if (typeof backdrop !== 'string' || !backdrop.length || fps !== 12 || !isRecord(tracks) || Object.keys(tracks).length === 0
    || !isRecord(coverage) || coverage.status !== 'PASS' || coverage.max_edge_overrun_px !== 0
    || coverage.nonopaque_source_texels !== 0 || coverage.nonopaque_output_pixels !== 0
    || !isRecord(canvas) || !positive(canvas.width) || !positive(canvas.height)) {
    return refuse('SCENE_CAMERA_REPORT_INVALID', 'expected a canvas and a keyed 12 fps camera with PASS coverage and zero overruns and alpha counts');
  }
  return { width: canvas.width, height: canvas.height, backdrop, fps, tracks, digest };
}

export function requireDigest(digest: unknown, refuse: ReportRefusal): string {
  if (digest === undefined || digest === null) {
    return refuse('SCENE_CAMERA_MODEL_MISMATCH', 'the scene camera report needs a model SHA-256');
  }
  if (!isDigest(digest)) return refuse('SCENE_CAMERA_REPORT_INVALID', 'the model SHA-256 must be 64 lowercase hexadecimal digits');
  return digest;
}

type ScreenShift = { x: number; y: number };

function finiteTuple(value: unknown, length: number): value is number[] {
  return Array.isArray(value) && value.length === length && [...value].every(finite);
}

/** @internal Admit extra translation using only the producer's sampled geometry. */
export function sceneCameraDriftEvidence(report: unknown, refuse: ReportRefusal) {
  const camera = readCameraHeader(report, refuse);
  if (!camera) return null;
  const { backdrop, width, height, fps, tracks } = camera;
  return {
    backdrop,
    failure(animation: string, pointer: ScreenShift, sweep: ScreenShift, backingPixel: ScreenShift): string | undefined {
      const track = tracks[animation];
      if (!isRecord(track) || !durationValue(track.duration) || !durationValue(track.compiled_duration)
        || !Array.isArray(track.frames)) return 'missing sampled backdrop geometry';
      const { duration, compiled_duration: compiled, frames } = track;
      const ticks = Math.ceil(duration * fps);
      const terminal = ticks > 0 && (ticks - 1) / fps >= duration ? ticks - 1 : ticks;
      if (ticks >= 0xffffffff || frames.length !== terminal + 1) {
        return `incomplete sampled backdrop geometry at ${fps} fps through ${duration} s`;
      }
      for (const [i, row] of frames.entries()) {
        const at = i === terminal ? duration : i / fps;
        const label = `sample ${i} at ${at} authored s`;
        if (!isRecord(row) || row.frame !== i || row.authored_time !== at
          || row.compiled_time !== (i === terminal ? compiled : at / duration * compiled)
          || !usableZoom(row.zoom) || !finiteTuple(row.view, 4) || !Array.isArray(row.backdrop_quad)
          || row.backdrop_quad.length !== 4 || ![...row.backdrop_quad].every(point => finiteTuple(point, 2))) {
          return `${label} has invalid backdrop evidence`;
        }
        const { zoom, view: [left, top, right, bottom], backdrop_quad: quad } = row;
        const viewWidth = right - left, viewHeight = bottom - top;
        // Use the producer's coordinate-scale tolerance for double-precision edge contact.
        const tolerance = 4 * Number.EPSILON * Math.max(1, Math.abs(left), Math.abs(top), Math.abs(right), Math.abs(bottom));
        if (!positive(viewWidth) || !positive(viewHeight)
          || Math.abs(viewWidth - width / zoom) > tolerance || Math.abs(viewHeight - height / zoom) > tolerance) {
          return `${label} has a view inconsistent with its output size and zoom`;
        }
        const px = pointer.x / zoom, py = pointer.y / zoom;
        const sx = sweep.x / zoom, sy = sweep.y / zoom;
        if (![px, py, sx, sy].every(finite)) return `${label} has a nonfinite scene excursion`;
        const gx = backingPixel.x / zoom, gy = backingPixel.y / zoom;
        if (!positive(gx) || !positive(gy)) return `${label} has an invalid backing-pixel edge guard`;

        const edgeTolerance = Math.max(tolerance, 4 * Number.EPSILON * Math.max(...quad.flat().map(Math.abs)));
        let winding = 0;
        for (const [edge, [x, y]] of quad.entries()) {
          const [nextX, nextY] = quad[(edge + 1) % 4];
          const dx = nextX - x, dy = nextY - y;
          const length = Math.hypot(dx, dy);
          const nx = -dy / length, ny = dx / length;
          const distance = ([a, b]: number[]) => nx * (a - x) + ny * (b - y);
          const a = distance(quad[(edge + 2) % 4]), b = distance(quad[(edge + 3) % 4]);
          if (edge === 0) winding = Math.sign(a);
          const side = ['left', 'top', 'right', 'bottom'][edge];
          if (!positive(length) || !finite(a) || !finite(b) || !(a * winding > 0 && b * winding > 0)) {
            return `${label} has an invalid convex backdrop quad at its ${side} edge`;
          }
          const margin = winding * distance([nx * winding >= 0 ? left : right, ny * winding >= 0 ? top : bottom]);
          // Pointer travel fills a rectangle. Both sweep axes share one sine,
          // so the sweep is a segment. A convex handoff uses the greater support.
          const excursion = Math.max(Math.abs(nx * px) + Math.abs(ny * py), Math.abs(nx * sx + ny * sy));
          if (!finite(margin) || !finite(excursion)) return `${label} has nonfinite ${side} edge margin or excursion`;
          // The raster needs one backing pixel along both axes at the drift limit.
          const guard = Math.abs(nx) * gx + Math.abs(ny) * gy;
          const requiredExcursion = excursion + guard;
          if (!positive(guard) || !finite(requiredExcursion)) return `${label} has an invalid ${side} edge guard or guarded excursion`;
          if (margin - requiredExcursion < -edgeTolerance) {
            return `${label}, ${side} edge margin ${margin} scene px, required excursion ${excursion} scene px, edge guard ${guard} scene px`;
          }
        }
      }
      return undefined;
    },
  };
}
