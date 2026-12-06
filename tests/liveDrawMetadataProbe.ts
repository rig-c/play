import { RigPlayer, type LiveFrame } from '../src/index';
import { loadRig } from './rigFrames';

function requireDrawMetadata(lease: LiveFrame, poser: string) {
  const read = lease.drawMetadata;
  if (typeof read !== 'function') throw new Error(`drawMetadata capability missing for ${poser}`);
  return read.bind(lease);
}

export async function liveDrawMetadataProbe(poser: 'auto' | 'oracle') {
  const assets = await loadRig('draw-metadata', { regions: 'none' });
  const player = new RigPlayer(document.createElement('div'), assets, { mode: 'canvas', poser, liveFrameChecks: true });
  try {
    player.play('cross', { loop: false });
    const frames = [0, 0.25, 0.25, 0.25, 0.25].map(dt => {
      player.advance(dt);
      const lease = player.liveFrame();
      const read = requireDrawMetadata(lease, player.poser);
      const rows = Array.from({ length: lease.count }, (_, index) => {
        const { slot, attachment } = lease.attachments[lease.drawOrder[index]];
        const { z, sequence } = read(index);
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
    const read = requireDrawMetadata(lease, player.poser);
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
      direct: refusal(() => lease.drawMetadata),
      heldRead: refusal(() => read(0)),
      heldMetadata: refusal(() => metadata.z),
      fresh: requireDrawMetadata(player.liveFrame(), player.poser)(0).z,
    };
  } finally {
    player.dispose();
    assets.dispose();
  }
}

export async function liveFrameOwnKeysProbe(poser: 'auto' | 'oracle') {
  const assets = await loadRig('turned', { regions: 'none' });
  try {
    return [false, true].map(liveFrameChecks => {
      const player = new RigPlayer(document.createElement('div'), assets, { mode: 'canvas', poser, liveFrameChecks });
      try {
        player.play('hold');
        // Keep symbols in the comparison using values Playwright can serialize.
        const keys = Reflect.ownKeys(player.liveFrame()).map(key => typeof key === 'symbol' ? { symbol: String(key) } : key);
        return { poser: player.poser, liveFrameChecks, keys };
      } finally {
        player.dispose();
      }
    });
  } finally {
    assets.dispose();
  }
}
