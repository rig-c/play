import { frameOf, frameSource, type PosedFrame, type PosedSlot } from '../../../src/posedFrame';
import { openTrack, underNoSkin } from '@rig-c/core/core';
import { loadRig } from '../../rigFrames';
import { type ReadDocument } from '../../../src/loadModel';
import { makeGlRoot } from '../stage';
import { DomRenderer } from '../../../src/DomRenderer';
import { CanvasRenderer } from '../../../src/CanvasRenderer';
import { type PosedFrameTrianglesProbeResult } from './results';
import { referenceFrameOfOracle } from './oracle';

export async function probeCanonicalRigs(): Promise<PosedFrameTrianglesProbeResult['canonicalRigs']> {
  const canonicalRigList: Array<[string, string]> = [
    ['wind-wave', 'idle'],
    ['look', 'turn'],
    ['glow', 'burn'],
    ['flex', 'wave'],
    ['figure', 'walk'],
    ['batch-context', 'idle'],
  ];
  const canonicalRigs: PosedFrameTrianglesProbeResult['canonicalRigs'] = [];

  for (const [rig, preferredAnim] of canonicalRigList) {
    const assets = await loadRig(rig);
    try {
      const read = assets.document as ReadDocument;
      const view = underNoSkin(read.doc);
      const source = frameSource(view, read.parsed);
      const oracleSource = frameSource(view, read.parsed);
      const legacyTris = new Map<string, number[][]>();
      const anim = view.animations.find((a) => a.name === preferredAnim)?.name ?? view.animations[0].name;
      const track = openTrack(view, anim, { loop: true, reset: 'animation' });
      const frameCount = 24;
      let frameDiffs = 0;
      let allFrozen = true;
      let allCanonicalRefEqual = true;
      let valueScanElementReads = 0;
      let meshSlotsPerFrame = 0;
      let triangleIndicesPerFrame = 0;

      // Wrap every cached list in `source.triangles` with a Proxy that counts
      // index reads if `lists.find` ever scans an existing cached list.
      const wrapListsWithReadCounter = (): void => {
        for (const byAttachment of source.triangles.values()) {
          for (const cache of byAttachment.values()) {
            cache.lists = cache.lists.map(
              (list) =>
                new Proxy(list, {
                  get(target, prop, receiver) {
                    if (typeof prop === 'string' && /^\d+$/.test(prop)) valueScanElementReads++;
                    return Reflect.get(target, prop, receiver);
                  },
                }),
            );
          }
        }
      };

      let lastFrame: PosedFrame | null = null;
      let lastOracleFrame: PosedFrame | null = null;
      for (let f = 0; f < frameCount; f++) {
        const pose = f === 0 ? track.first : track.step(1 / 60);
        const actual = frameOf(source, pose);
        if (f === 0) wrapListsWithReadCounter();
        const expected = referenceFrameOfOracle(oracleSource, pose, legacyTris);
        if (JSON.stringify(actual) !== JSON.stringify(expected)) frameDiffs++;
        const meshDrawn = pose.drawn.filter((d) => d.kind === 'mesh');
        const meshSlots = actual.order.filter((s): s is Extract<PosedSlot, { kind: 'mesh' }> => s.kind === 'mesh');
        if (f === 0) {
          meshSlotsPerFrame = meshSlots.length;
          triangleIndicesPerFrame = meshSlots.reduce((sum, m) => sum + m.triangles.length, 0);
        }
        for (let m = 0; m < meshSlots.length; m++) {
          if (!Object.isFrozen(meshSlots[m].triangles)) allFrozen = false;
          if (meshSlots[m].triangles !== meshDrawn[m].triangles) allCanonicalRefEqual = false;
        }
        lastFrame = actual;
        lastOracleFrame = expected;
      }

      // Verify pixel parity between `actual` and `expected` across DomRenderer (webgl, canvas2d) and CanvasRenderer.
      let domWebglPixelDiffs = 0;
      let domCanvas2dPixelDiffs = 0;
      let canvasModePixelDiffs = 0;
      let heldMeshReused = 0;
      if (lastFrame !== null && lastOracleFrame !== null) {
        for (const backend of ['webgl', 'canvas2d'] as const) {
          const rootA = makeGlRoot();
          const rootB = makeGlRoot();
          const renA = new DomRenderer(rootA, assets.regionImages, assets.pageImages);
          const renB = new DomRenderer(rootB, assets.regionImages, assets.pageImages);
          renA.pixelRatio = 1;
          renB.pixelRatio = 1;
          renA.meshBackend = backend;
          renB.meshBackend = backend;
          try {
            renA.render(lastFrame);
            renB.render(lastOracleFrame);
            if (backend === 'webgl') {
              renA.render(lastFrame);
              heldMeshReused = renA.meshReuseCount;
            }
            const canvasesA = Array.from(rootA.querySelectorAll('canvas'));
            const canvasesB = Array.from(rootB.querySelectorAll('canvas'));
            let diffs = 0;
            for (let c = 0; c < canvasesA.length; c++) {
              const ca = canvasesA[c];
              const cb = canvasesB[c];
              if (!cb || ca.width !== cb.width || ca.height !== cb.height) {
                diffs++;
                continue;
              }
              const da = ca.getContext('2d')!.getImageData(0, 0, ca.width, ca.height).data;
              const db = cb.getContext('2d')!.getImageData(0, 0, cb.width, cb.height).data;
              for (let k = 0; k < da.length; k++) if (da[k] !== db[k]) diffs++;
            }
            if (backend === 'webgl') domWebglPixelDiffs = diffs;
            else domCanvas2dPixelDiffs = diffs;
          } finally {
            renA.dispose();
            renB.dispose();
            rootA.remove();
            rootB.remove();
          }
        }
        const rootCA = makeGlRoot();
        const rootCB = makeGlRoot();
        const cRenA = new CanvasRenderer(rootCA, assets.pageImages);
        const cRenB = new CanvasRenderer(rootCB, assets.pageImages);
        cRenA.pixelRatio = 1;
        cRenB.pixelRatio = 1;
        try {
          cRenA.render(lastFrame);
          cRenB.render(lastOracleFrame);
          const ca = rootCA.querySelector('canvas')!;
          const cb = rootCB.querySelector('canvas')!;
          const da = ca.getContext('2d')!.getImageData(0, 0, ca.width, ca.height).data;
          const db = cb.getContext('2d')!.getImageData(0, 0, cb.width, cb.height).data;
          for (let k = 0; k < da.length; k++) if (da[k] !== db[k]) canvasModePixelDiffs++;
        } finally {
          cRenA.dispose();
          cRenB.dispose();
          rootCA.remove();
          rootCB.remove();
        }
      }

      canonicalRigs.push({
        rig,
        frames: frameCount,
        meshSlotsPerFrame,
        triangleIndicesPerFrame,
        frameDiffs,
        allFrozen,
        allCanonicalRefEqual,
        valueScanElementReads,
        domWebglPixelDiffs,
        domCanvas2dPixelDiffs,
        canvasModePixelDiffs,
        heldMeshReused,
      });
    } finally {
      assets.dispose();
    }
  }
  return canonicalRigs;
}
