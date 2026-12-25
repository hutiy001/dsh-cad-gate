// Shape vocabulary + declared-vs-measured verdicts.
// Everything here is derived from measured geometry, never from the part name:
// the whole point of this gate is that a flat plate named "侧环带32" must not
// pass a "ring" declaration because someone typed the word 环 into the name.

/** Canonical shape id → family, aliases (中英文都收), and what it demands. */
export const SHAPES = {
  block: { family: 'prismatic', aliases: ['block', 'box', 'cube', 'rect', '方块', '块', '方板', '机体', 'base', 'plate-block'] },
  plate: { family: 'prismatic', aliases: ['plate', 'sheet', 'panel', 'lamina', '板', '薄板', '平板', '垫片板', '面板', '隔板', '衬板'] },
  bar: { family: 'prismatic', aliases: ['bar', 'strip', 'rib', 'boom', '筋', '条', '长条', '撑条', '压条'] },
  wedge: { family: 'prismatic', aliases: ['wedge', 'taper-block', '斜面块', '楔块', '楔'] },
  prism: { family: 'prismatic', aliases: ['prism', 'polygon-prism', '棱柱', '柱体'] },
  cylinder: { family: 'round-solid', aliases: ['cylinder', '圆柱', '柱', '柱体', 'boss', '凸台', '台'] },
  rod: { family: 'round-solid', aliases: ['rod', 'shaft', 'pin', 'stud', 'dowel', '轴', '杆', '销', '柱销', '螺柱'] },
  disc: { family: 'round-solid', aliases: ['disc', 'disk', 'flange', 'plug', '圆片', '圆盖', '端盖', '法兰', '堵头', '饼'] },
  sphere: { family: 'round-solid', aliases: ['sphere', 'ball', 'dome', '球', '球头', '球面'] },
  cone: { family: 'round-solid', aliases: ['cone', '锥', '锥形', '锥体', '倒角锥', '锪锥'] },
  ring: { family: 'hollow-round', aliases: ['ring', 'annulus', 'gasket', 'collar', 'sleeve-plate', '环', '环带', '圆环', '垫圈', '平垫', '挡圈', '卡环'] },
  tube: { family: 'hollow-round', aliases: ['tube', 'pipe', 'bushing', 'sleeve', 'hollow-cylinder', '管', '套管', '衬套', '套筒', '通孔柱', '孔柱'] },
  torus: { family: 'hollow-round', aliases: ['torus', 'o-ring', 'oring', 'seal-ring', 'seal', '密封圈', 'O形圈', '圆环体', '胶圈', '密封环'] },
  washer: { family: 'hollow-round', aliases: ['washer', 'shim', '垫圈', '调整垫'] },
  shell: { family: 'hollow-prismatic', aliases: ['shell', 'housing', 'enclosure', 'cup', 'box-shell', '壳体', '盒体', '上壳', '下壳', '腔体'] },
  other: { family: 'custom', aliases: ['other', 'custom', 'freeform', '异形', '自由曲面', '其它', '其他'] },
}

/** Chinese-labelled families for the report. */
export const FAMILY_CN = {
  prismatic: '棱柱类（平面围成）',
  'round-solid': '实心回转体（无通孔）',
  'hollow-round': '带通孔回转体（环/管/圈）',
  'hollow-prismatic': '带腔棱柱体（壳体）',
  invalid: '非封闭/非流形网格',
  custom: '自定义',
  unknown: '未判定',
}

const ALIAS_LOOKUP = (() => {
  const m = new Map()
  for (const [id, def] of Object.entries(SHAPES)) {
    m.set(id.toLowerCase(), id)
    for (const a of def.aliases) m.set(a.toLowerCase(), id)
  }
  return m
})()

/** Accepts a canonical id or any alias (中/英, 大小写不敏感). Returns null when unknown. */
export function canonicalShape(name) {
  if (typeof name !== 'string') return null
  const s = name.trim().toLowerCase()
  if (ALIAS_LOOKUP.has(s)) return ALIAS_LOOKUP.get(s)
  // allow "方形板"/"圆环带" style compounds: match the longest alias contained in it
  let best = null
  for (const [alias, id] of ALIAS_LOOKUP) {
    if (alias.length >= 2 && s.includes(alias) && (!best || alias.length > best.alias.length)) best = { alias, id }
  }
  return best ? best.id : null
}

export function shapeFamily(canonical) {
  return SHAPES[canonical]?.family ?? 'unknown'
}

export const DEFAULT_TOL = {
  rimFillMin: 0.94,      // silhouette fills ≥94% of its circumscribed circle → round (12-gon 0.955, square 0.637, hexagon 0.827)
  hullMin: 10,           // and the outline must actually have that many corners
  roundAmbiguous: 0.88,  // rimFill between this and rimFillMin → 多棱柱（带棱边，不是圆）
  discMax: 0.40,         // axial extent / diameter below this = disc
  longMin: 2.50,         // axial extent / diameter above this = rod
  plateMax: 0.20,        // min/max size below this = plate
  longSideMin: 3.0,      // max/mid size above this = bar (one clearly long axis)
  flatMax: 0.35,         // hole length / outer diameter below this = ring (else tube)
  torusMin: 0.85,        // (ρ,z) section roundness above this = round section = torus
  fillBand: 0.08,        // |fillRatio − analytic| tolerance for sphere/cone/cylinder
}

/**
 * Decide what a body actually is, from measured features only.
 * @param {object} metrics meshMetrics() result (volume/genus/closedManifold/…)
 * @param {object} feat shapeFeatures() result
 * @param {object} tol merged tolerances
 */
export function classifyShape(metrics, feat, tol = DEFAULT_TOL) {
  const why = []
  if (!metrics || metrics.error) return { shape: 'unknown', family: 'unknown', needsBrep: false, why: ['网格读取失败'] }

  if (!metrics.closedManifold) {
    why.push(`网格不封闭或有非流形边（边界边 ${metrics.boundaryEdges}，非流形边 ${metrics.nonManifoldEdges}，分量 ${metrics.components}）`)
    return { shape: 'open-shell', family: 'invalid', needsBrep: true, why }
  }

  const genus = metrics.genus ?? 0
  const hole = feat?.hole || null
  const rim = feat?.rimFill ?? 0
  const hull = feat?.hullCount ?? 0
  const fill = feat?.fillRatio ?? null
  const isRound = rim >= tol.rimFillMin && hull >= tol.hullMin

  if (genus >= 1) {
    const sec = hole?.sectionRoundness ?? 0
    if (sec >= tol.torusMin) {
      why.push(`1 个通孔，孔轴截面轮廓圆度 ${sec}（圆截面≈1，矩形截面≤0.2）→ 圆截面环体`)
      return { shape: 'torus', family: 'hollow-round', needsBrep: false, why, hole }
    }
    const flat = hole && hole.outerDia > 0 ? hole.length / hole.outerDia : (feat.aspect ? feat.aspect[0] / feat.aspect[2] : 0)
    if (flat <= tol.flatMax) {
      why.push(`通孔 Ø${hole?.innerDia ?? '?'}／外径 Ø${hole?.outerDia ?? '?'}，孔长÷外径 ${flat.toFixed(3)} ≤ ${tol.flatMax} → 扁平环`)
      return { shape: 'ring', family: 'hollow-round', needsBrep: false, why, hole }
    }
    why.push(`通孔 Ø${hole?.innerDia ?? '?'}／外径 Ø${hole?.outerDia ?? '?'}，孔长÷外径 ${flat.toFixed(3)} > ${tol.flatMax} → 管/套`)
    return { shape: 'tube', family: 'hollow-round', needsBrep: false, why, hole }
  }

  if (isRound) {
    if (fill != null && Math.abs(fill - 0.5236) <= tol.fillBand && feat.aspect && feat.aspect[2] > 0 && feat.aspect[2] - feat.aspect[0] <= Math.max(0.12 * feat.aspect[2], 0.5)) {
      why.push(`三向等径且填充率 ${fill} ≈ π/6 → 球`)
      return { shape: 'sphere', family: 'round-solid', needsBrep: false, why }
    }
    if (fill != null && Math.abs(fill - 0.2618) <= tol.fillBand) {
      why.push(`轮廓填满外接圆 ${rim}，填充率 ${fill} ≈ π/12 → 锥`)
      return { shape: 'cone', family: 'round-solid', needsBrep: false, why }
    }
    const ld = feat.equivDia > 0 ? feat.roundExtent / feat.equivDia : 1
    if (ld <= tol.discMax) { why.push(`轴向长 ${feat.roundExtent} ÷ 直径 ${feat.equivDia} = ${ld.toFixed(3)} ≤ ${tol.discMax} → 圆片/端盖`); return { shape: 'disc', family: 'round-solid', needsBrep: false, why } }
    if (ld >= tol.longMin) { why.push(`轴向长 ${feat.roundExtent} ÷ 直径 ${feat.equivDia} = ${ld.toFixed(2)} ≥ ${tol.longMin} → 杆/轴/销`); return { shape: 'rod', family: 'round-solid', needsBrep: false, why } }
    why.push(`轮廓填满外接圆 ${rim}（轮廓点 ${hull} 个）≥ ${tol.rimFillMin}，且无通孔 → 实心圆柱`)
    return { shape: 'cylinder', family: 'round-solid', needsBrep: false, why }
  }

  if (rim >= tol.roundAmbiguous && hull >= tol.hullMin) {
    why.push(`轮廓填满率 ${rim}（外轮廓 ${hull} 个角点）落在 ${tol.roundAmbiguous}–${tol.rimFillMin}：这是 ${hull} 棱多棱柱，有平面棱边，不是圆`)
    return { shape: 'prism', family: 'prismatic', needsBrep: false, why }
  }

  const thin = feat.thinRatio ?? 1
  const longSide = feat.slenderness ?? 1
  if (longSide >= tol.longSideMin) { why.push(`最长÷次长 = ${longSide} ≥ ${tol.longSideMin}，且无通孔 → 条/筋（不是环）`); return { shape: 'bar', family: 'prismatic', needsBrep: false, why } }
  if (thin <= tol.plateMax) { why.push(`最薄÷最长 = ${thin} ≤ ${tol.plateMax}，且无通孔 → 板（不是环）`); return { shape: 'plate', family: 'prismatic', needsBrep: false, why } }
  why.push(`轮廓填满率 ${rim} < ${tol.roundAmbiguous}，无通孔，外形 ${feat.aspect?.join('×')} → 方块`)
  return { shape: 'block', family: 'prismatic', needsBrep: false, why }
}

/**
 * Compare a declared shape with the measured one.
 * @returns {{verdict:'pass'|'warn'|'fail', level:string, actual:string, why:string[]}}
 */
export function checkDeclared(declared, metrics, feat, tol = DEFAULT_TOL, classification = null) {
  const cls = classification || classifyShape(metrics, feat, tol)
  const want = canonicalShape(declared)
  if (!want) return { verdict: 'warn', level: 'unknown-vocab', actual: cls.shape, why: [`声明的 "${declared}" 不在形状词表内，无法判定`] }
  const got = cls.shape
  const wantFam = shapeFamily(want)
  const gotFam = cls.family

  const why = [...cls.why]

  if (got === 'unknown') return { verdict: 'warn', level: 'unreadable', actual: got, why: ['几何不可读，无法判定形状'] }
  if (wantFam === 'custom') return { verdict: 'pass', level: 'freeform', actual: got, why: ['自定义形状，只查尺寸不查类别'] }
  if (gotFam === 'invalid') return { verdict: 'fail', level: 'topology', actual: got, why: ['实体网格不封闭，形状与体积都不可信：需查导出或重建该件'] }

  if (got === want || (wantFam === gotFam && got === want)) return { verdict: 'pass', level: 'exact', actual: got, why }

  // family-level disagreement: the part is the wrong kind of thing entirely
  if (wantFam !== gotFam) {
    return { verdict: 'fail', level: 'family', actual: got, why: [`设计要求是「${want}」（${FAMILY_CN[wantFam]}），实测是「${got}」（${FAMILY_CN[gotFam]}）`, ...why] }
  }

  // same family: some sub-type differences are still real defects
  if (want === 'torus' && (got === 'ring' || got === 'tube')) {
    return { verdict: 'fail', level: 'section', actual: got, why: [`设计要求是圆截面的 ${want}（密封靠圆截面线接触），实测是矩形截面的 ${got}（${cls.hole ? `截面长 ${cls.hole.length}、内外径 ${cls.hole.innerDia}/${cls.hole.outerDia}` : '无孔数据'}），线接触变成了面接触`, ...why] }
  }
  if ((want === 'ring' || want === 'tube' || want === 'washer') && got === 'torus') {
    return { verdict: 'warn', level: 'section', actual: got, why: [`设计要求平环/管，实测成圆截面环体，贴合面会变线接触`, ...why] }
  }
  if (want === 'plate' && got === 'block') {
    return { verdict: 'warn', level: 'proportion', actual: got, why: [`设计要求薄板（薄/长 ≤ ${tol.plateMax}），实测薄/长 = ${(feat.thinRatio ?? 1)}，太厚`, ...why] }
  }
  if (want === 'block' && got === 'plate') {
    return { verdict: 'warn', level: 'proportion', actual: got, why: ['设计要求块体，实测是薄板，厚度不足', ...why] }
  }
  if (want === 'rod' && (got === 'cylinder' || got === 'disc')) {
    return { verdict: 'warn', level: 'proportion', actual: got, why: [`设计要求长杆/轴（长/径 ≥ ${tol.longMin}），实测长/径 = ${feat.roundExtent > 0 ? (feat.roundExtent / feat.equivDia).toFixed(2) : '?'}`, ...why] }
  }
  if ((want === 'cylinder' || want === 'disc') && (got === 'disc' || got === 'cylinder')) {
    return { verdict: 'pass', level: 'family-ok', actual: got, why: ['同为实心回转体，仅长短不同', ...why] }
  }
  if (want === 'rod' && got === 'rod') return { verdict: 'pass', level: 'exact', actual: got, why }
  if (want === 'bar' && (got === 'plate' || got === 'block')) {
    return { verdict: 'warn', level: 'proportion', actual: got, why: ['设计要求条/筋，实测不是细长条', ...why] }
  }
  if ((want === 'block' || want === 'plate') && (got === 'bar' || got === 'prism' || got === 'wedge')) {
    return { verdict: 'pass', level: 'family-ok', actual: got, why: ['同为棱柱类', ...why] }
  }
  if (want === 'shell' && gotFam === 'prismatic') {
    return { verdict: 'warn', level: 'cavity', actual: got, why: ['设计要求带腔壳体，实测是实心棱柱（网格看不出内腔，建议用 brep 后端复核壁厚）', ...why] }
  }
  return { verdict: 'warn', level: 'subtype', actual: got, why: [`同类别但子型不同：设计「${want}」/ 实测「${got}」`, ...why] }
}
