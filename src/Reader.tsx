import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  BookOpen,
  Camera,
  ChartSpline,
  Check,
  ChevronDown,
  Download,
  Eye,
  EyeOff,
  FileCheck,
  Film,
  KeyRound,
  Link2,
  MessageCircle,
  Pause,
  Pencil,
  Play,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Sparkles,
  Trash2,
} from 'lucide-react'
import {
  clock,
  dateText,
  defaultModel,
  isPractice,
  kinds,
  lesson,
  meanings,
  recording,
  segments,
  subject,
  symbols,
  transcript,
  type Library,
} from './model'
import type { AiProvider, ChatVisual, Lecture, LectureBrief, Marker, MarkerKind, TranscriptSegment } from './contract'
import { library, problem as describeError, recorder } from './native'
import { Circle, go, IconButton, Label, SourceInfo, useStore } from './shared'
import { editTranscriptSegment, markPlayback } from './desktop'
import { audioFilename, youtubeLink } from './imports'
import { SafeInlineMath } from './markdown'
import { QuickPlot, VisualStudio } from './visuals'
import { WhiteboardSheet } from './WhiteboardSheet'

const PROVIDER_LABELS: Record<AiProvider, string> = {
  openrouter: 'OpenRouter',
  google: 'Google Gemini',
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  groq: 'Groq',
}

const YT_ID_RE =
  /^https:\/\/(?:(?:(?:www|m)\.)?youtube\.com\/(?:watch\?v=|shorts\/|embed\/|live\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})$/

export function isVideoLecture(l: Pick<Lecture, 'mediaKind' | 'sourceKind' | 'sourceUrl'>): boolean {
  return l.mediaKind === 'video' || (l.sourceKind === 'youtube' && !!l.sourceUrl)
}

export function youtubeVideoId(sourceUrl?: string): string | null {
  if (!sourceUrl) return null
  const m = YT_ID_RE.exec(sourceUrl)
  return m ? m[1] : null
}

export function youtubeEmbedUrl(sourceUrl?: string, startSec = 0, origin = ''): string | null {
  const videoId = youtubeVideoId(sourceUrl)
  if (!videoId) return null
  const params = ['enablejsapi=1', 'rel=0', 'modestbranding=1']
  if (origin && origin !== 'null') params.push('origin=' + encodeURIComponent(origin))
  const start = Math.floor(startSec)
  if (Number.isFinite(start) && start > 0) params.push('start=' + start)
  return `https://www.youtube-nocookie.com/embed/${videoId}?${params.join('&')}`
}

export interface LectureVisualEntry {
  key: string
  messageId: string
  visual: ChatVisual
}

export function lectureVisualEntriesFor(db: Library, lectureId: string): LectureVisualEntry[] {
  const threadIds = new Set(db.threads.filter((t) => t.lectureId === lectureId).map((t) => t.id))
  const seen = new Set<string>()
  const out: LectureVisualEntry[] = []
  const lecture = db.lectures.find((item) => item.id === lectureId)
  if (lecture?.visuals?.length) {
    for (let j = 0; j < lecture.visuals.length; j++) {
      const v = lecture.visuals[j]
      const dedupeKey = `${v.kind}|${v.title}|${v.spec}`
      if (seen.has(dedupeKey)) continue
      seen.add(dedupeKey)
      out.push({ key: `${lectureId}:lecture:${j}:${v.id}`, messageId: 'lecture', visual: v })
    }
  }
  for (let i = db.messages.length - 1; i >= 0; i--) {
    const m = db.messages[i]
    if (!m.visuals.length) continue
    const linked = threadIds.has(m.threadId) || m.citations.some((c) => c.lectureId === lectureId)
    if (!linked) continue
    for (let j = 0; j < m.visuals.length; j++) {
      const v = m.visuals[j]
      const dedupeKey = `${v.kind}|${v.title}|${v.spec}`
      if (seen.has(dedupeKey)) continue
      seen.add(dedupeKey)
      out.push({ key: `${lectureId}:${m.id}:${j}:${v.id}`, messageId: m.id, visual: v })
    }
  }
  return out
}

export function lectureVisualsFor(db: Library, lectureId: string): ChatVisual[] {
  return lectureVisualEntriesFor(db, lectureId).map((entry) => entry.visual)
}

export interface ViewportRect {
  top: number
  bottom: number
}

// Auto-follow during playback only when the user is already viewing the active transcript line.
export function shouldFollowActiveLine(
  prevRect: ViewportRect | null,
  nextRect: ViewportRect,
  viewportHeight: number,
  topMargin = 104,
  bottomMargin = 20,
): boolean {
  const isVisible = (r: ViewportRect | null) =>
    !!r && r.bottom > 0 && r.top < viewportHeight
  if (!isVisible(prevRect) && !isVisible(nextRect)) return false
  return nextRect.top < topMargin || nextRect.bottom > viewportHeight - bottomMargin
}

function downloadBlob(blob: Blob, filename: string) {
  const link = document.createElement('a')
  const href = URL.createObjectURL(blob)
  try {
    link.href = href
    link.download = filename
    document.body.append(link)
    link.click()
  } finally {
    link.remove()
    // Allow the webview to start the download before releasing its blob.
    window.setTimeout(() => URL.revokeObjectURL(href), 1000)
  }
}

function assignMarkers(rows: TranscriptSegment[], marks: Marker[]) {
  const bySegment = new Map<string, Marker[]>()
  for (const r of rows) bySegment.set(r.id, [])
  if (!rows.length) return bySegment
  for (const m of marks) {
    let target = rows.find((r) => m.timestampSec >= r.startSec && m.timestampSec < r.endSec)
    if (!target) {
      target = rows.reduce((best, r) => {
        const dBest = Math.min(Math.abs(m.timestampSec - best.startSec), Math.abs(m.timestampSec - best.endSec))
        const dCur = Math.min(Math.abs(m.timestampSec - r.startSec), Math.abs(m.timestampSec - r.endSec))
        return dCur < dBest ? r : best
      }, rows[0])
    }
    bySegment.get(target.id)!.push(m)
  }
  return bySegment
}

export function Reader() {
  const { db, page, change, current, open, toast, keys, capture, deleteLecture, locked, generation } = useStore()
  const l = lesson(db, page.id)
  const s = subject(db, l.subjectId)
  const isSample = !!db.samples[l.id]
  const report = capture.reports[l.id]

  const showVideo = !isSample && isVideoLecture(l)
  const ytId = showVideo && l.sourceKind === 'youtube' ? youtubeVideoId(l.sourceUrl) : null
  const isYoutubeVideo = !!ytId
  const isLocalVideo = showVideo && l.sourceKind === 'file'

  const rows = useMemo(() => segments(db, l.id), [db.samples[l.id], db.transcripts[l.id], l.id, l.durationSec])
  const period = useMemo(() => {
    if (!isSample) return l.durationSec
    return transcript(db, l.id).at(-1)?.endSec || l.durationSec
  }, [isSample, db.samples[l.id], l.id, l.durationSec])

  const lectureVisualEntries = useMemo(
    () => lectureVisualEntriesFor(db, l.id),
    [db.threads, db.messages, l.id, l.visuals],
  )
  const lectureVisuals = useMemo(
    () => lectureVisualEntries.map((entry) => entry.visual),
    [lectureVisualEntries],
  )
  const lectureVisualKeys = useMemo(
    () => lectureVisualEntries.map((entry) => entry.key),
    [lectureVisualEntries],
  )
  const [visualMode, setVisualMode] = useState<'lecture' | 'quick'>(() =>
    lectureVisuals.length > 0 ? 'lecture' : 'quick',
  )

  useEffect(() => {
    setVisualMode(lectureVisuals.length > 0 ? 'lecture' : 'quick')
  }, [l.id, lectureVisuals.length > 0])

  const [filter, select] = useState<MarkerKind | 'all'>('all')
  const [playing, setPlaying] = useState(false)
  const [ytPlaying, setYtPlaying] = useState(false)
  const [videoOpen, setVideoOpen] = useState(true)
  const [speed, setSpeed] = useState(1)
  const [time, setTime] = useState(Math.min(page.at, l.durationSec))

  const [audioUrl, setAudioUrl] = useState<string>(() => (isSample ? recording(db, l.id) : ''))
  const [audioState, setAudioState] = useState<'loading' | 'ready' | 'missing' | 'error'>(
    isSample ? 'ready' : 'loading',
  )
  const [audioMessage, setAudioMessage] = useState('')

  const [localVideoUrl, setLocalVideoUrl] = useState('')
  const [localVideoState, setLocalVideoState] = useState<'idle' | 'loading' | 'ready' | 'missing'>(
    isLocalVideo ? 'loading' : 'idle',
  )

  const [plain, showPlain] = useState(false)
  const [retrying, setRetrying] = useState(false)
  const [retryError, setRetryError] = useState('')
  const [exporting, setExporting] = useState(false)
  const [copyText, setCopyText] = useState('')

  // Reviewable lecture brief draft state
  const [briefBusy, setBriefBusy] = useState(false)
  const [briefError, setBriefError] = useState('')
  const [briefDraft, setBriefDraft] = useState<LectureBrief | null>(null)
  const [draftTitle, setDraftTitle] = useState('')
  const [draftTags, setDraftTags] = useState('')
  const [draftBullets, setDraftBullets] = useState('')

  // Delete confirmation state
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [showWhiteboard, setShowWhiteboard] = useState(false)

  // Inline transcript editing state
  const [editingSegId, setEditingSegId] = useState('')
  const [editingSegText, setEditingSegText] = useState('')
  const canEditTranscript = !isPractice(db, l.id) && !locked

  function saveSegmentEdit(segmentId: string) {
    if (!editingSegText.trim()) return
    change((d) => editTranscriptSegment(d, l.id, segmentId, editingSegText))
    setEditingSegId('')
    setEditingSegText('')
    toast('Transcript updated')
  }

  const audioRef = useRef<HTMLAudioElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const ytFrameRef = useRef<HTMLIFrameElement>(null)
  const base = useRef(0)
  const playingRef = useRef(false)
  playingRef.current = playing
  const prevActiveIdRef = useRef<string | null>(null)
  const jumpedRouteRef = useRef('')

  // Freeze initial YouTube start offset per lecture so scrubbing does not reload the iframe.
  const initialStartRef = useRef<{ id: string; start: number }>({ id: l.id, start: page.at })
  if (initialStartRef.current.id !== l.id) {
    initialStartRef.current = { id: l.id, start: page.at }
  }
  const embedOrigin =
    typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null'
      ? window.location.origin
      : ''
  const ytEmbedSrc = isYoutubeVideo
    ? youtubeEmbedUrl(l.sourceUrl, initialStartRef.current.start, embedOrigin)
    : null

  function sendYoutubeCommand(func: string, args: unknown[] = []) {
    if (!isYoutubeVideo || !videoOpen) return
    ytFrameRef.current?.contentWindow?.postMessage(
      JSON.stringify({ event: 'command', func, args }),
      'https://www.youtube-nocookie.com',
    )
  }

  // Load local video (for imported video files) or local audio (with fallback).
  useEffect(() => {
    setPlaying(false)
    setYtPlaying(false)
    setVideoOpen(true)
    setEditingSegId('')
    setEditingSegText('')

    if (isSample) {
      const sampleAudio = recording(db, l.id)
      setLocalVideoUrl('')
      setLocalVideoState('idle')
      setAudioUrl(sampleAudio || '')
      setAudioState(sampleAudio ? 'ready' : 'missing')
      setAudioMessage(sampleAudio ? '' : 'This source build includes sample text without narration.')
      return
    }

    let alive = true
    let audioObjectUrl = ''
    let videoObjectUrl = ''
    setAudioUrl('')
    setLocalVideoUrl('')
    setAudioMessage('')

    const loadLocalAudio = () => {
      setAudioState('loading')
      recorder
        .audio(l.id)
        .then((blob) => {
          if (!alive) return
          audioObjectUrl = URL.createObjectURL(blob)
          setAudioUrl(audioObjectUrl)
          setAudioState('ready')
        })
        .catch((err) => {
          if (!alive) return
          if (err === 'no_audio') {
            setAudioState('missing')
            setAudioMessage(
              isYoutubeVideo
                ? ''
                : 'No local audio on this device. Transcript and markers still work.',
            )
          } else {
            setAudioState('error')
            setAudioMessage(describeError(err))
          }
        })
    }

    if (isLocalVideo) {
      setLocalVideoState('loading')
      setAudioState('loading')
      recorder
        .video(l.id)
        .then((blob) => {
          if (!alive) return
          videoObjectUrl = URL.createObjectURL(blob)
          setLocalVideoUrl(videoObjectUrl)
          setLocalVideoState('ready')
          setAudioState('ready')
        })
        .catch(() => {
          if (!alive) return
          setLocalVideoState('missing')
          loadLocalAudio()
        })
    } else {
      setLocalVideoState('idle')
      loadLocalAudio()
    }

    return () => {
      alive = false
      if (audioObjectUrl) URL.revokeObjectURL(audioObjectUrl)
      if (videoObjectUrl) URL.revokeObjectURL(videoObjectUrl)
    }
  }, [l.id, isSample, isLocalVideo, isYoutubeVideo])

  // Coordinate YouTube iframe playback & live timestamp updates via postMessage.
  useEffect(() => {
    if (!isYoutubeVideo) return
    function onMessage(event: MessageEvent) {
      if (
        event.origin !== 'https://www.youtube-nocookie.com' &&
        event.origin !== 'https://www.youtube.com'
      ) {
        return
      }
      if (!ytFrameRef.current?.contentWindow || event.source !== ytFrameRef.current.contentWindow) {
        return
      }
      let data: unknown = event.data
      if (typeof data === 'string') {
        try {
          data = JSON.parse(data)
        } catch {
          return
        }
      }
      if (!data || typeof data !== 'object') return
      const payload = data as {
        event?: string
        info?: { currentTime?: unknown; playerState?: unknown }
      }
      if (payload.event !== 'infoDelivery' || !payload.info) return
      const { currentTime, playerState } = payload.info
      if (playerState === 1) {
        setYtPlaying(true)
        audioRef.current?.pause()
      } else if (playerState === 0 || playerState === 2 || playerState === 5) {
        setYtPlaying(false)
      }
      if (typeof currentTime === 'number' && Number.isFinite(currentTime) && !playingRef.current) {
        setTime(Math.max(0, Math.min(l.durationSec, currentTime)))
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [isYoutubeVideo, l.durationSec])

  // Sync any completed local transcript chunks on enter for real lectures.
  useEffect(() => {
    if (!isSample && (l.status === 'queued_transcribe' || !rows.length)) {
      void capture.refreshText(l.id)
    }
  }, [l.id, isSample])

  const useUnifiedVideo = isLocalVideo && localVideoState === 'ready' && !!localVideoUrl
  const mediaEl = () => (useUnifiedVideo ? videoRef.current : audioRef.current)
  const playerReady = useUnifiedVideo || (audioState === 'ready' && !!audioUrl)
  const canMark = !isSample && (playerReady || isYoutubeVideo)
  const hasOfflineAudio = !isSample && (audioState === 'loading' || audioState === 'ready' || localVideoState === 'ready')

  const marks = useMemo(
    () => db.markers.filter((m) => m.lectureId === l.id).sort((a, b) => a.timestampSec - b.timestampSec),
    [db.markers, l.id],
  )
  const mappedMarkers = useMemo(() => assignMarkers(rows, marks), [rows, marks])
  const active =
    rows.find((r) => r.startSec <= time && r.endSec > time) ??
    (time >= l.durationSec ? rows.at(-1) : undefined)
  const show =
    filter === 'all'
      ? rows
      : rows.filter((row) => (mappedMarkers.get(row.id) ?? []).some((m) => m.kind === filter))

  const needsTranscription =
    !isSample &&
    l.transcriptSource !== 'youtube_captions' &&
    (l.status === 'queued_transcribe' ||
      (report ? report.completed < report.chunks || !!report.error : false))
  const localOnly = l.transcriptSource === 'local' && needsTranscription
  const retryLabel = localOnly ? 'Transcribe now' : 'Retry transcription'

  async function saveAudio() {
    if (exporting || isSample) return
    setExporting(true)
    try {
      const { blob, extension } = await recorder.exportAudio(l.id)
      downloadBlob(blob, audioFilename(l.title, extension))
    } catch (err) {
      setAudioMessage(describeError(err))
    } finally {
      setExporting(false)
    }
  }

  async function copyLink() {
    if (!l.sourceUrl) return
    const at = mediaEl()?.currentTime ?? time
    const url = youtubeLink(l.sourceUrl, at)
    try {
      await navigator.clipboard.writeText(url)
      setCopyText('')
      toast(at >= 1 ? 'YouTube link copied at ' + clock(at) : 'YouTube link copied')
    } catch {
      setCopyText(url)
    }
  }

  function mark(kind: MarkerKind) {
    if (locked || !canMark) return
    const at = playing ? (mediaEl()?.currentTime ?? time) : time
    change((d) => markPlayback(d, l.id, kind, at))
    toast(meanings[kind] + ' at ' + clock(at))
  }

  useEffect(() => {
    if (!canMark) return
    function keydown(event: KeyboardEvent) {
      if (
        event.repeat ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        document.querySelector('dialog') ||
        (event.target instanceof HTMLElement &&
          event.target.closest('input:not([type=range]), textarea, select, [contenteditable]'))
      )
        return
      const kind = kinds.find((k) => symbols[k] === event.key)
      if (kind) {
        event.preventDefault()
        mark(kind)
      }
    }
    window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  }, [canMark, locked, l.id, time, playing])

  function downloadText() {
    if (!rows.length) return
    const text = rows.map((row) => row.text).join('\n\n')
    const name = [
      'moose',
      s.shortCode.replace(/\W+/g, '-').toLowerCase() || 'lecture',
      l.startedAt.slice(0, 10),
      l.lectureNumber,
    ].join('-')
    downloadBlob(new Blob([text + '\n'], { type: 'text/plain;charset=utf-8' }), name + '.txt')
  }

  function seek(t: number) {
    const next = Math.max(0, Math.min(l.durationSec, t))
    const el = mediaEl()
    if (el && (useUnifiedVideo || audioUrl)) {
      if (isSample && isPractice(db, l.id)) {
        base.current = Math.max(0, Math.floor(Math.min(l.durationSec - 0.001, next) / period)) * period
        el.currentTime = next - base.current
      } else {
        base.current = 0
        el.currentTime = next
      }
      if (next >= l.durationSec) el.pause()
    }
    if (isYoutubeVideo) {
      sendYoutubeCommand('seekTo', [Math.floor(next), true])
    }
    setTime(next)
  }

  function play() {
    if (!playerReady) return
    setAudioMessage('')
    if (isYoutubeVideo) sendYoutubeCommand('pauseVideo')
    const el = mediaEl()
    if (!el) return
    if (time >= l.durationSec) seek(0)
    el.playbackRate = speed
    el.play().catch((e) => {
      if (e.name !== 'AbortError')
        setAudioMessage('Playback unavailable here. The transcript and timestamps still work.')
    })
  }

  function update() {
    const el = mediaEl()
    if (!el) return
    const t = base.current + el.currentTime
    if (t >= l.durationSec) {
      el.pause()
      setTime(l.durationSec)
    } else setTime(t)
  }

  function ended() {
    if (isSample && isPractice(db, l.id) && base.current + period < l.durationSec - 0.001) {
      seek(base.current + period)
      play()
    } else setTime(l.durationSec)
  }

  useEffect(() => {
    if (page.at > 0) seek(page.at)
  }, [page.at, audioUrl, localVideoUrl])

  useEffect(() => {
    if (plain || page.at <= 0 || !active) return
    const routeKey = `${l.id}:${page.at}`
    if (jumpedRouteRef.current === routeKey) return
    const el = document.getElementById(active.id)
    if (!el) return
    jumpedRouteRef.current = routeKey
    prevActiveIdRef.current = active.id
    const r = el.getBoundingClientRect()
    if (r.top < 110 || r.bottom > window.innerHeight - 60) {
      el.scrollIntoView({ block: 'center' })
    }
  }, [l.id, page.at, active?.id, plain])

  useEffect(() => {
    const nextId = active?.id ?? null
    const prevId = prevActiveIdRef.current
    prevActiveIdRef.current = nextId
    if (plain || !nextId || !(playing || ytPlaying)) return
    const nextEl = document.getElementById(nextId)
    if (!nextEl) return
    const prevEl = prevId && prevId !== nextId ? document.getElementById(prevId) : null
    const prevRect = prevEl ? prevEl.getBoundingClientRect() : null
    const nextRect = nextEl.getBoundingClientRect()
    if (shouldFollowActiveLine(prevRect, nextRect, window.innerHeight)) {
      nextEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    }
  }, [active?.id, playing, ytPlaying, plain])

  async function handleRetry() {
    if (retrying || !needsTranscription) return
    setRetrying(true)
    setRetryError('')
    try {
      await capture.retry(l.id)
      toast(localOnly ? 'Transcription started' : 'Transcription retry started')
    } catch (err) {
      setRetryError(describeError(err))
    } finally {
      setRetrying(false)
    }
  }

  async function generateBrief(localOnly = false) {
    if (briefBusy) return
    const gen = generation.current
    setBriefBusy(true)
    setBriefError('')
    try {
      await library.save(current())
      const provider: AiProvider | undefined = localOnly ? undefined : db.settings.tutorProvider || 'openrouter'
      const model = localOnly ? undefined : db.settings.tutorModel || defaultModel
      const result = await library.brief(l.id, model, localOnly, provider)
      if (gen !== generation.current) return
      setBriefDraft(result)
      setDraftTitle(result.title)
      setDraftTags(result.topicTags.join(', '))
      setDraftBullets(result.briefBullets.join('\n'))
    } catch (err) {
      if (gen === generation.current) setBriefError(describeError(err))
    } finally {
      if (gen === generation.current) setBriefBusy(false)
    }
  }

  function applyBrief() {
    const cleanTitle = draftTitle.trim() || l.title
    const tags = draftTags
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean)
      .slice(0, 8)
    const bullets = draftBullets
      .split(/\r?\n/)
      .map((b) => b.replace(/^[-*•]\s*/, '').trim())
      .filter(Boolean)
      .slice(0, 8)
    change((d) => ({
      ...d,
      lectures: d.lectures.map((item) =>
        item.id === l.id
          ? { ...item, title: cleanTitle, topicTags: tags, briefBullets: bullets }
          : item,
      ),
    }))
    setBriefDraft(null)
    toast('Lecture brief updated')
  }

  async function handleDelete() {
    if (deleting || locked) return
    setDeleting(true)
    try {
      await deleteLecture(l.id)
      go('library/' + s.id)
      toast('Lecture deleted')
    } catch (err) {
      setAudioMessage(describeError(err))
      setDeleting(false)
    }
  }

  const transcriptStatus = isSample
    ? 'Sample transcript'
    : localOnly
      ? 'Available to transcribe'
      : needsTranscription
        ? report && report.chunks > 0
          ? `Transcription pending · ${report.completed}/${report.chunks} parts`
          : 'Transcription pending'
        : rows.length
          ? 'Transcript ready'
          : 'No speech detected'

  const wideViewport = typeof window !== 'undefined' ? window.innerWidth >= 1000 : true
  const showPlayerBar = !isYoutubeVideo || audioState !== 'missing'

  return (
    <article className="reader">
      <div className="row between reader-links">
        <button className="back" onClick={() => go('library/' + s.id)}>
          <ArrowLeft />
          {s.name}
        </button>
        <button className="text-link" onClick={() => go('tutor/' + s.id + '/for-' + l.id)}>
          <MessageCircle />
          Ask tutor
        </button>
      </div>
      <div className="caps row">
        <Circle s={s} />
        Lecture {l.lectureNumber} · {dateText(l.startedAt, 'date')}
      </div>
      <h2 className="article-title">{l.title}</h2>
      {(l.sourceKind || l.language || l.transcriptSource) && (
        <div className="source-line row between wrap">
          <SourceInfo item={l} />
          {l.sourceKind === 'youtube' && l.sourceUrl && (
            <button
              className="text-link"
              onClick={() => void copyLink()}
              title={time >= 1 ? 'Copy link at ' + clock(time) : 'Copy video link'}
            >
              <Link2 /> Copy YouTube link
            </button>
          )}
        </div>
      )}
      {copyText && (
        <label className="fine">
          Select and copy this link
          <input readOnly autoFocus value={copyText} onFocus={(e) => e.target.select()} />
        </label>
      )}
      <div className="transcript-ready">
        <div className={'fine row ' + (needsTranscription ? 'accent' : 'green')}>
          <FileCheck />
          {transcriptStatus}
        </div>
        {rows.length > 0 && (
          <>
            <button
              className="text-link"
              aria-expanded={plain}
              aria-controls="plain-transcript"
              onClick={() => {
                if (!plain) {
                  mediaEl()?.pause()
                  sendYoutubeCommand('pauseVideo')
                }
                showPlain(!plain)
              }}
            >
              {plain ? 'Hide full text' : 'Read full text'}
              <ChevronDown />
            </button>
            <button
              className="text-link"
              onClick={downloadText}
              aria-label="Download transcript as text"
            >
              <Download />
              Download transcript
            </button>
          </>
        )}
        {hasOfflineAudio && (
          <button
            className="text-link"
            disabled={exporting || (!useUnifiedVideo && audioState !== 'ready')}
            onClick={() => void saveAudio()}
          >
            <Download />
            {exporting ? 'Preparing audio…' : 'Save audio'}
          </button>
        )}
        {needsTranscription && audioState !== 'missing' && (
          <button
            className="secondary retry-btn"
            disabled={retrying || !keys?.deepgram}
            title="Send pending audio to Deepgram using API credit"
            onClick={() => void handleRetry()}
          >
            <RefreshCw />
            {retrying ? 'Starting…' : retryLabel}
          </button>
        )}
      </div>

      {needsTranscription && (retryError || report?.error) && (
        <div className="notice error reader-alert row between wrap" role="alert">
          <span>{retryError || describeError(report!.error)}</span>
          {keys && !keys.deepgram && (
            <button className="text-link" onClick={() => open('keys')}>
              <KeyRound /> Open API keys
            </button>
          )}
        </div>
      )}

      {needsTranscription && audioState !== 'missing' && keys && !keys.deepgram && !retryError && !report?.error && (
        <div className="notice reader-alert row between wrap">
          <span>Add a Deepgram key in Settings → API keys, then choose {retryLabel}.</span>
          <button className="text-link" onClick={() => open('keys')}>
            <KeyRound /> API keys
          </button>
        </div>
      )}

      <div className="plain-transcript" id="plain-transcript" hidden={!plain}>
        {plain && rows.map((r) => <p key={r.id}>{r.text}</p>)}
        <button
          className="text-link"
          onClick={() => {
            showPlain(false)
            document.querySelector('.transcript-ready')?.scrollIntoView({ block: 'start' })
          }}
        >
          Back to timestamps
        </button>
      </div>

      {isPractice(db, l.id) && (
        <p className="fine sample-note">
          Practice audio repeats to match the timer. Your markers keep their original times.
        </p>
      )}

      <div className="reader-grid">
        <div className="reader-main">
          {showVideo && (isYoutubeVideo || useUnifiedVideo) && (
            <section className="video-stage" aria-label="Video playback">
              <div className="video-stage-bar row between">
                <span className="caps row">
                  <Film aria-hidden="true" />
                  {isYoutubeVideo ? 'YouTube video' : 'Local video'}
                </span>
                <button
                  type="button"
                  className="text-link"
                  aria-expanded={videoOpen}
                  onClick={() => {
                    if (videoOpen) sendYoutubeCommand('pauseVideo')
                    setVideoOpen((v) => !v)
                  }}
                >
                  {videoOpen ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                  {videoOpen ? 'Hide video' : 'Show video'}
                </button>
              </div>
              {videoOpen && isYoutubeVideo && ytEmbedSrc && (
                <>
                  <div className="video-frame">
                    <iframe
                      ref={ytFrameRef}
                      src={ytEmbedSrc}
                      title={l.title}
                      referrerPolicy="strict-origin-when-cross-origin"
                      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                      allowFullScreen
                      onLoad={() => {
                        ytFrameRef.current?.contentWindow?.postMessage(
                          JSON.stringify({ event: 'listening' }),
                          'https://www.youtube-nocookie.com',
                        )
                      }}
                    />
                  </div>
                  {audioState === 'ready' && (
                    <div className="video-note fine">
                      Offline audio is ready below if this video is unavailable offline or embedding is disabled.
                    </div>
                  )}
                </>
              )}
              {videoOpen && useUnifiedVideo && (
                <div className="video-frame">
                  <video
                    ref={videoRef}
                    src={localVideoUrl}
                    preload="metadata"
                    playsInline
                    onTimeUpdate={update}
                    onPlay={() => setPlaying(true)}
                    onPause={() => setPlaying(false)}
                    onError={() => {
                      setLocalVideoState('missing')
                      setAudioMessage('Video playback unavailable here. Falling back to audio.')
                    }}
                    onEnded={ended}
                    onLoadedMetadata={() => {
                      if (videoRef.current) videoRef.current.playbackRate = speed
                      if (page.at > 0) seek(page.at)
                    }}
                  />
                </div>
              )}
            </section>
          )}

          {isYoutubeVideo && audioState === 'missing' && (
            <div className="video-status-bar row between wrap" role="status">
              <span className="fine">Playing via YouTube video · no offline audio saved</span>
              <time className="fine">{clock(time)} / {clock(l.durationSec)}</time>
            </div>
          )}

          {showPlayerBar && (
            <div className="player">
              {!useUnifiedVideo && audioUrl && (
                <audio
                  ref={audioRef}
                  preload="metadata"
                  src={audioUrl}
                  onTimeUpdate={update}
                  onPlay={() => setPlaying(true)}
                  onPause={() => setPlaying(false)}
                  onError={() => setAudioMessage('Could not play this audio here. You can still save a copy.')}
                  onEnded={ended}
                  onLoadedMetadata={() => {
                    if (page.at > 0) seek(page.at)
                  }}
                />
              )}
              <div className="row controls">
                <IconButton
                  icon={RotateCcw}
                  label="Back 10 seconds"
                  disabled={!playerReady}
                  onClick={() => seek(time - 10)}
                />
                <IconButton
                  className="play"
                  icon={playing ? Pause : Play}
                  label={playing ? 'Pause playback' : 'Play lecture'}
                  disabled={!playerReady}
                  onClick={() => (playing ? mediaEl()?.pause() : play())}
                />
                <IconButton
                  icon={RotateCw}
                  label="Forward 10 seconds"
                  disabled={!playerReady}
                  onClick={() => seek(time + 10)}
                />
              </div>
              <div className="track row">
                <time>{clock(time)}</time>
                <input
                  type="range"
                  value={time}
                  min={0}
                  max={l.durationSec}
                  step=".01"
                  disabled={!playerReady}
                  aria-label="Playback position"
                  aria-valuetext={clock(time) + ' of ' + clock(l.durationSec)}
                  style={{ '--pct': (100 * time) / Math.max(0.01, l.durationSec) + '%' } as React.CSSProperties}
                  onChange={(e) => seek(+e.target.value)}
                />
                <time>{clock(l.durationSec)}</time>
              </div>
              <select
                title="Playback speed"
                aria-label="Playback speed"
                disabled={!playerReady}
                value={speed}
                onChange={(e) => {
                  const v = +e.target.value
                  setSpeed(v)
                  const el = mediaEl()
                  if (el) el.playbackRate = v
                }}
              >
                {[0.75, 1, 1.25, 1.5, 1.75, 2].map((v) => (
                  <option key={v} value={v}>
                    {v}×
                  </option>
                ))}
              </select>
            </div>
          )}

          {canMark && (
            <div className="row wrap playback-marks" role="group" aria-label="Mark playback">
              <span className="fine">Mark at {clock(time)}</span>
              {kinds.map((k) => (
                <button
                  key={k}
                  title={meanings[k] + ' (' + symbols[k] + ')'}
                  onClick={() => mark(k)}
                  aria-label={'Mark ' + meanings[k]}
                  aria-keyshortcuts={symbols[k]}
                >
                  <Label kind={k} />
                  {meanings[k]}
                </button>
              ))}
            </div>
          )}
          {isLocalVideo && localVideoState === 'loading' && <p className="fine">Loading local video…</p>}
          {!isLocalVideo && audioState === 'loading' && <p className="fine">Loading local audio…</p>}
          {audioMessage && (
            <p className="fine" role="status">
              {audioMessage}
            </p>
          )}

          <section className="transcript">
            <h2>Transcript</h2>
            <div className="filters row">
              <button aria-pressed={filter === 'all'} onClick={() => select('all')}>
                All
              </button>
              {kinds.map((k) => (
                <button key={k} aria-pressed={filter === k} onClick={() => select(k)}>
                  <Label kind={k} />
                  {meanings[k]} <span>{l.markerCount[k]}</span>
                </button>
              ))}
            </div>

            {rows.length > 0 ? (
              <>
                {show.map((r) => (
                  <div
                    id={r.id}
                    key={r.id}
                    className={'segment' + (active?.id === r.id ? ' current' : '')}
                  >
                    {editingSegId === r.id ? (
                      <form
                        className="segment-editor"
                        onSubmit={(e) => {
                          e.preventDefault()
                          saveSegmentEdit(r.id)
                        }}
                      >
                        <button
                          type="button"
                          className="segment-editor-time"
                          onClick={() => seek(r.startSec)}
                          title="Jump to timestamp"
                        >
                          {clock(r.startSec)}
                        </button>
                        <div className="segment-editor-body">
                          <textarea
                            aria-label="Edit transcript line"
                            rows={2}
                            maxLength={2000}
                            value={editingSegText}
                            autoFocus
                            onChange={(e) => setEditingSegText(e.target.value)}
                            onKeyDown={(e) => {
                              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                                e.preventDefault()
                                saveSegmentEdit(r.id)
                              } else if (e.key === 'Escape') {
                                e.preventDefault()
                                setEditingSegId('')
                              }
                            }}
                          />
                          <div className="segment-editor-actions row">
                            <button type="submit" className="primary" disabled={!editingSegText.trim()}>
                              Save
                            </button>
                            <button
                              type="button"
                              className="text-link"
                              onClick={() => {
                                setEditingSegId('')
                                setEditingSegText('')
                              }}
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      </form>
                    ) : (
                      <div className="segment-row">
                        <button
                          className="jump"
                          onClick={() => seek(r.startSec)}
                          aria-current={active?.id === r.id ? 'true' : undefined}
                        >
                          <time>{clock(r.startSec)}</time>
                          <span>{r.text}</span>
                        </button>
                        {canEditTranscript && (
                          <button
                            type="button"
                            className="icon segment-edit"
                            aria-label={'Edit transcript at ' + clock(r.startSec)}
                            title="Edit line"
                            onClick={() => {
                              setEditingSegId(r.id)
                              setEditingSegText(r.text)
                            }}
                          >
                            <Pencil aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    )}
                    {(mappedMarkers.get(r.id) ?? [])
                      .filter((m) => filter === 'all' || m.kind === filter)
                      .map((m) => (
                        <button className="stamp" key={m.id} onClick={() => seek(m.timestampSec)}>
                          <Label kind={m.kind} />
                          {meanings[m.kind]} · {clock(m.timestampSec)}
                        </button>
                      ))}
                  </div>
                ))}
                {!show.length && <p className="fine">No markers of this kind in this lecture.</p>}
              </>
            ) : (
              <div className="transcript-empty">
                <p className="fine">
                  {localOnly
                    ? 'Listen and mark moments now. Transcribe now sends audio to Deepgram and uses API credit.'
                    : needsTranscription
                      ? 'Transcript lines appear here as Deepgram finishes each part.'
                      : 'No spoken transcript lines were found for this recording.'}
                </p>
                {marks.filter((m) => filter === 'all' || m.kind === filter).length > 0 && (
                  <div className="unlinked-markers">
                    <h3>Saved markers</h3>
                    <div className="row wrap">
                      {marks
                        .filter((m) => filter === 'all' || m.kind === filter)
                        .map((m) => (
                          <button className="stamp" key={m.id} onClick={() => seek(m.timestampSec)}>
                            <Label kind={m.kind} />
                            {meanings[m.kind]} · {clock(m.timestampSec)}
                          </button>
                        ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>
        </div>

        <aside className="reader-side">
          <details open={wideViewport || !!briefDraft}>
            <summary>
              <BookOpen />
              Lecture brief <ChevronDown />
            </summary>
            {briefDraft ? (
              <div className="brief-review form">
                <span className="fine green">
                  Draft ready ·{' '}
                  {briefDraft.source === 'local'
                    ? 'Local excerpts'
                    : (PROVIDER_LABELS[briefDraft.source as AiProvider] ?? briefDraft.source)}
                </span>
                <label>
                  Title
                  <input value={draftTitle} maxLength={120} onChange={(e) => setDraftTitle(e.target.value)} />
                </label>
                <label>
                  Topic tags (comma separated)
                  <input value={draftTags} maxLength={240} onChange={(e) => setDraftTags(e.target.value)} />
                </label>
                <label>
                  Brief bullets (one per line)
                  <textarea rows={5} value={draftBullets} onChange={(e) => setDraftBullets(e.target.value)} />
                </label>
                <div className="row wrap">
                  <button type="button" className="primary" onClick={applyBrief}>
                    <Check /> Apply brief
                  </button>
                  <button type="button" className="text-link" onClick={() => setBriefDraft(null)}>
                    Discard
                  </button>
                </div>
              </div>
            ) : (
              <>
                {l.briefBullets.length ? (
                  <ul>
                    {l.briefBullets.map((t, i) => (
                      <li key={i}>
                        <SafeInlineMath text={t} />
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="fine brief-empty">
                    {rows.length
                      ? 'Generate a reviewable title, tags, and summary from this transcript.'
                      : 'A brief can be generated once the transcript is ready.'}
                  </p>
                )}
                {l.topicTags.length > 0 && (
                  <div className="row tags">
                    {l.topicTags.map((t) => (
                      <span className="tag" key={t}>
                        {t}
                      </span>
                    ))}
                  </div>
                )}
                {!isSample && rows.length > 0 && (
                  <div className="brief-actions">
                    <button
                      type="button"
                      className="secondary"
                      disabled={briefBusy}
                      onClick={() => void generateBrief(false)}
                    >
                      <Sparkles />
                      {briefBusy
                        ? 'Drafting brief…'
                        : l.briefBullets.length
                          ? 'Refresh brief'
                          : 'Generate brief'}
                    </button>
                    {briefError && (
                      <div className="brief-error">
                        <p className="error" role="alert">
                          {briefError}
                        </p>
                        <button
                          type="button"
                          className="text-link"
                          disabled={briefBusy}
                          onClick={() => void generateBrief(true)}
                        >
                          Use local excerpts instead
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </details>

          <details className="reader-visuals" open={lectureVisuals.length > 0}>
            <summary>
              <ChartSpline />
              Graphs &amp; visuals
              <ChevronDown />
            </summary>
            <div className="reader-visuals-body">
              <button
                type="button"
                className="secondary whiteboard-btn"
                disabled={locked}
                onClick={() => setShowWhiteboard(true)}
              >
                <Camera aria-hidden="true" />
                Whiteboard → visual
              </button>
              {lectureVisuals.length > 0 && (
                <div className="row wrap visual-tabs" role="group" aria-label="Reader visuals mode">
                  <button
                    type="button"
                    className="visual-tab"
                    aria-pressed={visualMode === 'lecture'}
                    onClick={() => setVisualMode('lecture')}
                  >
                    Lecture graphs ({lectureVisuals.length})
                  </button>
                  <button
                    type="button"
                    className="visual-tab"
                    aria-pressed={visualMode === 'quick'}
                    onClick={() => setVisualMode('quick')}
                  >
                    Quick plot
                  </button>
                </div>
              )}
              {lectureVisuals.length > 0 && visualMode === 'lecture' ? (
                <VisualStudio
                  visuals={lectureVisuals}
                  scopeKey={`reader:${l.id}`}
                  itemKeys={lectureVisualKeys}
                  heading="Lecture visuals"
                  compact
                />
              ) : (
                <QuickPlot
                  onAskTutor={() => go('tutor/' + s.id + '/graph-' + l.id)}
                  canAskTutor={!isSample}
                />
              )}
            </div>
          </details>

          <button
            className="secondary debrief"
            disabled={!l.markerCount.confused}
            onClick={() => go('tutor/' + s.id + '/debrief-' + l.id)}
          >
            <Label kind="confused" />
            {l.markerCount.confused ? 'Debrief confused moments (?)' : 'No confused moments'}
          </button>

          <div className="reader-danger">
            {confirmDelete ? (
              <div className="notice">
                <strong>Delete this lecture?</strong>
                <p>
                  Removes the lecture, transcript, and markers from your library
                  {!isSample ? ' and deletes its local media from this PC' : ''}.
                </p>
                <div className="row wrap">
                  <button
                    type="button"
                    className="secondary error"
                    disabled={deleting || locked}
                    onClick={() => void handleDelete()}
                  >
                    <Trash2 /> {deleting ? 'Deleting…' : 'Confirm delete'}
                  </button>
                  <button
                    type="button"
                    className="text-link"
                    disabled={deleting}
                    onClick={() => setConfirmDelete(false)}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                className="text-link error"
                disabled={locked}
                onClick={() => setConfirmDelete(true)}
              >
                <Trash2 /> Delete lecture
              </button>
            )}
          </div>
        </aside>
      </div>
      {showWhiteboard && (
        <WhiteboardSheet
          lectureId={l.id}
          lectureTitle={l.title}
          timestampSec={time}
          onClose={() => setShowWhiteboard(false)}
        />
      )}
    </article>
  )
}
