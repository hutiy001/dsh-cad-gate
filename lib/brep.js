// BRep 后端客户端：起一个 worker 跑 cadorange，主线程等结果。
// 任何一步失败都只影响 BRep 项，不影响网格后端的报告。

import { Worker } from 'node:worker_threads'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { cadorangeCandidates } from './paths.js'

const DIR = path.dirname(fileURLToPath(import.meta.url))
const WORKER = path.join(DIR, 'brep-worker.js')

let worker = null
let seq = 0
const pending = new Map()

function ensureWorker() {
  if (worker) return worker
  if (!fs.existsSync(WORKER)) throw new Error(`worker 不存在：${WORKER}`)
  worker = new Worker(WORKER)
  worker.on('message', (m) => {
    const p = pending.get(m.id)
    if (!p) return
    pending.delete(m.id)
    if (m.ok) p.resolve(m.result)
    else p.reject(new Error(m.error || 'worker 调用失败'))
  })
  worker.on('error', (e) => {
    for (const p of pending.values()) p.reject(e)
    pending.clear()
    worker = null
  })
  worker.on('exit', () => { worker = null })
  return worker
}

function call(op, args, timeoutMs = 300_000) {
  return new Promise((resolve, reject) => {
    const w = ensureWorker()
    const id = ++seq
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error(`BRep 操作 ${op} 超过 ${Math.round(timeoutMs / 1000)}s 未返回`))
    }, timeoutMs)
    pending.set(id, {
      resolve: (v) => { clearTimeout(timer); resolve(v) },
      reject: (e) => { clearTimeout(timer); reject(e) },
    })
    w.postMessage({ id, op, args })
  })
}

export function disposeBrep() {
  if (worker) { try { worker.terminate() } catch { /* ignore */ } worker = null }
  for (const p of pending.values()) p.reject(new Error('BRep worker 已关闭'))
  pending.clear()
}

/** Resolve a usable cadorange dist entry. */
export function findCadorange(workspaceRoot) {
  const cands = cadorangeCandidates(workspaceRoot)
  for (const c of cands) {
    const idx = fs.existsSync(c) ? c : path.join(c, 'dist', 'index.js')
    if (fs.existsSync(idx)) return idx
  }
  return null
}

/**
 * Load a STEP file into the worker; returns per-leaf rows.
 * @param {string} stepPath
 * @param {{names?:string[], workspaceRoot?:string}} opts
 */
export async function loadStep(stepPath, opts = {}) {
  if (!fs.existsSync(stepPath)) throw new Error(`STEP 文件不存在：${stepPath}`)
  const cad = findCadorange(opts.workspaceRoot)
  if (!cad) throw new Error('找不到 cadorange 内核（dsh-cad 的依赖）。检查 profiles/<profile>/node_modules/cadorange/dist/index.js 是否在')
  const bytes = fs.readFileSync(stepPath)
  await call('init', cad)
  return call('load', { bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), names: opts.names || null }, 240_000)
}

/** Candidate pairs whose AABBs intersect, exact boolean common volume on each. */
export async function interfere(sampleLimit = 0, maxPairs = 0, ignore = []) {
  return call('interfere', { sampleLimit, maxPairs, ignore }, 600_000)
}
