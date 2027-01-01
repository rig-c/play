// After fetch-assets and build:lib, run with <baseline directory> [candidate dist].
// The directory holds REVISION and source.tar from git archive --format=tar.
// Measure submission in Chromium, never device frame rate or GPU completion time.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from '@playwright/test';

const base = process.argv[2];
if (!base) throw Error('Expected baseline directory with source.tar and REVISION');
const candidate = resolve(process.argv[3] ?? 'dist');
const revision = readFileSync(join(base, 'REVISION'), 'utf8').trim();
const archive = readFileSync(join(base, 'source.tar'));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
assert.equal(revision, 'b736dfdcbcc71b6b2604bf798b95917e804392aa');
assert.equal(execFileSync('git', ['get-tar-commit-id'], { input: archive.subarray(0, 1024), encoding: 'utf8' }).trim(), revision);
const archiveHash = sha(archive);
assert.equal(archiveHash, 'bfef6ea25f0a1f1b1646d99a8969faad5127ef8d6c6f67903ea045cdb6f9844c');
console.log('baseline', revision, archiveHash);

function declarations(dir) {
  const files = readdirSync(dir, { withFileTypes: true });
  assert.equal(files.length, 36);
  assert.ok(files.every(file => file.isFile()));
  const names = files.map(file => file.name).filter(name => name.endsWith('.d.ts')).sort();
  assert.equal(names.length, 15);
  return Object.fromEntries(names.map(name => [name, sha(readFileSync(join(dir, name)))]));
}

const scratch = mkdtempSync(join(tmpdir(), 'play-bench-'));
try {
  execFileSync('tar', ['-xf', '-', '-C', scratch], { input: archive });
  symlinkSync(resolve('node_modules'), join(scratch, 'node_modules'), 'junction');
  execFileSync(process.execPath, ['scripts/build-lib.mjs', 'dist'], { cwd: scratch, stdio: 'inherit' });
  const baseline = join(scratch, 'dist');
  const hashes = declarations(candidate);
  assert.deepEqual(hashes, declarations(baseline));
  console.log('36 flat files, 15 identical declarations', JSON.stringify(hashes));
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    // Distinct module graphs, including the shared chunk, even for A/A.
    await page.route('http://bench.test/**', route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' });
      const match = /^\/(A1|A2|B)\/(index|_play-runtime)\.js$/.exec(path);
      if (match) return route.fulfill({ path: join(match[1] === 'B' ? candidate : baseline, match[2] + '.js') });
      if (/^\/rigs\/named\/(?:art\/)?[\w.-]+$/.test(path) && existsSync('public' + path)) return route.fulfill({ path: 'public' + path });
      return route.fulfill({ status: 404 });
    });
    await page.goto('http://bench.test/');
    const rows = await page.evaluate(measure);
    console.log(JSON.stringify({ chromium: browser.version(), unit: 'ms per call, headless submission', rows }));
    assert.deepEqual(rows.filter(row => row.verdict === 'regression').map(row => row.name), []);
  } finally {
    await browser.close();
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

async function measure() {
  const ids = ['A1', 'A2', 'B'];
  const arms = [];
  const rows = [];
  const median = values => {
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  };
  for (const id of ids) {
    const { loadModel, RigPlayer } = await import(location.origin + '/' + id + '/index.js');
    const assets = await loadModel({ modelUrl: '/rigs/named/skeleton.model.json' });
    const root = document.body.appendChild(document.createElement('div'));
    const player = new RigPlayer(root, assets, { meshBackend: 'webgl' });
    player.play('tilt', { loop: true });
    arms.push({ player, root, assets });
  }
  function snapshot({ root, player }) {
    const canvas = root.querySelector('canvas');
    const render = player.renderer;
    if (!canvas || render.meshBackendActive !== 'webgl' || render.meshCount + render.meshReuseCount !== 1) {
      throw Error('Missing WebGL mesh path');
    }
    const bytes = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    if (!bytes.some((v, i) => i % 4 === 3 && v)) throw Error('Empty mesh');
    return { bytes, state: JSON.stringify([player.poser, player.posedFrame(), canvas.width, canvas.height,
      [...root.querySelectorAll('canvas,img')].map(el => el.style.cssText)]) };
  }
  function checkParity() {
    const [a, ...others] = arms.map(snapshot);
    for (const b of others) {
      if (a.state !== b.state || a.bytes.length !== b.bytes.length || a.bytes.some((v, i) => v !== b.bytes[i])) {
        throw Error('A1/A2/B geometry, style or pixel mismatch');
      }
    }
  }
  try {
    for (const [name, calls, step] of [
      ['advance', 1024, p => p.advance(1 / 60)],
      ['steady draw', 2048, p => p.draw()],
      ['animated mesh', 24, p => p.frame(1 / 60)],
    ]) {
      for (const { player } of arms) {
        player.seek(0.25);
        player.draw();
        for (let i = 0; i < calls; i++) step(player);
        player.draw();
      }
      checkParity();
      const samples = [[], [], []];
      // Each arm occurs equally often in each position, in both directions.
      for (let round = 0; round < 18; round++) {
        for (let j = 0; j < 3; j++) {
          const index = (round + (round % 2 ? 2 - j : j)) % 3;
          const { player } = arms[index];
          const start = performance.now();
          for (let i = 0; i < calls; i++) step(player);
          samples[index].push((performance.now() - start) / calls);
          if (name === 'steady draw' && player.renderer.meshReuseCount !== 1) throw Error('Lost steady reuse');
          if (name === 'animated mesh' && player.renderer.meshCount !== 1) throw Error('Missing animated raster');
        }
      }
      for (const { player } of arms) player.draw();
      checkParity();
      const [a1, a2, b] = samples;
      const noise = median(a1.map((v, i) => Math.abs(v - a2[i])));
      const delta = median(b.map((v, i) => v - (a1[i] + a2[i]) / 2));
      const unresolved = samples.some(values => values.some(v => v <= 0)) || noise === 0;
      const verdict = unresolved ? 'unresolved clock or control'
        : Math.abs(delta) <= noise ? 'within A/A noise' : delta > 0 ? 'regression' : 'faster';
      rows.push({ name, calls, ids, medians: samples.map(median), noise, delta, verdict, samples });
    }
    return rows;
  } finally {
    for (const { player, assets, root } of arms) {
      player.dispose();
      assets.dispose();
      root.remove();
    }
  }
}
