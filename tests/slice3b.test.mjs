import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { build } from 'esbuild'

const { outputFiles } = await build({
  stdin: {
    contents: [
      "export * from './src/mathEval'",
      "export * from './src/markdown'",
      "export * from './src/visuals'",
      "export { CitationDisclosure, ThoughtDisclosure, Response, Tutor } from './src/Tutor'",
      "export { Reader, isVideoLecture, youtubeVideoId, youtubeEmbedUrl, lectureVisualsFor, lectureVisualEntriesFor, shouldFollowActiveLine } from './src/Reader'",
      "export { Timetable } from './src/Timetable'",
      "export { ImportModes } from './src/ImportSheet'",
      "export { Context } from './src/shared'",
      "export { seed, uid, iso } from './src/model'",
      "export { appendAnswer, saveLectureVisuals } from './src/desktop'",
      "export { createElement } from 'react'",
      "export { renderToStaticMarkup } from 'react-dom/server'",
    ].join('\n'),
    resolveDir: process.cwd(),
  },
  banner: {
    js:
      "import {createRequire} from 'node:module';const require=createRequire(" +
      JSON.stringify(import.meta.url) +
      ');',
  },
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"', __AUDIO__: '{}' },
})
const m = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64')
)

function renderInStore(Component, db, props = {}, store = {}) {
  const value = {
    db,
    change: () => {},
    current: () => db,
    saveStatus: 'Saved locally',
    locked: false,
    revision: 0,
    generation: { current: 0 },
    issue: '',
    fail: () => {},
    restore: async () => {},
    deleteLecture: async () => {},
    hasCode: { current: false },
    keys: { deepgram: true, openrouter: true, google: false, openai: false, anthropic: false, groq: false, persistent: true },
    keyError: '',
    keyBusy: null,
    checkKeys: () => {},
    updateKeys: async () => ({ deepgram: true, openrouter: true, google: false, openai: false, anthropic: false, groq: false, persistent: true }),
    now: new Date(),
    page: { view: 'tutor', id: '', at: 0, key: '' },
    modal: null,
    open: () => {},
    toast: () => {},
    chosen: '',
    choose: () => {},
    capture: {
      reports: {},
      ready: true,
      recovery: false,
      recordError: '',
      command: '',
      draft: '',
      orphans: [],
      scan: async () => {},
      start: async () => true,
      manage: async () => true,
      retry: async () => {},
      recover: () => {},
      discardOrphan: async () => true,
      refreshText: async () => {},
    },
    ...store,
  }
  return m.renderToStaticMarkup(
    m.createElement(m.Context.Provider, { value }, m.createElement(Component, props)),
  )
}

test('mathEval parses grammar, precedence, functions, and discontinuities with zero eval/Function', () => {
  const src = readFileSync('src/mathEval.ts', 'utf8').replace(/\/\/.*$/gm, '')
  assert.doesNotMatch(src, /(?<![.\w])eval\s*\(|new\s+Function\b/)

  assert.equal(m.evaluateMath('2 + 3 * 4'), 14)
  assert.equal(m.evaluateMath('(2 + 3) * 4'), 20)
  assert.equal(m.evaluateMath('2^3^2'), 512)
  assert.equal(m.evaluateMath('-x^2', { x: 3 }), -9)
  assert.equal(m.evaluateMath('(-x)^2', { x: 3 }), 9)
  assert.equal(m.evaluateMath('2^-3'), 0.125)
  assert.equal(m.evaluateMath('x * -2', { x: 4 }), -8)
  assert.ok(Math.abs(m.evaluateMath('sin(pi / 2) + ln(e) + log10(100)') - 4) < 1e-9)
  assert.ok(Math.abs(m.evaluateMath('a * cos(y) + sqrt(abs(x))', { x: -9, y: 0, a: 2 }) - 5) < 1e-9)
  assert.equal(m.evaluateMath('min(3, max(1, floor(2.9))) + ceil(1.1) + pow(2, 3)'), 12)
  assert.ok(Math.abs(m.evaluateMath('asin(0) + acos(1) + atan(0) + exp(0) + log(e)') - 2) < 1e-9)
  assert.ok(Number.isNaN(m.evaluateMath('(x^2 - 1)/(x - 1)', { x: 1 })))
  assert.ok(Math.abs(m.evaluateMath('(x^2 - 1)/(x - 1)', { x: 1.0001 }) - 2.0001) < 1e-7)
  assert.ok(Number.isNaN(m.evaluateMath('1 / 0')))
  assert.ok(Number.isNaN(m.evaluateMath('sqrt(-1)')))

  for (const bad of [
    '',
    '   ',
    'x.constructor()',
    'constructor',
    '__proto__',
    'alert(1)',
    'eval(x)',
    'min(1)',
    'sin(1, 2)',
    '1; 2',
    'X + 1',
    'x1 + 2',
    '('.repeat(30) + '1' + ')'.repeat(30),
    '1+' + 'x+'.repeat(260) + '1',
  ]) {
    assert.equal(m.compileMath(bad, ['a', 'y']).ok, false, 'should reject: ' + bad)
  }
})

test('markdown renders block and inline LaTeX via KaTeX, preserves currency and citations, and blocks HTML/XSS', () => {
  const md = [
    'Cost is $0 vs $200, and between $10 and $20 we have $x = 1$ [1].',
    '',
    'Also inline \\(a^2 + b^2 = c^2\\) and **limit $\\lim_{x \\to 1} f(x) = 2$** [2].',
    '',
    '$$',
    'f(x) = \\frac{x^2 - 1}{x - 1}',
    '$$',
    '',
    '\\[\\int_0^1 x^2\\,dx = \\frac{1}{3}\\]',
    '',
    '<script>alert(1)</script> <img src=x onerror=alert(1)> $\\href{javascript:alert(1)}{bad}$ $\\frac{1$',
  ].join('\n')

  const blocks = m.parseMarkdown(md)
  assert.equal(blocks.filter((b) => b.type === 'math').length, 2)

  const citations = [
    { lectureId: 'l1', lectureTitle: 'Calc 1', subjectName: 'Calculus', startSec: 12, quote: 'q1' },
    { lectureId: 'l1', lectureTitle: 'Calc 1', subjectName: 'Calculus', startSec: 45, quote: 'q2' },
  ]
  const html = m.renderToStaticMarkup(
    m.createElement(m.SafeMarkdown, { content: md, citations, onCite: () => {} }),
  )

  // Currency stayed literal text, not math
  assert.match(html, /Cost is \$0 vs \$200, and between \$10 and \$20/)
  // KaTeX rendered inline & display equations
  assert.match(html, /class="math-inline"/)
  assert.match(html, /class="math-block"/)
  assert.match(html, /class="katex"/)
  // Citations outside math stay clickable buttons
  assert.match(html, /class="inline-cite"[^>]*>\[1\]<\/button>/)
  assert.match(html, /class="inline-cite"[^>]*>\[2\]<\/button>/)
  // Zero raw HTML tags, event-handler attributes, or clickable href links (trust: false)
  assert.doesNotMatch(html, /<script\b|<img\b|<a\b|\bhref=|<[^>]*\bonerror=/i)
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/)

  // SafeInlineMath works for Lecture brief bullets
  const bulletHtml = m.renderToStaticMarkup(
    m.createElement(m.SafeInlineMath, { text: 'Limit $\\lim_{x \\to 1} f(x) = 2$ costs $0.' }),
  )
  assert.match(bulletHtml, /class="katex"/)
  assert.match(bulletHtml, /costs \$0\./)
})

test('Tutor citations are collapsed by default with accessible disclosure and reveal numbered rows when open', () => {
  const cites = [
    { lectureId: 'l1', lectureTitle: 'Limits and Discontinuities', subjectName: 'Calculus', startSec: 0, quote: 'First quote' },
    { lectureId: 'l1', lectureTitle: 'Limits and Discontinuities', subjectName: 'Calculus', startSec: 168, quote: 'Second quote' },
  ]
  const collapsed = m.renderToStaticMarkup(
    m.createElement(m.CitationDisclosure, {
      citations: cites,
      onOpen: () => {},
      hasLecture: () => true,
    }),
  )
  assert.match(collapsed, /aria-expanded="false"/)
  assert.match(collapsed, /aria-controls="/)
  assert.match(collapsed, /2 citations/)
  assert.doesNotMatch(collapsed, /Limits and Discontinuities/)

  const single = m.renderToStaticMarkup(
    m.createElement(m.CitationDisclosure, {
      citations: [cites[0]],
      onOpen: () => {},
      hasLecture: () => true,
    }),
  )
  assert.match(single, /1 citation<\/span>/)

  const expanded = m.renderToStaticMarkup(
    m.createElement(m.CitationDisclosure, {
      citations: cites,
      initialOpen: true,
      onOpen: () => {},
      hasLecture: () => true,
    }),
  )
  assert.match(expanded, /aria-expanded="true"/)
  assert.match(expanded, /Limits and Discontinuities/)
  assert.match(expanded, /02:48/)
  assert.match(expanded, /title="Second quote"/)

  // Full Tutor welcome shows the new lecture-scoped graph suggestion chip
  const db = m.seed()
  const welcomeHtml = renderInStore(m.Tutor, db, {}, { page: { view: 'tutor', id: 'calc', at: 0, key: 'for-' + db.lectures[0].id } })
  assert.match(welcomeHtml, /Graph a key concept from this lecture/)

  // Thread with visuals renders visual pills and Visual studio
  const threadHtml = renderInStore(m.Tutor, db, {}, { page: { view: 'tutor', id: 'calc', at: 0, key: db.threads[0].id } })
  assert.match(threadHtml, /class="visual-pill"/)
  assert.match(threadHtml, /Visual studio/)
  assert.match(threadHtml, /aria-expanded="false"/)
  assert.doesNotMatch(threadHtml, /Scoped to /)
})

test('Tutor collapses its studio into a labelled toggle, keeps the plot mounted, and leaves the graph links usable', () => {
  const db = m.seed()
  const store = { page: { view: 'tutor', id: 'calc', at: 0, key: db.threads[0].id } }
  const render = () => renderInStore(m.Tutor, db, {}, store)
  const open = render()
  assert.match(open, /aria-expanded="true"[^>]*aria-label="Collapse visual studio"/)
  assert.match(open, /aria-label="Expand visual"/)
  assert.doesNotMatch(open, /studio-content"[^>]*hidden/)
  db.studioCollapsed = true
  const closed = render()
  assert.match(closed, /class="tutor-grid studio-collapsed"/)
  assert.match(closed, /aria-expanded="false" aria-controls="([^"]+)" aria-label="Show visual studio".*class="studio-content" id="\1" hidden=""/s)
  assert.match(closed, /class="visual-pill"[^>]+aria-pressed="false"/)
  assert.match(closed, /class="studio-content"[^>]+hidden="".*class="visual-body"/s)
  assert.doesNotMatch(closed, /aria-label="Expand visual"/)
  db.messages = db.messages.map(message => ({ ...message, visuals: [] }))
  assert.doesNotMatch(render(), /studio-toggle|studio-collapsed/)
})

test('Reader gates video strictly to video lessons and validates 11-char YouTube IDs safely', () => {
  const validUrl = 'https://www.youtube.com/watch?v=abcdEF12_-3'
  assert.equal(m.isVideoLecture({ sourceKind: 'youtube', mediaKind: 'video', sourceUrl: validUrl }), true)
  assert.equal(m.isVideoLecture({ sourceKind: 'youtube', sourceUrl: validUrl }), true) // pre-0.4.0 YouTube
  assert.equal(m.isVideoLecture({ sourceKind: 'file', mediaKind: 'video' }), true)
  assert.equal(m.isVideoLecture({ sourceKind: 'recorded', mediaKind: 'audio' }), false)
  assert.equal(m.isVideoLecture({ sourceKind: 'recorded' }), false)
  assert.equal(m.isVideoLecture({ sourceKind: 'file', mediaKind: 'audio' }), false)
  assert.equal(m.isVideoLecture({ sourceKind: 'file' }), false)

  assert.equal(m.youtubeVideoId(validUrl), 'abcdEF12_-3')
  assert.equal(m.youtubeVideoId('https://youtu.be/abcdEF12_-3'), 'abcdEF12_-3')
  assert.equal(m.youtubeVideoId('https://m.youtube.com/shorts/abcdEF12_-3'), 'abcdEF12_-3')
  for (const bad of [
    '',
    'http://www.youtube.com/watch?v=abcdEF12_-3',
    'https://www.youtube.com/watch?v=abcdEF12_-3&list=PL123',
    'https://evil.example/watch?v=abcdEF12_-3',
    'javascript:alert(1)',
    'https://youtu.be/short',
  ]) {
    assert.equal(m.youtubeVideoId(bad), null)
    assert.equal(m.youtubeEmbedUrl(bad), null)
  }

  const embed = m.youtubeEmbedUrl(validUrl, 91.7, 'http://tauri.localhost')
  assert.equal(
    embed,
    'https://www.youtube-nocookie.com/embed/abcdEF12_-3?enablejsapi=1&rel=0&modestbranding=1&origin=http%3A%2F%2Ftauri.localhost&start=91',
  )

  const db = m.seed()
  const ytLecture = {
    ...db.lectures[0],
    id: 'yt-1',
    sourceKind: 'youtube',
    mediaKind: 'video',
    sourceUrl: validUrl,
    briefBullets: ['The limit $\\lim_{x \\to 1} f(x) = 2$ holds even with a hole.'],
  }
  const micLecture = {
    ...db.lectures[0],
    id: 'mic-1',
    sourceKind: 'recorded',
    mediaKind: 'audio',
  }
  const audioFileLecture = {
    ...db.lectures[0],
    id: 'aud-1',
    sourceKind: 'file',
    mediaKind: 'audio',
  }
  const withLectures = {
    ...db,
    lectures: [ytLecture, micLecture, audioFileLecture, ...db.lectures],
    transcripts: {
      'yt-1': [{ id: 's1', lectureId: 'yt-1', startSec: 0, endSec: 30, text: 'Hello calculus' }],
      'mic-1': [{ id: 's2', lectureId: 'mic-1', startSec: 0, endSec: 30, text: 'Recorded audio' }],
      'aud-1': [{ id: 's3', lectureId: 'aud-1', startSec: 0, endSec: 30, text: 'Imported mp3' }],
    },
  }
  const withGraphThread = m.appendAnswer(
    withLectures,
    { subjectId: ytLecture.subjectId, lectureId: 'yt-1' },
    'th-yt',
    'Graph this',
    {
      contentMd: 'Here is the graph.',
      citations: [],
      visuals: [
        {
          id: 'v1',
          kind: 'plot2d',
          title: 'Hole at x = 1',
          spec: JSON.stringify({
            xRange: [-2, 4],
            yRange: [-1, 5],
            curves: [{ expr: '(x^2-1)/(x-1)', label: 'f(x)', color: 'moss' }],
            points: [{ x: 1, y: 2, label: 'hole (1,2)', style: 'open' }],
          }),
        },
      ],
    },
  )

  const ytHtml = renderInStore(m.Reader, withGraphThread, {}, { page: { view: 'reader', id: 'yt-1', at: 15, key: '15' } })
  assert.match(ytHtml, /class="video-stage"/)
  assert.match(ytHtml, /https:\/\/www\.youtube-nocookie\.com\/embed\/abcdEF12_-3\?enablejsapi=1&amp;rel=0&amp;modestbranding=1&amp;start=15/)
  assert.match(ytHtml, /referrerPolicy="strict-origin-when-cross-origin"|referrerpolicy="strict-origin-when-cross-origin"/i)
  assert.match(ytHtml, /Hide video/)
  assert.match(ytHtml, /class="katex"/) // LaTeX in Lecture brief bullets
  assert.match(ytHtml, /Graphs &amp; visuals/)
  assert.match(ytHtml, /Lecture graphs \(1\)/)
  assert.match(ytHtml, /Hole at x = 1/)
  assert.match(ytHtml, /aria-label="Edit transcript at 00:00"/)
  assert.match(ytHtml, /class="segment-row"/)
  assert.doesNotMatch(ytHtml, /<button[^>]*class="jump"[^>]*>(?:(?!<\/button>)[\s\S])*?<button/)
  assert.doesNotMatch(ytHtml, /<script/i)

  // Mic recordings and audio-only files NEVER render a video box
  for (const id of ['mic-1', 'aud-1']) {
    const html = renderInStore(m.Reader, withLectures, {}, { page: { view: 'reader', id, at: 0, key: '0' } })
    assert.doesNotMatch(html, /class="video-stage"|<iframe|<video/i)
    assert.match(html, /Graphs &amp; visuals/)
    assert.match(html, /Ask tutor to graph this lecture/)
  }
})

test('VisualStudio renders all four visual kinds, legacy presets, multi-visual tabs, and QuickPlot safely', () => {
  const visuals = [
    {
      id: 'v1',
      kind: 'plot2d',
      title: 'Removable discontinuity',
      spec: JSON.stringify({
        xRange: [-3, 3],
        yRange: [-2, 5],
        xLabel: 'x',
        yLabel: 'y',
        curves: [{ expr: 'a*(x^2-1)/(x-1)', label: 'f(x)', color: 'moss' }],
        points: [{ x: 1, y: 2, label: 'hole (1, 2)', style: 'open' }],
        asymptotes: [{ axis: 'x', value: -2, label: 'x = -2' }],
        sliders: [{ name: 'a', label: 'scale', min: -2, max: 2, step: 0.5, value: 1 }],
      }),
    },
    {
      id: 'v2',
      kind: 'plot3d',
      title: 'Wave surface',
      spec: JSON.stringify({
        expr: 'a*sin(x)*cos(y)',
        xRange: [-3, 3],
        yRange: [-3, 3],
        xLabel: 'x',
        yLabel: 'y',
        zLabel: 'z',
        sliders: [{ name: 'a', label: 'amp', min: 0.5, max: 2, step: 0.5, value: 1 }],
      }),
    },
    {
      id: 'v3',
      kind: 'chart',
      title: 'Exam scores',
      spec: JSON.stringify({
        chartType: 'bar',
        xLabel: 'quiz',
        yLabel: 'score',
        series: [{ label: 'Calculus', color: 'peach', points: [{ x: 'Q1', y: 80 }, { x: 'Q2', y: 92 }] }],
      }),
    },
  ]

  const studioHtml = m.renderToStaticMarkup(m.createElement(m.VisualStudio, { visuals }))
  assert.match(studioHtml, /role="tablist"/)
  assert.match(studioHtml, /Removable discontinuity/)
  assert.match(studioHtml, /Wave surface/)
  assert.match(studioHtml, /Exam scores/)
  assert.match(studioHtml, /plot-point-open/)
  assert.match(studioHtml, /class="asymptote"/)
  assert.match(studioHtml, /type="range"/)
  assert.match(studioHtml, /Expand visual/)

  // Individual renders for plot3d, chart (bar/line/scatter), mermaid (JSON & raw), and legacy presets
  const plot3dHtml = m.renderToStaticMarkup(m.createElement(m.VisualBody, { visual: visuals[1] }))
  assert.match(plot3dHtml, /<canvas/)
  assert.match(plot3dHtml, /Drag to rotate/)

  for (const chartType of ['bar', 'line', 'scatter']) {
    const html = m.renderToStaticMarkup(
      m.createElement(m.VisualBody, {
        visual: {
          id: 'c-' + chartType,
          kind: 'chart',
          title: chartType,
          spec: JSON.stringify({
            chartType,
            series: [{ label: 'S1', color: 'wheat', points: [{ x: 1, y: 2 }, { x: 2, y: 5 }] }],
          }),
        },
      }),
    )
    assert.match(html, /<svg/)
    assert.match(html, /S1/)
  }

  const mermaidJson = {
    id: 'm1',
    kind: 'mermaid',
    title: 'Limit check',
    spec: JSON.stringify({
      direction: 'LR',
      nodes: [{ id: 'a', label: 'Factor' }, { id: 'b', label: 'Substitute' }],
      edges: [{ from: 'a', to: 'b', label: 'cancel' }],
    }),
  }
  const mermaidRaw = {
    id: 'm2',
    kind: 'mermaid',
    title: 'Raw flow',
    spec: 'flowchart TD\nstart[Read problem] --> solve[Evaluate limit]',
  }
  for (const vis of [mermaidJson, mermaidRaw]) {
    const html = m.renderToStaticMarkup(m.createElement(m.VisualBody, { visual: vis }))
    assert.match(html, /class="mermaid-node"/)
    assert.match(html, /class="mermaid-edge"/)
    assert.doesNotMatch(html, /<script|onclick/i)
  }
  assert.equal(m.parseMermaid('not valid mermaid'), null)

  // Legacy presets keep working
  const legacyPlot = m.renderToStaticMarkup(
    m.createElement(m.VisualBody, {
      visual: { id: 'lp', kind: 'plot2d', title: 'Parabola', spec: JSON.stringify({ curve: 'square', a: 1, min: -2, max: 2, step: 0.1 }) },
    }),
  )
  assert.match(legacyPlot, /Slope = 2/)

  const legacySteps = m.renderToStaticMarkup(
    m.createElement(m.VisualBody, {
      visual: { id: 'ls', kind: 'chart', title: 'Steps', spec: JSON.stringify({ type: 'steps', items: ['One', 'Two'] }) },
    }),
  )
  assert.match(legacySteps, /One/)
  assert.match(legacySteps, /Two/)

  // QuickPlot scratchpad
  const qpHtml = m.renderToStaticMarkup(
    m.createElement(m.QuickPlot, { onAskTutor: () => {}, canAskTutor: true }),
  )
  assert.match(qpHtml, /2D f\(x\)/)
  assert.match(qpHtml, /3D f\(x, y\)/)
  assert.match(qpHtml, /Ask tutor to graph this lecture/)
})

test('ImportModes exposes keepAudio toggle on YouTube tab and direct Open API keys button', () => {
  const db = m.seed()
  const probe = {
    videoId: 'abcdEF12_-3',
    title: 'Limits',
    channel: 'Khan Academy',
    sourceUrl: 'https://www.youtube.com/watch?v=abcdEF12_-3',
    durationSec: 600,
    manualCaptions: ['en'],
    autoCaptions: [],
  }

  const capOptOut = renderInStore(m.ImportModes, db, {
    probe,
    language: 'en',
    mode: 'captions',
    selectMode: () => {},
    terms: 0,
    include: false,
    toggle: () => {},
    keepAudio: false,
    onKeepAudio: () => {},
  })
  assert.match(capOptOut, /Keep offline audio copy \(~15 MB\/hr\)/)
  assert.match(capOptOut, /~0 MB on disk/)

  const dgOptOut = renderInStore(
    m.ImportModes,
    db,
    {
      probe,
      language: 'en',
      mode: 'deepgram',
      selectMode: () => {},
      terms: 0,
      include: false,
      toggle: () => {},
      keepAudio: false,
      onKeepAudio: () => {},
    },
    { keys: { deepgram: false, openrouter: true, persistent: true } },
  )
  assert.match(dgOptOut, /Open API keys/)
  assert.match(dgOptOut, /auto-deleted after Deepgram finishes/)

  const audioOnly = renderInStore(m.ImportModes, db, {
    probe,
    language: 'en',
    mode: 'audio_only',
    selectMode: () => {},
    terms: 0,
    include: false,
    toggle: () => {},
    keepAudio: false,
    onKeepAudio: () => {},
  })
  assert.match(audioOnly, /type="checkbox"[^>]*disabled=""[^>]*checked=""|type="checkbox"[^>]*checked=""[^>]*disabled=""/)
})

test('VisualStudio and Tutor/Reader handle multi-message v1/v2 visuals with collision-free keys and exact pill selection', () => {
  const msg1Visuals = [
    {
      id: 'v1',
      kind: 'plot2d',
      title: 'Msg 1 Parabola',
      spec: JSON.stringify({
        xRange: [-3, 3],
        yRange: [-1, 5],
        curves: [{ expr: 'x^2', label: 'f(x)', color: 'moss' }],
      }),
    },
    {
      id: 'v2',
      kind: 'mermaid',
      title: 'Derivative Flow',
      spec: 'flowchart LR\nfn[Function] --> df[Derivative]',
    },
    {
      id: 'v3',
      kind: 'chart',
      title: 'Quiz Bars',
      spec: JSON.stringify({
        chartType: 'bar',
        series: [{ label: 'S1', color: 'peach', points: [{ x: 'Q1', y: 70 }] }],
      }),
    },
  ]
  const msg2Visuals = [
    {
      id: 'v1',
      kind: 'plot2d',
      title: 'Msg 2 Sine',
      spec: JSON.stringify({
        xRange: [-3, 3],
        yRange: [-2, 2],
        curves: [{ expr: 'sin(x)', label: 'g(x)', color: 'peach' }],
      }),
    },
    {
      id: 'v2',
      kind: 'plot3d',
      title: 'Msg 2 Surface',
      spec: JSON.stringify({ expr: 'cos(x)*sin(y)', xRange: [-2, 2], yRange: [-2, 2] }),
    },
    {
      id: 'v3',
      kind: 'chart',
      title: 'Scatter Sample',
      spec: JSON.stringify({
        chartType: 'scatter',
        series: [{ label: 'Pts', color: 'wheat', points: [{ x: 1, y: 2 }, { x: 2, y: 4 }] }],
      }),
    },
  ]

  // Scope-qualified keys never collide across messages or duplicate v.id entries
  assert.notEqual(
    m.visualItemKey('msg-1', msg1Visuals[0], 0),
    m.visualItemKey('msg-2', msg2Visuals[0], 0),
  )
  assert.notEqual(
    m.visualItemKey('reader:lec-1', msg1Visuals[0], 0),
    m.visualItemKey('reader:lec-1', msg2Visuals[0], 1),
  )

  // VisualStudio honors selectedIndex + scopeKey immediately on render
  const msg1Tab1Html = m.renderToStaticMarkup(
    m.createElement(m.VisualStudio, {
      visuals: msg1Visuals,
      scopeKey: 'msg-1',
      selectedIndex: 1,
      onSelectIndex: () => {},
    }),
  )
  assert.match(msg1Tab1Html, /<h3>Derivative Flow<\/h3>/)
  assert.match(msg1Tab1Html, /role="tab"[^>]*aria-selected="false"[^>]*>.*?Msg 1 Parabola<\/span>/)
  assert.match(msg1Tab1Html, /role="tab"[^>]*aria-selected="true"[^>]*>.*?Derivative Flow<\/span>/)
  assert.match(msg1Tab1Html, /role="tab"[^>]*aria-selected="false"[^>]*>.*?Quiz Bars<\/span>/)

  const msg2Tab2Html = m.renderToStaticMarkup(
    m.createElement(m.VisualStudio, {
      visuals: msg2Visuals,
      scopeKey: 'msg-2',
      selectedIndex: 2,
      onSelectIndex: () => {},
    }),
  )
  assert.match(msg2Tab2Html, /<h3>Scatter Sample<\/h3>/)
  assert.match(msg2Tab2Html, /role="tab"[^>]*aria-selected="true"[^>]*>.*?Scatter Sample<\/span>/)

  // Response highlights only the selected visual pill within the active message
  const db = m.seed()
  const lecId = db.lectures[0].id
  const msg1 = {
    id: 'msg-1',
    threadId: 'th-multi',
    role: 'assistant',
    contentMd: 'First explanation.',
    citations: [],
    visuals: msg1Visuals,
    createdAt: m.iso(new Date()),
  }
  const respHtml = renderInStore(m.Response, db, {
    msg: msg1,
    selectedVisualMsgId: 'msg-1',
    selectedVisualIndex: 1,
    onSelectVisuals: () => {},
  })
  assert.match(respHtml, /class="visual-pill"[^>]*aria-pressed="false"[^>]*>.*?Msg 1 Parabola<\/span>/)
  assert.match(respHtml, /class="visual-pill"[^>]*aria-pressed="true"[^>]*>.*?Derivative Flow<\/span>/)
  assert.match(respHtml, /class="visual-pill"[^>]*aria-pressed="false"[^>]*>.*?Quiz Bars<\/span>/)

  // Reader aggregates multi-message visuals that share v1/v2/v3 with strictly unique composite keys
  let multiDb = m.appendAnswer(
    { ...db, threads: [], messages: [] },
    { subjectId: db.lectures[0].subjectId, lectureId: lecId },
    'th-multi',
    'First visual set',
    { contentMd: 'First', citations: [], visuals: msg1Visuals },
  )
  multiDb = m.appendAnswer(
    multiDb,
    { subjectId: db.lectures[0].subjectId, lectureId: lecId },
    'th-multi',
    'Second visual set',
    { contentMd: 'Second', citations: [], visuals: msg2Visuals },
  )
  const entries = m.lectureVisualEntriesFor(multiDb, lecId)
  assert.equal(entries.length, 6)
  assert.equal(new Set(entries.map((e) => e.key)).size, 6)
  assert.equal(entries.filter((e) => e.visual.id === 'v1').length, 2)
  assert.equal(entries.filter((e) => e.visual.id === 'v2').length, 2)
  assert.equal(entries.filter((e) => e.visual.id === 'v3').length, 2)

  const readerHtml = renderInStore(
    m.Reader,
    multiDb,
    {},
    { page: { view: 'reader', id: lecId, at: 0, key: '0' } },
  )
  assert.match(readerHtml, /Lecture graphs \(6\)/)
  assert.match(readerHtml, /Msg 1 Parabola/)
  assert.match(readerHtml, /Msg 2 Sine/)
  assert.match(readerHtml, /Derivative Flow/)
  assert.match(readerHtml, /Scatter Sample/)

  // Guard against bare key={v.id} or key={active.id} regressions, and ensure VisualBody & ExpandedVisualDialog use distinct sibling keys
  const visualsSrc = readFileSync('src/visuals.tsx', 'utf8')
  assert.doesNotMatch(visualsSrc, /key=\{v\.id\}|key=\{active\.id\}/)
  assert.match(visualsSrc, /<VisualBody key=\{`body:\$\{activeKey\}`\}/)
  assert.match(visualsSrc, /<ExpandedVisualDialog key=\{`dialog:\$\{activeKey\}`\}/)

  // VisualStudio and VisualBody stay top-aligned flex columns (never stretched grid rows)
  const visualsCss = readFileSync('src/visuals.css', 'utf8')
  assert.match(
    visualsCss,
    /\.visual-studio\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*justify-content:\s*flex-start;/s,
  )
  assert.match(
    visualsCss,
    /\.visual-body\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*justify-content:\s*flex-start;/s,
  )

  // Real OpenRouter removable-hole plot with slider parameter renders cleanly
  const openRouterVisual = {
    id: 'v1',
    kind: 'plot2d',
    title: 'Removable hole at x = 2, limit 4',
    spec: JSON.stringify({
      xRange: [0, 4],
      yRange: [0, 8],
      xLabel: 'x',
      yLabel: 'y',
      curves: [{ expr: 'x^2 + a*(x-2)^3/(x-2)', label: 'F(x)', color: 'moss', dashed: false }],
      points: [{ x: 2, y: 4, label: 'hole (2, 4)', style: 'open' }],
      asymptotes: [],
      sliders: [{ name: 'a', label: 'a', min: -1, max: 1, step: 0.1, value: 0 }],
    }),
  }
  assert.equal(m.evaluateMath('x^2 + a*(x-2)^3/(x-2)', { x: 1, a: 0 }), 1)
  assert.ok(Number.isNaN(m.evaluateMath('x^2 + a*(x-2)^3/(x-2)', { x: 2, a: 0 })))
  assert.equal(m.evaluateMath('x^2 + a*(x-2)^3/(x-2)', { x: 3, a: 0.5 }), 9.5)
  const orHtml = m.renderToStaticMarkup(
    m.createElement(m.VisualStudio, { visuals: [openRouterVisual], scopeKey: 'or-1' }),
  )
  assert.match(orHtml, /Removable hole at x = 2, limit 4/)
  assert.match(orHtml, /plot-point-open/)
  assert.match(orHtml, /type="range"/)
})

test('Reader auto-follow only scrolls when the highlighted transcript line is on screen', () => {
  const vh = 820
  // Scrolled far away below the active lines -> never snap
  assert.equal(
    m.shouldFollowActiveLine({ top: -420, bottom: -360 }, { top: -355, bottom: -295 }, vh),
    false,
  )
  // Scrolled far away above the active lines (e.g. watching video or reading top) -> never snap
  assert.equal(
    m.shouldFollowActiveLine({ top: 960, bottom: 1020 }, { top: 1025, bottom: 1085 }, vh),
    false,
  )
  // Pressing Play while highlighted line is off-screen -> never snap
  assert.equal(m.shouldFollowActiveLine(null, { top: 1100, bottom: 1160 }, vh), false)
  // Active line already comfortably inside viewport -> no unnecessary jump
  assert.equal(
    m.shouldFollowActiveLine({ top: 300, bottom: 360 }, { top: 365, bottom: 425 }, vh),
    false,
  )
  // Previously highlighted line is visible near bottom and next line reaches bottom edge -> follow!
  assert.equal(
    m.shouldFollowActiveLine({ top: 740, bottom: 800 }, { top: 805, bottom: 865 }, vh),
    true,
  )
  // Active line is visible on screen but tucked behind sticky player -> nudge into view!
  assert.equal(
    m.shouldFollowActiveLine({ top: 10, bottom: 70 }, { top: 75, bottom: 135 }, vh),
    true,
  )
})

test('built dist bundle inlines all KaTeX woff2 fonts offline and includes referrer policy & KaTeX notice', () => {
  const css = readFileSync('dist/app.css', 'utf8')
  const html = readFileSync('dist/index.html', 'utf8')
  assert.equal((css.match(/url\(fonts\//g) ?? []).length, 0)
  assert.ok((css.match(/data:font\/woff2;base64,/g) ?? []).length >= 20)
  assert.match(html, /<meta name="referrer" content="strict-origin-when-cross-origin">/)
  assert.match(html, /katex\n/i)
})

test('ThoughtDisclosure hides when empty, defaults collapsed, and safely renders steps and reasoning when open', () => {
  const emptyHtml = m.renderToStaticMarkup(m.createElement(m.ThoughtDisclosure, {}))
  assert.equal(emptyHtml, '')

  const closedHtml = m.renderToStaticMarkup(
    m.createElement(m.ThoughtDisclosure, {
      reasoning: 'Chain **of** thought',
      steps: ['Selected 2 segments', 'Received response'],
    }),
  )
  assert.match(closedHtml, /aria-expanded="false"/)
  assert.match(closedHtml, /Thought process &amp; 2 steps/)
  assert.match(closedHtml, /hidden=""/)

  const openHtml = m.renderToStaticMarkup(
    m.createElement(m.ThoughtDisclosure, {
      reasoning: 'Check <script>alert(1)</script> and **limit**',
      steps: ['Selected 2 segments', 'Received response'],
      initialOpen: true,
    }),
  )
  assert.match(openHtml, /aria-expanded="true"/)
  assert.match(openHtml, /Selected 2 segments/)
  assert.match(openHtml, /<strong>limit<\/strong>/)
  assert.doesNotMatch(openHtml, /<script>/)
})

test('Reader shows Whiteboard -> visual button & Lecture.visuals, Timetable shows Import from photo, and Tutor shows Retry button', () => {
  const db = m.seed()
  const lecId = db.lectures[0].id
  const boardVisual = {
    id: 'wb-vis-1',
    kind: 'plot2d',
    title: 'Whiteboard tangent',
    spec: JSON.stringify({
      xRange: [-2, 2],
      yRange: [-1, 5],
      curves: [{ expr: 'x^2', label: 'f(x)', color: 'moss' }],
    }),
  }
  const withBoard = m.saveLectureVisuals(db, lecId, [boardVisual])
  const entries = m.lectureVisualEntriesFor(withBoard, lecId)
  assert.ok(entries.some((e) => e.visual.title === 'Whiteboard tangent'))

  const readerHtml = renderInStore(
    m.Reader,
    withBoard,
    {},
    { page: { view: 'reader', id: lecId, at: 0, key: '0' } },
  )
  assert.match(readerHtml, /Whiteboard → visual/)
  assert.match(readerHtml, /Whiteboard tangent/)

  // Timetable renders Import from photo button
  const timetableHtml = renderInStore(
    m.Timetable,
    db,
    {},
    { page: { view: 'timetable', id: '', at: 0, key: '' } },
  )
  assert.match(timetableHtml, /Import from photo/)

  // Tutor assistant Response renders Retry button and checks active provider key
  const googleDb = { ...db, settings: { ...db.settings, tutorProvider: 'google', tutorModel: 'gemini-2.5-flash' } }
  const tutorWithKey = renderInStore(
    m.Tutor,
    googleDb,
    {},
    {
      page: { view: 'tutor', id: 'calc', at: 0, key: db.threads[0].id },
      keys: { deepgram: false, openrouter: false, google: true, openai: false, anthropic: false, groq: false, persistent: true },
    },
  )
  assert.match(tutorWithKey, /class="secondary retry-btn"[^>]*aria-label="Retry response"/)
  assert.doesNotMatch(tutorWithKey, /class="secondary retry-btn"[^>]*>.*?Retry<\/button>/)

  const tutorNoKey = renderInStore(
    m.Tutor,
    googleDb,
    {},
    {
      page: { view: 'tutor', id: 'calc', at: 0, key: db.threads[0].id },
      keys: { deepgram: false, openrouter: true, google: false, openai: false, anthropic: false, groq: false, persistent: true },
    },
  )
  assert.match(tutorNoKey, /Google Gemini/)
})
