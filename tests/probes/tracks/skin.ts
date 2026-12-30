import { loadRig } from '../../rigFrames';
import { RigPlayer } from '../../../src/index';
import { type PosedFrame } from '../../../src/posedFrame';

export interface SkinProbeResult {
  skins: string[];
  /** What the emblem slot draws under no skin, after `player.skin = 'alt'`, and back. */
  emblemNoSkin: string | null;
  emblemAlt: string | null;
  emblemBack: string | null;
  /** The switch keeps the animation and the track time. */
  animationKept: boolean;
  timeBefore: number;
  timeAfter: number;
  /** The switched pose equals a player constructed with that skin and seeked to the same time: bones and every drawn vertex. */
  boneMismatches: string[];
  frameSame: boolean;
  /** The pose after the switch is what the next draw shows. */
  drawnAfterSwitch: string | null;
  /** An unknown skin: refused by name, player unchanged. */
  unknownError: string;
  skinAfterUnknown: string | undefined;
  emblemAfterUnknown: string | null;
  /** A skin set before `play`: the first pose of the track `play` then opens. */
  setupEmblemAlt: string | null;
}

/**
 * `RigPlayer.skin` (#74, item 3): the skin changed on a live player. The
 * figure test rig's `alt` skin alone fills the `emblem` slot (with the visor
 * art), so a switch is visible as that slot drawing or not. The oracle for
 * the pose after the switch is a player constructed under that skin and
 * seeked to the same time.
 */
export async function skinProbe(): Promise<SkinProbeResult> {
  const assets = await loadRig('figure');
  const root = document.getElementById('root');
  if (!root) throw new Error('#root missing');
  root.replaceChildren();
  const emblemOf = (player: RigPlayer): string | null => {
    const slot = player.posedFrame().order.find((s) => s.slot === 'emblem');
    return slot && slot.kind === 'region' ? slot.region : null;
  };
  const time = 0.7;

  // A skin set before `play` is the one the track `play` opens poses under.
  const setupPlayer = new RigPlayer(root, assets);
  setupPlayer.skin = 'alt';
  setupPlayer.play('walk');
  const setupEmblemAlt = emblemOf(setupPlayer);
  setupPlayer.dispose();

  const player = new RigPlayer(root, assets);
  player.play('walk');
  player.seek(time);
  const emblemNoSkin = emblemOf(player);
  const timeBefore = player.time;
  player.skin = 'alt';
  const emblemAlt = emblemOf(player);
  const timeAfter = player.time;
  const animationKept = player.current === 'walk';
  player.draw();
  const drawnAfterSwitch = emblemOf(player);

  const oracle = new RigPlayer(root, assets, { skin: 'alt' });
  oracle.play('walk');
  oracle.seek(time);
  const boneMismatches: string[] = [];
  for (const name of ['hip', 'head', 'leg_f', 'arm_f_lo']) {
    const a = player.bone(name);
    const b = oracle.bone(name);
    for (const f of ['x', 'y', 'a', 'b', 'c', 'd', 'scaleX', 'scaleY', 'active'] as const) {
      if (!Object.is(a[f], b[f])) boneMismatches.push(`${name}.${f}`);
    }
  }
  const geometry = (frame: PosedFrame) =>
    JSON.stringify(frame.order.map((s) => [s.slot, s.kind === 'region' ? s.region : s.page, s.kind === 'region' ? s.corners : s.vertices]));
  const frameSame = geometry(player.posedFrame()) === geometry(oracle.posedFrame());
  oracle.dispose();

  let unknownError = '';
  try {
    player.skin = 'no_such_skin';
  } catch (error) {
    unknownError = error instanceof Error ? error.message : String(error);
  }
  const skinAfterUnknown = player.skin;
  const emblemAfterUnknown = emblemOf(player);

  player.skin = undefined;
  const emblemBack = emblemOf(player);
  player.dispose();
  assets.dispose();
  return {
    skins: [...assets.skins],
    emblemNoSkin,
    emblemAlt,
    emblemBack,
    animationKept,
    timeBefore,
    timeAfter,
    boneMismatches,
    frameSame,
    drawnAfterSwitch,
    unknownError,
    skinAfterUnknown,
    emblemAfterUnknown,
    setupEmblemAlt,
  };
}
