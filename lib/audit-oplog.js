// 设计意图审计：读 dsh-cad 的 op log（docs/<docId>.json），从建模操作本身
// 回推设计意图，再跟"做出来的东西"对照。
//
// 三件不需要规格表也能查的事：
//  1) prim/body 名里出现环、圈、管、套、垫、密封等圆形语义词，但实际是用 box 图元造的
//     ——"一个环被画成一个小方形板"在这条上直接现形。
//  2) 整篇几乎没有回转类操作（cylinder / revolve / torus），却大量出现这些语义词。
//  3) 操作日志里被 boolean 吃掉的工具件、被删除的件、未装配的件，统计清楚。

const RING_WORDS = /(环|圈|管|套|垫|密封|O形|o-ring|oring|torus|ring|tube|washer|gasket|sleeve|collar)/i
const BOXLIKE = new Set(['box', 'cube', 'rect', 'plate', 'block', 'wedge', 'prism', 'polygon', 'extrude_profile'])

const trim = (s) => (s == null ? '' : String(s))

/** 名字里像圆/环/管，本该是回转体。 */
export function looksCircular(name) {
  return RING_WORDS.test(trim(name))
}

/** 从 op log 提取 body 的实际建模方式。 */
function bodyFacts(ops) {
  const facts = new Map()
  const ensure = (id) => {
    if (!facts.has(id)) facts.set(id, { id, name: '', prims: [], booleans: [], transforms: [], deletes: [], exports: 0 })
    return facts.get(id)
  }
  for (const op of ops || []) {
    switch (op.kind) {
      case 'create_prim': {
        const f = ensure(op.bodyId)
        f.name = f.name || trim(op.name || op.params?.name)
        f.prims.push({ prim: trim(op.prim || op.params?.kind), at: op.params?.at || null, params: op.params || null, name: trim(op.name || op.params?.name) })
        break
      }
      case 'extrude_profile': {
        const f = ensure(op.bodyId)
        f.name = f.name || trim(op.name)
        f.prims.push({ prim: 'extrude_profile', profile: op.profile || null, height: op.height })
        break
      }
      case 'revolve': case 'sweep': case 'loft': {
        const f = ensure(op.bodyId)
        f.name = f.name || trim(op.name)
        f.prims.push({ prim: op.kind })
        break
      }
      case 'boolean': case 'cut': case 'fuse': case 'common': {
        const t = op.target ?? op.bodyId
        if (t) ensure(t).booleans.push({ op: op.op || op.kind, tools: op.tools || op.tool || [], raw: op })
        for (const tool of op.tools || []) ensure(tool).booleans.push({ consumedBy: t, raw: op })
        break
      }
      case 'transform': case 'move': case 'rotate': {
        if (op.target) ensure(op.target).transforms.push({ translate: op.translate, rotate: op.rotate })
        break
      }
      case 'delete': case 'assembly_remove': {
        if (op.target) ensure(op.target).deletes.push(op)
        break
      }
      case 'export': {
        if (op.target) ensure(op.target).exports++
        break
      }
      default:
        break
    }
  }
  return facts
}

function centroidOfPrims(prims) {
  const pts = prims.filter((p) => Array.isArray(p.at) || Array.isArray(p.params?.at))
  if (!pts.length) return null
  let s = [0, 0, 0]
  for (const p of pts) { const at = p.at || p.params.at; s = [s[0] + at[0], s[1] + at[1], s[2] + at[2]] }
  return s.map((v) => +(v / pts.length).toFixed(2))
}

/**
 * @param {object} log  docs/<docId>.json 的内容
 * @param {object} maybe { rows } — measureBin() 的结果（可选，用来和网格体积对照）
 * @returns {{findings:object[], summary:object}}
 */
export function auditIntent(log, opts = {}) {
  const ops = Array.isArray(log) ? log : (log?.ops || [])
  const names = (!Array.isArray(log) && log?.bodyNames) || {}
  const facts = bodyFacts(ops)
  const findings = []

  for (const f of facts.values()) {
    const nm = f.name || trim(names[f.id])
    if (nm) f.name = nm
    if (!f.prims.length) continue // 纯 import 或仅被引用，不评
    const first = f.prims[0]
    const isBox = first.prim === 'box' || first.prim === 'cube' || first.prim === 'block'
    const isSolidPrim = ['box', 'cylinder', 'sphere', 'cone', 'torus', 'wedge', 'prism'].includes(first.prim)
    if (!isBox && !BOXLIKE.has(first.prim)) continue

    // 规则 1：圆形语义 + 方盒图元 = 失效
    if (looksCircular(nm) && isBox) {
      const p = first.params || {}
      const dims = [p.dx, p.dy, p.dz].filter((v) => typeof v === 'number')
      const args = dims.length === 3 ? `${dims[0]}×${dims[1]}×${dims[2]}mm` : ''
      findings.push({
        severity: 'fail',
        kind: 'circular-name-box-prim',
        bodyId: f.id,
        name: nm,
        message: `名字像回转体（环/圈/管/套/垫/密封），实际用 box 图元建的${args ? '（' + args + '）' : ''}；不是环`,
        evidence: { prim: first.prim, params: { dx: p.dx, dy: p.dy, dz: p.dz, at: p.at }, how: 'op log create_prim' },
      })
    } else if (looksCircular(nm) && isSolidPrim && first.prim !== 'cylinder' && first.prim !== 'torus') {
      findings.push({
        severity: 'warn', kind: 'circular-name-other-prim', bodyId: f.id, name: nm,
        message: `名字像回转体，实际图元是 ${first.prim}，需复核是否画成了别的形状`,
        evidence: { prim: first.prim },
      })
    }

    // 规则 2：被 boolean 消费掉、只剩空壳的名字（工具件消失但名字还在）
    const consumedBy = f.booleans.filter((b) => b.consumedBy)
    if (consumedBy.length && looksCircular(nm)) {
      findings.push({
        severity: 'info', kind: 'consumed-tool', bodyId: f.id, name: nm,
        message: `该件被 boolean 当作工具体吃掉（结果并入 ${consumedBy[0].consumedBy}），如原意是独立零件会缺失`,
        evidence: { consumedBy: consumedBy[0].consumedBy },
      })
    }
  }

  // 规则 3：整篇统计
  const primKinds = {}
  for (const f of facts.values()) for (const p of f.prims) primKinds[p.prim] = (primKinds[p.prim] || 0) + 1
  const circularNamed = [...facts.values()].filter((f) => f.prims.length && looksCircular(f.name || names[f.id]))
  const revolvedOps = (primKinds.cylinder || 0) + (primKinds.torus || 0) + (primKinds.revolve || 0) + (primKinds.sphere || 0) + (primKinds.cone || 0)
  if (circularNamed.length >= 2 && revolvedOps === 0) {
    findings.push({
      severity: 'fail', kind: 'no-revolve-at-all', bodyId: null, name: null,
      message: `全篇有 ${circularNamed.length} 个名字带环/圈/管/套/垫的零件，但 ${ops.length} 步操作里没有任何 cylinder/torus/revolve 回转建模——整批圆形件很可能都是用方块近似画出来的`,
      evidence: { primKinds, circularNamed: circularNamed.slice(0, 10).map((f) => `${f.id}:${f.name}`) },
    })
  }

  // 规则 4：与实测网格对照（如果给了 rows）
  if (opts.rows) {
    const gridById = new Map()
    opts.rows.forEach((r, i) => { if (r.name) gridById.set(r.name, { r, i }) })
    for (const f of facts.values()) {
      const hit = gridById.get(f.name)
      if (!hit || !hit.r.metrics || !hit.r.metrics.volume) continue
      // 规则 4a：名字像回转体，实测形状却是棱柱类（方块/板/条）——整件被画成了方的
      const gotShape = hit.r.shape?.shape
      if (looksCircular(f.name) && gotShape && ['block', 'plate', 'bar', 'prism', 'wedge'].includes(gotShape)) {
        const m = hit.r.metrics
        findings.push({
          severity: 'fail', kind: 'circular-name-flat-shape', bodyId: f.id, name: f.name,
          message: `名字像回转体（环/圈/管/套/垫），实测形状是 ${gotShape}（三向尺寸 ${m.size ? m.size.join('×') : '?'} mm，体积 ${m.volume} mm³）——画成了${gotShape === 'plate' ? '平板' : gotShape === 'bar' ? '方条' : '方块'}，不是环/圆`,
          evidence: { shape: gotShape, size: m.size, volume: m.volume, genus: m.genus },
        })
      }
      const first = f.prims[0]
      if (first.prim === 'box' && isBoxParams(first.params)) {
        const p = first.params
        const want = Math.abs(p.dx * p.dy * p.dz)
        if (want > 0) {
          const got = hit.r.metrics.volume
          const err = (got - want) / want * 100
          if (Math.abs(err) > 5) findings.push({ severity: 'info', kind: 'volume-vs-log', bodyId: f.id, name: f.name, message: `op log 里 box ${p.dx}×${p.dy}×${p.dz} 期望体积 ${want.toFixed(0)}mm³，实测 ${got.toFixed(0)}mm³（差 ${err.toFixed(1)}%），后面可能有被裁切/布尔`, evidence: { want, got } })
        }
      }
    }
  }

  const bySeverity = findings.reduce((s, f) => { s[f.severity] = (s[f.severity] || 0) + 1; return s }, {})
  const summary = {
    ops: ops.length,
    bodiesTouched: facts.size,
    primKinds,
    circularNamedCount: circularNamed.length,
    revolvedOps,
    findings: findings.length,
    fail: bySeverity.fail || 0,
    warn: bySeverity.warn || 0,
    info: bySeverity.info || 0,
    /** 整体结论 */
    verdict: (bySeverity.fail || 0) > 0 ? 'fail' : (bySeverity.warn || 0) > 0 ? 'warn' : 'pass',
  }
  return { findings, summary }
}

/**
 * 规则 5：零部件命名审计（交付规范：各零部件必须中文命名，文件名 <序号>-<中文部件名>，
 * 对标 SolidWorks 装配的「0-总装.SLDASM / <序号>-<中文部件名>.SLDPRT」组织方式）。
 * 对实测行（而非 op log）检查，因此对 STEP 重导入文档同样生效。
 */
const CJK = /[\u4e00-\u9fff]/
export function auditNaming(rows) {
  const findings = []
  for (const r of rows) {
    const name = String(r.name || '')
    if (!name || /^Open CASCADE STEP translator/i.test(name) || /^Body\s/i.test(name)) {
      findings.push({
        severity: 'warn', kind: 'naming-default', name,
        message: `零部件名是 CAD 默认名（${name ? name.slice(0, 40) : '（空）'}），未按交付规范中文命名——导出后装配树里无法辨认哪个是哪个件`,
        evidence: { name },
      })
    } else if (!CJK.test(name)) {
      findings.push({
        severity: 'warn', kind: 'naming-not-chinese', name,
        message: `零部件名不含中文："${name}"——交付规范要求“<序号>-<中文部件名>”（如 18-供漆环管）`,
        evidence: { name },
      })
    }
  }
  return findings
}

/** 把命名审计的发现合并进一个 gate entry 的 audit 槽（无 op log 时合成最小 audit）。 */
export function mergeNaming(entry, namingFindings) {
  if (!namingFindings.length) return
  if (entry.audit) {
    entry.audit.findings.push(...namingFindings)
    const s = entry.audit.summary
    s.findings += namingFindings.length
    for (const f of namingFindings) s[f.severity] = (s[f.severity] || 0) + 1
    s.verdict = s.fail > 0 ? 'fail' : s.warn > 0 ? 'warn' : 'pass'
  } else {
    const bySeverity = namingFindings.reduce((s, f) => { s[f.severity] = (s[f.severity] || 0) + 1; return s }, {})
    entry.audit = {
      findings: namingFindings,
      summary: {
        ops: 0, bodiesTouched: 0, primKinds: {}, circularNamedCount: 0, revolvedOps: 0,
        findings: namingFindings.length,
        fail: bySeverity.fail || 0, warn: bySeverity.warn || 0, info: bySeverity.info || 0,
        verdict: (bySeverity.fail || 0) > 0 ? 'fail' : 'warn',
        namingOnly: true,
      },
    }
  }
}

function isBoxParams(p) {
  return p && typeof p.dx === 'number' && typeof p.dy === 'number' && typeof p.dz === 'number'
}
