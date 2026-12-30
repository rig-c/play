import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, type Page } from '@playwright/test';

export type Sample = {
  frame?: number;
  authored_time: number;
  compiled_time: number;
  pan: [number, number];
  zoom: number;
  view: number[];
  backdrop_quad: number[][];
  figures: { id: string; bounds: number[] | null }[];
};
type CameraTrack = { duration: number; compiled_duration: number; loop: boolean; frames: Sample[] };
type Plate = { name: string; image: string; at: [number, number]; size: [number, number]; sha256: string };
type Report = { spec: string; plates: Plate[]; camera: { model_sha256: string; tracks: Record<string, CameraTrack> } };
type OracleSample = Sample & { requested_time: number };
type RichOracle = {
  tracks: Record<string, {
    samples: Record<string, OracleSample>;
    row_interpolation_controls: { sample: string; linear_row_pan: [number, number] }[];
  }>;
};

export const fixtures = 'tests/fixtures/scene-camera';
const composedDirection = 'tests/fixtures/composed-direction';
const original = join(composedDirection, 'original');
export const overscan = join(composedDirection, 'overscan');
export const figure = process.env.SCENE_CAMERA_FIGURE_DIR ?? 'public/rigs/figure';
export const origin = 'http://127.0.0.1:37143';
export const prefix = '/scene-camera';
export const linear = { modelUrl: `${prefix}/linear/skeleton.model.json`, sceneReportUrl: `${prefix}/linear/report.json` };
export const rich = { modelUrl: `${prefix}/eased/skeleton.model.json`, sceneReportUrl: `${prefix}/eased/report.json` };
export const v1 = `${prefix}/linear/legacy.json`;
export const reserialized = `${prefix}/linear/reserialized.model.json`;
export const outputClip = { x: 0, y: 0, width: 128, height: 128 };
export const allPixels = outputClip.width * outputClip.height;
export const modelSha256 = '01cf0c46b8f028fca3f90657ddec668e9e8bff6aa7c1fcf01e65300403e15a23';
export const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const coveragePath = `${prefix}/coverage`;
export const exact = { modelUrl: `${coveragePath}/skeleton.model.json`, sceneReportUrl: `${coveragePath}/exact.json` };
export const expandedEcho = { ...exact, sceneReportUrl: `${coveragePath}/expanded-echo.json` };
export const boundary = { ...linear, sceneReportUrl: `${coveragePath}/boundary.json` };
export const laterTight = { ...linear, sceneReportUrl: `${coveragePath}/later-tight.json` };
export const coverageCode = 'COMPOSED_BACKDROP_COVERAGE';
export const maxPan = { pointer: { x: 1, y: 0.5 } };

export function inputs() {
  return Promise.all([
    readFile(join(fixtures, 'linear.report.json')),
    readFile(join(overscan, 'skeleton.model.json')),
    readFile(join(fixtures, 'eased/expected.json'), 'utf8'),
  ]).then(([reportFile, modelBytes, oracleText]) => {
    const report: Report = JSON.parse(reportFile.toString());
    const oracle: RichOracle = JSON.parse(oracleText);
    const legacy = { ...report, spec: 'spine-parts-scene-report/1', camera: undefined };
    const changedBytes = Buffer.from(JSON.stringify(JSON.parse(modelBytes.toString())));
    return { report, reportFile, modelBytes, legacy, changedBytes, oracle };
  });
}

function rectangle([left, top, right, bottom]: number[]) {
  return [[left, bottom], [left, top], [right, top], [right, bottom]];
}

function withBackdropQuads(report: Report, quad: (row: Sample) => number[][]): Report {
  const { camera } = report;
  const { idle } = camera.tracks;
  const frames = idle.frames.map(row => ({ ...row, backdrop_quad: quad(row) }));
  return { ...report, camera: { ...camera, tracks: { ...camera.tracks, idle: { ...idle, frames } } } };
}

export async function routeCoverage(page: Page, files: ReturnType<typeof inputs>) {
  const [{ report }, originalModel, receiptText] = await Promise.all([
    files, readFile(join(original, 'skeleton.model.json')),
    readFile(join(composedDirection, 'receipts/original.compose.json'), 'utf8'),
  ]);
  const originalModelHash = hash(originalModel);
  expect(originalModelHash).toBe('b5f1bc5de634d763fe5737977b0237725a07b49cf20746cae66cae13c6668fe9');
  const receipt: { plates: { name: string; path: string; sha256: string }[] } = JSON.parse(receiptText);
  const sourcePlate = receipt.plates.find(plate => plate.name === 'backdrop')!;
  const plate = report.plates.find(plate => plate.name === 'backdrop')!;
  const [x, y] = plate.at;
  const exactQuad = rectangle([0, 0, outputClip.width, outputClip.height]);
  const overscanQuad = rectangle([x, y, x + plate.size[0], y + plate.size[1]]);
  // Keep the Parts clocks, camera keys and views. Use the nominal rectangles
  // of the two public plates so the comparison has exact pixel boundaries.
  const exactReport = withBackdropQuads({
    ...report,
    plates: report.plates.map(row => row === plate ? {
      ...row, image: sourcePlate.path, sha256: sourcePlate.sha256, at: [0, 0], size: [outputClip.width, outputClip.height],
    } : row),
    camera: { ...report.camera, model_sha256: originalModelHash },
  }, () => exactQuad);
  const reports: Record<string, Report> = {
    [exact.sceneReportUrl]: exactReport,
    // Same model bytes and sampled views as exact. Only the quad claims extra room.
    [expandedEcho.sceneReportUrl]: withBackdropQuads(exactReport, () => overscanQuad),
    [boundary.sceneReportUrl]: withBackdropQuads(report, () => overscanQuad),
    [laterTight.sceneReportUrl]: withBackdropQuads(report, row => row.frame === 24 ? rectangle(row.view) : overscanQuad),
  };
  await page.route(`${origin}${coveragePath}/**`, route => {
    const path = new URL(route.request().url()).pathname;
    if (path === exact.modelUrl) return route.fulfill({ contentType: 'application/json', body: originalModel });
    if (path === `${coveragePath}/skeleton.png`) return route.fulfill({ path: join(original, 'skeleton.png') });
    const echo = reports[path];
    return echo ? route.fulfill({ json: echo }) : route.fallback();
  });
  return { first: exactReport.camera.tracks.idle.frames[0], overscanQuad };
}
