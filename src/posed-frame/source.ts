import {
  activeBones,
  type CompiledDocument,
  CoreInputError,
  documentPageLookup,
  type ModelPage,
  readUvSequences,
  type UvSource,
} from '@rig-c/core/core';

/** @internal */
export interface TriangleCache {
  /** Known frozen triangle arrays mapped by object identity to their kept frozen output. */
  byRef: WeakMap<readonly number[], number[]>;
  /** Frozen triangle lists kept for this slot and attachment, compared index for index on the fallback path. */
  lists: number[][];
}

/**
 * What a document's frames read besides the pose, built once per document
 * view (`frameSource`): where every region sits on its page, each record's
 * sequence, which bones are active, and the per-region arrays the frames
 * share.
 *
 * @internal Not part of the package API: it holds `rig-c/core` objects, and
 * the package's types name none of them.
 */
export interface FrameSource {
  doc: CompiledDocument;
  uv: UvSource;
  pages: ReadonlyMap<string, ModelPage>;
  active: ReadonlySet<string>;
  boneOf: ReadonlyMap<string, string>;
  /** Setup slot index by slot name (`doc.slots`), for direct O(1) slot-row and setup-drawOrder indexing. */
  slotIndex: ReadonlyMap<string, number>;
  /** Page UVs kept per placement and attachment UV array, so a mesh's `uvs` is one object for its lifetime. */
  uvs: WeakMap<object, Map<readonly number[], number[]>>;
  /** Region page UVs kept per placement, so a region's `uvs` is one object for its lifetime. */
  regionUvs: WeakMap<object, number[]>;
  /** Triangle caches kept per slot and attachment: frozen identity fast path plus value-checked fallback. */
  triangles: Map<string, Map<string, TriangleCache>>;
}

/**
 * Builds the frame source for one view of a document — the view the track was
 * opened on (`underSkin` / `underNoSkin`), since which bones are active is a
 * fact of the skin. `text` is the document's own text: the sequences' `start`
 * and `digits` are not kept by `readModel`, and `readUvSequences` reads them
 * off the parsed JSON.
 *
 * @internal
 */
export function frameSource(doc: CompiledDocument, parsed: unknown): FrameSource {
  if (doc.pages === null) {
    throw new CoreInputError(
      `a ${doc.spec} document does not state where each region sits on its page; build it with \`rigc build\``,
    );
  }
  const pages = new Map(doc.pages.map((page) => [page.name, page]));
  const boneOf = new Map<string, string>();
  const slotIndex = new Map<string, number>();
  for (let i = 0; i < doc.slots.length; i++) {
    const slot = doc.slots[i];
    boneOf.set(slot.name, slot.bone);
    slotIndex.set(slot.name, i);
  }
  return {
    doc,
    uv: { lookup: documentPageLookup(doc.pages), sequences: readUvSequences(parsed) },
    pages,
    active: activeBones(doc),
    boneOf,
    slotIndex,
    uvs: new WeakMap(),
    regionUvs: new WeakMap(),
    triangles: new Map(),
  };
}
