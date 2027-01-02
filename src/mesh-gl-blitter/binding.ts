import type { BlendMode } from '../posedFrame.js';
import { frameAttributes } from './buffers.js';

export interface PipelinePrograms {
  mesh: { program: WebGLProgram; pos: number; uv: number };
  frame: { program: WebGLProgram; pos: number; uv: number; color: number; dark: number };
}

/**
 * Tracks the currently bound WebGL program, vertex attribute layout, and blend
 * mode across mesh and frame flushes on the shared context.
 */
export class ProgramBinding {
  readonly blend: { current: BlendMode | null } = { current: null };
  private bound: 'mesh' | 8 | 11 | null = null;
  private readonly attributes: number[];

  constructor(
    private readonly gl: WebGLRenderingContext,
    private readonly programs: PipelinePrograms,
  ) {
    this.attributes = [...new Set([
      programs.mesh.pos, programs.mesh.uv,
      programs.frame.pos, programs.frame.uv, programs.frame.color, programs.frame.dark,
    ])].filter(location => location >= 0);
  }

  /** The mesh tier's layout, [x, y, u, v], and its premultiplied source-over. */
  bindMesh(): void {
    if (this.bound === 'mesh') return;
    const gl = this.gl;
    const { mesh } = this.programs;
    this.bound = null;
    gl.useProgram(mesh.program);
    this.disableAttributes();
    gl.enableVertexAttribArray(mesh.pos);
    gl.enableVertexAttribArray(mesh.uv);
    gl.vertexAttribPointer(mesh.pos, 2, gl.FLOAT, false, 16, 0);
    gl.vertexAttribPointer(mesh.uv, 2, gl.FLOAT, false, 16, 8);
    // Frame runs can leave a different blend on the shared context.
    if (this.blend.current !== 'Normal') {
      this.blend.current = null;
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      this.blend.current = 'Normal';
    }
    this.bound = 'mesh';
  }

  /** The frame layout: [x, y, u, v, r, g, b, a], and [dr, dg, db] at stride 11. */
  bindFrame(stride: 8 | 11): void {
    if (this.bound === stride) return;
    const gl = this.gl;
    const { frame } = this.programs;
    const switchingProgram = this.bound === null || this.bound === 'mesh';
    this.bound = null;
    if (switchingProgram) gl.useProgram(frame.program);
    this.disableAttributes();
    frameAttributes(gl, stride, frame.pos, frame.uv, frame.color, frame.dark);
    this.bound = stride;
  }

  reset(): void {
    this.bound = null;
    this.blend.current = null;
  }

  private disableAttributes(): void {
    const gl = this.gl;
    for (const location of this.attributes) gl.disableVertexAttribArray(location);
  }
}
