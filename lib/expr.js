// Tiny sandboxed arithmetic evaluator for expected values written in a spec table.
// Supports: numbers, parentheses, + - * / % ^, unary -, named variables, PI/E,
// and a whitelist of one- or two-argument math functions. No property access,
// no calls to anything else — a spec table is untrusted input from a model.

const FUNCS = {
  sqrt: (a) => Math.sqrt(a),
  cbrt: (a) => Math.cbrt(a),
  abs: (a) => Math.abs(a),
  min: Math.min,
  max: Math.max,
  pow: Math.pow,
  atan2: Math.atan2,
  log: (a) => Math.log(a),
  log10: (a) => Math.log10(a),
  exp: (a) => Math.exp(a),
  sin: (a) => Math.sin(a),
  cos: (a) => Math.cos(a),
  tan: (a) => Math.tan(a),
  asin: (a) => Math.asin(a),
  acos: (a) => Math.acos(a),
}

const CONSTS = { PI: Math.PI, pi: Math.PI, E: Math.E, e: Math.E }

function tokenize(src) {
  const out = []
  let i = 0
  while (i < src.length) {
    const c = src[i]
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') { i++; continue }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] || ''))) {
      const m = /^[0-9]*\.?[0-9]*(?:[eE][+-]?[0-9]+)?/.exec(src.slice(i))
      if (!m || m[0].length === 0) throw new Error(`bad number at ${i}`)
      out.push({ t: 'num', v: Number(m[0]) })
      i += m[0].length
      continue
    }
    if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z_0-9.]*/.exec(src.slice(i))
      out.push({ t: 'id', v: m[0] })
      i += m[0].length
      continue
    }
    if ('+-*/%^(),'.includes(c)) { out.push({ t: c }); i++; continue }
    throw new Error(`unexpected character ${JSON.stringify(c)} at ${i}`)
  }
  return out
}

// Recursive-descent parser. Grammar (tighter than JS on purpose):
//   expr    := term (('+'|'-') term)*
//   term    := unary (('*'|'/'|'%') unary)*
//   unary   := ('-'|'+') unary | power
//   power   := atom ('^' unary)?            // right-assoc
//   atom    := num | ident | ident '(' args ')' | '(' expr ')'
function parse(tokens) {
  let p = 0
  const peek = () => tokens[p]
  const eat = (t) => { if (!peek() || peek().t !== t) throw new Error(`expected ${t}`); return tokens[p++] }
  function expr() {
    let left = term()
    while (peek() && (peek().t === '+' || peek().t === '-')) {
      const op = tokens[p++].t
      const right = term()
      left = op === '+' ? left + right : left - right
    }
    return left
  }
  function term() {
    let left = unary()
    while (peek() && (peek().t === '*' || peek().t === '/' || peek().t === '%')) {
      const op = tokens[p++].t
      const right = unary()
      if (op === '*') left = left * right
      else if (op === '/') { if (right === 0) throw new Error('division by zero'); left = left / right }
      else { if (right === 0) throw new Error('modulo by zero'); left = left % right }
    }
    return left
  }
  function unary() {
    if (peek() && peek().t === '-') { p++; return -unary() }
    if (peek() && peek().t === '+') { p++; return unary() }
    return power()
  }
  function power() {
    const base = atom()
    if (peek() && peek().t === '^') { p++; return Math.pow(base, unary()) }
    return base
  }
  function atom() {
    const tok = peek()
    if (!tok) throw new Error('unexpected end of expression')
    if (tok.t === 'num') { p++; return tok.v }
    if (tok.t === '(') { p++; const v = expr(); eat(')'); return v }
    if (tok.t === 'id') {
      p++
      const name = tok.v
      if (peek() && peek().t === '(') {
        p++
        const args = []
        if (peek() && peek().t === ')') { p++ }
        else { for (;;) { args.push(expr()); if (peek() && peek().t === ',') { p++; continue } eat(')'); break } }
        const fn = FUNCS[name]
        if (!fn) throw new Error(`unknown function ${name}() (allowed: ${Object.keys(FUNCS).join(', ')})`)
        if (args.length > fn.length && fn.length >= 1) throw new Error(`${name}() takes ${fn.length} argument(s), got ${args.length}`)
        return fn(...args)
      }
      if (name in CONSTS) return CONSTS[name]
      throw new Error(`unknown identifier ${JSON.stringify(name)}`)
    }
    throw new Error(`unexpected token ${tok.t}`)
  }
  const v = expr()
  if (p !== tokens.length) throw new Error('trailing characters in expression')
  return v
}

/**
 * Evaluate an arithmetic expression with variables.
 * @param {string} src
 * @param {Record<string, number>} vars
 * @returns {number}
 */
export function evalExpr(src, vars = {}) {
  if (typeof src !== 'string' || !src.trim()) throw new Error('empty expression')
  const subst = []
  // Replace known identifiers with placeholder numbers so the parser never sees
  // property access or anything exotic. Unknown identifiers raise inside parse.
  let out = src
  for (const [k, val] of Object.entries(vars)) {
    if (!/^[A-Za-z_][A-Za-z_0-9]*$/.test(k)) throw new Error(`bad variable name ${k}`)
    if (typeof val !== 'number' || !Number.isFinite(val)) throw new Error(`variable ${k} is not a finite number (${val})`)
    out = out.replace(new RegExp(`(?<![A-Za-z_0-9.])${k}(?![A-Za-z_0-9])`, 'g'), `(${val})`)
  }
  const savedUnknown = new Map()
  void subst; void savedUnknown
  return parse(tokenize(out))
}

/** Identifiers used by an expression that are neither functions nor constants. */
export function exprIdents(src) {
  const ids = []
  for (const tok of tokenize(String(src))) {
    if (tok.t !== 'id') continue
    if (FUNCS[tok.v] || CONSTS[tok.v]) continue
    ids.push(tok.v)
  }
  return [...new Set(ids)]
}

/**
 * Evaluate `expected` written as `expr` + `vars`, or as a plain number.
 * Returns `{ value, how }` or throws.
 */
export function expectedValue(expected, extraVars = {}) {
  if (expected == null) return null
  if (typeof expected === 'number') return { value: expected, how: 'literal' }
  if (typeof expected === 'object') {
    if (typeof expected.expr === 'string') {
      const vars = { ...(expected.vars || {}), ...extraVars }
      for (const [k, v] of Object.entries(vars)) {
        if (typeof v === 'string') {
          // allow vars referring to other vars (e.g. D = "2*t + d")
          vars[k] = evalExpr(v, { ...vars, [k]: 0 })
        }
      }
      return { value: evalExpr(expected.expr, vars), how: `expr: ${expected.expr} @ ${JSON.stringify(vars)}` }
    }
    if (typeof expected.value === 'number') return { value: expected.value, how: 'literal' }
    if (typeof expected.from === 'string') {
      const key = expected.from
      if (!(key in extraVars)) throw new Error(`expected.from "${key}" not measured (available: ${Object.keys(extraVars).join(', ')})`)
      return { value: Number(extraVars[key]), how: `measured:${key}` }
    }
    throw new Error('expected object needs one of: expr(+vars), value, from')
  }
  if (typeof expected === 'string') return { value: evalExpr(expected, extraVars), how: `expr: ${expected}` }
  throw new Error(`expected must be number/string/object, got ${typeof expected}`)
}
