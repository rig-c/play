import { DomRenderer } from '../../../src/DomRenderer';

export interface MeshContractSnapshot {
  drawn: number;
  reused: number;
  realloc: number;
  activeBackend: 'canvas2d' | 'webgl';
  backing: Array<[number, number]>;
}

export function meshContractSnapshot(renderer: DomRenderer, root: HTMLElement): MeshContractSnapshot {
  return {
    drawn: renderer.meshCount,
    reused: renderer.meshReuseCount,
    realloc: renderer.canvasReallocCount,
    activeBackend: renderer.meshBackendActive,
    backing: Array.from(root.querySelectorAll('canvas'), (canvas) => [canvas.width, canvas.height]),
  };
}
