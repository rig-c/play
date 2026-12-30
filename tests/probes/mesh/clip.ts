import { frameAt, loadRig } from '../../rigFrames';
import { makeGlRoot } from '../stage';
import { DomRenderer } from '../../../src/DomRenderer';
import { type PosedFrame } from '../../../src/posedFrame';
import { withTrailing } from '../clipping';
import { type MeshContractSnapshot, meshContractSnapshot } from './snapshot';

export interface MovingMeshClipProbeResult {
  slots: string[];
  sameMeshGeometry: boolean;
  polygonDeltas: number[];
  runs: Array<{
    backend: 'canvas2d' | 'webgl';
    path: 'root' | 'element';
    first: MeshContractSnapshot;
    moved: MeshContractSnapshot;
    held: MeshContractSnapshot;
    clipWrites: [number, number, number];
    pathsBefore: string[];
    pathsAfter: string[];
  }>;
}

/** #113/14: the two authored clip polygons differ by (7,7); neither mesh moves. */
export async function movingMeshClipProbe(): Promise<MovingMeshClipProbeResult> {
  const assets = await loadRig('figure');
  try {
    const meshes = (animation: string): PosedFrame => ({
      order: frameAt(assets, animation, 0).order.filter((slot) => slot.kind === 'mesh'),
    });
    const before = meshes('tilted');
    const after = meshes('tilted_moved');
    const firstClip = before.order[0].clip;
    const nextClip = after.order[0].clip;
    if (!firstClip || !nextClip) throw new Error('figure tilted frames must carry their authored clips');
    const sameMeshGeometry = before.order.every((slot, i) => {
      const next = after.order[i];
      return slot.kind === 'mesh' && next.kind === 'mesh'
        && JSON.stringify(slot.vertices) === JSON.stringify(next.vertices)
        && slot.uvs === next.uvs && slot.triangles === next.triangles;
    });
    const runs: MovingMeshClipProbeResult['runs'] = [];
    for (const backend of ['canvas2d', 'webgl'] as const) {
      for (const path of ['root', 'element'] as const) {
        const root = makeGlRoot();
        const renderer = new DomRenderer(root, assets.regionImages, assets.pageImages);
        renderer.pixelRatio = 1;
        renderer.meshBackend = backend;
        try {
          // The existing undrawn trailing-slot control closes the root fast path,
          // leaving the same two real mesh slots on the per-element clip path.
          const draw = (frame: PosedFrame): MeshContractSnapshot => {
            renderer.render(path === 'element' ? withTrailing(frame) : frame);
            return meshContractSnapshot(renderer, root);
          };
          const paths = (): string[] => path === 'root'
            ? [root.style.clipPath]
            : Array.from(root.querySelectorAll('canvas'), (canvas) => canvas.style.clipPath);
          const first = draw(before);
          const firstWrites = renderer.clipWriteCount;
          const pathsBefore = paths();
          const moved = draw(after);
          const movedWrites = renderer.clipWriteCount;
          const pathsAfter = paths();
          const held = draw(after);
          runs.push({ backend, path, first, moved, held, clipWrites: [firstWrites, movedWrites, renderer.clipWriteCount], pathsBefore, pathsAfter });
        } finally {
          renderer.dispose();
          root.remove();
        }
      }
    }
    return {
      slots: before.order.map((slot) => slot.slot),
      sameMeshGeometry,
      polygonDeltas: nextClip.polygon.map((v, i) => v - firstClip.polygon[i]),
      runs,
    };
  } finally {
    assets.dispose();
  }
}
