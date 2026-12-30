import { frameAt, loadRig } from '../../rigFrames';
import { makeGlRoot } from '../stage';
import { DomRenderer } from '../../../src/DomRenderer';
import { type MeshContractSnapshot, meshContractSnapshot } from './snapshot';

export interface MeshSwitchProbeResult {
  slots: string[];
  initial: MeshContractSnapshot;
  held: MeshContractSnapshot;
  switches: Array<{
    knob: 'meshBackend' | 'triangleExpand';
    value: string | number;
    changed: MeshContractSnapshot;
    held: MeshContractSnapshot[];
    sameCanvases: boolean;
  }>;
}

/** #113/13: a live knob invalidates the held raster once, without replacing its backing. */
export async function meshSwitchProbe(): Promise<MeshSwitchProbeResult> {
  const assets = await loadRig('figure');
  const source = frameAt(assets, 'bare', 0);
  const frame = { order: source.order.filter((slot) => slot.kind === 'mesh') };
  const root = makeGlRoot();
  const renderer = new DomRenderer(root, assets.regionImages, assets.pageImages);
  renderer.pixelRatio = 1;
  renderer.meshBackend = 'canvas2d';
  try {
    const draw = (): MeshContractSnapshot => {
      renderer.render(frame);
      return meshContractSnapshot(renderer, root);
    };
    const initial = draw();
    const canvases = Array.from(root.querySelectorAll('canvas'));
    const held = draw();
    const switches: MeshSwitchProbeResult['switches'] = [];
    const change = (knob: 'meshBackend' | 'triangleExpand', value: 'canvas2d' | 'webgl' | number): void => {
      if (knob === 'meshBackend') renderer.meshBackend = value as 'canvas2d' | 'webgl';
      else renderer.triangleExpand = value as number;
      const changed = draw();
      const held = [draw(), draw()];
      switches.push({ knob, value, changed, held, sameCanvases: canvases.every((canvas, i) => canvas === root.querySelectorAll('canvas')[i]) });
    };
    change('meshBackend', 'webgl');
    change('triangleExpand', 2);
    change('meshBackend', 'canvas2d');
    change('triangleExpand', 0.5);
    return { slots: frame.order.map((slot) => slot.slot), initial, held, switches };
  } finally {
    renderer.dispose();
    root.remove();
    assets.dispose();
  }
}
