import { createCameraHandoff, type CameraMode } from '../composed-camera.js';
import type { ReadDocument } from '../loadModel.js';
import type { RigPlayer } from '../player.js';
import { discoverTurnDials } from '../turnDials.js';
import { createScenePlayback } from './scene-playback.js';
import { createTurnControl } from './turn-control.js';

// Normalized distance from the stage center needed to reach each compiled endpoint.
const TURN_FULL_RANGE_AT_STAGE_EDGE = 1;

type SceneOptions = Omit<Parameters<typeof createScenePlayback>[0], 'dialBones'>;

export function sceneControl(options: SceneOptions, pointerTurn: boolean, animation: string, loop: boolean,
  currentMode: () => CameraMode,
) {
  const { assets, initial, transitionSeconds, report, phaseEnabled } = options;
  const dials = pointerTurn
    ? discoverTurnDials((assets.document as ReadDocument).parsed, assets.animations) : [];
  const handoff = createCameraHandoff(transitionSeconds);
  const hasSceneDeclaration = typeof report === 'object' && report !== null && Object.hasOwn(report, 'scene_driven');
  // Fixed phase selection never replaces a scene-owned dial with pointer turn.
  const dialBones = new Set(phaseEnabled ? [] : dials.map(dial => dial.bone));
  const scene = createScenePlayback({ ...options, dialBones });
  scene.configureScene(initial, animation, loop, 0, true, true);
  const { adjustTurn, syncTurn, changedExternalAdjust, syncAdjust, readouts } = createTurnControl(
    dials, scene, handoff, hasSceneDeclaration, currentMode, TURN_FULL_RANGE_AT_STAGE_EDGE,
  );

  function attach(poser: RigPlayer) {
    if (hasSceneDeclaration) {
      scene.wrapPlayer(poser, () => {
        changedExternalAdjust(poser);
        const entry = poser.entry();
        const changed = scene.configureScene(currentMode(), entry?.animation ?? null, entry?.loop ?? false, entry?.trackTime ?? 0, true);
        syncAdjust(poser, changed);
      });
    }

    return function syncPose(next: CameraMode, selecting = false): void {
      const entry = poser.entry();
      const changed = scene.configureScene(next, entry?.animation ?? null, entry?.loop ?? false, entry?.trackTime ?? 0,
        changedExternalAdjust(poser), selecting);
      syncTurn(next);
      // Paused, held or zero-time steps may retain the prior pose.
      syncAdjust(poser, changed);
    };
  }

  return { scene, handoff, attach, syncTurn, readouts, hasDials: dials.length > 0,
    adjust: dials.length || scene.clock ? adjustTurn : null };
}
