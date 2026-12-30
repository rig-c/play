import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { build } from 'vite';
import type { CanvasRenderer, DomRenderer, PosedFrame } from '../src/index.js';
import type { FrameJob, MeshBlitJob } from '../src/MeshGlBlitter.js';

type Library = typeof import('../src/index.js')
  & Pick<typeof import('../src/MeshGlBlitter.js'), 'getMeshGlBlitter'>
  & Pick<typeof import('./rigFrames.js'), 'frameAt' | 'loadRig'>;
type Mode = 'dom' | 'canvas';
type Job = MeshBlitJob | FrameJob;
type Blitter = NonNullable<ReturnType<Library['getMeshGlBlitter']>>;

declare global {
  interface Window {
    blitterEdges: {
      gpu: Blitter;
      gl: WebGLRenderingContext;
      retired(): boolean;
      frame: PosedFrame;
      dom: DomRenderer;
      canvas: CanvasRenderer;
      root: Record<Mode, HTMLElement>;
      capture(mode: Mode): Job;
      ink(canvas: HTMLCanvasElement): number;
      dispose(): void;
    };
  }
}

// Use a single module graph for both renderers and the shared blitter. Only
// the regular Playwright server supplies the rigc-built fixture and its page.
let source: string;
test.beforeAll(async () => {
  const entry = resolve('tests/blitter-edges-entry.ts');
  const result = await build({
    configFile: false, logLevel: 'silent',
    plugins: [{
      name: 'blitter-edges',
      resolveId: id => id === entry ? entry : null,
      load: id => id === entry ? `
        export * from '../src/index.ts';
        export { getMeshGlBlitter } from '../src/MeshGlBlitter.ts';
        export { frameAt, loadRig } from './rigFrames.ts';
      ` : null,
    }],
    build: { write: false, lib: { entry, formats: ['es'] } },
  });
  const output = Array.isArray(result) ? result[0] : result;
  if (!('output' in output)) throw new Error('Missing browser bundle');
  const chunk = output.output.find(item => item.type === 'chunk' && item.isEntry);
  if (chunk?.type !== 'chunk') throw new Error('Missing browser entry');
  source = chunk.code;
});

test.beforeEach(async ({ page }) => {
  await page.route('**/blitter-edges.html', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' }));
  await page.route('**/blitter-edges.js', route => route.fulfill({ contentType: 'text/javascript', body: source }));
  await page.goto('/blitter-edges.html');
  await page.evaluate(async () => {
    const url = '/blitter-edges.js';
    const lib: Library = await import(url);
    const assets = await lib.loadRig('named');
    const frame = lib.frameAt(assets, 'tilt', 1.2);
    frame.order = frame.order.filter(slot => slot.kind === 'mesh');
    if (frame.order.length !== 1) throw new Error('Expected one named mesh');
    const root = { dom: document.createElement('div'), canvas: document.createElement('div') };
    document.body.append(root.dom, root.canvas);

    // Capture the real context on creation without depending on class fields.
    const contexts: WebGLRenderingContext[] = [];
    const proto = WebGLRenderingContext.prototype;
    const create = proto.createBuffer;
    proto.createBuffer = function (this: WebGLRenderingContext) {
      contexts.push(this);
      return create.call(this);
    };
    let captured: Blitter | null;
    try {
      captured = lib.getMeshGlBlitter();
    } finally {
      proto.createBuffer = create;
    }
    const gpu = captured;
    if (!gpu || !contexts.length) throw new Error('Expected the shared WebGL context');
    const dom = new lib.DomRenderer(root.dom, assets.regionImages, assets.pageImages);
    const canvas = new lib.CanvasRenderer(root.canvas, assets.pageImages);
    dom.pixelRatio = canvas.pixelRatio = 1 / 16;
    window.blitterEdges = {
      gpu, gl: contexts[0], dom, canvas, root, frame,
      retired: () => lib.getMeshGlBlitter() === null,
      // Keep the renderer alive while replaying its own job and retained page.
      capture(mode) {
        const jobs: Job[] = [];
        const flush = gpu.flush, flushFrame = gpu.flushFrame;
        gpu.flush = batch => { jobs.push(...batch); return flush.call(gpu, batch); };
        gpu.flushFrame = job => { jobs.push(job); return flushFrame.call(gpu, job); };
        try {
          this[mode].render(frame);
        } finally {
          gpu.flush = flush;
          gpu.flushFrame = flushFrame;
        }
        if (jobs.length !== 1 || !this.ink(jobs[0].canvas)) throw new Error('Expected one painted job');
        return jobs[0];
      },
      ink(target) {
        const { width, height } = target;
        const { data } = target.getContext('2d')!.getImageData(0, 0, width, height);
        let count = 0;
        for (let i = 3; i < data.length; i += 4) if (data[i]) count++;
        return count;
      },
      dispose() {
        dom.dispose();
        canvas.dispose();
        assets.dispose();
      },
    };
  });
});

test.afterEach(async ({ page }) => {
  await page.evaluate(() => window.blitterEdges?.dispose());
});

for (const mode of ['dom', 'canvas'] as const) {
  test(`${mode}: empty rasters clear, small rasters fit and short grants recover`, async ({ page }) => {
    const result = await page.evaluate(mode => {
      const { gpu, gl, ink } = window.blitterEdges;
      const job = window.blitterEdges.capture(mode);
      const draw = (width = job.width, height = job.height) => 'runs' in job
        ? gpu.flushFrame({ ...job, width, height }) : gpu.flush([{ ...job, width, height }]);
      const rows = [];
      const uniform = gl.uniform2f;
      let finite = true;
      gl.uniform2f = function (this: WebGLRenderingContext, location, x, y) {
        finite &&= Number.isFinite(x) && Number.isFinite(y);
        uniform.call(this, location, x, y);
      };
      try {
        for (const [w, h] of [[0, job.height], [job.width, 0], [0, 0]]) {
          rows.push([draw(w, h), ink(job.canvas), draw(), ink(job.canvas) > 0]);
        }
        const grants = [];
        for (const side of [-1, 0, 31, 32]) {
          gpu.limitForTesting({ width: side, height: side });
          grants.push(draw());
        }
        return { rows, grants, finite, small: Math.max(job.width, job.height) < 32,
          painted: ink(job.canvas) > 0, error: gl.getError() };
      } finally {
        Reflect.deleteProperty(gl, 'uniform2f');
        gpu.limitForTesting(null);
      }
    }, mode);
    expect(result).toEqual({
      rows: Array(3).fill([null, 0, null, true]), grants: ['over-grant', 'over-grant', 'over-grant', null],
      finite: true, small: true, painted: true, error: 0,
    });
  });

  test(`${mode}: invalid bounds and non-finite inputs never commit a raster`, async ({ page }) => {
    const failures = await page.evaluate(mode => {
      const { gpu, gl } = window.blitterEdges;
      const job = window.blitterEdges.capture(mode);
      const failures: string[] = [];
      const flush = (input: Job) => 'runs' in input ? gpu.flushFrame(input) : gpu.flush([input]);
      const ctx = job.canvas.getContext('2d')!;
      const check = (label: string, input: Job) => {
        ctx.fillStyle = 'magenta';
        ctx.fillRect(0, 0, 1, 1);
        const reason = flush(input);
        const marker = ctx.getImageData(0, 0, 1, 1).data.join(',');
        const error = gl.getError();
        if (reason !== 'over-grant' || gpu.stats.passes || marker !== '255,0,255,255' || error) {
          failures.push(`${label}: ${reason}, passes=${gpu.stats.passes}, marker=${marker}, GL=${error}`);
        }
      };
      for (const value of [-1, NaN, -Infinity, Infinity]) {
        for (const axis of ['width', 'height'] as const) {
          // On the original implementation an infinite side never finishes
          // tiling. Bound the control and observe whether it even tried to grow.
          if (value === Infinity) gpu.limitForTesting({ width: 512, height: 512, tiling: false });
          try {
            const before = [gl.drawingBufferWidth, gl.drawingBufferHeight];
            check(`${axis}=${value}`, { ...job, [axis]: value });
            if (value === Infinity && (before[0] !== gl.drawingBufferWidth || before[1] !== gl.drawingBufferHeight)) {
              failures.push(`${axis} grew the buffer for an infinite extent`);
            }
          } finally {
            if (value === Infinity) gpu.limitForTesting(null);
          }
        }
        if ('runs' in job) {
          for (const field of ['first', 'count'] as const) {
            check(`${field}=${value}`, { ...job, runs: [{ ...job.runs[0], [field]: value }] });
          }
        }
        if (value === -1) continue;
        if ('ratio' in job) check(`ratio=${value}`, { ...job, ratio: value });
        for (let component = 0; component < 4; component++) {
          const label = `${'xyuv'[component]}=${value}`;
          if ('runs' in job) {
            const data = job.data.slice();
            data[job.runs[0].first * job.stride + component] = value;
            check(label, { ...job, data });
          } else {
            const vertices = job.vertices.slice(), uvs = Array.from(job.uvs);
            const target = component < 2 ? vertices : uvs;
            target[job.triangles[0] * 2 + component % 2] = value;
            check(label, { ...job, vertices, uvs });
          }
        }
      }
      if ('runs' in job) {
        // A gap before the first referenced vertex is outside the draw.
        const data = new Float32Array(job.data.length + job.stride);
        data[0] = NaN;
        data.set(job.data, job.stride);
        const runs = job.runs.map(run => ({ ...run, first: run.first + 1 }));
        if (flush({ ...job, runs, data }) !== null || !window.blitterEdges.ink(job.canvas)) failures.push('unused prefix rejected');
      }
      if (flush(job) !== null || !window.blitterEdges.ink(job.canvas)) failures.push('valid job did not recover');
      return failures;
    }, mode);
    expect(failures).toEqual([]);
  });

  for (const operation of ['bufferData', 'bufferSubData', 'texImage2D', 'drawArrays'] as const) {
    test(`${mode}: loss during ${operation} falls back in the interrupted frame`, async ({ page }) => {
      const result = await page.evaluate(({ mode, operation }) => {
        const probe = window.blitterEdges;
        const { gpu, gl, dom, canvas, root, frame, ink } = probe;
        const extension = gl.getExtension('WEBGL_lose_context');
        if (!extension) throw new Error('Missing WEBGL_lose_context');
        const original = gl[operation];
        let lost = false;
        Object.defineProperty(gl, operation, {
          configurable: true,
          value(...args: unknown[]) {
            Reflect.apply(original, gl, args);
            if (!lost) {
              extension.loseContext();
              lost = gl.isContextLost();
            }
          },
        });
        try {
          probe[mode].render(frame);
        } finally {
          Reflect.deleteProperty(gl, operation);
        }
        const active = mode === 'dom' ? dom.meshBackendActive : canvas.backendActive;
        const reason = mode === 'dom' ? dom.meshBackendFallbackReason : canvas.backendFallbackReason;
        const painted = ink(root[mode].querySelector('canvas')!) > 0;
        return { lost, active, reason, painted, retired: probe.retired(), textures: gpu.liveTextureCount };
      }, { mode, operation } as const);
      expect(result).toEqual({ lost: true, active: 'canvas2d', reason: 'context-lost', painted: true, retired: true, textures: 0 });
    });
  }

  test(`${mode}: double disposal and redraw balance a shared texture`, async ({ page }) => {
    const result = await page.evaluate(mode => {
      const probe = window.blitterEdges;
      const { gpu, frame, ink, root } = probe;
      const subject = probe[mode], peer = probe[mode === 'dom' ? 'canvas' : 'dom'];
      const counts = [];
      subject.render(frame);
      peer.render(frame);
      counts.push(gpu.liveTextureCount);
      subject.dispose();
      subject.dispose();
      counts.push(gpu.liveTextureCount);
      const detached = root[mode].childElementCount === 0;
      peer.dispose();
      counts.push(gpu.liveTextureCount);
      const previous = probe.canvas.canvas;
      previous.getContext('2d')!.clearRect(0, 0, previous.width, previous.height);
      subject.render(frame);
      const target = mode === 'dom' ? root.dom.querySelector('canvas')! : previous;
      const painted = ink(target) > 0;
      counts.push(gpu.liveTextureCount);
      subject.dispose();
      subject.dispose();
      counts.push(gpu.liveTextureCount);
      return { counts, detached, painted, remaining: root[mode].childElementCount };
    }, mode);
    expect(result).toEqual({ counts: [1, 1, 0, 1, 0], detached: true, painted: true, remaining: 0 });
  });
}

test('a texture allocation failure on a live context keeps its original error', async ({ page }) => {
  const message = await page.evaluate(() => {
    const { gl, canvas, frame } = window.blitterEdges;
    Object.defineProperty(gl, 'createTexture', { configurable: true, value: () => null });
    try {
      canvas.render(frame);
      return 'accepted';
    } catch (error) {
      if (!(error instanceof Error) || gl.isContextLost()) throw error;
      return error.message;
    } finally {
      Reflect.deleteProperty(gl, 'createTexture');
    }
  });
  expect(message).toBe('createTexture failed');
});
