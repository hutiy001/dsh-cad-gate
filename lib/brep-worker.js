// BRep worker: 在独立线程里跑 cadorange（dsh-cad 同一内核），提供网格给不了的
// 事实：面类型统计（平面/圆柱面/环面）、通孔半径、有效体判定，以及两两真实
// 布尔求交体积（干涉）。
//
// 全部只读：只 import STEP 字节、在内存里算；不改任何文档，不写盘。
// 挂起时父进程 terminate 即可，不会污染宿主。
import { parentPort } from 'node:worker_threads'

const state = { C: null, ids: [], solids: [], names: [], metas: [] }

function post(msg) { parentPort.postMessage(msg) }

async function ensureKernel(cadPath) {
  if (state.C) return
  globalThis.__dirname = cadPath.slice(0, cadPath.lastIndexOf('/'))
  const C = await import(new URL('file:///' + cadPath.replace(/\\/g, '/')).href)
  await C.init()
  state.C = C
}

function r3(v) { return v == null ? null : Array.from(v).map((x) => +Number(x).toFixed(4)) }

function describeLeaf(i) {
  const meta = state.metas[i]
  if (!meta) return null
  const kinds = {}
  for (const f of meta.faces || []) kinds[f.surface] = (kinds[f.surface] || 0) + 1
  return {
    index: i,
    name: state.names[i],
    volume: +Number(meta.volume).toFixed(3),
    area: +Number(meta.area).toFixed(2),
    valid: meta.valid !== false,
    bbox: { min: r3(meta.bbox.min), max: r3(meta.bbox.max) },
    size: [0, 1, 2].map((k) => +(Number(meta.bbox.max[k]) - Number(meta.bbox.min[k])).toFixed(3)),
    centroid: r3(meta.center),
    faceCount: (meta.faces || []).length,
    surfaces: kinds,
    holes: (meta.holes || []).map((h) => ({ radius: +Number(h.radius).toFixed(3), axis: r3(h.axis), center: r3(h.center), length: h.length == null ? null : +Number(h.length).toFixed(3) })),
  }
}

function aabbOverlap(a, b) {
  for (let k = 0; k < 3; k++) {
    if (!(Math.max(a.min[k], b.min[k]) <= Math.min(a.max[k], b.max[k]))) return false
  }
  return true
}

const handlers = {
  async init(cadPath) { await ensureKernel(cadPath); return { ok: true } },

  async load({ bytes, names }) {
    const C = state.C
    if (!C) throw new Error('内核尚未初始化')
    const doc = C.importStepAssembly(bytes)
    const asm = C.Assembly.fromStep(doc)
    const leaves = asm.leafNodes()
    state.ids = []
    state.solids = []
    state.names = []
    state.metas = []
    for (let i = 0; i < leaves.length; i++) {
      const leaf = leaves[i]
      // worldSolid() bakes the instance's world placement (parent chain composed)
      // into the shape. leaf.solid keeps only the LOCAL frame, so comparing raw
      // leaf.solid objects would put every instance back at the assembly origin
      // and report false interference between coincident copies.
      const solid = leaf.worldSolid()
      if (!solid) continue
      state.ids.push(i)
      state.solids.push(solid)
      state.names.push((names && names[i] && names[i].length > 0 && !/^Open CASCADE STEP translator/i.test(names[i])) ? names[i] : (leaf.name || `#${i + 1}`))
      state.metas.push(solid.meta())
    }
    return { ok: true, count: state.solids.length, rows: state.solids.map((_, i) => describeLeaf(i)) }
  },

  async rows() { return { ok: true, rows: state.solids.map((_, i) => describeLeaf(i)) } },

  async interfere({ ignore = [], sampleLimit = 0, maxPairs = 0 } = {}) {
    const C = state.C
    if (!C) throw new Error('内核尚未初始化')
    const n = state.solids.length
    const skip = new Set(ignore.map((x) => String(x).toLowerCase()))
    const names = state.names
    const cand = []
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      if (aabbOverlap(state.metas[i].bbox, state.metas[j].bbox)) {
        const ni = String(names[i]), nj = String(names[j])
        if (skip.has(ni.toLowerCase()) || skip.has(nj.toLowerCase())) continue
        cand.push([i, j])
      }
    }
    const todo = maxPairs > 0 ? cand.slice(0, maxPairs) : cand
    const h = []
    let checked = 0
    for (const [i, j] of todo) {
      let interVol = null, touched = null, err = null
      try {
        const hit = C.intersect(state.solids[i], state.solids[j])
        interVol = Number(hit.meta().volume)
        touched = hit
      } catch (e) { err = String(e && e.message || e).slice(0, 160) }
      if (interVol != null && interVol > 1e-3) h.push({ i, j, a: names[i], b: names[j], volume: +interVol.toFixed(4) })
      checked++
      // let the parent process messages between pairs so it can cancel
      if (checked % 20 === 0) await new Promise((r) => setImmediate(r))
    }
    return { ok: true, candidatePairs: cand.length, checked, hits: h, truncated: maxPairs > 0 && cand.length > maxPairs }
  },
}

parentPort.on('message', async (msg) => {
  const { id, op, args } = msg || {}
  const fn = handlers[op]
  if (!fn) { post({ id, ok: false, error: `worker: unknown op ${op}` }); return }
  try {
    const res = await (args === undefined ? fn() : fn(args))
    post({ id, ok: true, result: res })
  } catch (e) {
    post({ id, ok: false, error: String(e && e.stack || e) })
  }
})
