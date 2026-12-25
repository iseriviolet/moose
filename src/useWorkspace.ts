import { useEffect, useRef, useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import type { AppCapabilities, AppSettings, BackupSettings, KeyStatus, Provider, RecordingStatus, Subject } from './contract'
import { desktopLibrary, finishSession, optionsFor, recoverSession, withTranscript } from './desktop'
import { defaultAiProvider, defaultLanguage, defaultModel, startSession, type Library } from './model'
import { appCapabilities, bridge, defaultCapabilities, library, problem, providerKeys, recorder, type Study } from './native'
import { saveImport, type PendingImport } from './imports'
import {
  applyAndroidMarkers,
  backTapConfig,
  clearAndroidMarkers,
  drainAndroidMarkers,
  stopRecordingNotification,
  syncRecordingNotification,
} from './androidBridge'

type Update = (prev:Library) => Library
type Reports = Record<string, RecordingStatus>
type Controls = 'pause' | 'resume' | 'finish' | 'discard'

function backupSettingsFor(s: AppSettings): BackupSettings {
  return {
    tutorProvider: s.tutorProvider || defaultAiProvider,
    tutorModel: s.tutorModel || defaultModel,
    transcriptionProvider: s.transcriptionProvider,
    transcriptionLanguage: s.transcriptionLanguage || defaultLanguage,
  }
}

function mergeRestoredSettings(
  prev: AppSettings,
  incoming?: BackupSettings,
  syncMeta?: { id: string; at: string },
): AppSettings {
  return {
    ...prev,
    ...(incoming?.tutorProvider ? { tutorProvider: incoming.tutorProvider } : {}),
    ...(incoming?.tutorModel ? { tutorModel: incoming.tutorModel } : {}),
    ...(incoming?.transcriptionProvider ? { transcriptionProvider: incoming.transcriptionProvider } : {}),
    ...(incoming?.transcriptionLanguage ? { transcriptionLanguage: incoming.transcriptionLanguage } : {}),
    ...(syncMeta ? { lastSyncedBackupId: syncMeta.id, lastSyncedBackupAt: syncMeta.at } : {}),
  }
}

// There is one owner of recorder events even while reading a different lecture.
// Only explicit study edits, session checkpoints and completed text reach SQLite.
export function useWorkspace(initial: Library) {
  const [db, render] = useState(() => desktopLibrary(initial))
  const live = useRef(db)
  const [saveStatus, saved] = useState('Saving…')
  const changes = useRef(0)
  const generation = useRef(0)
  const [revision, refresh] = useState(0)
  const [locked, disable] = useState(false)
  const replacing = useRef(false)
  const [issue, fail] = useState('')
  const [keys, setKeys] = useState<KeyStatus>()
  const [caps, setCaps] = useState<AppCapabilities>(defaultCapabilities)
  const capsRef = useRef<AppCapabilities>(defaultCapabilities)
  const [autoSyncing, setAutoSyncing] = useState(false)
  const [autoSyncMessage, setAutoSyncMessage] = useState('')
  const androidAutoSynced = useRef(false)
  const [keyError, keyIssue] = useState('')
  const [keyBusy, testing] = useState<Provider|'status'|null>('status')
  const [reports, display] = useState<Reports>({})
  const known = useRef<Reports>({})
  const reading = useRef(new Map<string,symbol>())
  const [draft, preview] = useState('')
  const [ready, scanned] = useState(false)
  const [recovery, recovered] = useState(!!initial.session)
  const [recordError, recordIssue] = useState('')
  const [command, executing] = useState('')
  const controlling = useRef(false)
  const hasCode = useRef(false)
  const importing = useRef<'running' | 'unsaved' | null>(null)

  function current() { return live.current }
  function apply(next:Library) {
    live.current = next
    render(next)
  }
  async function write(next:Library) {
    const seq = ++changes.current
    saved('Saving…')
    try {
      await library.save(next)
      if (changes.current===seq) saved('Saved locally')
    } catch(e) {
      if (changes.current===seq) saved(problem(e))
      throw e
    }
  }
  function change(fn:Update) {
    if (replacing.current) return
    const next = fn(current())
    if (next===current()) return
    apply(next)
    void write(next).catch(()=>{})
  }
  function updateKeys(provider:Provider|'status', request:Promise<KeyStatus>) {
    testing(provider)
    keyIssue('')
    return request.then(status => {setKeys(status); return status})
      .catch(e=>{keyIssue(problem(e));throw e})
      .finally(()=>testing(null))
  }
  function checkKeys() {void updateKeys('status',providerKeys.status()).catch(()=>{})}

  function remember(report:RecordingStatus) {
    const prev = known.current[report.lectureId]
    if (prev && (prev.completed > report.completed || prev.durationSec > report.durationSec ||
      (prev.state==='finished' && report.state!=='finished'))) return false
    known.current = {...known.current,[report.lectureId]:report}
    display(known.current)
    return true
  }

  async function refreshText(id:string) {
    const before = generation.current
    const ticket = Symbol()
    reading.current.set(id,ticket)
    const valid = () => before===generation.current && !replacing.current && reading.current.get(id)===ticket
    try {
      const result = await recorder.read(id)
      if (!valid() || result.status.lectureId !== id) return
      if (current().session?.lecture.id===id) {
        preview(result.segments.slice(-3).map(row=>row.text).join(' '))
        return
      }
      if (!current().lectures.some(l=>l.id===id) || current().samples[id]) return
      if (remember(result.status)) change(d=>withTranscript(d,result))
    } catch(e) {
      if (valid() && e!=='no_audio') fail(problem(e))
    } finally {
      if (valid()) reading.current.delete(id)
    }
  }

  function progress(report:RecordingStatus) {
    const id = report.lectureId
    const prev = known.current[id]
    const active = current().session?.lecture.id===id
    if (replacing.current || (!active && !current().lectures.some(l=>l.id===id)) || current().samples[id]) return
    if (!remember(report)) return
    if (report.completed !== (prev?.completed ?? 0)) void refreshText(id)
  }

  function flushAndroidMarkers() {
    const pending = drainAndroidMarkers()
    if (!pending.length) return
    change(d => applyAndroidMarkers(d, pending, known.current[d.session?.lecture.id ?? '']?.durationSec))
  }

  async function scan(recover = true) {
    const before = generation.current
    try {
      const all = await recorder.list()
      if (before !== generation.current || replacing.current) return
      known.current=Object.fromEntries(all.map(r=>[r.lectureId,r]))
      display(known.current)
      const session = current().session
      if(session && recover) {
        const id=session.lecture.id
        const status=known.current[id]
        if(status?.state==='finished') {
          change(d=>finishSession(d,status))
          recovered(false)
        } else if (!status) {
          // A saved M1 practice timer or zero-audio crash has no local capture on disk.
          change(d=>d.session?.lecture.id===id ? {...d,session:null} : d)
          recovered(false)
        } else {
          recovered(true)
          const lang = status.language || defaultLanguage
          if (session.transcribe !== status.transcribe || session.language !== lang) {
            change(d=>d.session?.lecture.id===id ? {
              ...d,
              session:{...d.session, transcribe:status.transcribe, language:lang},
            } : d)
          }
          if(status.completed) void refreshText(id)
        }
      }
      for(const r of all) {
        if (r.state==='finished' && !current().samples[r.lectureId] &&
          current().lectures.some(l=>l.id===r.lectureId)) void refreshText(r.lectureId)
      }
      if (!current().session) stopRecordingNotification()
      scanned(true)
    } catch(e) { if(before===generation.current) recordIssue(problem(e)) }
  }

  // Restores, imports and explicit deletions commit through the native wrapper.
  // Invalidate in-flight transcript reads before crossing that boundary.
  async function replace(run:(db:Library)=>Promise<Library>, inserting = false) {
    if(replacing.current || controlling.current) throw 'recorder_busy'
    replacing.current=true
    disable(true)
    generation.current++
    reading.current.clear()
    try {
      const next = await run(current())
      ++changes.current
      apply(next)
      saved('Saved locally')
      refresh(generation.current)
    } finally {
      replacing.current=false
      disable(false)
      if (!current().session) scanned(false)
      // Imports can finish while the mic is live. Reconcile early transcription
      // events without treating the ongoing recording as a recovered session.
      void scan(!inserting)
    }
  }
  function insertImport(pending: PendingImport) {
    return replace(d => saveImport(d, pending), true)
  }
  async function restore(study:Study) {
    await replace(d=>library.restore({...d,useClock:true},study))
  }
  async function deleteLecture(id:string) {
    let warning:string|null=null
    await replace(async d=>{
      const result=await library.deleteLecture(d,id)
      warning=result.audioError
      return result.next
    })
    if(warning) fail('Lecture removed. Local audio cleanup failed. '+warning)
  }

  async function control(action:string, run:()=>Promise<void>) {
    if(controlling.current || replacing.current) return false
    controlling.current=true
    executing(action)
    recordIssue('')
    try {
      await run()
      return true
    } catch(e) {
      recordIssue(problem(e))
      const id=current().session?.lecture.id
      if(id) {
        try { remember(await recorder.status(id)) }
        catch {recovered(true)}
      }
      return false
    } finally {
      controlling.current=false
      executing('')
    }
  }
  function start(s:Subject) {
    return control('start', async()=>{
      if (current().session || !current().subjects.some(o=>o.id===s.id)) throw 'recorder_busy'
      const cfg=optionsFor(current(),s,!!keys?.deepgram)
      const session={...startSession(current(),s.id,new Date()),transcribe:cfg.transcribe,language:cfg.language}
      const id=session.lecture.id
      recovered(false)
      preview('')
      // Persist the association before starting the microphone, even if Windows exits immediately.
      const next={...current(),session}
      apply(next)
      try {
        await write(next)
        clearAndroidMarkers()
        syncRecordingNotification({
          subject: s.name,
          active: true,
          elapsedSec: 0,
          detail: cfg.transcribe ? cfg.language : 'Local',
          ...backTapConfig(current().settings),
        })
        remember(await recorder.start({lectureId:id,...cfg}))
      } catch(e) {
        try { remember(await recorder.status(id)); recovered(true) }
        catch(reason) { if(reason==='no_audio') { change(d=>({...d,session:null})); stopRecordingNotification() }
          else recovered(true) }
        throw e
      }
    })
  }
  function manage(action:Controls, id:string) {
    return control(action, async()=>{
      const ss = current().session
      if(ss?.lecture.id!==id) throw 'session'
      const subjectName = current().subjects.find(o=>o.id===ss.lecture.subjectId)?.name ?? 'Lecture'
      if(action==='discard') {
        try {await recorder.discard(id)}
        catch(e) { if (e!=='no_audio') throw e }
        clearAndroidMarkers()
        stopRecordingNotification()
        reading.current.delete(id)
        const next={...known.current}
        delete next[id]
        display(known.current=next)
        change(d=>({...d,session:null}))
        preview('')
        recovered(false)
      } else if(action==='finish') {
        flushAndroidMarkers()
        const status=known.current[id]?.state==='finished' ? known.current[id] : await recorder.finish(id)
        remember(status)
        const next=finishSession(current(),status)
        if(next.session) throw 'empty_audio'
        stopRecordingNotification()
        apply(next)
        recovered(false)
        preview('')
        await write(next)
        await refreshText(id)
        if (isTauri() && capsRef.current.platform === 'android' && current().settings.autoBackup) {
          void (async () => {
            try {
              const status = await bridge.status()
              if (!status.paired) return
              const file = await library.backup(backupSettingsFor(current().settings))
              change(d => ({
                ...d,
                settings: { ...d.settings, lastSyncedBackupId: file.id, lastSyncedBackupAt: file.created },
              }))
            } catch { /* Best-effort background auto-backup on Android */ }
          })()
        }
      } else if(action==='pause') {
        flushAndroidMarkers()
        const status=await recorder.pause(id)
        remember(status)
        recovered(false)
        syncRecordingNotification({
          subject: subjectName,
          active: false,
          elapsedSec: status.durationSec,
          detail: 'Paused',
          ...backTapConfig(current().settings),
        })
        change(d=>d.session?.lecture.id===id ?
          {...d,session:{...d.session,elapsed:status.durationSec,runningSince:null}} : d)
      } else {
        // Start/refresh the Android foreground service while the Activity is visible (API 37 WIU).
        syncRecordingNotification({
          subject: subjectName,
          active: true,
          elapsedSec: ss.elapsed,
          detail: ss.transcribe ? ss.language : 'Local',
          ...backTapConfig(current().settings),
        })
        const status=await recorder.resume(id)
        remember(status)
        recovered(false)
        syncRecordingNotification({
          subject: subjectName,
          active: true,
          elapsedSec: status.durationSec,
          detail: ss.transcribe ? ss.language : 'Local',
          ...backTapConfig(current().settings),
        })
        change(d=>d.session?.lecture.id===id ?
          {...d,session:{...d.session,elapsed:status.durationSec,runningSince:null}} : d)
      }
    })
  }
  function recover(status:RecordingStatus,s:Subject) {
    change(d=>recoverSession(d,status,s.id))
    recovered(true)
    if(status.completed) void refreshText(status.lectureId)
  }
  function discardOrphan(id:string) {
    return control('discard', async()=>{
      try { await recorder.discard(id) }
      catch(e) { if (e!=='no_audio') throw e }
      reading.current.delete(id)
      const next={...known.current}
      delete next[id]
      display(known.current=next)
    })
  }
  async function retry(id:string) {
    const before=generation.current
    const status=await recorder.retry(id)
    if(before!==generation.current) return
    progress(status)
    await refreshText(id)
  }
  useEffect(()=>{
    let active=true
    let stop:(()=>void)|undefined, close:(()=>void)|undefined
    void write(current()).catch(()=>{})
    checkKeys()
    if (isTauri()) {
      void appCapabilities().then(c => {
        if (!active) return
        capsRef.current = c
        setCaps(c)
        if (c.platform === 'android' && !androidAutoSynced.current) {
          androidAutoSynced.current = true
          void (async () => {
            if (!current().settings.autoBackup || current().session) return
            try {
              const dev = await bridge.status()
              if (!active || !dev.paired) return
              setAutoSyncing(true)
              setAutoSyncMessage('Checking for newer backup…')
              const inv = await bridge.list()
              if (!active) return
              const newest = inv.versions[0]
              const { lastSyncedBackupId, lastSyncedBackupAt } = current().settings
              const isNewer = !!newest &&
                newest.id !== lastSyncedBackupId &&
                (!lastSyncedBackupAt || newest.created > lastSyncedBackupAt)
              if (isNewer) {
                setAutoSyncMessage('Downloading latest backup…')
                const prev = await library.preview(newest.id)
                if (!active) return
                await replace(d => library.restore({ ...d, useClock: true }, prev.data))
                const applied = await bridge.applyVault(newest.id).catch(() => null)
                const mergedSettings = mergeRestoredSettings(
                  current().settings,
                  applied?.settings ?? prev.settings,
                  { id: newest.id, at: newest.created },
                )
                const updated = { ...current(), settings: mergedSettings }
                apply(updated)
                await write(updated).catch(() => {})
                checkKeys()
              }
            } catch {
              // Never trap the user on launch if offline or Drive is unreachable.
            } finally {
              if (active) {
                setAutoSyncing(false)
                setAutoSyncMessage('')
              }
            }
          })()
        }
      }).catch(() => {})
    }
    void recorder.onProgress(s=>{if(active)progress(s)}).then(unlisten=>{
      if(!active) return unlisten()
      stop=unlisten
    }).catch(e=>{if(active) fail(problem(e))})
    void scan()
    flushAndroidMarkers()
    const onAndroidMarkers = () => flushAndroidMarkers()
    const onVisibility = () => { if (!document.hidden) flushAndroidMarkers() }
    window.addEventListener('moose:android-markers', onAndroidMarkers)
    document.addEventListener('visibilitychange', onVisibility)
    if (isTauri()) {
      void getCurrentWindow().onCloseRequested(async event=>{
        if (hasCode.current || replacing.current || controlling.current || importing.current) {
          event.preventDefault()
          if (hasCode.current) window.dispatchEvent(new CustomEvent('moose:pairing-blocked'))
          if (importing.current === 'unsaved') window.dispatchEvent(new CustomEvent('moose:import-blocked'))
          document.querySelector<HTMLElement>('#saved-pairing')?.focus()
          return
        }
        try { await library.save(current()) }
        catch (e) { saved(problem(e)) }
        if (current().settings.autoBackup && !current().session && !importing.current && capsRef.current.platform !== 'android') {
          try {
            const timeout = new Promise<void>(resolve => setTimeout(resolve, 12000))
            await Promise.race([
              (async () => {
                const dev = await bridge.status()
                if (!dev.paired) return
                const file = await library.backup(backupSettingsFor(current().settings))
                const updated = {
                  ...current(),
                  settings: { ...current().settings, lastSyncedBackupId: file.id, lastSyncedBackupAt: file.created },
                }
                apply(updated)
                await library.save(updated)
              })(),
              timeout,
            ])
          } catch {
            // Never block window close if offline or backup fails.
          }
        }
      }).then(fn=>{if(active) close=fn; else fn()}).catch(()=>{})
    }
    return ()=>{active=false;generation.current++;window.removeEventListener('moose:android-markers',onAndroidMarkers);document.removeEventListener('visibilitychange',onVisibility);stop?.();close?.()}
  },[])
  const orphans=Object.values(reports).filter(r=>r.state!=='finished' &&
    r.lectureId!==db.session?.lecture.id && !db.lectures.some(l=>l.id===r.lectureId))
  return {db,change,current,saveStatus,locked,revision,generation,issue,fail,restore,deleteLecture,hasCode,importing,insertImport,
    caps,keys,keyError,keyBusy,checkKeys,updateKeys,autoSyncing,autoSyncMessage,
    capture:{reports,ready,recovery,recordError,command,draft,orphans,scan,start,manage,retry,recover,discardOrphan,refreshText}}
}
export type Workspace = ReturnType<typeof useWorkspace>
