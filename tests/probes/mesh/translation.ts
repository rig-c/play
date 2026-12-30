import { loadRig } from '../../rigFrames';
import { makeGlRoot } from '../stage';
import { DomRenderer } from '../../../src/DomRenderer';
import { RigPlayer } from '../../../src/index';
import { type MeshContractSnapshot, meshContractSnapshot } from './snapshot';

export interface HeldMeshTranslateProbeResult {
  runs: Array<{
    backend: 'canvas2d' | 'webgl';
    slots: string[];
    first: MeshContractSnapshot;
    moved: MeshContractSnapshot;
    held: MeshContractSnapshot;
    time: [number, number];
    vertexDeltas: number[];
    cssDelta: [number, number];
    screenDelta: [number, number];
    screenSizeUnchanged: boolean;
    sameCanvas: boolean;
    changedRasterChannels: number;
    centreAlpha: number;
  }>;
}

/** #113/18, #130: move duo's held sheet through the core adjust hook. */
export async function heldMeshTranslateProbe(options: { startX?: number; moveX?: number; moveY?: number } = {}): Promise<HeldMeshTranslateProbeResult> {
  const assets = await loadRig('duo');
  const runs: HeldMeshTranslateProbeResult['runs'] = [];
  const startX = options.startX ?? 90;
  const moveX = options.moveX ?? 7;
  const moveY = options.moveY ?? 5;
  try {
    for (const backend of ['canvas2d', 'webgl'] as const) {
      const root = makeGlRoot();
      // #130 restores the original x=90 regression: 26→33 crosses a
      // Float32 exponent boundary and one measured delta is 7 + 2^-19.
      // It must reuse, as must the x=200 exact-translation control.
      const player = new RigPlayer(root, assets, {
        meshBackend: backend,
        adjust: (bones) => { bones.bone('sheet').x = startX; },
      });
      const renderer = player.renderer as DomRenderer;
      renderer.pixelRatio = 1;
      try {
        player.play('shift', { loop: false });
        player.pause();
        player.draw();
        const first = meshContractSnapshot(renderer, root);
        const canvas = root.querySelector('canvas');
        if (!canvas) throw new Error('duo sheet canvas missing');
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('duo sheet has no 2d blit context');
        const original = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        // Computed matrix() serialization rounds large coordinates to a few
        // significant digits; the inline translate retains the exact pixels.
        const beforeMatrix = new DOMMatrix(canvas.style.transform);
        const beforeBox = canvas.getBoundingClientRect();
        const timeBefore = player.time;
        const beforeMesh = player.posedFrame(['sheet']).order[0];
        if (beforeMesh.kind !== 'mesh') throw new Error('duo sheet is not a mesh');
        // Defaults are the authored setup (90,100) moved (+7,+5).
        player.adjust = (bones) => {
          bones.bone('sheet').x = startX + moveX;
          bones.bone('sheet').y += moveY;
        };
        const afterMesh = player.posedFrame(['sheet']).order[0];
        if (afterMesh.kind !== 'mesh') throw new Error('duo sheet is not a mesh after adjust');
        player.draw();
        const moved = meshContractSnapshot(renderer, root);
        const movedMatrix = new DOMMatrix(canvas.style.transform);
        const movedBox = canvas.getBoundingClientRect();
        const raster = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        let changedRasterChannels = 0;
        for (let i = 0; i < original.length; i++) if (original[i] !== raster[i]) changedRasterChannels++;
        // The centre of the sheet is opaque ramp art, strictly inside both triangles.
        const centreAlpha = ctx.getImageData(65, 25, 1, 1).data[3];
        player.draw();
        runs.push({
          backend,
          slots: player.posedFrame(['sheet']).order.map((slot) => slot.slot),
          first,
          moved,
          held: meshContractSnapshot(renderer, root),
          time: [timeBefore, player.time],
          // The renderer reads every posed vertex through Float32 scratch;
          // the core's unrotated b=cos(90°) leaves a sub-ulp world offset.
          vertexDeltas: afterMesh.vertices.map((v, i) => Math.fround(v) - Math.fround(beforeMesh.vertices[i])),
          cssDelta: [movedMatrix.e - beforeMatrix.e, movedMatrix.f - beforeMatrix.f],
          screenDelta: [movedBox.x - beforeBox.x, movedBox.y - beforeBox.y],
          screenSizeUnchanged: movedBox.width === beforeBox.width && movedBox.height === beforeBox.height,
          sameCanvas: canvas === root.querySelector('canvas'),
          changedRasterChannels,
          centreAlpha,
        });
      } finally {
        player.dispose();
        root.remove();
      }
    }
    return { runs };
  } finally {
    assets.dispose();
  }
}
