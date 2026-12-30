import type { CompiledDocument } from '@rig-c/core/core';
import { compileRuntime, RuntimeRefusal, type RuntimeModel } from '@rig-c/core/runtime';

type RuntimeSelection = { model: RuntimeModel } | { reason: string };

export function selectRuntimeModel(view: CompiledDocument): RuntimeSelection {
  // RuntimePose.apply defaults to physics='none'; its looping step() alone
  // does not implement the player's clamped/replayed clock and movement API.
  const physics = view.constraints.find(constraint => constraint.kind === 'physics');
  if (physics) {
    return { reason: `physics constraint "${physics.name}" requires player clock, seek and movement integration` };
  }
  try {
    return { model: compileRuntime(view) };
  } catch (error) {
    if (!(error instanceof RuntimeRefusal)) throw error;
    return { reason: error.message };
  }
}

export function runtimeAnimationRefusal(model: RuntimeModel, animation: string): string | undefined {
  const refused = model.refused.find(value => value.animation === animation);
  return refused === undefined ? undefined : new RuntimeRefusal(refused.missing).message;
}

export function runtimeAnimationTime(time: number, duration: number, loop: boolean): number {
  return duration === 0 ? 0 : loop ? time % duration : Math.min(time, duration);
}
