import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from 'esbuild'
import { patchManifest, patchMainActivity, generateRecordingService } from '../tools/patch-android.mjs'

async function load(entry) {
  const bundle = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    loader: { '.gs': 'text' },
    define: { __AUDIO__: '{}' },
  })
  return import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'))
}

async function loadUiHarness() {
  const pkgUrl = 'file:///' + process.cwd().replace(/\\/g, '/') + '/package.json'
  const bundle = await build({
    stdin: {
      contents: `
        export { createElement } from 'react'
        export { renderToStaticMarkup } from 'react-dom/server'
        export { Context } from './src/shared.tsx'
        export { Today, ChooseClass } from './src/Today.tsx'
        export { ImportSheet } from './src/ImportSheet.tsx'
        export { Settings } from './src/Settings.tsx'
        export { SubjectEditor } from './src/Shelf.tsx'
        export { nextScene, woodlandScenes } from './src/scenes.ts'
        export { PairingSetup, DrivePanel } from './src/DrivePanel.tsx'
        export { parseIcsSchedule } from './src/ScheduleImportSheet.tsx'
        export { TodayMark } from './src/woodcut.tsx'
      `,
      resolveDir: process.cwd(),
      loader: 'tsx',
    },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    jsx: 'automatic',
    loader: { '.gs': 'text' },
    banner: { js: `import { createRequire as __cr } from 'node:module'; const require = __cr(${JSON.stringify(pkgUrl)});` },
    define: { 'process.env.NODE_ENV': '"production"', __AUDIO__: '{}' },
  })
  return import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'))
}

const desktop = await load('src/desktop.ts')
const androidBridge = await load('src/androidBridge.ts')
const model = await load('src/model.ts')
const native = await load('src/native.ts')
const md = await load('src/markdown.tsx')
const ui = await loadUiHarness()

test('desktopLibrary migrates old demo settings to device clock, Deepgram pt-BR and DeepSeek v4.1 Flash', () => {
  const old = model.seed()
  old.useClock = false
  old.settings.transcriptionProvider = 'groq'
  old.settings.transcriptionLanguage = undefined
  old.settings.tutorModel = undefined
  old.settings.tutorProvider = undefined
  old.settings.openaiKeyConfigured = true
  old.settings.groqKeyConfigured = true

  const migrated = desktop.desktopLibrary(old)
  assert.equal(migrated.useClock, true)
  assert.equal(migrated.settings.transcriptionProvider, 'deepgram')
  assert.equal(migrated.settings.transcriptionLanguage, 'pt-BR')
  assert.equal(migrated.settings.tutorProvider, 'openrouter')
  assert.equal(migrated.settings.tutorModel, 'deepseek/deepseek-v4.1-flash-1214')
  assert.equal(migrated.settings.openaiKeyConfigured, false)
  assert.equal(migrated.settings.groqKeyConfigured, false)

  // Legacy openrouter/free migrates to deepseek/deepseek-v4.1-flash-1214, while custom models stay intact
  const legacyFree = { ...old, settings: { ...old.settings, tutorModel: 'openrouter/free' } }
  assert.equal(desktop.desktopLibrary(legacyFree).settings.tutorModel, 'deepseek/deepseek-v4.1-flash-1214')

  const customModel = { ...old, settings: { ...old.settings, tutorProvider: 'anthropic', tutorModel: 'claude-sonnet-4-20250514' } }
  assert.equal(desktop.desktopLibrary(customModel).settings.tutorProvider, 'anthropic')
  assert.equal(desktop.desktopLibrary(customModel).settings.tutorModel, 'claude-sonnet-4-20250514')

  old.settings.transcriptionProvider = 'local_desktop'
  assert.equal(desktop.desktopLibrary(old).settings.transcriptionProvider, 'local_desktop')
})

test('blankStudy resets all study collections and passes checkedStudy', () => {
  const blank = desktop.blankStudy()
  assert.deepEqual(native.checkedStudy(blank), blank)
  assert.equal(blank.subjects.length, 0)
  assert.equal(blank.lectures.length, 0)
  assert.deepEqual(blank.samples, {})
  assert.deepEqual(blank.transcripts, {})
})

test('glossary honors 100-term and 1500 UTF-8 byte limits including separators', () => {
  const ok = desktop.glossary('derivada, integral\nEquação de Schrödinger')
  assert.equal(ok.error, '')
  assert.deepEqual(ok.terms, ['derivada', 'integral', 'Equação de Schrödinger'])
  assert.ok(ok.bytes > ok.terms.join('\n').length) // multi-byte UTF-8 + trailing separator

  const tooMany = desktop.glossary(Array.from({ length: 101 }, (_, i) => 't' + i).join('\n'))
  assert.match(tooMany.error, /100 terms/)

  const tooLong = desktop.glossary(Array.from({ length: 50 }, (_, i) => 'ção'.repeat(10) + i).join('\n'))
  assert.match(tooLong.error, /1,500 bytes/)

  const ctrl = desktop.glossary('ok\tbad')
  assert.match(ctrl.error, /control characters/)
})

test('removeSubject protects subjects with lectures or active recording and unlinks threads safely', () => {
  const db = model.seed()
  // Subject with lectures cannot be removed
  assert.equal(desktop.removeSubject(db, 'calc'), db)

  // Subject without lectures can be removed along with its slots
  const emptySubj = {
    id: 'art',
    name: 'História da Arte',
    shortCode: 'ART 101',
    accentToken: 'wheat',
    glossaryTerms: ['barroco'],
    language: 'pt-BR',
    createdAt: model.iso(),
  }
  const withCustom = {
    ...db,
    subjects: [...db.subjects, emptySubj],
    slots: [
      ...db.slots,
      { id: 'slot-art', subjectId: 'art', weekday: 6, startTime: '09:00', endTime: '10:00' },
    ],
    threads: [
      ...db.threads,
      { id: 'th-art', subjectId: 'art', title: 'Barroco', createdAt: model.iso(), updatedAt: model.iso() },
    ],
  }
  const after = desktop.removeSubject(withCustom, 'art')
  assert.ok(!after.subjects.some((s) => s.id === 'art'))
  assert.ok(!after.slots.some((s) => s.subjectId === 'art'))
  const thread = after.threads.find((t) => t.id === 'th-art')
  assert.equal(thread.subjectId, undefined)
  assert.doesNotThrow(() => native.checkedStudy(after))
})

test('optionsFor only enables cloud transcription when Deepgram provider and key are both set', () => {
  const db = model.seed()
  const subj = { ...db.subjects[0], language: 'en-US', glossaryTerms: ['eigenvalue'] }
  assert.deepEqual(desktop.optionsFor(db, subj, true), {
    language: 'en-US',
    glossaryTerms: ['eigenvalue'],
    transcribe: true,
  })
  assert.equal(desktop.optionsFor(db, subj, false).transcribe, false)
  const localDb = { ...db, settings: { ...db.settings, transcriptionProvider: 'local_desktop' } }
  assert.equal(desktop.optionsFor(localDb, subj, true).transcribe, false)
  const ptSubj = { ...db.subjects[0], language: undefined }
  assert.equal(desktop.optionsFor(db, ptSubj, true).language, 'pt-BR')
})

test('finishSession and withTranscript persist real lectures without samples and guard restored text', () => {
  const db = model.seed()
  const session = model.startSession(db, 'calc', new Date())
  session.markers = [
    { id: 'm1', lectureId: session.lecture.id, timestampSec: 15, kind: 'confused', createdAt: model.iso() },
    { id: 'm2', lectureId: session.lecture.id, timestampSec: 999, kind: 'exam_hint', createdAt: model.iso() },
  ]
  const status = { lectureId: session.lecture.id, state: 'finished', durationSec: 42.5, chunks: 1, completed: 0, error: null, transcribe: true, language: 'pt-BR' }
  const finished = desktop.finishSession({ ...db, session }, status)
  assert.equal(finished.session, null)
  assert.equal(finished.samples[session.lecture.id], undefined)
  const saved = finished.lectures[0]
  assert.equal(saved.status, 'queued_transcribe')
  assert.equal(saved.durationSec, 42.5)
  assert.equal(finished.markers.find((m) => m.id === 'm2').timestampSec, 42.5)

  const segs = [
    { id: 's1', lectureId: saved.id, startSec: 0, endSec: 20, text: 'Bom dia turma.' },
    { id: 's2', lectureId: saved.id, startSec: 20, endSec: 42, text: 'Hoje vamos revisar derivadas.' },
  ]
  const withText = desktop.withTranscript(finished, { status: { ...status, completed: 1 }, segments: segs })
  assert.equal(withText.lectures[0].status, 'ready')
  assert.deepEqual(withText.transcripts[saved.id], segs)
  assert.doesNotThrow(() => native.checkedStudy(withText))

  // Stale partial result must never downgrade a ready transcript
  const stale = desktop.withTranscript(withText, { status: { ...status, completed: 0 }, segments: [] })
  assert.equal(stale, withText)
  const combined = [{...segs[0], endSec:42, text:segs.map(s=>s.text).join(' ')}]
  const complete = {...status,completed:1}
  assert.deepEqual(desktop.withTranscript(withText,{status:complete,segments:combined}).transcripts[saved.id],combined)
  assert.equal(desktop.withTranscript(withText,{status:complete,segments:[{...combined[0],text:"partial"}]}),withText)
})

test('appendAnswer and deleteThread update and remove conversations cleanly', () => {
  const db = model.seed()
  const id = model.uid()
  const next = desktop.appendAnswer(
    db,
    { subjectId: 'calc' },
    id,
    'Explique derivadas',
    { contentMd: 'A derivada mede a taxa de variação [1].', citations: [] },
  )
  assert.equal(next.threads[0].id, id)
  assert.equal(next.messages.filter((m) => m.threadId === id).length, 2)
  const removed = desktop.deleteThread(next, id)
  assert.ok(!removed.threads.some((t) => t.id === id))
  assert.ok(!removed.messages.some((m) => m.threadId === id))
})

test('safe markdown keeps raw HTML as literal text and only links valid citation indices', () => {
  const source = '# Heading\n\n<script>alert(1)</script> **bold** `code` [1] [2] [99] [0]\n\n- item one\n- item two\n\n```\n<img onerror=x>\n```'
  const blocks = md.parseMarkdown(source)
  assert.equal(blocks[0].type, 'heading')
  assert.equal(blocks[1].type, 'paragraph')
  assert.equal(blocks[2].type, 'ul')
  assert.equal(blocks[3].type, 'code')
  assert.equal(blocks[3].text, '<img onerror=x>')

  const tokens = md.tokenizeInline(blocks[1].text, 1)
  assert.equal(tokens[0].type, 'text')
  assert.ok(tokens[0].value.includes('<script>alert(1)</script>'))
  const cites = tokens.filter((t) => t.type === 'cite')
  assert.deepEqual(cites, [{ type: 'cite', index: 1 }])
  // [2], [99], [0] remain plain text because citationCount is 1
  const plainText = tokens.filter((t) => t.type === 'text').map((t) => t.value).join('')
  assert.ok(plainText.includes('[2]'))
  assert.ok(plainText.includes('[99]'))
  assert.ok(plainText.includes('[0]'))
})

function mockStore(db, overrides = {}) {
  return {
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
    page: { view: 'today', id: '', at: 0, key: '0' },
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
      ...(overrides.capture ?? {}),
    },
    ...overrides,
  }
}

test('recoverSession preserves cloud transcribe mode, language, and Deepgram discard warning', () => {
  const db = model.seed()
  const cloudStatus = {
    lectureId: 'rec-cloud-1',
    state: 'paused',
    durationSec: 315,
    chunks: 1,
    completed: 1,
    error: null,
    transcribe: true,
    language: 'en-US',
  }
  const recovered = desktop.recoverSession(db, cloudStatus, 'calc')
  assert.equal(recovered.session.lecture.id, 'rec-cloud-1')
  assert.equal(recovered.session.elapsed, 315)
  assert.equal(recovered.session.transcribe, true)
  assert.equal(recovered.session.language, 'en-US')
  assert.equal(desktop.discardCloudWarning(recovered.session.transcribe, cloudStatus), true)

  const localStatus = { ...cloudStatus, lectureId: 'rec-local-1', completed: 0, transcribe: false, language: '' }
  const localRecovered = desktop.recoverSession(db, localStatus, 'calc')
  assert.equal(localRecovered.session.transcribe, false)
  assert.equal(localRecovered.session.language, 'pt-BR')
  assert.equal(desktop.discardCloudWarning(localRecovered.session.transcribe, localStatus), false)

  // Cloud recording with no sealed parts yet does not warn about already-sent parts
  const freshCloud = { ...cloudStatus, chunks: 0, completed: 0 }
  assert.equal(desktop.discardCloudWarning(true, freshCloud), false)

  // Today renders recovered cloud status and language instead of Local only
  const html = ui.renderToStaticMarkup(
    ui.createElement(
      ui.Context.Provider,
      { value: mockStore(recovered, { capture: { reports: { 'rec-cloud-1': cloudStatus }, recovery: true } }) },
      ui.createElement(ui.Today),
    ),
  )
  assert.match(html, /Recovered · paused - en-US/)
  assert.match(html, /Transcript progress · 1 of 1 part/)
  assert.doesNotMatch(html, /capture-meta/)
  assert.doesNotMatch(html, /Deepgram Nova-3 · en-US/)
  assert.doesNotMatch(html, /Local only · no cloud upload/)

  const localHtml = ui.renderToStaticMarkup(
    ui.createElement(
      ui.Context.Provider,
      { value: mockStore(localRecovered, { capture: { reports: { 'rec-local-1': localStatus }, recovery: true } }) },
      ui.createElement(ui.Today),
    ),
  )
  assert.match(localHtml, /Recovered · paused - Local/)
})

test('Today hides Ask tutor about last class on an empty desk and shows it when lectures exist', () => {
  const emptyDb = { ...model.seed(), ...desktop.blankStudy() }
  const emptyHtml = ui.renderToStaticMarkup(
    ui.createElement(ui.Context.Provider, { value: mockStore(emptyDb) }, ui.createElement(ui.Today)),
  )
  assert.doesNotMatch(emptyHtml, /Ask tutor about last class/)

  const populatedDb = model.seed()
  const populatedHtml = ui.renderToStaticMarkup(
    ui.createElement(ui.Context.Provider, { value: mockStore(populatedDb) }, ui.createElement(ui.Today)),
  )
  assert.match(populatedHtml, /Ask tutor about last class/)
})

test('older libraries get balanced illustrations without overwriting existing choices or class data', () => {
  const db = model.seed()
  const names = ['moose', 'fox', 'heron', 'owl', 'hare', 'bear']
  assert.deepEqual(ui.woodlandScenes, names)
  const { scene, ...first } = db.subjects[0]
  const subjects = Array.from({ length: 12 }, (_, i) => ({ ...first, id: 's' + i }))
  const old = { ...desktop.blankStudy(), subjects }
  const result = native.checkedStudy(old)
  assert.deepEqual(result.subjects.map(s => s.scene), names.concat(names))
  assert.deepEqual(result.subjects.map(({ scene, ...s }) => s), subjects)
  assert.equal(ui.nextScene(result.subjects.slice(0, 5)), 'bear')
  assert.equal(ui.nextScene(result.subjects), 'moose')
  subjects[0].scene = 'unknown'
  subjects[2].scene = 'moose'
  subjects[5].scene = 'fox'
  const saved = native.checkedStudy(old)
  assert.equal(saved.subjects[0].scene, 'heron')
  assert.equal(saved.subjects[2].scene, 'moose')
  assert.equal(saved.subjects[5].scene, 'fox')
  assert.equal(subjects[0].scene, 'unknown')
  saved.subjects.reverse()
  assert.deepEqual(native.checkedStudy(JSON.parse(JSON.stringify(saved))), saved)
})

test('Today uses the selected subject illustration and the editor offers all six prints independently of color', () => {
  const db = model.seed()
  db.slots = []
  const subject = db.subjects[1]
  subject.scene = 'owl'
  subject.accentToken = db.subjects[0].accentToken
  const render = (component, props = {}) => ui.renderToStaticMarkup(
    ui.createElement(ui.Context.Provider, { value: mockStore(db, { chosen: subject.id }) }, ui.createElement(component, props)),
  )
  const today = render(ui.Today)
  assert.match(today, /<canvas class="woodland" data-scene="owl" aria-hidden="true"/)
  assert.match(today, /<div class="status caps">Selected subject<\/div>/)
  const editor = render(ui.SubjectEditor, { id: subject.id })
  assert.match(editor, /<legend>Today illustration<\/legend>/)
  assert.equal((editor.match(/class="swatch scene-swatch"/g) || []).length, 6)
  assert.match(editor, /scene-swatch" aria-pressed="true"><canvas data-scene="owl"/)
  const add = render(ui.SubjectEditor, { id: '' })
  assert.match(add, /scene-swatch" aria-pressed="true"><canvas data-scene="fox"/)
})

test('PairingSetup shows an inline blocked-close notice by the checkbox and clears it when checked', () => {
  const codes = { pairing: 'a'.repeat(64), signing: 'b'.repeat(64) }
  const notice = 'Settings stayed open. Confirm you saved the pairing code above before closing.'
  const blockedHtml = ui.renderToStaticMarkup(
    ui.createElement(ui.PairingSetup, {
      codes,
      confirmed: false,
      guardNotice: notice,
      onConfirm: () => {},
      generate: () => {},
      dismiss: () => {},
    }),
  )
  assert.match(blockedHtml, /id="saved-pairing-notice"/)
  assert.match(blockedHtml, /role="alert"/)
  assert.match(blockedHtml, /aria-describedby="saved-pairing-notice"/)
  assert.match(blockedHtml, /Settings stayed open\. Confirm you saved the pairing code above before closing\./)

  const confirmedHtml = ui.renderToStaticMarkup(
    ui.createElement(ui.PairingSetup, {
      codes,
      confirmed: true,
      guardNotice: notice,
      onConfirm: () => {},
      generate: () => {},
      dismiss: () => {},
    }),
  )
  assert.doesNotMatch(confirmedHtml, /saved-pairing-notice/)
  assert.doesNotMatch(confirmedHtml, /needs-attention/)
})

test('assistant graphs and latex survive study snapshots, older answers keep an empty list',()=>{
  const db=model.seed()
  const contentMd=String.raw`$\lim_{x \to 1} f(x) = 2$`
  const examples=[
    ['plot2d',{xRange:[-3,3],yRange:[-1,5],curves:[{expr:'(x^2-1)/(x-1)'}],points:[{x:1,y:2,style:'open'}]}],
    ['plot3d',{expr:'sin(x)*cos(y)',xRange:[-3,3],yRange:[-3,3]}],
    ['chart',{chartType:'scatter',series:[{label:'time',points:[{x:'jan',y:2}]}]}],
    ['mermaid',{direction:'LR',nodes:[{id:'a',label:'start'},{id:'b',label:'end'}],edges:[{from:'a',to:'b'}]}],
  ].map(([kind,spec],i)=>({kind,title:'example',id:'v'+(i+1),spec:JSON.stringify(spec)}))
  const next=visuals=>desktop.appendAnswer(db,{},'new-thread','limits',{contentMd,citations:[],visuals})
  const last=lib=>native.checkedStudy(JSON.parse(JSON.stringify(lib))).messages.at(-1)
  assert.deepEqual(last(next()).visuals,[])
  assert.deepEqual(last(next(examples)).visuals,examples.slice(0,3))
  assert.equal(last(next(examples)).contentMd,contentMd)
  assert.deepEqual(last(next(examples.slice(3))).visuals,examples.slice(3))
  for(const invalid of [{kind:'html'},{spec:'broken'},{spec:'{}'},{title:''},{spec:'a'.repeat(16385)},
    {kind:'mermaid',spec:'graph TD\na --> b\nclick a malicious'},
    {kind:'mermaid',spec:'graph TD\nclick --> end'},
    {spec:'{"xRange":[0,1],"yRange":[0,1],"curves":[{"expr":"x.constructor()"}]}'}]){
    const v={...examples[0],...invalid}
    assert.deepEqual(last(next([v])).visuals,[])
    const lib=next()
    lib.messages.at(-1).visuals=[v]
    assert.throws(()=>native.checkedStudy(lib))
  }
})
test('mediaKind is optional on older libraries and checked on restore',()=>{
  const db=model.seed()
  const lecture=db.lectures[0]
  for(const sourceKind of [undefined,'recorded','youtube','file']){
    lecture.sourceKind=sourceKind
    delete lecture.mediaKind
    native.checkedStudy(db)
  }
  for(const kind of ['video','audio']){
    lecture.mediaKind=kind
    assert.equal(native.checkedStudy(db).lectures[0].mediaKind,kind)
  }
  lecture.mediaKind='url'
  assert.throws(()=>native.checkedStudy(db))
})

test('ChooseClass renders an accessible edit button per subject without nested buttons', () => {
  const db = model.seed()
  const html = ui.renderToStaticMarkup(
    ui.createElement(ui.Context.Provider, { value: mockStore(db) }, ui.createElement(ui.ChooseClass)),
  )
  for (const s of db.subjects) {
    assert.match(html, new RegExp(`aria-label="Edit ${s.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`))
  }
  assert.equal((html.match(/<div class="choice-row">/g) ?? []).length, db.subjects.length)
  assert.doesNotMatch(html, /<button class="choice"[^>]*>(?:(?!<\/button>)[\s\S])*<button\b/)
})

test('appendAnswer trims/bounds reasoning and steps, and checkedStudy validates them', () => {
  const db = model.seed()
  const tooManySteps = Array.from({ length: 15 }, (_, i) => `  Step ${i + 1}  `)
  const next = desktop.appendAnswer(db, {}, 'thought-thread', 'Why?', {
    contentMd: 'Because [1].',
    citations: [],
    reasoning: '  Model thought  ',
    steps: ['', '   ', ...tooManySteps],
  })
  const reply = next.messages.at(-1)
  assert.equal(reply.reasoning, 'Model thought')
  assert.equal(reply.steps.length, 12)
  assert.equal(reply.steps[0], 'Step 1')

  const checked = native.checkedStudy(JSON.parse(JSON.stringify(next)))
  assert.equal(checked.messages.at(-1).reasoning, 'Model thought')
  assert.equal(checked.messages.at(-1).steps.length, 12)

  for (const bad of [
    { reasoning: 123 },
    { steps: 'not-an-array' },
    { steps: Array.from({ length: 13 }, (_, i) => `s${i}`) },
    { steps: ['ok', 42] },
  ]) {
    const broken = JSON.parse(JSON.stringify(next))
    Object.assign(broken.messages.at(-1), bad)
    assert.throws(() => native.checkedStudy(broken))
  }
})

test('Android mode enables recording with Drive sync and adapts ImportSheet and Settings copy cleanly', () => {
  const db = model.seed()
  const androidCaps = { platform: 'android', capture: true, importTools: false }
  const keys = { deepgram: false, openrouter: true, persistent: true }

  const render = (component, props = {}, overrides = {}) =>
    ui.renderToStaticMarkup(
      ui.createElement(
        ui.Context.Provider,
        { value: mockStore(db, overrides) },
        ui.createElement(component, props),
      ),
    )

  const todayAndroid = render(ui.Today, {}, { caps: androidCaps, keys })
  assert.match(todayAndroid, /Start recording/)
  assert.match(todayAndroid, /Sync from Drive/)
  assert.doesNotMatch(todayAndroid, /import-button/)

  const noCap = render(ui.Today, {}, { caps: { platform: 'other', capture: false, importTools: false }, keys })
  assert.doesNotMatch(noCap, /Start recording/)
  assert.match(noCap, /Sync from Drive/)
  assert.match(noCap, /Recording is unavailable on this device/)

  const importAndroid = render(ui.ImportSheet, { subjectId: db.subjects[0].id }, { caps: androidCaps, keys })
  assert.doesNotMatch(importAndroid, /winget|Windows Terminal/)
  assert.match(importAndroid, /Open Drive backups/)

  const settingsAndroid = render(ui.Settings, {}, { caps: androidCaps, keys, modal: 'keys' })
  assert.match(settingsAndroid, /Encrypted app storage keeps your keys on this phone/)
  assert.doesNotMatch(settingsAndroid, /Windows Credential Manager/)

  const todayDesktop = render(ui.Today, {}, { keys })
  assert.match(todayDesktop, /Start recording/)
  const settingsDesktop = render(ui.Settings, {}, { keys, modal: 'keys' })
  assert.match(settingsDesktop, /Windows Credential Manager/)

  const linuxCaps = { platform: 'linux', capture: true, importTools: true }
  const todayLinux = render(ui.Today, {}, { caps: linuxCaps, keys })
  assert.match(todayLinux, /Start recording/)
  assert.match(todayLinux, /import-button/)
  const settingsLinux = render(ui.Settings, {}, { caps: linuxCaps, keys, modal: 'keys' })
  assert.match(settingsLinux, /Encrypted local storage keeps your keys on this computer/)
  assert.doesNotMatch(settingsLinux, /Windows Credential Manager/)
})

test('patch-android configures Android 17 microphone foreground service, notifications, and marker bridge', () => {
  const xml = `<manifest xmlns:android="http://schemas.android.com/apk/res/android">\n    <application android:label="moose">\n    </application>\n</manifest>`
  const once = patchManifest(xml)
  assert.match(once, /android\.permission\.RECORD_AUDIO/)
  assert.match(once, /android\.permission\.FOREGROUND_SERVICE"/)
  assert.match(once, /android\.permission\.FOREGROUND_SERVICE_MICROPHONE/)
  assert.match(once, /android\.permission\.POST_NOTIFICATIONS/)
  assert.match(once, /android\.permission\.WAKE_LOCK/)
  assert.match(once, /android\.permission\.VIBRATE/)
  assert.match(once, /android\.hardware\.microphone/)
  assert.match(once, /android:name="\.RecordingService"/)
  assert.match(once, /android:exported="false"/)
  assert.match(once, /android:foregroundServiceType="microphone"/)
  assert.equal(patchManifest(once), once)

  const kt = `package io.github.iseriviolet.moose\n\nclass MainActivity : TauriActivity()\n`
  const patched = patchMainActivity(kt)
  assert.match(patched, /package io\.github\.iseriviolet\.moose/)
  assert.match(patched, /class MainActivity : TauriActivity\(\)/)
  assert.match(patched, /Manifest\.permission\.RECORD_AUDIO/)
  assert.match(patched, /Manifest\.permission\.POST_NOTIFICATIONS/)
  assert.match(patched, /Build\.VERSION_CODES\.TIRAMISU/)
  assert.match(patched, /override fun onWebViewCreate/)
  assert.match(patched, /addJavascriptInterface\(MooseAndroidBridge\(this\), "MooseAndroid"\)/)
  assert.match(patched, /fun startRecordingServiceWithOptions/)
  assert.match(patched, /moose:android-markers/)

  const service = generateRecordingService('io.github.iseriviolet.moose')
  assert.match(service, /package io\.github\.iseriviolet\.moose/)
  assert.match(service, /FOREGROUND_SERVICE_TYPE_MICROPHONE/)
  assert.match(service, /START_NOT_STICKY/)
  assert.match(service, /FLAG_IMMUTABLE/)
  assert.match(service, /PARTIAL_WAKE_LOCK/)
  assert.match(service, /ACTION_MARK/)
  assert.match(service, /SensorEventListener/)
  assert.match(service, /TYPE_LINEAR_ACCELERATION/)
  assert.match(service, /TYPE_ACCELEROMETER/)
  assert.match(service, /TYPE_GYROSCOPE/)
  assert.match(service, /abs\(lz\)/)
  assert.match(service, /triggerHapticFeedback/)
  assert.match(service, /EXTRA_BACK_TAP_HAPTICS/)
  assert.match(service, /EXTRA_BACK_TAP_SENSITIVITY/)
  assert.match(service, /1 -> "confused"/)
  assert.match(service, /2 -> "key_concept"/)
  assert.match(service, /else -> "exam_hint"/)
  assert.match(service, /"confused"/)
  assert.match(service, /"exam_hint"/)
  assert.match(service, /"key_concept"/)
})

test('backTapConfig defaults to enabled with light haptics and medium sensitivity, and renders on Android only', () => {
  assert.deepEqual(androidBridge.backTapConfig(), {
    backTapEnabled: true,
    backTapHaptics: true,
    backTapSensitivity: 'medium',
  })
  assert.deepEqual(
    androidBridge.backTapConfig({ backTapEnabled: false, backTapHaptics: false, backTapSensitivity: 'low' }),
    { backTapEnabled: false, backTapHaptics: false, backTapSensitivity: 'low' },
  )
  const db = model.seed()
  const render = (component, props = {}, overrides = {}) =>
    ui.renderToStaticMarkup(
      ui.createElement(
        ui.Context.Provider,
        { value: mockStore(db, overrides) },
        ui.createElement(component, props),
      ),
    )
  const androidSettings = render(ui.Settings, {}, { caps: { platform: 'android', capture: true, importTools: false } })
  assert.match(androidSettings, /Back-tap markers/)
  assert.match(androidSettings, /Light vibration feedback/)
  const desktopSettings = render(ui.Settings, {}, { caps: { platform: 'windows', capture: true, importTools: true } })
  assert.doesNotMatch(desktopSettings, /Back-tap markers/)
})

test('applyAndroidMarkers appends notification markers with exact timestamps and ignores empty sessions', () => {
  const db = model.seed()
  const pending = [{ kind: 'confused', atMs: 1700000015000, elapsedSec: 15.4 }]
  assert.equal(androidBridge.applyAndroidMarkers(db, pending), db)

  const withSession = { ...db, session: model.startSession(db, 'calc', new Date(1700000000000)) }
  const next = androidBridge.applyAndroidMarkers(withSession, pending)
  assert.equal(next.session.markers.length, 1)
  assert.equal(next.session.markers[0].kind, 'confused')
  assert.equal(next.session.markers[0].timestampSec, 15.4)
  assert.equal(next.session.markers[0].lectureId, withSession.session.lecture.id)
})

test('editTranscriptSegment persists inline edits, validates segments, and survives withTranscript refreshes', () => {
  const db = model.seed()
  const lec = { ...db.lectures[0], id: 'rec-edit-1', status: 'queued_transcribe', durationSec: 60 }
  const segs = [
    { id: 'seg-1', lectureId: lec.id, startSec: 0, endSec: 20, text: 'Turn the Phenom right now.' },
    { id: 'seg-2', lectureId: lec.id, startSec: 20, endSec: 40, text: 'Second sentence.' },
  ]
  const base = { ...db, lectures: [lec, ...db.lectures], transcripts: { ...db.transcripts, [lec.id]: segs } }

  // Blank or control-only input is ignored
  assert.equal(desktop.editTranscriptSegment(base, lec.id, 'seg-1', '   \n\t '), base)

  const edited = desktop.editTranscriptSegment(base, lec.id, 'seg-1', '  Turn the fan on\nright now.  ')
  assert.equal(edited.transcripts[lec.id][0].text, 'Turn the fan on right now.')
  assert.equal(edited.transcripts[lec.id][0].edited, true)
  assert.doesNotThrow(() => native.checkedStudy(edited))

  // Invalid non-boolean edited field fails validation
  const bad = JSON.parse(JSON.stringify(edited))
  bad.transcripts[lec.id][0].edited = 'yes'
  assert.throws(() => native.checkedStudy(bad))

  // Partial-to-ready merge keeps edited segment text
  const rawReady = [
    ...segs,
    { id: 'seg-3', lectureId: lec.id, startSec: 40, endSec: 60, text: 'Final chunk.' },
  ]
  const ready = desktop.withTranscript(edited, {
    status: { lectureId: lec.id, state: 'finished', durationSec: 60, chunks: 2, completed: 2, error: null, transcribe: true, language: 'en-US' },
    segments: rawReady,
  })
  assert.equal(ready.lectures[0].status, 'ready')
  assert.equal(ready.transcripts[lec.id].length, 3)
  assert.equal(ready.transcripts[lec.id][0].text, 'Turn the fan on right now.')
  assert.equal(ready.transcripts[lec.id][0].edited, true)
  assert.equal(ready.transcripts[lec.id][2].text, 'Final chunk.')

  // Ready refresh with raw sidecar text must never overwrite edited transcript
  const refreshed = desktop.withTranscript(ready, {
    status: { lectureId: lec.id, state: 'finished', durationSec: 60, chunks: 2, completed: 2, error: null, transcribe: true, language: 'en-US' },
    segments: rawReady,
  })
  assert.equal(refreshed, ready)

  // Sample lecture edits override bundled text via model.transcript()
  const sampleId = db.lectures[0].id
  const sampleSeg = model.transcript(db, sampleId)[0]
  const sampleEdited = desktop.editTranscriptSegment(db, sampleId, sampleSeg.id, 'Corrected sample line.')
  assert.equal(model.transcript(sampleEdited, sampleId)[0].text, 'Corrected sample line.')
})

test('themes, Settings Preferences/API keys/Backups, Auto backup, and Danger Zone render cleanly', async () => {
  const db = model.seed()
  const themeIds = model.THEMES.map((t) => t.id)
  assert.deepEqual(themeIds, ['dark', 'light', 'nord', 'gruvbox', 'everforest', 'mist'])

  // library.load() accepts all 6 themes and rejects unknown themes
  for (const theme of themeIds) {
    const body = JSON.stringify({ ...db, settings: { ...db.settings, theme } })
    const loader = native.createLibrary(async () => ({ revision: 1, body, canUndo: false }))
    const loaded = await loader.load()
    assert.equal(loaded.settings.theme, theme)
  }
  const badLoader = native.createLibrary(async () => ({
    revision: 1,
    body: JSON.stringify({ ...db, settings: { ...db.settings, theme: 'neon' } }),
    canUndo: false,
  }))
  await assert.rejects(() => badLoader.load(), (e) => e === 'invalid')

  const multiKeys = {
    deepgram: true,
    openrouter: true,
    google: true,
    openai: false,
    anthropic: true,
    groq: false,
    persistent: true,
  }
  const render = (component, overrides = {}) =>
    ui.renderToStaticMarkup(
      ui.createElement(
        ui.Context.Provider,
        { value: mockStore(db, overrides) },
        ui.createElement(component),
      ),
    )

  // Preferences: all 6 theme cards, provider + single model dropdown with DeepSeek v4.1 Flash, no Reset/Start fresh here
  const prefsHtml = render(ui.Settings, { modal: 'settings', keys: multiKeys })
  for (const t of model.THEMES) {
    assert.match(prefsHtml, new RegExp(t.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  }
  assert.match(prefsHtml, /DeepSeek V4\.1 Flash/)
  assert.match(prefsHtml, /Custom model ID…/)
  assert.doesNotMatch(prefsHtml, /Start fresh/)

  // API keys: single Provider dropdown + status pills for configured providers
  const keysHtml = render(ui.Settings, { modal: 'keys', keys: multiKeys })
  assert.match(keysHtml, /class="provider-pills"/)
  assert.match(keysHtml, /provider-pill configured/)
  assert.match(keysHtml, /Google AI Studio/)
  assert.match(keysHtml, /Anthropic/)
  assert.match(keysHtml, /AES-256-GCM encrypted Drive backups/)

  // Backups: Auto backup toggle + Danger zone with Start fresh
  const syncHtml = render(ui.Settings, { modal: 'sync', keys: multiKeys })
  assert.match(syncHtml, /class="auto-backup-card"/)
  assert.match(syncHtml, /Auto backup/)
  assert.match(syncHtml, /class="danger-zone"/)
  assert.match(syncHtml, /Start fresh \(clear sample classes\)/)

  // script_update error maps cleanly
  assert.match(native.problem('script_update'), /Update your Google Apps Script \(Code\.gs\)/)
})

test('importScheduleBatch, parseIcsSchedule, saveLectureVisuals, and replaceLastAssistantAnswer work end-to-end', () => {
  const db = model.seed()

  // ICS parsing + batch import
  const ics = [
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT',
    'SUMMARY:Linear Algebra',
    'LOCATION:Room C-102',
    'DTSTART:20260907T140000',
    'DTEND:20260907T153000',
    'RRULE:FREQ=WEEKLY;BYDAY=MO,WE',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n')
  const parsed = ui.parseIcsSchedule(ics)
  assert.equal(parsed.subjects.length, 1)
  assert.equal(parsed.subjects[0].name, 'Linear Algebra')
  assert.equal(parsed.slots.length, 2)
  assert.deepEqual(parsed.slots.map((s) => s.weekday), [1, 3])

  // Include one conflicting slot overlapping existing db.slots[0]
  const clash = db.slots[0]
  const existingSubj = db.subjects.find((s) => s.id === clash.subjectId)
  const batchRes = desktop.importScheduleBatch(db, {
    subjects: parsed.subjects,
    slots: [
      ...parsed.slots,
      { subjectName: existingSubj.name, weekday: clash.weekday, startTime: clash.startTime, endTime: clash.endTime },
    ],
  })
  assert.equal(batchRes.addedSubjects, 1)
  assert.equal(batchRes.addedSlots, 2)
  assert.equal(batchRes.skippedConflicts, 1)
  assert.doesNotThrow(() => native.checkedStudy(batchRes.db))

  // saveLectureVisuals dedupes, appends brief bullet, and passes checkedStudy
  const lecId = db.lectures[0].id
  const vis = {
    id: 'wb-1',
    kind: 'plot2d',
    title: 'Board parabola',
    spec: JSON.stringify({ xRange: [-2, 2], yRange: [0, 4], curves: [{ expr: 'x^2', label: 'f(x)', color: 'moss' }] }),
  }
  const withVis = desktop.saveLectureVisuals(db, lecId, [vis, vis], 'Vertex at $(0, 0)$')
  const updatedLec = withVis.lectures.find((l) => l.id === lecId)
  assert.equal(updatedLec.visuals.length, 1)
  assert.ok(updatedLec.briefBullets.includes('Vertex at $(0, 0)$'))
  assert.doesNotThrow(() => native.checkedStudy(withVis))

  // replaceLastAssistantAnswer replaces assistant reply in place without duplicating user bubble
  const tid = 'retry-thread'
  const asked = desktop.appendAnswer(db, { subjectId: 'calc' }, tid, 'Explain limits', {
    contentMd: 'First draft answer.',
    citations: [],
  })
  const userMsg = asked.messages.find((m) => m.threadId === tid && m.role === 'user')
  const retried = desktop.replaceLastAssistantAnswer(asked, tid, userMsg.id, {
    contentMd: 'Improved retry answer.',
    citations: [],
  })
  const threadMsgs = retried.messages.filter((m) => m.threadId === tid)
  assert.equal(threadMsgs.length, 2)
  assert.equal(threadMsgs[0].id, userMsg.id)
  assert.equal(threadMsgs[1].contentMd, 'Improved retry answer.')
})

test('TodayMark renders a custom SVG icon and main.tsx removes header light-mode toggle', async () => {
  const { readFileSync } = await import('node:fs')
  const markHtml = ui.renderToStaticMarkup(ui.createElement(ui.TodayMark))
  assert.match(markHtml, /<svg[^>]*viewBox="0 0 24 24"/)
  const mainSrc = readFileSync('src/main.tsx', 'utf8')
  assert.match(mainSrc, /TodayMark/)
  assert.doesNotMatch(mainSrc, /\bSun\b|\bMoon\b|Switch to light|Switch to dark/)
  assert.match(mainSrc, /className="sidebar-foot-actions"/)
  assert.match(mainSrc, /className="autosync-overlay"/)
})
