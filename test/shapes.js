// Analytic mesh generators for the self-test — no CAD kernel needed.
// Everything round is built by revolving a closed (r,z) profile, which is how a
// real kernel does it, so volumes come out comparable to analytic formulas.
// All in mm.

const TAU = Math.PI * 2

/** Axis-aligned box centred on the origin. */
export function box(dx, dy, dz) {
  const p = []
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) p.push((sx * dx) / 2, (sy * dy) / 2, (sz * dz) / 2)
  // 0---,1--+,2-+-,3-++,4+--,5+-+,6++-,7+++
  const idx = [0, 2, 3, 0, 3, 1, 4, 5, 7, 4, 7, 6, 0, 1, 5, 0, 5, 4, 2, 6, 7, 2, 7, 3, 1, 3, 7, 1, 7, 5, 0, 4, 6, 0, 6, 2]
  return { positions: Float32Array.from(p), indices: Uint32Array.from(idx) }
}

/**
 * Revolve a closed profile in (r,z) around +Z.
 * profile: [[r0,z0],[r1,z1],…] counter-clockwise in the (r,z) half-plane.
 * r = 0 points collapse onto the axis (welding in dcb.js merges them).
 */
export function revolve(profile, seg = 48) {
  const p = [], idx = []
  const n = profile.length
  for (let s = 0; s < seg; s++) {
    const th = (s / seg) * TAU
    const c = Math.cos(th), si = Math.sin(th)
    for (const [r, z] of profile) p.push(r * c, r * si, z)
  }
  const at = (s, k) => ((s % seg) * n) + (k % n)
  for (let s = 0; s < seg; s++) {
    for (let k = 0; k < n; k++) {
      const a = at(s, k), b = at(s + 1, k), cc = at(s + 1, k + 1), d = at(s, k + 1)
      idx.push(a, b, cc, a, cc, d)
    }
  }
  return { positions: Float32Array.from(p), indices: Uint32Array.from(idx) }
}

/** Solid cylinder / rod / disc: Ød × h, axis +Z, centred. */
export function cylinder(d, h, seg = 48) {
  return revolve([[0, -h / 2], [d / 2, -h / 2], [d / 2, h / 2], [0, h / 2]], seg)
}

/** Tube / ring: outer Ød, inner Ødi, axial length h. */
export function tube(d, di, h, seg = 48) {
  return revolve([[di / 2, -h / 2], [d / 2, -h / 2], [d / 2, h / 2], [di / 2, h / 2]], seg)
}

/** Torus: centre-line circle ØD, section Øds. */
export function torus(D, ds, seg = 64, segV = 24) {
  const R = D / 2, r = ds / 2
  const prof = []
  for (let i = 0; i < segV; i++) { const a = (i / segV) * TAU; prof.push([R + r * Math.cos(a), r * Math.sin(a)]) }
  return revolve(prof, seg)
}

/** Cone: base Ød, height h, apex up. */
export function cone(d, h, seg = 48) {
  return revolve([[0, -h / 2], [d / 2, -h / 2], [0, h / 2]], seg)
}

/** Sphere: Ød — a half-circle profile from pole to pole (revolved 360°). */
export function sphere(d, seg = 48, segV = 24) {
  const r = d / 2
  const prof = []
  for (let i = 0; i <= segV; i++) { const a = -Math.PI / 2 + (i / segV) * Math.PI; prof.push([r * Math.cos(a), r * Math.sin(a)]) }
  return revolve(prof, seg)
}

/**
 * Same box with one independent vertex per triangle corner — what a STEP
 * export of a 6-face block looks like when nothing is welded.
 */
export function splitBox(dx, dy, dz) {
  const b = box(dx, dy, dz)
  const p = [], idx = []
  for (let t = 0; t < b.indices.length; t += 3) {
    const base = p.length / 3
    for (let k = 0; k < 3; k++) {
      const i = b.indices[t + k]
      p.push(b.positions[i * 3], b.positions[i * 3 + 1], b.positions[i * 3 + 2])
    }
    idx.push(base, base + 1, base + 2)
  }
  return { positions: Float32Array.from(p), indices: Uint32Array.from(idx) }
}

/** A coarse 8-sided prism — must NOT be mistaken for a cylinder. */
export function octagonalPrism(across, h) {
  const R = across / 2 / Math.cos(Math.PI / 8)
  const prof = [[0, -h / 2], [R, -h / 2], [R, h / 2], [0, h / 2]]
  return revolve(prof, 8)
}
