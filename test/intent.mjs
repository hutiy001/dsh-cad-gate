// Self-test 2: 装配意图校验（intent.js）。
// 用解析网格搭一个已知位姿的小装配，核对五种关系与"找不到零件"的失败路径。
// Run: node test/intent.mjs
import { meshMetrics } from '../lib/dcb.js'
import { shapeFeatures } from '../lib/feature.js'
import { checkAssembly } from '../lib/intent.js'
import { box, cylinder, tube } from './shapes.js'

const TOL = { abs: 0.5 }
function row(label, mesh, dz = 0, dx = 0) {
  const p = Float32Array.from(mesh.positions)
  for (let i = 0; i < p.length; i += 3) { p[i] += dx; p[i + 2] += dz }
  const m = meshMetrics(p, mesh.indices)
  const f = shapeFeatures(p, mesh.indices, m)
  return { label, ...m, features: f, shape: null }
}

// 设计：底板 500×400×10（z 0..10）；隔热板 490×390×8 应贴在 z 10..18；
// 衬套 Ø60/Ø40×30 轴线应穿过销 Ø40×80 的轴线（同心）。
const good = [
  row('底板', box(500, 400, 10), 5),
  row('隔热板', box(490, 390, 8), 14),
  row('衬套', tube(60, 40, 30), 0, 0),
  row('销', cylinder(40, 80), 0, 0),
]
const bad = [
  row('底板', box(500, 400, 10), 5),
  row('隔热板', box(490, 390, 8), 16.2),          // 抬起 2.2mm → 未贴合
  row('衬套', tube(60, 40, 30), 0, 0),
  row('销', cylinder(40, 80), 0, 11),             // 偏心 11mm → 不同轴
  row('歪斜压板', box(80, 60, 6), 40),
]
const relations = [
  { a: '隔热板', b: '底板', kind: 'stack', axis: 'Z', expect: 0, tol: 0.5, note: '隔热板贴在底板上表面' },
  { a: '衬套', b: '销', kind: 'coaxial', tol: 0.5, tolAngle: 2, note: '衬套孔穿过销' },
  { a: '衬套', b: '销', kind: 'align', axis: 'Z', expect: 0, tol: 0.5 },
  { a: '歪斜压板', b: '隔热板', kind: 'gap', axis: 'Z', expect: 0, tol: 0.5 },
  { a: '不存在的件', b: '底板', kind: 'contact', tol: 0.5 },
]
const spec = { assembly: { relations }, tol: TOL }

let bad0 = 0
for (const [name, rows] of [['设计正确', good], ['植入错位', bad]]) {
  const r = checkAssembly(spec, { rows })
  console.log(`\n=== ${name} ===`)
  console.table(r.results.map((x) => ({ 关系: `${x.kind} ${x.a}→${x.b}`, 判定: x.verdict, 明细: x.detail, 子项: x.items.map((i) => `${i.key}:${i.verdict}`).join(' ') })))
  // 关系 3（压板悬空 19mm）与关系 4（不存在的件）在设计正确组里也应当失败。
  const want = name === '设计正确' ? ['pass', 'pass', 'pass', 'fail', 'fail'] : ['fail', 'fail', 'fail', 'fail', 'fail']
  r.results.forEach((x, i) => {
    if (want[i] && x.verdict !== want[i]) { console.log(`  ✗ 关系${i + 1} ${x.kind}：期望 ${want[i]}，实得 ${x.verdict}（${x.detail}）`); bad0++ }
  })
}
console.log(bad0 === 0 ? '\nINTENT PASS' : `\nINTENT FAIL (${bad0})`)
process.exit(bad0 === 0 ? 0 : 1)
