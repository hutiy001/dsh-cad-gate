// The comparison engine: measured geometry vs what the design said.
// Every number here is signed (measured − expected) and carries the tolerance
// that was in force, so a report line is falsifiable instead of "偏大".

import { dcbRows } from './dcb.js'
import { shapeFeatures } from './feature.js'
import { classifyShape, checkDeclared } from './classify.js'
import { expectedValue } from './expr.js'

const cache = new Map()

/** Measure every mesh in a DCB bin file: metrics + shape features + classification. */
export function measureBin(file, opts = {}) {
  const key = `${file}:${opts.force ? Date.now() : 0}`
  if (!opts.force && cache.has(key)) return cache.get(key)
  const out = dcbRows(file, { withArrays: true })
  for (const row of out.rows) {
    if (row.metrics?.error) { row.features = null; row.shape = { shape: 'unknown', family: 'unknown', why: [row.metrics.error] }; continue }
    try {
      const { positions, indices } = row.raw || {}
      if (positions) {
        row.features = shapeFeatures(positions, indices, row.metrics)
        row.shape = classifyShape(row.metrics, row.features, out.tol || undefined)
      } else {
        row.features = null
        row.shape = { shape: 'unknown', family: 'unknown', why: ['未取到顶点数组'] }
      }
    } catch (e) {
      row.features = null
      row.shape = { shape: 'unknown', family: 'unknown', why: [`特征计算失败：${e.message}`] }
    }
    delete row.raw
  }
  out.partCount = out.rows.length
  out.namedCount = out.rows.filter((r) => r.name && !/^Open CASCADE STEP translator/i.test(r.name)).length
  cache.set(key, out)
  return out
}

/** Sort-agnostic size vector: [x,y,z] extents in decreasing order. */
function sizeVec(v) {
  if (v == null) return null
  if (Array.isArray(v)) return v.map(Number)
  if (typeof v === 'object') return [Number(v.x ?? v.dx ?? v.length ?? v.L), Number(v.y ?? v.dy ?? v.width ?? v.W), Number(v.z ?? v.dz ?? v.height ?? v.H ?? v.thickness ?? v.T)]
  return null
}

function cmpNum(measured, expected, tolAbs, tolPct) {
  const delta = measured - expected
  const pct = expected !== 0 ? (delta / Math.abs(expected)) * 100 : (measured === 0 ? 0 : Infinity)
  const limitAbs = tolAbs ?? Infinity
  const limitPct = tolPct != null ? (Math.abs(expected) * tolPct) / 100 : Infinity
  const limit = Math.min(limitAbs, limitPct)
  const verdict = Math.abs(delta) <= limit + 1e-9 ? 'pass' : Math.abs(delta) <= limit * 3 + 1e-9 ? 'warn' : 'fail'
  return { delta: round(delta, 4), pct: Number.isFinite(pct) ? round(pct, 2) : '∞', limit: Number.isFinite(limit) ? round(limit, 4) : '∞', verdict }
}

const round = (v, n) => { const f = 10 ** n; return Math.round(v * f) / f }
const RANK = { pass: 0, warn: 1, fail: 2 }
const worse = (a, b) => (RANK[a] >= RANK[b] ? a : b)

/**
 * Diff a normalised spec against measured rows.
 * @param {{parts:object[], tol:object}} spec
 * @param {{rows:object[]}} measured — measureBin() output (features + shape filled)
 */
export function runSpec(spec, measured, opts = {}) {
  const rows = measured.rows
  const results = []
  const consumed = new Set()

  for (const part of spec.parts) {
    const hits = matchRows(rows, part)
    const items = []
    let verdict = 'pass'
    if (!hits.length) {
      items.push({ key: 'match', verdict: 'fail', expected: `${part.matchMode}:${part.match}`, measured: 0, note: '模型里没有匹配到这个零件（名称/序号/正则都没命中）' })
      verdict = 'fail'
    } else {
      for (const row of hits) consumed.add(row)
      // quantity
      if (part.qty && part.qty > 1) {
        const c = cmpNum(hits.length, part.qty, spec.tol.qty ?? 0, null)
        items.push({ key: 'qty', ...c, measured: hits.length, expected: part.qty, note: c.verdict === 'pass' ? `${hits.length} 件匹配` : `匹配到 ${hits.length} 件，设计要求 ${part.qty} 件` })
        verdict = worse(verdict, c.verdict)
      } else if (hits.length > 1) {
        items.push({ key: 'qty', verdict: 'warn', expected: 1, measured: hits.length, delta: hits.length - 1, pct: null, limit: 0, note: `一行规格匹配到 ${hits.length} 个零件，用 qty 声明数量` })
        verdict = worse(verdict, 'warn')
      }
      // per-hit geometry checks: use the largest hit as the representative when a row matched several
      const primary = hits.slice().sort((a, b) => (b.metrics?.volume || 0) - (a.metrics?.volume || 0))[0]
      verdict = worse(verdict, checkPartAgainstRow(part, primary, items, opts))
    }
    results.push({
      part: part.match,
      declared: part.declaredRaw ?? null,
      matched: hits.map((h) => h.name || `#${rows.indexOf(h) + 1}`),
      verdict,
      items,
      note: part.note || null,
      critical: !!part.critical,
    })
  }

  const extra = rows.filter((r) => !consumed.has(r)).map((r, i) => ({ name: r.name || `#${i + 1}`, volume: r.metrics?.volume ?? null, shape: r.shape?.shape ?? null }))
  const summary = {
    parts: spec.parts.length,
    pass: results.filter((r) => r.verdict === 'pass').length,
    warn: results.filter((r) => r.verdict === 'warn').length,
    fail: results.filter((r) => r.verdict === 'fail').length,
    measuredRows: rows.length,
    unmatchedSpec: results.filter((r) => r.matched.length === 0).map((r) => r.part),
    uncheckedModelRows: extra.length,
  }
  return { results, summary, extra }
}

function checkPartAgainstRow(part, row, items, opts) {
  let verdict = 'pass'
  const m = row.metrics || {}
  const f = row.features || {}
  const tol = part.tol || {}

  // 1. declared shape family
  if (part.declared) {
    const chk = checkDeclared(part.declaredRaw ?? part.declared, m, f, tol, row.shape)
    items.push({ key: 'shape', verdict: chk.verdict, expected: part.declaredRaw, measured: chk.actual, delta: null, pct: null, limit: null, note: chk.why.join('；'), level: chk.level })
    verdict = worse(verdict, chk.verdict)
  }

  // 2. volume — the check that catches "made of the wrong amount of material"
  if (part.expect.volume) {
    const e = part.expect.volume
    let expected = e.value
    if (typeof e.raw === 'object' && e.raw?.expr) {
      try { expected = expectedValue({ expr: e.raw.expr, vars: { ...(e.raw.vars || {}), ...(part.designVars || {}), ...measuredVars(f, m) } }, {}).value } catch (err) { items.push({ key: 'volume', verdict: 'error', note: err.message }); return worse(verdict, 'fail') }
    }
    const c = cmpNum(m.volume ?? 0, expected, tol.volumeAbs, tol.volumePct ?? 3)
    items.push({ key: 'volume', ...c, expected: round(expected, 3), measured: round(m.volume ?? 0, 3), unit: 'mm³', note: `${e.how}${c.verdict === 'pass' ? '' : `；偏差 ${(c.delta > 0 ? '+' : '')}${c.delta}mm³（${c.pct}%），容差 ±${c.limit}`}` })
    verdict = worse(verdict, c.verdict)
  }

  // 3. overall extents (orientation-agnostic: compared sorted descending)
  const expSize = part.expect.size && sizeVec(part.expect.size.value)
  if (expSize) {
    const got = (m.size || []).slice().sort((a, b) => b - a)
    const want = expSize.slice().sort((a, b) => b - a)
    for (let i = 0; i < 3; i++) {
      if (want[i] == null || !Number.isFinite(want[i])) continue
      const c = cmpNum(got[i] ?? 0, want[i], tol.size, tol.sizePct)
      items.push({ key: `size[${'XYZ'[i]}↓]`, ...c, expected: want[i], measured: got[i], unit: 'mm', note: i === 0 ? '按降序对齐比较（不分轴向）；要按真实轴向卡位用 place/axis' : null })
      verdict = worse(verdict, c.verdict)
    }
  }

  // 4. diameters / hole / thickness
  if (part.expect.diameter) {
    const got = f.equivDia ?? (f.hole ? f.hole.outerDia : null) ?? Math.max(...(m.size || [0]))
    const c = cmpNum(got ?? 0, part.expect.diameter.value, tol.size, tol.sizePct)
    items.push({ key: 'diameter', ...c, expected: part.expect.diameter.value, measured: got, unit: 'mm', note: got == null ? '测不到回转轮廓' : `等效圆直径（轮廓面积→圆）来自 ${f.roundAxis || '?'}` })
    verdict = worse(verdict, c.verdict)
  }
  if (part.expect.holeDia) {
    const got = f.hole ? f.hole.innerDia : null
    if (got == null) {
      items.push({ key: 'holeDia', verdict: 'fail', expected: part.expect.holeDia.value, measured: null, delta: null, pct: null, limit: null, note: `设计要求通孔 Ø${part.expect.holeDia.value}，实测该件没有通孔（genus=${m.genus ?? '不可判'}）` })
      verdict = worse(verdict, 'fail')
    } else {
      const c = cmpNum(got, part.expect.holeDia.value, tol.size, tol.sizePct)
      items.push({ key: 'holeDia', ...c, expected: part.expect.holeDia.value, measured: got, unit: 'mm' })
      verdict = worse(verdict, c.verdict)
    }
  }
  if (part.expect.thickness) {
    const got = Math.min(...(m.size || [Infinity]))
    const c = cmpNum(got, part.expect.thickness.value, tol.size, tol.sizePct)
    items.push({ key: 'thickness', ...c, expected: part.expect.thickness.value, measured: got, unit: 'mm', note: '取最小外形尺寸' })
    verdict = worse(verdict, c.verdict)
  }
  if (part.expect.area) {
    const c = cmpNum(m.area ?? 0, part.expect.area.value, tol.area, tol.volumePct ?? 3)
    items.push({ key: 'area', ...c, expected: part.expect.area.value, measured: m.area, unit: 'mm²' })
    verdict = worse(verdict, c.verdict)
  }
  if (part.expect.genus) {
    const got = m.genus
    const c = cmpNum(got ?? 0, part.expect.genus.value, 0, null)
    items.push({ key: 'genus', ...c, expected: part.expect.genus.value, measured: got, note: got == null ? '网格不封闭，拓扑数不可信' : '通孔/把手数' })
    verdict = worse(verdict, got == null ? 'fail' : c.verdict)
  }
  if (part.expect.mass) {
    items.push({ key: 'mass', verdict: 'warn', expected: part.expect.mass.value, measured: null, note: '规格表写了质量，但材料密度未知（mm³×kg/mm³ 需 density），先用 volume 卡' })
  }

  // 5. position + axis (only meaningful when the bin holds world coordinates)
  if (part.place && m.centroid) {
    const d = [0, 1, 2].map((i) => (m.centroid[i] ?? 0) - part.place[i])
    const dist = Math.hypot(...d)
    const lim = tol.centroid ?? 0.5
    const v = dist <= lim ? 'pass' : dist <= lim * 4 ? 'warn' : 'fail'
    items.push({ key: 'place', verdict: v, expected: part.place, measured: m.centroid, delta: d.map((x) => round(x, 3)), pct: null, limit: lim, unit: 'mm', note: `质心偏离 ${round(dist, 3)}mm（容差 ${lim}mm；DCB 里存的坐标系，未装配的件此项仅对同基准有效）` })
    verdict = worse(verdict, v)
  }
  if (part.axis && f.principalAxes) {
    const want = part.axis.map(Number)
    const wl = Math.hypot(...want) || 1
    let best = 0
    const sorted = f.principalAxes.slice().sort((a, b) => b.value - a.value)
    for (const ax of sorted) {
      const dot = Math.abs((ax.vector[0] * want[0] + ax.vector[1] * want[1] + ax.vector[2] * want[2]) / wl)
      if (dot > best) best = dot
    }
    const ang = (Math.acos(Math.min(1, best)) * 180) / Math.PI
    const lim = tol.axis ?? 2
    const v = ang <= lim ? 'pass' : ang <= lim * 4 ? 'warn' : 'fail'
    items.push({ key: 'axis', verdict: v, expected: want, measured: `主轴夹角 ${round(ang, 2)}°`, delta: round(ang, 2), pct: null, limit: lim, unit: '°' })
    verdict = worse(verdict, v)
  }

  return verdict
}

/** Make measured geometry available to expected-volume expressions. */
function measuredVars(f, m) {
  const out = {}
  if (f.equivDia != null) out.D = f.equivDia
  if (f.hole) { out.ID = f.hole.innerDia; out.OD = f.hole.outerDia; out.Lh = f.hole.length }
  if (m.size) { out.S1 = m.size[0]; out.S2 = m.size[1]; out.S3 = m.size[2] }
  return out
}

function matchRows(rows, part) {
  if (part.matchMode === 'index') {
    const i = Number(String(part.match).replace(/^#/, '')) - 1
    return Number.isInteger(i) && rows[i] ? [rows[i]] : []
  }
  if (part.matchMode === 'regex') {
    let re
    try { re = new RegExp(part.match, 'i') } catch { return [] }
    return rows.filter((r) => re.test(r.name || ''))
  }
  if (part.matchMode === 'contains') return rows.filter((r) => (r.name || '').includes(part.match))
  const exact = rows.filter((r) => (r.name || '') === part.match)
  if (exact.length) return exact
  const ci = rows.filter((r) => (r.name || '').toLowerCase() === part.match.toLowerCase())
  if (ci.length) return ci
  return rows.filter((r) => (r.name || '').toLowerCase().includes(part.match.toLowerCase()))
}

export { cmpNum, matchRows, sizeVec, worse }
