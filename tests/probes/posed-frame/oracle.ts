import { clipCover, type FrameSource, type PosedClip, type PosedFrame, type PosedSlot } from '../../../src/posedFrame';
import { drawnRegions, meshPageUvs, type RawPose, regionPageUvs } from '@rig-c/core/core';

/**
 * Reference pre-#198 `frameOf` oracle (value-scanned triangles, unconditional
 * Map preparations) and the planted stale-cache mutants for #198.
 */
export function referenceFrameOfOracle(
  source: FrameSource,
  pose: RawPose,
  legacyTriangles: Map<string, number[][]>,
  mutant?: 'slot-only' | 'slot-attachment-first',
): PosedFrame {
  const { drawn: regions, why } = drawnRegions(source.doc, pose.shown, pose.drawOrder, source.uv);
  if (regions === null) throw new Error(`the page UVs are not posed: ${why}`);
  const regionOf = new Map(regions.map((r) => [r.slot, r]));
  const rows = new Map(pose.slots.map((row) => [row[0], row]));
  const z = new Map(pose.drawOrder.map((slot, index) => [slot, index]));
  const cover = clipCover(pose, source.active, () => true);
  const order: PosedSlot[] = [];
  for (const d of pose.drawn) {
    const bone = source.boneOf.get(d.slot);
    if (bone === undefined || !source.active.has(bone)) continue;
    const found = regionOf.get(d.slot)!;
    const row = rows.get(d.slot)!;
    const tint: [number, number, number, number] = [
      (row[2] as number) * d.colour[0],
      (row[3] as number) * d.colour[1],
      (row[4] as number) * d.colour[2],
      (row[5] as number) * d.colour[3],
    ];
    const darkRow = row[6];
    const common = {
      slot: d.slot,
      z: z.get(d.slot) as number,
      blend: (row[8] ?? 'Normal') as PosedSlot['blend'],
      tint,
      ...(darkRow === null ? {} : { dark: [darkRow[0] as number, darkRow[1] as number, darkRow[2] as number] as [number, number, number] }),
      ...(cover.has(d.slot) ? { clip: cover.get(d.slot) as PosedClip } : {}),
    };
    const page = source.pages.get(found.found.page.name);
    if (d.kind === 'region') {
      let keptUvs = source.regionUvs.get(found.found);
      if (keptUvs === undefined) {
        keptUvs = regionPageUvs(found.found.region, found.found.page);
        source.regionUvs.set(found.found, keptUvs);
      }
      order.push({
        ...common,
        kind: 'region',
        region: found.region,
        corners: d.vertices,
        page: found.found.page.name,
        pma: page?.pma === true,
        uvs: keptUvs,
      });
    } else {
      const art = found.art as readonly number[];
      let byArt = source.uvs.get(found.found);
      if (byArt === undefined) {
        byArt = new Map();
        source.uvs.set(found.found, byArt);
      }
      let keptUvs = byArt.get(art);
      if (keptUvs === undefined) {
        keptUvs = meshPageUvs(found.found.region, found.found.page, art);
        byArt.set(art, keptUvs);
      }
      let keptTris: number[];
      if (mutant === 'slot-only') {
        const key = d.slot;
        let lists = legacyTriangles.get(key);
        if (lists === undefined) {
          lists = [[...d.triangles]];
          legacyTriangles.set(key, lists);
        }
        keptTris = lists[0];
      } else if (mutant === 'slot-attachment-first') {
        const key = `${d.slot}\u0000${d.attachment}`;
        let lists = legacyTriangles.get(key);
        if (lists === undefined) {
          lists = [[...d.triangles]];
          legacyTriangles.set(key, lists);
        }
        keptTris = lists[0];
      } else {
        const key = `${d.slot}\u0000${d.attachment}`;
        let lists = legacyTriangles.get(key);
        if (lists === undefined) {
          lists = [];
          legacyTriangles.set(key, lists);
        }
        const wanted = d.triangles;
        let foundList = lists.find((list) => list.length === wanted.length && list.every((v, i) => v === wanted[i]));
        if (foundList === undefined) {
          foundList = [...wanted];
          lists.push(foundList);
        }
        keptTris = foundList;
      }
      order.push({
        ...common,
        kind: 'mesh',
        page: found.found.page.name,
        pma: page?.pma === true,
        vertices: d.vertices,
        uvs: keptUvs,
        triangles: keptTris,
        sequence: d.sequenceIndex,
      });
    }
  }
  return { order };
}
