// Self-test: analytic meshes with KNOWN truth → metrics → features → classifier.
// Run: node test/selftest.mjs
import { meshMetrics } from '../lib/dcb.js'
import { shapeFeatures } from '../lib/feature.js'
import { classifyShape, checkDeclared } from '../lib/classify.js'
import { box, cylinder, tube, torus, cone, sphere, splitBox, octagonalPrism } from './shapes.js'

const cases = [
  { label: '方块 60×40×20', mesh: box(60, 40, 20), shape: 'block', declared: 'block', verdict: 'pass' },
  { label: '薄板 200×120×4', mesh: box(200, 120, 4), shape: 'plate', declared: '隔板', verdict: 'pass' },
  { label: '长条 150×20×6', mesh: box(150, 20, 6), shape: 'bar', declared: '压条', verdict: 'pass' },
  { label: '方板冒充环 60×60×10', mesh: box(60, 60, 10), shape: 'plate', declared: '侧环带', verdict: 'fail' },
  { label: '圆棒 Ø20×120', mesh: cylinder(20, 120), shape: 'rod', declared: '销', verdict: 'pass' },
  { label: '圆片 Ø60×8', mesh: cylinder(60, 8), shape: 'disc', declared: '端盖', verdict: 'pass' },
  { label: '圆柱 Ø40×40', mesh: cylinder(40, 40), shape: 'cylinder', declared: '圆柱', verdict: 'pass' },
  { label: '管 Ø40/Ø30×100', mesh: tube(40, 30, 100), shape: 'tube', declared: '套管', verdict: 'pass' },
  { label: '平环 Ø60/Ø30×10', mesh: tube(60, 30, 10), shape: 'ring', declared: '环带', verdict: 'pass' },
  { label: 'O 圈 D50×d5', mesh: torus(50, 5), shape: 'torus', declared: '密封圈', verdict: 'pass' },
  { label: '平垫冒充 O 圈 Ø50/Ø40×5', mesh: tube(50, 40, 5), shape: 'ring', declared: 'O形圈', verdict: 'fail' },
  { label: '圆锥 Ø40×30', mesh: cone(40, 30), shape: 'cone', declared: '锥', verdict: 'pass' },
  { label: '球 Ø30', mesh: sphere(30), shape: 'sphere', declared: '球', verdict: 'pass' },
  { label: '八棱柱冒充圆柱 40×60', mesh: octagonalPrism(40, 60), shape: 'block', declared: '圆柱', verdict: 'fail' },
  { label: '顶点未焊接的 30 立方块', mesh: splitBox(30, 30, 30), shape: 'block', declared: 'block', verdict: 'pass' },
  { label: '方块冒充薄板（厚度差 3 倍）', mesh: box(200, 120, 60), shape: 'block', declared: '薄板', verdict: 'warn' },
]

let bad = 0
const rows = []
for (const c of cases) {
  const m = meshMetrics(c.mesh.positions, c.mesh.indices)
  const f = m.error ? null : shapeFeatures(c.mesh.positions, c.mesh.indices, m)
  const cls = classifyShape(m, f)
  const chk = checkDeclared(c.declared, m, f, undefined, cls)
  const okShape = cls.shape === c.shape
  const okVerdict = chk.verdict === c.verdict
  if (!okShape || !okVerdict) bad++
  rows.push({
    case: c.label, truth: c.shape, got: cls.shape,
    vol: m.volume, genus: m.genus, closed: m.closedManifold,
    rim: f?.rimFill, hull: f?.hullCount, ld: f && f.equivDia ? +(f.roundExtent / f.equivDia).toFixed(2) : null,
    fill: f?.fillRatio, sec: f?.hole?.sectionRoundness,
    hole: f?.hole ? `${f.hole.innerDia}→${f.hole.outerDia}×${f.hole.length}` : '',
    declared: c.declared, want: c.verdict, gotV: chk.verdict,
    理由: (chk.why[0] || '').slice(0, 46),
    OK: `${okShape ? '✓' : '✗形状'}${okVerdict ? '✓' : '✗判定'}`,
  })
}
console.table(rows)

const analytic = [
  ['box 60×40×20', meshMetrics(box(60, 40, 20).positions, box(60, 40, 20).indices).volume, 60 * 40 * 20],
  ['cyl Ø40×40', meshMetrics(cylinder(40, 40).positions, cylinder(40, 40).indices).volume, (Math.PI / 4) * 1600 * 40],
  ['tube Ø40/Ø30×100', meshMetrics(tube(40, 30, 100).positions, tube(40, 30, 100).indices).volume, (Math.PI / 4) * (1600 - 900) * 100],
  ['ring Ø60/Ø30×10', meshMetrics(tube(60, 30, 10).positions, tube(60, 30, 10).indices).volume, (Math.PI / 4) * (3600 - 900) * 10],
  ['torus D50×d5', meshMetrics(torus(50, 5).positions, torus(50, 5).indices).volume, 2 * Math.PI ** 2 * 25 * 2.5 ** 2],
  ['sphere Ø30', meshMetrics(sphere(30).positions, sphere(30).indices).volume, (Math.PI / 6) * 27000],
  ['cone Ø40×30', meshMetrics(cone(40, 30).positions, cone(40, 30).indices).volume, (Math.PI / 12) * 1600 * 30],
]
console.log('\n体积积分误差（多面体离散 vs 解析式，容差 2%）：')
for (const [name, got, want] of analytic) {
  const err = ((got - want) / want) * 100
  console.log(` ${name.padEnd(20)} 实测 ${got.toFixed(1).padStart(11)}  解析 ${want.toFixed(1).padStart(11)}  偏差 ${err.toFixed(2)}% ${Math.abs(err) <= 2 ? '✓' : '✗'}`)
  if (Math.abs(err) > 2) bad++
}

console.log(bad === 0 ? '\nSELFTEST PASS' : `\nSELFTEST FAIL (${bad} 项不符)`)
process.exit(bad === 0 ? 0 : 1)
