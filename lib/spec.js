// Spec-table loading, validation, and the template generator.
// A spec table is the machine-readable twin of the design text: one row per
// part carrying what the design SAID (shape word + dimensions + the formula the
// volume must satisfy + where it sits), so the gate can diff intent vs result.

import fs from 'node:fs'
import path from 'node:path'
import { canonicalShape, DEFAULT_TOL } from './classify.js'
import { expectedValue, exprIdents } from './expr.js'

export const SPEC_VERSION = 1

const EXPECT_KEYS = {
  volume: ['volume', 'vol', '体积'],
  mass: ['mass', '质量'],
  size: ['size', 'sizes', 'bboxSize', '外形', '长宽高'],
  diameter: ['diameter', 'dia', 'od', 'outerDia', '外径', '直径'],
  holeDia: ['holeDia', 'hole', 'id', 'innerDia', 'bore', '孔径', '内径'],
  thickness: ['thickness', 'height', 'width', 'depth', 'len', 'length', '壁厚', '厚度', '高度', '宽度', '深度', '长度'],
  area: ['area', '表面积'],
  centroid: ['centroid', 'center', '质心'],
  qty: ['qty', 'count', '数量'],
  genus: ['genus', 'handles', '通孔数'],
}

const TOL_KEYS = {
  volumePct: ['volumePct', 'volPct', '体积容差百分比'],
  volumeAbs: ['volumeAbs', '体积容差'],
  size: ['size', 'sizeAbs', '尺寸容差'],
  sizePct: ['sizePct', '尺寸容差百分比'],
  centroid: ['centroid', 'place', '位置容差'],
  axis: ['axis', '轴向容差'],
  mass: ['mass', '质量容差'],
  area: ['area', '表面积容差'],
  qty: ['qty', '数量容差'],
}

function pick(obj, names) {
  if (!obj) return undefined
  for (const n of names) if (obj[n] !== undefined) return { key: n, value: obj[n] }
  for (const n of names) {
    const hit = Object.keys(obj).find((k) => k.toLowerCase() === n.toLowerCase())
    if (hit !== undefined) return { key: hit, value: obj[hit] }
  }
  return undefined
}

/** Read + normalise a spec table (JSON or JSONC-ish with // comments). */
export function loadSpec(file) {
  const raw = stripComments(fs.readFileSync(file, 'utf8'))
  let doc
  try {
    doc = JSON.parse(raw)
  } catch (e) {
    throw new Error(`${path.basename(file)} 不是合法 JSON：${e.message}`)
  }
  return normalizeSpec(doc, file)
}

export function stripComments(text) {
  // drop // line comments outside strings (authoring convenience; keep /* */ intact)
  const out = []
  let inStr = false, esc = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (inStr) {
      out.push(c)
      if (esc) esc = false
      else if (c === '\\') esc = true
      else if (c === '"') inStr = false
      continue
    }
    if (c === '"') { inStr = true; out.push(c); continue }
    if (c === '/' && text[i + 1] === '/') { while (i < text.length && text[i] !== '\n') i++; out.push('\n'); continue }
    out.push(c)
  }
  return out.join('')
}

/**
 * @returns {{file:string, name:string, units:string, tol:object, parts:object[], assembly:object, lint:object[]}}
 */
export function normalizeSpec(doc, file = '<inline>') {
  const lint = []
  if (!doc || typeof doc !== 'object') throw new Error('规格表根节点必须是对象')
  if (doc.version && doc.version > SPEC_VERSION) lint.push({ level: 'warn', msg: `规格表 version ${doc.version} 比插件支持的 ${SPEC_VERSION} 新` })
  const defaults = mergeTol({}, doc.tol || doc.defaults?.tol || {})
  const rawParts = Array.isArray(doc.parts) ? doc.parts : Array.isArray(doc) ? doc : []
  if (!rawParts.length) lint.push({ level: 'error', msg: '规格表没有 parts[] 任何一行' })

  const seen = new Map()
  const parts = rawParts.map((p, i) => {
    const row = normalizePart(p, i, defaults, lint)
    const key = `${row.matchMode}:${row.match}`
    if (seen.has(key)) lint.push({ level: 'warn', msg: `第 ${i + 1} 行与第 ${seen.get(key)} 行匹配同一个零件「${row.match}」` })
    else seen.set(key, i + 1)
    return row
  })

  return {
    file,
    name: doc.name || path.basename(file, path.extname(file)),
    model: doc.model || doc.case || null,
    units: doc.units || 'mm',
    source: doc.source || null,
    tol: defaults,
    parts,
    assembly: doc.assembly ? normalizeAssembly(doc.assembly, lint) : null,
    notes: doc.notes || null,
    lint,
  }
}

function mergeTol(base, src) {
  const out = { ...base }
  const t = src || {}
  for (const [canon, names] of Object.entries(TOL_KEYS)) {
    const hit = pick(t, names)
    if (hit) out[canon] = Number(hit.value)
  }
  for (const [k, v] of Object.entries(t)) if (!(k in TOL_KEYS)) out[k] = v
  return { ...DEFAULT_TOL, volumePct: 3, size: 0.5, centroid: 0.5, axis: 2, qty: 0, ...out, ...t }
}

function normalizePart(p, i, defaults, lint) {
  if (!p || typeof p !== 'object') { lint.push({ level: 'error', msg: `parts[${i}] 不是对象` }); return { index: i + 1, match: `#${i + 1}`, matchMode: 'index', lint: true } }
  const id = p.part ?? p.name ?? p.body ?? p.id ?? `#${i + 1}`
  let match = String(id)
  let matchMode = 'exact'
  if (match.startsWith('#')) matchMode = 'index'
  else if (match.startsWith('/') && match.length > 2 && match.endsWith('/')) { matchMode = 'regex'; match = match.slice(1, -1) }
  if (p.match) matchMode = String(p.match)
  if (matchMode !== 'exact' && matchMode !== 'contains' && matchMode !== 'regex' && matchMode !== 'index') {
    lint.push({ level: 'error', msg: `parts[${i}] match 只能是 exact|contains|regex|index，写成「${matchMode}」` })
    matchMode = 'exact'
  }

  const design = p.design || p.设计 || {}
  const vars = numericVars(design, lint, i)

  const declaredRaw = p.shape ?? p.declared_shape ?? design.shape ?? null
  const declared = declaredRaw == null ? null : canonicalShape(declaredRaw)
  if (declaredRaw != null && !declared) lint.push({ level: 'warn', msg: `parts[${i}]（${match}）的 shape「${declaredRaw}」不在形状词表内，形状项将被跳过` })

  const expectRaw = p.expect || p.expected || p.期望 || {}
  const expect = {}
  for (const [canon, names] of Object.entries(EXPECT_KEYS)) {
    const hit = pick(expectRaw, names) ?? pick(design, names)
    if (!hit) continue
    try {
      expect[canon] = normalizeExpect(canon, hit.value, vars)
    } catch (e) {
      lint.push({ level: 'error', msg: `parts[${i}]（${match}）expect.${canon} 无效：${e.message}` })
    }
  }
  if (!Object.keys(expect).length && declared == null && !p.place && !p.axis) {
    lint.push({ level: 'warn', msg: `parts[${i}]（${match}）既没有 shape 也没有 expect，这一行什么都没检查` })
  }

  return {
    index: i + 1,
    match,
    matchMode,
    qty: Number(p.qty ?? expect.qty?.value ?? 1) || 1,
    declaredRaw,
    declared,
    designVars: vars,
    expect,
    place: vecOf(p.place ?? p.position ?? p.pos, `parts[${i}].place`, lint),
    axis: vecOf(p.axis ?? p.dir, `parts[${i}].axis`, lint),
    mates: Array.isArray(p.mates) ? p.mates.map((m) => (typeof m === 'string' ? { with: m } : m)) : [],
    tol: mergeTol(defaults, p.tol || {}),
    note: p.note ?? p.notes ?? p.备注 ?? null,
    critical: p.critical === true || p.key === true,
  }
}

function numericVars(obj, lint, i) {
  const out = {}
  for (const [k, v] of Object.entries(obj || {})) {
    if (k === 'shape') continue
    if (typeof v === 'number' && Number.isFinite(v)) { out[k] = v; continue }
    if (typeof v === 'string') {
      try { out[k] = expectedValue(v, out).value; continue } catch { /* expression with unknown names: keep as-is below */ }
    }
    if (Array.isArray(v)) { out[k] = v.length === 3 ? v.reduce((a, b) => a + Number(b), 0) : Number(v[0]) ; continue }
    lint.push({ level: 'warn', msg: `parts[${i}] design.${k} 不是数字也不是可求值表达式（${JSON.stringify(v)}），已忽略` })
  }
  return out
}

function normalizeExpect(canon, value, vars) {
  const num = expectedValue(value, vars)
  const v = Number(num.value)
  if (!Number.isFinite(v)) throw new Error(`求值结果不是有限数（${JSON.stringify(value)}）`)
  const used = typeof value === 'object' && value?.expr ? exprIdents(value.expr) : typeof value === 'string' ? exprIdents(value) : []
  return { value: v, how: num.how, raw: value, exprVars: used }
}

function vecOf(v, label, lint) {
  if (v == null) return null
  if (Array.isArray(v) && v.length === 3) return v.map(Number)
  if (typeof v === 'object' && 'x' in v && 'y' in v && 'z' in v) return [Number(v.x), Number(v.y), Number(v.z)]
  lint.push({ level: 'error', msg: `${label} 需要 [x,y,z] 或 {x,y,z}，收到 ${JSON.stringify(v)}` })
  return null
}

function normalizeAssembly(a, lint) {
  const out = { ...a }
  if (a.units && a.units !== 'mm') lint.push({ level: 'warn', msg: `assembly.units=${a.units}，本插件只按 mm 计算` })
  out.maxPairVolume = a.maxPairVolume != null ? Number(a.maxPairVolume) : null
  out.ignorePairs = Array.isArray(a.ignorePairs) ? a.ignorePairs : []
  out.requirePairs = Array.isArray(a.requirePairs) ? a.requirePairs : []
  out.relations = Array.isArray(a.relations) ? a.relations.map((r) => ({ ...r })) : []
  return out
}

/** Build a fill-in-the-blanks spec skeleton from measured rows (the reverse direction). */
export function specFromRows(rows, meta = {}) {
  const parts = rows.map((r, i) => {
    const m = r.metrics || {}
    const f = r.features || {}
    return {
      part: r.name ?? `#${i + 1}`,
      qty: 1,
      shape: f.shape ? `TODO-改成图纸上的形状词（实测 ${f.shape}）` : null,
      design: Object.fromEntries(Object.entries({ OD: f.hole?.outerDia, ID: f.hole?.innerDia, H: f.hole?.length }).filter(([, v]) => v != null)),
      expect: {
        volume: m.volume != null ? +(m.volume * 1.02).toFixed(1) : null,
        size: m.size ?? null,
        ...(f.hole ? { holeDia: f.hole.innerDia } : {}),
      },
      tol: { volumePct: 3, size: 0.5 },
      note: `第 ${i + 1} 行由 cadgate_spec template 生成，把 expect 换成图纸值后才能当闸门用`,
    }
  })
  return { version: SPEC_VERSION, name: meta.name || '未命名规格表', units: 'mm', source: meta.source || null, tol: { volumePct: 3, size: 0.5 }, parts, assembly: meta.assembly || null }
}
