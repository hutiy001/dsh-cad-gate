// 渲染 checklist / 报告：把逐件结果、装配意图、操作日志审计合成三态结论。
// 这是模型拿到的全部信息——只给结论行与数字，不交给它"自己判断对错"。

const CN = {
  pass: '✓ 通过', warn: '! 注意', fail: '✗ 不通过', error: '✗ 报错', info: 'i 提示',
}

export function fmtItem(it) {
  const key = { volume: '体积', shape: '形状', size: '外形', diameter: '直径', holeDia: '孔径', thickness: '厚度', area: '面积', genus: '通孔数', mass: '质量', place: '位置', axis: '轴向', qty: '数量', match: '匹配', hole: '通孔' }[it.key] || it.key
  let line = `  ${CN[it.verdict] || it.verdict} ${key}`
  if (it.expected !== undefined && it.measured !== undefined && it.measured !== null && it.key !== 'shape') {
    line += `：期望 ${Array.isArray(it.expected) ? JSON.stringify(it.expected) : it.expected}${it.unit || ''}，实测 ${Array.isArray(it.measured) ? JSON.stringify(it.measured) : it.measured}${it.unit || ''}`
    if (typeof it.delta === 'number') line += `，偏差 ${it.delta > 0 ? '+' : ''}${it.delta}${it.unit || ''}${it.pct != null && it.pct !== '∞' ? `（${it.pct}%）` : ''}`
    if (it.limit != null) line += `，容差 ±${it.limit}${it.unit || ''}`
  } else if (it.key === 'shape' && it.expected != null) {
    line += `：「${it.expected}」实得 ${it.measured}（等级 ${it.level || '?'}）`
  }
  if (it.note) line += ` — ${it.note}`
  return line
}

/** 单件规格的渲染；verdict 为 pass/warn/fail。 */
export function renderPartResult(r, idx) {
  const head = `[${idx}] ${r.part} → ${CN[r.verdict] || r.verdict}${r.matched.length ? `（匹配 ${r.matched.slice(0, 3).join('、')}${r.matched.length > 3 ? ' 等 ' + r.matched.length + ' 个' : ''}）` : ''}`
  return [head, ...r.items.filter((i) => i.verdict !== 'pass' || i.key === 'shape').map(fmtItem)].join('\n')
}

export function verdictOf(entry) {
  let v = 'pass'
  for (const r of entry.spec?.results || []) v = rankWorse(v, r.verdict)
  for (const r of entry.assembly?.results || []) v = rankWorse(v, r.verdict)
  for (const f of entry.audit?.findings || []) v = rankWorse(v, f.severity === 'info' ? 'pass' : f.severity)
  return v
}

const RANK = { pass: 0, warn: 1, fail: 2 }
export function rankWorse(a, b) {
  if (!(b in RANK)) return a
  return (RANK[b] > RANK[a] ? b : a)
}

/**
 * 汇总渲染。entry = { docName, binFile, measured, spec?, assembly?, audit?, opts? }
 */
export function renderGate(entry) {
  const m = entry.measured
  const lines = []
  lines.push(`闸门三态判定：${CN[verdictOf(entry)]}`)
  lines.push(`对象：${entry.docName || '(未知文档)'} ｜ 几何：${path_base(entry.binFile)}（${m.rows.length} 个实体网格，${m.units || 'mm'}）`)
  if (entry.brep) {
    const b = entry.brep
    lines.push(`BRep 后端：已加载 ${b.count} 个实体${b.validCount != null ? `，有效体 ${b.validCount}/${b.count}` : ''}${b.totalVolume != null ? `，实体总体积 ${b.totalVolume.toFixed(0)}mm³` : ''}`)
  } else if (entry.brepError) {
    lines.push(`BRep 后端：未运行（${entry.brepError}）— 网格后端仍已完成，本报告的面类型/真实干涉项空缺`)
  } else {
    lines.push('BRep 后端：未请求（仅网格级）')
  }
  if (!entry.spec && !entry.assembly && !entry.audit) {
    lines.push('', '提示：未提供规格表/装配意图，这次只量了没判定。下一步：用 cadgate_spec 拿模板，或用 cadgate_gate spec="<spec.json>" 带规格表跑。')
  }

  if (entry.spec) {
    const s = entry.spec
    lines.push('', `一、规格表核对（${s.reference ? '外置 ' + path_base(s.reference) : '内联'}）→ ${CN[worstOf(s.results.map((r) => r.verdict))]}：${s.summary.pass} 通过 / ${s.summary.warn} 注意 / ${s.summary.fail} 不通过 / 共 ${s.summary.parts} 项`)
    if (s.summary.unmatchedSpec.length) lines.push(`  ✗ 规格里有 ${s.summary.unmatchedSpec.length} 项在模型里根本找不到：${s.summary.unmatchedSpec.slice(0, 8).join('、')}`)
    if (s.summary.uncheckedModelRows) lines.push(`  i 模型里有 ${s.summary.uncheckedModelRows} 个零件没被任何规格行覆盖（示意：${s.extra.slice(0, 5).map((e) => e.name).join('、')}）`)
    s.results.forEach((r, i) => { lines.push(renderPartResult(r, i + 1)) })
  }

  if (entry.assembly) {
    const a = entry.assembly
    lines.push('', `二、装配意图（规格表 assembly.relations）→ ${CN[worstOf(a.results.map((r) => r.verdict))]}：${a.summary.pass} 通过 / ${a.summary.warn} 注意 / ${a.summary.fail} 不通过 / 共 ${a.summary.parts} 条`)
    a.results.forEach((r, i) => {
      lines.push(`  [${i + 1}] ${r.kind} ${r.a} ↔ ${r.b} → ${CN[r.verdict] || r.verdict}：${r.detail || ''}${r.overlapAABB ? '（包围盒相交，AABB 级判定）' : ''}`)
    })
  }

  if (entry.audit) {
    const au = entry.audit
    lines.push('', `三、操作日志审计（docs/*.json 的建模步骤）→ ${CN[au.summary.verdict]}：fail ${au.summary.fail} / warn ${au.summary.warn} / info ${au.summary.info}`)
    lines.push(`  op 总数 ${au.summary.ops}，涉及实体 ${au.summary.bodiesTouched}；图元直方图 ${JSON.stringify(au.summary.primKinds)}`)
    lines.push(`  名字像回转体（环/圈/管/套/垫）的实体 ${au.summary.circularNamedCount} 个，带回转图元的操作 ${au.summary.revolvedOps} 个`)
    au.findings.slice(0, 20).forEach((f) => lines.push(`  ${f.severity === 'fail' ? '✗' : f.severity === 'warn' ? '!' : 'i'} ${f.message}${f.name ? `（${f.name}）` : ''}`))
    if (au.findings.length > 20) lines.push(`  … 另有 ${au.findings.length - 20} 条，明细见 cadgate_gate 返回 JSON`)
  }

  if (entry.interference) {
    const it = entry.interference
    lines.push('', `四、实体干涉（BRep 精确布尔求交体积，只读）→ ${it.hits.length ? '✗ 发现 ' + it.hits.length + ' 对' : '✓ 无干涉'}`)
    lines.push(`  包围盒候选对 ${it.candidatePairs} / 已验 ${it.checked} 对${it.truncated ? '（按 maxPairs 截断）' : ''}，另忽略 ${it.ignored || 0} 对共用件`)
    it.hits.slice(0, 20).forEach((h) => lines.push(`  ✗ ${h.a} ↔ ${h.b}：重叠体积 ${h.volume}mm³`))
    if (it.hits.length === 20 && it.hitsTotal > 20) lines.push(`  … 共 ${it.hitsTotal} 对，仅列前 20`)
  }

  if (entry.notes && entry.notes.length) { lines.push('', '五、备注'); for (const n of entry.notes) lines.push('  · ' + n) }

  lines.push('', '本报告由 cadgate 从几何与 ops 实测生成，未改任何文档或几何。')
  return lines.join('\n')
}

function path_base(p) { return p == null ? '' : String(p).split(/[\\/]/).pop() }
function worstOf(vs) { return vs.reduce((a, b) => rankWorse(a, b), 'pass') }

/** 规格表模板渲染。 */
export function renderSpecTemplate(spec) {
  const lines = []
  lines.push('{} 规则：每行一个零件；shape 用形状词（block/plate/bar/rod/disc/cylinder/torus/ring/tube/cone/sphere/shell/other 或中文别名）；')
  lines.push('   expect.* 写图纸值（volume 可用算式，如 "PI/4*(OD^2-ID^2)*t"，变量在 design 里定义）；')
  lines.push('   assembly.relations 写装配关系：kind=gap|contact|stack|align|coaxial。')
  lines.push('')
  lines.push(JSON.stringify(spec, null, 2))
  return lines.join('\n')
}
