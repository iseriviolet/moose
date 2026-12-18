import { useEffect, useRef, useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { Check, FolderInput, Headphones, Import, KeyRound, Link2, LoaderCircle, RefreshCw, Sprout } from 'lucide-react'
import { importLanguages, type ImportLanguage, type MediaToolsStatus, type YoutubeProbe } from './contract'
import {
  captionMatch, cleanPath, defaultGlossary, fileTitle, formats, languageNames, prepareImport,
  stages, suggestedLanguage, supportedFile, type ImportMode, type PendingImport,
} from './imports'
import { clock, defaultLanguage, uid } from './model'
import { defaultCapabilities, media, problem } from './native'
import { go, Sheet, useStore } from './shared'

const tabs = [
  {id:'youtube', label:'YouTube link', icon:Link2},
  {id:'file', label:'Audio / video file', icon:FolderInput},
] as const
type Source = typeof tabs[number]['id']

function ToolsGuide({tools, error, check, platform}: {tools?: MediaToolsStatus; error: string; check: () => void; platform: string}) {
  if (!error && (!tools || (tools.ffmpeg && tools.ytdlp))) return null
  const linux = platform === 'linux'
  return (
    <div className="tools-guide fine" role="status">
      {error || (linux
        ? 'Install the missing media tools with your package manager (for example on Fedora), then check again.'
        : 'Run the missing setup commands in Windows Terminal, then check again.')}
      {tools && !tools.ytdlp && <div>For YouTube links
        <code>{linux ? 'sudo dnf install yt-dlp' : 'winget install -e --id yt-dlp.yt-dlp --source winget'}</code>
      </div>}
      {tools && !tools.ffmpeg && <div>For audio conversion
        <code>{linux ? 'sudo dnf install ffmpeg' : 'winget install -e --id yt-dlp.FFmpeg --source winget'}</code>
      </div>}
      <button type="button" className="text-link" onClick={check}><RefreshCw/>Check again</button>
    </div>
  )
}

function TrackList({label, tracks}: {label: string; tracks: string[]}) {
  const first = tracks.slice(0, 4).join(', ') || 'None'
  return (
    <div>
      <span>{label}</span> · {first}
      {tracks.length > 4 && (
        <details>
          <summary>Show {tracks.length - 4} more</summary>
          {tracks.slice(4).join(', ')}
        </details>
      )}
    </div>
  )
}

export function VideoInfo({probe}: {probe: YoutubeProbe}) {
  return (
    <div className="video-info fine">
      <div className="row between wrap">
        <span>Channel · <bdi>{probe.channel || 'Unknown'}</bdi></span>
        <time>Duration · {clock(probe.durationSec)}</time>
      </div>
      <TrackList label="Creator captions" tracks={probe.manualCaptions}/>
      <TrackList label="Auto-generated captions" tracks={probe.autoCaptions}/>
    </div>
  )
}

export function ImportModes({
  probe,
  language,
  mode,
  selectMode,
  terms,
  include,
  toggle,
  keepAudio = true,
  onKeepAudio,
}: {
  probe?: YoutubeProbe
  language: ImportLanguage
  mode: ImportMode
  selectMode: (mode: ImportMode) => void
  terms: number
  include: boolean
  toggle: (include: boolean) => void
  keepAudio?: boolean
  onKeepAudio?: (keep: boolean) => void
}) {
  const { keys, open } = useStore()
  const match = probe && captionMatch(probe, language)
  const options = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (mode === 'deepgram') options.current?.scrollIntoView({ block: 'nearest' })
  }, [mode])
  const effectiveKeepAudio = mode === 'audio_only' ? true : keepAudio
  return (
    <>
      <fieldset className="import-modes">
        <legend>Transcript</legend>
        {probe && (
          <label>
            <input type="radio" name="mode" value="captions" disabled={!match}
              checked={mode === 'captions'} onChange={() => selectMode('captions')}/>
            <span>YouTube captions ($0)
              <span className={'fine' + (match ? ' green' : '')} aria-live="polite">
                {language === 'multi' ? 'Captions need one language. Deepgram supports multilingual audio.'
                  : match ? match.kind + ' · ' + match.code + ' · No Deepgram charges'
                  : 'No captions for ' + languageNames[language] + '.'}
              </span>
            </span>
          </label>
        )}
        <label>
          <input type="radio" name="mode" value="deepgram"
            checked={mode === 'deepgram'} onChange={() => selectMode('deepgram')}/>
          <span>Deepgram Nova-3
            <span className="fine">Send audio for high-accuracy transcription. Uses API credit.</span>
          </span>
        </label>
        {mode === 'deepgram' && (
          <div className="mode-options" ref={options}>
            {!!terms && <label>
              <input type="checkbox" checked={include} onChange={e => toggle(e.target.checked)}/>
              Include subject glossary terms ({terms})
            </label>}
            {!keys?.deepgram && <div className="key-hint-row fine" role="status">
              <span>Add a Deepgram key in Settings → API keys. You can import audio only for now.</span>
              <button type="button" className="text-link" onClick={() => open?.('keys')}>
                <KeyRound aria-hidden="true"/> Open API keys
              </button>
            </div>}
          </div>
        )}
        <label>
          <input type="radio" name="mode" value="audio_only"
            checked={mode === 'audio_only'} onChange={() => selectMode('audio_only')}/>
          <span>Audio only (transcribe later)
            <span className="fine">Listen offline. Choose Transcribe now in the reader when ready.</span>
          </span>
        </label>
      </fieldset>
      {probe && (
        <div className="keep-audio-option">
          <label>
            <input
              type="checkbox"
              checked={effectiveKeepAudio}
              disabled={mode === 'audio_only'}
              onChange={(e) => onKeepAudio?.(e.target.checked)}
            />
            <span>
              Keep offline audio copy (~15 MB/hr)
              <span className="fine">
                {mode === 'audio_only'
                  ? 'Audio-only imports always save a compact offline copy.'
                  : effectiveKeepAudio
                    ? 'Saves compact Opus audio for offline listening and Save audio export.'
                    : mode === 'captions'
                      ? '~0 MB on disk · instant captions only; plays via YouTube video in the reader.'
                      : 'Temporary audio is auto-deleted after Deepgram finishes; plays via YouTube video in the reader.'}
              </span>
            </span>
          </label>
        </div>
      )}
    </>
  )
}

export function ImportSheet({subjectId}: {subjectId: string}) {
  const {db, keys, open, importing, insertImport, toast, caps = defaultCapabilities} = useStore()
  const [tab, setTab] = useState<Source>('youtube')
  const [subject, setSubject] = useState(subjectId)
  const selected = db.subjects.find(s => s.id === subject) ?? db.subjects[0]
  const subjectLanguage = selected?.language || db.settings.transcriptionLanguage || defaultLanguage
  const [tools, setTools] = useState<MediaToolsStatus>()
  const [toolError, setToolError] = useState('')
  const [attempt, check] = useState(0)
  const [url, setUrl] = useState('')
  const [probe, setProbe] = useState<YoutubeProbe>()
  const [videoTitle, setVideoTitle] = useState('')
  const [path, setPath] = useState('')
  const [localTitle, setLocalTitle] = useState('')
  const [dragging, setDragging] = useState(false)
  const [dropError, setDropError] = useState('')
  const [pickedLanguage, pickLanguage] = useState<ImportLanguage>()
  const [pickedMode, pickMode] = useState<ImportMode>()
  const [useTerms, setUseTerms] = useState<boolean>()
  const [keepAudio, setKeepAudio] = useState(true)
  const [busy, setBusy] = useState(false)
  const [stage, setStage] = useState('')
  const [error, setError] = useState('')
  const [pending, setPending] = useState<PendingImport>()
  const [leave, setLeave] = useState(false)
  // null identifies a standalone probe, undefined means no active native job.
  const operation = useRef<string | null | undefined>(undefined)
  const file = tab === 'file'
  const video = file ? undefined : probe
  const title = file ? localTitle : videoTitle
  const language = pickedLanguage ?? suggestedLanguage(subjectLanguage, video)
  const include = useTerms ?? defaultGlossary(subjectLanguage, language)
  const captions = video && captionMatch(video, language)
  const mode = pickedMode === 'deepgram' || pickedMode === 'audio_only'
    ? pickedMode : captions ? 'captions' : 'audio_only'
  const canProbe = !busy && !!url.trim() && !!tools?.ytdlp
  const needsFfmpeg = file || mode !== 'captions' || keepAudio
  const canImport = !busy && (!needsFfmpeg || !!tools?.ffmpeg) && (file ? supportedFile(path) : !!video && !!tools?.ytdlp)
    && !!title.trim() && (mode !== 'deepgram' || !!keys?.deepgram)

  useEffect(() => {
    if (!caps.importTools) return
    let active = true
    setToolError('')
    setTools(undefined)
    void media.toolsStatus().then(result => {if (active) setTools(result)})
      .catch(err => {if (active) setToolError(problem(err))})
    return () => {active = false}
  }, [attempt, caps.importTools])

  useEffect(() => {
    let active = true
    let stop: (() => void) | undefined
    const warn = () => setLeave(true)
    window.addEventListener('moose:import-blocked', warn)
    void media.onProgress(event => {
      if (!active || operation.current !== event.lectureId) return
      setStage(stages[event.stage])
      if (event.error) setError(problem(event.error))
    }).then(fn => {if (active) stop = fn; else fn()})
      .catch(() => { /* Command results still report success or failure. */ })
    return () => {
      active = false
      window.removeEventListener('moose:import-blocked', warn)
      importing.current = null
      stop?.()
    }
  }, [importing])

  function resetOptions() {
    pickLanguage(undefined)
    setUseTerms(undefined)
    pickMode(undefined)
    setKeepAudio(true)
    setError('')
  }

  function choosePath(value: string) {
    setPath(value)
    setLocalTitle(fileTitle(value))
    setError('')
  }

  useEffect(() => {
    if (!caps.importTools || !file || busy || pending || !isTauri()) return
    let active = true
    let stop: (() => void) | undefined
    async function listen() {
      const fn = await getCurrentWebview().onDragDropEvent(({payload}) => {
        if (!active || importing.current) return
        setDragging(payload.type === 'enter' || payload.type === 'over')
        if (payload.type !== 'drop') return
        if (payload.paths.length !== 1) {
          choosePath('')
          setError('Drop one file at a time.')
        } else choosePath(cleanPath(payload.paths[0]))
      })
      if (active) stop = fn
      else fn()
    }
    void listen().catch(() => {if (active) setDropError('Drag and drop is unavailable. Paste a file path below.')})
    return () => {active = false; stop?.()}
  }, [file, busy, pending, importing])

  function start(id: string | null, label: string) {
    importing.current = 'running'
    operation.current = id
    setBusy(true)
    setError('')
    setStage(label)
  }
  function finish(unsaved = false) {
    operation.current = undefined
    importing.current = unsaved ? 'unsaved' : null
    setBusy(false)
    setStage('')
  }
  async function checkVideo() {
    if (!canProbe || importing.current) return
    start(null, stages.probing)
    try {
      const result = await media.youtubeProbe(url.trim())
      resetOptions()
      setProbe(result)
      setVideoTitle(result.title)
    } catch (err) {
      setProbe(undefined)
      setError(problem(err))
    } finally {finish()}
  }

  async function submit() {
    if (importing.current === 'running' || (!pending && !canImport)) return
    const lectureId = pending?.lecture.id ?? uid()
    start(lectureId, pending ? 'Saving lecture…' : file ? stages.converting : stages.probing)
    setLeave(false)
    let unsaved = pending
    try {
      unsaved ??= await prepareImport({
        lectureId, title, subjectId: selected.id, language, mode,
        glossaryTerms: include ? selected.glossaryTerms : undefined,
        ...(file
          ? {source:'file', filePath:path}
          : {source:'youtube', probe:video!, keepAudio: mode === 'audio_only' ? true : keepAudio}),
      })
      operation.current = undefined
      setStage('Saving lecture…')
      await insertImport(unsaved)
      unsaved = undefined
      open(null)
      go('reader/' + lectureId)
      toast('Lecture saved · ' + selected.name)
    } catch (err) {
      setPending(unsaved)
      setError(problem(err))
    } finally {finish(!!unsaved)}
  }

  function chooseTab(next: Source) {
    if (busy || next === tab) return
    resetOptions()
    setDragging(false)
    setTab(next)
  }

  if (!selected) return (
    <Sheet title="Import">
      <p>Add a subject first so your imported lecture has a place in the library.</p>
      <button className="primary" onClick={() => open({editSubject:'', thenImport:true})}>
        <Sprout/> Add subject
      </button>
    </Sheet>
  )

  if (pending && !busy) return (
    <Sheet title="Save your import" canClose={false} onBlockedClose={() => setLeave(true)}>
      <p>Audio for “{pending.lecture.title}” is ready. Retry this save without importing it again.</p>
      <p role="alert" className="error">{error}</p>
      {leave && <p>Closing will leave this audio on disk without a library entry.</p>}
      <div className="row wrap between">
        <button className="primary" onClick={() => void submit()}><RefreshCw/>Retry save</button>
        {leave && <button className="text-link" onClick={() => open(null)}>Close without saving</button>}
      </div>
    </Sheet>
  )

  if (!caps.importTools) {
    return (
      <Sheet title="Import">
        <div className="form">
          <p>
            Importing YouTube videos and local audio or video files uses desktop media tools (yt-dlp and FFmpeg), which are not available on this phone.
          </p>
          <p className="fine">
            Import your lectures on Windows and restore an encrypted backup here through Google Drive.
          </p>
          <div className="row wrap">
            <button type="button" className="primary" onClick={() => open('sync')}>
              Open Drive backups
            </button>
          </div>
        </div>
      </Sheet>
    )
  }

  return (
    <Sheet title="Import" canClose={!busy}>
      <form className="import-sheet form" autoComplete="off" onSubmit={e => {
        e.preventDefault()
        if (file || video) void submit()
        else void checkVideo()
      }}>
        <fieldset className="import-body" disabled={busy}>
          <div className="import-tabs row" role="tablist" aria-label="Import source">
            {tabs.map(({id, label, icon: Icon}) => (
              <button type="button" role="tab" id={'tab-' + id} key={id} aria-selected={id === tab}
                tabIndex={tab === id ? 0 : -1} aria-controls="import-source" onClick={() => chooseTab(id)}
                onKeyDown={event => {
                  if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return
                  event.preventDefault()
                  const next = event.key === 'Home' ? 'youtube' : event.key === 'End' ? 'file' : file ? 'youtube' : 'file'
                  chooseTab(next)
                  document.getElementById('tab-' + next)?.focus()
                }}>
                <Icon aria-hidden="true"/>{label}
              </button>
            ))}
          </div>
          <ToolsGuide tools={tools} error={toolError} check={() => check(attempt + 1)} platform={caps.platform}/>
          <div className="import-input" role="tabpanel" id="import-source" aria-labelledby={'tab-' + tab}>
            {file ? <>
              <div className={'file-drop' + (dragging ? ' over' : '')}>
                <FolderInput aria-hidden="true"/>
                <strong>{dropError || (dragging ? 'Release to select this file' : 'Drop one file here or paste its path')}</strong>
                <span className="fine">{formats.map(f => '.' + f).join(', ')}</span>
              </div>
              <label>File path
                <input value={path} placeholder={caps.platform === 'linux' ? 'Drop a file here or paste its full path' : 'Use “Copy as path” in File Explorer'} spellCheck={false}
                  onChange={e => {
                    const value = e.target.value
                    // Preserve a space as it is being typed in a folder name.
                    choosePath(value.length > path.length + 1 || value.endsWith('"') ? cleanPath(value) : value)
                  }}
                  onBlur={() => setPath(cleanPath(path))}/>
              </label>
              {!!cleanPath(path) && !supportedFile(path) && <div className="fine error">{problem('media_file')}</div>}
            </> : <>
              <div className="check-video">
                <label>YouTube URL
                  <input data-initial inputMode="url" spellCheck={false} value={url} placeholder="https://www.youtube.com/watch?v=…"
                    onKeyDown={e => {
                      if (e.key === 'Enter') {e.preventDefault(); void checkVideo()}
                    }}
                    onChange={e => {
                      setUrl(e.target.value)
                      setProbe(undefined)
                      setVideoTitle('')
                      resetOptions()
                    }}/>
                </label>
                <button className={video ? 'secondary' : 'primary'} type="button" disabled={!canProbe}
                  onClick={() => void checkVideo()}>
                  {video && <Check/>}Check video
                </button>
              </div>
              {video ? <VideoInfo probe={video}/> :
                <div className="fine">Paste a single video link to check its languages and free captions.</div>}
            </>}
          </div>
          {(file || video) && (
            <label>Title
              <input required value={title} maxLength={512} onChange={e =>
                file ? setLocalTitle(e.target.value) : setVideoTitle(e.target.value)}/>
            </label>
          )}
          <div className="import-destination">
            <label>Subject
              <select value={selected.id} onChange={e => {setSubject(e.target.value); resetOptions()}}>
                {db.subjects.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </label>
            {(file || video) && (
              <label>Transcript language
                <select value={language} onChange={e => {
                  pickLanguage(e.target.value as ImportLanguage)
                  setUseTerms(undefined)
                  setError('')
                }}>
                  {importLanguages.map(code => (
                    <option value={code} key={code}>{languageNames[code]} · {code}</option>
                  ))}
                </select>
              </label>
            )}
          </div>
          {(file || video) && <ImportModes probe={video} language={language} mode={mode}
            selectMode={m => {pickMode(m); setError('')}} terms={selected.glossaryTerms.length}
            include={include} toggle={setUseTerms} keepAudio={keepAudio} onKeepAudio={setKeepAudio}/>}
        </fieldset>
        {(error || busy || file || video) && (
          <div className="import-footer">
            {error && <div role="alert" className="error">{error}</div>}
            {busy ? <div className="row green" role="status"><LoaderCircle aria-hidden="true"/>{stage}</div>
              : (file || video) && (
                <div className="row between wrap">
                  <span className="row fine">
                    <Headphones aria-hidden="true"/>
                    {!file && mode !== 'audio_only' && !keepAudio
                      ? 'YouTube playback in the reader · no offline audio copy'
                      : 'Offline playback in the reader'}
                  </span>
                  <button type="submit" className="primary" disabled={!canImport}><Import/>Import lecture</button>
                </div>
              )}
          </div>
        )}
      </form>
    </Sheet>
  )
}
