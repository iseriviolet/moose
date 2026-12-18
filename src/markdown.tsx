import { Fragment, type ReactNode } from 'react'
import katex from 'katex'
import type { ChatCitation } from './contract'

export type MdBlock =
  | { type: 'heading'; level: number; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'ul'; items: string[] }
  | { type: 'ol'; items: string[] }
  | { type: 'quote'; text: string }
  | { type: 'code'; text: string }
  | { type: 'math'; text: string }

const KATEX_OPTIONS = {
  throwOnError: false,
  strict: 'ignore' as const,
  trust: false,
  maxSize: 10,
  maxExpand: 200,
}

export function renderLatex(tex: string, displayMode = false): string {
  const clean = tex.trim()
  if (!clean || clean.length > 8192) return ''
  try {
    return katex.renderToString(clean, { ...KATEX_OPTIONS, displayMode })
  } catch {
    return ''
  }
}

function isBlockStart(line: string): boolean {
  const trimmed = line.trim()
  return (
    line.trimStart().startsWith('```') ||
    /^\s{0,3}(#{1,4})\s+/.test(line) ||
    /^\s{0,3}>\s?/.test(line) ||
    /^\s*[-*+]\s+/.test(line) ||
    /^\s*\d+\.\s+/.test(line) ||
    trimmed.startsWith('$$') ||
    trimmed.startsWith('\\[')
  )
}

// Pure block parser with raw HTML disabled: every tag stays plain escaped text.
export function parseMarkdown(source: string): MdBlock[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n')
  const blocks: MdBlock[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]
    const trimmed = line.trim()
    if (!trimmed) {
      i++
      continue
    }
    if (line.trimStart().startsWith('```')) {
      i++
      const code: string[] = []
      while (i < lines.length && !lines[i].trimStart().startsWith('```')) {
        code.push(lines[i])
        i++
      }
      if (i < lines.length) i++
      blocks.push({ type: 'code', text: code.join('\n') })
      continue
    }
    if (trimmed.startsWith('$$')) {
      if (trimmed.length > 4 && trimmed.endsWith('$$') && trimmed.indexOf('$$', 2) === trimmed.length - 2) {
        const inner = trimmed.slice(2, -2).trim()
        if (inner) {
          blocks.push({ type: 'math', text: inner })
          i++
          continue
        }
      }
      if (trimmed === '$$' || !trimmed.slice(2).includes('$$')) {
        let end = i + 1
        while (end < lines.length && !lines[end].trim().endsWith('$$')) {
          end++
        }
        if (end < lines.length) {
          const body: string[] = []
          const firstRest = trimmed.slice(2).trim()
          if (firstRest) body.push(firstRest)
          for (let k = i + 1; k < end; k++) body.push(lines[k])
          const lastRest = lines[end].trim().slice(0, -2).trim()
          if (lastRest) body.push(lastRest)
          const tex = body.join('\n').trim()
          if (tex) {
            blocks.push({ type: 'math', text: tex })
            i = end + 1
            continue
          }
        }
      }
    }
    if (trimmed.startsWith('\\[')) {
      if (trimmed.length > 4 && trimmed.endsWith('\\]') && trimmed.indexOf('\\]', 2) === trimmed.length - 2) {
        const inner = trimmed.slice(2, -2).trim()
        if (inner) {
          blocks.push({ type: 'math', text: inner })
          i++
          continue
        }
      }
      if (trimmed === '\\[' || !trimmed.slice(2).includes('\\]')) {
        let end = i + 1
        while (end < lines.length && !lines[end].trim().endsWith('\\]')) {
          end++
        }
        if (end < lines.length) {
          const body: string[] = []
          const firstRest = trimmed.slice(2).trim()
          if (firstRest) body.push(firstRest)
          for (let k = i + 1; k < end; k++) body.push(lines[k])
          const lastRest = lines[end].trim().slice(0, -2).trim()
          if (lastRest) body.push(lastRest)
          const tex = body.join('\n').trim()
          if (tex) {
            blocks.push({ type: 'math', text: tex })
            i = end + 1
            continue
          }
        }
      }
    }
    const heading = line.match(/^\s{0,3}(#{1,4})\s+(.+)$/)
    if (heading) {
      blocks.push({ type: 'heading', level: heading[1].length, text: heading[2].trim() })
      i++
      continue
    }
    if (/^\s{0,3}>\s?/.test(line)) {
      const quote: string[] = []
      while (i < lines.length && /^\s{0,3}>\s?/.test(lines[i])) {
        quote.push(lines[i].replace(/^\s{0,3}>\s?/, ''))
        i++
      }
      blocks.push({ type: 'quote', text: quote.join(' ').trim() })
      continue
    }
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*+]\s+/, '').trim())
        i++
      }
      blocks.push({ type: 'ul', items })
      continue
    }
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, '').trim())
        i++
      }
      blocks.push({ type: 'ol', items })
      continue
    }
    const para: string[] = [trimmed]
    i++
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])) {
      para.push(lines[i].trim())
      i++
    }
    blocks.push({ type: 'paragraph', text: para.join(' ') })
  }
  return blocks
}

export type InlineToken =
  | { type: 'text'; value: string }
  | { type: 'code'; value: string }
  | { type: 'strong'; value: string }
  | { type: 'em'; value: string }
  | { type: 'cite'; index: number }
  | { type: 'math'; value: string; display?: boolean }

function isEscaped(text: string, idx: number): boolean {
  let backslashes = 0
  for (let k = idx - 1; k >= 0 && text[k] === '\\'; k--) backslashes++
  return backslashes % 2 === 1
}

function findInlineDollarClose(text: string, openIdx: number): number {
  const next = text[openIdx + 1]
  if (!next || /\s/.test(next) || next === '$') return -1
  for (let j = openIdx + 1; j < text.length; j++) {
    if (text[j] === '\n') return -1
    if (text[j] === '$' && !isEscaped(text, j)) {
      if (j === openIdx + 1) return -1
      const prev = text[j - 1]
      const after = text[j + 1]
      // Currency like "$0 vs $200" or "$5-$10" hits a space-preceded or digit-followed "$":
      // abort this opener rather than swallowing across currency amounts.
      if (/\s/.test(prev) || (after !== undefined && /[0-9]/.test(after))) return -1
      return j
    }
  }
  return -1
}

function findEmphasisClose(text: string, start: number, marker: '**' | '*'): number {
  let j = start
  while (j < text.length) {
    if (text[j] === '\n') return -1
    if (text[j] === '`') {
      const end = text.indexOf('`', j + 1)
      if (end !== -1 && !text.slice(j + 1, end).includes('\n')) {
        j = end + 1
        continue
      }
    }
    if (text[j] === '$' && !isEscaped(text, j)) {
      if (text[j + 1] === '$') {
        const end = text.indexOf('$$', j + 2)
        if (end !== -1) {
          j = end + 2
          continue
        }
      } else {
        const end = findInlineDollarClose(text, j)
        if (end !== -1) {
          j = end + 1
          continue
        }
      }
    }
    if (text[j] === '\\' && text[j + 1] === '(') {
      const end = text.indexOf('\\)', j + 2)
      if (end !== -1) {
        j = end + 2
        continue
      }
    }
    if (marker === '**') {
      if (text[j] === '*' && text[j + 1] === '*') return j
    } else if (text[j] === '*' && text[j + 1] !== '*') {
      return j
    }
    j++
  }
  return -1
}

function pushText(out: InlineToken[], value: string) {
  if (!value) return
  const prev = out.at(-1)
  if (prev && prev.type === 'text') prev.value += value
  else out.push({ type: 'text', value })
}

// Inline tokenizer: only [1]..[N] within citations.length become citation buttons.
// Raw HTML and arbitrary URLs remain literal text.
export function tokenizeInline(text: string, citationCount: number): InlineToken[] {
  const out: InlineToken[] = []
  let i = 0
  while (i < text.length) {
    const ch = text[i]

    // Inline code
    if (ch === '`') {
      const end = text.indexOf('`', i + 1)
      if (end > i + 1 && !text.slice(i + 1, end).includes('\n')) {
        out.push({ type: 'code', value: text.slice(i + 1, end) })
        i = end + 1
        continue
      }
    }

    // Inline display math $$...$$
    if (ch === '$' && text[i + 1] === '$' && !isEscaped(text, i)) {
      const end = text.indexOf('$$', i + 2)
      if (end > i + 2) {
        const inner = text.slice(i + 2, end).trim()
        if (inner) {
          out.push({ type: 'math', value: inner, display: true })
          i = end + 2
          continue
        }
      }
    }

    // Inline math $...$
    if (ch === '$' && !isEscaped(text, i)) {
      const end = findInlineDollarClose(text, i)
      if (end > i + 1) {
        out.push({ type: 'math', value: text.slice(i + 1, end), display: false })
        i = end + 1
        continue
      }
    }

    // Inline math \(...\) and display \[...\]
    if (ch === '\\' && text[i + 1] === '(') {
      const end = text.indexOf('\\)', i + 2)
      if (end > i + 2) {
        const inner = text.slice(i + 2, end).trim()
        if (inner) {
          out.push({ type: 'math', value: inner, display: false })
          i = end + 2
          continue
        }
      }
    }
    if (ch === '\\' && text[i + 1] === '[') {
      const end = text.indexOf('\\]', i + 2)
      if (end > i + 2) {
        const inner = text.slice(i + 2, end).trim()
        if (inner) {
          out.push({ type: 'math', value: inner, display: true })
          i = end + 2
          continue
        }
      }
    }

    // Strong **...**
    if (ch === '*' && text[i + 1] === '*') {
      const end = findEmphasisClose(text, i + 2, '**')
      if (end > i + 2) {
        out.push({ type: 'strong', value: text.slice(i + 2, end) })
        i = end + 2
        continue
      }
    }

    // Emphasis *...*
    if (ch === '*' && text[i + 1] !== '*') {
      const end = findEmphasisClose(text, i + 1, '*')
      if (end > i + 1) {
        out.push({ type: 'em', value: text.slice(i + 1, end) })
        i = end + 1
        continue
      }
    }

    // Citation chip [1]..[N]
    if (ch === '[') {
      const m = /^\[(\d{1,3})\]/.exec(text.slice(i))
      if (m) {
        const n = Number(m[1])
        if (n >= 1 && n <= citationCount) {
          out.push({ type: 'cite', index: n })
        } else {
          pushText(out, m[0])
        }
        i += m[0].length
        continue
      }
    }

    pushText(out, ch)
    i++
  }
  return out
}

function MathView({ tex, display = false }: { tex: string; display?: boolean }) {
  const html = renderLatex(tex, display)
  if (!html) return <code>{tex}</code>
  return display ? (
    <div className="math-block" dangerouslySetInnerHTML={{ __html: html }} />
  ) : (
    <span className="math-inline" dangerouslySetInnerHTML={{ __html: html }} />
  )
}

function renderInline(
  text: string,
  citations: ChatCitation[],
  onCite: (citation: ChatCitation) => void,
  depth = 0,
): ReactNode {
  return tokenizeInline(text, citations.length).map((tok, i) => {
    if (tok.type === 'code') return <code key={i}>{tok.value}</code>
    if (tok.type === 'math') return <MathView key={i} tex={tok.value} display={!!tok.display} />
    if (tok.type === 'strong') {
      return (
        <strong key={i}>
          {depth < 2 ? renderInline(tok.value, citations, onCite, depth + 1) : tok.value}
        </strong>
      )
    }
    if (tok.type === 'em') {
      return (
        <em key={i}>
          {depth < 2 ? renderInline(tok.value, citations, onCite, depth + 1) : tok.value}
        </em>
      )
    }
    if (tok.type === 'cite') {
      const c = citations[tok.index - 1]
      return (
        <button
          key={i}
          type="button"
          className="inline-cite"
          title={`${c.lectureTitle} · ${c.quote}`}
          onClick={() => onCite(c)}
        >
          [{tok.index}]
        </button>
      )
    }
    return <Fragment key={i}>{tok.value}</Fragment>
  })
}

export function SafeInlineMath({ text }: { text: string }) {
  return <>{renderInline(text, [], () => {})}</>
}

export function SafeMarkdown({
  content,
  citations,
  onCite,
}: {
  content: string
  citations: ChatCitation[]
  onCite: (citation: ChatCitation) => void
}) {
  const blocks = parseMarkdown(content)
  return (
    <div className="md-body">
      {blocks.map((block, idx) => {
        if (block.type === 'code') {
          return (
            <pre key={idx}>
              <code>{block.text}</code>
            </pre>
          )
        }
        if (block.type === 'math') {
          return <MathView key={idx} tex={block.text} display />
        }
        if (block.type === 'heading') {
          return block.level <= 2 ? (
            <h3 key={idx}>{renderInline(block.text, citations, onCite)}</h3>
          ) : (
            <h4 key={idx}>{renderInline(block.text, citations, onCite)}</h4>
          )
        }
        if (block.type === 'quote') {
          return <blockquote key={idx}>{renderInline(block.text, citations, onCite)}</blockquote>
        }
        if (block.type === 'ul') {
          return (
            <ul key={idx}>
              {block.items.map((item, j) => (
                <li key={j}>{renderInline(item, citations, onCite)}</li>
              ))}
            </ul>
          )
        }
        if (block.type === 'ol') {
          return (
            <ol key={idx}>
              {block.items.map((item, j) => (
                <li key={j}>{renderInline(item, citations, onCite)}</li>
              ))}
            </ol>
          )
        }
        return <p key={idx}>{renderInline(block.text, citations, onCite)}</p>
      })}
    </div>
  )
}
