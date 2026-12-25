// dsh-cad-gate — a verification gate that sits beside dsh-cad.
//
// Read-only companion: it never opens, closes or writes a dsh-cad document.
// It reads the same files dsh-cad writes (<profile>/.dsh-cad: index.json,
// docs/<id>.json op log, bins/<id>.bin tessellation) and reuses dsh-cad's own
// cadorange kernel for BRep facts (surface kinds, exact interference).
//
// Registers four tools: cadgate_list, cadgate_spec, cadgate_gate,
// cadgate_interfere. See README.md for the spec-table format.

import { createGateTools } from './lib/tools.js'
import { disposeBrep } from './lib/brep.js'

export const name = 'dsh-cad-gate'
/** Hard dependency: the tool registry. No other service required. */
export const inject = ['tools']

export function apply(ctx, config = {}) {
  const deps = { workspaceRoot: config.workspaceRoot || undefined }
  const tools = createGateTools(deps)
  const disposers = tools.map((tool) => ctx.tools.register(tool))
  ctx.effect(() => {
    return () => {
      for (const dispose of disposers) dispose()
      disposeBrep()
    }
  })
}
