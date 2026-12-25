// Locating dsh-cad documents: which store dir, which doc, which bin file.
// Read-only by design — the gate never opens or mutates a live document, it
// reads what dsh-cad already wrote to disk.

import fs from 'node:fs'
import path from 'node:path'
import { cadStoreDirs } from './paths.js'

function firstExistingIndex(dirs) {
  for (const d of dirs) {
    const idx = path.join(d, 'index.json')
    if (fs.existsSync(idx)) return { dir: d, indexFile: idx }
  }
  return null
}

/** All stores on this machine, newest doc first, tagged by store dir. */
export function listDocs(opts = {}) {
  const dirs = cadStoreDirs(opts.workspaceRoot)
  const found = []
  const seen = new Set()
  for (const d of dirs) {
    const store = path.basename(d) === '.dsh-cad' ? d : path.join(d, '.dsh-cad')
    let index = null
    try {
      index = JSON.parse(fs.readFileSync(path.join(store, 'index.json'), 'utf8'))
    } catch {
      continue
    }
    for (const doc of index.docs || []) {
      if (seen.has(doc.id)) continue
      seen.add(doc.id)
      const bin = path.join(store, 'bins', `${doc.id}.bin`)
      const asmBin = path.join(store, 'bins', `asm-${doc.id}.bin`)
      const docJson = path.join(store, 'docs', `${doc.id}.json`)
      found.push({
        id: doc.id,
        name: doc.name,
        opCount: doc.opCount ?? null,
        bodyCount: doc.bodyCount ?? null,
        createdAt: doc.createdAt ?? null,
        updatedAt: doc.updatedAt ?? null,
        store,
        docJson: fs.existsSync(docJson) ? docJson : null,
        bin: fs.existsSync(bin) ? bin : null,
        asmBin: fs.existsSync(asmBin) ? asmBin : null,
      })
    }
    void index
  }
  found.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
  return { stores: dirs, docs: found.filter((d) => d.bin || d.asmBin || d.docJson || opts.includeDead) }
}

/** Resolve a doc by id, id prefix, exact name, or unique substring. */
export function resolveDoc(ref, opts = {}) {
  const { docs, stores } = listDocs(opts)
  if (!docs.length) throw new Error(`没找到任何 dsh-cad 文档。已搜索：${stores.join(' ; ')}。先在 dsh-cad 里建模型，或用 doc 传绝对 .bin/.step 路径`)
  const q = String(ref || '').trim()
  if (!q) return docs[0]
  const exactId = docs.filter((d) => d.id === q)
  if (exactId.length === 1) return exactId[0]
  const prefix = docs.filter((d) => d.id.startsWith(q))
  if (prefix.length === 1) return prefix[0]
  const exactName = docs.filter((d) => d.name === q)
  if (exactName.length === 1) return exactName[0]
  const ci = docs.filter((d) => (d.name || '').toLowerCase() === q.toLowerCase())
  if (ci.length === 1) return ci[0]
  const sub = docs.filter((d) => (d.name || '').toLowerCase().includes(q.toLowerCase()))
  if (sub.length === 1) return sub[0]
  const cands = (sub.length ? sub : docs).map((d) => `${d.name} (${d.id.slice(0, 8)}, ${d.bodyCount ?? '?'} 体)`).join(' | ')
  if (sub.length > 1) throw new Error(`文档名「${q}」匹配到 ${sub.length} 份，请指明：${cands}`)
  throw new Error(`没有文档匹配「${q}」。现有：${cands}`)
}

/** Pick the geometry file for a doc: assembled view first when asked. */
export function geometryFileFor(doc, opts = {}) {
  if (opts.file) return path.resolve(opts.file)
  const prefer = opts.prefer || (opts.assembly ? 'asm' : 'part')
  const a = prefer === 'asm' ? doc.asmBin || doc.bin : doc.bin || doc.asmBin
  if (!a) throw new Error(`文档「${doc.name}」没有可读的几何文件（bins/${doc.id}.bin 缺失）`)
  return a
}

/** The STEP asset a doc was imported from, when the op log says so. */
export function stepAssetFor(doc) {
  if (!doc.docJson) return null
  try {
    const j = JSON.parse(fs.readFileSync(doc.docJson, 'utf8'))
    const ops = [...(j.ops || [])].reverse()
    for (const op of ops) {
      if ((op.kind === 'import_step' || op.kind === 'step_import') && op.path && fs.existsSync(op.path)) return { path: op.path, op }
      if (op.kind === 'import_step' && op.path) {
        const local = path.join(path.dirname(path.dirname(doc.docJson)), 'assets', path.basename(op.path))
        if (fs.existsSync(local)) return { path: local, op }
      }
    }
    return null
  } catch {
    return null
  }
}
