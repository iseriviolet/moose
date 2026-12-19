import type {
  AiProvider,
  Provider,
  Subject,
  Lecture,
  Marker,
  MarkerKind,
  AppSettings,
  ThemeMode,
  TimetableSlot,
  SyncStatus,
  ChatMessage,
  ChatThread,
  ChatVisual,
  TranscriptSegment,
} from './contract'
import source from './lessons.json'
import timing from './timing.json'
import {blocksOn} from './schedule'
import { withScenes } from './scenes'

declare const __AUDIO__: Record<string, string>
const audio = __AUDIO__
export const gb = 1024 ** 3
export const symbols = { confused: '?', exam_hint: '!', key_concept: '*' }
export const meanings = { confused: 'Confused', exam_hint: 'Exam hint', key_concept: 'Key concept' }
export const kinds = Object.keys(meanings) as MarkerKind[]
export const providers = [
  { key: 'deepgram', name: 'Deepgram · Nova-3', note: 'Send audio in five-minute parts and the final part at Finish, with subject terms.' },
  { key: 'local_desktop', name: 'Local only', note: 'Keep audio here until you choose Transcribe now in a lecture.' },
] as const
export interface ThemeMeta {
  id: ThemeMode
  name: string
  tagline: string
  mode: 'dark' | 'light'
  swatches: [string, string, string, string]
}
export const THEMES: ThemeMeta[] = [
  { id: 'dark', name: 'Woodland Dark', tagline: 'Original warm forest slate', mode: 'dark', swatches: ['#1c1f1d', '#242926', '#7fa884', '#c9a66b'] },
  { id: 'light', name: 'Woodland Light', tagline: 'Original linen paper', mode: 'light', swatches: ['#f4f1ea', '#fbf9f4', '#3b6a4c', '#9c6e38'] },
  { id: 'nord', name: 'Nord', tagline: 'Calm polar night & frost', mode: 'dark', swatches: ['#2e3440', '#3b4252', '#88c0d0', '#a3be8c'] },
  { id: 'gruvbox', name: 'Gruvbox Material', tagline: 'Warm retro studio charcoal', mode: 'dark', swatches: ['#282828', '#3b3735', '#cc8b65', '#9dab70'] },
  { id: 'everforest', name: 'Everforest', tagline: 'Soft sage & misty moss', mode: 'dark', swatches: ['#2d353b', '#3d484d', '#a7c080', '#dbbc7f'] },
  { id: 'mist', name: 'Pine Mist', tagline: 'Serene Nordic daylight', mode: 'light', swatches: ['#eef2f3', '#f7f9fa', '#2d6a6a', '#3f6b4e'] },
]
export interface ProviderMeta<T extends Provider = Provider> {
  id: T
  name: string
  detail: string
}
export const AI_PROVIDERS: ProviderMeta<AiProvider>[] = [
  { id: 'openrouter', name: 'OpenRouter', detail: 'Multi-model routing · Tutor, briefs & vision' },
  { id: 'google', name: 'Google AI Studio', detail: 'Gemini models · Direct API key' },
  { id: 'openai', name: 'OpenAI', detail: 'GPT-4.1 & o4-mini · Direct API key' },
  { id: 'anthropic', name: 'Anthropic', detail: 'Claude models · Direct API key' },
  { id: 'groq', name: 'Groq', detail: 'Fast Llama & Qwen inference' },
]
export const KEY_PROVIDERS: ProviderMeta<Provider>[] = [
  ...AI_PROVIDERS,
  { id: 'deepgram', name: 'Deepgram', detail: 'Nova-3 · Lecture transcription' },
]
export interface ModelOption {
  id: string
  label: string
  note: string
  vision?: boolean
}
export const MODEL_CATALOG: Record<AiProvider, ModelOption[]> = {
  openrouter: [
    { id: 'deepseek/deepseek-v4.1-flash-1214', label: 'DeepSeek V4.1 Flash', note: 'Default · fast & affordable', vision: true },
    { id: 'google/gemini-2.5-flash', label: 'Gemini 2.5 Flash', note: 'Fast reasoning & vision', vision: true },
    { id: 'anthropic/claude-sonnet-4', label: 'Claude Sonnet 4', note: 'Strong explanations & diagrams', vision: true },
    { id: 'openai/gpt-4.1-mini', label: 'GPT-4.1 Mini', note: 'Balanced speed & accuracy', vision: true },
    { id: 'qwen/qwen2.5-vl-72b-instruct', label: 'Qwen 2.5 VL 72B', note: 'Math & whiteboard vision', vision: true },
    { id: 'openrouter/free', label: 'OpenRouter Free', note: '$0 community routing' },
  ],
  google: [
    { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', note: 'Default · fast & capable', vision: true },
    { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', note: 'Deep reasoning & vision', vision: true },
    { id: 'gemini-2.0-flash', label: 'Gemini 2.0 Flash', note: 'Lightweight & fast', vision: true },
  ],
  openai: [
    { id: 'gpt-4.1-mini', label: 'GPT-4.1 Mini', note: 'Default · fast & affordable', vision: true },
    { id: 'gpt-4.1', label: 'GPT-4.1', note: 'Flagship reasoning & vision', vision: true },
    { id: 'o4-mini', label: 'o4-mini', note: 'STEM & step-by-step reasoning', vision: true },
  ],
  anthropic: [
    { id: 'claude-sonnet-4-20250514', label: 'Claude Sonnet 4', note: 'Default · clear explanations', vision: true },
    { id: 'claude-3-7-sonnet-latest', label: 'Claude 3.7 Sonnet', note: 'Hybrid reasoning & vision', vision: true },
    { id: 'claude-3-5-haiku-latest', label: 'Claude 3.5 Haiku', note: 'Fast & concise', vision: true },
  ],
  groq: [
    { id: 'meta-llama/llama-4-scout-17b-16e-instruct', label: 'Llama 4 Scout 17B', note: 'Default · fast with vision', vision: true },
    { id: 'llama-3.3-70b-versatile', label: 'Llama 3.3 70B', note: 'Strong general text tutor' },
    { id: 'qwen-qwq-32b', label: 'Qwen QwQ 32B', note: 'Step-by-step reasoning' },
  ],
}
export const defaultLanguage = 'pt-BR'
export const defaultAiProvider: AiProvider = 'openrouter'
export const defaultModel = 'deepseek/deepseek-v4.1-flash-1214'
export function uid() {
  const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
  let t = Date.now(),
    result = ''
  for (let i = 0; i < 10; i++) {
    result = alphabet[t % 32] + result
    t = Math.floor(t / 32)
  }
  for (const b of crypto.getRandomValues(new Uint8Array(16))) result += alphabet[b % 32]
  return result
}
export const two = (v: number) => String(v).padStart(2, '0')
export const minutes = (t: Date) => two(t.getHours()) + ':' + two(t.getMinutes())
export function clock(seconds: number) {
  const n = Math.max(0, Math.floor(seconds))
  return (
    (n >= 3600 ? two(Math.floor(n / 3600)) + ':' : '') + two(Math.floor(n / 60) % 60) + ':' + two(n % 60)
  )
}
export function iso(d = new Date()) {
  const offset = -d.getTimezoneOffset(),
    m = Math.abs(offset)
  return (
    new Date(d.getTime() + offset * 60000).toISOString().slice(0, -1) +
    (offset < 0 ? '-' : '+') +
    two(Math.floor(m / 60)) +
    ':' +
    two(m % 60)
  )
}
export function day(base: Date, n: number, at = '12:00') {
  const d = new Date(base)
  d.setDate(d.getDate() + n)
  d.setHours(+at.slice(0, 2), +at.slice(3), 0, 0)
  return d
}
export function dateText(
  value: Date | string,
  mode: 'full' | 'short' | 'day' | 'date' | 'long' = 'short',
) {
  const d = new Date(value)
  const opts: Record<string, Intl.DateTimeFormatOptions> = {
    full: { weekday: 'long', month: 'long', day: 'numeric' },
    short: { month: 'short', day: 'numeric' },
    day: { weekday: 'short' },
    date: { year: 'numeric', month: 'short', day: 'numeric' },
    long: { weekday: 'long' },
  }
  return d.toLocaleDateString('en-US', opts[mode])
}
export function friendly(date: string, now: Date) {
  const d = new Date(date).toDateString()
  return d === now.toDateString()
    ? 'Today'
    : d === day(now, -1).toDateString()
      ? 'Yesterday'
      : dateText(date)
}
export function atSlot(slots: TimetableSlot[], d: Date) {
  const minute = d.getHours() * 60 + d.getMinutes()
  return blocksOn(slots, d.getDay()).find(b=>b.start<=minute && b.end>minute)?.slot
}
export interface Session {
  lecture: Lecture
  transcribe?: boolean
  language?: string
  markers: Marker[]
  elapsed: number
  runningSince: number | null
}
export const elapsed = (s: Session) =>
  s.elapsed + (s.runningSince === null ? 0 : Math.max(0, Date.now() - s.runningSince) / 1000)
export interface Library {
  subjects: Subject[]
  slots: TimetableSlot[]
  lectures: Lecture[]
  markers: Marker[]
  messages: ChatMessage[]
  threads: ChatThread[]
  settings: AppSettings
  sync: SyncStatus
  transcripts: Record<string, TranscriptSegment[]>
  // Device-only session metadata. Sample mappings identify the bundled examples.
  session: Session | null
  samples: Record<string, string>
  useClock: boolean
  previewTime: string
  compact: boolean
  studioCollapsed?: boolean
}
export const subject = (db: Library, id: string) => db.subjects.find((s) => s.id === id)!
export const lesson = (db: Library, id: string) => db.lectures.find((l) => l.id === id)!
export const sample = (db: Library, id: string) => source.find((s) => s.key === db.samples[id])!
export const recording = (db: Library, id: string) => audio[db.samples[id]]
export const newest = (a: Lecture, b: Lecture) => +new Date(b.startedAt) - +new Date(a.startedAt)
export function counts(ms: Marker[]) {
  return {
    confused: ms.filter((m) => m.kind === 'confused').length,
    exam_hint: ms.filter((m) => m.kind === 'exam_hint').length,
    key_concept: ms.filter((m) => m.kind === 'key_concept').length,
  }
}
export function transcript(db: Library, id: string): TranscriptSegment[] {
  if (db.transcripts[id]?.length) return db.transcripts[id]
  if (!db.samples[id]) return db.transcripts[id] ?? []
  const clip = sample(db, id),
    times = timing[clip.key as keyof typeof timing]
  return clip.lines.map((text, i) => ({
    lectureId: id,
    id: id + '-' + i,
    startSec: times[i],
    endSec: times[i + 1],
    text,
  }))
}
export function markersHere(ms: Marker[], seg: TranscriptSegment) {
  return ms.filter(
    (m) => m.lectureId === seg.lectureId && m.timestampSec >= seg.startSec && m.timestampSec < seg.endSec,
  )
}
export function seed(): Library {
  const now = new Date(),
    createdAt = iso(day(now, -65)),
    t = now.getDay()
  const subjects: Subject[] = [
    {
      id: 'calc',
      name: 'Calculus I',
      shortCode: 'MAT 101',
      accentToken: 'primary',
      glossaryTerms: ['derivative', 'tangent', 'limit'],
      createdAt,
    },
    {
      id: 'phys',
      name: 'Physics I',
      shortCode: 'PHY 102',
      accentToken: 'sage',
      glossaryTerms: ['velocity', 'momentum'],
      createdAt,
    },
    {
      id: 'bio',
      name: 'Biology',
      shortCode: 'BIO 103',
      accentToken: 'moss',
      glossaryTerms: ['chloroplast', 'osmosis'],
      createdAt,
    },
    {
      id: 'hist',
      name: 'World History',
      shortCode: 'HIS 104',
      accentToken: 'heather',
      glossaryTerms: ['primary sources', 'movable type'],
      createdAt,
    },
  ]
  const slots: TimetableSlot[] = []
  function add(weekday: number, subjectId: string, startTime: string, endTime: string, room: string) {
    slots.push({
      id: uid(),
      subjectId,
      weekday: weekday as TimetableSlot['weekday'],
      startTime,
      endTime,
      room,
    })
  }
  for (let w = 0; w < 7; w++) {
    if (w === t) {
      add(w, 'calc', '10:00', '11:30', 'Room 204')
      add(w, 'phys', '12:30', '14:00', 'Lab 3')
      add(w, 'bio', '15:00', '16:15', 'Room 112')
    } else if (w === (t + 6) % 7) {
      add(w, 'hist', '08:00', '09:30', 'Hall B')
      add(w, 'calc', '10:00', '11:30', 'Room 204')
    } else if (w !== 0 && w !== 6) {
      add(w, w % 2 ? 'bio' : 'phys', '08:00', '09:30', w % 2 ? 'Room 112' : 'Lab 3')
      add(w, w % 2 ? 'calc' : 'hist', '12:30', '14:00', w % 2 ? 'Room 204' : 'Hall B')
    }
  }
  const db: Library = {
    subjects: withScenes(subjects),
    slots,
    lectures: [],
    markers: [],
    threads: [],
    messages: [],
    samples: {},
    transcripts: {},
    session: null,
    settings: {
      theme: 'dark',
      transcriptionProvider: 'deepgram',
      transcriptionLanguage: defaultLanguage,
      tutorProvider: defaultAiProvider,
      tutorModel: defaultModel,
      openaiKeyConfigured: false,
      groqKeyConfigured: false,
      googleDriveConnected: false,
      autoPollSeconds: 15,
      estimatedMonthlyUsd: 0,
    },
    sync: {
      state: 'offline',
      activeDevices: [],
      pendingOps: 0,
      pendingAudioUploads: 0,
      driveUsedBytes: 0,
      driveBudgetBytes: 300 * gb,
    },
    compact: false,
    useClock: true,
    previewTime: '10:12',
  }
  for (const clip of source) {
    const id = uid(),
      start = day(now, -clip.days, '10:00'),
      times = timing[clip.key as keyof typeof timing]
    const durationSec = times[times.length - 1]
    db.samples[id] = clip.key
    const marks = clip.marks.flatMap((kind, i) =>
      kind
        ? [
            {
              id: uid(),
              lectureId: id,
              kind: kind as MarkerKind,
              timestampSec: times[i],
              createdAt: iso(new Date(+start + 1000 * times[i])),
            },
          ]
        : [],
    )
    db.markers.push(...marks)
    db.lectures.push({
      id,
      subjectId: clip.subjectId,
      lectureNumber: clip.number,
      title: clip.title,
      startedAt: iso(start),
      endedAt: iso(new Date(+start + durationSec * 1000)),
      durationSec,
      status: 'ready',
      briefBullets: clip.brief,
      topicTags: clip.tags,
      markerCount: counts(marks),
    })
  }
  return sampleConversation(
    db,
    'I didn’t get last class. How does the slope change?',
    db.lectures[0],
    undefined,
    false,
    new Date(+day(now, -1, '16:20')),
  ).db
}
function partial(text:string,progress:number) {
  if(progress>=1)return text
  const words=text.split(/\s+/)
  return words.slice(0, Math.max(1,Math.floor(progress*words.length))).join(' ')+'…'
}
export function startSession(db: Library, subjectId: string, now: Date): Session {
  const lectureNumber =
    1 + Math.max(0, ...db.lectures.filter((l) => l.subjectId === subjectId).map((l) => l.lectureNumber))
  return {
    lecture: {
      id: uid(),
      subjectId,
      lectureNumber,
      title: subject(db, subjectId).name + ' · Lecture ' + lectureNumber,
      startedAt: iso(now),
      durationSec: 0,
      status: 'recording',
      briefBullets: [],
      topicTags: [],
      markerCount: counts([]),
    },
    markers: [],
    elapsed: 0,
    runningSince: null,
  }
}
export function isPractice(db: Library, id: string) {
  return !!db.samples[id] && lesson(db, id).title.endsWith(' · practice')
}
export function segments(db: Library, id: string) {
  const ts = transcript(db, id)
  if (!isPractice(db, id)) return ts
  const duration = lesson(db, id).durationSec,
    period = ts[ts.length - 1].endSec
  const out: TranscriptSegment[] = []
  for (let i = 0; i * period < duration; i++) {
    for (const t of ts) {
      const startSec = t.startSec + i * period
      if (startSec >= duration) break
      const endSec=Math.min(t.endSec + i * period, duration)
      const text = t.endSec + i*period <= duration ? t.text : partial(t.text,(endSec-startSec)/(t.endSec-t.startSec))
      out.push({ ...t, id: t.id + '-' + i, startSec, endSec, text })
    }
  }
  return out
}
export function latest(db: Library, subjectId: string, now: Date) {
  return db.lectures
    .filter(
      (l) =>
        l.status === 'ready' && l.subjectId === subjectId && new Date(l.endedAt ?? l.startedAt) <= now,
    )
    .sort(newest)[0]
}
// Only used to seed the bundled example conversation.
export function sampleConversation(
  db: Library,
  question: string,
  l: Lecture,
  threadId?: string,
  debrief = false,
  now = new Date(),
) {
  const id = threadId || uid(),
    at = iso(now),
    current = db.threads.find((t) => t.id === id)
  const thread: ChatThread = {
    id,
    subjectId: l.subjectId,
    title: current?.title || question,
    createdAt: current?.createdAt || at,
    updatedAt: at,
  }
  const user: ChatMessage = {
    id: uid(),
    threadId: id,
    role: 'user',
    contentMd: question,
    citations: [],
    visuals: [],
    createdAt: at,
  }
  const clip = sample(db, l.id),
    rows = segments(db, l.id)
  const words = question
    .toLowerCase()
    .split(/\W+/)
    .filter(
      (w) =>
        w.length > 3 &&
        ![
          'what',
          'last',
          'from',
          'class',
          'explain',
          'does',
          'this',
          'that',
          'could',
          'about',
          'with',
          'help',
        ].includes(w),
    )
  const scores = rows
    .slice(0, clip.lines.length)
    .map((r, i) => words.filter((w) => (r.text + ' ' + clip.notes[i]).toLowerCase().includes(w)).length)
  const best = scores.indexOf(Math.max(...scores))
  const focus = scores[best] ? best : Math.min(2, rows.length - 1)
  const moments = db.markers
    .filter((m) => m.lectureId === l.id && m.kind === 'confused')
    .sort((a, b) => a.timestampSec - b.timestampSec)
  const choices = debrief
    ? moments.map((m) => ({
        i: Math.max(
          0,
          rows.findIndex((r) => m.timestampSec >= r.startSec && m.timestampSec < r.endSec),
        ),
        time: m.timestampSec,
      }))
    : [
        ...new Set([
          focus,
          clip.key === 'slope'
            ? Math.min(rows.length - 1, focus === 5 ? 2 : 5)
            : Math.min(rows.length - 1, focus + 1),
        ]),
      ].map((i) => ({ i, time: rows[i].startSec }))
  const citations = choices.map(({ i, time }) => ({
    lectureId: l.id,
    lectureTitle: l.title,
    subjectName: subject(db, l.subjectId).name,
    startSec: time,
    quote: rows[i].text,
  }))
  const notes = choices.map(({ i }) => clip.notes[i % clip.notes.length]).join('\n\n')
  const visual: ChatVisual =
    clip.key === 'slope'
      ? {
          id: uid(),
          kind: 'plot2d',
          title: 'The tangent to a parabola',
          spec: JSON.stringify({ curve: 'square', a: 1, min: -2, max: 2, step: 0.1 }),
        }
      : {
          id: uid(),
          kind: 'chart',
          title: 'Follow the idea',
          spec: JSON.stringify({ type: 'steps', items: l.briefBullets }),
        }
  const reply: ChatMessage = {
    id: uid(),
    threadId: id,
    role: 'assistant',
    contentMd: notes,
    citations,
    visuals: [visual],
    createdAt: at,
  }
  return {
    id,
    db: {
      ...db,
      threads: [thread, ...db.threads.filter((t) => t.id !== id)],
      messages: [...db.messages, user, reply],
    },
  }
}
