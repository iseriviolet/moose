import { useEffect, useState } from 'react'
import { blocksOn, isOvernight } from './schedule'
import {
  AlertTriangle,
  ArrowRight,
  CalendarClock,
  ChevronDown,
  Clock3,
  FileText,
  Info,
  KeyRound,
  MapPin,
  MessageCircle,
  Mic,
  Pause,
  Pencil,
  Play,
  RefreshCw,
  RotateCcw,
  Settings as Cog,
  Square,
  Trash2,
} from 'lucide-react'
import {
  atSlot,
  clock,
  defaultLanguage,
  iso,
  kinds,
  meanings,
  minutes,
  newest,
  subject,
  uid,
  type Library,
  type Session,
} from './model'
import type { MarkerKind, RecordingStatus } from './contract'
import { discardCloudWarning } from './desktop'
import { defaultCapabilities, problem } from './native'
import {
  AddSubject,
  Choice,
  Circle,
  go,
  Heading,
  IconButton,
  ImportButton,
  Label,
  LectureRow,
  Sheet,
  Timer,
  useStore,
} from './shared'
import { Woodland } from './woodcut'

export function currentClass(db: Library, now: Date, chosen: string) {
  if (!db.subjects.length) return { s: undefined, slot: undefined }
  const found = atSlot(db.slots, now)
  const wanted = db.session?.lecture.subjectId || chosen || found?.subjectId || db.subjects[0].id
  const s = subject(db, wanted) ?? db.subjects[0]
  return { s, slot: found?.subjectId === s.id ? found : undefined }
}

export function ChooseClass() {
  const { db, open, choose, chosen, now } = useStore()
  const { s } = currentClass(db, now, chosen)
  const matched = atSlot(db.slots, now)
  return (
    <Sheet title="Record under">
      <p>Choose a subject for this recording. The next one will follow your timetable.</p>
      {db.subjects.map((o) => (
        <div key={o.id} className="choice-row">
          <Choice
            active={o.id === s?.id}
            onSelect={() => {
              choose(matched?.subjectId === o.id ? '' : o.id)
              open(null)
            }}
          >
            <Circle s={o} />
            {o.name}
            {matched?.subjectId === o.id && <span className="fine green">Current class</span>}
          </Choice>
          <IconButton
            icon={Pencil}
            className="choice-edit"
            label={'Edit ' + o.name}
            onClick={() => open({ editSubject: o.id })}
          />
        </div>
      ))}
      <button className="text-link" onClick={() => open({ editSubject: '' })}>
        + Add a new subject
      </button>
    </Sheet>
  )
}

export function ClockSheet() {
  const { db, change, open, choose } = useStore()
  return (
    <Sheet title="Preview clock">
      <p>
        Device time is the default. While sample classes are loaded, you can preview how the
        timetable highlights a different time of day. Recordings always use your microphone and real
        clock.
      </p>
      <Choice active={db.useClock} onSelect={() => change((d) => ({ ...d, useClock: true }))}>
        <Clock3 />
        Device time · {minutes(new Date())}
      </Choice>
      <Choice active={!db.useClock} onSelect={() => change((d) => ({ ...d, useClock: false }))}>
        <CalendarClock />
        Sample timetable preview
      </Choice>
      <label className="field row between">
        Preview time
        <input
          type="time"
          aria-label="Preview time"
          value={db.previewTime}
          onChange={(e) => {
            const t = e.target.value
            if (t) change((d) => ({ ...d, useClock: false, previewTime: t }))
          }}
        />
      </label>
      <button
        className="primary wide"
        onClick={() => {
          choose('')
          open(null)
        }}
      >
        Done
      </button>
    </Sheet>
  )
}

function OrphanRecovery({ items }: { items: RecordingStatus[] }) {
  const { db, capture, toast } = useStore()
  const [selectedId, setSelectedId] = useState(db.subjects[0]?.id ?? '')
  const [confirmId, setConfirmId] = useState('')
  const chosenSubject = db.subjects.find((s) => s.id === selectedId) ?? db.subjects[0]
  const busy = !!capture.command

  return (
    <section className="notice recovery-banner" role="region" aria-label="Interrupted recordings">
      <div className="row">
        <AlertTriangle />
        <strong>Interrupted recording found on this device</strong>
      </div>
      <p>
        Moose found unfinished local audio from an earlier session. Attach it to a subject to
        resume or finish it, or discard the local files.
      </p>
      {items.map((r) => (
        <div key={r.lectureId} className="recovery-item">
          <div className="row between wrap">
            <span>
              <strong>{clock(r.durationSec)}</strong> recorded ·{' '}
              {r.transcribe ? `Deepgram · ${r.language || defaultLanguage}` : 'Local only'} ·{' '}
              {r.chunks} {r.chunks === 1 ? 'part' : 'parts'}
              {r.completed > 0 ? ` (${r.completed} transcribed)` : ''}
            </span>
            {db.subjects.length > 0 && (
              <label className="row recovery-subject">
                <span className="fine">Subject</span>
                <select
                  value={chosenSubject?.id ?? ''}
                  disabled={busy}
                  onChange={(e) => setSelectedId(e.target.value)}
                >
                  {db.subjects.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          <div className="row wrap recovery-actions">
            {chosenSubject && (
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() => {
                  capture.recover(r, chosenSubject)
                  toast('Recording loaded for recovery')
                }}
              >
                <RotateCcw /> Recover recording
              </button>
            )}
            {confirmId === r.lectureId ? (
              <div className="row wrap">
                <span className="fine">
                  Deletes local audio.
                  {discardCloudWarning(r.transcribe, r)
                    ? ' Audio parts already sent to Deepgram cannot be recalled.'
                    : ''}
                </span>
                <button
                  type="button"
                  className="secondary error"
                  disabled={busy}
                  onClick={async () => {
                    const ok = await capture.discardOrphan(r.lectureId)
                    if (ok) {
                      setConfirmId('')
                      toast('Interrupted recording discarded')
                    }
                  }}
                >
                  Confirm discard
                </button>
                <button type="button" className="text-link" onClick={() => setConfirmId('')}>
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="text-link error"
                disabled={busy}
                onClick={() => setConfirmId(r.lectureId)}
              >
                <Trash2 /> Discard
              </button>
            )}
          </div>
        </div>
      ))}
    </section>
  )
}

function Draft({ session, report }: { session: Session; report?: RecordingStatus }) {
  const { capture } = useStore()
  const cloud = report ? report.transcribe : !!session.transcribe
  const language = report?.language || session.language || defaultLanguage
  const chunks = report?.chunks ?? 0
  const completed = report?.completed ?? 0
  const label = !cloud
    ? 'Local only · no cloud upload'
    : completed > 0
      ? `Transcript progress · ${completed} of ${chunks} ${chunks === 1 ? 'part' : 'parts'}`
      : 'Waiting for first 5-minute part'
  const detail = !cloud
    ? 'Audio stays on this device'
    : language
  return (
    <details className="draft">
      <summary>
        <FileText />
        <span>{label}</span>
        <span className="fine">{detail}</span>
        <ChevronDown />
      </summary>
      {capture.draft ? (
        <>
          <p className="draft-text">{capture.draft}</p>
          <p className="fine">
            Latest completed chunk from Deepgram Nova-3. Finish to transcribe the final part and
            open the full reader.
          </p>
        </>
      ) : (
        <p className="fine">
          {!cloud
            ? 'Recording locally without uploading audio. After you finish, choose Transcribe now in the lecture whenever you are ready.'
            : 'Deepgram Nova-3 transcribes each five-minute part as it closes and the final part when you press Finish.'}
        </p>
      )}
    </details>
  )
}

function Capture() {
  const { db, now, chosen, choose, change, open, toast, keys, capture, caps = defaultCapabilities } = useStore()
  const { s, slot } = currentClass(db, now, chosen)
  const session = db.session
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const report = session ? capture.reports[session.lecture.id] : undefined
  const active = report?.state === 'recording'
  const busy = !!capture.command
  const hasSamples = Object.keys(db.samples).length > 0
  const cloudConfigured = db.settings.transcriptionProvider === 'deepgram' && !!keys?.deepgram

  useEffect(() => {
    setConfirmDiscard(false)
  }, [session?.lecture.id])

  function stamp(kind: MarkerKind) {
    if (!session || !active) return
    // Use the native sample clock for accurate audio marker positions.
    const t = report?.durationSec ?? session.elapsed
    const marker = {
      id: uid(),
      lectureId: session.lecture.id,
      timestampSec: t,
      kind,
      createdAt: iso(new Date(+new Date(session.lecture.startedAt) + 1000 * t)),
    }
    change((d) =>
      d.session ? { ...d, session: { ...d.session, markers: [...d.session.markers, marker] } } : d,
    )
  }

  useEffect(() => {
    function keydown(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null
      if (
        !active ||
        document.querySelector('dialog') ||
        e.repeat ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
      )
        return
      const k = ({ '?': 'confused', '!': 'exam_hint', '*': 'key_concept' } as const)[
        e.key as '?' | '!' | '*'
      ]
      if (k) {
        e.preventDefault()
        stamp(k)
      }
    }
    window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  })

  if (!s) {
    return (
      <section className="capture" aria-label="Welcome">
        <div className="scene">
          <Woodland theme={db.settings.theme} />
        </div>
        <div className="capture-copy">
          <div className="status caps">Ready to start</div>
          <h2>Your desk is clear</h2>
          <p className="class-detail">
            Add your first subject to record classes, transcribe in Portuguese or another language,
            and build your study library.
          </p>
          <div className="record-actions row wrap">
            <AddSubject />
            {caps.importTools ? (
              <ImportButton />
            ) : (
              <button className="secondary" onClick={() => open('sync')}>
                <RefreshCw /> Sync from Drive
              </button>
            )}
            <button className="secondary" onClick={() => open('keys')}>
              <Cog /> API keys &amp; settings
            </button>
          </div>
        </div>
      </section>
    )
  }

  async function handleFinish() {
    if (!session) return
    const id = session.lecture.id
    const ok = await capture.manage('finish', id)
    if (ok) {
      choose('')
      toast('Recording saved · ' + s!.name)
      go('reader/' + id)
    }
  }

  async function handleDiscard() {
    if (!session) return
    const ok = await capture.manage('discard', session.lecture.id)
    if (ok) {
      setConfirmDiscard(false)
      choose('')
      toast('Recording discarded')
    }
  }

  const last = session?.markers.at(-1)
  const cloudSession = report ? report.transcribe : !!session?.transcribe
  const sessionLanguage = report?.language || session?.language || defaultLanguage
  const warnCloudDiscard = discardCloudWarning(session?.transcribe, report)
  const statusLabel = session
    ? active
      ? 'Recording'
      : capture.recovery
        ? 'Recovered · paused'
        : 'Paused'
    : slot
      ? 'Current class'
      : chosen
        ? 'Selected subject'
        : 'Unscheduled class'

  return (
    <section className={'capture' + (session ? ' in-progress' : '')} aria-label="Field recorder">
      <div className="scene">
        <Woodland theme={db.settings.theme} scene={s.scene} />
      </div>
      <div className={'capture-copy' + (s.name.length > 22 ? ' long-title' : '')}>
        <div className="status caps">{statusLabel}</div>
        {session ? (
          <h2>{s.name}</h2>
        ) : (
          <button className="class-name" onClick={() => open('choose')} title="Change subject">
            {s.name}
            <ChevronDown />
          </button>
        )}
        {session ? (
          <>
            <div className="recording-time row">
              <Timer />
              <span className={'wave' + (active ? ' moving' : '')} aria-hidden="true">
                {Array.from({ length: 28 }, (_, i) => (
                  <i
                    key={i}
                    style={{
                      height: 4 + Math.abs(Math.sin(i * 52) * Math.cos(i * 0.24)) * 23,
                      animationDelay: -i * 0.046 + 's',
                    }}
                  />
                ))}
              </span>
            </div>
            <div className="fine capture-meta">
              {cloudSession
                ? `Deepgram Nova-3 · ${sessionLanguage}`
                : 'Local only · no cloud upload'}
              {report && report.chunks > 0
                ? ` · ${report.completed}/${report.chunks} parts transcribed`
                : ''}
            </div>
          </>
        ) : (
          <div className="class-detail row">
            {slot ? (
              <>
                <Clock3 />
                {slot.startTime} – {slot.endTime}
                {isOvernight(slot) ? ' +1' : ''}
                {slot.room && (
                  <>
                    <span className="sep" />
                    <MapPin />
                    <span className="room" title={slot.room}>
                      {slot.room}
                    </span>
                  </>
                )}
              </>
            ) : (
              <>
                <CalendarClock />
                <span className="extra">
                  {s.shortCode} · {s.language || db.settings.transcriptionLanguage || defaultLanguage}
                </span>
              </>
            )}
          </div>
        )}
        {(capture.recordError || report?.error) && (
          <div className="notice error capture-error" role="alert">
            {capture.recordError || problem(report!.error)}
          </div>
        )}
        <div className="record-actions row wrap">
          {session ? (
            <>
              <button className="primary" disabled={busy} onClick={() => void handleFinish()}>
                <Square fill="currentColor" />
                {capture.command === 'finish' ? 'Finishing…' : 'Finish'}
              </button>
              <button
                className="secondary"
                disabled={busy}
                onClick={() => void capture.manage(active ? 'pause' : 'resume', session.lecture.id)}
              >
                {active ? (
                  <>
                    <Pause />
                    {capture.command === 'pause' ? 'Pausing…' : 'Pause'}
                  </>
                ) : (
                  <>
                    <Play />
                    {capture.command === 'resume' ? 'Resuming…' : 'Resume'}
                  </>
                )}
              </button>
              {!confirmDiscard && (
                <button
                  className="text-link error"
                  disabled={busy}
                  onClick={() => setConfirmDiscard(true)}
                >
                  <Trash2 /> Discard
                </button>
              )}
            </>
          ) : !caps.capture ? (
            <>
              <button className="primary" onClick={() => open('sync')}>
                <RefreshCw /> Sync from Drive
              </button>
              {db.lectures.length > 0 ? (
                <button className="secondary" onClick={() => go('tutor/' + s.id)}>
                  <MessageCircle /> Ask tutor
                </button>
              ) : (
                <button className="secondary" onClick={() => open('keys')}>
                  <Cog /> API keys
                </button>
              )}
              <span className="fine capture-mode">
                Recording is unavailable on this device · Sync recordings via Google Drive
              </span>
            </>
          ) : (
            <>
              <button
                className="primary record"
                disabled={busy || !capture.ready || capture.orphans.length > 0}
                onClick={() => void capture.start(s)}
              >
                <Mic />
                {capture.command === 'start' ? 'Starting mic…' : 'Start recording'}
              </button>
              {caps.importTools ? (
                <ImportButton subjectId={s.id} />
              ) : (
                <button className="secondary" onClick={() => open('sync')}>
                  <RefreshCw /> Sync from Drive
                </button>
              )}
              {db.settings.transcriptionProvider === 'deepgram' && keys && !keys.deepgram ? (
                <button className="demo-info" onClick={() => open('keys')}>
                  <KeyRound />
                  Local only · Add Deepgram key
                </button>
              ) : (
                <span className="fine capture-mode">
                  {cloudConfigured
                    ? `Deepgram · ${s.language || db.settings.transcriptionLanguage || defaultLanguage}`
                    : 'Local only'}
                </span>
              )}
              {hasSamples && (
                <button
                  className="demo-info"
                  onClick={() => open('clock')}
                  title="Optional preview time while sample classes are loaded"
                >
                  <Info />
                  {db.useClock ? 'Device' : 'Preview'} · {minutes(now)}
                </button>
              )}
            </>
          )}
        </div>
        {session && confirmDiscard && (
          <div className="notice discard-confirm" role="alert">
            <strong>Discard this recording?</strong>
            <p>
              Unfinished local audio on this device will be deleted.
              {warnCloudDiscard
                ? ' Audio parts already sent to Deepgram cannot be recalled.'
                : ''}
            </p>
            <div className="row wrap">
              <button
                type="button"
                className="secondary error"
                disabled={busy}
                onClick={() => void handleDiscard()}
              >
                {capture.command === 'discard' ? 'Discarding…' : 'Discard recording'}
              </button>
              <button
                type="button"
                className="text-link"
                disabled={busy}
                onClick={() => setConfirmDiscard(false)}
              >
                Keep recording
              </button>
            </div>
          </div>
        )}
      </div>
      {session && (
        <div className="marker-panel">
          <div className="row between">
            <span className="fine">Silent markers (?, !, *)</span>
            <span className="fine" role="status">
              {last ? meanings[last.kind] + ' at ' + clock(last.timestampSec) : 'Tap to mark this moment'}
            </span>
          </div>
          <div className="marker-buttons">
            {kinds.map((k) => (
              <button key={k} disabled={!active} onClick={() => stamp(k)}>
                <Label kind={k} />
                {meanings[k]}
                <span>{session.markers.filter((m) => m.kind === k).length}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  )
}

function Agenda() {
  const { db, now } = useStore()
  const slots = blocksOn(db.slots, now.getDay())
  return (
    <section className="agenda">
      <Heading title="Schedule" detail="Full week" to="timetable" />
      {slots.length ? (
        <div className="timeline">
          {slots.map(({ slot, continuation }) => {
            const s = subject(db, slot.subjectId)
            const current = slot === atSlot(db.slots, now)
            return (
              <button
                className={'agenda-row' + (current ? ' present' : '')}
                key={slot.id}
                onClick={() => go('library/' + s.id)}
              >
                <time>{continuation ? '00:00' : slot.startTime}</time>
                <span className="pin">
                  <Circle s={s} />
                </span>
                <span className="agenda-copy">
                  <span className="agenda-subject">
                    {s.name}
                    {current && <span className="now">Now</span>}
                  </span>
                  <span className="metadata">
                    {slot.room || 'No room'} <b>·</b> until {slot.endTime}
                    {continuation ? ' · from yesterday' : isOvernight(slot) ? ' tomorrow' : ''}
                  </span>
                </span>
              </button>
            )
          })}
        </div>
      ) : (
        <p className="fine agenda-empty">
          {db.subjects.length
            ? 'No classes scheduled today.'
            : 'Add a subject and schedule your week in Timetable.'}
        </p>
      )}
    </section>
  )
}

export function Today() {
  const { db, now, capture } = useStore()
  const recent = [...db.lectures].sort(newest).slice(0, 4)

  function openLastClassTutor() {
    const latestLecture = db.lectures
      .filter((l) => new Date(l.endedAt ?? l.startedAt) <= now)
      .sort(newest)[0]
    if (!latestLecture) return go('tutor')
    go('tutor/' + latestLecture.subjectId + '/for-' + latestLecture.id)
  }

  return (
    <>
      {!db.session && capture.orphans.length > 0 && <OrphanRecovery items={capture.orphans} />}
      <Capture />
      {db.session && (
        <Draft session={db.session} report={capture.reports[db.session.lecture.id]} />
      )}
      <div className="home-grid">
        <section className="recent">
          <Heading title="Recent lectures" detail="View all" to="library" />
          {recent.length ? (
            recent.map((l) => <LectureRow item={l} key={l.id} />)
          ) : (
            <p className="fine recent-empty">
              {db.subjects.length
                ? 'Start a recording or import a lecture to see it here.'
                : 'Your recorded and imported lectures will appear here.'}
            </p>
          )}
        </section>
        <div>
          <Agenda />
          {db.lectures.length > 0 && (
            <button className="ask-small" onClick={openLastClassTutor}>
              <MessageCircle />
              <span>Ask tutor about last class</span>
              <ArrowRight />
            </button>
          )}
        </div>
      </div>
    </>
  )
}
