import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { build } from 'esbuild'

const {outputFiles} = await build({
  stdin: {
    contents: [
      "export * from './src/imports'",
      "export {checkedStudy, createLibrary} from './src/native'",
      "export {importLanguages} from './src/contract'",
      "export {withTranscript, markPlayback, blankStudy} from './src/desktop'",
      "export {seed, startSession, uid} from './src/model'",
      "export {createElement} from 'react'",
      "export {renderToStaticMarkup} from 'react-dom/server'",
      "export {Context, LectureRow} from './src/shared'",
      "export {ImportSheet, ImportModes, VideoInfo} from './src/ImportSheet'",
      "export {Reader} from './src/Reader'",
      "export {Today} from './src/Today'",
      "export {LibraryView} from './src/Shelf'",
    ].join('\n'),
    resolveDir:process.cwd(),
  },
  banner:{js:"import {createRequire} from 'node:module';const require=createRequire(" + JSON.stringify(import.meta.url) + ");"},
  bundle:true, write:false, format:'esm', platform:'node', jsx:'automatic',
  define:{'process.env.NODE_ENV':'"production"', __AUDIO__:'{}'},
})
const m = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'))

const video = {
  videoId:'abcdEF12_-3', title:'<img src=x onerror=alert(1)>', channel:'<script>Teacher</script>',
  sourceUrl:'https://www.youtube.com/watch?v=abcdEF12_-3', durationSec:601,
  manualCaptions:['en-GB', 'en-orig', 'en', 'fr'], autoCaptions:['EN-US', 'es-419'],
}
const chosen = {
  source:'youtube', probe:video, title:'  Edited lecture  ', lectureId:'imported', subjectId:'calc',
  language:'en-US', mode:'captions', glossaryTerms:['limit'],
}
function result(id, completed, language = 'en-US') {
  const durationSec = 601.739625
  return {
    status:{lectureId:id, state:'finished', durationSec, chunks:3, completed, error:null, transcribe:false, language},
    segments:completed ? [{lectureId:id, id:id + '-1', startSec:5, endSec:durationSec, text:'A limit.'}] : [],
  }
}
function view(Component, db, props = {}, store = {}) {
  const value = {db, page:{view:'library', id:''}, now:new Date(), chosen:'', keys:{deepgram:true},
    capture:{reports:{}, ready:true, orphans:[]}, ...store}
  return m.renderToStaticMarkup(m.createElement(m.Context.Provider, {value}, m.createElement(Component, props)))
}

test('caption preference is creator before auto, then exact, base, original and regional, ignoring case', () => {
  const probe = {...video, manualCaptions:['en-GB','EN-orig','EN','en-us']}
  const match = language => m.captionMatch(probe, language)
  assert.deepEqual(match('en-US'), {kind:'Creator captions', code:'en-us'})
  probe.manualCaptions.pop()
  assert.equal(match('en-US').code, 'EN')
  probe.manualCaptions.pop()
  assert.equal(match('en-US').code, 'EN-orig')
  probe.manualCaptions.pop()
  assert.equal(match('en-US').code, 'en-GB')
  assert.deepEqual(match('es'), {kind:'Auto-generated captions', code:'es-419'})
  assert.equal(match('pt-BR'), null)
  assert.equal(match('multi'), null)
  assert.equal(m.captionMatch({...video, manualCaptions:['PT']}, 'pt-BR').code, 'PT')
  assert.equal(m.captionMatch({...video, manualCaptions:['eng','ENGLISH'], autoCaptions:[]}, 'en'), null)
})

test('smart defaults keep the matching subject, then suggest supported creator or original automatic tracks', () => {
  assert.equal(m.suggestedLanguage('en-US', video), 'en-US')
  assert.equal(m.suggestedLanguage('es', video), 'es')
  assert.equal(m.suggestedLanguage('pt-BR', video), 'en')
  assert.equal(m.suggestedLanguage('pt-BR', {...video, manualCaptions:['zh', 'en-GB']}), 'en-GB')
  assert.equal(m.suggestedLanguage('pt-BR', {...video, manualCaptions:[], autoCaptions:['de', 'fr', 'en-orig']}), 'en')
  assert.equal(m.suggestedLanguage('PT-br', {...video, manualCaptions:[], autoCaptions:[]}), 'pt-BR')
  assert.equal(m.suggestedLanguage('it'), 'pt-BR')
  assert.equal(m.suggestedLanguage('it', {...video, manualCaptions:['it','fr-CA']}), 'fr')
  assert.deepEqual(Object.keys(m.languageNames), m.importLanguages)
  assert.ok(m.importLanguages.every(code => m.languageNames[code] && code !== m.languageNames[code]))
})

test('multi and missing tracks disable free captions with an explanation and never invoke a paid fallback', async () => {
  const db = m.seed()
  for (const language of ['multi','pt-BR']) {
    const html = view(m.ImportModes, db, {probe:video, language, mode:'audio_only'})
    assert.match(html, /type="radio" disabled=""[^>]*value="captions"/)
    assert.match(html, language === 'multi' ? /Captions need one language/ : /No captions for Portuguese/)
    await assert.rejects(m.prepareImport({...chosen, language}, {youtubeImport:assert.fail}), e => e === 'captions_missing')
  }
  const calls = []
  await assert.rejects(m.prepareImport(chosen, {youtubeImport: async options => {
    calls.push(options)
    throw 'caption_format'
  }}), e => e === 'caption_format')
  assert.deepEqual(calls, [{lectureId:'imported', language:'en-US', url:video.sourceUrl, mode:'captions'}])
})

test('glossary defaults follow the subject base and unsupported or mixed languages stay unchecked', () => {
  assert.equal(m.defaultGlossary('PT-br','pt-PT'), true)
  assert.equal(m.defaultGlossary('en','en-GB'), true)
  assert.equal(m.defaultGlossary('pt-BR','en'), false)
  assert.equal(m.defaultGlossary('pt-BR','multi'), false)
  const html = view(m.ImportModes, m.seed(), {mode:'deepgram', terms:2, include:false, language:'en'}, {keys:undefined})
  assert.match(html, /Include subject glossary terms/)
  assert.doesNotMatch(html, /type="checkbox"[^>]+checked/)
  assert.match(html, /Settings → API keys/)
  assert.doesNotMatch(html, /YouTube captions/)
})

test('caption imports use canonical metadata, precise native duration, complete segments and no sample mapping', async () => {
  const db = m.seed()
  const prepared = await m.prepareImport(chosen, {youtubeImport: async options => {
    assert.equal(options.url, video.sourceUrl)
    assert.equal(Object.hasOwn(options,'glossaryTerms'), false)
    return result(options.lectureId, 3, '')
  }})
  const saved = await m.saveImport(db, prepared, async next => m.checkedStudy(next))
  const l = saved.lectures[0]
  assert.equal(l.sourceUrl, video.sourceUrl)
  assert.equal(l.sourceChannel, video.channel)
  assert.equal(l.sourceKind, 'youtube')
  assert.equal(l.language, 'en-US')
  assert.equal(l.title, 'Edited lecture')
  assert.equal(l.transcriptSource, 'youtube_captions')
  assert.equal(l.status, 'ready')
  assert.equal(l.durationSec, 601.739625)
  assert.deepEqual(saved.transcripts[l.id], prepared.result.segments)
  assert.ok(!Object.hasOwn(saved.samples,l.id))
  assert.equal(db.transcripts[l.id], undefined)
  assert.equal(m.withTranscript(saved, prepared.result), saved)
  const html = view(m.VideoInfo, db, {probe:video}) + view(m.LectureRow, saved, {item:{...l, title:video.title}})
  assert.doesNotMatch(html, /<script>|<img /)
  assert.match(html, /&lt;script&gt;/)
  assert.match(html, /&lt;img /)
  assert.ok(html.indexOf('Creator captions') < html.indexOf('Auto-generated captions'))
  assert.match(html, /10:01/)
})

test('Explorer quotes, mixed separators, supported files and dotted titles normalize without leaking paths', async () => {
  const path = '  "C:\\Private\\Classes\\Aula 4.1.MKV"   '
  assert.equal(m.cleanPath(path), 'C:\\Private\\Classes\\Aula 4.1.MKV')
  assert.equal(m.fileTitle(path), 'Aula 4.1')
  assert.equal(m.fileTitle('/folder/Biologia avançada.webm'), 'Biologia avançada')
  for (const ext of ['mp3','m4a','wav','ogg','opus','flac','webm','mp4','mkv']) {
    assert.equal(m.supportedFile('D:\\Private\\lesson.' + ext), true)
  }
  assert.equal(m.supportedFile('D:\\Private\\track.mp3.exe'), false)
  const file = {source:'file', filePath:path, title:m.fileTitle(path), subjectId:'calc', lectureId:m.uid(),
    mode:'audio_only', language:'pt-BR', glossaryTerms:['derivada']}
  const prepared = await m.prepareImport(file, {fileImport: async options => {
    assert.deepEqual(options, {mode:'audio_only', filePath:m.cleanPath(path), language:'pt-BR', lectureId:file.lectureId})
    return result(options.lectureId, 0, 'pt-BR')
  }})
  assert.doesNotMatch(JSON.stringify(prepared), /filePath|Private/)
  const db = await m.saveImport(m.seed(), prepared, async next => m.checkedStudy(next))
  const l = db.lectures[0]
  assert.equal(l.sourceKind, 'file')
  assert.equal(l.status, 'queued_transcribe')
  assert.equal(l.transcriptSource, 'local')
  assert.equal(Object.hasOwn(l, 'sourceUrl'), false)
  assert.equal(Object.hasOwn(l, 'sourceChannel'), false)
  assert.doesNotMatch(JSON.stringify(db), /filePath|Private/)
  assert.throws(() => m.checkedStudy({...db, lectures:[{...l,filePath:''}, ...db.lectures.slice(1)]}), e => e === 'invalid')
  const later = m.withTranscript(db, result(l.id, 3, 'pt-BR'))
  assert.equal(later.lectures[0].transcriptSource, 'deepgram')
  assert.equal(later.lectures[0].status, 'ready')
  assert.doesNotThrow(() => m.checkedStudy(later))
})

test('Deepgram uses the selected language, sends terms only on opt-in, and accepts asynchronous chunks', async () => {
  for (const source of ['file','youtube']) {
    const selected = {...chosen, source, language:'multi', mode:'deepgram', filePath:'C:\\local.mp3',
      glossaryTerms:source === 'file' ? ['matrix'] : undefined}
    const call = async options => {
      assert.equal(options.language, 'multi')
      assert.equal(options.mode, 'deepgram')
      assert.equal(Object.hasOwn(options, 'filePath'), source === 'file')
      assert.equal(Object.hasOwn(options, 'glossaryTerms'), source === 'file')
      if (source === 'file') assert.deepEqual(options.glossaryTerms,['matrix'])
      return result(options.lectureId, 0, 'multi')
    }
    const prepared = await m.prepareImport(selected, {fileImport:call, youtubeImport:call})
    const db = await m.saveImport(m.seed(), prepared, async next => m.checkedStudy(next))
    const l = db.lectures[0]
    assert.equal(l.durationSec, 601.739625)
    assert.equal(l.language, 'multi')
    assert.equal(l.transcriptSource, 'deepgram')
    assert.equal(l.status, 'queued_transcribe')
    assert.equal(Object.hasOwn(l,'filePath'), false)
    const done = result(l.id, 3, 'multi')
    const complete = m.withTranscript(db, done)
    assert.equal(complete.lectures[0].status, 'ready')
    assert.deepEqual(complete.transcripts[l.id], done.segments)
    assert.doesNotThrow(() => m.checkedStudy(complete))
  }
})

test('retry after a SQLite failure reuses the import id and result once, preserving concurrent edits', async () => {
  let imports = 0
  const writes = []
  const db = m.seed()
  const lib = m.createLibrary(async (cmd, args) => {
    assert.equal(cmd, 'library_write')
    assert.equal(args.expected, 0)
    writes.push(JSON.parse(args.body))
    if (writes.length === 1) throw 'storage'
    return 1
  })
  const prepared = await m.prepareImport({...chosen, lectureId:m.uid()}, {youtubeImport:async options => {
    imports++
    return result(options.lectureId, 3, 'en')
  }})
  await assert.rejects(m.saveImport(db, prepared, lib.save), e => e === 'storage')
  assert.ok(!db.lectures.some(l => l.id === prepared.lecture.id))
  const current = {...db, compact:true, session:m.startSession(db, 'calc', new Date())}
  const saved = await m.saveImport(current, prepared, lib.save)
  assert.equal(imports, 1)
  assert.equal(writes.length, 2)
  assert.equal(writes[0].lectures[0].id, writes[1].lectures[0].id)
  assert.equal(saved.lectures[0].language, 'en')
  assert.equal(saved.compact, true)
  assert.equal(saved.lectures[0].lectureNumber, current.session.lecture.lectureNumber + 1)
  assert.deepEqual(saved.transcripts[prepared.lecture.id], prepared.result.segments)
  assert.doesNotThrow(() => m.checkedStudy(writes[1]))
  await assert.rejects(m.saveImport(saved, prepared, lib.save), e => e === 'lecture_id')
})

test('audio export names are safe on Windows and timestamp links never change the host or video', () => {
  for (const name of ['CON', '..\\a/b:"c*?<>|', '\u202e.EXE', '\u0000', 'Équations 🫎'.repeat(60), '   ... ']) {
    for (const ext of ['ogg','wav']) {
      const filename = m.audioFilename(name, ext)
      assert.doesNotMatch(filename, /[<>:"/\\|?*\p{Cc}\p{Cf}]/u)
      assert.ok(filename.startsWith('moose-') && filename.endsWith('.' + ext))
      assert.ok(filename.length <= 210 && !filename.includes('\ufffd'))
    }
  }
  assert.equal(m.audioFilename('Cálculo I', 'ogg'), 'moose-Cálculo I.ogg')
  assert.equal(m.youtubeLink(video.sourceUrl, 12.999), video.sourceUrl + '&t=12s')
  const short = 'https://youtu.be/abcdEF12_-3'
  assert.equal(m.youtubeLink(short, 73.1), short + '?t=73s')
  for (const time of [0, 0.9, -1, Infinity, NaN]) assert.equal(m.youtubeLink(short, time), short)
})

test('today, library, subject and empty states offer import and guide first subject creation', () => {
  const db = m.seed()
  const empty = {...db, ...m.blankStudy()}
  for (const component of [m.Today,m.LibraryView]) {
    assert.match(view(component, db), /import-button/)
    assert.match(view(component, empty), /import-button/)
  }
  const subject = view(m.LibraryView, {...empty, subjects:db.subjects}, {}, {page:{id:'phys'}})
  assert.equal(subject.match(/import-button/g)?.length, 2)
  assert.match(subject, /Record/)
  assert.match(view(m.ImportSheet, empty, {subjectId:''}), /Add a subject first/)
  const sheet = view(m.ImportSheet, db, {subjectId:'phys'})
  assert.match(sheet, /aria-selected="true"[^>]*>[\s\S]*YouTube link/)
  assert.match(sheet, /Audio \/ video file/)
  assert.match(sheet, /value="phys" selected=""/)
})

test('reader marks real playback, escapes metadata and suppresses Deepgram retry for every captions lecture', async () => {
  const pending = await m.prepareImport(chosen, {youtubeImport:async options => result(options.lectureId, 3)})
  const db = await m.saveImport(m.seed(), pending, async () => {})
  const id = pending.lecture.id
  let marked = db
  for (const kind of ['confused','exam_hint','key_concept']) marked = m.markPlayback(marked, id, kind, 22.25)
  assert.deepEqual(marked.lectures[0].markerCount, {confused:1, exam_hint:1, key_concept:1})
  assert.equal(marked.markers.at(-1).timestampSec, 22.25)
  assert.doesNotThrow(() => m.checkedStudy(marked))
  const render = transcriptSource => {
    const l = {...marked.lectures[0], transcriptSource, status:'queued_transcribe'}
    return view(m.Reader, {...marked, lectures:[l, ...marked.lectures.slice(1)]}, {}, {
      page:{view:'reader', id, at:0}, capture:{reports:{[id]:{chunks:3, completed:0, error:'key_missing'}}},
    })
  }
  globalThis.window = {innerWidth:1260}
  try {
    const html = render('youtube_captions')
    assert.match(html, /Copy YouTube link/)
    assert.match(html, /Save audio/)
    assert.match(html, /&lt;script&gt;Teacher/)
    assert.doesNotMatch(html, /Retry transcription|Transcribe now|API keys|href="https:|<script>/)
    assert.match(html, /Generate brief/)
    assert.match(html, /Ask tutor/)
    assert.match(html, /00:22/)
    assert.match(render('local'), /Transcribe now/)
    assert.match(render('deepgram'), /Retry transcription/)
  } finally {delete globalThis.window}
})

test('an unrelated or unfinished native result cannot be attached to a new lecture', async () => {
  for (const patch of [{lectureId:'other'}, {state:'paused'}]) {
    const snapshot = result(chosen.lectureId, 3)
    Object.assign(snapshot.status, patch)
    await assert.rejects(m.prepareImport(chosen, {youtubeImport:async () => snapshot}), e => e === 'lecture_id')
  }
  for (const filePath of ['C:\\audio.exe', '']) {
    await assert.rejects(m.prepareImport({...chosen, source:'file', filePath, mode:'audio_only'},
      {fileImport:assert.fail}), e => e === 'media_file')
  }
})

test('woodland import text, badges, input borders and focus rings have AA contrast in both themes', () => {
  const css = readFileSync('src/moose.css','utf8')
  const palette = {}
  const luminance = hex => hex.match(/../g).reduce((sum, channel, index) => {
    const c = parseInt(channel, 16) / 255
    const linear = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
    return sum + linear * [0.2126, 0.7152, 0.0722][index]
  }, 0)
  const themes = [...css.matchAll(/:root(?:\[data-theme='light'\])?\s*\{([^}]+)\}/g)]
  assert.equal(themes.length, 2)
  for (const [, declarations] of themes) {
    for (const [, name, hex] of declarations.matchAll(/--([\w-]+):\s*#([a-f\d]{6});/gi)) {
      palette[name] = luminance(hex)
    }
    function contrast(a,b,minimum) {
      const [dark, light] = [palette[a],palette[b]].sort((a,b)=>a-b)
      assert.ok((light + 0.05)/(dark + 0.05) >= minimum, a + ' on ' + b)
    }
    for (const bg of ['background','surface']) {
      for (const fg of ['foreground','foreground-secondary','accent-text','moss-text','clay-text','sage-text']) {
        contrast(fg,bg,4.5)
      }
      for (const fg of ['line','ring']) contrast(fg,bg,3)
    }
    contrast('primary-foreground','primary',4.5)
  }
})

test('the upgrade keeps the Windows identity, installer scope, and matching release versions', () => {
  const read = path => readFileSync(path, 'utf8')
  const config = JSON.parse(read('src-tauri/tauri.conf.json'))
  assert.equal(config.identifier, 'io.github.iseriviolet.moose')
  assert.equal(config.bundle.windows.nsis.installMode, 'currentUser')
  const version = JSON.parse(read('package.json')).version
  assert.equal(config.version, version)
  assert.equal(JSON.parse(read('package-lock.json')).packages[''].version, version)
  assert.ok(read('src-tauri/Cargo.toml').includes('version = "' + version + '"'))
  assert.ok(read('src-tauri/Cargo.lock').replaceAll('\r','').includes('name = "moose"\nversion = "' + version + '"'))
})

test('youtube audio opt-out propagates and playback-free transcripts reach ready',async()=>{
  for(const mode of ['captions','deepgram']){
    const pending=await m.prepareImport({...chosen,mode,keepAudio:false},{youtubeImport:async opt=>{
      assert.equal(opt.keepAudio,false)
      const t=result(opt.lectureId,3)
      t.status.playbackParts=0
      return t
    }})
    assert.equal(pending.lecture.mediaKind,'video')
    assert.equal(pending.lecture.status,'ready')
    assert.ok(!Object.hasOwn(pending.lecture,'keepAudio'))
    const db=await m.saveImport(m.seed(),pending,async()=>{})
    db.lectures[0].status='queued_transcribe'
    db.transcripts[chosen.lectureId]=[]
    const restored=m.withTranscript(db,pending.result)
    assert.equal(restored.lectures[0].status,'ready')
    assert.deepEqual(restored.transcripts[chosen.lectureId],pending.result.segments)
  }
})
test('local video is identified by the native track report, never just an extension',async()=>{
  for(const videoMimeType of [undefined,'video/webm','video/mp4']){
    const pending=await m.prepareImport({...chosen,source:'file',mode:'audio_only',filePath:'private.webm'},{
      fileImport:async opt=>{
        const t=result(opt.lectureId,0)
        if(videoMimeType)Object.assign(t.status,{videoMimeType,videoParts:1})
        return t
      },
    })
    assert.equal(pending.lecture.mediaKind,videoMimeType?'video':'audio')
    assert.ok(!JSON.stringify(pending).includes('private.webm'))
  }
})
