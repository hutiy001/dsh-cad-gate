// dsh-cad-gate 发布自测：manifest / JSON / SVG / apply() 注册工具 / 本机路径扫描 / 自带测试
// 用法：node scripts/verify-bundle.mjs <包目录>   退出码 0 全通过，1 有失败。
import { readFile, readdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const pkgDir = resolve(process.argv[2] ?? '.')
const results = []
let failed = 0
const ok = (n, d = '') => results.push(['PASS', n, d])
const bad = (n, d = '') => { failed += 1; results.push(['FAIL', n, d]) }

async function walk(dir, out = []) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.git') continue
    const full = join(dir, e.name)
    if (e.isDirectory()) await walk(full, out)
    else out.push(full)
  }
  return out
}

// 1. manifest
let manifest
try {
  manifest = JSON.parse(await readFile(join(pkgDir, 'package.json'), 'utf8'))
  ok('package.json 合法', manifest.name)
} catch (e) { bad('package.json 解析失败', e.message); console.log(render()); process.exit(1) }
if (manifest.private === true) bad('含 "private": true', '发布包不允许')
else ok('无 private 阻塞')
if (manifest.name.startsWith('@local/')) bad('包名仍带 @local/ 前缀', manifest.name)
else ok('包名无 @local/ 前缀', manifest.name)
const patch = manifest?.dsh?.bundle?.patch
if (typeof patch === 'string' && existsSync(join(pkgDir, patch))) ok('dsh.bundle.patch 存在', patch)
else bad('dsh.bundle.patch 缺失或不存在', String(patch))

// 2. JSON
const files = await walk(pkgDir)
for (const f of files.filter((x) => x.endsWith('.json'))) {
  try { JSON.parse(await readFile(f, 'utf8')); ok('JSON 合法', f.slice(pkgDir.length + 1)) }
  catch (e) { bad('JSON 解析失败', `${f.slice(pkgDir.length + 1)}: ${e.message}`) }
}

// 3. SVG
for (const f of files.filter((x) => x.endsWith('.svg'))) {
  const raw = await readFile(f, 'utf8')
  const rel = f.slice(pkgDir.length + 1)
  if (!/<svg[\s>]/.test(raw) || !/<\/svg>\s*$/.test(raw.trim())) bad('SVG 结构不完整', rel)
  else if (/<script|<foreignObject|<style[\s>]/i.test(raw)) bad('SVG 含禁用元素', rel)
  else ok('SVG 可解析', rel)
}

// 4. apply() 注册工具
let mod
try { mod = await import(pathToFileURL(join(pkgDir, manifest.main ?? 'index.js')).href); ok('index.js 可 import') }
catch (e) { bad('index.js import 失败', e.message); console.log(render()); process.exit(1) }
const registered = []
const effects = []
const ctx = {
  logger: { warn() {}, info() {}, debug() {}, error() {} },
  tools: { register: (t) => { registered.push(t); return () => {} } },
  effect: (fn) => effects.push(fn),
}
try { mod.apply(ctx, {}); ok('apply() 执行成功', `注册 ${registered.length} 个工具`) }
catch (e) { bad('apply() 抛错', e.message) }
const expect = ['cadgate_list', 'cadgate_spec', 'cadgate_gate', 'cadgate_interfere']
for (const id of expect) {
  const t = registered.find((x) => (x.id ?? x.name) === id || x.tool === id)
  if (t) ok('工具已注册', id)
  else bad('缺少工具', id)
}
for (const dispose of effects.map((fn) => fn())) dispose?.()
ok('dispose 链跑通（无抛错）')

// 5. 本机绝对路径扫描（发布出去就是死代码）
const privRe = new RegExp(['C:' + '\\\\Users\\\\', 'E:' + '\\\\' + ['方','案','设','计'].join(''), 'E:' + '\\\\' + ['专','利','文','件'].join(''), ['Ad','ministrator'].join('')].join('|'))
for (const f of files.filter((x) => /\.(md|js|mjs|json|yml)$/.test(x))) {
  const raw = await readFile(f, 'utf8')
  const hit = privRe.exec(raw)
  if (hit) bad('含本机私有路径', `${f.slice(pkgDir.length + 1)}: ${hit[0]}`)
}
ok('私有路径扫描完成')

// 6. 自带测试
const selftest = join(pkgDir, 'test', 'selftest.mjs')
if (existsSync(selftest)) {
  const { spawnSync } = await import('node:child_process')
  const r = spawnSync(process.execPath, [selftest], { cwd: pkgDir, encoding: 'utf8', timeout: 60000 })
  if (r.status === 0) ok('test/selftest.mjs 通过')
  else bad('test/selftest.mjs 失败', (r.stderr || r.stdout || '').slice(-400))
}

function render() {
  const w = Math.max(...results.map((r) => r[1].length), 10)
  const lines = results.map(([s, n, d]) => `${s}  ${n.padEnd(w)}  ${d}`)
  lines.push('')
  lines.push(failed === 0 ? `RESULT: PASS (${results.filter((r) => r[0] === 'PASS').length} 项通过)` : `RESULT: FAIL (${failed} 项失败)`)
  return lines.join('\n')
}
console.log(render())
process.exit(failed === 0 ? 0 : 1)
