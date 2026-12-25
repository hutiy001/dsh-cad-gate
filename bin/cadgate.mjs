// CLI：不经过 DSH 也能跑同一套闸门（调试/自测/脚本化批次用）。
//   node bin/cadgate.mjs list
//   node bin/cadgate.mjs spec "<doc>" -o spec.json
//   node bin/cadgate.mjs gate "<doc>" --spec spec.json [--brep auto|off] [--interfere] [--max-pairs N] [--json]
//   node bin/cadgate.mjs intent "<doc>"
import fs from 'node:fs'
import path from 'node:path'
import { resolveDoc, listDocs, geometryFileFor, stepAssetFor } from '../lib/store.js'
import { measureBin } from '../lib/measure.js'
import { loadSpec, normalizeSpec, specFromRows } from '../lib/spec.js'
import { runSpec } from '../lib/measure.js'
import { checkAssembly, RELATION_KINDS } from '../lib/intent.js'
import { auditIntent, auditNaming, mergeNaming } from '../lib/audit-oplog.js'
import { renderGate, renderSpecTemplate, verdictOf } from '../lib/report.js'
import { loadStep, interfere, disposeBrep, findCadorange } from '../lib/brep.js'

function arg(flag, def) { const i = process.argv.indexOf(flag); return i >= 0 ? process.argv[i + 1] : def }
function has(flag) { return process.argv.includes(flag) }

function relPath(ws, p) { return path.relative(ws, p) }

async function main() {
  const cmd = process.argv[2] || 'help'
  const ws = process.env.DSH_WORKSPACE || process.cwd()
  if (cmd === 'list') {
    const { docs, stores } = listDocs({ workspaceRoot: ws })
    console.log('stores:\n  ' + stores.join('\n  '))
    for (const d of docs) console.log(`${d.id}  ${String(d.bodyCount ?? '?').padStart(3)} 体  ${d.updatedAt || ''}  ${d.name}${d.bin ? '' : '  (无 bin)'}`)
    return
  }
  if (cmd === 'spec') {
    const doc = resolveDoc(process.argv[3], { workspaceRoot: ws })
    const bin = geometryFileFor(doc, { assembly: has('--assembly') })
    const m = measureBin(bin)
    const spec = specFromRows(m.rows, { name: doc.name, source: `${path.basename(bin)} ${m.rows.length} meshes` })
    const out = arg('-o', arg('--out', '-'))
    const text = renderSpecTemplate(spec)
    if (out !== '-') { fs.writeFileSync(out, JSON.stringify(spec, null, 2) + '\n', 'utf8'); console.log(`写出 ${out}（${spec.parts.length} 行）`); return }
    console.log(text)
    return
  }
  if (cmd === 'gate') {
    const doc = resolveDoc(process.argv[3], { workspaceRoot: ws })
    const bin = geometryFileFor(doc, { assembly: has('--assembly') })
    const measured = measureBin(bin, { force: true })
    const entry = { docName: doc.name, binFile: relPath(ws, bin), measured, notes: [] }
    const specFile = arg('--spec', null)
    let spec = null
    if (specFile) {
      try {
        spec = loadSpec(path.resolve(specFile))
        const run = runSpec(spec, measured)
        entry.spec = { results: run.results, summary: run.summary, extra: run.extra, reference: specFile }
      } catch (e) { entry.notes.push('规格表无效：' + e.message) }
    }
    if (spec && spec.assembly && spec.assembly.relations.length) entry.assembly = checkAssembly(spec, measured, { workspaceRoot: ws })
    if (doc.docJson) { const log = JSON.parse(fs.readFileSync(doc.docJson, 'utf8')); entry.audit = auditIntent(log, { rows: measured.rows }) }
    mergeNaming(entry, auditNaming(measured.rows))
    const brepMode = arg('--brep', 'auto')
    if (brepMode !== 'off') {
      const step = stepAssetFor(doc)
      if (!step) entry.notes.push('BRep 项跳过：该文档不是 STEP 导入的，op log 里没有 import_step 资产')
      else if (!findCadorange(ws)) entry.notes.push(`BRep 项跳过：找不到 cadorange（已查候选目录）`)
      else {
        try {
          const r = await loadStep(step.path, { names: measured.rows.map((x) => x.name), workspaceRoot: ws })
          entry.brep = { count: r.count, validCount: r.rows.filter((x) => x.valid).length, totalVolume: r.rows.reduce((a, b) => a + (b.valid ? b.volume : 0), 0), rows: r.rows }
          if (has('--interfere')) {
            const it = await interfere(0, Number(arg('--max-pairs', '0')), [])
            entry.interference = { ...it, hitsTotal: it.hits.length, ignored: 0 }
          }
        } catch (e) { entry.brepError = e.message }
      }
    }
    if (has('--json')) { const { measured: mm, ...rest } = entry; console.log(JSON.stringify({ verdict: verdictOf(entry), ...rest, measuredRows: mm.rows.map((r) => ({ name: r.name, volume: r.metrics?.volume, shape: r.shape?.shape })) }, null, 1)); return }
    console.log(renderGate(entry))
    return
  }
  if (cmd === 'intent') {
    const doc = resolveDoc(process.argv[3], { workspaceRoot: ws })
    const log = JSON.parse(fs.readFileSync(doc.docJson, 'utf8'))
    const r = auditIntent(log, {})
    for (const f of r.findings.slice(0, 30)) console.log(`${f.severity} ${f.kind} ${f.name || ''} — ${f.message}`)
    console.log(JSON.stringify(r.summary))
    return
  }
  console.log('用法：cadgate <list|spec|gate|intent> [doc] [--spec file] [--interfere] [--max-pairs N] [--json]')
}
main().finally(() => disposeBrep())
