import { clipping } from './scene-camera/clipping.js';
import { direct } from './scene-camera/direct.js';
import { holdReference, holdTrace, measureRow13Hazard, sampleCompiledKey } from './scene-camera/hold.js';
import { legacy, mounted } from './scene-camera/mount.js';
import { refusals, reportByteBudget } from './scene-camera/refusals.js';

export type { Draw } from './scene-camera/capture.js';
export type { Backend, Clock, MountOptions, Move, Point, Source } from './scene-camera/types.js';

export const sceneCameraTest = { mounted, direct, legacy, refusals, clipping, reportByteBudget };
Object.assign(window, { sceneCameraTest });
export type SceneCameraWindow = typeof window & { sceneCameraTest: typeof sceneCameraTest };

const sceneHoldTest = { trace: holdTrace, reference: holdReference, measureRow13Hazard, sampleCompiledKey };
Object.assign(window, { sceneHoldTest });
export type SceneHoldWindow = typeof window & { sceneHoldTest: typeof sceneHoldTest };
