import {
  importLanguages,
  type FileImport, type ImportLanguage, type ImportProgress, type Lecture,
  type Transcription, type YoutubeImport, type YoutubeProbe,
} from './contract'
import { counts, defaultLanguage, iso, type Library } from './model'
import { checkedStudy, library, media } from './native'

export const languageNames: Record<ImportLanguage, string> = {
  en: 'English', 'pt-BR': 'Portuguese (Brazil)', es: 'Spanish', fr: 'French',
  de: 'German', multi: 'Multilingual', 'en-US': 'English (US)', 'en-GB': 'English (UK)',
  pt: 'Portuguese', 'pt-PT': 'Portuguese (Portugal)', 'es-419': 'Spanish (Latin America)',
}
export const stages: Record<ImportProgress['stage'], string> = {
  probing: 'Checking video…', downloading: 'Downloading audio…', converting: 'Converting to compact Opus…',
  captions: 'Reading captions…', transcribing: 'Transcribing…', ready: 'Ready', error: 'Import interrupted',
}
export const formats = ['mp3', 'm4a', 'wav', 'ogg', 'opus', 'flac', 'webm', 'mp4', 'mkv']
export type ImportMode = YoutubeImport['mode']
const base = (code: string) => code.toLowerCase().split('-')[0]

export function captionMatch(probe: YoutubeProbe, language: ImportLanguage) {
  if (language === 'multi') return null
  // Mirror the native track preference, including creator variants ahead of exact auto tracks.
  for (const kind of ['manualCaptions', 'autoCaptions'] as const) {
    const tracks = probe[kind].filter(code => base(code) === base(language))
    const code = tracks.find(c => c.toLowerCase() === language.toLowerCase())
      ?? tracks.find(c => c.toLowerCase() === base(language))
      ?? tracks.find(c => /-orig$/i.test(c))
      ?? tracks[0]
    if (code) return {kind: kind === 'manualCaptions' ? 'Creator captions' : 'Auto-generated captions', code}
  }
  return null
}

function supported(code: string) {
  const normalized = code.toLowerCase().replace(/-orig$/, '')
  return importLanguages.find(c => c.toLowerCase() === normalized)
    ?? importLanguages.find(c => c === base(normalized))
}

export function suggestedLanguage(subjectLanguage: string, probe?: YoutubeProbe): ImportLanguage {
  const preferred = supported(subjectLanguage)
  if (probe) {
    if (preferred && captionMatch(probe, preferred)) return preferred
    for (const tracks of [probe.manualCaptions, probe.autoCaptions]) {
      // An original track is a better hint than an alphabetically earlier auto translation.
      for (const track of [...tracks.filter(t => /-orig$/i.test(t)), ...tracks]) {
        const code = supported(track)
        if (code && code !== 'multi') return code
      }
    }
  }
  return preferred ?? defaultLanguage
}

export function defaultGlossary(subjectLanguage: string, language: ImportLanguage) {
  return language !== 'multi' && base(language) === base(subjectLanguage)
}

export function cleanPath(input: string) {
  return input.trim().replace(/^"([\s\S]*)"$/, '$1').trim()
}
export function fileTitle(input: string) {
  return (cleanPath(input).split(/[\\/]/).at(-1) ?? '').replace(/\.[^.]+$/, '').trim()
}
export function supportedFile(input: string) {
  const ext = /\.([^.\\/]+)$/.exec(cleanPath(input))?.[1]
  return !!ext && formats.includes(ext.toLowerCase())
}

type Selection = {
  lectureId: string
  title: string
  subjectId: string
  language: ImportLanguage
  glossaryTerms?: string[]
  mode: ImportMode
} & ({source: 'file', filePath: string} | {source: 'youtube', probe: YoutubeProbe, keepAudio?: boolean})

// The input path lives only in the file form and the native request. Keep this snapshot
// separate from the request so even a failed database write can be retried without it.
export interface PendingImport {
  lecture: Omit<Lecture, 'lectureNumber'>
  result: Transcription
}

export async function prepareImport(
  input: Selection, api: Pick<typeof media, 'fileImport' | 'youtubeImport'> = media,
): Promise<PendingImport> {
  const {lectureId, language, mode, subjectId} = input
  const title = input.title.trim()
  if (!title || !subjectId) throw 'invalid'
  const options = {
    lectureId, language,
    ...(mode === 'deepgram' && input.glossaryTerms?.length ? {glossaryTerms: input.glossaryTerms} : {}),
  }
  let result: Transcription
  if (input.source === 'file') {
    if (mode === 'captions' || !supportedFile(input.filePath)) throw 'media_file'
    const request: FileImport = {...options, mode, filePath: cleanPath(input.filePath)}
    result = await api.fileImport(request)
  } else {
    const url = input.probe.sourceUrl
    const retention = input.keepAudio === undefined ? {} : {keepAudio: input.keepAudio}
    if (mode === 'captions') {
      if (language === 'multi' || !captionMatch(input.probe, language)) throw 'captions_missing'
      result = await api.youtubeImport({lectureId, language, url, mode, ...retention})
    } else {
      result = await api.youtubeImport({...options, url, mode, ...retention})
    }
  }

  const {status} = result
  if (status.lectureId !== lectureId || status.state !== 'finished') throw 'lecture_id'
  const now = iso()
  return {
    result,
    lecture: {
      id: lectureId, subjectId, title, sourceKind: input.source,
      mediaKind: input.source === 'youtube' || status.videoMimeType ? 'video' : 'audio',
      ...(input.source === 'youtube' ? {
        sourceUrl: input.probe.sourceUrl,
        ...(input.probe.channel ? {sourceChannel: input.probe.channel} : {}),
      } : {}),
      transcriptSource: mode === 'captions' ? 'youtube_captions' : mode === 'deepgram' ? 'deepgram' : 'local',
      language: status.language || language,
      // Imported media is filed at import time. Never round the duration used by withTranscript.
      startedAt: now, endedAt: now, durationSec: status.durationSec,
      status: status.completed === status.chunks ? 'ready' : 'queued_transcribe',
      markerCount: counts([]), topicTags: [], briefBullets: [],
    },
  }
}

export async function saveImport(db: Library, pending: PendingImport, save = library.save): Promise<Library> {
  const {lecture, result} = pending
  const {id, subjectId} = lecture
  if (db.lectures.some(l => l.id === id) || db.session?.lecture.id === id) throw 'lecture_id'
  const latest = db.lectures.reduce((n, l) => l.subjectId === subjectId ? Math.max(n, l.lectureNumber) : n, 0)
  const active = db.session?.lecture
  const lectureNumber = 1 + Math.max(latest, active?.subjectId === subjectId ? active.lectureNumber : 0)
  const next: Library = {
    ...db, lectures: [{...lecture, lectureNumber}, ...db.lectures],
    transcripts: {...db.transcripts, [id]: result.segments},
  }
  checkedStudy(next)
  await save(next)
  return next
}

export function audioFilename(title: string, extension: 'ogg' | 'wav') {
  const clean = title.normalize('NFC').replace(/[<>:"/\\|?*\p{Cc}\p{Cf}]+/gu, ' ').replace(/\s+/g, ' ').trim()
  const stem = Array.from(clean).slice(0, 100).join('').replace(/^[ .]+|[ .]+$/g, '') || 'lecture'
  // The prefix also protects Windows device names such as CON, AUX and LPT1.
  return 'moose-' + stem + '.' + extension
}

export function youtubeLink(url: string, time: number) {
  const sec = Math.floor(time)
  return !Number.isFinite(sec) || sec <= 0 ? url : url + (url.includes('?') ? '&' : '?') + 't=' + sec + 's'
}
