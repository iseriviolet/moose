// Run from the project root after npm run build. No server or credentials required.
import { strict as assert } from 'node:assert'
import { readFileSync, existsSync } from 'node:fs'
import { build } from 'esbuild'
import ts from 'typescript'
import { resolve } from 'node:path'

const read = path => readFileSync(path, 'utf8').replace(/\r\n/g, '\n')
const html = read('dist/index.html')
const js = read('dist/app.js')
const css = read('dist/app.css')
const csp = JSON.parse(read('src-tauri/tauri.conf.json')).app.security.csp
assert.match(csp, /default-src 'none'; script-src 'self';/)
assert.doesNotMatch(csp, /google|https:\s|unsafe-eval/)
assert.doesNotMatch(js, /script\.googleusercontent\.com/)
assert.match(html, /src="\.\/app.js"/)
assert.doesNotMatch(html, /<(?:link|script|audio|img)\b[^>]*\b(?:href|src)=["'](?:https?:)?\/\//i)
assert.ok((css.match(/data:font\/woff2;base64,/g) ?? []).length >= 2)
const lessons = JSON.parse(read('src/lessons.json'))
const sounds = {}
if (!existsSync('assets')) assert.doesNotMatch(js, /data:audio\/mpeg;base64,/)
else for (const lesson of lessons) {
  const data = readFileSync('assets/' + lesson.key + '.mp3')
  assert.ok(js.includes(data.toString('base64')), 'embedded audio for ' + lesson.key)
  sounds[lesson.key] = 'local:' + lesson.key
}

const spec = '../moose-planning/moose-backend-prototype-spec.md'
if (existsSync(spec)) {
  const types = read(spec).split('```ts\n')[1].split('\n```')[0].trim()
  // Every original export must still be assignable to its desktop equivalent.
  const legacy = resolve('legacy-contract.ts')
  const options = {strict:true, skipLibCheck:true, noEmit:true, target:ts.ScriptTarget.ES2022,
    module:ts.ModuleKind.ESNext, moduleResolution:ts.ModuleResolutionKind.Bundler}
  const host = ts.createCompilerHost(options)
  const get = host.getSourceFile.bind(host)
  const names = [...types.matchAll(/export (?:interface|type) (\w+)/g)].map(m=>m[1])
  assert.ok(names.length > 10)
  const probe = types + '\nimport type * as desktop from "./src/contract"\n' +
    names.map(n=>'declare const old'+n+': '+n+'; const next'+n+': desktop.'+n+' = old'+n+';').join('\n')
  host.getSourceFile = (f,...args) => resolve(f)===legacy
    ? ts.createSourceFile(f,probe,options.target,true) : get(f,...args)
  const program=ts.createProgram([legacy],options,host)
  const errors = ts.getPreEmitDiagnostics(program)
  assert.equal(errors.length,0,ts.formatDiagnostics(errors,host))
  console.log('desktop types accept the original planning contract')
}
const { outputFiles } = await build({
  entryPoints: ['src/model.ts'],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  define: { __AUDIO__: JSON.stringify(sounds) },
})
const m = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'))
const db = m.seed()
assert.equal(db.lectures.length, lessons.length)
assert.equal(db.sync.driveBudgetBytes, 300 * 1024 ** 3)
assert.ok(db.sync.driveUsedBytes < db.sync.driveBudgetBytes)
assert.deepEqual(m.providers.map(p => p.key), ['deepgram', 'local_desktop'])
assert.equal(db.useClock, true)
assert.equal(db.settings.transcriptionProvider, 'deepgram')
assert.equal(db.settings.transcriptionLanguage, 'pt-BR')
assert.equal(db.settings.tutorModel, 'deepseek/deepseek-v4.1-flash-1214')
const today = m.day(new Date(), 0, db.previewTime)
assert.equal(m.atSlot(db.slots, today).subjectId, 'calc')
assert.equal(m.atSlot(db.slots, m.day(today, 0, '11:30')), undefined)
assert.equal(m.atSlot(db.slots, m.day(today, 0, '13:00')).subjectId, 'phys')
for (const l of db.lectures) {
  const segments = m.segments(db, l.id)
  assert.equal(segments[0].startSec, 0)
  assert.equal(segments.at(-1).endSec, l.durationSec)
  assert.equal(m.sample(db, l.id).notes.length, segments.length)
  for (const [i, seg] of segments.entries()) {
    assert.ok(seg.endSec > seg.startSec && seg.text.length > 0)
    if (i > 0) assert.equal(seg.startSec, segments[i - 1].endSec)
  }
  const marks = db.markers.filter(v => v.lectureId === l.id)
  assert.deepEqual(l.markerCount, m.counts(marks))
  assert.equal(segments.flatMap(seg => m.markersHere(marks, seg)).length, marks.length)
  const answer = m.sampleConversation(db, 'What did we cover last class?', l).db.messages.at(-1)
  assert.ok(answer.citations.length > 0)
  for (const c of answer.citations) {
    assert.equal(c.lectureId, l.id)
    assert.equal(c.quote, segments.find(seg => seg.startSec === c.startSec).text)
  }
  assert.ok(JSON.parse(answer.visuals[0].spec))
}
const session = m.startSession(db, 'calc', today)
assert.equal(session.lecture.subjectId, 'calc')
assert.equal(session.lecture.status, 'recording')
assert.equal(db.session, null)
console.log('offline bundle, lesson timing, timetable, capture and citations passed')
