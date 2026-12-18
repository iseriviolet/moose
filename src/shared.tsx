import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  ArrowRight,
  Sprout,
  Bookmark,
  Check,
  ChevronRight,
  Clock3,
  HardDrive,
  Import,
  Search,
  X,
  type LucideIcon,
} from 'lucide-react'
import { clock, dateText, friendly, subject, symbols } from './model'
import type { Workspace } from './useWorkspace'
import type { Lecture, MarkerKind, Subject, TimetableSlot } from './contract'
export type Modal = 'settings' | 'sync' | 'search' | 'keys' | 'choose' | 'clock'
  | {editSubject:string; thenImport?:boolean} | {importSubject:string} | TimetableSlot | null
export type Page = { view: string; id: string; at: number; key: string }
export function go(path: string) {
  location.hash = '/' + path
}
export function readRoute(): Page {
  const [view = 'today', id = '', at = '0'] = location.hash.replace(/^#\/?/, '').split('/')
  return { view: view || 'today', id, at: Math.max(0, Number(at) || 0), key: at }
}
interface Model extends Workspace {
  now: Date
  page: Page
  modal: Modal
  open: (value: Modal) => void
  toast: (text: string) => void
  chosen: string
  choose: (id: string) => void
}
export const Context = createContext<Model>(null!)
export const useStore = () => useContext(Context)
export function IconButton({
  icon: Icon,
  label,
  onClick,
  className = '',
  ...props
}: {
  icon: LucideIcon
  label: string
  onClick: () => void
  className?: string
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      className={'icon ' + className}
      onClick={onClick}
      {...props}
    >
      <Icon />
    </button>
  )
}
export function Circle({ s }: { s: Subject }) {
  return <span className={'dot hue-' + s.accentToken} aria-hidden="true" />
}
export function SyncPill() {
  const { saveStatus, open } = useStore()
  const failed = !['Saving…', 'Saved locally'].includes(saveStatus)
  return (
    <button
      className={'sync-pill' + (failed ? ' error' : '')}
      onClick={() => open('sync')}
      title="Local storage and Google Drive backups"
    >
      <HardDrive />
      {failed ? 'Save failed' : saveStatus}
    </button>
  )
}
export function Timer() {
  const {db,capture}=useStore()
  const s=db.session
  return <span className="timer">{clock(s ? capture.reports[s.lecture.id]?.durationSec ?? s.elapsed : 0)}</span>
}
export function Empty({title,children}:{title:string;children:ReactNode}) {
  return <section className="empty woodland-empty"><Sprout aria-hidden="true"/><h2>{title}</h2>{children}</section>
}
export function AddSubject() {
  const {open}=useStore()
  return <button className="primary" onClick={()=>open({editSubject:''})}><Sprout/>Add subject</button>
}
export function ImportButton({subjectId = ''}: {subjectId?: string}) {
  const {open} = useStore()
  return <button type="button" className="secondary import-button" onClick={() => open({importSubject:subjectId})}>
    <Import aria-hidden="true" /> Import
  </button>
}
export function Label({ kind }: { kind: MarkerKind }) {
  return (
    <span className={'symbol ' + kind} aria-hidden="true">
      {symbols[kind]}
    </span>
  )
}
export function Heading({ title, detail, to }: { title: string; detail?: string; to?: string }) {
  return (
    <div className="row between section-head">
      <h2>{title}</h2>
      {to && (
        <button className="text-link" onClick={() => go(to)}>
          {detail} <ArrowRight />
        </button>
      )}
    </div>
  )
}
export function Cover({ s }: { s: Subject }) {
  const motif = s.id === 'calc' ? 'calc'
    : s.id === 'phys' ? 'phys'
    : s.id === 'bio' ? 'bio'
    : s.id === 'hist' ? 'hist'
    : s.accentToken === 'primary' ? 'calc'
    : s.accentToken === 'sage' ? 'phys'
    : s.accentToken === 'moss' ? 'bio'
    : s.accentToken === 'wheat' ? 'book'
    : s.accentToken === 'clay' ? 'compass'
    : 'hist'
  return (
    <svg className={'cover hue-' + s.accentToken} viewBox="0 0 60 60" aria-hidden="true">
      <rect x="0" y="0" width="60" height="60" rx="10" fill="currentColor" opacity=".105" />
      <g stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round">
        {motif === 'calc' ? (
          <>
            <path opacity=".48" d="M11 39H49M23 11V49M46 36L49 39L46 42M20 14L23 11L26 14" />
            <path d="M12 16Q28 62 46 12M12 49L48 18" strokeWidth="1.9" />
            <circle fill="currentColor" cx="34.5" cy="29.6" r="2.1" />
          </>
        ) : motif === 'phys' ? (
          <>
            {[0, 60, 120].map((r) => (
              <ellipse key={r} cx="30" cy="30" rx="19" ry="7.3" transform={'rotate(' + r + ' 30 30)'} />
            ))}
            <circle cx="30" cy="30" r="2.1" fill="currentColor" />
          </>
        ) : motif === 'bio' ? (
          <>
            <path d="M15 48C21 37 34 30 42 15M19 41Q9 24 28 20T46 10Q50 39 32 42Q24 44 19 41Z" />
            <path d="M23 37L22 28M23 37L34 36M30 30L29 24M30 30L40 27M36 23H41" />
          </>
        ) : motif === 'book' ? (
          <>
            <path d="M14 16H27Q30 16 30 19V44Q30 41 27 41H14Z" />
            <path d="M46 16H33Q30 16 30 19V44Q30 41 33 41H46Z" />
            <path opacity=".55" d="M18 23H25M18 29H25M35 23H42M35 29H42" />
          </>
        ) : motif === 'compass' ? (
          <>
            <circle cx="30" cy="30" r="17" opacity=".55" />
            <path d="M30 16L35 30L30 44L25 30Z" />
            <circle cx="30" cy="30" r="2" fill="currentColor" />
          </>
        ) : (
          <path d="M10 22L30 12L50 22ZM13 26H47M13 43H47M10 47H50M16 26V43M21 26V43M27 26V43M33 26V43M39 26V43M44 26V43" />
        )}
      </g>
    </svg>
  )
}
export function SourceInfo({item}: {item: Lecture}) {
  const label = item.sourceKind === 'file' ? 'Imported file'
    : item.sourceKind === 'youtube' ? 'YouTube' : item.sourceKind === 'recorded' ? 'Recorded' : ''
  const badge = item.transcriptSource === 'youtube_captions' ? 'Captions'
    : item.transcriptSource === 'local' ? 'Audio only' : item.transcriptSource === 'deepgram' ? 'Deepgram' : ''
  if (!label && !badge && !item.language) return null
  return (
    <span className="metadata source-info">
      <bdi>{[label, item.sourceChannel, item.language].filter(Boolean).join(' · ')}</bdi>
      {badge && <span className="source-badge">{badge}</span>}
    </span>
  )
}
export function LectureRow({ item, expanded = false }: { item: Lecture; expanded?: boolean }) {
  const { db, now, open } = useStore()
  const s = subject(db, item.subjectId)
  const detail = db.samples[item.id] ? 'Sample' : item.status==='queued_transcribe' &&
    item.transcriptSource !== 'local' && item.transcriptSource !== 'youtube_captions' ? 'Transcription pending' : ''
  return (
    <button
      className={'lecture-row' + (expanded ? ' expanded' : '')}
      onClick={() => {
        open(null)
        go('reader/' + item.id)
      }}
    >
      <Cover s={s} />
      <span className="lecture-copy">
        {expanded && (
          <span className="caps">
            {s.name} · Lecture {item.lectureNumber} · {dateText(item.startedAt)}{detail && ' · '+detail}
          </span>
        )}
        <span className="lecture-title">{item.title}</span>
        {expanded ? (
          <>
            <SourceInfo item={item}/>
            {item.briefBullets.length > 0 && <span className="briefline">{item.briefBullets[0]}</span>}
            <span className="row tags">
              {item.topicTags.map((tag) => (
                <span className="tag" key={tag}>
                  {tag}
                </span>
              ))}
            </span>
          </>
        ) : (
          <span className="metadata">
            <span className={'hue-' + s.accentToken}>{s.name}</span>
            <b>·</b>
            {friendly(item.startedAt, now)}
            <b>·</b>
            <Clock3 />
            {clock(item.durationSec)}{detail && <span>· {detail}</span>}
          </span>
        )}
        {!expanded && <SourceInfo item={item}/>}
      </span>
      <span className="bookmark" title="Silent markers">
        <Bookmark />
        {Object.values(item.markerCount).reduce((a, b) => a + b, 0)}
      </span>
      <ChevronRight className="arrow" />
    </button>
  )
}
export function Sheet({
  title,
  children,
  drawer = false,
  canClose = true,
  onBlockedClose,
}: {
  title: string
  children: ReactNode
  drawer?: boolean
  canClose?: boolean
  onBlockedClose?: () => void
}) {
  const { open } = useStore()
  const r = useRef<HTMLDialogElement>(null)
  function dismiss(){
    if (canClose) open(null)
    else {
      onBlockedClose?.()
      const box = document.getElementById('saved-pairing')
      box?.scrollIntoView({ block: 'nearest' })
      box?.focus()
    }
  }
  useEffect(() => {
    const node = r.current!,
      previous = document.activeElement as HTMLElement
    node.showModal()
    node.querySelector<HTMLInputElement>('[data-initial]')?.focus()
    return () => {
      node.close()
      previous?.focus({ preventScroll: true })
    }
  }, [])
  return (
    <dialog
      ref={r}
      className={drawer ? 'drawer' : ''}
      aria-labelledby="sheet-title"
      onCancel={e=>{e.preventDefault();dismiss()}}
      onClick={(e) => {
        if (e.target === e.currentTarget) dismiss()
      }}
    >
      <div className="sheet">
        <div className="sheet-head row between">
          <h2 id="sheet-title">{title}</h2>
          <IconButton icon={X} label="Close" onClick={dismiss} disabled={!canClose && !onBlockedClose} />
        </div>
        {children}
      </div>
    </dialog>
  )
}
export function SearchSheet() {
  const { db, open } = useStore()
  const [term, setTerm] = useState('')
  const q = term.trim().toLowerCase()
  const results = db.lectures.filter((l) =>
    [l.title, subject(db, l.subjectId)?.name ?? '', ...l.topicTags, ...l.briefBullets, ...(db.transcripts[l.id]??[]).map(s=>s.text)]
      .join(' ')
      .toLowerCase()
      .includes(q),
  )
  return (
    <Sheet title="Find a lecture">
      <form
        className="search-field row"
        onSubmit={(e) => {
          e.preventDefault()
          if (results.length) {
            open(null)
            go('reader/' + results[0].id)
          }
        }}
      >
        <Search />
        <input
          data-initial
          value={term}
          onChange={(e) => setTerm(e.target.value)}
          aria-label="Search lectures"
          placeholder="Search a subject, topic or brief…"
        />
      </form>
      <div className="results">
        {results.map((item) => (
          <LectureRow key={item.id} item={item} />
        ))}
        {!results.length && <p>{db.lectures.length ? 'No lectures found. Try another subject or topic.' : 'No lectures yet. Add a subject and record a class to search here.'}</p>}
      </div>
    </Sheet>
  )
}
export function Choice({
  active,
  children,
  onSelect,
}: {
  active: boolean
  children: ReactNode
  onSelect: () => void
}) {
  return (
    <button className="choice" aria-pressed={active} onClick={onSelect}>
      {children}
      {active && <Check className="accent" />}
    </button>
  )
}
