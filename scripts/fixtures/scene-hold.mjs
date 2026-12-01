import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== '--check')) {
  console.error('Usage: node scripts/fixtures/scene-hold.mjs [--check]');
  process.exit(2);
}
const check = args[0] === '--check';
const fixture = fileURLToPath(new URL('../../tests/fixtures/scene-hold/', import.meta.url));
const eased = fileURLToPath(new URL('../../tests/fixtures/scene-camera/eased/', import.meta.url));
const lockfile = fileURLToPath(new URL('./scene-hold-package-lock.json', import.meta.url));
const revision = 'ed949ef5a44e443a89f640ab0d6b8f8fac0ca1ae';
const archiveDigest = '06a05c4c2429215c300e53b8f8ad8911a65c084f38236014ce0f83f13f018332';
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));

const scratch = mkdtempSync(join(tmpdir(), 'play-scene-hold-'));
const tools = join(scratch, 'tools');
const env = {
  ...process.env,
  PATH: [join(tools, 'node_modules/.bin'), process.env.PATH].join(':'),
  SOURCE_DATE_EPOCH: '1795305600',
};
const run = (file, args, cwd = scratch) => execFileSync(file, args, { cwd, env, stdio: 'inherit', timeout: 90_000 });
const parts = (cwd, ...args) => run('bun', [join(tools, 'node_modules/@rig-c/parts/cli.ts'), ...args], cwd);

try {
  const archive = join(scratch, 'create.tar.gz');
  run('curl', ['-fsSL', '--max-time', '45', `https://codeload.github.com/rig-c/create/tar.gz/${revision}`, '-o', archive]);
  assert.equal(sha256(readFileSync(archive)), archiveDigest, 'Pinned Create archive SHA-256');
  run('tar', ['-xzf', archive, '--strip-components=1']);
  const example = join(scratch, 'templates/example-composed-direction/inputs');

  mkdirSync(tools);
  const { name, dependencies } = readJson(lockfile).packages[''];
  writeFileSync(join(tools, 'package.json'), JSON.stringify({ name, private: true, dependencies }));
  cpSync(lockfile, join(tools, 'package-lock.json'));
  run('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund', '--registry=https://registry.npmjs.org'], tools);
  parts(tools, '--version');

  const source = join(scratch, 'source');
  const actor = join(scratch, 'actor');
  const inputs = join(scratch, 'inputs');
  cpSync(join(example, 'source'), source, { recursive: true });
  cpSync(join(example, 'rig'), actor, { recursive: true });
  mkdirSync(inputs);
  cpSync(join(example, 'plates/foreground.png'), join(inputs, 'foreground.png'));
  cpSync(join(eased, 'background-camera-marked.png'), join(inputs, 'background-camera-marked.png'));
  parts(source, 'assemble', '--source', 'painting.png', '--full', 'layers', '--config', 'config.json', '--out', 'assembled');
  const input = join(actor, 'input');
  mkdirSync(input);
  for (const name of ['parts.json', 'painting_in_rig.png', 'parts']) {
    cpSync(join(source, 'assembled/rig', name), join(input, name), { recursive: true });
  }
  cpSync(join(source, 'painting.png'), join(actor, 'painting.png'));
  parts(actor, 'rig', '--config', 'config.json', '--parts', 'input', '--out', 'out');
  cpSync(join(actor, 'out'), join(actor, 'check/out'), { recursive: true });
  parts(actor, 'check', '--rig', 'check/out', '--parts', 'input', '--source', 'painting.png',
    '--requirements', 'rig-check-requirements.json', '--out', 'check', '--no-extremes', '--keep-stills');

  const scene = readJson(join(eased, 'camera-eased.scene.json'));
  const build = join(scratch, scene.characters[0].build);
  mkdirSync(join(build, 'check'), { recursive: true });
  cpSync(input, build, { recursive: true });
  cpSync(join(actor, 'out'), join(build, 'rig'), { recursive: true });
  cpSync(join(actor, 'check/check.json'), join(build, 'check/check.json'));
  scene.animations.idle.tracks.push({
    bone: 'actor:placement',
    property: 'translate',
    keys: [
      { t: 0, v: [0, 0] },
      { t: 0.8, v: [7, -3] },
      { t: 2.31, v: [-4, 5] },
      { t: 4, v: [0, 0] },
    ],
  });
  writeFileSync(join(scratch, 'scene-hold.scene.json'), JSON.stringify(scene, null, 2) + '\n');
  parts(scratch, 'compose', '--scene', 'scene-hold.scene.json', '--out', 'composed');

  const composed = join(scratch, 'composed');
  const packed = join(composed, 'check/build');
  const outputs = {
    'report.json': readFileSync(join(composed, 'scene.json')),
    'skeleton.model.json': readFileSync(join(packed, 'skeleton.model.json')),
    'skeleton.png': readFileSync(join(packed, 'skeleton.png')),
  };
  const report = JSON.parse(outputs['report.json']);
  const model = JSON.parse(outputs['skeleton.model.json']);
  assert.equal(report.spec, 'spine-parts-scene-report/2');
  assert.equal(report.camera.model_sha256, sha256(outputs['skeleton.model.json']));
  assert.deepEqual(report.camera.coverage, {
    status: 'PASS',
    max_edge_overrun_px: 0,
    nonopaque_source_texels: 0,
    nonopaque_output_pixels: 0,
  });
  assert.deepEqual(report.scene_driven.idle, {
    view: true,
    timelines: ['bone actor:placement.translate', 'bone backdrop.translate', 'bone foreground.translate'],
  });
  assert.equal(report.camera.tracks.idle.loop, true);
  assert.equal(report.camera.tracks.idle.frames.length, 49);
  const previous = readJson(join(eased, 'report.json'));
  const cameraOnly = ({ figures: _figures, ...row }) => row;
  for (const [name, track] of Object.entries(report.camera.tracks)) {
    assert.deepEqual(track.keys, previous.camera.tracks[name].keys, `${name} camera keys`);
    assert.deepEqual(track.frames.map(cameraOnly), previous.camera.tracks[name].frames.map(cameraOnly),
      `${name} camera and backdrop rows`);
  }
  assert.deepEqual(model.pages.map(({ name }) => name), ['skeleton.png']);
  const life = model.bones.find(({ name }) => name === 'actor:body_ctl');
  assert.equal(life?.parent, 'actor:placement');
  const idle = model.animations.find(({ name }) => name === 'idle');
  const lifeY = idle.bones.find(({ name }) => name === life.name)?.timelines.find(({ name }) => name === 'translatey');
  assert.ok(new Set(lifeY?.keys.map(({ value }) => value)).size > 1, 'Character idle must animate the placement child');

  if (!check) mkdirSync(fixture, { recursive: true });
  for (const [name, bytes] of Object.entries(outputs)) {
    const path = join(fixture, name);
    if (check) assert.ok(bytes.equals(readFileSync(path)), `${name} differs from the Parts output`);
    else writeFileSync(path, bytes);
    console.log(`${sha256(bytes)}  ${name}`);
  }
  console.log(check ? 'Three fixture files match Parts byte for byte.' : 'Wrote three fixture files from Parts.');
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
