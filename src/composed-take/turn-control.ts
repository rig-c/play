import type { CameraMode, createCameraHandoff } from '../composed-camera.js';
import type { RigPlayer, BoneAdjust } from '../player.js';
import { normalizedDial, type TurnDial } from '../turnDials.js';
import type { createScenePlayback } from './scene-playback.js';

type Point = { readonly x: number; readonly y: number };
type TurnValue = Pick<TurnDial, 'axis' | 'min' | 'max'> & {
  readonly baked: number;
  readonly pointer: number;
  readonly value: number;
};
const NEUTRAL = { x: 0, y: 0 };
function turnCoordinate(axis: TurnDial['axis'], point: Point): number {
  return axis === 'pitch' ? point.y : point.x;
}

export function createTurnControl(
  dials: readonly TurnDial[], scene: ReturnType<typeof createScenePlayback>,
  handoff: ReturnType<typeof createCameraHandoff>, hasSceneDeclaration: boolean,
  currentMode: () => CameraMode, fullRange: number,
) {
  let turnInput = { weight: 0, pointer: NEUTRAL };
  let posedTurnInput = turnInput;
  let turnValues: readonly TurnValue[] = [];

  const adjustTurn: BoneAdjust = (bones, ctx) => {
    scene.apply(bones, ctx);
    const { weight, pointer } = turnInput;
    turnValues = dials.map(dial => {
      const { axis, bone, channel, min, max } = dial;
      const locals = bones.bone(bone);
      // Core starts each pose from setup and applies the live timelines before this hook.
      const baked = locals[channel];
      const n = turnCoordinate(axis, pointer) / fullRange;
      const limited = normalizedDial(n, dial);
      const value = weight === 0 ? baked : (1 - weight) * baked + weight * limited;
      if (value !== baked) locals[channel] = value;
      return { axis, min, max, baked, pointer: limited, value };
    });
    posedTurnInput = turnInput;
  };

  function syncTurn(next: CameraMode): void {
    if (!dials.length) return;
    const mode = currentMode();
    const weight = mode === 'parallax' && next === mode ? handoff.weight : 0;
    const pointer = weight === 0 ? NEUTRAL : handoff.pointer;
    if (weight !== turnInput.weight || pointer.x !== turnInput.pointer.x || pointer.y !== turnInput.pointer.y) {
      turnInput = { weight, pointer };
    }
  }

  function changedExternalAdjust(player: RigPlayer): boolean {
    const current = player.adjust !== null && player.adjust !== adjustTurn;
    return scene.setExternalAdjust(current);
  }

  function syncAdjust(player: RigPlayer, changed: boolean): void {
    if (!hasSceneDeclaration) {
      if (player.adjust === adjustTurn && posedTurnInput !== turnInput) player.repose();
      return;
    }
    const needsHook = dials.length > 0 || scene.clock !== null;
    if (needsHook && player.adjust === null) player.adjust = adjustTurn;
    else if (!needsHook && player.adjust === adjustTurn) player.adjust = null;
    else if (changed || posedTurnInput !== turnInput) player.repose();
  }

  function readouts(target: Point, hovering: boolean) {
    return turnValues.map(reading => {
      const n = turnCoordinate(reading.axis, target);
      const clamped = currentMode() === 'parallax' && hovering && (Math.abs(n) >= fullRange
        || (n < 0 && reading.min === 0) || (n > 0 && reading.max === 0));
      return { ...reading, clamped };
    });
  }

  return { adjustTurn, syncTurn, changedExternalAdjust, syncAdjust, readouts };
}
