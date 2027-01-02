import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodePng } from '@rig-c/core/plate';

export const HERE = fileURLToPath(new URL('..', import.meta.url));

export function write(rig: string, file: string, w: number, h: number, rgba: Uint8Array): void {
  const dir = join(HERE, rig, rig === 'turned' || rig === 'named' ? 'art' : 'parts');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, file), encodePng(w, h, rgba));
  console.log(`  ${rig}/${file} ${w}x${h}`);
}
