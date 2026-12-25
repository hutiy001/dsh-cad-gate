// DSH tools for the gate. Read-only: they never open or mutate a dsh-cad
// document; they read the bin/ops files dsh-cad already wrote under the profile.
//
// Tools:
//   cadgate_list      list documents the gate can see (id/name/body count)
//   cadgate_spec      spec-table skeleton from the document's measured parts
//   cadgate_gate      run the gate: spec + assembly intent + oplog audit (+ brep)
//   cadgate_interfere exact pairwise interference on a STEP asset (BRep, read-only)
//
// A gate is only meaningful with a spec table: `cadgate_spec` prints a
// template the caller fills with the drawing's expected values.

import fs from 'node:fs'
import path from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { resolveDoc, listDocs, geometryFileFor, stepAssetFor } from './store.js'
import { measureBin, runSpec } from './measure.js'
import { loadSpec, normalizeSpec, specFromRows } from './spec.js'
import { checkAssembly } from './intent.js'
import { auditIntent, auditNaming, mergeNaming } from './audit-oplog.js'
import { renderGate, renderSpecTemplate, verdictOf } from './report.js'
import { loadStep, interfere, disposeBrep, findCadorange } from './brep.js'
import { abs } from './paths.js'

function workspace(exec) {
  return exec?.agent?.session?.header?.cwd || process.cwd()
}

function readSpecArg(args, ws) {
  if (args.specFile) {
    const f = abs(args.specFile, ws)
    if (!fs.existsSync(f)) throw new Error(`规格表文件不存在：${f}`)
    return loadSpec(f)
  }
  if (args.spec) {
    let spec = args.spec
    if (typeof spec === 'string') {
      try { spec = JSON.parse(spec) } catch (e) { throw new Error(`spec 不是合法 JSON：${e.message}`) }
    }
    return normalizeSpec(spec, '<inline>')
  }
  return null
}

/** One gate run shared by the tool and the CLI. */
export function runGate(doc, opts = {}) {
  const ws = opts.workspaceRoot || process.cwd()
  const measured = measureBin(opts.file || geometryFileFor(doc, { assembly: opts.assembly }), { force: true })
  const entry = { docName: doc.name, binFile: opts.file || geometryFileFor(doc, { assembly: opts.assembly }), measured, notes: [] }
  let spec = null
  if (opts.spec) {
    spec = opts.spec
    const run = runSpec(spec, measured)
    entry.spec = { results: run.results, summary: run.summary, extra: run.extra, reference: opts.specFile || null }
  }
  if (spec && spec.assembly && spec.assembly.relations.length) entry.assembly = checkAssembly(spec, measured, { workspaceRoot: ws })
  if (doc.docJson) {
    try { entry.audit = auditIntent(JSON.parse(fs.readFileSync(doc.docJson, 'utf8')), { rows: measured.rows }) } catch (e) { entry.notes.push('op log 读取失败：' + e.message) }
  }
  mergeNaming(entry, auditNaming(measured.rows))
  return { entry, spec }
}

export function createGateTools(deps = {}) {
  const tools = []

  tools.push(defineTool({
    name: 'cadgate_list',
    description: 'List the dsh-cad documents the gate can see (id, name, body count, updated time) plus where the store lives. Read-only.',
    parameters: {
      limit: { type: 'number', description: 'Max rows (default 30).' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          stores: { type: 'array', items: { type: 'string' } },
          docs: { type: 'array', items: { type: 'array', items: { type: 'string' } } },
        },
      },
      render: (_args, v) => [{ type: 'text', text: ['store:', ...v.stores, 'docs:', ...v.docs.map((r) => r.join(' | '))].join('\n') }],
    },
    timeoutMs: 30_000,
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const ws = deps.workspaceRoot || workspace(exec)
      const { docs, stores } = listDocs({ workspaceRoot: ws })
      const limit = Math.min(Number(args.limit) || 30, 200)
      return {
        stores,
        docs: docs.slice(0, limit).map((d) => [d.id, d.name || '', String(d.bodyCount ?? ''), d.bin ? 'bin' : 'nobin', String(d.updatedAt || '')]),
      }
    },
    presentCall: (args) => ({ card: 'generic', title: 'CAD gate: list documents', kind: 'read' }),
  }))

  tools.push(defineTool({
    name: 'cadgate_spec',
    description: 'Emit a spec-table skeleton for one dsh-cad document: one row per measured part with its MEASURED shape and volume pre-filled as a starting point, plus the expected-value formula and tolerance fields. ' +
      'IMPORTANT: replace every expected value with what the DRAWING/DESIGN says before using this spec to gate. A spec built from measurements cannot detect wrong geometry. Read-only.',
    parameters: {
      doc: { type: 'string', required: true, description: 'Document name (substring ok), id/prefix, or "latest".' },
      assembly: { type: 'boolean', description: 'Use the assembled view when one exists (default: parts view).' },
      out: { type: 'string', description: 'Write the skeleton JSON to this path instead of returning it inline.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          doc: { type: 'string' },
          parts: { type: 'number' },
          out: { type: 'string' },
          skeleton: { type: 'string' },
        },
      },
      render: (_args, v) => [{ type: 'text', text: v.out ? `规格表骨架已写入 ${v.out}（${v.parts} 行，来自 ${v.doc}）` : v.skeleton }],
    },
    timeoutMs: 120_000,
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const ws = deps.workspaceRoot || workspace(exec)
      const doc = resolveDoc(args.doc, { workspaceRoot: ws })
      const bin = geometryFileFor(doc, { assembly: !!args.assembly })
      const m = measureBin(bin)
      const spec = specFromRows(m.rows, { name: doc.name, source: `${path.basename(bin)} ${m.rows.length} meshes` })
      const skeleton = renderSpecTemplate(spec)
      if (args.out) {
        const out = abs(args.out, ws)
        fs.writeFileSync(out, JSON.stringify(spec, null, 2) + '\n', 'utf8')
        return { doc: doc.name, parts: spec.parts.length, out, skeleton: '' }
      }
      return { doc: doc.name, parts: spec.parts.length, out: '', skeleton }
    },
    presentCall: (args) => ({ card: 'generic', title: 'CAD gate: spec skeleton', kind: 'read' }),
  }))

  tools.push(defineTool({
    name: 'cadgate_gate',
    description: 'Run the verification gate on a dsh-cad document and return a three-state verdict (pass / warn / fail) with signed deltas. Read-only, never mutates the document. ' +
      'Checks: (1) spec table diff — declared shape vs measured shape, volume/尺寸/孔径 with signed deviation and tolerance; (2) assembly.relations — gap/contact/stack/align/coaxial; ' +
      '(3) op-log audit — parts whose name says ring/tube/gasket but whose geometry was built as a box/plate; (4) optional BRep backend (brep="auto"|"off") from the import_step asset. ' +
      'Pass a spec (inline object or specFile) to gate geometry against the drawing; without one the result is measurement only (audit still runs) and must NOT be reported as verified.',
    parameters: {
      doc: { type: 'string', required: true, description: 'Document name/substring, id/prefix, or "latest".' },
      specFile: { type: 'string', description: 'Path to a spec JSON file in the workspace.' },
      spec: { type: 'object', description: 'Inline spec table (same schema as specFile).' },
      assembly: { type: 'boolean', description: 'Measure the assembled view (bins/asm-*.bin) instead of the parts view.' },
      brep: { type: 'string', enum: ['auto', 'off'], description: 'Run the BRep backend when the document has a STEP asset (default auto).' },
      interfere: { type: 'boolean', description: 'With brep: run exact pairwise boolean interference (slow on big assemblies).' },
      maxPairs: { type: 'number', description: 'Cap on interference pairs to test (0 = all candidates).' },
      ignore: { type: 'array', items: { type: 'string' }, description: 'Part names to exclude from interference (co-located by design).' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          doc: { type: 'string' },
          verdict: { type: 'string' },
          report: { type: 'string' },
          json: { type: 'string', description: 'Machine-readable details (truncated).' },
        },
      },
      render: (_args, v) => [{ type: 'text', text: v.report }],
    },
    timeoutMs: 600_000,
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const ws = deps.workspaceRoot || workspace(exec)
      const doc = resolveDoc(args.doc, { workspaceRoot: ws })
      const spec = readSpecArg(args, ws)
      const { entry } = runGate(doc, { workspaceRoot: ws, assembly: !!args.assembly, spec, specFile: args.specFile })
      if (args.specFile) entry.spec && (entry.spec.reference = args.specFile)

      if (args.brep !== 'off') {
        const step = stepAssetFor(doc)
        if (!step) entry.notes.push('BRep 项跳过：该文档不是 STEP 导入的，op log 里没有 import_step 资产。')
        else if (!findCadorange(ws)) entry.notes.push('BRep 项跳过：找不到 cadorange 内核。')
        else {
          try {
            const r = await loadStep(step.path, { names: entry.measured.rows.map((x) => x.name), workspaceRoot: ws })
            entry.brep = { count: r.count, validCount: r.rows.filter((x) => x.valid).length, totalVolume: r.rows.reduce((a, b) => a + (b.valid ? b.volume : 0), 0), rows: r.rows }
            if (args.interfere) {
              const it = await interfere(0, Number(args.maxPairs) || 0, args.ignore || [])
              entry.interference = { ...it, hitsTotal: it.hits.length, ignored: (args.ignore || []).length }
            }
          } catch (e) { entry.brepError = e.message }
        }
      }

      const verdict = verdictOf(entry)
      const report = renderGate(entry)
      const detail = {
        verdict,
        spec: entry.spec ? { summary: entry.spec.summary, results: entry.spec.results.map((r) => ({ part: r.part, verdict: r.verdict, matched: r.matched, items: r.items.map((i) => ({ key: i.key, verdict: i.verdict, expected: i.expected, measured: i.measured, delta: i.delta, pct: i.pct, limit: i.limit, note: i.note })) })) } : null,
        assembly: entry.assembly ? { summary: entry.assembly.summary, results: entry.assembly.results.map((r) => ({ kind: r.kind, a: r.a, b: r.b, verdict: r.verdict, detail: r.detail })) } : null,
        audit: entry.audit ? entry.audit.summary : null,
        findings: entry.audit ? entry.audit.findings.slice(0, 40).map((f) => ({ severity: f.severity, kind: f.kind, name: f.name, message: f.message })) : null,
        brep: entry.brep ? { count: entry.brep.count, validCount: entry.brep.validCount, totalVolume: entry.brep.totalVolume } : null,
        brepError: entry.brepError || null,
        interference: entry.interference ? { candidatePairs: entry.interference.candidatePairs, checked: entry.interference.checked, hits: entry.interference.hits.slice(0, 30), hitsTotal: entry.interference.hitsTotal, truncated: entry.interference.truncated } : null,
        notes: entry.notes,
      }
      return { doc: doc.name, verdict, report, json: JSON.stringify(detail, null, 1).slice(0, 60_000) }
    },
    presentCall: (args) => ({ card: 'generic', title: `CAD gate: ${args.doc}`, kind: 'read' }),
  }))

  tools.push(defineTool({
    name: 'cadgate_interfere',
    description: 'Exact pairwise interference (boolean common volume, mm³) on a STEP file, read-only, in an isolated worker. Returns pairs whose overlap volume exceeds 1 mm³, plus an AABB-candidate count. ' +
      'Uses cadorange (the same kernel dsh-cad runs). Slow on assemblies with hundreds of candidates — pass maxPairs to sample.',
    parameters: {
      step: { type: 'string', description: 'STEP file path. Default: the import_step asset of the given doc.' },
      doc: { type: 'string', description: 'dsh-cad document whose STEP asset to check instead of passing step.' },
      maxPairs: { type: 'number', description: 'Cap on candidates actually boolean-tested (0 = all).' },
      ignore: { type: 'array', items: { type: 'string' }, description: 'Part names to exclude (multi-instance parts sharing a file, etc.).' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          source: { type: 'string' },
          candidates: { type: 'number' },
          checked: { type: 'number' },
          hitsTotal: { type: 'number' },
          truncated: { type: 'boolean' },
          hits: { type: 'array', items: { type: 'object' } },
          note: { type: 'string' },
        },
      },
      render: (_args, v) => [{ type: 'text', text: v.note + '\n' + (v.hits.length ? v.hits.map((h) => `${h.a} ↔ ${h.b}  重叠 ${h.volume}mm³`).join('\n') : '无干涉对') }],
    },
    timeoutMs: 600_000,
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const ws = deps.workspaceRoot || workspace(exec)
      let stepPath = args.step ? abs(args.step, ws) : null
      if (!stepPath && args.doc) {
        const doc = resolveDoc(args.doc, { workspaceRoot: ws })
        const s = stepAssetFor(doc)
        if (!s) throw new Error(`文档「${doc.name}」没有 import_step 资产，不能做 BRep 干涉；先给 step 路径`)
        stepPath = s.path
      }
      if (!stepPath) throw new Error('需要 step 或 doc 参数之一')
      if (!fs.existsSync(stepPath)) throw new Error(`STEP 文件不存在：${stepPath}`)
      const r = await loadStep(stepPath, { workspaceRoot: ws })
      const it = await interfere(0, Number(args.maxPairs) || 0, args.ignore || [])
      const hits = it.hits.slice(0, 50)
      return {
        source: stepPath,
        candidates: it.candidatePairs,
        checked: it.checked,
        hitsTotal: it.hits.length,
        truncated: it.truncated,
        hits,
        note: `已读 ${r.count} 个实体；AABB 候选 ${it.candidatePairs} 对，布尔验了 ${it.checked} 对${it.truncated ? '（截断）' : ''}，重叠体积 >1mm³ 的有 ${it.hits.length} 对`,
      }
    },
    presentCall: (args) => ({ card: 'generic', title: 'CAD gate: interference', kind: 'read' }),
  }))

  return tools
}
