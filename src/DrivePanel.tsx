import { useEffect, useRef, useState } from 'react'
import { ArrowDownToLine, Cloud, CloudUpload, Copy, LockKeyhole, RefreshCw, Undo2 } from 'lucide-react'
import { bridge, defaultCapabilities, library, problem, type Device, type Inventory, type Pair, type Study } from './native'
import { useStore, go } from './shared'
import script from '../bridge/Code.gs'
import manifest from '../bridge/appsscript.json'

function CopyField({title, text, secret = false, defaultOpen = false}: {title:string; text:string; secret?:boolean; defaultOpen?:boolean}) {
  const [show, reveal] = useState(defaultOpen)
  const [message, note] = useState('')
  const field = useRef<HTMLTextAreaElement>(null)
  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      note('Copied')
    } catch {
      reveal(true)
      note('Select and copy the text below.')
      requestAnimationFrame(() => {field.current?.focus(); field.current?.select()})
    }
  }
  return <div className="copy-field">
    <div className="row between">
      <button type="button" className="text-link" aria-expanded={show} onClick={() => reveal(!show)}>
        {show ? 'Hide' : 'View'} {title}
      </button>
      <button type="button" className="secondary" onClick={copy} aria-label={'Copy ' + title}>
        <Copy /> {message === 'Copied' ? 'Copied' : 'Copy'}
      </button>
    </div>
    {message && message !== 'Copied' && <span className="fine" role="status">{message}</span>}
    {show && <textarea readOnly ref={field} aria-label={title} value={text} rows={secret ? 3 : 6}
      spellCheck={false} onFocus={e => e.currentTarget.select()} />}
  </div>
}

export function PairingSetup({codes, confirmed, guardNotice, onConfirm, generate, dismiss}: {
  codes:Pair|null
  confirmed:boolean
  guardNotice:string
  onConfirm:(v:boolean)=>void
  generate:()=>void
  dismiss:()=>void
}) {
  const showNotice = !!guardNotice && !confirmed
  return <details className="bridge-setup" open={!!codes || undefined}>
    <summary>Set up a new bridge</summary>
    <p>Use this once for your own Google account. For another device, use the same address and pairing code.</p>
    {!codes ? <button type="button" className="secondary" onClick={generate}><LockKeyhole /> Generate private codes</button> :
      <>
        <b>1. Save your pairing code</b>
        <p>Keep it in a password manager. It unlocks your backups and will not be shown again after you dismiss or connect.</p>
        <CopyField title="pairing code" text={codes.pairing} secret defaultOpen />
        <label className={'confirm-save row' + (showNotice ? ' needs-attention' : '')} htmlFor="saved-pairing">
          <input id="saved-pairing" type="checkbox" checked={confirmed}
            aria-describedby={showNotice ? 'saved-pairing-notice' : undefined}
            onChange={e => onConfirm(e.target.checked)} />
          <span>I saved the pairing code somewhere safe</span>
        </label>
        {showNotice && <p id="saved-pairing-notice" className="pairing-guard-notice" role="alert">{guardNotice}</p>}
        <b>2. Create a project at script.google.com</b>
        <p>Paste the first file into Code.gs. In project settings, show the manifest, then replace appsscript.json with the second file. Save both.</p>
        <CopyField title="Code.gs" text={script} />
        <CopyField title="appsscript.json" text={JSON.stringify(manifest,null,2)} />
        <b>3. Add the script property</b>
        <p>In project settings, add <code>MOOSE_SIGNING_KEY</code> with this signing key. Keep both codes private.</p>
        <CopyField title="signing key" text={codes.signing} secret />
        <b>4. Authorize and deploy</b>
        <p>Run <code>setup</code> in the editor. Review Google&apos;s permissions for app files and external connections. Choose Deploy → New deployment → Web app. Execute as me and select Anyone. The address can receive public requests. The script verifies a signature before any Drive access.</p>
        <p>Paste the /exec address below. The pairing code is already filled in.</p>
        <button type="button" className="text-link" disabled={!confirmed} onClick={dismiss}>
          Hide generated codes
        </button>
      </>}
  </details>
}

function size(n:number) {
  return n < 1024 ? n+' B' : n < 1048576 ? (n / 1024).toFixed(1)+' KiB' : (n / 1048576).toFixed(1)+' MiB'
}

export function DrivePanel({guard, guardNotice = ''}: {guard?:(locked:boolean)=>void; guardNotice?:string}) {
  const {db, saveStatus, open, toast, choose, restore: applyRestore, hasCode, locked, capture, caps = defaultCapabilities} = useStore()
  const [device, setDevice] = useState<Device>()
  const [codes, setCodes] = useState<Pair|null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const [inventory, items] = useState<Inventory>()
  const [preview, show] = useState<{data:Study; label:string}>()
  const [error, fail] = useState('')
  const [status, report] = useState('')
  const [busy, wait] = useState('')
  const [forget, confirmForget] = useState(false)
  const url = useRef<HTMLInputElement>(null)
  const pairing = useRef<HTMLInputElement>(null)
  const saved = saveStatus === 'Saved locally'
  const recordingBlocked = !!db.session || !!capture.orphans.length || !capture.ready
  const needsCodeConfirm = !!codes && !confirmed

  useEffect(() => {
    hasCode.current = needsCodeConfirm
    guard?.(needsCodeConfirm)
  }, [needsCodeConfirm, guard, hasCode])

  useEffect(() => {
    return () => {
      hasCode.current = false
      guard?.(false)
    }
  }, [guard, hasCode])

  async function run(label:string, action:()=>Promise<void>) {
    if (busy || locked) return
    wait(label)
    fail('')
    report('')
    try { await action() } catch(err) { fail(problem(err)) }
    finally { wait('') }
  }

  useEffect(() => {
    bridge.status().then(setDevice).catch(reason => fail(problem(reason)))
  }, [])

  function connect() {
    if (needsCodeConfirm) {
      fail('Confirm that you saved the pairing code somewhere safe before connecting.')
      document.getElementById('saved-pairing')?.focus()
      return
    }
    void run('Checking connection…', async () => {
      const result = await bridge.pair(url.current!.value.trim(), pairing.current!.value.trim())
      setCodes(null)
      setConfirmed(false)
      if (pairing.current) pairing.current.value = ''
      setDevice({...device!, paired:true})
      items(result)
      report('Connected. No study files were uploaded.')
    })
  }
  function dismissCodes() {
    if (!confirmed) {
      document.getElementById('saved-pairing')?.focus()
      return
    }
    setCodes(null)
    setConfirmed(false)
  }
  function upload() {
    void run('Encrypting and uploading…', async () => {
      const file = await library.backup()
      if (inventory) items({count:inventory.count+1, bytes:inventory.bytes+file.bytes,
        versions:[file,...inventory.versions].slice(0,30)})
      report('Backup saved in Drive · ' + new Date(file.created).toLocaleString())
    })
  }
  function review(label:string,id?:string) {
    void run('Checking this copy…', async () => {
      show({data:await library.preview(id),label})
    })
  }
  function restore() {
    void run('Saving this copy…', async () => {
      await applyRestore(preview!.data)
      choose('')
      open(null)
      go('today')
      toast('Library restored · Undo in Backups')
    })
  }
  return <section className="drive-panel" aria-label="Backups">
    <h3 className="row"><Cloud /> Google Drive</h3>
    <p>Moose saves on this device first. A manual backup includes your timetable, lecture details, transcripts, markers and chats (up to 2 MiB compressed, up to 16 MiB of text). Audio, unfinished recordings, API keys and device settings stay here.</p>
    <div className="notice row between"><span>{saveStatus}</span><b>{device?.paired ? 'Paired' : 'Local only'}</b></div>
    <div role="status" className="drive-feedback">
      {busy || status || (error && <span className="error">{error}</span>)}
    </div>
    <fieldset disabled={!!busy || locked}>
      {preview ? <div className="restore-review">
        <h3>Restore this copy?</h3>
        <p>{preview.label}</p>
        <p>{preview.data.subjects.length} subjects · {preview.data.slots.length} weekly classes · {preview.data.lectures.length} lectures · {preview.data.threads.length} chats</p>
        <p>This replaces the study library on this device. One previous copy stays here for undo. Your Drive files, API keys, local audio and preferences stay as they are.</p>
        <div className="row sync-line">
          <button type="button" className="primary" disabled={!saved || recordingBlocked} onClick={restore}>Restore library</button>
          <button type="button" className="secondary" onClick={() => {show(undefined); fail('')}}>Cancel</button>
        </div>
      </div> : <>
        {device && !device.paired && <>
          <PairingSetup codes={codes} confirmed={confirmed} guardNotice={guardNotice} onConfirm={v => { setConfirmed(v); if (v) fail('') }}
            dismiss={dismissCodes}
            generate={() => void run('Creating codes…',async () => {
              const value = await bridge.generate()
              if (pairing.current) pairing.current.value = value.pairing
              setConfirmed(false)
              setCodes(value)
            })} />
          <div className="form">
            <label>Web app address
              <input ref={url} type="url" placeholder="https://script.google.com/macros/s/…/exec" autoComplete="off" spellCheck={false} />
            </label>
            <label>Pairing code
              <input ref={pairing} type="password" maxLength={64} readOnly={!!codes} autoComplete="off" placeholder="64 characters" spellCheck={false} />
            </label>
            <button type="button" className="primary" disabled={needsCodeConfirm} onClick={connect}>Check and connect</button>
            {needsCodeConfirm && <span className="fine">Confirm you saved the pairing code above before connecting or closing Settings.</span>}
          </div>
          <p className="fine">Connecting checks your backup list. The first backup creates a private moose folder.</p>
        </>}
        {device?.paired && <>
          <div className="row sync-line">
            <button type="button" className="primary" disabled={!saved} onClick={upload}><CloudUpload /> Back up now</button>
            <button type="button" className="secondary" onClick={() => void run('Checking Drive…',async () => {
              items(await bridge.list())
              report('Backup list refreshed.')
            })}><RefreshCw /> {inventory ? 'Refresh' : 'View backups'}</button>
          </div>
          <p className="fine">Each backup creates a separate encrypted copy. Devices do not merge changes automatically.</p>
          {inventory && <>
            <h3>Recent backups</h3>
            <p className="fine">{inventory.count} total · {size(inventory.bytes)} of 300 GiB for moose backups</p>
            {!inventory.count && <p>No copies yet.</p>}
            {inventory.versions.map(file => <div className="row between version-line" key={file.id}>
              <div>{new Date(file.created).toLocaleString()}<span className="fine">{size(file.bytes)}</span></div>
              <button type="button" className="secondary" disabled={recordingBlocked || !saved}
                onClick={() => review(new Date(file.created).toLocaleString(),file.id)}>
                <ArrowDownToLine /> Review
              </button>
            </div>)}
          </>}
          {forget ? <div>
            <p>Keep your pairing code in a password manager first. Disconnecting removes this device’s connection and leaves backups in Drive.</p>
            <div className="row sync-line">
              <button type="button" className="secondary" onClick={() => void run('Disconnecting…',async()=>{
                await bridge.disconnect()
                setDevice({...device,paired:false})
                items(undefined)
                confirmForget(false)
              })}>Disconnect</button>
              <button type="button" className="text-link" onClick={() => confirmForget(false)}>Cancel</button>
            </div>
          </div> : <button type="button" className="text-link" onClick={() => confirmForget(true)}>Disconnect this device</button>}
        </>}
        {device && <p className="fine vault-note"><LockKeyhole /> {device.persistent
          ? caps.platform === 'android'
            ? 'Connection details are kept in encrypted app storage on this phone.'
            : caps.platform === 'linux'
              ? 'Connection details are kept in encrypted local storage on this computer.'
              : 'Connection details are kept in Windows Credential Manager.'
          : 'Connection details last only until you close this app.'}</p>}
        {(db.session || capture.orphans.length > 0) && <p>Finish or discard your active recording to restore a copy.</p>}
        {library.canUndo() && <button type="button" className="secondary" disabled={recordingBlocked || !saved} onClick={() => review('Previous local library')}>
          <Undo2 /> Review previous local copy
        </button>}
      </>}
    </fieldset>
  </section>
}
