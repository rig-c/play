import { CanvasRenderer, DomRenderer, RigPlayer, loadModel } from '../../src/index.js';
import { mountComposedTake } from '../../src/composed-take.js';

export async function openClips(modelUrl: string) {
  const assets = await loadModel({ modelUrl });
  const player = new RigPlayer(document.createElement('div'), assets, { mode: 'canvas' });
  player.play('idle', { loop: true });
  const backdrop = player.posedFrame(null).order.find(slot => slot.slot === 'backdrop')!;
  const box = document.createElement('div');
  box.style.cssText = 'position:relative;width:128px;height:128px;overflow:hidden;background:black';
  const root = document.createElement('div');
  root.style.cssText = 'position:absolute;left:64px;top:128px';
  box.append(root);
  document.body.append(box);
  const dom = new DomRenderer(root, assets.regionImages, assets.pageImages);
  const canvas = new CanvasRenderer(document.createElement('div'), assets.pageImages);
  canvas.viewport = assets.stage;
  canvas.backend = 'canvas2d';
  return {
    async draw(polygon: number[] | null, drop: boolean) {
      const clip = polygon ? { polygon, inverse: false, convex: false } : undefined;
      const frame = { order: [{ ...backdrop, clip }] };
      dom.render(drop ? { order: [backdrop] } : frame);
      canvas.render(frame);
      const counts = () => [dom.clipCount, dom.clipSkipCount, canvas.clipCount, canvas.clipSkipCount];
      const first = counts();
      canvas.render(frame);
      await Promise.all([...root.querySelectorAll('img')].map(image => image.decode()));
      return { first, framesReused: canvas.framesReused, reused: counts(), pixels: canvas.canvas.toDataURL() };
    },
    dispose() {
      dom.dispose();
      canvas.dispose();
      player.dispose();
      assets.dispose();
      box.remove();
    },
  };
}

export { mountComposedTake };
