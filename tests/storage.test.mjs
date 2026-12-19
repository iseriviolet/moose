import assert from 'node:assert/strict'
import {test} from 'node:test'
import {build} from 'esbuild'

const bundle = await build({entryPoints:['src/native.ts'],bundle:true,write:false,format:'esm',
  platform:'node',define:{__AUDIO__:'{}'}})
const {createLibrary,checkedStudy,loadAudio,loadVideo,createMedia} = await import('data:text/javascript;base64,'+
  Buffer.from(bundle.outputFiles[0].contents).toString('base64'))

function harness() {
  const row = {revision:0,body:null,canUndo:false,previous:null}
  const writes = []
  async function call(cmd,args) {
    if (cmd === 'library_read') return {...row}
    if (cmd === 'library_previous') return JSON.parse(row.previous)
    if (cmd === 'library_write') {
      await new Promise(r=>setTimeout(r,2))
      if (args.expected !== row.revision) throw 'conflict'
      if (args.restore) { row.previous=row.body; row.canUndo=true }
      row.body=args.body
      writes.push(args)
      return ++row.revision
    }
    if (cmd === 'bridge_upload') return args.expected
    throw new Error('unplanned request')
  }
  return {db:createLibrary(call),call,row,writes}
}
test('cold start seeds once, saves in order, and waits for edits before a backup',async()=>{
  const {db,call,row,writes}=harness()
  const initial=await db.load()
  assert.equal(initial.sync.driveUsedBytes,0)
  assert.equal(initial.settings.googleDriveConnected,false)
  await db.save(initial)
  assert.equal(writes.length,1)
  const other={...initial,compact:true}
  const changed={...other,settings:{...other.settings,theme:'light'}}
  const [, ,revision]=await Promise.all([db.save(other),db.save(changed),db.backup()])
  assert.equal(revision,3)
  assert.deepEqual(writes.map(w=>w.expected),[0,1,2])
  const reopened=await createLibrary(call).load()
  assert.deepEqual(reopened,changed)
  assert.equal(row.revision,3)
})
test('damaged local data is never replaced by sample lessons',async()=>{
  const {db,row,writes}=harness()
  row.revision=1
  row.body='{corrupt'
  await assert.rejects(db.load(),e=>e==='invalid')
  assert.equal(writes.length,0)
})
test('restoring only replaces study fields and allows local undo',async()=>{
  const {db}=harness()
  const initial=await db.load()
  const copy=checkedStudy({...initial,slots:[],settings:{theme:'light'},pairing:'fixture'})
  assert.ok(!Object.hasOwn(copy,'settings') && !Object.hasOwn(copy,'pairing'))
  const restored=await db.restore(initial,copy)
  assert.equal(restored.slots.length,0)
  assert.deepEqual(restored.settings,initial.settings)
  assert.ok(db.canUndo())
  assert.deepEqual(await db.restore(restored,(await db.preview()).data),initial)
})
test('in-progress capture is checkpointed as paused and blocks restores',async()=>{
  const {db,row}=harness()
  const initial=await db.load()
  const active={...initial,session:{runningSince:Date.now()-5000,elapsed:2,markers:[],lecture:initial.lectures[0]}}
  await db.save(active)
  assert.equal(JSON.parse(row.body).session.runningSince,null)
  assert.ok(JSON.parse(row.body).session.elapsed>=7)
  await assert.rejects(db.restore(active,checkedStudy(initial)),e=>e==='session')
})
test('dangling references, overlapping slots, and invalid archives cannot restore',async()=>{
  const {db}=harness()
  const initial=await db.load()
  for (const patch of [{slots:[...initial.slots,{...initial.slots[0],id:'duplicate'}]},
    {markers:[{id:'m',lectureId:'missing'}]},{samples:{missing:'unknown'}},{messages:null}]){
    assert.throws(()=>checkedStudy({...initial,...patch}))
  }
})

test('m1 library, old backup, custom lecture and empty reset roundtrip',async()=>{
  const {db,row,call}=harness()
  const old=await db.load()
  delete old.transcripts
  row.body=JSON.stringify(old)
  const upgraded=createLibrary(call)
  const live=await upgraded.load()
  assert.deepEqual(live,{...old,transcripts:{}})
  const clean=checkedStudy({subjects:[],slots:[],lectures:[],markers:[],threads:[],messages:[]})
  assert.deepEqual(clean.samples,{})
  const blank=await upgraded.restore(live,clean)
  assert.equal((await createLibrary(call).load()).subjects.length,0)
  const subject={...old.subjects[0],id:'custom',name:'Direito',language:'pt-BR',glossaryTerms:['habeas corpus']}
  const lecture={...old.lectures[0],subjectId:'custom',id:'real',durationSec:302}
  const seg={id:'line',lectureId:'real',startSec:300.2,endSec:301.7,text:'A constituição'}
  const real={...blank,subjects:[subject],lectures:[lecture],transcripts:{real:[seg]}}
  await upgraded.save(real)
  assert.deepEqual(await createLibrary(call).load(),real)
  const legacyRestore=await upgraded.restore(real,checkedStudy(old))
  assert.deepEqual(legacyRestore.transcripts,{})
  assert.deepEqual((await upgraded.preview()).data,checkedStudy(real))
  for(const entry of [{lectureId:'other'},{startSec:-1},{endSec:300},{endSec:1000},{text:null}]){
    assert.throws(()=>checkedStudy({...real,transcripts:{real:[{...seg,...entry}]}}))
  }
  assert.throws(()=>checkedStudy({...real,transcripts:{other:[seg]}}))
  assert.throws(()=>checkedStudy({...real,subjects:[{...subject,glossaryTerms:[23]}]}))
})
test('playback combines native chunks into one seekable mono WAV without a network request',async()=>{
 const blob=await loadAudio('local',async(cmd,args)=>{
   assert.equal(args.lectureId,'local')
   if(cmd==='recording_status')return {lectureId:'local',state:'finished',durationSec:0.000125,chunks:2,completed:0,error:null,transcribe:false,language:'pt-BR'}
   assert.equal(cmd,'audio_chunk')
   return Uint8Array.from([1,args.index+3]).buffer
 })
 const data=Buffer.from(await blob.arrayBuffer())
 assert.equal(data.toString('ascii',0,4),'RIFF')
 assert.equal(data.toString('ascii',8,12),'WAVE')
 assert.equal(data.readUInt32LE(24),16000)
 assert.equal(data.readUInt32LE(40),4)
 assert.deepEqual([...data.slice(44)],[1,3,1,4])
 await assert.rejects(loadAudio('x',async()=>({lectureId:'x',state:'paused',durationSec:0,chunks:0,completed:0,error:null,transcribe:false,language:'pt-BR'})),e=>e==='no_audio')
})
test('tutor and brief wait for committed revision and never trigger a backup',async()=>{
 const {call}=harness()
 const seen=[]
 const db=createLibrary(async(cmd,args)=>{
   if(['tutor_ask','lecture_brief'].includes(cmd)){seen.push([cmd,args]);return {}}
   assert.notEqual(cmd,'bridge_upload')
   return call(cmd,args)
 })
 const current=await db.load()
 const save=db.save({...current,compact:!current.compact})
 await Promise.all([save,db.ask({question:'why?'}),db.brief('l',undefined,true)])
 assert.deepEqual(seen,[['tutor_ask',{expected:2,request:{question:'why?'}}],
   ['lecture_brief',{expected:2,lectureId:'l',provider:undefined,model:undefined,localOnly:true}]])
 const cancelled=[]
 const dbCancel=createLibrary(async(cmd,args)=>{
   if(cmd==='tutor_cancel'){cancelled.push(args);return}
   return call(cmd,args)
 })
 await dbCancel.cancelAsk('req-1')
 assert.deepEqual(cancelled,[{requestId:'req-1'}])
})

test('delete saves first, removes only the matching audio and keeps chat references valid',async()=>{
 const {call,row}=harness()
 const deleted=[]
 const db=createLibrary(async(cmd,args)=>{
   if(cmd!=='audio_delete')return call(cmd,args)
   assert.ok(!JSON.parse(row.body).lectures.some(l=>l.id===args.lectureId))
   deleted.push(args.lectureId)
 })
 const current=await db.load()
 const id=current.lectures[0].id
 const {next,audioError}=await db.deleteLecture(current,id)
 assert.deepEqual(deleted,[id])
 assert.equal(audioError,null)
 assert.ok(!Object.hasOwn(next.samples,id))
 assert.equal(checkedStudy(next).lectures.length,current.lectures.length-1)
 row.revision++
 await assert.rejects(db.deleteLecture(next,next.lectures[0].id),e=>e==='conflict')
 assert.deepEqual(deleted,[id])
})


test('opus playback joins transport bytes without a WAV header or a second Ogg stream',async()=>{
 const parts=[new Uint8Array([79,103,103,83,1]), new Uint8Array([2,3,4])]
 const blob=await loadAudio('lecture', async(cmd,args)=>{
   if(cmd==='recording_status') return {state:'finished',chunks:12,mimeType:'audio/ogg',playbackParts:2}
   assert.equal(cmd,'audio_chunk')
   return parts[args.index].buffer
 })
 assert.equal(blob.type,'audio/ogg')
 assert.deepEqual([...new Uint8Array(await blob.arrayBuffer())],[79,103,103,83,1,2,3,4])
})

test('imports pass per-video language and mode only to native commands',async()=>{
 const seen=[]
 const media=createMedia(async(cmd,args)=>seen.push([cmd,args]))
 const url='https://youtu.be/abcdEF12_-3'
 const youtube={url,lectureId:'incoming',language:'en',mode:'captions'}
 const file={lectureId:'other',filePath:'C:\\test.wav',language:'pt-BR',mode:'audio_only'}
 await media.toolsStatus()
 await media.youtubeProbe(url)
 await media.youtubeImport(youtube)
 await media.fileImport(file)
 assert.deepEqual(seen,[['media_tools_status',undefined],['youtube_probe',{url}],
  ['youtube_import',{options:youtube}],['file_import',{options:file}]])
})

test('old libraries, manual backups and optional import metadata round trip',async()=>{
 const {db,call}=harness()
 const m2=await db.load()
 const m1=structuredClone(m2)
 delete m1.transcripts
 assert.deepEqual(checkedStudy(m1).transcripts,{})
 const next=structuredClone(m2)
 const fields={sourceKind:'youtube',language:'pt-BR',sourceChannel:'Class',
   sourceUrl:'https://www.youtube.com/watch?v=abcdEF12_-3',transcriptSource:'youtube_captions'}
 Object.assign(next.lectures[0],fields)
 await db.save(next)
 assert.deepEqual((await createLibrary(call).load()).lectures[0],next.lectures[0])
 const study=checkedStudy(next)
 assert.deepEqual(checkedStudy(JSON.parse(JSON.stringify(study))),study)
 await db.restore(next,checkedStudy(m1))
 assert.deepEqual((await db.preview()).data.lectures[0],next.lectures[0])
 for(const invalid of [{sourceUrl:'javascript:alert(1)'},{sourceKind:'unknown'},{language:' '},
     {transcriptSource:'other'},{filePath:'private'},{sourceChannel:3}]){
    assert.throws(()=>checkedStudy({...next,lectures:next.lectures.map((l,i)=>i?l:{...l,...invalid})}))
 }
})

test('local video is assembled in order with its own MIME and validated part count',async()=>{
  for(const videoMimeType of ['video/mp4','video/webm']){
    const calls=[]
    const video=await loadVideo('sample',async(cmd,p)=>{
      assert.equal(p.lectureId,'sample')
      if(cmd==='recording_status')return {state:'finished',mimeType:'audio/ogg',chunks:1,videoMimeType,videoParts:2}
      assert.equal(cmd,'video_chunk')
      calls.push(p.index)
      return new Uint8Array([7,p.index]).buffer
    })
    assert.deepEqual(calls,[0,1])
    assert.equal(video.type,videoMimeType)
    assert.deepEqual([...new Uint8Array(await video.arrayBuffer())],[7,0,7,1])
  }
  for(const bad of [{videoParts:0},{videoParts:257},{videoParts:1.3},{state:'paused'},{videoMimeType:'audio/wav'}]){
    await assert.rejects(loadVideo('sample',async cmd=>{
      assert.equal(cmd,'recording_status')
      return {state:'finished',videoParts:1,videoMimeType:'video/mp4',...bad}
    }),e=>e==='no_video')
  }
})
test('caption-only reports never ask for binary audio or video',async()=>{
  const call=async cmd=>{
    assert.equal(cmd,'recording_status')
    return {state:'finished',chunks:1,completed:1,playbackParts:0}
  }
  await assert.rejects(loadAudio('sample',call),e=>e==='no_audio')
  await assert.rejects(loadVideo('sample',call),e=>e==='no_video')
})
