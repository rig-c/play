import { createPointerSceneClock, createSceneClock, type CameraMode } from '../composed-camera.js';
import type { ModelAssets, ReadDocument } from '../loadModel.js';
import { RigPlayer, type BoneAdjust } from '../player.js';
import { bindSceneHold, buildScenePhase, type BoundSceneCamera, type SceneCameraFrame, type SceneHoldBinding } from '../scene-camera.js';

type ScenePlaybackOptions = {
  initial: CameraMode;
  hoverHold: boolean | undefined;
  phaseEnabled: boolean;
  transitionSeconds: number;
  assets: ModelAssets;
  report: unknown;
  bound: BoundSceneCamera | null;
  sampledBackdrop: string | undefined;
  planes: ReadonlyMap<string, string>;
  backdropPlane: string;
  dialBones: ReadonlySet<string>;
  cameraFor: (animation: string, animationTime: number, loop: boolean, backdropSteps?: ReadonlySet<number>) => SceneCameraFrame | null;
  phaseUnavailable: (reason: string) => never;
  isHovering: () => boolean;
  pointerPhase: () => number;
  refuse: (code: 'COMPOSED_HOVER_HOLD_UNAVAILABLE' | 'COMPOSED_POINTER_SCENE_PHASE_UNVERIFIED_COVERAGE', detail: string) => never;
};

/** @internal */
export function createScenePlayback({
  initial, hoverHold, phaseEnabled, transitionSeconds, assets, report, bound, sampledBackdrop, planes, backdropPlane,
  dialBones, cameraFor, phaseUnavailable, isHovering, pointerPhase, refuse,
}: ScenePlaybackOptions) {
  let scene: {
    mode: CameraMode; animation: string | null; loop: boolean;
    binding: SceneHoldBinding; clock: ReturnType<typeof createSceneClock> | null;
  } = { mode: initial, animation: null, loop: false, binding: { behavior: 'additive' }, clock: null };
  const bindings = new Map<string, SceneHoldBinding>();
  const travels = new Map<string, Extract<ReturnType<typeof buildScenePhase>, { ok: true }>>();
  let replaying = false;
  let composedTracks = false;
  let skin: string | undefined;
  let externalAdjust = false;

  function requireFixedHold(next: CameraMode, binding: SceneHoldBinding): void {
    if (next !== 'fixed' || hoverHold !== true || binding.behavior === 'hold') return;
    const detail = binding.behavior === 'refused' ? binding.reason : 'the take needs a digest-bound scene_driven binding';
    return refuse('COMPOSED_HOVER_HOLD_UNAVAILABLE', detail);
  }

  function sceneBinding(animation: string, loop: boolean): SceneHoldBinding {
    const key = JSON.stringify([animation, loop]);
    const existing = bindings.get(key);
    if (existing) return existing;
    const view = phaseEnabled ? cameraFor(animation, 0, loop)
      : bound?.sample(animation, { basis: 'compiled', seconds: 0 }) ?? null;
    const binding = bindSceneHold(report, (assets.document as ReadDocument).doc, animation, view, loop,
      sampledBackdrop, dialBones);
    bindings.set(key, binding);
    return binding;
  }

  function pointerTravel(animation: string, loop: boolean, binding: SceneHoldBinding) {
    if (!bound || binding.behavior !== 'hold') {
      return phaseUnavailable(binding.behavior === 'refused' ? binding.reason : 'the take needs a digest-bound scene_driven binding');
    }
    const cached = travels.get(animation);
    if (cached) return cached;
    const backdrop = sampledBackdrop;
    if (backdrop === undefined || planes.get(backdrop) !== backdropPlane) {
      return refuse('COMPOSED_POINTER_SCENE_PHASE_UNVERIFIED_COVERAGE', 'the sampled slot must belong to the backdrop plane');
    }
    const duration = assets.animations.find(take => take.name === animation)?.duration;
    const result = buildScenePhase({
      report, doc: (assets.document as ReadDocument).doc, animation, backdrop, pageImages: assets.pageImages, binding,
      viewAt: phase => phase === duration ? bound.sample(animation, { endpoint: 'terminal' })
        : cameraFor(animation, phase, loop, binding.backdropSteps),
    });
    if (!result.ok) {
      if (result.kind === 'unavailable') return phaseUnavailable(result.reason);
      return refuse('COMPOSED_POINTER_SCENE_PHASE_UNVERIFIED_COVERAGE', result.reason);
    }
    travels.set(animation, result);
    return result;
  }

  function configureScene(next: CameraMode, animation: string | null, loop: boolean, time: number,
    reset = false, selecting = false): boolean {
    if (!reset && scene.mode === next && scene.animation === animation && scene.loop === loop) {
      if (selecting) requireFixedHold(next, scene.binding);
      return false;
    }
    const wasHolding = scene.clock !== null;
    let binding: SceneHoldBinding = { behavior: 'additive' };
    if ((phaseEnabled || (next !== 'pan' && (hoverHold ?? next === 'parallax'))) && animation !== null) {
      binding = sceneBinding(animation, loop);
      if (composedTracks && binding.behavior === 'hold') {
        binding = { behavior: 'refused', reason: 'scene hold requires a single unmixed animation track' };
      } else if (skin !== undefined && binding.behavior === 'hold') {
        binding = { behavior: 'refused', reason: `backdrop depends on unverified skin ${JSON.stringify(skin)}` };
      } else if (externalAdjust && binding.behavior === 'hold') {
        binding = { behavior: 'refused', reason: 'backdrop depends on an external player local adjustment' };
      }
    }
    if (selecting) requireFixedHold(next, binding);
    let travel: ReturnType<typeof pointerTravel> | null = null;
    if (phaseEnabled) {
      if (animation === null) return phaseUnavailable('pointerScenePhase needs an active take');
      travel = pointerTravel(animation, loop, binding);
    }
    scene = { mode: next, animation, loop, binding,
      clock: travel ? createPointerSceneClock(time, transitionSeconds, isHovering(), travel, pointerPhase)
        : binding.behavior === 'hold' ? createSceneClock(time, transitionSeconds, isHovering()) : null };
    return wasHolding || scene.clock !== null;
  }

  const apply: BoneAdjust = (bones, ctx) => {
    if (!replaying && scene.binding.behavior === 'hold' && scene.clock && ctx.animation === scene.animation && ctx.trackTime !== null) {
      scene.clock.advance(ctx.trackTime);
      scene.binding.apply(bones, scene.clock.phase);
    }
  };

  function setExternalAdjust(current: boolean): boolean {
    if (current === externalAdjust) return false;
    externalAdjust = current;
    return true;
  }

  function wrapPlayer(poser: RigPlayer, resetSceneAtEntry: () => void): void {
    // Wrap this take's operations while keeping its player on the public
    // RigPlayer prototype shared by both installed package entries.
    const base = RigPlayer.prototype;

    function replay(operation: () => void): void {
      replaying = true;
      try { operation(); } finally { replaying = false; }
    }

    function composeWithoutScene(operation: () => void): void {
      if (phaseEnabled) phaseUnavailable('pointerScenePhase requires a single unmixed animation track');
      replay(operation);
      composedTracks = true;
      resetSceneAtEntry();
    }

    const methods: Pick<RigPlayer, 'play' | 'seek' | 'queue' | 'clear' | 'queueClear' | 'setAlpha'> = {
      play(name, options = {}) {
        const { track = 0, mix = 0, alpha = 1, additive = false } = options;
        if (phaseEnabled) {
          if (track !== 0 || mix !== 0 || alpha !== 1 || additive || options.loop === false) {
            phaseUnavailable('pointerScenePhase requires a single unmixed looping animation track');
          }
          pointerTravel(name, true, sceneBinding(name, true));
        }
        replay(() => base.play.call(poser, name, options));
        composedTracks ||= track !== 0 || mix !== 0 || alpha !== 1 || additive;
        resetSceneAtEntry();
      },
      seek(...args) {
        replay(() => base.seek.call(poser, ...args));
        resetSceneAtEntry();
      },
      queue(...args) {
        composeWithoutScene(() => base.queue.call(poser, ...args));
      },
      clear(...args) {
        composeWithoutScene(() => base.clear.call(poser, ...args));
      },
      queueClear(...args) {
        composeWithoutScene(() => base.queueClear.call(poser, ...args));
      },
      setAlpha(...args) {
        composeWithoutScene(() => base.setAlpha.call(poser, ...args));
      },
    };
    for (const [name, value] of Object.entries(methods)) {
      Object.defineProperty(poser, name, { value, configurable: true, writable: true });
    }
    const skinProperty = Object.getOwnPropertyDescriptor(base, 'skin')!;
    Object.defineProperty(poser, 'skin', {
      ...skinProperty,
      set(name: string | undefined) {
        if (name === poser.skin) return;
        if (phaseEnabled) phaseUnavailable('pointerScenePhase requires the certified backdrop skin');
        replay(() => skinProperty.set!.call(poser, name));
        skin = poser.skin;
        resetSceneAtEntry();
      },
    });
  }

  return {
    get binding() { return scene.binding; },
    get clock() { return scene.clock; },
    configureScene, apply, setExternalAdjust, wrapPlayer,
  };
}
