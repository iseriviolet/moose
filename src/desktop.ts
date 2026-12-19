import { validVisual } from './visualContract'
import { withScenes } from './scenes'
import { conflict } from './schedule'
import type {
  ChatMessage,
  ChatThread,
  ChatVisual,
  Lecture,
  MarkerKind,
  ParsedSchedule,
  RecordingStatus,
  Subject,
  TimetableSlot,
  Transcription,
  TutorAnswer,
} from './contract'
import {
  counts,
  defaultAiProvider,
  defaultLanguage,
  defaultModel,
  isPractice,
  iso,
  startSession,
  THEMES,
  transcript,
  uid,
  type Library,
} from './model'

// Migration is local to the desktop. Old demo flags never count as provider credentials.
export function desktopLibrary(db: Library): Library {
  const settings = db.settings
  const tutorProvider = settings.tutorProvider || defaultAiProvider
  const tutorModel = !settings.tutorModel || settings.tutorModel === 'openrouter/free'
    ? defaultModel
    : settings.tutorModel
  const theme = THEMES.some(t => t.id === settings.theme) ? settings.theme : 'dark'
  return {
    ...db, useClock: true,
    settings: {
      ...settings,
      theme,
      transcriptionProvider: settings.transcriptionProvider === 'local_desktop' ? 'local_desktop' : 'deepgram',
      transcriptionLanguage: settings.transcriptionLanguage || defaultLanguage,
      tutorProvider,
      tutorModel,
      openaiKeyConfigured: false, groqKeyConfigured: false,
    },
  }
}

export function blankStudy() {
  return {subjects:[], slots:[], lectures:[], markers:[], threads:[], messages:[], samples:{}, transcripts:{}}
}

export const languages = [
  ['pt-BR','Português (Brasil)'], ['en-US','English (US)'], ['es','Español'],
  ['fr','Français'], ['de','Deutsch'], ['it','Italiano'],
] as const

export function glossary(value: string) {
  const terms = value.split(/\r?\n|,/).map(s => s.trim()).filter(Boolean)
  // Rust counts a separator after *each* term, including the last one.
  const bytes = new TextEncoder().encode(terms.map(s => s + '\n').join('')).length
  const error = terms.length > 100 ? 'Keep up to 100 terms.'
    : bytes > 1500 ? 'Shorten the glossary to 1,500 bytes or fewer.'
    : terms.some(s => /\p{Cc}/u.test(s)) ? 'Remove tabs and control characters.' : ''
  return {terms,bytes,error}
}

export function removeSubject(db: Library, id: string): Library {
  if (db.session?.lecture.subjectId === id || db.lectures.some(l => l.subjectId === id)) return db
  return {...db, subjects:db.subjects.filter(s => s.id !== id), slots:db.slots.filter(s=>s.subjectId!==id),
    // A saved conversation may still be useful after its last recording was deleted.
    threads:db.threads.map(t => t.subjectId === id ? {...t,subjectId:undefined,lectureId:undefined,atSec:undefined} : t)}
}

export function optionsFor(db: Library, subject: Subject, hasKey: boolean) {
  return {
    language:subject.language || db.settings.transcriptionLanguage || defaultLanguage,
    glossaryTerms:subject.glossaryTerms,
    transcribe:hasKey && db.settings.transcriptionProvider === 'deepgram',
  }
}

export function recoverSession(db: Library, status: RecordingStatus, subjectId: string, now = new Date()): Library {
  if (db.session) return db
  const ss = startSession(db, subjectId, new Date(now.getTime() - status.durationSec * 1000))
  ss.lecture.id = status.lectureId
  ss.elapsed = status.durationSec
  ss.transcribe = status.transcribe
  ss.language = status.language || defaultLanguage
  return { ...db, session: ss }
}

export function discardCloudWarning(
  transcribe: boolean | undefined,
  report?: Pick<RecordingStatus, 'transcribe' | 'chunks' | 'completed'>,
): boolean {
  const cloud = report ? report.transcribe : !!transcribe
  const sent = (report?.chunks ?? 0) > 0 || (report?.completed ?? 0) > 0
  return (cloud && sent) || (report?.completed ?? 0) > 0
}

export function finishSession(db: Library, status: RecordingStatus, now = new Date()): Library {
  const ss = db.session
  if (!ss || ss.lecture.id !== status.lectureId || status.state !== 'finished' || status.durationSec <= 0) return db
  if (db.lectures.some(l => l.id === status.lectureId)) return {...db,session:null}
  const markers = ss.markers.map(m => ({...m,timestampSec:Math.min(m.timestampSec,status.durationSec)}))
  const lecture:Lecture = {...ss.lecture, endedAt:iso(now),durationSec:status.durationSec,
    sourceKind:'recorded',mediaKind:'audio',language:status.language || 'pt-BR',transcriptSource:status.transcribe?'deepgram':'local',
    markerCount:counts(markers), status:'queued_transcribe'}
  return {...db, session:null, lectures:[lecture,...db.lectures],markers:[...db.markers,...markers],
    transcripts:{...db.transcripts,[lecture.id]:[]}}
}

export function markPlayback(db: Library, lectureId: string, kind: MarkerKind, at: number): Library {
  const lecture = db.lectures.find(l => l.id === lectureId)
  if (!lecture || !Number.isFinite(at)) return db
  const timestampSec = Math.min(lecture.durationSec, Math.max(0, at))
  const marker = {id:uid(), lectureId, kind, timestampSec, createdAt:iso()}
  const markers = [...db.markers, marker]
  const markerCount = counts(markers.filter(m => m.lectureId === lectureId))
  return {...db, markers, lectures:db.lectures.map(l => l.id === lectureId ? {...l, markerCount} : l)}
}

export function editTranscriptSegment(
  db: Library,
  lectureId: string,
  segmentId: string,
  nextText: string,
): Library {
  if (!db.lectures.some(l => l.id === lectureId) || isPractice(db, lectureId)) return db
  const cleaned = nextText
    .replace(/\r\n|\r|\n/g, ' ')
    .replace(/\p{Cc}/gu, '')
    .trim()
    .slice(0, 2000)
  if (!cleaned) return db
  const base = db.transcripts[lectureId]?.length ? db.transcripts[lectureId] : transcript(db, lectureId)
  const idx = base.findIndex(s => s.id === segmentId)
  if (idx === -1 || base[idx].text === cleaned) return db
  const updated = base.map((s, i) => (i === idx ? { ...s, text: cleaned, edited: true } : s))
  return { ...db, transcripts: { ...db.transcripts, [lectureId]: updated } }
}

export function withTranscript(db:Library, {status, segments}:Transcription):Library {
  const id = status.lectureId
  const lecture = db.lectures.find(l => l.id === id)
  if (!lecture || db.samples[id] || status.state !== 'finished' || !status.chunks ||
    Math.abs(lecture.durationSec-status.durationSec) > 0.01) return db
  const existing = db.transcripts[id] ?? []
  const state = status.completed === status.chunks ? 'ready' : 'queued_transcribe'
  // A restored copy can be more complete than the files on this device.
  if (existing.length && lecture.status === 'ready' && state !== 'ready') return db
  const editedById = new Map(existing.filter(s => s.edited).map(s => [s.id, s]))
  if (editedById.size > 0 && lecture.status === 'ready' && existing.length > 0 && segments.length <= existing.length) {
    return db
  }
  const merged = editedById.size > 0 ? segments.map(s => editedById.get(s.id) ?? s) : segments
  if (merged.length < existing.length) {
    // Legacy sidecars may group into fewer rows. Require identical words and outer timestamps.
    if (!merged.length || merged[0].startSec !== existing[0].startSec ||
      merged.at(-1)?.endSec !== existing.at(-1)?.endSec ||
      merged.map(s=>s.text).join(' ') !== existing.map(s=>s.text).join(' ')) return db
  }
  if (state === lecture.status && JSON.stringify(existing) === JSON.stringify(merged)) return db
  return {...db,transcripts:{...db.transcripts,[id]:merged},
    lectures:db.lectures.map(l=>l.id===id ? {...l,status:state,
      ...(status.completed && l.transcriptSource==='local' ? {transcriptSource:'deepgram' as const} : {})} : l)}
}

export function appendAnswer(db:Library, scope:Pick<ChatThread,'subjectId'|'lectureId'|'atSec'>, threadId:string,
  question:string, answer:TutorAnswer):Library {
  const old = db.threads.find(t=>t.id===threadId)
  const now = iso()
  const thread:ChatThread = {id:threadId, ...scope, title:old?.title || question.slice(0,100),
    createdAt:old?.createdAt || now,updatedAt:now}
  const user:ChatMessage = {id:uid(), threadId, role:'user', contentMd:question, citations:[], visuals:[], createdAt:now}
  const reasoning = typeof answer.reasoning === 'string' && answer.reasoning.trim() ? answer.reasoning.trim() : undefined
  const steps = Array.isArray(answer.steps)
    ? answer.steps.filter((s): s is string => typeof s === 'string' && !!s.trim()).map(s => s.trim()).slice(0, 12)
    : undefined
  const reply:ChatMessage = {
    ...user,
    id:uid(),
    role:'assistant',
    contentMd:answer.contentMd,
    citations:answer.citations,
    visuals:(answer.visuals ?? []).filter(v=>validVisual(v)).slice(0,3),
    ...(reasoning ? { reasoning } : {}),
    ...(steps?.length ? { steps } : {}),
  }
  return {...db,threads:[thread,...db.threads.filter(t=>t.id!==threadId)], messages:[...db.messages,user,reply]}
}

export function deleteThread(db:Library, id:string) {
  return {...db,threads:db.threads.filter(t=>t.id!==id),messages:db.messages.filter(m=>m.threadId!==id)}
}

export function saveLectureVisuals(
  db: Library,
  lectureId: string,
  visuals: ChatVisual[],
  summaryBullet?: string,
): Library {
  const lecture = db.lectures.find(l => l.id === lectureId)
  if (!lecture) return db
  const existing = lecture.visuals ?? []
  const seenKey = new Set(existing.map(v => `${v.kind}|${v.title}|${v.spec}`))
  const seenId = new Set(existing.map(v => v.id))
  const nextVisuals = [...existing]
  for (const raw of visuals) {
    if (nextVisuals.length >= 12) break
    if (!validVisual(raw)) continue
    const key = `${raw.kind}|${raw.title}|${raw.spec}`
    if (seenKey.has(key)) continue
    seenKey.add(key)
    const id = raw.id && !seenId.has(raw.id) ? raw.id : uid()
    seenId.add(id)
    nextVisuals.push({ ...raw, id })
  }
  const bullet = typeof summaryBullet === 'string'
    ? summaryBullet.replace(/\r\n|\r|\n/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 400)
    : ''
  const nextBullets = bullet && !lecture.briefBullets.includes(bullet)
    ? [...lecture.briefBullets, bullet]
    : lecture.briefBullets
  if (nextVisuals.length === existing.length && nextBullets === lecture.briefBullets) return db
  return {
    ...db,
    lectures: db.lectures.map(l =>
      l.id === lectureId ? { ...l, visuals: nextVisuals, briefBullets: nextBullets } : l,
    ),
  }
}

const subjectAccents: Subject['accentToken'][] = ['primary', 'sage', 'moss', 'heather', 'wheat', 'clay']

function pickNextAccent(subjects: Subject[]): Subject['accentToken'] {
  const countsMap = new Map(subjectAccents.map(a => [a, 0]))
  for (const s of subjects) {
    if (countsMap.has(s.accentToken)) countsMap.set(s.accentToken, countsMap.get(s.accentToken)! + 1)
  }
  return subjectAccents.reduce((best, cur) => (countsMap.get(cur)! < countsMap.get(best)! ? cur : best), subjectAccents[0])
}

function makeShortCode(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean)
  if (words.length >= 2) {
    return words.slice(0, 3).map(w => w[0]).join('').toUpperCase().slice(0, 6)
  }
  return name.trim().slice(0, 4).toUpperCase() || 'CLS'
}

export function importScheduleBatch(
  db: Library,
  items: ParsedSchedule,
): { db: Library; addedSubjects: number; addedSlots: number; skippedConflicts: number } {
  const nextSubjects = [...db.subjects]
  const nextSlots = [...db.slots]
  let addedSubjects = 0
  let addedSlots = 0
  let skippedConflicts = 0
  const now = iso()

  const norm = (s: string) => s.trim().toLowerCase()
  const findSubject = (name: string, shortCode?: string) => {
    const nName = norm(name)
    const nCode = shortCode ? norm(shortCode) : ''
    return nextSubjects.find(s =>
      (nCode && norm(s.shortCode) === nCode) ||
      (nName && (norm(s.name) === nName || norm(s.shortCode) === nName)),
    )
  }

  for (const item of items.subjects ?? []) {
    const name = item.name?.trim()
    if (!name) continue
    const shortCode = item.shortCode?.trim() || makeShortCode(name)
    if (findSubject(name, shortCode)) continue
    const language = item.language && /^[a-z0-9-]{1,24}$/i.test(item.language.trim())
      ? item.language.trim()
      : undefined
    nextSubjects.push({
      id: uid(),
      name,
      shortCode,
      accentToken: pickNextAccent(nextSubjects),
      glossaryTerms: [],
      ...(language ? { language } : {}),
      createdAt: now,
    })
    addedSubjects++
  }

  const timeOk = (s: string) => typeof s === 'string' && /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(s)
  for (const slot of items.slots ?? []) {
    const subjName = slot.subjectName?.trim()
    if (!subjName) continue
    if (!Number.isInteger(slot.weekday) || slot.weekday < 0 || slot.weekday > 6) continue
    if (!timeOk(slot.startTime) || !timeOk(slot.endTime) || slot.startTime === slot.endTime) continue
    let subj = findSubject(subjName)
    if (!subj) {
      subj = {
        id: uid(),
        name: subjName,
        shortCode: makeShortCode(subjName),
        accentToken: pickNextAccent(nextSubjects),
        glossaryTerms: [],
        createdAt: now,
      }
      nextSubjects.push(subj)
      addedSubjects++
    }
    const room = slot.room?.trim() || undefined
    const draft: TimetableSlot = {
      id: uid(),
      subjectId: subj.id,
      weekday: slot.weekday as TimetableSlot['weekday'],
      startTime: slot.startTime,
      endTime: slot.endTime,
      ...(room ? { room } : {}),
    }
    if (conflict(nextSlots, draft)) {
      skippedConflicts++
      continue
    }
    nextSlots.push(draft)
    addedSlots++
  }

  return {
    db: { ...db, subjects: withScenes(nextSubjects), slots: nextSlots },
    addedSubjects,
    addedSlots,
    skippedConflicts,
  }
}

export function replaceLastAssistantAnswer(
  db: Library,
  threadId: string,
  userMsgId: string,
  answer: TutorAnswer,
): Library {
  const userIdx = db.messages.findIndex(
    m => m.threadId === threadId && m.id === userMsgId && m.role === 'user',
  )
  if (userIdx === -1) return db
  const now = iso()
  const reasoning = typeof answer.reasoning === 'string' && answer.reasoning.trim() ? answer.reasoning.trim() : undefined
  const steps = Array.isArray(answer.steps)
    ? answer.steps.filter((s): s is string => typeof s === 'string' && !!s.trim()).map(s => s.trim()).slice(0, 12)
    : undefined
  const reply: ChatMessage = {
    id: uid(),
    threadId,
    role: 'assistant',
    contentMd: answer.contentMd,
    citations: answer.citations,
    visuals: (answer.visuals ?? []).filter(v => validVisual(v)).slice(0, 3),
    ...(reasoning ? { reasoning } : {}),
    ...(steps?.length ? { steps } : {}),
    createdAt: now,
  }

  let targetIdx = -1
  for (let i = userIdx + 1; i < db.messages.length; i++) {
    if (db.messages[i].threadId === threadId) {
      if (db.messages[i].role === 'assistant') targetIdx = i
      break
    }
  }
  const nextMessages = targetIdx !== -1
    ? db.messages.map((m, i) => (i === targetIdx ? reply : m))
    : [...db.messages.slice(0, userIdx + 1), reply, ...db.messages.slice(userIdx + 1)]
  const existingThread = db.threads.find(t => t.id === threadId)
  const nextThreads = existingThread
    ? [{ ...existingThread, updatedAt: now }, ...db.threads.filter(t => t.id !== threadId)]
    : db.threads
  return { ...db, threads: nextThreads, messages: nextMessages }
}
