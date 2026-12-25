// Shape features computed from a triangle soup, used to decide what a part
// actually IS (a ring? a flat plate?) instead of trusting its name.

/** Andrew monotone-chain convex hull. pts flat [x0,y0,x1,y1,…] → hull flat. */
export function convexHull2(pts) {
  const n = pts.length / 2
  if (n < 3) return Array.from(pts)
  const idx = Array.from({ length: n }, (_, i) => i).sort((a, b) => pts[a * 2] - pts[b * 2] || pts[a * 2 + 1] - pts[b * 2 + 1])
  const cross = (o, a, b) =>
    (pts[a * 2] - pts[o * 2]) * (pts[b * 2 + 1] - pts[o * 2 + 1]) - (pts[a * 2 + 1] - pts[o * 2 + 1]) * (pts[b * 2] - pts[o * 2])
  const lower = []
  for (const i of idx) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], i) <= 0) lower.pop(); lower.push(i) }
  const upper = []
  for (let k = idx.length - 1; k >= 0; k--) { const i = idx[k]; while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], i) <= 0) upper.pop(); upper.push(i) }
  lower.pop(); upper.pop()
  return lower.concat(upper).flatMap((i) => [pts[i * 2], pts[i * 2 + 1]])
}

/** Isoperimetric ratio 4πA/P²: 1.0 circle, 0.785 square, 0.50 a 1:4 rectangle. */
export function outlineRoundness(flat) {
  const m = flat.length / 2
  if (m < 3) return 0
  let area2 = 0, perim = 0
  for (let i = 0; i < m; i++) {
    const a = i * 2, b = ((i + 1) % m) * 2
    area2 += flat[a] * flat[b + 1] - flat[b] * flat[a + 1]
    perim += Math.hypot(flat[b] - flat[a], flat[b + 1] - flat[a + 1])
  }
  const area = Math.abs(area2) / 2
  if (perim <= 0) return 0
  return (4 * Math.PI * area) / (perim * perim)
}

function orthonormal(ax) {
  const ref = Math.abs(ax[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]
  let u = [ref[1] * ax[2] - ref[2] * ax[1], ref[2] * ax[0] - ref[0] * ax[2], ref[0] * ax[1] - ref[1] * ax[0]]
  const ul = Math.hypot(...u) || 1
  u = u.map((c) => c / ul)
  const v = [ax[1] * u[2] - ax[2] * u[1], ax[2] * u[0] - ax[0] * u[2], ax[0] * u[1] - ax[1] * u[0]]
  return [u, v]
}

/**
 * Silhouette statistics of a point cloud seen along `ax`:
 * roundness (isoperimetric), rimFill (hull area ÷ area of the circumscribed
 * circle — 1.0 for a disc, 0.637 for a square, 0.827 for a hexagon, 0.955 for a
 * 12-gon), hullCount, plus the min/max radius of the cloud.
 */
function silhouette(positions, n, mean, ax) {
  const [u, v] = orthonormal(ax)
  const flat = new Float64Array(n * 2)
  let lo = Infinity, hi = -Infinity, minR = Infinity, maxR = 0
  for (let i = 0; i < n; i++) {
    const px = positions[i * 3] - mean[0], py = positions[i * 3 + 1] - mean[1], pz = positions[i * 3 + 2] - mean[2]
    const a = px * u[0] + py * u[1] + pz * u[2]
    const b = px * v[0] + py * v[1] + pz * v[2]
    flat[i * 2] = a
    flat[i * 2 + 1] = b
    const along = px * ax[0] + py * ax[1] + pz * ax[2]
    if (along < lo) lo = along
    if (along > hi) hi = along
    const r = Math.hypot(a, b)
    if (r < minR) minR = r
    if (r > maxR) maxR = r
  }
  const hull = convexHull2(Array.from(flat))
  let area = 0
  const m = hull.length / 2
  for (let i = 0; i < m; i++) { const a = i * 2, b = ((i + 1) % m) * 2; area += hull[a] * hull[b + 1] - hull[b] * hull[a + 1] }
  area = Math.abs(area) / 2
  const circleArea = Math.PI * maxR * maxR
  return {
    roundness: outlineRoundness(hull),
    rimFill: circleArea > 0 ? area / circleArea : 0,
    hullCount: m,
    extent: hi - lo,
    minR,
    maxR,
    flat,
  }
}

function cov3(positions, n, mean) {
  let xx = 0, xy = 0, xz = 0, yy = 0, yz = 0, zz = 0
  for (let i = 0; i < n; i++) {
    const x = positions[i * 3] - mean[0], y = positions[i * 3 + 1] - mean[1], z = positions[i * 3 + 2] - mean[2]
    xx += x * x; xy += x * y; xz += x * z; yy += y * y; yz += y * z; zz += z * z
  }
  return [xx, xy, xz, yy, yz, zz]
}

/** Jacobi eigen-decomposition of a symmetric 3x3; descending {value,vector}[] */
function jacobi(c) {
  const a = [[c[0], c[1], c[2]], [c[1], c[3], c[4]], [c[2], c[4], c[5]]]
  const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
  for (let sweep = 0; sweep < 30; sweep++) {
    if (Math.abs(a[0][1]) + Math.abs(a[0][2]) + Math.abs(a[1][2]) < 1e-15) break
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
      if (Math.abs(a[p][q]) < 1e-18) continue
      const theta = (a[q][q] - a[p][p]) / (2 * a[p][q])
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1))
      const cs = 1 / Math.sqrt(t * t + 1), sn = t * cs
      for (let k = 0; k < 3; k++) {
        const akp = a[k][p], akq = a[k][q]
        a[k][p] = cs * akp - sn * akq
        a[k][q] = sn * akp + cs * akq
      }
      for (let k = 0; k < 3; k++) {
        const apk = a[p][k], apq = a[q][k]
        a[p][k] = cs * apk - sn * apq
        a[q][k] = sn * apk + cs * apq
      }
      for (let k = 0; k < 3; k++) {
        const vkp = v[k][p], vkq = v[k][q]
        v[k][p] = cs * vkp - sn * vkq
        v[k][q] = sn * vkp + cs * vkq
      }
    }
  }
  return [0, 1, 2]
    .map((i) => ({ value: a[i][i], vector: [v[0][i], v[1][i], v[2][i]] }))
    .sort((x, y) => y.value - x.value)
}

/**
 * Extra shape descriptors for one mesh. `metrics` must carry size/volume/area/genus.
 * Returned fields (all derived, never assumed):
 *  roundness/rimFill/hullCount of the best silhouette, which axis, the axial
 *  extent and equivalent diameter there, fillRatio, sorted aspect ratios, and —
 *  when the mesh has a handle — the through-hole's inner/outer diameter, length
 *  and the roundness of its (radius, axial) cross-section outline.
 */
export function shapeFeatures(positions, indices, metrics) {
  const n = positions.length / 3
  const mean = [0, 0, 0]
  for (let i = 0; i < n; i++) { mean[0] += positions[i * 3]; mean[1] += positions[i * 3 + 1]; mean[2] += positions[i * 3 + 2] }
  mean[0] /= n; mean[1] /= n; mean[2] /= n
  const axes = jacobi(cov3(positions, n, mean))
  const size = metrics.size || [0, 0, 0]

  const sils = axes.map((a) => silhouette(positions, n, mean, a.vector))
  // Best = the silhouette that is most disc-like. rimFill (not the isoperimetric
  // ratio) is the discriminator: a square scores 0.785 there but only 0.637 of
  // its circumscribed circle, and a cube viewed corner-on gives a hexagon at
  // 0.827 — both far below any real cylinder.
  let bi = 0
  for (let k = 1; k < 3; k++) if (sils[k].rimFill > sils[bi].rimFill + 1e-9) bi = k
  const best = sils[bi]
  const ax = axes[bi].vector

  const label = (() => {
    const comps = [['X', ax[0]], ['Y', ax[1]], ['Z', ax[2]]].sort((p, q) => Math.abs(q[1]) - Math.abs(p[1]))
    if (Math.abs(comps[0][1]) > 0.98) return { label: `${comps[0][0]}${comps[0][1] < 0 ? '-' : '+'}`, oblique: false }
    return { label: `斜轴(${ax.map((x) => +x.toFixed(2)).join(',')})`, oblique: true }
  })()

  // Through hole: only claimed when the topology proves a handle (genus ≥ 1).
  // Radii and length come from the same silhouette that set the round axis, so
  // the hole axis can never disagree with the roundness axis.
  let hole = null
  if (metrics.genus != null && metrics.genus >= 1) {
    const [u, v] = orthonormal(ax)
    const sec = new Float64Array(n * 2)
    for (let i = 0; i < n; i++) {
      const px = positions[i * 3] - mean[0], py = positions[i * 3 + 1] - mean[1], pz = positions[i * 3 + 2] - mean[2]
      sec[i * 2] = Math.hypot(px * u[0] + py * u[1] + pz * u[2], px * v[0] + py * v[1] + pz * v[2])
      sec[i * 2 + 1] = px * ax[0] + py * ax[1] + pz * ax[2]
    }
    const secHull = convexHull2(Array.from(sec))
    let secArea = 0
    const sm = secHull.length / 2
    for (let i = 0; i < sm; i++) { const a = i * 2, b = ((i + 1) % sm) * 2; secArea += secHull[a] * secHull[b + 1] - secHull[b] * secHull[a + 1] }
    secArea = Math.abs(secArea) / 2
    const rMid = (best.minR + best.maxR) / 2
    let secRmax = 0
    for (let i = 0; i < secHull.length; i += 2) secRmax = Math.max(secRmax, Math.hypot(secHull[i] - rMid, secHull[i + 1]))
    hole = {
      axis: ax.map((c) => +c.toFixed(4)),
      axisLabel: label.label,
      innerDia: +(best.minR * 2).toFixed(3),
      outerDia: +(best.maxR * 2).toFixed(3),
      length: +best.extent.toFixed(3),
      sectionRoundness: +outlineRoundness(secHull).toFixed(3),
      sectionRimFill: +(secRmax > 0 ? secArea / (Math.PI * secRmax * secRmax) : 0).toFixed(3),
      sectionSize: [+(best.maxR - best.minR).toFixed(3), +best.extent.toFixed(3)],
    }
  }

  const bboxVol = size[0] * size[1] * size[2]
  const sorted = [...size].sort((a, b) => a - b)
  const equivDia = +(best.maxR * 2).toFixed(3)
  return {
    principalAxes: axes.map((a) => ({ value: a.value, vector: a.vector.map((c) => +c.toFixed(4)) })),
    eigenValues: axes.map((a) => +a.value.toFixed(1)),
    roundness: +best.roundness.toFixed(3),
    rimFill: +best.rimFill.toFixed(3),
    hullCount: best.hullCount,
    roundAxis: label.label,
    roundAxisVector: ax.map((c) => +c.toFixed(5)),
    roundAxisOblique: label.oblique,
    roundExtent: +best.extent.toFixed(3),
    equivDia,
    silhouetteArea: +(Math.PI * best.maxR * best.maxR).toFixed(1),
    fillRatio: bboxVol > 0 ? +(metrics.volume / bboxVol).toFixed(3) : null,
    aspect: [+sorted[0].toFixed(3), +sorted[1].toFixed(3), +sorted[2].toFixed(3)],
    thinRatio: sorted[2] > 0 ? +(sorted[0] / sorted[2]).toFixed(3) : null,
    plateRatio: sorted[1] > 0 ? +(sorted[0] / sorted[1]).toFixed(3) : null,
    slenderness: sorted[0] > 0 ? +(sorted[2] / sorted[1]).toFixed(2) : null,
    hole,
    areaPerVolume: metrics.volume > 0 ? +(metrics.area / metrics.volume).toFixed(4) : null,
  }
}
