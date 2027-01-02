import type { CanvasViewport } from '../CanvasRenderer.js';
import { stageTop } from './coverage.js';
import type { CameraMode } from '../composed-camera.js';
import { loadModel, type ModelAssets } from '../loadModel.js';
import { bindSceneCameraReport, sceneCameraDriftEvidence, type SceneCameraFrame, type SceneCameraRefusal } from '../scene-camera.js';
import { hashModelResponse } from './scene-report.js';

type Options = {
  camera?: CameraMode; hoverHold?: boolean; pointerScenePhase?: 'horizontal'; planes?: object;
  loop: boolean; sceneReportUrl?: string;
};
type AdmissionError = new (code: 'COMPOSED_INVALID_CAMERA' | 'COMPOSED_POINTER_SCENE_PHASE_UNAVAILABLE'
  | 'COMPOSED_POINTER_SCENE_PHASE_UNSUPPORTED_MODE' | 'COMPOSED_POINTER_SCENE_PHASE_CONFLICT'
  | 'COMPOSED_HOVER_HOLD_UNSUPPORTED_MODE' | 'COMPOSED_STAGE_REQUIRED', detail: string, cause?: unknown) => Error;

export function takeAdmission(ComposedTakeError: AdmissionError,
  refuseSceneCamera: (code: SceneCameraRefusal, detail: string, cause?: unknown) => never,
) {
  function checkMode(mode: CameraMode): void {
    if (mode !== 'fixed' && mode !== 'pan' && mode !== 'parallax') {
      throw new ComposedTakeError('COMPOSED_INVALID_CAMERA', `unknown camera mode ${String(mode)}`);
    }
  }

  function checkOptions(options: Options) {
    if (!options || typeof options !== 'object' || Array.isArray(options)) {
      throw new ComposedTakeError('COMPOSED_INVALID_CAMERA', 'composed take options must be an object');
    }
    const own = <K extends keyof Options>(key: K): Options[K] | undefined =>
      Object.hasOwn(options, key) ? options[key] : undefined;
    const rawCamera = own('camera');
    const initial = rawCamera === undefined ? 'fixed' : rawCamera;
    checkMode(initial);
    const hoverHold = own('hoverHold');
    if (hoverHold !== undefined && typeof hoverHold !== 'boolean') {
      throw new ComposedTakeError('COMPOSED_INVALID_CAMERA', `hoverHold must be a boolean, got ${String(hoverHold)}`);
    }
    const pointerScenePhase = own('pointerScenePhase');
    const phaseEnabled = pointerScenePhase !== undefined;
    function phaseUnavailable(reason: string): never {
      throw new ComposedTakeError('COMPOSED_POINTER_SCENE_PHASE_UNAVAILABLE', reason);
    }
    function checkPointerSceneMode(mode: CameraMode): void {
      if (phaseEnabled && mode !== 'fixed') {
        throw new ComposedTakeError('COMPOSED_POINTER_SCENE_PHASE_UNSUPPORTED_MODE', 'pointerScenePhase requires Fixed');
      }
    }
    checkPointerSceneMode(initial);
    if (phaseEnabled && hoverHold === true) {
      throw new ComposedTakeError('COMPOSED_POINTER_SCENE_PHASE_CONFLICT', 'pointerScenePhase and hoverHold cannot both control the scene phase');
    }
    if (phaseEnabled && (pointerScenePhase !== 'horizontal' || own('planes') === undefined)) {
      phaseUnavailable('pointerScenePhase requires horizontal selection on a named-plane take');
    }
    function checkHoverHoldMode(mode: CameraMode): void {
      if (hoverHold === true && mode === 'pan') {
        throw new ComposedTakeError('COMPOSED_HOVER_HOLD_UNSUPPORTED_MODE', 'Pan does not support hover-hold');
      }
    }
    checkHoverHoldMode(initial);
    const loop = own('loop') as boolean;
    const sceneReportUrl = own('sceneReportUrl');
    if (phaseEnabled && (loop !== true || sceneReportUrl === undefined)) {
      phaseUnavailable('pointerScenePhase requires a looping digest-bound keyed take');
    }
    function checkCamera(next: CameraMode) {
      checkMode(next);
      checkPointerSceneMode(next);
      checkHoverHoldMode(next);
    }
    return { initial, hoverHold, phaseEnabled, phaseUnavailable, checkCamera, loop, sceneReportUrl };
  }

  async function loadTake(modelUrl: string, digest: string | null) {
    let sha256 = '';
    const assets = await loadModel({
      modelUrl, regions: 'none', setsUrl: null, crossOrigin: 'anonymous',
      ...(digest === null ? {} : { fetch: async (input, init) => {
        const response = await fetch(input, init);
        if (response.ok) {
          sha256 = await hashModelResponse(response, refuseSceneCamera);
          if (sha256 !== digest) refuseSceneCamera('SCENE_CAMERA_MODEL_MISMATCH', 'the scene camera SHA-256 does not match the consumed model');
        }
        return response;
      } }),
    }).catch(error => {
      if (error instanceof Error && /(?:problem\(s\): |; )(?:stage[.: ]|section "stage" is missing(?=; | — |$))/.test(error.message)) {
        if (digest !== null) refuseSceneCamera('SCENE_CAMERA_VIEW_INVALID', 'the compiled model needs a valid stage', error);
        throw new ComposedTakeError('COMPOSED_STAGE_REQUIRED', 'the compiled model needs a valid stage', error);
      }
      throw error;
    });
    return { assets, sha256 };
  }

  function bindCamera(report: unknown, digest: string | null, assets: ModelAssets, sha256: string,
    phaseEnabled: boolean, phaseUnavailable: (reason: string) => never,
  ) {
    const bound = digest === null ? null : bindSceneCameraReport(report, { sha256, stage: assets.stage, animations: assets.animations }, refuseSceneCamera);
    const driftEvidence = bound && sceneCameraDriftEvidence(report, refuseSceneCamera);
    function cameraFor(animation: string, animationTime: number, loop: boolean, backdropSteps?: ReadonlySet<number>): SceneCameraFrame | null {
      const view = bound?.sample(animation, { basis: 'compiled', seconds: animationTime }, backdropSteps) ?? null;
      if (view && view.loop !== loop) {
        if (phaseEnabled) phaseUnavailable('pointerScenePhase requires a looping authored camera track');
        refuseSceneCamera('SCENE_CAMERA_CLIP_MISMATCH', `loop must match the authored camera track for ${JSON.stringify(animation)}`);
      }
      return view;
    }
    return { bound, driftEvidence, cameraFor };
  }
  function requireStage(stage: ModelAssets['stage']): CanvasViewport {
    if (!stage || ![stage.x, stage.y, stage.width, stage.height, stage.x + stage.width, stageTop(stage)].every(Number.isFinite)
      || stage.x + stage.width <= stage.x || stageTop(stage) <= stage.y) {
      throw new ComposedTakeError('COMPOSED_STAGE_REQUIRED', 'the compiled model needs a positive stage with finite coordinates');
    }
    return stage;
  }

  return { checkOptions, loadTake, bindCamera, requireStage };
}
