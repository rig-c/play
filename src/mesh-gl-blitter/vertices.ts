// Frozen public topology remains the identity and mutation boundary. Only the
// raster loops read this private, weakly held copy; it never enters a frame.
const triangleReadSources = new WeakMap<object, ArrayLike<number>>();

/** @internal Ordinary indices for raster reads, preserving mutable inputs live. */
export function triangleReadSource(source: ArrayLike<number>): ArrayLike<number> {
  let kept = triangleReadSources.get(source);
  if (kept === undefined) {
    kept = Object.isFrozen(source) ? Array.from(source) : source;
    triangleReadSources.set(source, kept);
  }
  return kept;
}

/** Largest whole-float capacity representable by WebGL1's signed BUFFER_SIZE. */
export const MAX_VERTEX_BUFFER_BYTES = 0x7fff_fffc;
/** Bound the spare VBO storage retained by this module-level blitter. */
export const MAX_VERTEX_BUFFER_SLACK_BYTES = 256 * 1024;

// Inspect the Float32 result so scaling and narrowing cannot silently send
// non-finite positions or texture coordinates to a shader.
function finiteVertex(data: Float32Array, i: number): boolean {
  return Number.isFinite(data[i]) && Number.isFinite(data[i + 1]) &&
    Number.isFinite(data[i + 2]) && Number.isFinite(data[i + 3]);
}

interface MeshSource {
  vertices: Float64Array;
  uvs: ArrayLike<number>;
  triangles: ArrayLike<number>;
  ratio: number;
}

/** Expand indices directly into the upload. Return the next offset, or -1 on invalid input. */
export function appendMesh(data: Float32Array, offset: number, mesh: MeshSource): number {
  const { vertices, uvs, ratio } = mesh;
  const triangles = triangleReadSource(mesh.triangles);
  for (let t = 0; t < triangles.length; t++) {
    const vi = triangles[t] * 2;
    data[offset] = vertices[vi] * ratio;
    data[offset + 1] = vertices[vi + 1] * ratio;
    data[offset + 2] = uvs[vi];
    data[offset + 3] = uvs[vi + 1];
    if (!finiteVertex(data, offset)) return -1;
    offset += 4;
  }
  return offset;
}

/** Return the upload length, checking only coordinates referenced by a draw. */
export function frameFloats(
  data: Float32Array, stride: 8 | 11, runs: readonly { first: number; count: number }[],
): number {
  let floats = 0;
  for (const { first, count } of runs) {
    if (!Number.isInteger(first) || first < 0 || !Number.isInteger(count) || count < 0) return -1;
    const end = (first + count) * stride;
    if (end > data.length || end * Float32Array.BYTES_PER_ELEMENT > MAX_VERTEX_BUFFER_BYTES) return -1;
    for (let i = first * stride; i < end; i += stride) {
      if (!finiteVertex(data, i)) return -1;
    }
    floats = Math.max(floats, end);
  }
  return floats;
}
