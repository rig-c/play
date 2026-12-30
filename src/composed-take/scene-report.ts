import {
  checkSceneCameraReportSize, decodeSceneCameraReport, SCENE_CAMERA_REPORT_MAX_BYTES, type SceneCameraRefusal,
} from '../scene-camera.js';
import type { ComposedTakeError } from '../composed-take.js';

type RefuseSceneCamera = (code: SceneCameraRefusal, detail: string, cause?: unknown) => never;

/** @internal */
export async function fetchSceneReport(
  url: string, observePhaseKeyTimes: boolean,
  refuseSceneCamera: RefuseSceneCamera, ErrorType: typeof ComposedTakeError,
): Promise<unknown> {
  if (typeof url !== 'string' || !url.trim()) {
    return refuseSceneCamera('SCENE_CAMERA_REPORT_INVALID', 'expected a scene report URL');
  }
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    if (!response.body) throw new Error('missing response body');
    const reader = response.body.getReader();
    let bytes = new Uint8Array(0);
    let total = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        const observed = total + value.byteLength;
        checkSceneCameraReportSize(observed, refuseSceneCamera);
        if (observed > bytes.length) {
          const capacity = Math.min(SCENE_CAMERA_REPORT_MAX_BYTES, Math.max(observed, bytes.length * 2, 4096));
          const grown = new Uint8Array(capacity);
          grown.set(bytes.subarray(0, total));
          bytes = grown;
        }
        bytes.set(value, total);
        total = observed;
      }
    } catch (error) {
      void reader.cancel().catch(() => {});
      throw error;
    } finally {
      reader.releaseLock();
    }
    return decodeSceneCameraReport(bytes.subarray(0, total), refuseSceneCamera, observePhaseKeyTimes);
  } catch (error) {
    if (error instanceof ErrorType) throw error;
    return refuseSceneCamera('SCENE_CAMERA_REPORT_INVALID', `could not read the scene report at ${url}`, error);
  }
}

/** @internal */
export async function hashModelResponse(response: Response, refuseSceneCamera: RefuseSceneCamera): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (typeof subtle?.digest !== 'function') {
    return refuseSceneCamera('SCENE_CAMERA_MODEL_MISMATCH',
      'could not compute SHA-256 for the exact model response bytes because Web Crypto subtle.digest is unavailable (browsers require a secure context)');
  }
  try {
    const bytes = await response.clone().arrayBuffer();
    const digest = await subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  } catch (error) {
    return refuseSceneCamera('SCENE_CAMERA_MODEL_MISMATCH', 'could not compute SHA-256 for the exact model response bytes with Web Crypto', error);
  }
}
