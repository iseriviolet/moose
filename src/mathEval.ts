// Pure recursive-descent math expression parser and evaluator.
// Never uses eval, new Function, or dynamic property lookup.

export type MathNode =
  | { type: 'num'; value: number }
  | { type: 'var'; name: string }
  | { type: 'unary'; op: '+' | '-'; arg: MathNode }
  | { type: 'binary'; op: '+' | '-' | '*' | '/' | '^'; left: MathNode; right: MathNode }
  | { type: 'call1'; name: UnaryFn; arg: MathNode }
  | { type: 'call2'; name: BinaryFn; a: MathNode; b: MathNode }

type UnaryFn =
  | 'sin'
  | 'cos'
  | 'tan'
  | 'asin'
  | 'acos'
  | 'atan'
  | 'exp'
  | 'ln'
  | 'log'
  | 'log10'
  | 'abs'
  | 'sqrt'
  | 'ceil'
  | 'floor'

type BinaryFn = 'min' | 'max' | 'pow'

const UNARY_FNS: Record<UnaryFn, (v: number) => number> = {
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  asin: Math.asin,
  acos: Math.acos,
  atan: Math.atan,
  exp: Math.exp,
  ln: Math.log,
  log: Math.log,
  log10: Math.log10,
  abs: Math.abs,
  sqrt: Math.sqrt,
  ceil: Math.ceil,
  floor: Math.floor,
}

const BINARY_FNS: Record<BinaryFn, (a: number, b: number) => number> = {
  min: Math.min,
  max: Math.max,
  pow: Math.pow,
}

const MAX_LENGTH = 512
const MAX_DEPTH = 24

type Token =
  | { kind: 'num'; value: number }
  | { kind: 'id'; value: string }
  | { kind: 'op'; value: '+' | '-' | '*' | '/' | '^' }
  | { kind: 'lparen' }
  | { kind: 'rparen' }
  | { kind: 'comma' }

function tokenize(source: string): Token[] | null {
  if (!source || source.length > MAX_LENGTH) return null
  if (!/^[\sa-z0-9.,()+*/^-]+$/.test(source)) return null
  const tokens: Token[] = []
  let i = 0
  while (i < source.length) {
    const ch = source[i]
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i++
      continue
    }
    if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '^') {
      tokens.push({ kind: 'op', value: ch })
      i++
      continue
    }
    if (ch === '(') {
      tokens.push({ kind: 'lparen' })
      i++
      continue
    }
    if (ch === ')') {
      tokens.push({ kind: 'rparen' })
      i++
      continue
    }
    if (ch === ',') {
      tokens.push({ kind: 'comma' })
      i++
      continue
    }
    if ((ch >= '0' && ch <= '9') || ch === '.') {
      let end = i
      let dots = 0
      while (end < source.length) {
        const c = source[end]
        if (c >= '0' && c <= '9') end++
        else if (c === '.') {
          dots++
          if (dots > 1) return null
          end++
        } else break
      }
      const slice = source.slice(i, end)
      if (slice === '.') return null
      const num = Number(slice)
      if (!Number.isFinite(num)) return null
      tokens.push({ kind: 'num', value: num })
      i = end
      continue
    }
    if (ch >= 'a' && ch <= 'z') {
      if (source.startsWith('log10', i) && !/[a-z0-9]/.test(source[i + 5] ?? '')) {
        tokens.push({ kind: 'id', value: 'log10' })
        i += 5
        continue
      }
      let end = i
      while (end < source.length && source[end] >= 'a' && source[end] <= 'z') end++
      // Reject identifiers immediately followed by digits or dots (e.g. x1 or x.constructor)
      if (end < source.length && ((source[end] >= '0' && source[end] <= '9') || source[end] === '.')) {
        return null
      }
      tokens.push({ kind: 'id', value: source.slice(i, end) })
      i = end
      continue
    }
    return null
  }
  return tokens.length ? tokens : null
}

class Parser {
  private pos = 0
  constructor(
    private readonly tokens: Token[],
    private readonly vars: Set<string>,
  ) {}

  parse(): MathNode | null {
    const node = this.parseAddSub(0)
    if (!node || this.pos !== this.tokens.length) return null
    return node
  }

  private peek(): Token | undefined {
    return this.tokens[this.pos]
  }

  private consume(): Token | undefined {
    return this.tokens[this.pos++]
  }

  private parseAddSub(depth: number): MathNode | null {
    if (depth > MAX_DEPTH) return null
    let left = this.parseMulDiv(depth)
    if (!left) return null
    while (true) {
      const tok = this.peek()
      if (tok?.kind === 'op' && (tok.value === '+' || tok.value === '-')) {
        this.consume()
        const right = this.parseMulDiv(depth)
        if (!right) return null
        left = { type: 'binary', op: tok.value, left, right }
      } else break
    }
    return left
  }

  private parseMulDiv(depth: number): MathNode | null {
    if (depth > MAX_DEPTH) return null
    let left = this.parseUnary(depth)
    if (!left) return null
    while (true) {
      const tok = this.peek()
      if (tok?.kind === 'op' && (tok.value === '*' || tok.value === '/')) {
        this.consume()
        const right = this.parseUnary(depth)
        if (!right) return null
        left = { type: 'binary', op: tok.value, left, right }
      } else break
    }
    return left
  }

  private parseUnary(depth: number): MathNode | null {
    if (depth > MAX_DEPTH) return null
    const tok = this.peek()
    if (tok?.kind === 'op' && (tok.value === '+' || tok.value === '-')) {
      this.consume()
      const arg = this.parseUnary(depth + 1)
      if (!arg) return null
      return { type: 'unary', op: tok.value, arg }
    }
    return this.parsePower(depth)
  }

  private parsePower(depth: number): MathNode | null {
    if (depth > MAX_DEPTH) return null
    const base = this.parsePrimary(depth)
    if (!base) return null
    const tok = this.peek()
    if (tok?.kind === 'op' && tok.value === '^') {
      this.consume()
      // Right-associative: 2^3^2 = 2^(3^2), and 2^-3 = 2^(-3)
      const exp = this.parseUnary(depth + 1)
      if (!exp) return null
      return { type: 'binary', op: '^', left: base, right: exp }
    }
    return base
  }

  private parsePrimary(depth: number): MathNode | null {
    if (depth > MAX_DEPTH) return null
    const tok = this.peek()
    if (!tok) return null
    if (tok.kind === 'num') {
      this.consume()
      return { type: 'num', value: tok.value }
    }
    if (tok.kind === 'lparen') {
      this.consume()
      const inner = this.parseAddSub(depth + 1)
      if (!inner || this.peek()?.kind !== 'rparen') return null
      this.consume()
      return inner
    }
    if (tok.kind === 'id') {
      this.consume()
      const name = tok.value
      if (Object.hasOwn(UNARY_FNS, name)) {
        if (this.peek()?.kind !== 'lparen') return null
        this.consume()
        const arg = this.parseAddSub(depth + 1)
        if (!arg || this.peek()?.kind !== 'rparen') return null
        this.consume()
        return { type: 'call1', name: name as UnaryFn, arg }
      }
      if (Object.hasOwn(BINARY_FNS, name)) {
        if (this.peek()?.kind !== 'lparen') return null
        this.consume()
        const a = this.parseAddSub(depth + 1)
        if (!a || this.peek()?.kind !== 'comma') return null
        this.consume()
        const b = this.parseAddSub(depth + 1)
        if (!b || this.peek()?.kind !== 'rparen') return null
        this.consume()
        return { type: 'call2', name: name as BinaryFn, a, b }
      }
      if (this.vars.has(name)) {
        return { type: 'var', name }
      }
      return null
    }
    return null
  }
}

function evalAst(node: MathNode, vars: Record<string, number>): number {
  switch (node.type) {
    case 'num':
      return node.value
    case 'var': {
      if (node.name === 'pi') return Math.PI
      if (node.name === 'e') return Math.E
      return Object.hasOwn(vars, node.name) ? vars[node.name] : NaN
    }
    case 'unary': {
      const v = evalAst(node.arg, vars)
      return node.op === '-' ? -v : v
    }
    case 'binary': {
      const l = evalAst(node.left, vars)
      const r = evalAst(node.right, vars)
      if (!Number.isFinite(l) || !Number.isFinite(r)) return NaN
      let res: number
      switch (node.op) {
        case '+':
          res = l + r
          break
        case '-':
          res = l - r
          break
        case '*':
          res = l * r
          break
        case '/':
          if (r === 0) return NaN
          res = l / r
          break
        case '^':
          res = Math.pow(l, r)
          break
      }
      return Number.isFinite(res) ? res : NaN
    }
    case 'call1': {
      const v = evalAst(node.arg, vars)
      if (!Number.isFinite(v)) return NaN
      const res = UNARY_FNS[node.name](v)
      return Number.isFinite(res) ? res : NaN
    }
    case 'call2': {
      const a = evalAst(node.a, vars)
      const b = evalAst(node.b, vars)
      if (!Number.isFinite(a) || !Number.isFinite(b)) return NaN
      const res = BINARY_FNS[node.name](a, b)
      return Number.isFinite(res) ? res : NaN
    }
  }
}

export type CompiledMath =
  | { ok: true; ast: MathNode; eval: (vars: Record<string, number>) => number }
  | { ok: false; error: string }

export function compileMath(source: string, extraVars: Iterable<string> = []): CompiledMath {
  const trimmed = source.trim()
  const tokens = tokenize(trimmed)
  if (!tokens) return { ok: false, error: 'Unsupported characters or expression syntax.' }
  const allowed = new Set<string>(['x', 'pi', 'e'])
  for (const name of extraVars) {
    if (/^[a-z]$/.test(name)) allowed.add(name)
  }
  const ast = new Parser(tokens, allowed).parse()
  if (!ast) return { ok: false, error: 'Could not parse math expression.' }
  return {
    ok: true,
    ast,
    eval: (vars) => {
      const v = evalAst(ast, vars)
      return Number.isFinite(v) ? v : NaN
    },
  }
}

export function evaluateMath(
  source: string,
  vars: Record<string, number> = {},
  extraVars?: Iterable<string>,
): number {
  const allowed = extraVars ?? Object.keys(vars)
  const compiled = compileMath(source, allowed)
  return compiled.ok ? compiled.eval(vars) : NaN
}
