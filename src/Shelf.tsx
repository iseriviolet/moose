import { useState } from 'react'
import {
  ArrowLeft,
  ArrowUpDown,
  BookOpen,
  CalendarDays,
  Check,
  ChevronRight,
  MessagesSquare,
  Mic,
  Pencil,
  Plus,
  Trash2,
} from 'lucide-react'
import type { Subject, TimetableSlot } from './contract'
import { glossary, languages, removeSubject } from './desktop'
import { dateText, defaultLanguage, iso, newest, subject, uid } from './model'
import { weekdays, conflict, isOvernight } from './schedule'
import { nextScene, woodlandScenes } from './scenes'
import { Woodland } from './woodcut'
import { AddSubject, Cover, Empty, go, IconButton, ImportButton, LectureRow, Sheet, useStore } from './shared'

const accents: { token: Subject['accentToken']; label: string }[] = [
  { token: 'primary', label: 'Peach' },
  { token: 'moss', label: 'Moss' },
  { token: 'sage', label: 'Sage' },
  { token: 'wheat', label: 'Wheat' },
  { token: 'heather', label: 'Heather' },
  { token: 'clay', label: 'Clay' },
]

export function SubjectEditor({ id, thenImport }: { id: string; thenImport?: boolean }) {
  const { db, change, open, page, toast } = useStore()
  const existing = id ? subject(db, id) : undefined
  const [name, setName] = useState(existing?.name ?? '')
  const [shortCode, setShortCode] = useState(existing?.shortCode ?? '')
  const [accentToken, setAccent] = useState<Subject['accentToken']>(
    existing?.accentToken ?? accents[db.subjects.length % accents.length].token,
  )
  const [scene, setScene] = useState(() => existing?.scene ?? nextScene(db.subjects))
  const [language, setLanguage] = useState(existing?.language ?? '')
  const [glossaryText, setGlossary] = useState((existing?.glossaryTerms ?? []).join('\n'))
  const [error, fail] = useState('')
  const [confirmDelete, setConfirmDelete] = useState(false)

  const defaultLang = db.settings.transcriptionLanguage || defaultLanguage
  const parsed = glossary(glossaryText)
  const lectureCount = existing ? db.lectures.filter((l) => l.subjectId === existing.id).length : 0
  const slotCount = existing ? db.slots.filter((s) => s.subjectId === existing.id).length : 0
  const recordingThis = existing ? db.session?.lecture.subjectId === existing.id : false
  const canDelete = !!existing && !lectureCount && !recordingThis
  const knownCodes = languages.map(([c]) => c as string)
  const extraLang = language && !knownCodes.includes(language) ? language : ''

  function save() {
    const cleanName = name.trim()
    const cleanCode = shortCode.trim()
    if (!cleanName) return fail('Enter a subject name.')
    if (!cleanCode) return fail('Enter a short code (for example MAT 101).')
    if (language && !/^[a-z0-9-]{1,24}$/i.test(language)) return fail('Choose a valid language code.')
    if (parsed.error) return fail(parsed.error)

    const next: Subject = {
      id: existing?.id || uid(),
      name: cleanName,
      shortCode: cleanCode,
      accentToken,
      scene,
      glossaryTerms: parsed.terms,
      language: language || undefined,
      createdAt: existing?.createdAt || iso(),
    }
    change((d) => ({
      ...d,
      subjects: existing
        ? d.subjects.map((o) => (o.id === existing.id ? next : o))
        : [...d.subjects, next],
    }))
    open(thenImport ? {importSubject:next.id} : null)
    toast(existing ? 'Subject updated' : 'Subject added · ' + cleanName)
  }

  function remove() {
    if (!existing || !canDelete) return
    change((d) => removeSubject(d, existing.id))
    open(null)
    if (page.view === 'library' && page.id === existing.id) go('library')
    toast('Subject removed')
  }

  return (
    <Sheet title={existing ? 'Edit subject' : 'Add subject'}>
      <form
        className="form subject-editor"
        onSubmit={(e) => {
          e.preventDefault()
          save()
        }}
      >
        <label>
          Subject name
          <input
            data-initial
            required
            maxLength={80}
            placeholder="e.g. Cálculo I, Biologia"
            value={name}
            onChange={(e) => {
              setName(e.target.value)
              fail('')
            }}
          />
        </label>
        <label>
          Short code
          <input
            required
            maxLength={24}
            placeholder="e.g. MAT 101"
            value={shortCode}
            onChange={(e) => {
              setShortCode(e.target.value)
              fail('')
            }}
          />
        </label>
        <fieldset className="accent-picker">
          <legend>Woodland color</legend>
          <div className="accent-swatches">
            {accents.map(({ token, label }) => (
              <button
                key={token}
                type="button"
                className="swatch"
                aria-pressed={accentToken === token}
                onClick={() => setAccent(token)}
              >
                <span className={'dot hue-' + token} aria-hidden="true" />
                <span>{label}</span>
              </button>
            ))}
          </div>
        </fieldset>
        <fieldset className="accent-picker">
          <legend>Today illustration</legend>
          <div className="scene-swatches">
            {woodlandScenes.map((name) => (
              <button
                key={name}
                type="button"
                className="swatch scene-swatch"
                aria-pressed={scene === name}
                onClick={() => setScene(name)}
              >
                <Woodland theme={db.settings.theme} scene={name} thumbnail />
                {name[0].toUpperCase() + name.slice(1)}
              </button>
            ))}
          </div>
        </fieldset>
        <label>
          Transcription language
          <select value={language} onChange={(e) => setLanguage(e.target.value)}>
            <option value="">Default ({defaultLang})</option>
            {extraLang && <option value={extraLang}>{extraLang}</option>}
            {languages.map(([code, label]) => (
              <option key={code} value={code}>
                {label} · {code}
              </option>
            ))}
          </select>
        </label>
        <label>
          Subject glossary (optional)
          <textarea
            rows={4}
            placeholder={'One term per line or separated by commas\ne.g. derivada, integral, teorema de Stokes'}
            value={glossaryText}
            onChange={(e) => {
              setGlossary(e.target.value)
              fail('')
            }}
          />
          <span className={'fine' + (parsed.error ? ' error' : '')}>
            Helps Deepgram Nova-3 recognize subject terms · {parsed.terms.length} / 100 terms ·{' '}
            {parsed.bytes.toLocaleString()} / 1,500 bytes
          </span>
        </label>
        {(error || parsed.error) && (
          <p className="error" role="alert">
            {error || parsed.error}
          </p>
        )}
        <div className="row between wrap">
          {existing ? (
            canDelete ? (
              confirmDelete ? (
                <div className="row">
                  <button type="button" className="text-link error" onClick={remove}>
                    <Trash2 /> Confirm delete
                    {slotCount ? ` (+${slotCount} ${slotCount === 1 ? 'class' : 'classes'})` : ''}
                  </button>
                  <button type="button" className="text-link" onClick={() => setConfirmDelete(false)}>
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="text-link error"
                  onClick={() => setConfirmDelete(true)}
                >
                  <Trash2 /> Delete subject
                </button>
              )
            ) : (
              <span className="fine">
                {recordingThis
                  ? 'Finish or discard the active recording to delete.'
                  : `Delete ${lectureCount} ${lectureCount === 1 ? 'lecture' : 'lectures'} first to remove this subject.`}
              </span>
            )
          ) : (
            <span />
          )}
          <button className="primary" type="submit" disabled={!!parsed.error}>
            <Check />
            {existing ? 'Save changes' : 'Add subject'}
          </button>
        </div>
      </form>
    </Sheet>
  )
}

export function LibraryView() {
  const { db, page, open, choose } = useStore()
  const [oldest, setOldest] = useState(false)
  const [chats, setChats] = useState(false)
  const s = page.id ? subject(db, page.id) : undefined

  if (!db.subjects.length) {
    return (
      <Empty title="Your study shelf is quiet">
        <p>Add your first subject to organize lectures, custom vocabulary, and saved tutor notes.</p>
        <div className="row wrap empty-actions">
          <AddSubject />
          <ImportButton />
          <button className="secondary" onClick={() => open('sync')}>
            Check backups
          </button>
        </div>
      </Empty>
    )
  }

  if (page.id && !s) {
    return (
      <Empty title="Subject not found">
        <p>This subject may have been removed or cleared.</p>
        <button className="secondary" onClick={() => go('library')}>
          <ArrowLeft /> Back to all subjects
        </button>
      </Empty>
    )
  }

  const subjects = s ? [s] : db.subjects
  const items = db.lectures
    .filter((l) => !s || l.subjectId === s.id)
    .sort((a, b) => (oldest ? newest(b, a) : newest(a, b)))
  const threads = db.threads.filter((t) => !s || t.subjectId === s.id)
  const defaultLang = db.settings.transcriptionLanguage || defaultLanguage

  return (
    <div className="library">
      <div className="row between library-bar">
        {s ? (
          <button className="back" onClick={() => go('library')}>
            <ArrowLeft />
            All subjects
          </button>
        ) : (
          <span className="fine">
            {db.subjects.length} {db.subjects.length === 1 ? 'subject' : 'subjects'} ·{' '}
            {db.lectures.length} {db.lectures.length === 1 ? 'lecture' : 'lectures'}
          </span>
        )}
        <div className="row wrap shelf-actions">
          {s && !db.session && (
            <button className="secondary" title={'Open the recorder for ' + s.name}
              onClick={() => {choose(s.id); go('today')}}>
              <Mic /> Record
            </button>
          )}
          <ImportButton subjectId={s?.id} />
          {s ? (
            <button className="secondary" onClick={() => open({ editSubject: s.id })}>
              <Pencil /> Edit subject
            </button>
          ) : (
            <button className="secondary" onClick={() => open({ editSubject: '' })}>
              <Plus /> Add subject
            </button>
          )}
        </div>
      </div>

      <div className={'books' + (s ? ' single' : '')}>
        {subjects.map((o) => {
          const count = db.lectures.filter((l) => l.subjectId === o.id).length
          return (
            <div key={o.id} className={'book-card' + (s ? ' single' : '')}>
              <button
                className={'book hue-' + o.accentToken}
                onClick={() => go(s ? 'tutor/' + s.id : 'library/' + o.id)}
              >
                <Cover s={o} />
                <span>
                  <span className="book-name">{o.name}</span>
                  <span className="fine">
                    {o.shortCode} · {count} {count === 1 ? 'lecture' : 'lectures'}
                    {s && (
                      <>
                        {' '}
                        · {o.language || defaultLang}
                        {o.glossaryTerms.length > 0 && ` · ${o.glossaryTerms.length} terms`}
                      </>
                    )}
                  </span>
                </span>
                {s ? (
                  <span className="tutor-link">
                    <MessagesSquare />
                    Ask tutor
                  </span>
                ) : (
                  <ChevronRight />
                )}
              </button>
              {!s && (
                <IconButton
                  icon={Pencil}
                  className="book-edit"
                  label={'Edit ' + o.name}
                  onClick={() => open({ editSubject: o.id })}
                />
              )}
            </div>
          )
        })}
      </div>

      <div className="section-head row between">
        <div className="tabs row">
          <button aria-pressed={!chats} onClick={() => setChats(false)}>
            Lectures
          </button>
          <button aria-pressed={chats} onClick={() => setChats(true)}>
            Saved chats
          </button>
        </div>
        {!chats && items.length > 1 && (
          <button className="text-link" onClick={() => setOldest(!oldest)}>
            <ArrowUpDown />
            {oldest ? 'Oldest first' : 'Newest first'}
          </button>
        )}
      </div>

      {!chats ? (
        items.length ? (
          items.map((item) => <LectureRow key={item.id} item={item} expanded />)
        ) : (
          <Empty title={s ? `No ${s.name} lectures yet` : 'No lectures yet'}>
            <p>
              Record a class from Today or import a YouTube link, audio file or video.
            </p>
            <div className="row wrap empty-actions">
              <button className="primary" onClick={() => {if (s && !db.session) choose(s.id); go('today')}}>
                <Mic /> Go to Today
              </button>
              {s && <ImportButton subjectId={s.id} />}
              <button className="secondary" onClick={() => go('timetable')}>
                <CalendarDays /> Open timetable
              </button>
            </div>
          </Empty>
        )
      ) : threads.length ? (
        threads.map((t) => {
          const ts = t.subjectId ? subject(db, t.subjectId) : undefined
          return (
            <button
              className="thread-line row"
              key={t.id}
              onClick={() => go('tutor/' + (t.subjectId || 'all') + '/' + t.id)}
            >
              <MessagesSquare />
              <span>
                {t.title}
                <span className="metadata">
                  {ts ? ts.name : 'All subjects'} · {dateText(t.updatedAt)}
                </span>
              </span>
              <ChevronRight />
            </button>
          )
        })
      ) : (
        <Empty title="No saved chats yet">
          <p>Questions you ask the AI tutor appear here with links back to exact moments.</p>
          <button className="secondary" onClick={() => go(s ? 'tutor/' + s.id : 'tutor')}>
            <MessagesSquare /> Open tutor
          </button>
        </Empty>
      )}
    </div>
  )
}

export function SlotEditor({ slot }: { slot: TimetableSlot }) {
  const { open, db, change, toast } = useStore()
  const [draft, set] = useState(slot)
  const [overnight, night] = useState(isOvernight(slot))
  const [error, fail] = useState('')
  const [confirm, remove] = useState(false)
  const s = subject(db, draft.subjectId) ?? db.subjects[0]
  if (!s) {
    return (
      <Sheet title="Add a class">
        <p>Add a subject before scheduling weekly classes.</p>
        <AddSubject />
      </Sheet>
    )
  }
  function save() {
    if (!draft.startTime || !draft.endTime || draft.startTime === draft.endTime)
      return fail('Choose a start and end time less than a day apart.')
    if (isOvernight(draft) !== overnight)
      return fail(
        overnight
          ? 'For a class ending tomorrow, choose an earlier end time or turn off “Ends next day”.'
          : 'Choose an end time after the start, or select “Ends next day”.',
      )
    const candidate = { ...draft, subjectId: s.id }
    const overlap = conflict(db.slots, candidate)
    if (overlap)
      return fail(
        'This overlaps with ' +
          (subject(db, overlap.subjectId)?.name ?? 'another class') +
          ' on ' +
          weekdays[overlap.weekday] +
          ' at ' +
          overlap.startTime +
          '. Choose a different time.',
      )
    const next = { ...candidate, id: candidate.id || uid(), room: candidate.room?.trim() }
    change((d) => ({ ...d, slots: [...d.slots.filter((o) => o.id !== next.id), next] }))
    open(null)
    toast('Weekly timetable updated')
  }
  return (
    <Sheet title={slot.id ? 'Weekly class' : 'Add a class'}>
      <form
        className="form slot-editor"
        onChange={() => {
          fail('')
          remove(false)
        }}
        onSubmit={(e) => {
          e.preventDefault()
          save()
        }}
      >
        <label>
          Subject
          <select value={s.id} onChange={(e) => set({ ...draft, subjectId: e.target.value })}>
            {db.subjects.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Repeats every
          <select
            value={draft.weekday}
            onChange={(e) =>
              set({ ...draft, weekday: +e.target.value as TimetableSlot['weekday'] })
            }
          >
            {weekdays.map((w, i) => (
              <option key={w} value={i}>
                {w}
              </option>
            ))}
          </select>
        </label>
        <div className="two">
          <label>
            Starts
            <input
              required
              type="time"
              value={draft.startTime}
              onChange={(e) => set({ ...draft, startTime: e.target.value })}
            />
          </label>
          <label>
            Ends
            <input
              required
              type="time"
              value={draft.endTime}
              onChange={(e) => set({ ...draft, endTime: e.target.value })}
            />
          </label>
        </div>
        <label className="overnight">
          <input type="checkbox" checked={overnight} onChange={(e) => night(e.target.checked)} />
          Ends next day{overnight ? ' · ' + weekdays[(draft.weekday + 1) % 7] : ''}
        </label>
        <label>
          Room{' '}
          <input
            maxLength={30}
            placeholder="Optional"
            value={draft.room ?? ''}
            onChange={(e) => set({ ...draft, room: e.target.value })}
          />
        </label>
        <p className="repeat-note fine">Changes apply to every {weekdays[draft.weekday]}.</p>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="row between">
          {slot.id && (
            <button
              type="button"
              className="text-link error"
              onClick={() => {
                if (!confirm) return remove(true)
                change((d) => ({ ...d, slots: d.slots.filter((o) => o.id !== slot.id) }))
                open(null)
                toast('Class removed from the timetable')
              }}
            >
              {confirm ? 'Confirm removal' : 'Remove class'}
            </button>
          )}
          <button className="primary" type="submit">
            <Check />
            Save class
          </button>
        </div>
      </form>
      {slot.id && (
        <button
          className="text-link"
          onClick={() => {
            open(null)
            go('library/' + s.id)
          }}
        >
          <BookOpen />
          Open {s.name}
        </button>
      )}
    </Sheet>
  )
}
