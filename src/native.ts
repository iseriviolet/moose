import { validVisual } from './visualContract'
import { withScenes } from './scenes'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import type {
  AiProvider,
  AppCapabilities,
  BackupSettings,
  FileImport,
  ImportProgress,
  KeyStatus,
  LectureBrief,
  MediaToolsStatus,
  ParsedSchedule,
  Provider,
  RecordingOptions,
  RecordingStatus,
  SchedulePhotoRequest,
  Transcription,
  TutorAnswer,
  TutorRequest,
  TutorStreamEvent,
  WhiteboardVisualRequest,
  WhiteboardVisualResult,
  YoutubeImport,
  YoutubeProbe,
} from './contract'
import { elapsed, seed, THEMES, type Library } from './model'
import { conflict } from './schedule'
import lessons from './lessons.json'

export type Study = Pick<Library, 'subjects' | 'slots' | 'lectures' | 'markers' | 'threads' | 'messages' | 'samples' | 'transcripts'>
type Stored = {revision: number; body: string | null; canUndo: boolean}
export type Version = {id: string; created: string; bytes: number}
export type Inventory = {versions: Version[]; bytes: number; count: number}
export type Pair = {pairing: string; signing: string}
export type Device = {paired: boolean; persistent: boolean}
export type ClearedBackups = {cleared: number; bytes: number}
export type AppliedVault = {keys: KeyStatus; settings?: BackupSettings; importedKeys: number}
export type BackupPreview = {data: Study; hasVault?: boolean; keyCount?: number; settings?: BackupSettings}

const messages: Record<string,string> = {
  storage: 'Could not save on this device. Check free space and try again.',
  conflict: 'Another window has newer changes. Reopen moose before editing again.',
  invalid: 'This library is damaged or uses an unsupported format.',
  large_local: 'This preview can store up to 16 MiB of text locally.',
  large: 'Backups support up to 2 MiB compressed (up to 16 MiB of study text). Your local library is unchanged.',
  empty: 'There is no saved copy available.',
  missing: 'This backup is unavailable. Refresh the list in case a file was moved.',
  pairing: 'Check the pairing code and the deployed Google Apps Script /exec address.',
  auth: 'Could not verify the bridge. Check the signing key, address and device clock.',
  changed: 'The connection changed. Refresh before trying again.',
  network: 'Could not reach the service. Check your connection and try again.',
  deploy: 'Check that the Apps Script web app is deployed and allows signed requests without a Google login.',
  vault: 'The device vault is unavailable. Try reopening moose or checking device storage.',
  busy: 'Drive is busy. Wait a moment and refresh.',
  folder: 'Check that the original moose folder is still private, in My Drive and outside the trash.',
  budget: 'Backup storage is full. Review your moose folder in Drive.',
  drive: 'Google could not finish the request. Check the script permissions, storage and quotas.',
  decrypt: 'Cannot open this backup. It may have changed or belong to a different pairing code.',
  session: 'Finish your recording before restoring a library.',
  key_format: 'Enter the complete key without spaces.',
  key_invalid: 'The service rejected this key. Check it and try again.',
  key_permission: 'This key does not have permission for that request.',
  key_missing: 'Add the provider key in Settings first.',
  provider_busy: 'The service is busy. Try again later.',
  provider_reply: 'The service returned an unreadable answer.',
  provider_request: 'Check the model, language and glossary, then try again.',
  rate_limit: 'Too many requests. Wait before retrying.',
  credits: 'This service needs more credit. Check the selected model.',
  private_field: 'Keep keys and local audio out of your study library.',
  question: 'Enter a shorter, non-empty question.',
  cancelled: 'Generation stopped.',
  no_transcript: 'There is no transcript in this selection yet.',
  lecture_id: 'Use a new lecture identifier.',
  recorder_busy: 'Check for a recording or another open moose window.',
  finished: 'This recording has already finished.',
  speech_options: 'Check the language and shorten the subject glossary.',
  microphone: 'Check your microphone and grant moose microphone permission in system settings. Interrupted audio can be recovered from this device.',
  audio_io: 'Check local disk space and audio folder permissions.',
  audio_exists: 'This lecture already has audio. Resume it or use a new lecture.',
  no_video: 'No local video is available on this device.',
  missing_ffprobe: 'Video import needs ffprobe, included with the full FFmpeg package.',
  video_size: 'The local video exceeds 1 GiB. Split it into shorter lessons.',
  no_audio: 'No finished recording is available on this device.',
  missing_ytdlp: 'Install yt-dlp (winget on Windows, or dnf/apt on Linux) to import YouTube videos.',
  missing_ffmpeg: 'Install ffmpeg (winget on Windows, or dnf/apt on Linux) to convert or transcribe imported audio.',
  youtube_url: 'Paste a single https YouTube video link without playlist or extra parameters.',
  youtube_failed: 'Could not load this video. Check your connection, video availability and yt-dlp updates.',
  captions_missing: 'No usable captions for that language. Choose a different language or import audio only.',
  caption_format: 'Could not read these captions. Try importing audio only.',
  media_file: 'Choose a readable local audio or video file in a supported format.',
  conversion: 'Could not convert the audio. Check the file, ffmpeg and free disk space.',
  empty_audio: 'No audio captured yet. Record for a moment or discard.',
  script_update: 'Update your Google Apps Script (Code.gs) and create a new deployment version to use Clear backups.',
}
export function problem(code: unknown) {
  return typeof code === 'string' && Object.hasOwn(messages, code)
    ? messages[code] : 'Could not complete this step. Open the installed moose app and try again.'
}

export function checkedStudy(value: unknown): Study {
  const data = value as Study
  const invalid = () => { throw 'invalid' }
  const text = (s: unknown) => typeof s === 'string'
  const date = (s: string) => text(s) && Number.isFinite(Date.parse(s))
  const time = (s: string) => text(s) && /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(s)
  if (!data) invalid()
  const {subjects, slots, lectures, markers, threads, messages, samples = {}, transcripts = {}} = data
  for (const map of [samples, transcripts]) {
    if (!map || typeof map !== 'object' || Array.isArray(map)) invalid()
  }
  for (const rows of [subjects, slots, lectures, markers, threads, messages]) {
    if (!Array.isArray(rows) || rows.some(r => !r || !text(r.id) || !r.id)
      || new Set(rows.map(r => r.id)).size !== rows.length) invalid()
  }
  const hasSubject = (id: string) => subjects.some(s => s.id === id)
  const hasLecture = (id: string) => lectures.some(l => l.id === id)
  if (subjects.some(s => !text(s.name) || !text(s.shortCode) ||
    !Array.isArray(s.glossaryTerms) || !s.glossaryTerms.every(text) ||
    (s.language !== undefined && (!text(s.language) || !/^[a-z0-9-]{1,24}$/i.test(s.language))))) invalid()
  if (slots.length > 10080 || slots.some(s => !hasSubject(s.subjectId) || !Number.isInteger(s.weekday) ||
    s.weekday < 0 || s.weekday > 6 || !time(s.startTime) || !time(s.endTime) ||
    s.startTime === s.endTime || (s.room !== undefined && !text(s.room)) || conflict(slots, s))) invalid()
  if (lectures.some(l => !hasSubject(l.subjectId) || !text(l.title) || !date(l.startedAt) ||
    (l.endedAt !== undefined && !date(l.endedAt)) || !Number.isFinite(l.durationSec) || l.durationSec <= 0 || l.durationSec > 604800 ||
    !Array.isArray(l.topicTags) || !l.topicTags.every(text) || !Array.isArray(l.briefBullets) ||
    !l.briefBullets.every(text) || !l.markerCount ||
    (l.mediaKind !== undefined && !['audio','video'].includes(l.mediaKind)) ||
    (l.sourceKind !== undefined && !['recorded','youtube','file'].includes(l.sourceKind)) ||
    (l.transcriptSource !== undefined && !['deepgram','youtube_captions','local'].includes(l.transcriptSource)) ||
    (l.language !== undefined && (!text(l.language) || !/^[a-z0-9-]{1,24}$/i.test(l.language))) ||
    (l.sourceChannel !== undefined && !text(l.sourceChannel)) ||
    (l.sourceUrl !== undefined && (!text(l.sourceUrl) ||
      !/^https:\/\/(?:(?:(?:www|m)\.)?youtube\.com\/(?:watch\?v=|shorts\/|embed\/|live\/)|youtu\.be\/)[a-zA-Z0-9_-]{11}$/.test(l.sourceUrl))) ||
    (l.visuals !== undefined && (!Array.isArray(l.visuals) || l.visuals.length > 12 || l.visuals.some(v => !validVisual(v, true)))) ||
    Object.hasOwn(l,'filePath'))) invalid()
  for (const [id, key] of Object.entries(samples)) {
    const lecture = lectures.find(l => l.id === id)
    if (!lecture || !lessons.some(s => s.key === key && s.subjectId === lecture.subjectId)) invalid()
  }
  for (const [id, lines] of Object.entries(transcripts)) {
    const lecture = lectures.find(l => l.id === id)
    if (!lecture || !Array.isArray(lines) || lines.some((s,i) =>
      !s || !text(s.id) || !s.id || s.lectureId !== id || !text(s.text) ||
      (s.edited !== undefined && typeof s.edited !== 'boolean') ||
      !Number.isFinite(s.startSec) || !Number.isFinite(s.endSec) ||
      s.startSec < 0 || s.endSec < s.startSec || s.endSec > lecture.durationSec + 0.01 ||
      (i > 0 && lines[i-1].startSec > s.startSec)) ||
      new Set(lines.map(s => s.id)).size !== lines.length) invalid()
  }
  if (markers.some(m => !hasLecture(m.lectureId) || !Number.isFinite(m.timestampSec) ||
    m.timestampSec < 0 || !['confused','key_concept','exam_hint'].includes(m.kind))) invalid()
  if (threads.some(t => !text(t.title) || !date(t.updatedAt) || (t.subjectId && !hasSubject(t.subjectId)))) invalid()
  if (messages.some(m => !threads.some(t => t.id === m.threadId) || !text(m.contentMd) ||
    !Array.isArray(m.citations) || !Array.isArray(m.visuals) ||
    (m.reasoning !== undefined && !text(m.reasoning)) ||
    (m.steps !== undefined && (!Array.isArray(m.steps) || m.steps.length > 12 || m.steps.some(s => !text(s)))) ||
    m.citations.some(c => !hasLecture(c.lectureId) || !text(c.quote) || !Number.isFinite(c.startSec) || c.startSec < 0) ||
    m.visuals.length > 3 || m.visuals.some(v => !validVisual(v,true)))) invalid()
  return {subjects: withScenes(subjects), slots, lectures, markers, threads, messages, samples, transcripts}
}

// Saves are serialized and revision-checked. Failed saves do not poison later retries.
export function createLibrary(call = invoke) {
  let revision = 0, undo = false, saved = ''
  let pending = Promise.resolve()
  function save(db: Library, restore = false) {
    const paused = db.session && { ...db.session, elapsed: elapsed(db.session), runningSince: null }
    const body = JSON.stringify({...db, session: paused})
    pending = pending.catch(() => {}).then(async () => {
      if (!restore && saved === body) return
      revision = await call<number>('library_write', { expected: revision, body, restore })
      saved = body
      if (restore) undo = true
    })
    return pending
  }
  return {
    async load(): Promise<Library> {
      const row = await call<Stored>('library_read')
      revision = row.revision
      undo = row.canUndo
      if (row.body === null && !revision) {
        const initial = seed()
        await save(initial)
        return initial
      }
      try {
        const db = JSON.parse(row.body!) as Library
        Object.assign(db, checkedStudy(db))
        if (!db.settings || !db.sync || !THEMES.some(t => t.id === db.settings.theme)) throw 'invalid'
        saved = row.body!
        return db
      } catch { throw 'invalid' }
    },
    save,
    // Explicit deletion only. Restoring an older backup never erases newer local audio.
    // Update the UI with next even if Windows reports a separate audio cleanup error.
    async deleteLecture(db:Library, lectureId:string) {
      if (!db.lectures.some(l => l.id === lectureId)) throw 'missing'
      if (db.session?.lecture.id === lectureId) throw 'session'
      const samples={...db.samples}, transcripts={...db.transcripts}
      delete samples[lectureId]
      delete transcripts[lectureId]
      const next:Library={...db, samples, transcripts,
        lectures:db.lectures.filter(l => l.id !== lectureId),
        markers:db.markers.filter(m => m.lectureId !== lectureId),
        messages:db.messages.map(m => ({...m,citations:m.citations.filter(c => c.lectureId !== lectureId)}))}
      await save(next)
      let audioError:string|null=null
      try { await call<void>('audio_delete',{lectureId}) }
      catch (e) { if(e !== 'no_audio') audioError=problem(e) }
      return {next,audioError}
    },
    // Both helpers read the last committed revision. Await save after a transcript change.
    async ask(request:TutorRequest):Promise<TutorAnswer> {
      await pending
      return call<TutorAnswer>('tutor_ask', {expected:revision, request})
    },
    cancelAsk(requestId:string):Promise<void> {
      return call<void>('tutor_cancel', {requestId})
    },
    onTutorStream(fn:(event:TutorStreamEvent)=>void) {
      return listen<TutorStreamEvent>('moose-tutor-stream', e => fn(e.payload))
    },
    async brief(lectureId:string, model?:string, localOnly=false, provider?:AiProvider):Promise<LectureBrief> {
      await pending
      return call<LectureBrief>('lecture_brief', {expected:revision, lectureId, provider, model, localOnly})
    },
    parseSchedulePhoto(request: SchedulePhotoRequest): Promise<ParsedSchedule> {
      return call<ParsedSchedule>('schedule_parse_photo', { ...request })
    },
    async whiteboardToVisual(request: WhiteboardVisualRequest): Promise<WhiteboardVisualResult> {
      await pending
      return call<WhiteboardVisualResult>('whiteboard_to_visual', { ...request })
    },
    canUndo: () => undo,
    async backup(settings?: BackupSettings) {
      await pending
      return call<Version>('bridge_upload', { expected: revision, settings })
    },
    async preview(id?: string): Promise<BackupPreview> {
      if (id) {
        const value = await call<unknown>('bridge_download', {id})
        try {
          if (value && typeof value === 'object' && 'study' in value) {
            const payload = value as { study: unknown; hasVault?: boolean; keyCount?: number; settings?: BackupSettings }
            return {
              data: checkedStudy(payload.study),
              hasVault: !!payload.hasVault,
              keyCount: typeof payload.keyCount === 'number' ? payload.keyCount : 0,
              settings: payload.settings,
            }
          }
          return { data: checkedStudy(value) }
        } catch { throw 'invalid' }
      }
      const value = await call('library_previous')
      try { return { data: checkedStudy(value) } } catch { throw 'invalid' }
    },
    async restore(db:Library, snapshot: Study) {
      if (db.session) throw 'session'
      await pending
      const next = { ...db, ...checkedStudy(snapshot) }
      await save(next, true)
      return next
    },
  }
}
export const library = createLibrary()
// Only pass new keys from uncontrolled password inputs. Clear inputs immediately.
// Never put keys in Library, any persisted store, toasts or logs.
export const providerKeys = {
  status: () => invoke<KeyStatus>('provider_key_status'),
  store: (provider:Provider, key:string) => invoke<KeyStatus>('provider_key_store', {provider,key:key.trim()}),
  clear: (provider:Provider) => invoke<KeyStatus>('provider_key_clear', {provider}),
  test: (provider:Provider) => invoke<KeyStatus>('provider_key_test', {provider}),
}

export function createMedia(call=invoke) {
  return {
    toolsStatus: () => call<MediaToolsStatus>('media_tools_status'),
    youtubeProbe: (url:string) => call<YoutubeProbe>('youtube_probe',{url}),
    youtubeImport: (options:YoutubeImport) => call<Transcription>('youtube_import',{options}),
    fileImport: (options:FileImport) => call<Transcription>('file_import',{options}),
    onProgress: (fn:(event:ImportProgress)=>void) =>
      listen<ImportProgress>('moose-import-progress',e=>fn(e.payload)),
  }
}
export const defaultCapabilities: AppCapabilities = {
  platform: 'windows',
  capture: true,
  importTools: true,
}
export async function appCapabilities(call = invoke): Promise<AppCapabilities> {
  try {
    return await call<AppCapabilities>('app_capabilities')
  } catch {
    return defaultCapabilities
  }
}

export const media = createMedia()

// Store durationSec from finish (excludes pauses). After saving a real lecture,
// read on completion and on reopen. Only persist the segments in db.transcripts.
// A pending session can be recovered by id even after a crash. Progress is local.
export const recorder = {
  start: (options:RecordingOptions) => invoke<RecordingStatus>('recording_start', {options}),
  pause: (lectureId:string) => invoke<RecordingStatus>('recording_pause', {lectureId}),
  resume: (lectureId:string) => invoke<RecordingStatus>('recording_resume', {lectureId}),
  finish: (lectureId:string) => invoke<RecordingStatus>('recording_finish', {lectureId}),
  discard: (lectureId:string) => invoke<void>('recording_discard', {lectureId}),
  status: (lectureId:string) => invoke<RecordingStatus>('recording_status', {lectureId}),
  list: () => invoke<RecordingStatus[]>('recording_list'),
  deleteAudio: (lectureId:string) => invoke<void>('audio_delete', {lectureId}),
  read: (lectureId:string) => invoke<Transcription>('transcribe_read', {lectureId}),
  retry: (lectureId:string) => invoke<RecordingStatus>('transcribe_retry', {lectureId}),
  onProgress: (fn:(status:RecordingStatus)=>void) =>
    listen<RecordingStatus>('moose-progress', e => fn(e.payload)),
  // URL.createObjectURL(await recorder.audio(id)), then revoke that URL on cleanup.
  audio: (lectureId:string) => loadAudio(lectureId),
  video: (lectureId:string) => loadVideo(lectureId),
  exportAudio: async (lectureId:string) => {
    const blob=await loadAudio(lectureId)
    return {blob,mimeType:blob.type,extension:blob.type==='audio/ogg'?'ogg' as const:'wav' as const}
  },
}

// Fetch binary IPC chunks serially. Blob parts avoid concatenating long recordings
// into one giant JS array. One WAV header keeps seeking across 5-minute cuts smooth.
export async function loadAudio(lectureId:string, call=invoke):Promise<Blob>{
  const status=await call<RecordingStatus>('recording_status',{lectureId})
  if (status.state !== 'finished' || !status.chunks || status.playbackParts===0) throw 'no_audio'
  if(status.mimeType==='audio/ogg'){
    const count=status.playbackParts ?? status.chunks
    if(!Number.isSafeInteger(count) || count<1) throw 'audio_io'
    const parts:Blob[]=[]
    for(let index=0;index<count;index++){
      const chunk=await call<ArrayBuffer>('audio_chunk',{lectureId,index})
      if(!chunk.byteLength) throw 'audio_io'
      parts.push(new Blob([chunk]))
    }
    return new Blob(parts,{type:'audio/ogg'})
  }
  const header=new ArrayBuffer(44), h=new DataView(header)
  const parts:BlobPart[]=[header]
  let bytes=0
  for(let index=0;index<status.chunks;index++){
    const chunk=await call<ArrayBuffer>('audio_chunk',{lectureId,index})
    bytes+=chunk.byteLength
    if (bytes>0xffffffff-36 || bytes%2) throw 'audio_io'
    parts.push(new Blob([chunk]))
  }
  const tag=(i:number,s:string)=>new Uint8Array(header,i,s.length).set(new TextEncoder().encode(s))
  tag(0,'RIFF'); h.setUint32(4,bytes+36,true); tag(8,'WAVEfmt ')
  h.setUint32(16,16,true); h.setUint16(20,1,true); h.setUint16(22,1,true)
  h.setUint32(24,16000,true); h.setUint32(28,32000,true)
  h.setUint16(32,2,true); h.setUint16(34,16,true)
  tag(36,'data'); h.setUint32(40,bytes,true)
  return new Blob(parts,{type:'audio/wav'})
}
export async function loadVideo(lectureId:string, call=invoke):Promise<Blob>{
  const status=await call<RecordingStatus>('recording_status',{lectureId})
  const {videoMimeType,videoParts=0}=status
  if(status.state!=='finished' || (videoMimeType!=='video/mp4' && videoMimeType!=='video/webm') ||
     !Number.isSafeInteger(videoParts) || videoParts<1 || videoParts>256) throw 'no_video'
  const parts:Blob[]=[]
  for(let index=0;index<videoParts;index++){
    const chunk=await call<ArrayBuffer>('video_chunk',{lectureId,index})
    if(!chunk.byteLength || chunk.byteLength>4*1024*1024) throw 'audio_io'
    parts.push(new Blob([chunk]))
  }
  return new Blob(parts,{type:videoMimeType})
}

export const bridge = {
  status: () => invoke<Device>('bridge_status'),
  generate: () => invoke<Pair>('bridge_generate'),
  pair: (url:string, pairing:string) => invoke<Inventory>('bridge_pair', {url, pairing}),
  list: () => invoke<Inventory>('bridge_list'),
  disconnect: () => invoke<void>('bridge_disconnect'),
  clear: () => invoke<ClearedBackups>('bridge_clear'),
  applyVault: (id?:string) => invoke<AppliedVault>('bridge_apply_vault', {id}),
}
