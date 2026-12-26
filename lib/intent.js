// lib/intent.js — 装配设计意图校验：全部由实测几何推出，不读零件名称。
//
// 可用关系（kind）：
//   gap      沿世界轴的最小间距（上件 min − 下件 max）。期望值可写数字或表达式。
//   contact  面对面贴合：只要求间距 ≤ tol（不要求谁在上）。
//   stack    支承：在 contact 之上再查 XY 投影搭接率 ≥ support（默认 0.5）。
//   align    同轴对位：两件质心在垂直于 axis 的平面内的偏移 ≤ tol。
//   coaxial  同轴：两条轴线的夹角 ≤ tolAngle、公垂线距离 ≤ tolOffset。
// 轴线的来源：有回转特征取 roundAxisVector，有通孔取孔轴，否则取主惯性轴首轴。
//
// 精度声明：本模块只用 DCB 网格的 AABB 与质心，属"位置级"校验。
// 异形件的 AABB 可能把"看着挨着其实错开"判成贴合（保守漏报），
// 真实穿透/最小间隙需要 BRep（tools.js 的 cad_gate_brep 走 dsh-cad 内核）。

const AXES = {
  X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1],
  x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1],
}

function axisVec(a, fallback) {
  if (Array.isArray(a)) return norm3(a)
  if (typeof a === 'string') { const v = AXES[a.trim().toUpperCase()] || AXES[a]; if (v) return v }
  return fallback || [0, 0, 1]
}
function norm3(v) { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l] }
function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]] }
function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2] }
function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]] }
function r3(v, k = 3) { return v == null ? v : v.map((x) => +(+x).toFixed(k)) }
void r3

/** DCB 的 bbox 是 {min:[x,y,z],max:[x,y,z]}，这里摊平成六元数组 [min×3,max×3]。 */
function bb(row) {
  const b = row.bbox ?? row.metrics?.bbox
  if (!b) return [0, 0, 0, 0, 0, 0]
  if (b.min && b.max) return [...b.min, ...b.max]
  if (Array.isArray(b) && typeof b[0] === 'number' && b.length === 6) return b
  if (Array.isArray(b) && Array.isArray(b[0])) return [...b[0], ...b[1]]
  return [0, 0, 0, 0, 0, 0]
}

/** 回转/孔轴线的方向与线上一点（质心）。 */
function axisOf(row) {
  const f = row.features
  const dir = (f && (f.hole ? f.roundAxisVector || f.hole.axis : f.roundAxisVector)) || (f && f.principalAxes && f.principalAxes[0].vector) || [0, 0, 1]
  const point = row.centroid ?? row.metrics?.centroid ?? [0, 0, 0]
  return { dir: norm3(dir), point, source: f && f.hole ? '通孔轴' : f && f.rimFill >= 0.94 ? '回转轴' : '主惯性轴' }
}

/** 两件 AABB 在某轴上的间距：a 在 +侧 → a.min − b.max；b 在 +侧 → b.min − a.max。 */
function axisGap(a, b, ax) {
  const i = ['X', 'Y', 'Z'].indexOf(ax)
  const A = bb(a), B = bb(b)
  const upFirst = A[i] >= B[i]
  const hi = upFirst ? A : B, lo = upFirst ? B : A
  return { gap: hi[i] - lo[i + 3], above: upFirst ? rowLabel(a) : rowLabel(b), below: upFirst ? rowLabel(b) : rowLabel(a), overlap: hi[i] < lo[i + 3] }
}
function rowLabel(r) { return r.label || r.name || r.id }

function footprintOverlap(a, b) {
  const A = bb(a), B = bb(b)
  const dx = Math.min(A[3], B[3]) - Math.max(A[0], B[0])
  const dy = Math.min(A[4], B[4]) - Math.max(A[1], B[1])
  if (dx <= 0 || dy <= 0) return { area: 0, ratio: 0 }
  const area = dx * dy
  const fa = (A[3] - A[0]) * (A[4] - A[1])
  const fb = (B[3] - B[0]) * (B[4] - B[1])
  return { area: +area.toFixed(2), ratio: +(area / Math.min(fa, fb)).toFixed(3) }
}

function boxOverlap(a, b) {
  const A = bb(a), B = bb(b)
  for (let i = 0; i < 3; i++) if (Math.min(A[i + 3], B[i + 3]) - Math.max(A[i], B[i]) <= 0) return false
  return true
}

/** 两条空间直线的夹角与公垂线距离。 */
function lineRelation(l1, l2) {
  const c = cross(l1.dir, l2.dir)
  const cl = Math.hypot(c[0], c[1], c[2])
  let ang = (Math.acos(Math.min(1, Math.abs(dot(l1.dir, l2.dir)))) * 180) / Math.PI
  if (ang > 90) ang = 180 - ang
  const d = sub(l2.point, l1.point)
  const offset = cl > 1e-6 ? Math.abs(dot(d, c)) / cl : Math.hypot(...sub(d, l1.dir.map((x) => x * dot(d, l1.dir))))
  return { angle: +ang.toFixed(3), offset: +offset.toFixed(3) }
}

const RANK = { pass: 0, info: 0, warn: 1, fail: 2 }
const worse = (a, b) => (RANK[b] > RANK[a] ? b : a)
function cmpNum(measured, expected, tolAbs, tolPct) {
  const delta = measured - expected
  const lim = Math.max(Math.abs(tolAbs), Math.abs(expected) * (tolPct || 0) / 100)
  const v = Math.abs(delta) <= lim ? 'pass' : Math.abs(delta) <= lim * 3 ? 'warn' : 'fail'
  return { verdict: v, delta: +delta.toFixed(4), limit: +lim.toFixed(4), pct: expected !== 0 ? +((delta / Math.abs(expected)) * 100).toFixed(2) : null }
}

/**
 * @param {object} spec  normalizeSpec 的结果（取 assembly.relations）
 * @param {object} measured measureBin 的结果（取 rows）
 */
export function checkAssembly(spec, measured, opts = {}) {
  const rel = (spec.assembly && spec.assembly.relations) || []
  const rows = measured.rows
  const byLabel = new Map(rows.map((r) => [rowLabel(r), r]))
  const find = (name) => {
    if (!name) return null
    if (byLabel.has(name)) return byLabel.get(name)
    for (const r of rows) if (rowLabel(r) && (rowLabel(r).includes(name) || name.includes(rowLabel(r)))) return r
    return null
  }
  const results = []
  for (const [i, rc] of rel.entries()) {
    const a = find(rc.a), b = find(rc.b)
    const item = { index: i + 1, kind: rc.kind || 'gap', a: rc.a, b: rc.b, note: rc.note || '', items: [] }
    if (!a || !b) {
      item.verdict = 'fail'
      item.detail = `找不到零件：${!a ? `「${rc.a}」` : ''}${!a && !b ? '、' : ''}${!b ? `「${rc.b}」` : ''}（模型里 ${rows.length} 个零件）`
      results.push(item)
      continue
    }
    const tol = { abs: rc.tol ?? rc.tolerance ?? 0.5, ang: rc.tolAngle ?? 2, pct: 0, support: rc.support ?? 0.5 }
    let v = 'pass'
    const ax = rc.axis ?? 'Z'
    switch (rc.kind) {
      case 'gap': {
        const g = axisGap(a, b, typeof ax === 'string' ? ax.toUpperCase() : 'Z')
        const c = cmpNum(g.gap, rc.expect ?? 0, tol.abs, tol.pct)
        v = worse(v, c.verdict)
        item.items.push({ key: `gap${ax}`, ...c, measured: +g.gap.toFixed(4), expected: rc.expect ?? 0 })
        item.detail = `沿 ${ax} 最小间距 ${g.gap.toFixed(3)}mm（${g.above} 在 ${g.below} 上方${g.overlap ? '，包围盒已重叠' : ''}），设计 ${rc.expect ?? 0}±${tol.abs}`
        break
      }
      case 'contact': {
        let best = null
        for (const axn of ['X', 'Y', 'Z']) {
          const g = axisGap(a, b, axn)
          if (!best || Math.abs(g.gap) < Math.abs(best.gap)) best = { ...g, axis: axn }
        }
        const c = cmpNum(Math.abs(best.gap), rc.expect ?? 0, tol.abs, 0)
        v = worse(v, c.verdict)
        item.items.push({ key: `contact${best.axis}`, ...c, measured: +best.gap.toFixed(4), expected: rc.expect ?? 0 })
        item.detail = `最贴近方向 ${best.axis}，面间距 ${best.gap.toFixed(3)}mm（贴合容差 ${tol.abs}mm）`
        break
      }
      case 'stack': {
        const g = axisGap(a, b, typeof ax === 'string' ? ax.toUpperCase() : 'Z')
        const c = cmpNum(Math.abs(g.gap), rc.expect ?? 0, tol.abs, 0)
        v = worse(v, c.verdict)
        const fp = footprintOverlap(a, b)
        const sv = fp.ratio >= tol.support ? 'pass' : fp.ratio > 0 ? 'warn' : 'fail'
        v = worse(v, sv)
        item.items.push({ key: `gap${ax}`, ...c, measured: +g.gap.toFixed(4), expected: rc.expect ?? 0 }, { key: 'support', verdict: sv, measured: fp.ratio, expected: `≥${tol.support}`, area: fp.area })
        item.detail = `沿 ${ax.toUpperCase()} 面间距 ${g.gap.toFixed(3)}mm，XY 搭接率 ${fp.ratio}（要求 ≥${tol.support}，搭接面积 ${fp.area}mm²）`
        break
      }
      case 'align': {
        const A = axisVec(ax, [0, 0, 1])
        const ca = a.centroid ?? a.metrics?.centroid ?? [0, 0, 0]
        const cb = b.centroid ?? b.metrics?.centroid ?? [0, 0, 0]
        const d = sub(cb, ca)
        const off = sub(d, A.map((x) => x * dot(d, A)))
        const dist = Math.hypot(...off)
        const c = cmpNum(dist, rc.expect ?? 0, tol.abs, tol.pct)
        v = worse(v, c.verdict)
        item.items.push({ key: `align⊥${typeof ax === 'string' ? ax.toUpperCase() : '轴'}`, ...c, measured: +dist.toFixed(4), expected: rc.expect ?? 0 })
        item.detail = `质心在垂直于 ${typeof ax === 'string' ? ax.toUpperCase() : '给定轴'} 平面内的偏移 ${dist.toFixed(3)}mm（容差 ${tol.abs}mm）`
        break
      }
      case 'coaxial': {
        const la = axisOf(a), lb = axisOf(b)
        const rel2 = lineRelation(la, lb)
        const ca = cmpNum(rel2.angle, 0, tol.ang, 0)
        const co = cmpNum(rel2.offset, rc.expect ?? 0, tol.abs, 0)
        v = worse(v, worse(ca.verdict, co.verdict))
        item.items.push({ key: 'axisAngle', ...ca, measured: rel2.angle, expected: 0 }, { key: 'axisOffset', ...co, measured: rel2.offset, expected: rc.expect ?? 0 })
        item.detail = `轴线夹角 ${rel2.angle}°（容差 ${tol.ang}°）、偏心 ${rel2.offset}mm（容差 ${tol.abs}mm）；轴来源 ${la.source}/${lb.source}`
        break
      }
      default:
        item.verdict = 'fail'
        item.detail = `未知关系类型「${rc.kind}」，可用 gap / contact / stack / align / coaxial`
        results.push(item)
        continue
    }
    if (boxOverlap(a, b)) {
      item.overlapAABB = true
      if (rc.kind === 'gap' || rc.kind === 'contact' || rc.kind === 'stack') v = v === 'pass' ? 'warn' : v
      item.items.push({ key: 'aabbOverlap', verdict: 'info', measured: true, note: '包围盒相交：AABB 级判定，异形件需 BRep 复核' })
    }
    item.verdict = v
    results.push(item)
  }
  const summary = results.reduce((s, r) => { s[r.verdict] = (s[r.verdict] || 0) + 1; return s }, { parts: results.length, pass: 0, warn: 0, fail: 0, info: 0 })
  return { results, summary }
}

export const RELATION_KINDS = ['gap', 'contact', 'stack', 'align', 'coaxial']
