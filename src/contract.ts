import type { WoodlandScene } from './scenes'

export type ThemeMode = 'dark' | 'light';
export type MarkerKind = 'confused' | 'exam_hint' | 'key_concept';
export type LectureStatus = 'recording' | 'queued_sync' | 'queued_transcribe' | 'ready';
export type TranscriptionProvider = 'deepgram' | 'groq' | 'local_desktop' | 'openai';

export interface Subject {
  id: string;
  name: string;
  shortCode: string;
  accentToken: 'moss' | 'sage' | 'wheat' | 'heather' | 'clay' | 'primary';
  scene?: WoodlandScene;
  glossaryTerms: string[];
  language?: string; // default pt-BR
  createdAt: string; // iso 8601
}

export interface TimetableSlot {
  id: string;
  subjectId: string;
  weekday: 0 | 1 | 2 | 3 | 4 | 5 | 6; // 0 = sun
  startTime: string; // "10:00"
  endTime: string;   // "11:40"
  room?: string;
}

export interface Lecture {
  sourceKind?: 'recorded' | 'youtube' | 'file'
  mediaKind?: 'audio' | 'video'
  sourceUrl?: string
  sourceChannel?: string
  transcriptSource?: 'deepgram' | 'youtube_captions' | 'local'
  language?: string
  id: string;
  subjectId: string;
  lectureNumber: number;
  title: string;
  startedAt: string; // iso 8601 with timezone offset
  endedAt?: string;
  durationSec: number;
  status: LectureStatus;
  audioRemoteId?: string;
  briefBullets: string[];
  topicTags: string[];
  markerCount: { confused: number; exam_hint: number; key_concept: number };
}

export interface TranscriptSegment {
  id: string;
  lectureId: string;
  startSec: number;
  endSec: number;
  text: string;
  edited?: boolean;
}

export interface Marker {
  id: string;
  lectureId: string;
  timestampSec: number;
  kind: MarkerKind;
  note?: string;
  createdAt: string;
}

export interface ChatCitation {
  lectureId: string;
  lectureTitle: string;
  subjectName: string;
  startSec: number;
  quote: string;
}

export interface ChatVisual {
  id: string;
  kind: 'chart' | 'mermaid' | 'plot2d' | 'plot3d';
  title: string;
  spec: string; // json or mermaid source
}

export interface ChatMessage {
  id: string;
  threadId: string;
  role: 'user' | 'assistant';
  contentMd: string;
  citations: ChatCitation[];
  visuals: ChatVisual[];
  reasoning?: string;
  steps?: string[];
  createdAt: string;
}

export interface ChatThread {
  id: string;
  subjectId?: string;
  lectureId?: string;
  atSec?: number;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface SyncStatus {
  state: 'synced' | 'syncing' | 'offline' | 'error';
  activeDevices: { deviceId: string; label: string; platform: 'android' | 'windows' | 'linux'; lastSeenAt: string }[];
  pendingOps: number;
  pendingAudioUploads: number;
  lastSyncedAt?: string;
  driveUsedBytes: number;
  driveBudgetBytes: number; // default 300 * 1024^3
}

export interface AppSettings {
  tutorModel?: string;
  transcriptionLanguage?: string;
  theme: ThemeMode;
  transcriptionProvider: TranscriptionProvider;
  openaiKeyConfigured: boolean;
  groqKeyConfigured: boolean;
  googleDriveConnected: boolean;
  autoPollSeconds: number; // default 15
  estimatedMonthlyUsd: number;
}

export type Provider = 'deepgram' | 'openrouter'
export interface KeyStatus { deepgram: boolean; openrouter: boolean; persistent: boolean }
export interface RecordingOptions {
  lectureId: string
  language?: string
  glossaryTerms?: string[]
  /** Explicit opt-in to upload sealed chunks. False records locally until retry. */
  transcribe: boolean
}
export const importLanguages = ['en','pt-BR','es','fr','de','multi','en-US','en-GB','pt','pt-PT','es-419'] as const
export type ImportLanguage = typeof importLanguages[number]
export interface MediaToolsStatus { ytdlp:boolean; ffmpeg:boolean }
export interface YoutubeProbe {
  videoId:string; title:string; channel:string; durationSec:number; sourceUrl:string
  manualCaptions:string[]; autoCaptions:string[]
}
type ImportOptions = {lectureId:string; language:ImportLanguage; glossaryTerms?:string[]}
export type FileImport = ImportOptions & {filePath:string; mode:'deepgram'|'audio_only'}
export type YoutubeImport = ImportOptions & {url:string, keepAudio?:boolean} & (
  {mode:'deepgram'|'audio_only'} | {mode:'captions'; language:Exclude<ImportLanguage,'multi'>}
)
export interface ImportProgress {
  lectureId:string|null
  stage:'probing'|'downloading'|'converting'|'captions'|'transcribing'|'ready'|'error'
  error:string|null
}
export interface RecordingStatus {
  mimeType?: 'audio/ogg'|'audio/wav'
  extension?: 'ogg'|'wav'
  playbackParts?: number
  videoMimeType?: 'video/mp4' | 'video/webm'
  videoParts?: number
  lectureId: string
  state: 'recording' | 'paused' | 'finished'
  durationSec: number
  chunks: number
  completed: number
  error: string | null
  transcribe: boolean
  language: string
}
export interface Transcription { status: RecordingStatus; segments: TranscriptSegment[] }
export interface TutorRequest {
  question: string
  model?: string
  lectureId?: string
  subjectId?: string
  threadId?: string
  atSec?: number
  requestId?: string
}
export interface TutorStreamEvent {
  requestId: string
  kind: 'step' | 'reasoning' | 'content' | 'done' | 'cancelled'
  text?: string
}
export type TutorAnswer = Pick<ChatMessage, 'contentMd' | 'citations'> & {
  visuals?: ChatVisual[]
  reasoning?: string
  steps?: string[]
}
export type LectureBrief = Pick<Lecture, 'title' | 'topicTags' | 'briefBullets'> & {
  source: 'local' | 'openrouter'
}
export interface AppCapabilities {
  platform: 'windows' | 'linux' | 'android' | 'other'
  capture: boolean
  importTools: boolean
}
