import { loadModel } from '../../src/index.js';
import type { Source } from './types.js';

export const digest = async (bytes: BufferSource) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
  byte => byte.toString(16).padStart(2, '0')).join('');

export async function response(url: string) {
  const result = await fetch(url);
  if (!result.ok) throw new Error(`Fetch failed for ${url}: ${result.status}`);
  return result;
}

export async function readBinding({ modelUrl, sceneReportUrl }: Source) {
  if (!sceneReportUrl) throw new Error('A scene report URL is required for direct binding');
  const [reportRes, modelRes, assets] = await Promise.all([
    response(sceneReportUrl), response(modelUrl), loadModel({ modelUrl, regions: 'none', setsUrl: null }),
  ]);
  try {
    const [report, bytes] = await Promise.all([reportRes.json(), modelRes.arrayBuffer()]);
    const model = { sha256: await digest(bytes), stage: assets.stage, animations: assets.animations };
    return { model, report, assets };
  } catch (error) {
    assets.dispose();
    throw error;
  }
}

export const required = <T>(value: T | null, label: string) => {
  if (value === null) throw new Error(`Missing ${label}`);
  return value;
};

export function refusal(action: () => unknown) {
  try { action(); return null; }
  catch (error) {
    if (!(error instanceof Error)) throw error;
    return { code: 'code' in error ? error.code : undefined, message: error.message };
  }
}
