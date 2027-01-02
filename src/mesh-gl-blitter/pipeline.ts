import { ALIGN } from './packing.js';
import { FRAGMENT_SHADER, FRAME_FRAGMENT_SHADER, FRAME_VERTEX_SHADER, VERTEX_SHADER } from './programs.js';

export function createPipeline(gl: WebGLRenderingContext, link: (vertex: string, fragment: string) => WebGLProgram) {
  function layout(name: string, program: WebGLProgram) {
    gl.useProgram(program);
    const scale = gl.getUniformLocation(program, 'uScale');
    const origin = gl.getUniformLocation(program, 'uOrigin');
    if (!scale || !origin) throw new Error(name + ' program uniforms not found');
    gl.uniform1i(gl.getUniformLocation(program, 'uTex'), 0);
    const pos = gl.getAttribLocation(program, 'aPos');
    const uv = gl.getAttribLocation(program, 'aUV');
    return { program, scale, origin, pos, uv };
  }

  let meshProgram: WebGLProgram | null = null;
  let frameProgram: WebGLProgram | null = null;
  try {
    meshProgram = link(VERTEX_SHADER, FRAGMENT_SHADER);
    const mesh = layout('mesh', meshProgram);
    frameProgram = link(FRAME_VERTEX_SHADER, FRAME_FRAGMENT_SHADER);
    const frame = layout('frame', frameProgram);
    const color = gl.getAttribLocation(frame.program, 'aColor');
    const dark = gl.getAttribLocation(frame.program, 'aDark');

    // One dynamic buffer for both programs; each flush binds its own layout
    // (bindMesh / bindFrame), so neither sees the other's attribute state.
    const buffer = gl.createBuffer();
    if (!buffer) throw new Error('createBuffer failed');
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.enable(gl.BLEND);
    gl.enable(gl.SCISSOR_TEST);
    gl.clearColor(0, 0, 0, 0);
    gl.activeTexture(gl.TEXTURE0);
    // No larger than MAX_VIEWPORT_DIMS, so that a job's window up to maxSize
    // is one viewport (see placePiece), and on the ALIGN grid, so that a
    // window's corner keeps the piece phase.
    const viewport = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array | null;
    const side = Math.min((gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) as number) || 4096, 8192, viewport?.[0] || 4096, viewport?.[1] || 4096);
    const maxSize = Math.floor(side / ALIGN) * ALIGN;
    return { mesh, frame: { ...frame, color, dark }, maxSize };
  } catch (error) {
    if (meshProgram) gl.deleteProgram(meshProgram);
    if (frameProgram) gl.deleteProgram(frameProgram);
    throw error;
  }
}
