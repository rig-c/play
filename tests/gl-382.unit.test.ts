import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { FrameJob, MeshBlitJob } from '../src/MeshGlBlitter.js';

type BlitterModule = typeof import('../src/MeshGlBlitter.js');

let setups = 0;

async function setup() {
  const url = new URL('../src/MeshGlBlitter.ts', import.meta.url);
  url.searchParams.set('setup', String(++setups));
  const lib: BlitterModule = await import(url.href);
  const calls: string[] = [];
  const textures = new Set<object>();
  const programs: object[] = [];
  const usedPrograms: object[] = [];
  const pointers: [number, number, number][] = [];
  const enabled = new Set<number>();
  const offscreen = Object.assign(new EventTarget(), { width: 300, height: 150, getContext: (): object => gl });
  const on = (call: string) => () => { calls.push(call); };
  const noop = () => undefined;
  const index: Record<string, number> = { aPos: 0, aUV: 1, aColor: 2, aDark: 3 };
  let capacity = 0;
  const driver = { lost: false, texError: 0, texException: undefined as Error | undefined, canAllocate: true };
  const texParams = new Map<number, number>();
  const gl = {
    MAX_VIEWPORT_DIMS: 0x0d3a,
    MAX_RENDERBUFFER_SIZE: 0x84e8,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    CLAMP_TO_EDGE: 0x812f,
    NO_ERROR: 0,
    get drawingBufferWidth() { return driver.lost ? 0 : offscreen.width; },
    get drawingBufferHeight() { return driver.lost ? 0 : offscreen.height; },
    getParameter: (name: number): Int32Array | number => name === gl.MAX_VIEWPORT_DIMS ? new Int32Array([1024, 1024]) : 1024,
    createBuffer: () => ({}), bindBuffer: noop, enable: noop, clearColor: noop, activeTexture: noop,
    createProgram: () => { const program = {}; programs.push(program); return program; },
    deleteProgram: noop,
    createShader: () => ({}), shaderSource: noop, compileShader: noop, getShaderParameter: () => true,
    attachShader: noop, detachShader: noop, deleteShader: noop, linkProgram: noop, getProgramParameter: () => true,
    useProgram: (program: object) => { usedPrograms.push(program); },
    getUniformLocation: () => ({}), uniform1i: noop, getAttribLocation: (_program: object, name: string) => index[name],
    disableVertexAttribArray: (location: number) => { enabled.delete(location); },
    enableVertexAttribArray: (location: number) => { enabled.add(location); },
    vertexAttribPointer: (location: number, _size: number, _type: number, _normalized: boolean, stride: number, offset: number) => {
      pointers.push([location, stride, offset]);
    },
    vertexAttrib3f: noop, blendFunc: noop, blendFuncSeparate: noop,
    bufferData: (_target: number, bytes: number) => { capacity = bytes; calls.push('allocate'); },
    getBufferParameter: () => capacity, bufferSubData: on('write vertices'),
    viewport: noop, uniform2f: noop, scissor: noop, clear: noop, drawArrays: on('draw'),
    isContextLost: () => driver.lost,
    createTexture: () => {
      if (!driver.canAllocate) return null;
      const texture = {};
      textures.add(texture);
      return texture;
    },
    deleteTexture: (texture: object) => { textures.delete(texture); calls.push('delete texture'); },
    bindTexture: noop, pixelStorei: noop,
    texParameteri: (_target: number, pname: number, param: number) => { texParams.set(pname, param); },
    texImage2D: () => {
      calls.push('upload texture');
      if (driver.texException) throw driver.texException;
    },
    getError: () => {
      calls.push('check upload');
      const error = driver.texError;
      driver.texError = 0;
      return error;
    },
  };
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => offscreen } });
  let gpu: ReturnType<BlitterModule['getMeshGlBlitter']>;
  try {
    gpu = lib.getMeshGlBlitter();
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'document', descriptor);
    else Reflect.deleteProperty(globalThis, 'document');
  }
  assert.ok(gpu);

  const ctx = { setTransform: noop, clearRect: on('clear destination'), drawImage: on('blit') };
  const canvas = { width: 8, height: 8, getContext: () => ctx } as unknown as HTMLCanvasElement;
  const page = {
    currentSrc: 'atlas.png', src: 'atlas.png', complete: true, naturalWidth: 8, naturalHeight: 8,
  };
  const atlas = page as unknown as HTMLImageElement;
  // Protocol fixtures record GL calls and commits. They make no pixel or pose claims.
  const mesh: MeshBlitJob = { canvas, page: atlas, pma: false, ratio: 1, width: 8, height: 8,
    vertices: new Float64Array(6), uvs: new Float32Array(6), triangles: [0, 1, 2] };
  const frame: FrameJob = { canvas, width: 8, height: 8, stride: 8, data: new Float32Array(33),
    runs: [{ page: atlas, pma: false, blend: 'Normal', first: 0, count: 3 }] };
  return { lib, gpu, gl, driver, calls, textures, texParams, offscreen, programs, usedPrograms, enabled, pointers, page, mesh, frame };
}

test('backend selection retires a lost context before the event, and ignores restoration', async () => {
  const { lib, gpu, driver, offscreen, mesh, calls } = await setup();
  gpu.retain(mesh.page);
  assert.equal(gpu.flush([mesh]), null);
  assert.equal(gpu.liveTextureCount, 1);
  calls.length = 0;
  driver.lost = true;
  assert.ok(lib.getMeshGlBlitter() === null, 'a dirty-skip render would still select WebGL');
  assert.equal(gpu.liveTextureCount, 0);
  assert.equal(lib.meshGlUnavailableReason(), 'context-lost');
  assert.equal(offscreen.dispatchEvent(new Event('webglcontextlost', { cancelable: true })), true);
  driver.lost = false;
  offscreen.dispatchEvent(new Event('webglcontextrestored'));
  gpu.release(mesh.page);
  assert.equal(gpu.flush([mesh]), 'context-lost');
  assert.equal(lib.getMeshGlBlitter(), null);
  assert.deepEqual(calls, []);
});

test('releasing a lease before the loss event clears all dead textures', async () => {
  const { gpu, driver, mesh, frame, page, calls } = await setup();
  gpu.retain(mesh.page);
  gpu.retain(mesh.page);
  assert.equal(gpu.flush([mesh]), null);
  const other = { ...page } as unknown as HTMLImageElement;
  gpu.retain(other);
  assert.equal(gpu.flushFrame({ ...frame, runs: [{ ...frame.runs[0], page: other }] }), null);
  assert.equal(gpu.liveTextureCount, 2);

  calls.length = 0;
  driver.lost = true;
  gpu.release(mesh.page);
  gpu.release(other);
  assert.equal(gpu.liveTextureCount, 0);
  assert.deepEqual(calls, []);
});

test('a silent texture upload error is freed without drawing, and both leases survive retry', async () => {
  const { gpu, driver, calls, textures, texParams, mesh, frame } = await setup();
  gpu.retain(mesh.page);
  gpu.retain(mesh.page);
  driver.texError = 0x0505; // OUT_OF_MEMORY from texImage2D.
  assert.equal(gpu.flush([mesh]), 'over-grant');
  assert.equal(gpu.liveTextureCount, 0);
  assert.equal(textures.size, 0);
  assert.equal(gpu.stats.passes, 0);
  assert.ok(!calls.includes('draw') && !calls.includes('clear destination'));

  assert.equal(gpu.flushFrame(frame), null);
  assert.equal(texParams.get(0x2802), 0x812f, 'TEXTURE_WRAP_S must be CLAMP_TO_EDGE for NPOT pages');
  assert.equal(texParams.get(0x2803), 0x812f, 'TEXTURE_WRAP_T must be CLAMP_TO_EDGE for NPOT pages');
  assert.equal(gpu.flush([mesh]), null);
  assert.equal(calls.filter(call => call === 'upload texture').length, 2);
  assert.equal(calls.filter(call => call === 'check upload').length, 2);
  gpu.release(mesh.page);
  assert.equal(gpu.liveTextureCount, 1);
  gpu.release(mesh.page);
  gpu.release(mesh.page);
  assert.equal(gpu.liveTextureCount, 0);
  assert.equal(textures.size, 0);

  gpu.retain(mesh.page);
  assert.equal(gpu.flush([mesh]), null);
  assert.equal(gpu.liveTextureCount, 1);
  gpu.release(mesh.page);
  assert.equal(gpu.liveTextureCount, 0);
  assert.equal(textures.size, 0);
});

test('thrown texture uploads free the uncommitted handle and preserve live-context errors', async () => {
  const { gpu, driver, calls, textures, frame } = await setup();
  const original = new Error('upload denied');
  driver.texException = original;
  assert.throws(() => gpu.flushFrame(frame), error => error === original);
  assert.equal(textures.size, 0);
  assert.equal(gpu.liveTextureCount, 0);
  assert.ok(!calls.includes('clear destination'));

  driver.texException = undefined;
  driver.canAllocate = false;
  assert.throws(() => gpu.flushFrame(frame), /^Error: createTexture failed$/);
  driver.canAllocate = true;
  assert.equal(gpu.flushFrame(frame), null);
});

test('loss during a throwing upload returns context-lost and never commits the destination', async () => {
  const { lib, gpu, gl, driver, calls, frame } = await setup();
  gl.texImage2D = () => { driver.lost = true; throw new Error('interrupted'); };
  assert.equal(gpu.flushFrame(frame), 'context-lost');
  assert.equal(gpu.liveTextureCount, 0);
  assert.equal(lib.getMeshGlBlitter(), null);
  assert.ok(!calls.includes('delete texture') && !calls.includes('clear destination'));
});

test('missing and unloaded pages, invalid sizes and invalid frame strides are rejected before GL work', async () => {
  const { gpu, mesh, frame, page, offscreen, calls, usedPrograms } = await setup();
  const run = frame.runs[0];
  const initialPrograms = usedPrograms.length;
  const noPage = undefined as unknown as HTMLImageElement;
  assert.equal(gpu.flush([{ ...mesh, page: noPage }]), 'over-grant');
  assert.equal(gpu.flushFrame({ ...frame, runs: [{ ...run, page: noPage }] }), 'over-grant');
  page.complete = false;
  assert.equal(gpu.flush([mesh]), 'over-grant');
  assert.equal(gpu.flushFrame(frame), 'over-grant');
  page.complete = true;
  for (const side of ['naturalWidth', 'naturalHeight'] as const) {
    page[side] = 0;
    assert.equal(gpu.flush([mesh]), 'over-grant');
    assert.equal(gpu.flushFrame(frame), 'over-grant');
    page[side] = 8;
  }
  for (const invalid of [-1, 0.5, NaN, Infinity]) {
    assert.equal(gpu.flush([{ ...mesh, width: invalid }]), 'over-grant');
    assert.equal(gpu.flushFrame({ ...frame, height: invalid }), 'over-grant');
  }
  assert.equal(gpu.flushFrame({ ...frame, stride: 0 as FrameJob['stride'] }), 'over-grant');
  assert.equal(usedPrograms.length, initialPrograms);
  assert.deepEqual([offscreen.width, offscreen.height, calls], [300, 150, []]);
  assert.equal(gpu.flush([mesh]), null);
  assert.equal(gpu.flushFrame(frame), null);
});

test('an empty mesh batch leaves the GL buffer and layout alone', async () => {
  const { gpu, gl, driver, offscreen, usedPrograms } = await setup();
  const initialPrograms = usedPrograms.length;
  assert.equal(gpu.flush([]), null);
  assert.deepEqual([offscreen.width, offscreen.height], [300, 150]);
  assert.equal(usedPrograms.length, initialPrograms);
  assert.deepEqual(gpu.stats, { jobs: 0, passes: 0, pieces: 0, tiledJobs: 0 });
  driver.lost = true;
  assert.ok(gl.isContextLost());
  assert.equal(gpu.flush([]), 'context-lost');
});

test('frame stride changes update pointers without rebinding the same program', async () => {
  const { gpu, mesh, frame, programs, usedPrograms, enabled, pointers, calls } = await setup();
  usedPrograms.length = 0;
  const wide = { ...frame, stride: 11 as const };
  assert.equal(gpu.flushFrame(frame), null);
  assert.deepEqual([...enabled], [0, 1, 2]);
  assert.deepEqual(pointers.splice(0), [[0, 32, 0], [1, 32, 8], [2, 32, 16]]);
  assert.equal(gpu.flushFrame(wide), null);
  assert.deepEqual([...enabled], [0, 1, 2, 3]);
  assert.deepEqual(pointers.splice(0), [[0, 44, 0], [1, 44, 8], [2, 44, 16], [3, 44, 32]]);
  assert.equal(gpu.flushFrame(frame), null);
  assert.deepEqual([...enabled], [0, 1, 2]);
  assert.deepEqual(pointers.splice(0), [[0, 32, 0], [1, 32, 8], [2, 32, 16]]);
  assert.equal(gpu.flush([mesh]), null);
  assert.deepEqual([...enabled], [0, 1]);
  assert.equal(gpu.flushFrame(wide), null);
  assert.equal(usedPrograms.length, 3);
  assert.ok(usedPrograms[0] === programs[1] && usedPrograms[1] === programs[0] && usedPrograms[2] === programs[1]);
  assert.equal(calls.filter(call => call === 'draw').length, 5);
});

test('empty frame runs are skipped, and retain/get honour context loss before the event', async () => {
  const { gpu, driver, calls, frame, mesh } = await setup();
  const emptyRun = { ...frame, runs: [{ ...frame.runs[0], count: 0 }] };
  assert.equal(gpu.flushFrame(emptyRun), null);
  assert.ok(!calls.includes('draw'));

  driver.lost = true;
  gpu.retain(mesh.page);
  assert.equal(gpu.liveTextureCount, 0);
});

test('replacing gpu.stats still receives pass and piece counts on the next flush', async () => {
  const { gpu, mesh, frame } = await setup();
  gpu.stats = { jobs: 0, passes: 0, pieces: 0, tiledJobs: 0 };
  assert.equal(gpu.flush([mesh]), null);
  assert.equal(gpu.stats.passes, 1);
  assert.equal(gpu.stats.pieces, 1);

  gpu.stats = { jobs: 0, passes: 0, pieces: 0, tiledJobs: 0 };
  assert.equal(gpu.flushFrame(frame), null);
  assert.equal(gpu.stats.passes, 1);
  assert.equal(gpu.stats.pieces, 1);
});

test('compile, link, and pipeline failures clean up shaders and programs', async () => {
  const { link, compile } = await import('../src/mesh-gl-blitter/programs.js');
  const { createPipeline } = await import('../src/mesh-gl-blitter/pipeline.js');
  const events: string[] = [];
  const baseGl = () => ({
    VERTEX_SHADER: 1,
    FRAGMENT_SHADER: 2,
    LINK_STATUS: 3,
    COMPILE_STATUS: 4,
    ARRAY_BUFFER: 5,
    BLEND: 6,
    SCISSOR_TEST: 7,
    TEXTURE0: 8,
    MAX_VIEWPORT_DIMS: 9,
    MAX_RENDERBUFFER_SIZE: 10,
    createProgram: () => ({ kind: 'program' }),
    deleteProgram: () => events.push('deleteProgram'),
    createShader: (type: number) => ({ kind: 'shader', type }),
    shaderSource: () => {},
    compileShader: () => {},
    getShaderParameter: () => true,
    getShaderInfoLog: () => 'bad shader',
    attachShader: () => {},
    detachShader: () => events.push('detachShader'),
    deleteShader: () => events.push('deleteShader'),
    linkProgram: () => {},
    getProgramParameter: () => true,
    getProgramInfoLog: () => 'bad link',
    useProgram: () => {},
    getUniformLocation: () => ({}),
    uniform1i: () => {},
    getAttribLocation: () => 0,
    createBuffer: () => ({}),
  });

  const compileFail = { ...baseGl(), getShaderParameter: () => false } as unknown as WebGLRenderingContext;
  assert.throws(() => compile(compileFail, 1, 'x'), /shader compile failed/);
  assert.deepEqual(events.splice(0), ['deleteShader']);

  const linkFail = { ...baseGl(), getProgramParameter: () => false } as unknown as WebGLRenderingContext;
  assert.throws(() => link(linkFail, (t, s) => compile(linkFail, t, s), 'v', 'f'), /program link failed/);
  assert.deepEqual(events.splice(0), ['deleteProgram', 'detachShader', 'deleteShader', 'detachShader', 'deleteShader']);

  const okGl = baseGl() as unknown as WebGLRenderingContext;
  link(okGl, (t, s) => compile(okGl, t, s), 'v', 'f');
  assert.deepEqual(events.splice(0), ['detachShader', 'deleteShader', 'detachShader', 'deleteShader']);

  const bufFail = { ...baseGl(), createBuffer: () => null } as unknown as WebGLRenderingContext;
  assert.throws(() => createPipeline(bufFail, (v, f) => link(bufFail, (t, s) => compile(bufFail, t, s), v, f)), /createBuffer failed/);
  assert.equal(events.filter(e => e === 'deleteProgram').length, 2);
});
