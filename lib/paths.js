/**
 * Location helpers. Nothing here is guessed at call time: every candidate is
 * listed and the first existing one wins, and callers get the full candidate
 * list back in the error message when nothing resolves.
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

/** Absolute, with `~` expanded. */
export function abs(p, root) {
  if (typeof p !== 'string' || p === '') return null
  if (p === '~') return os.homedir()
  if (p.startsWith('~/') || p.startsWith('~\\')) return path.join(os.homedir(), p.slice(2))
  return path.isAbsolute(p) ? p : path.resolve(root || process.cwd(), p)
}

const PROFILE_DIR_ENV = 'DSH_PROFILE_DIR'

/** Profile dirs to search for profile-installed bundles (dsh-cad lives there). */
export function profileDirs() {
  const out = []
  const push = (d) => { if (d && fs.existsSync(d) && !out.includes(d)) out.push(d) }
  push(process.env[PROFILE_DIR_ENV])
  push(process.env.DSH_HOME && path.join(process.env.DSH_HOME, 'profiles', process.env.DSH_PROFILE || 'default'))
  const root = path.join(os.homedir(), '.dsh', 'profiles')
  try {
    for (const e of fs.readdirSync(root, { withFileTypes: true })) {
      if (e.isDirectory()) push(path.join(root, e.name))
    }
  } catch { /* no profile tree */ }
  return out
}

/**
 * The dsh-cad document store (`.dsh-cad/`, holding `docs/*.json`, `bins/*.bin`,
 * `docs/assets/*`). dsh-cad builds it under its own `root` (the host process
 * cwd), which for the desktop runtime is the profile directory — not the
 * session workspace, where model-facing exports land. Search both.
 */
export function cadStoreDirs(workspaceRoot) {
  const out = []
  const seen = new Set()
  const take = (d) => {
    if (!d) return
    const p = path.basename(d) === '.dsh-cad' ? d : path.join(d, '.dsh-cad')
    if (seen.has(p)) return
    seen.add(p)
    if (fs.existsSync(path.join(p, 'index.json')) || fs.existsSync(path.join(p, 'docs'))) out.push(p)
  }
  take(process.env.DSH_CAD_STORE)
  for (const dir of profileDirs()) take(dir)
  take(workspaceRoot)
  take(process.cwd())
  return out
}

/**
 * Candidate directories that contain a resolvable `cadorange` (dsh-cad's
 * geometry kernel). Order: explicit env override, then the real install
 * locations, then anything importable by name from this file.
 */
export function cadorangeCandidates(workspaceRoot) {
  const out = []
  const push = (p) => { if (p && !out.includes(p) && fs.existsSync(p)) out.push(p) }
  if (process.env.DSH_CADORANGE) {
    push(process.env.DSH_CADORANGE)
    push(path.join(process.env.DSH_CADORANGE, 'dist', 'index.js'))
  }
  const roots = [
    ...profileDirs().map((d) => path.join(d, 'node_modules')),
    path.join(workspaceRoot || process.cwd(), 'node_modules'),
    path.resolve(new URL('.', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'), '..', '..', '..'),
  ]
  for (const nm of roots) {
    push(path.join(nm, 'cadorange', 'dist', 'index.js'))
    // dsh-cad pins its own copy: profiles/<p>/node_modules/dsh-cad/node_modules/cadorange
    push(path.join(nm, 'dsh-cad', 'node_modules', 'cadorange', 'dist', 'index.js'))
    push(path.join(nm, '.pnpm', 'node_modules', 'cadorange', 'dist', 'index.js'))
  }
  return out
}

/** The wasm directory for the resolved cadorange (init needs it reachable). */
export function wasmDirFor(indexJs) {
  const dist = path.dirname(path.resolve(indexJs))
  const candidates = [
    path.join(dist, 'wasm'),
    path.join(dist, '..', 'node_modules', 'occt.ts', 'dist', 'wasm'),
    path.join(dist, '..', '..', 'node_modules', 'occt.ts', 'dist', 'wasm'),
  ]
  for (const c of candidates) if (fs.existsSync(c)) return c
  return null
}
