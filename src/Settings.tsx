import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, KeyRound, LockKeyhole, Moon, Sun, Trash2 } from 'lucide-react'
import { DrivePanel } from './DrivePanel'
import { defaultLanguage, defaultModel, providers } from './model'
import { blankStudy, languages } from './desktop'
import { defaultCapabilities, problem, providerKeys } from './native'
import { Choice, go, Sheet, useStore } from './shared'
import type { AppSettings, Provider } from './contract'

function KeyField({provider,name,detail}:{provider:Provider;name:string;detail:string}) {
  const {keys,keyBusy,updateKeys}=useStore()
  const input=useRef<HTMLInputElement>(null)
  const [message,report]=useState('')
  const [remove,confirm]=useState(false)
  const configured=keys?.[provider]
  const busy=!!keyBusy
  async function run(action:'store'|'test'|'clear') {
    if (busy) return
    report('')
    confirm(false)
    try {
      const node=input.current!
      const request=action==='store' ? providerKeys.store(provider,node.value)
        : action==='test' ? providerKeys.test(provider) : providerKeys.clear(provider)
      node.value=''
      await updateKeys(provider,request)
      report(action==='test' ? 'Connection verified' : action==='clear' ? 'Key removed' : 'Saved on this device')
    } catch { /* The shared status reports only the mapped provider error. */ }
  }
  return <section className="keyfield" aria-label={name}>
    <div className="row between"><label htmlFor={provider}>{name} API key</label>
      <span className={'fine '+(configured?'green':'')}>{!keys?'Checking…':configured?'Configured':'Not configured'}</span>
    </div>
    <div className="fine">{detail}</div>
    <form className="row" autoComplete="off" onSubmit={e=>{e.preventDefault();void run('store')}}>
      <input id={provider} ref={input} type="password" spellCheck={false} autoCapitalize="off"
        autoComplete="new-password" required maxLength={1024} disabled={busy || !keys}
        placeholder={configured?'Enter a replacement key':'Paste your key here'}/>
      <button type="submit" className="primary" disabled={busy || !keys}>{configured?'Replace':'Save'}</button>
    </form>
    <div className="row between">
      <button className="text-link" disabled={busy||!configured} onClick={()=>void run('test')}>Test connection</button>
      {remove ? <div className="row">
        <button className="text-link error" disabled={busy} onClick={()=>void run('clear')}>Confirm removal</button>
        <button className="text-link" onClick={()=>confirm(false)}>Cancel</button>
      </div> : <button className="text-link" disabled={busy||!configured} onClick={()=>confirm(true)}>Remove</button>}
    </div>
    <div className="fine green" role="status">{keyBusy===provider?'Working…':message && <span className="row"><Check/>{message}</span>}</div>
  </section>
}

function DeviceKeys() {
  const {keys,keyError,checkKeys,keyBusy,caps = defaultCapabilities}=useStore()
  return <>
    <h3 className="row"><LockKeyhole/>Device keys</h3>
    <p>{!keys ? 'Checking the device vault…' : keys.persistent
      ? caps.platform === 'android'
        ? 'Encrypted app storage keeps your keys on this phone. They stay out of your library and Drive backups.'
        : caps.platform === 'linux'
          ? 'Encrypted local storage keeps your keys on this computer. They stay out of your library and Drive backups.'
          : 'Windows Credential Manager keeps your keys on this PC. They stay out of your library and Drive backups.'
      : 'Keys last only until you close this app. They stay out of your library and backups.'}</p>
    {keyError && <div className="notice error" role="alert">{keyError}
      <button className="text-link" disabled={!!keyBusy} onClick={checkKeys}>Check vault again</button></div>}
    <KeyField provider="deepgram" name="Deepgram" detail="Nova-3 · Lecture transcription"/>
    <KeyField provider="openrouter" name="OpenRouter" detail="Tutor answers and optional lecture briefs"/>
    <p className="fine">Testing checks a saved key with its provider. No lectures or audio are sent.</p>
  </>
}

function ModelSettings({set}:{set:(data:Partial<AppSettings>)=>void}) {
  const {db}=useStore()
  const active=db.settings.tutorModel || defaultModel
  const [custom,choose]=useState(active!==defaultModel)
  const [error,fail]=useState('')
  const [message,report]=useState('')
  return <>
    <h3>AI tutor</h3>
    <div className="form">
      <label>OpenRouter model
        <select value={custom?'custom':defaultModel} onChange={e=>{
          choose(e.target.value==='custom');fail('');report('')
          if(e.target.value===defaultModel)set({tutorModel:defaultModel})
        }}>
          <option value={defaultModel}>openrouter/free · $0 routing</option>
          <option value="custom">Custom model</option>
        </select>
      </label>
      {custom && <form onSubmit={e=>{
        e.preventDefault()
        const input=e.currentTarget.elements.namedItem('model') as HTMLInputElement
        const id=input.value.trim()
        if(!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._:+/-]+$/.test(id) || id.length>180 || /^sk-/i.test(id))
          return fail('Enter a model ID in provider/model format.')
        set({tutorModel:id})
        report('Model saved')
      }}>
        <label>Model ID
          <div className="row"><input name="model" required maxLength={180} autoComplete="off" spellCheck={false}
            defaultValue={active===defaultModel?'':active} placeholder="provider/model" onInput={()=>{fail('');report('')}}/>
            <button className="secondary" type="submit">Apply</button></div>
        </label>
        {error && <span role="alert" className="error">{error}</span>}
        <span className="fine" role="status">{message || 'In use · '+active}</span>
      </form>}
    </div>
    <p className="fine">Non-free models use your OpenRouter balance. Questions and selected study excerpts go to the chosen model when you ask.</p>
  </>
}

function Reset() {
  const {db,restore,choose,open,toast,locked,saveStatus,capture}=useStore()
  const [confirm,review]=useState(false)
  const [error,fail]=useState('')
  const blocked=!!db.session || locked || saveStatus!=='Saved locally' || !capture.ready || !!capture.orphans.length
  async function fresh(){
    if(blocked) return
    try {
      await restore(blankStudy())
      choose('')
      open(null)
      go('today')
      toast('Library cleared · Undo in Backups')
    } catch(e){fail(problem(e))}
  }
  if(!db.subjects.length && !db.threads.length) return null
  return <section className="reset-study">
    <h3>Study library</h3>
    {db.session || capture.orphans.length ? <p>Finish or discard the recording before starting fresh.</p> : null}
    {!confirm ? <button className="secondary" disabled={blocked} onClick={()=>review(true)}>Start fresh (clear sample classes)</button> :
      <div className="notice">
        <strong>Clear the entire study library?</strong>
        <p>This clears all {db.subjects.length} subjects, {db.slots.length} weekly classes, {db.lectures.length} lectures, transcripts, markers and {db.threads.length} chats, including your own work.</p>
        <p>Settings, Drive pairing, backups and API keys stay intact. Local audio stays on disk. The current library replaces the previous undo copy in Backups.</p>
        <div className="row wrap">
          <button className="secondary error" disabled={blocked} onClick={()=>void fresh()}>Clear study library</button>
          <button className="text-link" disabled={locked} onClick={()=>review(false)}>Cancel</button>
        </div>
      </div>}
    {error && <p role="alert" className="error">{error}</p>}
  </section>
}

export function Settings() {
  const { db, change, modal,keys,locked,hasCode } = useStore()
  const [tab, select] = useState<'general'|'keys'|'sync'>(modal==='sync'?'sync':modal==='keys'?'keys':'general')
  const [guarded,guard]=useState(false)
  const [guardNotice,setGuardNotice]=useState('')
  const p=db.settings
  function set(values:Partial<AppSettings>){
    change(d=>({...d,settings:{...d.settings,...values}}))
  }
  const setGuarded = useCallback((next: boolean) => {
    guard(next)
    if (!next) setGuardNotice('')
  }, [])
  const noteBlocked = useCallback((reason: 'close' | 'tab') => {
    if (!hasCode.current) return
    setGuardNotice(
      reason === 'tab'
        ? 'Settings stayed on Backups. Confirm you saved the pairing code above before switching tabs.'
        : 'Settings stayed open. Confirm you saved the pairing code above before closing.',
    )
    const box = document.getElementById('saved-pairing')
    box?.scrollIntoView({ block: 'nearest' })
    box?.focus()
  }, [hasCode])
  useEffect(() => {
    const onBlocked = () => noteBlocked('close')
    window.addEventListener('moose:pairing-blocked', onBlocked)
    return () => window.removeEventListener('moose:pairing-blocked', onBlocked)
  }, [noteBlocked])
  function switchTo(t:typeof tab) {
    if (hasCode.current) {
      if (t !== tab) noteBlocked('tab')
      return
    }
    if (locked) return
    select(t)
    document.querySelector('dialog.drawer')?.scrollTo(0,0)
  }
  return <Sheet title="Settings" drawer canClose={!guarded&&!locked} onBlockedClose={() => noteBlocked('close')}>
    <div className="row tabs settings-tabs">
      <button aria-pressed={tab==='general'} onClick={()=>switchTo('general')}>Preferences</button>
      <button aria-pressed={tab==='keys'} onClick={()=>switchTo('keys')}>API keys</button>
      <button aria-pressed={tab==='sync'} onClick={()=>switchTo('sync')}>Backups</button>
    </div>
    {tab==='general' ? <>
      <h3>Appearance</h3>
      <div className="two">
        <Choice active={p.theme==='dark'} onSelect={()=>set({theme:'dark'})}><Moon/>Dark</Choice>
        <Choice active={p.theme==='light'} onSelect={()=>set({theme:'light'})}><Sun/>Light</Choice>
      </div>
      <h3>Transcription</h3>
      <p className="fine">Applies to new recordings. Audio stays on this device unless you use Deepgram.</p>
      <div className="provider-list">{providers.map(item=>
        <Choice key={item.key} active={p.transcriptionProvider===item.key}
          onSelect={()=>set({transcriptionProvider:item.key})}>
          <span>{item.name}<span className="fine">{item.note}</span></span>
        </Choice>)}</div>
      <div className="form">
        <label>Default transcription language
          <select value={p.transcriptionLanguage || defaultLanguage} onChange={e=>set({transcriptionLanguage:e.target.value})}>
            {languages.map(([code,name])=><option key={code} value={code}>{name} · {code}</option>)}
          </select>
        </label>
      </div>
      <button className="text-link" onClick={()=>switchTo('keys')}><KeyRound/>{p.transcriptionProvider==='deepgram'&&!keys?.deepgram?'Add Deepgram key · recording locally':'Manage device keys'}</button>
      <ModelSettings set={set}/>
      <Reset/>
    </> : tab==='keys' ? <DeviceKeys/> : <DrivePanel guard={setGuarded} guardNotice={guardNotice}/>}
  </Sheet>
}
