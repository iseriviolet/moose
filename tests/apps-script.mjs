// Run the shipped Apps Script under Node with a private in-memory Drive double.
// Never read a credential, open a network connection, or touch the user's files.
import {createHmac} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import {fileURLToPath} from 'node:url'

export const mac = (key,body) => createHmac('sha256',key).update(body).digest()
export function mock(key) {
  const files = new Map()
  const properties = new Map([['MOOSE_SIGNING_KEY',key]])
  const stats = {writes:0, reads:0, fetches:0, lock:true, locked:false}
  const host = {
    PropertiesService:{getScriptProperties:()=>({
      getProperty:k=>properties.get(k)??null,
      setProperty:(k,v)=>properties.set(k,v),
    })},
    ContentService:{MimeType:{JSON:'json'},createTextOutput:value=>({setMimeType:()=>value})},
    LockService:{getScriptLock:()=>({
      tryLock:()=>stats.lock && !stats.locked && (stats.locked=true),
      releaseLock:()=>{stats.locked=false},
    })},
    Utilities:{
      Charset:{UTF_8:'UTF-8'},base64Encode:data=>Buffer.from(data).toString('base64'),
      computeHmacSha256Signature:(data,key)=>mac(key,data),
      newBlob:(body,type,name)=>({body,type,name}),
    },
    Drive:{Files:{
      create(meta,media) {
        stats.writes++
        const id='mock_'+stats.writes
        const file={id,...meta,trashed:false,ownedByMe:true,shared:false,body:media?.body,
          createdTime:new Date().toISOString(),size:String(media?.body.length || 0)}
        files.set(id,file)
        return file
      },
      get(id){stats.reads++;if(!files.has(id))throw Error('missing');return files.get(id)},
      list({q,pageToken}){
        stats.reads++
        const id=q.split("'")[1]
        const all=[...files.values()].filter(f=>!f.trashed && f.parents?.includes(id))
        const index=Number(pageToken ?? 0)
        return {files:all.slice(index,index+2),nextPageToken:index+2<all.length?String(index+2):undefined}
      },
      remove(id){
        stats.writes++
        if(!files.has(id))throw Error('missing')
        if(stats.failRemove)throw Error('remove_denied')
        files.delete(id)
      },
      update(meta,id){
        stats.writes++
        if(!files.has(id))throw Error('missing')
        Object.assign(files.get(id),meta)
        return files.get(id)
      },
    }},
    ScriptApp:{getOAuthToken:()=> 'mock'},
    UrlFetchApp:{fetch:(url,opts)=>{
      stats.fetches++
      const match=/^https:\/\/www\.googleapis\.com\/drive\/v3\/files\/(mock_\d+)\?alt=media$/.exec(url)
      if (!match || opts.followRedirects!==false || opts.headers.Authorization !== 'Bearer mock') throw Error('unexpected request')
      return {getResponseCode:()=>200,getContentText:()=>files.get(match[1]).body}
    }},
  }
  const script=readFileSync(new URL('../bridge/Code.gs',import.meta.url),'utf8')
  runInNewContext(script,host)
  return {files,properties,stats,setup:host.setup,
    post:env=>JSON.parse(host.doPost({postData:{contents:JSON.stringify(env)}}))}
}
// Optional stdin harness lets the Rust test sign a request, round-trip through
// the actual script in this mock, then authenticate and decrypt the response.
if(process.argv[1]===fileURLToPath(import.meta.url)) {
  const {key,requests}=JSON.parse(readFileSync(0,'utf8'))
  const harness=mock(key)
  process.stdout.write(JSON.stringify(requests.map(harness.post)))
}
