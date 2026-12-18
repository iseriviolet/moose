import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from 'react'
import {
  ArrowDown,
  BarChart3,
  Box,
  ChartSpline,
  ChevronRight,
  GitBranch,
  Maximize2,
  MessageCircle,
  RotateCcw,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import type { ChatVisual } from './contract'
import { compileMath } from './mathEval'
import { IconButton, useStore } from './shared'

type ColorToken = 'moss' | 'peach' | 'wheat' | 'heather'
const COLOR_ORDER: ColorToken[] = ['moss', 'peach', 'wheat', 'heather']

function tokenColor(token?: string, fallbackIndex = 0): string {
  const key = (token as ColorToken) || COLOR_ORDER[fallbackIndex % COLOR_ORDER.length]
  switch (key) {
    case 'moss':
      return 'var(--moss-text)'
    case 'peach':
      return 'var(--accent-text)'
    case 'wheat':
      return 'var(--wheat-text)'
    case 'heather':
      return 'var(--heather-text)'
    default:
      return 'var(--moss-text)'
  }
}

export interface SliderSpec {
  name: string
  label?: string
  min: number
  max: number
  step: number
  value: number
}

export interface Plot2dCurve {
  expr: string
  label?: string
  color?: ColorToken
  dashed?: boolean
}

export interface Plot2dPoint {
  x: number
  y: number
  label?: string
  style?: 'open' | 'filled'
}

export interface Plot2dAsymptote {
  axis: 'x' | 'y'
  value: number
  label?: string
}

export interface Plot2dSpec {
  xRange: [number, number]
  yRange: [number, number]
  xLabel?: string
  yLabel?: string
  curves: Plot2dCurve[]
  points?: Plot2dPoint[]
  asymptotes?: Plot2dAsymptote[]
  sliders?: SliderSpec[]
}

export interface Plot3dSpec {
  expr: string
  xRange: [number, number]
  yRange: [number, number]
  xLabel?: string
  yLabel?: string
  zLabel?: string
  sliders?: SliderSpec[]
}

export interface ChartSpec {
  chartType: 'bar' | 'line' | 'scatter'
  xLabel?: string
  yLabel?: string
  series: {
    label: string
    color?: ColorToken
    points: { x: string | number; y: number }[]
  }[]
}

export interface MermaidGraph {
  direction: 'TD' | 'LR'
  nodes: { id: string; label: string }[]
  edges: { from: string; to: string; label?: string }[]
}

function fmtNum(n: number): string {
  if (!Number.isFinite(n)) return '—'
  const abs = Math.abs(n)
  if (abs === 0) return '0'
  const str = abs >= 1000 || abs < 0.001 ? n.toExponential(1) : Number(n.toFixed(2)).toString()
  return str.replace('-', '−')
}

function niceTicks(min: number, max: number, targetCount = 6): number[] {
  const span = max - min
  if (!Number.isFinite(span) || span <= 0) return []
  const raw = span / Math.max(2, targetCount)
  const pow10 = Math.pow(10, Math.floor(Math.log10(raw)))
  const norm = raw / pow10
  const step = (norm < 1.5 ? 1 : norm < 3.5 ? 2 : norm < 7.5 ? 5 : 10) * pow10
  const start = Math.ceil(min / step) * step
  const ticks: number[] = []
  for (let v = start; v <= max + step * 1e-6 && ticks.length < 24; v += step) {
    const clean = Math.abs(v) < step * 1e-9 ? 0 : Number(v.toPrecision(10))
    ticks.push(clean)
  }
  return ticks
}

export function parseMermaid(rawSpec: string): MermaidGraph | null {
  const trimmed = rawSpec.trim()
  if (!trimmed) return null
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as Partial<MermaidGraph>
      if ((parsed.direction === 'TD' || parsed.direction === 'LR') && Array.isArray(parsed.nodes)) {
        return {
          direction: parsed.direction,
          nodes: parsed.nodes.map((n) => ({ id: String(n.id), label: String(n.label) })),
          edges: Array.isArray(parsed.edges)
            ? parsed.edges.map((e) => ({
                from: String(e.from),
                to: String(e.to),
                ...(e.label ? { label: String(e.label) } : {}),
              }))
            : [],
        }
      }
    } catch {
      return null
    }
  }
  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  if (lines.length < 2) return null
  const head = /^(?:graph|flowchart)\s+(TD|LR)$/.exec(lines[0])
  if (!head) return null
  const direction = head[1] as 'TD' | 'LR'
  const nodeMap = new Map<string, string>()
  const edges: { from: string; to: string; label?: string }[] = []
  const nodeRe = /^([a-zA-Z][a-zA-Z0-9_]{0,31})(?:\[([^\]]{1,120})\])?$/
  for (let i = 1; i < lines.length; i++) {
    const parts = lines[i].split('-->')
    if (parts.length !== 2) return null
    const left = nodeRe.exec(parts[0].trim())
    const right = nodeRe.exec(parts[1].trim())
    if (!left || !right) return null
    const fromId = left[1]
    const toId = right[1]
    if (left[2] || !nodeMap.has(fromId)) nodeMap.set(fromId, (left[2] ?? nodeMap.get(fromId) ?? fromId).trim())
    if (right[2] || !nodeMap.has(toId)) nodeMap.set(toId, (right[2] ?? nodeMap.get(toId) ?? toId).trim())
    edges.push({ from: fromId, to: toId })
  }
  const nodes = [...nodeMap.entries()].map(([id, label]) => ({ id, label }))
  return nodes.length ? { direction, nodes, edges } : null
}

function LegacySquarePlot({ visual }: { visual: ChatVisual }) {
  const clipId = useId()
  const spec = JSON.parse(visual.spec) as { a: number; min: number; max: number; step: number }
  const [a, set] = useState<number>(spec.a)
  const x = (v: number) => 175 + 44 * v
  const y = (v: number) => 233 - 44 * v
  return (
    <div className="visual-body">
      <div className="visual-toolbar row between">
        <span className="fine">Interactive tangent</span>
        <IconButton label="Reset slope example" icon={RotateCcw} onClick={() => set(spec.a)} />
      </div>
      <svg
        className="plot"
        viewBox="0 0 350 290"
        role="img"
        aria-label={`Parabola with tangent at x equals ${a}, slope ${fmtNum(2 * a)}`}
      >
        <defs>
          <clipPath id={clipId}>
            <rect x="1" y="1" width="348" height="288" rx="6" />
          </clipPath>
        </defs>
        <g clipPath={`url(#${clipId})`}>
          {[-3, -2, -1, 0, 1, 2, 3].map((i) => (
            <g key={i}>
              <path className={i ? 'gridline' : 'axis'} d={`M${x(i)} 0V290`} />
              {i !== 0 && (
                <text x={x(i)} y={y(0) + 18} textAnchor="middle">
                  {fmtNum(i)}
                </text>
              )}
            </g>
          ))}
          {[-1, 0, 1, 2, 3, 4, 5].map((i) => (
            <g key={i}>
              <path className={i ? 'gridline' : 'axis'} d={`M0 ${y(i)}H350`} />
              <text x={x(0) - 10} y={y(i) + 5} textAnchor="end">
                {fmtNum(i)}
              </text>
            </g>
          ))}
          <text x="334" y="222">x</text>
          <text x="184" y="18">y</text>
          <path className="parabola" d={`M${x(-3)} ${y(9)}Q${x(0)} ${y(-9)} ${x(3)} ${y(9)}`} />
          <path className="tangent" d={`M${x(-4)} ${y(-8 * a - a * a)}L${x(4)} ${y(8 * a - a * a)}`} />
          <circle cx={x(a)} cy={y(a * a)} r="6.5" className="point" />
        </g>
      </svg>
      <div className="legend row wrap">
        <span className="green">━ &nbsp;y = x²</span>
        <span className="accent">╌ &nbsp;tangent</span>
      </div>
      <div className="row between formula">
        <span>a = {fmtNum(a)}</span>
        <output>Slope = {fmtNum(2 * a)}</output>
      </div>
      <input
        type="range"
        min={spec.min}
        max={spec.max}
        step={spec.step}
        value={a}
        aria-label="Tangent point"
        aria-valuetext={`x = ${a}, slope = ${2 * a}`}
        onChange={(e) => set(+e.target.value)}
        style={{ '--pct': ((a - spec.min) * 100) / (spec.max - spec.min) + '%' } as CSSProperties}
      />
      <p className="fine">
        {a === 0
          ? 'At the vertex, the tangent is horizontal.'
          : `The tangent ${a < 0 ? 'falls' : 'rises'} ${fmtNum(Math.abs(2 * a))} ${Math.abs(a) === 0.5 ? 'unit' : 'units'} for each unit to the right.`}
      </p>
    </div>
  )
}

function LegacyStepsChart({ items }: { items: string[] }) {
  return (
    <div className="steps">
      {items.map((text, i) => (
        <div key={i}>
          {i !== 0 && <ArrowDown />}
          <p>{text}</p>
        </div>
      ))}
    </div>
  )
}

function SliderControls({
  sliders,
  values,
  onChange,
}: {
  sliders: SliderSpec[]
  values: Record<string, number>
  onChange: (name: string, next: number) => void
}) {
  if (!sliders.length) return null
  return (
    <div className="visual-sliders">
      {sliders.map((s) => {
        const val = values[s.name] ?? s.value
        const pct = ((val - s.min) * 100) / Math.max(1e-9, s.max - s.min)
        return (
          <label key={s.name} className="visual-slider">
            <span className="row between">
              <span className="slider-name">{s.label || s.name}</span>
              <output>{fmtNum(val)}</output>
            </span>
            <input
              type="range"
              min={s.min}
              max={s.max}
              step={s.step}
              value={val}
              aria-label={s.label || s.name}
              onChange={(e) => onChange(s.name, Number(e.target.value))}
              style={{ '--pct': Math.max(0, Math.min(100, pct)) + '%' } as CSSProperties}
            />
          </label>
        )
      })}
    </div>
  )
}

function Plot2dView({ spec, expanded = false }: { spec: Plot2dSpec; expanded?: boolean }) {
  const clipId = useId()
  const initSliders = useMemo(
    () => Object.fromEntries((spec.sliders ?? []).map((s) => [s.name, s.value])),
    [spec.sliders],
  )
  const [sliderValues, setSliderValues] = useState<Record<string, number>>(initSliders)
  const [zoom, setZoom] = useState(1)
  const [hoverX, setHoverX] = useState<number | null>(null)

  useEffect(() => {
    setSliderValues(initSliders)
    setZoom(1)
    setHoverX(null)
  }, [spec])

  const W = expanded ? 720 : 420
  const H = expanded ? 460 : 300
  const pad = { top: 18, right: 20, bottom: 34, left: 44 }
  const pw = W - pad.left - pad.right
  const ph = H - pad.top - pad.bottom

  const cx = (spec.xRange[0] + spec.xRange[1]) / 2
  const cy = (spec.yRange[0] + spec.yRange[1]) / 2
  const xHalf = ((spec.xRange[1] - spec.xRange[0]) / 2) / zoom
  const yHalf = ((spec.yRange[1] - spec.yRange[0]) / 2) / zoom
  const xMin = cx - xHalf
  const xMax = cx + xHalf
  const yMin = cy - yHalf
  const yMax = cy + yHalf
  const xSpan = xMax - xMin
  const ySpan = yMax - yMin

  const sx = (v: number) => pad.left + ((v - xMin) / xSpan) * pw
  const sy = (v: number) => pad.top + ((yMax - v) / ySpan) * ph

  const sliderNames = useMemo(() => (spec.sliders ?? []).map((s) => s.name), [spec.sliders])
  const compiledCurves = useMemo(
    () =>
      spec.curves.map((curve, idx) => ({
        curve,
        idx,
        compiled: compileMath(curve.expr, sliderNames),
      })),
    [spec.curves, sliderNames],
  )

  const curvePaths = useMemo(() => {
    const samples = expanded ? 480 : 320
    const clipMargin = ySpan * 1.5
    const holeXs = (spec.points ?? []).filter((p) => p.style === 'open').map((p) => p.x)
    const asymXs = (spec.asymptotes ?? []).filter((a) => a.axis === 'x').map((a) => a.value)
    const breakXs = [...holeXs, ...asymXs]

    return compiledCurves.map(({ curve, idx, compiled }) => {
      if (!compiled.ok) return { curve, idx, d: '', evalFn: null as ((x: number) => number) | null }
      const evalFn = (x: number) => compiled.eval({ ...sliderValues, x })
      const parts: string[] = []
      let penDown = false
      let prevX = NaN
      let prevY = NaN

      for (let i = 0; i <= samples; i++) {
        const x = xMin + (xSpan * i) / samples
        const y = evalFn(x)
        const crossesBreak =
          penDown &&
          breakXs.some((bx) => (prevX < bx && x >= bx) || Math.abs(x - bx) < xSpan / (samples * 3))
        if (!Number.isFinite(y) || y < yMin - clipMargin || y > yMax + clipMargin) {
          penDown = false
          prevX = x
          prevY = NaN
          continue
        }
        // Break segment on steep vertical asymptote jumps or explicit holes/asymptotes
        if (penDown && (crossesBreak || (Number.isFinite(prevY) && Math.abs(y - prevY) > ySpan * 1.15))) {
          penDown = false
        }
        const px = sx(x).toFixed(2)
        const py = sy(y).toFixed(2)
        parts.push((penDown ? 'L' : 'M') + px + ' ' + py)
        penDown = true
        prevX = x
        prevY = y
      }
      return { curve, idx, d: parts.join(''), evalFn }
    })
  }, [compiledCurves, sliderValues, xMin, xMax, yMin, yMax, expanded, spec.points, spec.asymptotes])

  const xTicks = useMemo(() => niceTicks(xMin, xMax, expanded ? 8 : 6), [xMin, xMax, expanded])
  const yTicks = useMemo(() => niceTicks(yMin, yMax, expanded ? 7 : 5), [yMin, yMax, expanded])

  const hoverValues = useMemo(() => {
    if (hoverX === null) return null
    return curvePaths.map(({ curve, idx, evalFn }) => ({
      label: curve.label || curve.expr,
      color: tokenColor(curve.color, idx),
      y: evalFn ? evalFn(hoverX) : NaN,
    }))
  }, [hoverX, curvePaths])

  function onPointerMove(e: PointerEvent<SVGSVGElement>) {
    const rect = e.currentTarget.getBoundingClientRect()
    if (!rect.width) return
    const relX = ((e.clientX - rect.left) / rect.width) * W
    if (relX < pad.left || relX > W - pad.right) {
      setHoverX(null)
      return
    }
    setHoverX(xMin + ((relX - pad.left) / pw) * xSpan)
  }

  return (
    <div className="visual-body">
      <div className="visual-toolbar row between wrap">
        <span className="fine visual-readout">
          {hoverX !== null && hoverValues
            ? `x = ${fmtNum(hoverX)}` +
              (hoverValues[0] ? ` · y = ${fmtNum(hoverValues[0].y)}` : '')
            : 'Hover curve to inspect (x, y)'}
        </span>
        <div className="row visual-zoom">
          <IconButton label="Zoom in" icon={ZoomIn} onClick={() => setZoom((z) => Math.min(8, z * 1.4))} />
          <IconButton label="Zoom out" icon={ZoomOut} onClick={() => setZoom((z) => Math.max(0.25, z / 1.4))} />
          <IconButton
            label="Reset view"
            icon={RotateCcw}
            onClick={() => {
              setZoom(1)
              setSliderValues(initSliders)
              setHoverX(null)
            }}
          />
        </div>
      </div>
      <svg
        className="plot interactive-plot"
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`2D plot of ${spec.curves.map((c) => c.label || c.expr).join(', ')}`}
        onPointerMove={onPointerMove}
        onPointerLeave={() => setHoverX(null)}
      >
        <defs>
          <clipPath id={clipId}>
            <rect x={pad.left} y={pad.top} width={pw} height={ph} rx="4" />
          </clipPath>
        </defs>
        <rect
          x={pad.left}
          y={pad.top}
          width={pw}
          height={ph}
          rx="4"
          className="plot-frame"
        />
        {xTicks.map((v) => {
          const px = sx(v)
          return (
            <g key={'x-' + v}>
              <path className={v === 0 ? 'axis' : 'gridline'} d={`M${px} ${pad.top}V${pad.top + ph}`} />
              <text x={px} y={pad.top + ph + 16} textAnchor="middle" className="tick-label">
                {fmtNum(v)}
              </text>
            </g>
          )
        })}
        {yTicks.map((v) => {
          const py = sy(v)
          return (
            <g key={'y-' + v}>
              <path className={v === 0 ? 'axis' : 'gridline'} d={`M${pad.left} ${py}H${pad.left + pw}`} />
              <text x={pad.left - 8} y={py + 4} textAnchor="end" className="tick-label">
                {fmtNum(v)}
              </text>
            </g>
          )
        })}
        {spec.xLabel && (
          <text x={pad.left + pw} y={H - 4} textAnchor="end" className="axis-name">
            {spec.xLabel}
          </text>
        )}
        {spec.yLabel && (
          <text x={pad.left + 6} y={pad.top - 5} textAnchor="start" className="axis-name">
            {spec.yLabel}
          </text>
        )}
        <g clipPath={`url(#${clipId})`}>
          {(spec.asymptotes ?? []).map((a, i) => {
            if (a.axis === 'x') {
              const px = sx(a.value)
              return (
                <g key={'asym-' + i} className="asymptote">
                  <line x1={px} y1={pad.top} x2={px} y2={pad.top + ph} />
                  {a.label && (
                    <text x={px + 6} y={pad.top + 16} className="asym-label">
                      {a.label}
                    </text>
                  )}
                </g>
              )
            }
            const py = sy(a.value)
            return (
              <g key={'asym-' + i} className="asymptote">
                <line x1={pad.left} y1={py} x2={pad.left + pw} y2={py} />
                {a.label && (
                  <text x={pad.left + 8} y={py - 6} className="asym-label">
                    {a.label}
                  </text>
                )}
              </g>
            )
          })}
          {curvePaths.map(({ curve, idx, d }) =>
            d ? (
              <path
                key={idx}
                d={d}
                className="plot-curve"
                style={{
                  stroke: tokenColor(curve.color, idx),
                  strokeDasharray: curve.dashed ? '7 5' : undefined,
                }}
              />
            ) : null,
          )}
          {(spec.points ?? []).map((pt, i) => {
            const px = sx(pt.x)
            const py = sy(pt.y)
            const open = pt.style === 'open'
            return (
              <g key={'pt-' + i}>
                <circle
                  cx={px}
                  cy={py}
                  r={open ? 5.5 : 5}
                  className={open ? 'plot-point-open' : 'plot-point-filled'}
                />
                {pt.label && (
                  <text
                    x={px + (px > pad.left + pw * 0.72 ? -9 : 9)}
                    y={py - 8}
                    textAnchor={px > pad.left + pw * 0.72 ? 'end' : 'start'}
                    className="point-label"
                  >
                    {pt.label}
                  </text>
                )}
              </g>
            )
          })}
          {hoverX !== null && (
            <g className="crosshair">
              <line x1={sx(hoverX)} y1={pad.top} x2={sx(hoverX)} y2={pad.top + ph} />
              {hoverValues?.map(
                (hv, i) =>
                  Number.isFinite(hv.y) &&
                  hv.y >= yMin &&
                  hv.y <= yMax && (
                    <circle
                      key={i}
                      cx={sx(hoverX)}
                      cy={sy(hv.y)}
                      r="4.5"
                      style={{ fill: hv.color }}
                      className="crosshair-dot"
                    />
                  ),
              )}
            </g>
          )}
        </g>
      </svg>
      <div className="legend row wrap">
        {spec.curves.map((c, idx) => (
          <span key={idx} className="legend-item" style={{ color: tokenColor(c.color, idx) }}>
            {c.dashed ? '╌' : '━'} {c.label || c.expr}
          </span>
        ))}
        {(spec.points ?? []).some((p) => p.style === 'open') && (
          <span className="legend-item fine">○ hole</span>
        )}
      </div>
      <SliderControls
        sliders={spec.sliders ?? []}
        values={sliderValues}
        onChange={(name, next) => setSliderValues((prev) => ({ ...prev, [name]: next }))}
      />
    </div>
  )
}

function parseHexRgb(hex: string, fallback: [number, number, number]): [number, number, number] {
  const m = /^#([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex.trim())
  if (!m) return fallback
  return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)]
}

function mixRgb(a: [number, number, number], b: [number, number, number], t: number): string {
  const k = Math.max(0, Math.min(1, t))
  const r = Math.round(a[0] + (b[0] - a[0]) * k)
  const g = Math.round(a[1] + (b[1] - a[1]) * k)
  const bl = Math.round(a[2] + (b[2] - a[2]) * k)
  return `rgb(${r},${g},${bl})`
}

function Plot3dView({ spec, expanded = false }: { spec: Plot3dSpec; expanded?: boolean }) {
  const theme = useStore()?.db.settings.theme
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const initSliders = useMemo(
    () => Object.fromEntries((spec.sliders ?? []).map((s) => [s.name, s.value])),
    [spec.sliders],
  )
  const [sliderValues, setSliderValues] = useState<Record<string, number>>(initSliders)
  const [yaw, setYaw] = useState(0.68)
  const [pitch, setPitch] = useState(0.55)
  const [zoom, setZoom] = useState(1)
  const [zBounds, setZBounds] = useState<[number, number] | null>(null)
  const dragRef = useRef<{ x: number; y: number; yaw: number; pitch: number } | null>(null)

  useEffect(() => {
    setSliderValues(initSliders)
    setYaw(0.68)
    setPitch(0.55)
    setZoom(1)
  }, [spec])

  const sliderNames = useMemo(() => ['y', ...(spec.sliders ?? []).map((s) => s.name)], [spec.sliders])
  const compiled = useMemo(() => compileMath(spec.expr, sliderNames), [spec.expr, sliderNames])

  const width = expanded ? 720 : 420
  const height = expanded ? 450 : 300

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !compiled.ok) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const dpr = typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1
    canvas.width = width * dpr
    canvas.height = height * dpr
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

    const styles =
      typeof document !== 'undefined' ? getComputedStyle(document.documentElement) : null
    const bgHex = styles?.getPropertyValue('--background').trim() || '#282824'
    const fgHex = styles?.getPropertyValue('--foreground').trim() || '#ded8c8'
    const lineHex = styles?.getPropertyValue('--line').trim() || '#939685'
    const mossRgb = parseHexRgb(styles?.getPropertyValue('--moss-text') || '#a5ae8c', [165, 174, 140])
    const wheatRgb = parseHexRgb(styles?.getPropertyValue('--wheat-text') || '#d4bf8c', [212, 191, 140])
    const peachRgb = parseHexRgb(styles?.getPropertyValue('--accent-text') || '#d4a27f', [212, 162, 127])
    const borderHex = styles?.getPropertyValue('--border').trim() || '#484a40'

    ctx.fillStyle = bgHex
    ctx.fillRect(0, 0, width, height)

    const N = expanded ? 32 : 24
    const [xMin, xMax] = spec.xRange
    const [yMin, yMax] = spec.yRange
    const grid: (number | null)[][] = []
    let zMin = Infinity
    let zMax = -Infinity

    for (let i = 0; i <= N; i++) {
      const row: (number | null)[] = []
      const x = xMin + ((xMax - xMin) * i) / N
      for (let j = 0; j <= N; j++) {
        const y = yMin + ((yMax - yMin) * j) / N
        const z = compiled.eval({ ...sliderValues, x, y })
        if (Number.isFinite(z)) {
          row.push(z)
          if (z < zMin) zMin = z
          if (z > zMax) zMax = z
        } else {
          row.push(null)
        }
      }
      grid.push(row)
    }

    if (!Number.isFinite(zMin) || !Number.isFinite(zMax)) {
      setZBounds(null)
      ctx.fillStyle = fgHex
      ctx.font = '13px sans-serif'
      ctx.fillText('No finite surface values in this range.', 20, height / 2)
      return
    }
    if (Math.abs(zMax - zMin) < 1e-6) {
      zMin -= 1
      zMax += 1
    }
    setZBounds([zMin, zMax])

    const cosY = Math.cos(yaw)
    const sinY = Math.sin(yaw)
    const cosP = Math.cos(pitch)
    const sinP = Math.sin(pitch)
    const scale = Math.min(width, height) * 0.34 * zoom
    const cx = width / 2
    const cy = height / 2 + 12

    function project(nx: number, ny: number, nz: number) {
      // Rotate around Z (yaw), then tilt by pitch
      const rx = nx * cosY - ny * sinY
      const ry = nx * sinY + ny * cosY
      const py = ry * cosP - nz * sinP
      const pz = ry * sinP + nz * cosP
      const persp = 3.4 / (3.4 + py * 0.65)
      return {
        x: cx + rx * scale * persp,
        y: cy - pz * scale * persp,
        depth: py,
      }
    }

    // Draw reference box axes at base z = -1
    const origin = project(-1, -1, -1)
    const xEnd = project(1.12, -1, -1)
    const yEnd = project(-1, 1.12, -1)
    const zEnd = project(-1, -1, 1.15)
    ctx.strokeStyle = lineHex
    ctx.lineWidth = 1.2
    ctx.beginPath()
    ctx.moveTo(origin.x, origin.y)
    ctx.lineTo(xEnd.x, xEnd.y)
    ctx.moveTo(origin.x, origin.y)
    ctx.lineTo(yEnd.x, yEnd.y)
    ctx.moveTo(origin.x, origin.y)
    ctx.lineTo(zEnd.x, zEnd.y)
    ctx.stroke()

    ctx.fillStyle = fgHex
    ctx.font = '600 12px sans-serif'
    ctx.fillText(spec.xLabel || 'x', xEnd.x + 4, xEnd.y + 4)
    ctx.fillText(spec.yLabel || 'y', yEnd.x + 4, yEnd.y + 4)
    ctx.fillText(spec.zLabel || 'z', zEnd.x + 4, zEnd.y - 4)

    // Painter's algorithm sorted quads
    interface Quad {
      pts: { x: number; y: number }[]
      depth: number
      t: number
    }
    const quads: Quad[] = []
    for (let i = 0; i < N; i++) {
      for (let j = 0; j < N; j++) {
        const z00 = grid[i][j]
        const z10 = grid[i + 1][j]
        const z11 = grid[i + 1][j + 1]
        const z01 = grid[i][j + 1]
        if (z00 === null || z10 === null || z11 === null || z01 === null) continue
        const nx0 = -1 + (2 * i) / N
        const nx1 = -1 + (2 * (i + 1)) / N
        const ny0 = -1 + (2 * j) / N
        const ny1 = -1 + (2 * (j + 1)) / N
        const normZ = (z: number) => -1 + (2 * (z - zMin)) / (zMax - zMin)
        const p00 = project(nx0, ny0, normZ(z00))
        const p10 = project(nx1, ny0, normZ(z10))
        const p11 = project(nx1, ny1, normZ(z11))
        const p01 = project(nx0, ny1, normZ(z01))
        const avgZ = (z00 + z10 + z11 + z01) / 4
        const t = (avgZ - zMin) / (zMax - zMin)
        quads.push({
          pts: [p00, p10, p11, p01],
          depth: (p00.depth + p10.depth + p11.depth + p01.depth) / 4,
          t,
        })
      }
    }
    quads.sort((a, b) => b.depth - a.depth)

    ctx.strokeStyle = borderHex
    ctx.lineWidth = 0.65
    for (const q of quads) {
      const fill = q.t < 0.5 ? mixRgb(mossRgb, wheatRgb, q.t * 2) : mixRgb(wheatRgb, peachRgb, (q.t - 0.5) * 2)
      ctx.fillStyle = fill
      ctx.beginPath()
      ctx.moveTo(q.pts[0].x, q.pts[0].y)
      ctx.lineTo(q.pts[1].x, q.pts[1].y)
      ctx.lineTo(q.pts[2].x, q.pts[2].y)
      ctx.lineTo(q.pts[3].x, q.pts[3].y)
      ctx.closePath()
      ctx.fill()
      ctx.stroke()
    }
  }, [compiled, spec, sliderValues, yaw, pitch, zoom, width, height, expanded, theme])

  function onPointerDown(e: PointerEvent<HTMLCanvasElement>) {
    e.currentTarget.setPointerCapture(e.pointerId)
    dragRef.current = { x: e.clientX, y: e.clientY, yaw, pitch }
  }
  function onPointerMove(e: PointerEvent<HTMLCanvasElement>) {
    if (!dragRef.current) return
    const dx = e.clientX - dragRef.current.x
    const dy = e.clientY - dragRef.current.y
    setYaw(dragRef.current.yaw + dx * 0.01)
    setPitch(Math.max(-1.3, Math.min(1.3, dragRef.current.pitch + dy * 0.01)))
  }
  function onPointerUp(e: PointerEvent<HTMLCanvasElement>) {
    if (dragRef.current) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId)
      } catch {
        // Ignore if capture already released.
      }
      dragRef.current = null
    }
  }

  return (
    <div className="visual-body">
      <div className="visual-toolbar row between wrap">
        <span className="fine">
          Drag to rotate{zBounds ? ` · z ∈ [${fmtNum(zBounds[0])}, ${fmtNum(zBounds[1])}]` : ''}
        </span>
        <div className="row visual-zoom">
          <IconButton label="Zoom in" icon={ZoomIn} onClick={() => setZoom((z) => Math.min(2.6, z * 1.25))} />
          <IconButton label="Zoom out" icon={ZoomOut} onClick={() => setZoom((z) => Math.max(0.5, z / 1.25))} />
          <IconButton
            label="Reset 3D view"
            icon={RotateCcw}
            onClick={() => {
              setYaw(0.68)
              setPitch(0.55)
              setZoom(1)
              setSliderValues(initSliders)
            }}
          />
        </div>
      </div>
      <canvas
        ref={canvasRef}
        className="plot plot-3d"
        width={width}
        height={height}
        role="img"
        aria-label={`3D surface plot of z = ${spec.expr}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      />
      <div className="legend row wrap">
        <span className="fine">z = {spec.expr}</span>
        <span className="fine green">low</span>
        <span className="surface-ramp" aria-hidden="true" />
        <span className="fine accent">high</span>
      </div>
      <SliderControls
        sliders={spec.sliders ?? []}
        values={sliderValues}
        onChange={(name, next) => setSliderValues((prev) => ({ ...prev, [name]: next }))}
      />
    </div>
  )
}

function ChartView({ spec, expanded = false }: { spec: ChartSpec; expanded?: boolean }) {
  const [hovered, setHovered] = useState<{ series: string; x: string | number; y: number } | null>(null)
  const W = expanded ? 720 : 420
  const H = expanded ? 430 : 285
  const pad = { top: 20, right: 20, bottom: 42, left: 48 }
  const pw = W - pad.left - pad.right
  const ph = H - pad.top - pad.bottom

  const allPoints = spec.series.flatMap((s) => s.points)
  const numericX =
    spec.chartType !== 'bar' && allPoints.every((p) => typeof p.x === 'number' && Number.isFinite(p.x))
  const categories = numericX ? [] : [...new Set(allPoints.map((p) => String(p.x)))]

  const ys = allPoints.map((p) => p.y)
  let yMin = Math.min(...ys)
  let yMax = Math.max(...ys)
  if (spec.chartType === 'bar') {
    yMin = Math.min(0, yMin)
    yMax = Math.max(0, yMax)
  }
  if (Math.abs(yMax - yMin) < 1e-6) {
    yMin -= 1
    yMax += 1
  } else {
    const padY = (yMax - yMin) * 0.08
    if (spec.chartType !== 'bar' || yMin < 0) yMin -= padY
    yMax += padY
  }

  let xMin = 0
  let xMax = 1
  if (numericX) {
    const xs = allPoints.map((p) => Number(p.x))
    xMin = Math.min(...xs)
    xMax = Math.max(...xs)
    if (Math.abs(xMax - xMin) < 1e-6) {
      xMin -= 1
      xMax += 1
    }
  }

  const sy = (v: number) => pad.top + ((yMax - v) / (yMax - yMin)) * ph
  const sxNum = (v: number) => pad.left + ((v - xMin) / (xMax - xMin)) * pw
  const sxCat = (idx: number) =>
    categories.length <= 1
      ? pad.left + pw / 2
      : pad.left + ((idx + 0.5) / categories.length) * pw

  const yTicks = niceTicks(yMin, yMax, 5)
  const xNumTicks = numericX ? niceTicks(xMin, xMax, 5) : []

  return (
    <div className="visual-body">
      <div className="visual-toolbar row between">
        <span className="fine visual-readout">
          {hovered ? `${hovered.series}: (${hovered.x}, ${fmtNum(hovered.y)})` : 'Hover a point or bar for values'}
        </span>
      </div>
      <svg
        className="plot"
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`${spec.chartType} chart with ${spec.series.length} series`}
        onPointerLeave={() => setHovered(null)}
      >
        <rect x={pad.left} y={pad.top} width={pw} height={ph} rx="4" className="plot-frame" />
        {yTicks.map((v) => {
          const py = sy(v)
          return (
            <g key={'cy-' + v}>
              <path className={v === 0 ? 'axis' : 'gridline'} d={`M${pad.left} ${py}H${pad.left + pw}`} />
              <text x={pad.left - 8} y={py + 4} textAnchor="end" className="tick-label">
                {fmtNum(v)}
              </text>
            </g>
          )
        })}
        {numericX
          ? xNumTicks.map((v) => (
              <g key={'cx-' + v}>
                <path className="gridline" d={`M${sxNum(v)} ${pad.top}V${pad.top + ph}`} />
                <text x={sxNum(v)} y={pad.top + ph + 16} textAnchor="middle" className="tick-label">
                  {fmtNum(v)}
                </text>
              </g>
            ))
          : categories.map((cat, idx) => {
              const step = Math.max(1, Math.ceil(categories.length / (expanded ? 12 : 6)))
              if (idx % step !== 0 && idx !== categories.length - 1) return null
              return (
                <text
                  key={'cat-' + idx}
                  x={sxCat(idx)}
                  y={pad.top + ph + 17}
                  textAnchor="middle"
                  className="tick-label"
                >
                  {cat.length > 10 ? cat.slice(0, 9) + '…' : cat}
                </text>
              )
            })}
        {spec.xLabel && (
          <text x={pad.left + pw} y={H - 5} textAnchor="end" className="axis-name">
            {spec.xLabel}
          </text>
        )}
        {spec.yLabel && (
          <text x={pad.left + 6} y={pad.top - 6} textAnchor="start" className="axis-name">
            {spec.yLabel}
          </text>
        )}

        {spec.chartType === 'bar' &&
          (() => {
            const groupW = pw / Math.max(1, categories.length)
            const barArea = groupW * 0.72
            const barW = Math.max(4, barArea / Math.max(1, spec.series.length) - 2)
            const base = sy(Math.max(yMin, Math.min(yMax, 0)))
            return spec.series.map((s, si) =>
              s.points.map((p, pi) => {
                const ci = categories.indexOf(String(p.x))
                if (ci < 0) return null
                const bx =
                  pad.left + ci * groupW + (groupW - barArea) / 2 + si * (barArea / spec.series.length)
                const yVal = sy(p.y)
                const top = Math.min(base, yVal)
                const h = Math.max(2, Math.abs(base - yVal))
                return (
                  <rect
                    key={`${si}-${pi}`}
                    x={bx}
                    y={top}
                    width={barW}
                    height={h}
                    rx="3"
                    style={{ fill: tokenColor(s.color, si) }}
                    className="chart-bar"
                    onPointerEnter={() => setHovered({ series: s.label, x: p.x, y: p.y })}
                  >
                    <title>{`${s.label} · ${p.x}: ${fmtNum(p.y)}`}</title>
                  </rect>
                )
              }),
            )
          })()}

        {spec.chartType !== 'bar' &&
          spec.series.map((s, si) => {
            const color = tokenColor(s.color, si)
            const coords = s.points.map((p) => ({
              p,
              px: numericX ? sxNum(Number(p.x)) : sxCat(categories.indexOf(String(p.x))),
              py: sy(p.y),
            }))
            const pathD =
              spec.chartType === 'line'
                ? coords.map((c, i) => `${i === 0 ? 'M' : 'L'}${c.px.toFixed(1)} ${c.py.toFixed(1)}`).join('')
                : ''
            return (
              <g key={si}>
                {pathD && <path d={pathD} className="plot-curve" style={{ stroke: color }} />}
                {coords.map((c, pi) => (
                  <circle
                    key={pi}
                    cx={c.px}
                    cy={c.py}
                    r={spec.chartType === 'scatter' ? 5 : 4}
                    style={{ fill: color }}
                    className="chart-dot"
                    onPointerEnter={() => setHovered({ series: s.label, x: c.p.x, y: c.p.y })}
                  >
                    <title>{`${s.label} · (${c.p.x}, ${fmtNum(c.p.y)})`}</title>
                  </circle>
                ))}
              </g>
            )
          })}
      </svg>
      <div className="legend row wrap">
        {spec.series.map((s, si) => (
          <span key={si} className="legend-item" style={{ color: tokenColor(s.color, si) }}>
            ● {s.label}
          </span>
        ))}
      </div>
    </div>
  )
}

function wrapLabel(text: string, maxChars = 18): string[] {
  const words = text.split(/\s+/).filter(Boolean)
  const lines: string[] = []
  let current = ''
  for (const w of words) {
    if (!current) current = w
    else if (current.length + 1 + w.length <= maxChars) current += ' ' + w
    else {
      lines.push(current)
      current = w
    }
  }
  if (current) lines.push(current)
  return lines.slice(0, 3)
}

function MermaidView({ graph, expanded = false }: { graph: MermaidGraph; expanded?: boolean }) {
  const arrowId = useId()
  const layout = useMemo(() => {
    const ids = graph.nodes.map((n) => n.id)
    const inDeg = new Map<string, number>(ids.map((id) => [id, 0]))
    const adj = new Map<string, string[]>(ids.map((id) => [id, []]))
    for (const e of graph.edges) {
      if (adj.has(e.from) && inDeg.has(e.to)) {
        adj.get(e.from)!.push(e.to)
        inDeg.set(e.to, (inDeg.get(e.to) ?? 0) + 1)
      }
    }
    const layer = new Map<string, number>()
    const queue = ids.filter((id) => (inDeg.get(id) ?? 0) === 0)
    if (!queue.length && ids.length) queue.push(ids[0])
    for (const q of queue) layer.set(q, 0)
    const visited = new Set<string>(queue)
    let head = 0
    while (head < queue.length) {
      const u = queue[head++]
      const lu = layer.get(u) ?? 0
      for (const v of adj.get(u) ?? []) {
        if (!visited.has(v)) {
          visited.add(v)
          layer.set(v, lu + 1)
          queue.push(v)
        } else {
          const prev = layer.get(v) ?? 0
          if (lu + 1 > prev && lu + 1 <= ids.length) layer.set(v, lu + 1)
        }
      }
    }
    for (const id of ids) {
      if (!layer.has(id)) layer.set(id, 0)
    }

    const groups = new Map<number, typeof graph.nodes>()
    for (const node of graph.nodes) {
      const l = layer.get(node.id) ?? 0
      if (!groups.has(l)) groups.set(l, [])
      groups.get(l)!.push(node)
    }
    const layerKeys = [...groups.keys()].sort((a, b) => a - b)

    const boxW = expanded ? 168 : 144
    const boxH = 54
    const gapMain = expanded ? 62 : 52
    const gapCross = expanded ? 30 : 22
    const pad = 24
    const isLR = graph.direction === 'LR'

    const maxPerLayer = Math.max(1, ...layerKeys.map((k) => groups.get(k)!.length))
    const totalCross = maxPerLayer * (isLR ? boxH : boxW) + (maxPerLayer - 1) * gapCross
    const totalMain = layerKeys.length * (isLR ? boxW : boxH) + Math.max(0, layerKeys.length - 1) * gapMain

    const pos = new Map<string, { x: number; y: number; w: number; h: number; lines: string[] }>()
    layerKeys.forEach((lk, li) => {
      const items = groups.get(lk)!
      const spanCross = items.length * (isLR ? boxH : boxW) + (items.length - 1) * gapCross
      const offsetCross = (totalCross - spanCross) / 2
      items.forEach((node, idx) => {
        const mainPos = pad + li * ((isLR ? boxW : boxH) + gapMain)
        const crossPos = pad + offsetCross + idx * ((isLR ? boxH : boxW) + gapCross)
        pos.set(node.id, {
          x: isLR ? mainPos : crossPos,
          y: isLR ? crossPos : mainPos,
          w: boxW,
          h: boxH,
          lines: wrapLabel(node.label, expanded ? 20 : 17),
        })
      })
    })

    const width = Math.max(300, (isLR ? totalMain : totalCross) + pad * 2)
    const height = Math.max(200, (isLR ? totalCross : totalMain) + pad * 2)
    return { pos, width, height, isLR }
  }, [graph, expanded])

  return (
    <div className="visual-body">
      <svg
        className="plot mermaid-plot"
        viewBox={`0 0 ${layout.width} ${layout.height}`}
        role="img"
        aria-label={`Flowchart with ${graph.nodes.length} nodes and ${graph.edges.length} connections`}
      >
        <defs>
          <marker
            id={arrowId}
            viewBox="0 0 10 10"
            refX="9"
            refY="5"
            markerWidth="7"
            markerHeight="7"
            orient="auto-start-reverse"
          >
            <path d="M0 1L10 5L0 9Z" className="mermaid-arrow" />
          </marker>
        </defs>
        {graph.edges.map((e, i) => {
          const from = layout.pos.get(e.from)
          const to = layout.pos.get(e.to)
          if (!from || !to) return null
          const x1 = layout.isLR ? from.x + from.w : from.x + from.w / 2
          const y1 = layout.isLR ? from.y + from.h / 2 : from.y + from.h
          const x2 = layout.isLR ? to.x : to.x + to.w / 2
          const y2 = layout.isLR ? to.y + to.h / 2 : to.y
          const mx = (x1 + x2) / 2
          const my = (y1 + y2) / 2
          const d = layout.isLR
            ? `M${x1} ${y1} C${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`
            : `M${x1} ${y1} C${x1} ${my}, ${x2} ${my}, ${x2} ${y2}`
          return (
            <g key={'edge-' + i}>
              <path d={d} className="mermaid-edge" markerEnd={`url(#${arrowId})`} />
              {e.label && (
                <g className="mermaid-edge-label">
                  <rect x={mx - Math.min(72, e.label.length * 4 + 10)} y={my - 10} width={Math.min(144, e.label.length * 8 + 20)} height="20" rx="6" />
                  <text x={mx} y={my + 4} textAnchor="middle">
                    {e.label}
                  </text>
                </g>
              )}
            </g>
          )
        })}
        {graph.nodes.map((node) => {
          const box = layout.pos.get(node.id)
          if (!box) return null
          const lineHeight = 14
          const startY = box.y + box.h / 2 - ((box.lines.length - 1) * lineHeight) / 2 + 4
          return (
            <g key={node.id} className="mermaid-node">
              <rect x={box.x} y={box.y} width={box.w} height={box.h} rx="10" />
              {box.lines.map((line, li) => (
                <text key={li} x={box.x + box.w / 2} y={startY + li * lineHeight} textAnchor="middle">
                  {line}
                </text>
              ))}
            </g>
          )
        })}
      </svg>
    </div>
  )
}

export function VisualBody({ visual, expanded = false }: { visual: ChatVisual; expanded?: boolean }) {
  // Plot views reset their controls when the spec changes. Re-rendering the
  // surrounding chat or tucking the panel away must leave that object stable.
  const parsed = useMemo(() => {
    if (visual.kind === 'mermaid') return null
    try {
      return JSON.parse(visual.spec) as Record<string, unknown>
    } catch {
      return null
    }
  }, [visual.kind, visual.spec])
  if (visual.kind === 'mermaid') {
    const graph = parseMermaid(visual.spec)
    if (!graph) return <p className="fine">This diagram could not be rendered.</p>
    return <MermaidView graph={graph} expanded={expanded} />
  }
  if (!parsed) return <p className="fine">This visual could not be read.</p>
  if (visual.kind === 'plot2d') {
    if (parsed.curve === 'square') return <LegacySquarePlot visual={visual} />
    return <Plot2dView spec={parsed as unknown as Plot2dSpec} expanded={expanded} />
  }
  if (visual.kind === 'plot3d') {
    return <Plot3dView spec={parsed as unknown as Plot3dSpec} expanded={expanded} />
  }
  if (visual.kind === 'chart') {
    if (parsed.type === 'steps' && Array.isArray(parsed.items)) {
      return <LegacyStepsChart items={parsed.items.map(String)} />
    }
    return <ChartView spec={parsed as unknown as ChartSpec} expanded={expanded} />
  }
  return <p className="fine">Unsupported visual format.</p>
}

export function visualIcon(kind: ChatVisual['kind']) {
  if (kind === 'plot3d') return Box
  if (kind === 'chart') return BarChart3
  if (kind === 'mermaid') return GitBranch
  return ChartSpline
}

function ExpandedVisualDialog({ visual, onClose }: { visual: ChatVisual; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el || typeof el.showModal !== 'function') return
    if (!el.open) el.showModal()
    return () => {
      if (el.open) el.close()
    }
  }, [])

  return (
    <dialog
      ref={ref}
      className="visual-modal"
      aria-label={visual.title}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="sheet">
        <div className="sheet-head row between">
          <h2>{visual.title}</h2>
          <IconButton icon={X} label="Close expanded visual" onClick={onClose} />
        </div>
        <VisualBody visual={visual} expanded />
      </div>
    </dialog>
  )
}

function clampVisualIndex(index: number, length: number): number {
  if (length <= 0) return 0
  return Math.max(0, Math.min(index, length - 1))
}

export function visualItemKey(
  scopeKey: string,
  visual: Pick<ChatVisual, 'id'>,
  index: number,
  customKey?: string,
): string {
  return customKey || `${scopeKey}:${index}:${visual.id}`
}

export function VisualStudio({
  visuals,
  heading = 'Visual studio',
  collapsed = false,
  onToggle,
  compact = false,
  scopeKey = '',
  itemKeys,
  selectedIndex,
  initialIndex = 0,
  onSelectIndex,
}: {
  visuals: ChatVisual[]
  heading?: string
  collapsed?: boolean
  onToggle?: () => void
  compact?: boolean
  scopeKey?: string
  itemKeys?: string[]
  selectedIndex?: number
  initialIndex?: number
  onSelectIndex?: (index: number) => void
}) {
  const contentId = useId()
  const toggleLabel = collapsed ? 'Show visual studio' : 'Collapse visual studio'
  const isControlled = typeof selectedIndex === 'number' && typeof onSelectIndex === 'function'
  const [internalIndex, setInternalIndex] = useState(() =>
    clampVisualIndex(selectedIndex ?? initialIndex, visuals.length),
  )
  const [expanded, setExpanded] = useState(false)

  const keys = visuals.map((v, i) => visualItemKey(scopeKey, v, i, itemKeys?.[i]))
  const listSignature = `${scopeKey}::${keys.join('|')}`
  const activeIndex = clampVisualIndex(isControlled ? selectedIndex : internalIndex, visuals.length)
  const active = visuals[activeIndex]
  const activeKey = keys[activeIndex]

  useEffect(() => {
    if (!isControlled) {
      setInternalIndex(clampVisualIndex(selectedIndex ?? initialIndex, visuals.length))
    }
    setExpanded(false)
  }, [listSignature])

  useEffect(() => {
    if (typeof selectedIndex === 'number' && !isControlled) {
      setInternalIndex(clampVisualIndex(selectedIndex, visuals.length))
    }
  }, [selectedIndex, visuals.length, isControlled])

  function selectTab(next: number) {
    const clamped = clampVisualIndex(next, visuals.length)
    if (onSelectIndex) onSelectIndex(clamped)
    if (!isControlled) setInternalIndex(clamped)
  }

  if (!active) return null

  return (
    <section className={'graph visual-studio' + (compact ? ' compact' : '')} aria-label={heading}>
      <div className="row between visual-head">
        {onToggle ? (
          <button
            type="button"
            className="caps row studio-toggle"
            aria-expanded={!collapsed}
            aria-controls={contentId}
            aria-label={toggleLabel}
            title={toggleLabel}
            onClick={onToggle}
          >
            <ChartSpline aria-hidden="true" />
            <span>{heading}</span>
            <ChevronRight aria-hidden="true" />
          </button>
        ) : (
          <span className="caps row">
            <ChartSpline aria-hidden="true" />
            {heading}
          </span>
        )}
        {!collapsed && <IconButton label="Expand visual" icon={Maximize2} onClick={() => setExpanded(true)} />}
      </div>
      <div className="studio-content" id={contentId} hidden={collapsed}>
        {visuals.length > 1 && (
          <div className="visual-tabs row wrap" role="tablist" aria-label="Visuals">
            {visuals.map((v, i) => {
              const Icon = visualIcon(v.kind)
              return (
                <button
                  key={keys[i]}
                  type="button"
                  role="tab"
                  aria-selected={i === activeIndex}
                  className="visual-tab row"
                  onClick={() => selectTab(i)}
                >
                  <Icon aria-hidden="true" />
                  <span>{v.title}</span>
                </button>
              )
            })}
          </div>
        )}
        <h3>{active.title}</h3>
        <VisualBody key={`body:${activeKey}`} visual={active} />
      </div>
      {expanded && (
        <ExpandedVisualDialog key={`dialog:${activeKey}`} visual={active} onClose={() => setExpanded(false)} />
      )}
    </section>
  )
}

export function QuickPlot({
  onAskTutor,
  canAskTutor,
}: {
  onAskTutor: () => void
  canAskTutor: boolean
}) {
  const [dim, setDim] = useState<'2d' | '3d'>('2d')
  const [expr, setExpr] = useState('(x^2 - 1)/(x - 1)')
  const [expanded, setExpanded] = useState(false)

  const compiled = useMemo(
    () => compileMath(expr, dim === '3d' ? ['y'] : []),
    [expr, dim],
  )

  const visual = useMemo<ChatVisual | null>(() => {
    if (!compiled.ok) return null
    if (dim === '3d') {
      return {
        id: 'quick-3d',
        kind: 'plot3d',
        title: `z = ${expr.trim()}`,
        spec: JSON.stringify({
          expr: expr.trim(),
          xRange: [-3, 3],
          yRange: [-3, 3],
          xLabel: 'x',
          yLabel: 'y',
          zLabel: 'z',
        }),
      }
    }
    return {
      id: 'quick-2d',
      kind: 'plot2d',
      title: `f(x) = ${expr.trim()}`,
      spec: JSON.stringify({
        xRange: [-5, 5],
        yRange: [-5, 5],
        xLabel: 'x',
        yLabel: 'y',
        curves: [{ expr: expr.trim(), label: 'f(x)', color: 'moss' }],
      }),
    }
  }, [compiled.ok, dim, expr])

  return (
    <div className="quick-plot">
      <div className="row between quick-plot-head">
        <div className="row quick-dim" role="group" aria-label="Quick plot dimension">
          <button
            type="button"
            className="visual-tab"
            aria-pressed={dim === '2d'}
            onClick={() => {
              setDim('2d')
              if (expr.includes('y')) setExpr('(x^2 - 1)/(x - 1)')
            }}
          >
            2D f(x)
          </button>
          <button
            type="button"
            className="visual-tab"
            aria-pressed={dim === '3d'}
            onClick={() => {
              setDim('3d')
              if (!expr.includes('y')) setExpr('sin(x)*cos(y)')
            }}
          >
            3D f(x, y)
          </button>
        </div>
        {visual && (
          <IconButton label="Expand quick plot" icon={Maximize2} onClick={() => setExpanded(true)} />
        )}
      </div>
      <label className="quick-plot-input">
        <span className="fine">{dim === '3d' ? 'z = f(x, y)' : 'y = f(x)'}</span>
        <input
          value={expr}
          spellCheck={false}
          maxLength={200}
          placeholder={dim === '3d' ? 'sin(x)*cos(y)' : '(x^2 - 1)/(x - 1)'}
          onChange={(e) => setExpr(e.target.value)}
        />
      </label>
      {!compiled.ok ? (
        <p className="fine error" role="status">
          {compiled.error}
        </p>
      ) : (
        visual && <VisualBody key={`quick-body:${visual.id}`} visual={visual} />
      )}
      <button type="button" className="secondary quick-tutor-btn" onClick={onAskTutor} disabled={!canAskTutor}>
        <MessageCircle />
        Ask tutor to graph this lecture
      </button>
      {expanded && visual && (
        <ExpandedVisualDialog key={`quick-dialog:${visual.id}`} visual={visual} onClose={() => setExpanded(false)} />
      )}
    </div>
  )
}
