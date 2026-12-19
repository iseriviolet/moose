import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {randomBytes} from 'node:crypto'
import {mock,mac} from './apps-script.mjs'

function harness(){
  const key=randomBytes(32).toString('hex')
  const h=mock(key)
  const envelope=(overrides={})=>{
    const body=JSON.stringify({v:1,op:'list',rid:randomBytes(16).toString('hex'),ts:Date.now(),id:'',blob:'',...overrides})
    return {body,mac:mac(key,'moose.v1.request\n'+body).toString('base64')}
  }
  function run(env) {
    const out=h.post(env)
    if(!out.mac){assert.equal(out.error,'auth');return out}
    assert.equal(mac(key,'moose.v1.reply\n'+out.body).toString('base64'),out.mac)
    const response=JSON.parse(out.body)
    assert.equal(response.rid,JSON.parse(env.body).rid)
    assert.equal(h.stats.locked,false)
    return response
  }
  return {...h,envelope,run,send:r=>run(envelope(r))}
}
const put=()=>({op:'put',id:randomBytes(16).toString('hex'),blob:randomBytes(80).toString('base64')})
test('manifest is limited to app files and Google Drive downloads',()=>{
  const m=JSON.parse(readFileSync('bridge/appsscript.json'))
  assert.deepEqual(m.oauthScopes.map(s=>s.split('/').at(-1)),['drive.file','script.external_request'])
  assert.deepEqual(m.urlFetchWhitelist,['https://www.googleapis.com/drive/v3/files/'])
  assert.equal(m.dependencies.enabledAdvancedServices[0].version,'v3')
})
test('setup and checking an empty library write no Drive files',()=>{
  const h=harness()
  h.setup()
  assert.deepEqual(h.send().data,{count:0,bytes:0,versions:[]})
  assert.equal(h.stats.writes,0)
})
test('bad signatures, tampering, invalid operations, stale messages and malformed input are rejected before Drive access',()=>{
  const h=harness()
  const req=h.envelope(put())
  assert.equal(h.run({...req,mac:'invalid'}).error,'auth')
  assert.equal(h.run({...req,body:req.body+' '}).error,'auth')
  for(const data of [{ts:Date.now()-305000},{ts:Date.now()+305000},{op:'delete'},{op:'get',id:'../other'},
    {...put(),blob:'x'.repeat(2796244)},{...put(),blob:'=' .repeat(40)},{...put(),blob:'a'.repeat(39)+'!'}]){
    assert.equal(h.send(data).error,'auth')
  }
  h.properties.delete('MOOSE_SIGNING_KEY')
  assert.equal(h.run(req).error,'auth')
  assert.equal(h.stats.reads+h.stats.writes+h.stats.fetches,0)
})
test('append-only files, authenticated retrieval, replay rejection and pagination',()=>{
  const h=harness()
  const first=put(), once=h.envelope(first)
  assert.equal(h.run(once).data.bytes,first.blob.length)
  assert.equal(h.run(once).error,'auth')
  assert.equal(h.send(first).error,'changed')
  const other=put()
  assert.equal(h.send({op:'get',id:other.id}).error,'missing')
  for(let i=0;i<4;i++) h.send(put())
  const list=h.send().data
  assert.equal(list.count,5)
  assert.equal(list.bytes,5*first.blob.length)
  assert.equal(h.files.size,6)
  assert.ok(!JSON.stringify(list).includes('mock_'))
  assert.equal(h.send({op:'get',id:first.id}).data.blob,first.blob)
  assert.equal(h.stats.fetches,1)
})
test('busy, shared or missing folder and budget violations fail closed',()=>{
  const h=harness()
  h.stats.lock=false
  assert.equal(h.send(put()).error,'busy')
  h.stats.lock=true
  h.send(put())
  const [root,file]=h.files.values()
  file.size=String(300*1024**3)
  assert.equal(h.send(put()).error,'budget')
  file.shared=true
  assert.equal(h.send().error,'folder')
  root.shared=true
  assert.equal(h.send(put()).error,'folder')
  h.files.delete(root.id)
  assert.equal(h.send(put()).error,'folder')
  assert.equal(h.stats.writes,2)
})
test('foreign, moved or renamed files are never returned or fetched',()=>{
  const h=harness(), req=put()
  h.send(req)
  const [,file]=h.files.values()
  const get={op:'get',id:req.id}
  file.name='notes.txt'
  assert.equal(h.send(get).error,'missing')
  file.name='moose-'+req.id+'.v1'
  file.appProperties.moose='other'
  assert.equal(h.send(get).error,'missing')
  file.appProperties.moose='v1'
  file.parents=['unrelated']
  assert.equal(h.send(get).error,'missing')
  assert.equal(h.stats.fetches,0)
})
test('clear removes verified backups, handles empty folders, falls back to trash, and rejects invalid payloads',()=>{
  const h=harness()
  // Reject invalid clear payloads before any Drive access
  assert.equal(h.send({op:'clear',id:'0'.repeat(32)}).error,'auth')
  assert.equal(h.send({op:'clear',blob:'a'.repeat(40)}).error,'auth')
  assert.equal(h.stats.reads+h.stats.writes,0)

  // Clearing an empty/uncreated folder succeeds with zero writes
  assert.deepEqual(h.send({op:'clear'}).data,{cleared:0,bytes:0})
  assert.equal(h.stats.writes,0)

  // Put 3 backups and verify clear deletes all of them while leaving foreign files intact
  const reqs=[put(),put(),put()]
  for(const req of reqs) assert.equal(h.send(req).error,null)
  const root=[...h.files.values()].find(f=>f.appProperties?.moose==='root-v1')
  h.files.set('foreign_1',{id:'foreign_1',name:'notes.txt',parents:[root.id],trashed:false,ownedByMe:true,shared:false,mimeType:'text/plain',appProperties:{},size:'12',createdTime:new Date().toISOString()})
  const totalBytes=reqs.reduce((sum,r)=>sum+r.blob.length,0)
  assert.deepEqual(h.send({op:'clear'}).data,{cleared:3,bytes:totalBytes})
  assert.deepEqual(h.send().data,{count:0,bytes:0,versions:[]})
  assert.equal(h.files.has('foreign_1'),true)
  assert.equal(h.files.has(root.id),true)

  // Fallback to Drive.Files.update({trashed:true}, id) when remove fails
  const one=put()
  assert.equal(h.send(one).error,null)
  h.stats.failRemove=true
  assert.deepEqual(h.send({op:'clear'}).data,{cleared:1,bytes:one.blob.length})
  assert.deepEqual(h.send().data,{count:0,bytes:0,versions:[]})
  const trashed=[...h.files.values()].filter(f=>f.name==='moose-'+one.id+'.v1')
  assert.equal(trashed.length,1)
  assert.equal(trashed[0].trashed,true)
})
