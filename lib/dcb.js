/**
 * DCB1 reader — dsh-cad's per-document binary body cache (`.dsh-cad/bins/<docId>.bin`).
 *
 * Layout, as observed on real documents:
 *   [0..4)   magic "DCB1"
 *   [4..8)   uint32 LE headerLength
 *   [8..)    headerLength bytes holding a JSON header, possibly padded:
 *            {"meshes":[{"name","vertexCount","triangleCount",
 *                       "posOffset","posBytes","nrmOffset","nrmBytes",
 *                       "idxOffset","idxBytes"}, ...],
 *             "bounds":{"min":[x,y,z],"max":[x,y,z]},"units":"mm"}
 *            (JSON ends at its last '}'; the declared length rounds up.)
 *   then      the typed-array pool, at byte offsets relative to a data start
 *            that is either 8+headerLength or the padded end of the JSON.
 *
 * Meshes are tessellations, so this backend measures exactly what a
 * tessellation can prove: volume, area, bbox, centroid, and — from the index
 * buffer alone — the Euler characteristic and connected-component count, i.e.
 * the genus, which is what separates a ring (genus 1) from a plate (genus 0).
 * Face-surface kinds and exact interference are NOT derivable here, so the
 * BRep backend (a STEP through cadorange) stays the authority for those.
 */
import fs from 'node:fs'

const MAGIC = 'DCB1'

/** Parse the container. Throws with a model-readable message on any mismatch. */
export function readDcb(buffer, label = 'bin') {
  if (buffer.length < 8 || buffer.subarray(0, 4).toString('ascii') !== MAGIC) {
    throw new Error(`${label}: not a DCB1 container (magic is ${JSON.stringify(buffer.subarray(0, 4).toString('latin1'))}) — dsh-cad writes these as .dsh-cad/bins/<docId>.bin`)
  }
  const headerLength = buffer.readUInt32LE(4)
  const region = buffer.subarray(8, 8 + headerLength).toString('utf8')
  const end = region.lastIndexOf('}')
  if (end < 0) throw new Error(`${label}: DCB1 header carries no JSON object`)
  let header
  try {
    header = JSON.parse(region.slice(0, end + 1))
  } catch (e) {
    throw new Error(`${label}: DCB1 header JSON is malformed: ${e.message}`)
  }
  if (!Array.isArray(header.meshes)) throw new Error(`${label}: DCB1 header has no "meshes" array`)

  // The pool start is ambiguous (padding after the JSON), so try the two
  // plausible anchors and keep the one whose byte ranges all fit the file.
  const anchors = [8 + headerLength, 8 + end + 1]
  let dataStart = null
  for (const a of anchors) {
    if (a >= buffer.length) continue
    let ok = true
    for (const m of header.meshes) {
      const need = Math.max(m.posOffset + m.posBytes, m.nrmOffset + m.nrmBytes, m.idxOffset + m.idxBytes)
      if (a + need > buffer.length) { ok = false; break }
    }
    if (ok) { dataStart = a; break }
  }
  if (dataStart === null) {
    throw new Error(`${label}: DCB1 mesh byte ranges do not fit the file (${buffer.length} bytes) — truncated or written by a newer dsh-cad`)
  }
  return { header, dataStart, buffer, label }
}

/** One mesh's typed arrays. Normals are optional (some writers omit them). */
export function meshArrays(doc, mesh) {
  const { buffer, dataStart } = doc
  const positions = new Float32Array(buffer.buffer.slice(buffer.byteOffset + dataStart + mesh.posOffset, buffer.byteOffset + dataStart + mesh.posOffset + mesh.posBytes))
  const indices = new Uint32Array(buffer.buffer.slice(buffer.byteOffset + dataStart + mesh.idxOffset, buffer.byteOffset + dataStart + mesh.idxOffset + mesh.idxBytes))
  const normals = mesh.nrmBytes > 0
    ? new Float32Array(buffer.buffer.slice(buffer.byteOffset + dataStart + mesh.nrmOffset, buffer.byteOffset + dataStart + mesh.nrmOffset + mesh.nrmBytes))
    : null
  return { positions, indices, normals }
}

/** Quantization used to weld coincident vertices (mm). */
const WELD_EPS = 1e-3

/**
 * Metrics from a closed triangle soup.
 *
 * Tessellations repeat a corner once per incident face (flat normals), so raw
 * index identity is NOT vertex identity: everything topological is computed
 * over position-welded vertices. `genus` is the total genus over all welded
 * connected components (chi = 2*components - 2*genus for closed orientable
 * manifolds); an odd/negative residue or any non-manifold edge means the mesh
 * is not a clean solid, and that is reported as `topologyReliable: false`
 * instead of a fabricated genus.
 */
export function meshMetrics(positions, indices) {
  const n = positions.length / 3
  let volume = 0, area = 0, cx = 0, cy = 0, cz = 0
  let minX = Infinity, minY = Infinity, minZ = Infinity
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
  const degenerate = { zeroAreaTris: 0, outOfRangeIndices: 0 }

  for (let i = 0; i < n; i++) {
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2]
    if (!(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z))) continue
    if (x < minX) minX = x; if (x > maxX) maxX = x
    if (y < minY) minY = y; if (y > maxY) maxY = y
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z
  }

  // Weld coincident corners first: index identity is not vertex identity.
  const weldMap = new Map()
  const weldId = new Int32Array(n)
  let unique = 0
  let weldedDegenerate = 0
  for (let i = 0; i < n; i++) {
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2]
    const key = `${Math.round(x / WELD_EPS)},${Math.round(y / WELD_EPS)},${Math.round(z / WELD_EPS)}`
    let id = weldMap.get(key)
    if (id === undefined) { id = unique; weldMap.set(key, unique++) }
    weldId[i] = id
  }
  const parent = new Int32Array(unique)
  for (let i = 0; i < unique; i++) parent[i] = i
  const find = (a) => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a] } return a }
  const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[rb] = ra }
  const edgeCount = new Map()
  const used = new Set()
  const KEYM = Math.max(1e6, unique + 1)
  let faces = 0

  const tri = indices.length / 3
  for (let t = 0; t < tri; t++) {
    const ia = indices[t * 3], ib = indices[t * 3 + 1], ic = indices[t * 3 + 2]
    if (ia >= n || ib >= n || ic >= n) { degenerate.outOfRangeIndices++; continue }
    if (ia === ib || ib === ic || ia === ic) continue // degenerate triangle: no area, no genus contribution
    const ax = positions[ia * 3], ay = positions[ia * 3 + 1], az = positions[ia * 3 + 2]
    const bx = positions[ib * 3], by = positions[ib * 3 + 1], bz = positions[ib * 3 + 2]
    const ccx = positions[ic * 3], ccy = positions[ic * 3 + 1], ccz = positions[ic * 3 + 2]
    const ux = bx - ax, uy = by - ay, uz = bz - az
    const vx = ccx - ax, vy = ccy - ay, vz = ccz - az
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    const crossLen = Math.hypot(nx, ny, nz)
    if (crossLen === 0) { degenerate.zeroAreaTris++; continue }
    area += crossLen / 2
    const det = ax * (by * ccz - bz * ccy) - ay * (bx * ccz - bz * ccx) + az * (bx * ccy - by * ccx)
    volume += det / 6
    // centroid contribution: (integral of x dV) over the tetra (origin,a,b,c)
    cx += det * (ax + bx + ccx) / 24
    cy += det * (ay + by + ccy) / 24
    cz += det * (az + bz + ccz) / 24
    const wa = weldId[ia], wb = weldId[ib], wc = weldId[ic]
    if (wa === wb || wb === wc || wa === wc) { weldedDegenerate++; continue }
    faces++
    const e = (p, q) => { const k = p < q ? p * KEYM + q : q * KEYM + p; edgeCount.set(k, (edgeCount.get(k) || 0) + 1) }
    e(wa, wb); e(wb, wc); e(wc, wa)
    union(wa, wb); union(wb, wc)
    used.add(wa); used.add(wb); used.add(wc)
  }

  const seenRoot = new Set()
  let components = 0
  for (const v of used) { const r = find(v); if (!seenRoot.has(r)) { seenRoot.add(r); components++ } }
  let boundaryEdges = 0, nonManifoldEdges = 0
  for (const c of edgeCount.values()) { if (c === 1) boundaryEdges++; else if (c > 2) nonManifoldEdges++ }
  const vCount = used.size
  const eCount = edgeCount.size
  const chi = vCount - eCount + faces
  const absVol = Math.abs(volume)
  const genus2 = 2 * components - chi // 2*genus for a closed orientable manifold
  const topologyReliable = boundaryEdges === 0 && nonManifoldEdges === 0 && genus2 >= 0 && genus2 % 2 === 0
  const signed = volume < 0

  return {
    rawVertices: n,
    weldedVertices: vCount,
    triangleCount: tri,
    faces,
    edges: eCount,
    eulerCharacteristic: chi,
    components,
    genus: topologyReliable ? genus2 / 2 : null,
    closedManifold: topologyReliable,
    boundaryEdges,
    nonManifoldEdges,
    volume: +absVol.toFixed(3),
    signedVolume: +volume.toFixed(3),
    invertedNormals: signed,
    area: +area.toFixed(2),
    bbox: Number.isFinite(minX) ? { min: [+minX.toFixed(4), +minY.toFixed(4), +minZ.toFixed(4)], max: [+maxX.toFixed(4), +maxY.toFixed(4), +maxZ.toFixed(4)] } : null,
    size: Number.isFinite(minX) ? [+(maxX - minX).toFixed(3), +(maxY - minY).toFixed(3), +(maxZ - minZ).toFixed(3)] : null,
    centroid: absVol > 1e-9 ? [+(cx / absVol).toFixed(3), +(cy / absVol).toFixed(3), +(cz / absVol).toFixed(3)] : null,
    degenerate: { ...degenerate, weldedDegenerate, ignored: degenerate.zeroAreaTris + degenerate.outOfRangeIndices + weldedDegenerate },
  }
}

/** All meshes of a document, as `{name, metrics}` rows in file order. */
export function dcbRows(filePath, opts = {}) {
  const buffer = fs.readFileSync(filePath)
  const doc = readDcb(buffer, filePath.split(/[\\/]/).pop())
  const rows = []
  for (const mesh of doc.header.meshes) {
    let m
    let raw = null
    try {
      const arrays = meshArrays(doc, mesh)
      m = meshMetrics(arrays.positions, arrays.indices)
      if (opts.withArrays) raw = arrays
    } catch (e) {
      m = { error: e.message }
    }
    rows.push({ name: mesh.name ?? null, vertexCount: mesh.vertexCount, triangleCount: mesh.triangleCount, metrics: m, raw })
  }
  return {
    file: filePath,
    units: doc.header.units ?? 'mm',
    docBounds: doc.header.bounds ?? null,
    meshCount: doc.header.meshes.length,
    distinctNames: new Set(doc.header.meshes.map((x) => x.name)).size,
    dataStart: doc.dataStart,
    rows,
  }
}
