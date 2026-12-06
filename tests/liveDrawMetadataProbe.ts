import { RigPlayer } from '../src/index';
import { loadRig } from './rigFrames';

export async function liveDrawMetadataProbe(poser: 'auto' | 'oracle') {
  const assets = await loadRig('draw-metadata', { regions: 'none' });
  const player = new RigPlayer(document.createElement('div'), assets, { mode: 'canvas', poser, liveFrameChecks: true });
  try {
    player.play('cross', { loop: false });
    const frames = [0, 0.25, 0.25, 0.25, 0.25].map(dt => {
      player.advance(dt);
      const lease = player.liveFrame();
      const rows = Array.from({ length: lease.count }, (_, index) => {
        const { slot, attachment } = lease.attachments[lease.drawOrder[index]];
        const { z, sequence } = lease.drawMetadata(index);
        return { slot, attachment, z, sequence };
      });
      return { time: player.time, rows };
    });
    return { poser: player.poser, frames };
  } finally {
    player.dispose();
    assets.dispose();
  }
}

export async function staleDrawMetadataProbe(poser: 'auto' | 'oracle') {
  const assets = await loadRig('draw-metadata', { regions: 'none' });
  const player = new RigPlayer(document.createElement('div'), assets, { mode: 'canvas', poser, liveFrameChecks: true });
  try {
    player.play('cross', { loop: false });
    const lease = player.liveFrame();
    const generation = lease.generation;
    const read = lease.drawMetadata.bind(lease);
    const metadata = read(0);
    const before = metadata.z;
    player.advance(0.5);

    const refusal = (action: () => unknown) => {
      try {
        action();
        return null;
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    };
    return {
      poser: player.poser,
      generation,
      before,
      direct: refusal(() => lease.drawMetadata(0)),
      heldRead: refusal(() => read(0)),
      heldMetadata: refusal(() => metadata.z),
      fresh: player.liveFrame().drawMetadata(0).z,
    };
  } finally {
    player.dispose();
    assets.dispose();
  }
}
