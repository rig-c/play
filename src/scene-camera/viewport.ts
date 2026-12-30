import type { CanvasViewport } from '../CanvasRenderer.js';
import { finite, isRecord, positive, usableZoom, type Refuse } from './validation.js';

export type Sample = { pan: readonly [number, number]; zoom: number };
export type OutputSize = Readonly<Pick<CanvasViewport, 'width' | 'height'>>;

export function validViewport(view: unknown): view is CanvasViewport {
  return isRecord(view) && finite(view.x) && finite(view.y) && positive(view.width) && positive(view.height)
    && finite(view.x + view.width) && view.x + view.width > view.x
    && finite(view.y + view.height) && view.y + view.height > view.y;
}

export function cameraView(stage: CanvasViewport, { pan, zoom }: Sample, label: string, refuse: Refuse<'SCENE_CAMERA_VIEW_INVALID'>): CanvasViewport {
  const centerX = stage.x + stage.width / 2 + pan[0];
  const centerY = stage.y + (stage.height - (stage.height / 2 + pan[1]));
  const halfWidth = stage.width / zoom / 2;
  const halfHeight = stage.height / zoom / 2;
  const x = centerX - halfWidth;
  const y = centerY - halfHeight;
  const width = centerX + halfWidth - x;
  const height = centerY + halfHeight - y;
  const view = { x, y, width, height };
  if (!usableZoom(zoom) || !validViewport(view) || !positive(width * zoom) || !positive(height * zoom)) {
    refuse('SCENE_CAMERA_VIEW_INVALID', `${label} needs a finite, positive, noncollapsed camera view`);
  }
  return view;
}
