import { useMemo, useRef, useState, type ChangeEvent, type DragEvent, type ReactNode } from 'react'
import {
  AlertTriangle,
  CalendarPlus,
  Camera,
  Check,
  FileUp,
  KeyRound,
  Trash2,
} from 'lucide-react'
import type {
  AiProvider,
  ParsedSchedule,
  ParsedScheduleSlot,
  ParsedScheduleSubject,
  TimetableSlot,
} from './contract'
import { importScheduleBatch } from './desktop'
import { defaultModel } from './model'
import { library, problem } from './native'
import { conflict, wallTime, weekdays } from './schedule'
import { Context, IconButton, Sheet, useStore, type Modal } from './shared'

const MAX_IMAGE_BYTES = 8 * 1024 * 1024
const SUPPORTED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp'])
const TIME_RE = /^([01][0-9]|2[0-3]):[0-5][0-9]$/

const PROVIDER_NAMES: Record<AiProvider, string> = {
  openrouter: 'OpenRouter',
  google: 'Google Gemini',
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  groq: 'Groq',
}

const ICS_DAY_MAP: Record<string, number> = {
  SU: 0,
  MO: 1,
  TU: 2,
  WE: 3,
  TH: 4,
  FR: 5,
  SA: 6,
}

interface ReviewSlot extends ParsedScheduleSlot {
  rowId: string
}

function deriveShortCode(name: string): string {
  const clean = name.trim()
  const codeMatch = /^([A-Za-z]{2,5}\s?\d{2,4})\b/.exec(clean)
  if (codeMatch) return codeMatch[1].toUpperCase().replace(/\s+/g, ' ')
  const words = clean
    .split(/[\s\-–—:/]+/)
    .map((w) => w.replace(/[^A-Za-z0-9]/g, ''))
    .filter(Boolean)
  if (words.length >= 2) {
    return words
      .slice(0, 4)
      .map((w) => w[0].toUpperCase())
      .join('')
  }
  const single = words[0] ?? clean.replace(/\s+/g, '')
  return (single.slice(0, 6) || 'CLS').toUpperCase()
}

function unescapeIcsText(raw: string): string {
  return raw
    .replace(/\\n|\\N/g, ' ')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\')
    .replace(/\s+/g, ' ')
    .trim()
}

function parseIcsDurationMinutes(raw: string): number | null {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i.exec(raw.trim())
  if (!m || m[1] === '-') return null
  const weeks = Number(m[2] || 0)
  const days = Number(m[3] || 0)
  const hours = Number(m[4] || 0)
  const mins = Number(m[5] || 0)
  const secs = Number(m[6] || 0)
  const total = weeks * 7 * 1440 + days * 1440 + hours * 60 + mins + Math.round(secs / 60)
  return total > 0 ? total : null
}

function parseIcsDateTime(value: string, params: string): { weekday: number; minutes: number } | null {
  if (/VALUE=DATE\b/i.test(params) && !/VALUE=DATE-TIME\b/i.test(params)) {
    return null
  }
  const clean = value.trim()
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/i.exec(clean)
  if (!m) return null
  const year = Number(m[1])
  const month = Number(m[2]) - 1
  const dayOfMonth = Number(m[3])
  const hour = Number(m[4])
  const minute = Number(m[5])
  const sec = Number(m[6] || 0)
  const isUtc = !!m[7]
  if (month < 0 || month > 11 || dayOfMonth < 1 || dayOfMonth > 31 || hour > 23 || minute > 59) {
    return null
  }
  const dt = isUtc
    ? new Date(Date.UTC(year, month, dayOfMonth, hour, minute, sec))
    : new Date(year, month, dayOfMonth, hour, minute, sec)
  if (!Number.isFinite(dt.getTime())) return null
  return {
    weekday: dt.getDay(),
    minutes: dt.getHours() * 60 + dt.getMinutes(),
  }
}

export function parseIcsSchedule(raw: string): ParsedSchedule {
  const unfolded = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n[ \t]/g, '')
  const lines = unfolded.split('\n')

  const subjectMap = new Map<string, ParsedScheduleSubject>()
  const slots: ParsedScheduleSlot[] = []
  const seenSlots = new Set<string>()

  let inEvent = false
  let summary = ''
  let location = ''
  let dtStart: { weekday: number; minutes: number } | null = null
  let dtEnd: { weekday: number; minutes: number } | null = null
  let durationMin: number | null = null
  let rrule = ''

  function flushEvent() {
    if (!summary || !dtStart) return
    const startMin = dtStart.minutes
    let endMin = dtEnd ? dtEnd.minutes : durationMin ? (startMin + durationMin) % 1440 : (startMin + 60) % 1440
    if (startMin === endMin) return
    const startTime = wallTime(startMin)
    const endTime = wallTime(endMin)

    const days = new Set<number>()
    if (rrule) {
      const byDayMatch = /(?:^|;)BYDAY=([^;]+)/i.exec(rrule)
      if (byDayMatch) {
        for (const token of byDayMatch[1].split(',')) {
          const code = token.trim().replace(/^[-+]?\d*/, '').toUpperCase()
          if (Object.hasOwn(ICS_DAY_MAP, code)) {
            days.add(ICS_DAY_MAP[code])
          }
        }
      }
    }
    if (!days.size) {
      days.add(dtStart.weekday)
    }

    const cleanName = summary.slice(0, 80)
    const key = cleanName.toLowerCase()
    if (!subjectMap.has(key)) {
      subjectMap.set(key, {
        name: cleanName,
        shortCode: deriveShortCode(cleanName),
      })
    }
    const subjectName = subjectMap.get(key)!.name
    const room = location ? location.slice(0, 60) : undefined

    for (const weekday of days) {
      const dedupeKey = `${key}|${weekday}|${startTime}|${endTime}`
      if (seenSlots.has(dedupeKey)) continue
      seenSlots.add(dedupeKey)
      slots.push({
        subjectName,
        weekday,
        startTime,
        endTime,
        ...(room ? { room } : {}),
      })
    }
  }

  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const upper = trimmed.toUpperCase()
    if (upper === 'BEGIN:VEVENT') {
      inEvent = true
      summary = ''
      location = ''
      dtStart = null
      dtEnd = null
      durationMin = null
      rrule = ''
      continue
    }
    if (upper === 'END:VEVENT') {
      if (inEvent) flushEvent()
      inEvent = false
      continue
    }
    if (!inEvent) continue

    const colon = line.indexOf(':')
    if (colon <= 0) continue
    const head = line.slice(0, colon)
    const value = line.slice(colon + 1)
    const semi = head.indexOf(';')
    const propName = (semi === -1 ? head : head.slice(0, semi)).toUpperCase()
    const params = semi === -1 ? '' : head.slice(semi + 1)

    if (propName === 'SUMMARY') {
      summary = unescapeIcsText(value)
    } else if (propName === 'LOCATION') {
      location = unescapeIcsText(value)
    } else if (propName === 'DTSTART') {
      dtStart = parseIcsDateTime(value, params)
    } else if (propName === 'DTEND') {
      dtEnd = parseIcsDateTime(value, params)
    } else if (propName === 'DURATION') {
      durationMin = parseIcsDurationMinutes(value)
    } else if (propName === 'RRULE') {
      rrule = value.trim()
    }
  }

  return {
    subjects: [...subjectMap.values()],
    slots: slots.sort((a, b) => a.weekday - b.weekday || a.startTime.localeCompare(b.startTime)),
  }
}

function resolveImageMime(file: File): string {
  if (SUPPORTED_IMAGE_TYPES.has(file.type)) return file.type
  const name = file.name.toLowerCase()
  if (name.endsWith('.png')) return 'image/png'
  if (name.endsWith('.jpg') || name.endsWith('.jpeg')) return 'image/jpeg'
  if (name.endsWith('.webp')) return 'image/webp'
  return ''
}

function isIcsFile(file: File): boolean {
  const name = file.name.toLowerCase()
  return name.endsWith('.ics') || file.type === 'text/calendar' || file.type === 'application/ics'
}

function LocalSheet({
  title,
  onClose,
  children,
}: {
  title: string
  onClose: () => void
  children: ReactNode
}) {
  const store = useStore()
  const wrapped = useMemo(
    () => ({
      ...store,
      open: (v: Modal) => {
        onClose()
        if (v !== null) store.open(v)
      },
    }),
    [store, onClose],
  )
  return (
    <Context.Provider value={wrapped}>
      <Sheet title={title}>{children}</Sheet>
    </Context.Provider>
  )
}

export function ScheduleImportSheet({ onClose }: { onClose: () => void }) {
  const { db, keys, change, toast, open } = useStore()
  const inputRef = useRef<HTMLInputElement>(null)
  const rowSeq = useRef(0)
  const reqSeq = useRef(0)

  const provider: AiProvider = db.settings.tutorProvider || 'openrouter'
  const providerName = PROVIDER_NAMES[provider] || provider
  const model = db.settings.tutorModel || defaultModel
  const hasKey = !!keys?.[provider]

  const [dragging, setDragging] = useState(false)
  const [sourceKind, setSourceKind] = useState<'none' | 'image' | 'ics'>('none')
  const [fileName, setFileName] = useState('')
  const [previewUrl, setPreviewUrl] = useState('')
  const [imageBase64, setImageBase64] = useState('')
  const [mimeType, setMimeType] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const [subjects, setSubjects] = useState<ParsedScheduleSubject[]>([])
  const [slots, setSlots] = useState<ReviewSlot[]>([])
  const [reviewReady, setReviewReady] = useState(false)

  function nextRowId() {
    rowSeq.current += 1
    return `import-row-${rowSeq.current}`
  }

  function applyParsed(parsed: ParsedSchedule) {
    setSubjects(parsed.subjects)
    setSlots(
      parsed.slots.map((s) => ({
        ...s,
        weekday: Math.max(0, Math.min(6, Math.round(Number(s.weekday) || 0))),
        room: s.room ?? '',
        rowId: nextRowId(),
      })),
    )
    setReviewReady(true)
  }

  function resetAll() {
    reqSeq.current += 1
    setSourceKind('none')
    setFileName('')
    setPreviewUrl('')
    setImageBase64('')
    setMimeType('')
    setBusy(false)
    setError('')
    setSubjects([])
    setSlots([])
    setReviewReady(false)
  }

  async function handleFile(file: File | undefined) {
    if (!file) return
    setError('')
    setReviewReady(false)
    setSubjects([])
    setSlots([])

    if (isIcsFile(file)) {
      if (file.size > MAX_IMAGE_BYTES) {
        setError('This .ics file is too large (max 8 MiB).')
        return
      }
      try {
        const text = await file.text()
        const parsed = parseIcsSchedule(text)
        setSourceKind('ics')
        setFileName(file.name)
        setPreviewUrl('')
        setImageBase64('')
        setMimeType('')
        if (!parsed.slots.length) {
          setError('No weekly class events with start and end times were found in this .ics file.')
          return
        }
        applyParsed(parsed)
      } catch {
        setError('Could not read this .ics calendar file.')
      }
      return
    }

    const mime = resolveImageMime(file)
    if (!mime) {
      setError('Choose a PNG, JPEG, WebP image or an .ics calendar file.')
      return
    }
    if (file.size > MAX_IMAGE_BYTES) {
      setError('Image is larger than 8 MiB. Resize or crop it and try again.')
      return
    }

    const currentReq = ++reqSeq.current
    const reader = new FileReader()
    reader.onload = () => {
      if (currentReq !== reqSeq.current) return
      const dataUrl = typeof reader.result === 'string' ? reader.result : ''
      const comma = dataUrl.indexOf(',')
      if (comma === -1) {
        setError('Could not read image data.')
        return
      }
      setSourceKind('image')
      setFileName(file.name)
      setPreviewUrl(dataUrl)
      setImageBase64(dataUrl.slice(comma + 1))
      setMimeType(mime)
    }
    reader.onerror = () => {
      if (currentReq !== reqSeq.current) return
      setError('Could not read the selected image file.')
    }
    reader.readAsDataURL(file)
  }

  function onInputChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    void handleFile(file)
  }

  function onDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault()
    setDragging(false)
    void handleFile(e.dataTransfer.files?.[0])
  }

  async function extractFromPhoto() {
    if (!imageBase64 || !mimeType || busy) return
    if (!hasKey) {
      setError(`Add a ${providerName} API key in Settings → API keys to scan a schedule photo.`)
      return
    }
    const currentReq = ++reqSeq.current
    setBusy(true)
    setError('')
    try {
      const parsed = await library.parseSchedulePhoto({
        imageBase64,
        mimeType,
        provider,
        model,
      })
      if (currentReq !== reqSeq.current) return
      if (!parsed.slots.length && !parsed.subjects.length) {
        setError('No classes were detected in this image. Try a clearer, tighter crop.')
        return
      }
      applyParsed(parsed)
    } catch (err) {
      if (currentReq === reqSeq.current) {
        setError(problem(err))
      }
    } finally {
      if (currentReq === reqSeq.current) {
        setBusy(false)
      }
    }
  }

  const existingSubjectNames = useMemo(
    () => new Set(db.subjects.map((s) => s.name.trim().toLowerCase())),
    [db.subjects],
  )

  const subjectByLower = useMemo(() => {
    const map = new Map<string, ParsedScheduleSubject>()
    for (const s of subjects) {
      const key = s.name.trim().toLowerCase()
      if (key && !map.has(key)) map.set(key, s)
    }
    return map
  }, [subjects])

  const rowStatuses = useMemo(() => {
    const draftSlots: TimetableSlot[] = slots.map((row) => ({
      id: row.rowId,
      subjectId: row.subjectName,
      weekday: row.weekday as TimetableSlot['weekday'],
      startTime: row.startTime,
      endTime: row.endTime,
      room: row.room,
    }))

    return slots.map((row, idx) => {
      const validTime = TIME_RE.test(row.startTime) && TIME_RE.test(row.endTime) && row.startTime !== row.endTime
      if (!row.subjectName.trim()) {
        return { invalid: 'Enter a subject name', conflictLabel: '' }
      }
      if (!validTime) {
        return { invalid: 'Use distinct HH:MM times', conflictLabel: '' }
      }
      const draft = draftSlots[idx]
      const existingHit = conflict(db.slots, draft)
      if (existingHit) {
        const hitSubj = db.subjects.find((s) => s.id === existingHit.subjectId)?.name || 'existing class'
        return {
          invalid: '',
          conflictLabel: `Overlaps ${hitSubj} (${existingHit.startTime}–${existingHit.endTime})`,
        }
      }
      const otherDrafts = draftSlots.filter(
        (other, otherIdx) =>
          otherIdx !== idx &&
          TIME_RE.test(other.startTime) &&
          TIME_RE.test(other.endTime) &&
          other.startTime !== other.endTime,
      )
      const batchHit = conflict(otherDrafts, draft)
      if (batchHit) {
        return {
          invalid: '',
          conflictLabel: `Overlaps ${batchHit.subjectId || 'another row'} (${batchHit.startTime}–${batchHit.endTime})`,
        }
      }
      return { invalid: '', conflictLabel: '' }
    })
  }, [slots, db.slots, db.subjects])

  const hasInvalidRow = rowStatuses.some((r) => !!r.invalid)

  const editedSubjectsSummary = useMemo(() => {
    const used = new Map<string, ParsedScheduleSubject>()
    for (const row of slots) {
      const name = row.subjectName.trim()
      if (!name) continue
      const key = name.toLowerCase()
      if (!used.has(key)) {
        const meta = subjectByLower.get(key)
        used.set(key, {
          name: meta?.name ?? name,
          shortCode: meta?.shortCode || deriveShortCode(name),
          ...(meta?.language ? { language: meta.language } : {}),
        })
      }
    }
    return [...used.values()]
  }, [slots, subjectByLower])

  function updateSlot(rowId: string, patch: Partial<ParsedScheduleSlot>) {
    setSlots((prev) => prev.map((row) => (row.rowId === rowId ? { ...row, ...patch } : row)))
  }

  function removeSlot(rowId: string) {
    setSlots((prev) => prev.filter((row) => row.rowId !== rowId))
  }

  function commitImport() {
    if (!slots.length || hasInvalidRow) return
    const edited = {
      subjects: editedSubjectsSummary,
      slots: slots.map((row) => ({
        subjectName: row.subjectName.trim(),
        weekday: row.weekday,
        startTime: row.startTime,
        endTime: row.endTime,
        ...(row.room?.trim() ? { room: row.room.trim() } : {}),
      })),
    }

    let applied = false
    let summary = { addedSubjects: 0, addedSlots: 0, skippedConflicts: 0 }
    change((d) => {
      applied = true
      const result = importScheduleBatch(d, edited)
      summary = {
        addedSubjects: result.addedSubjects,
        addedSlots: result.addedSlots,
        skippedConflicts: result.skippedConflicts,
      }
      return result.db
    })
    if (!applied) return

    const subjWord = summary.addedSubjects === 1 ? 'subject' : 'subjects'
    const slotWord = summary.addedSlots === 1 ? 'class' : 'classes'
    const baseMsg = `Imported ${summary.addedSubjects} ${subjWord} and ${summary.addedSlots} ${slotWord}`
    toast(
      summary.skippedConflicts > 0
        ? `${baseMsg} (${summary.skippedConflicts} skipped due to conflicts)`
        : baseMsg,
    )
    onClose()
  }

  return (
    <LocalSheet title="Import schedule" onClose={onClose}>
      <div className="schedule-import">
        <p className="fine">
          Upload a timetable screenshot/photo (uses {providerName}) or drop an <code>.ics</code>{' '}
          calendar file (parsed locally with zero API cost).
        </p>

        <input
          ref={inputRef}
          type="file"
          accept="image/*,.ics"
          hidden
          onChange={onInputChange}
        />

        {sourceKind === 'none' && (
          <div
            className={'photo-drop' + (dragging ? ' is-dragging' : '')}
            onDragOver={(e) => {
              e.preventDefault()
              setDragging(true)
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
          >
            <FileUp aria-hidden="true" />
            <strong>Drop a schedule photo or .ics file here</strong>
            <span className="fine">PNG, JPEG, WebP up to 8 MiB · or iCalendar (.ics)</span>
            <button
              type="button"
              className="secondary"
              onClick={() => inputRef.current?.click()}
            >
              <Camera aria-hidden="true" /> Choose photo or .ics
            </button>
          </div>
        )}

        {sourceKind === 'image' && (
          <div className="photo-preview">
            <img src={previewUrl} alt={fileName || 'Schedule photo preview'} />
            <div className="row between wrap photo-actions">
              <span className="fine">{fileName}</span>
              <div className="row wrap">
                <button
                  type="button"
                  className="text-link"
                  onClick={() => {
                    resetAll()
                    inputRef.current?.click()
                  }}
                >
                  Change file
                </button>
                {!reviewReady && (
                  <button
                    type="button"
                    className="primary"
                    disabled={busy || !hasKey}
                    onClick={() => void extractFromPhoto()}
                  >
                    <CalendarPlus aria-hidden="true" />
                    {busy ? 'Reading schedule…' : 'Extract classes'}
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {sourceKind === 'image' && keys && !hasKey && (
          <div className="notice row between wrap" role="status">
            <span>
              Add a {providerName} key to scan schedule photos (or import an <code>.ics</code> file locally).
            </span>
            <button
              type="button"
              className="text-link"
              onClick={() => {
                onClose()
                open('keys')
              }}
            >
              <KeyRound aria-hidden="true" /> API keys
            </button>
          </div>
        )}

        {sourceKind === 'ics' && reviewReady && (
          <div className="row between wrap photo-actions">
            <span className="fine">
              Parsed <strong>{fileName}</strong> locally (no API call used)
            </span>
            <button
              type="button"
              className="text-link"
              onClick={() => {
                resetAll()
                inputRef.current?.click()
              }}
            >
              Change file
            </button>
          </div>
        )}

        {error && (
          <div className="notice error row between wrap" role="alert">
            <span>{error}</span>
            {sourceKind === 'image' && !hasKey && (
              <button
                type="button"
                className="text-link"
                onClick={() => {
                  onClose()
                  open('keys')
                }}
              >
                <KeyRound aria-hidden="true" /> API keys
              </button>
            )}
          </div>
        )}

        {reviewReady && (
          <>
            {editedSubjectsSummary.length > 0 && (
              <div className="import-review-subjects" aria-label="Subjects to match or create">
                <span className="caps">Subjects ({editedSubjectsSummary.length})</span>
                <div className="row wrap tags">
                  {editedSubjectsSummary.map((s) => {
                    const exists = existingSubjectNames.has(s.name.trim().toLowerCase())
                    return (
                      <span className="tag" key={s.name.toLowerCase()}>
                        {s.name} · {exists ? 'existing' : 'new'}
                      </span>
                    )
                  })}
                </div>
              </div>
            )}

            <div className="import-review-list" aria-label="Review extracted classes">
              {slots.map((row, idx) => {
                const status = rowStatuses[idx]
                return (
                  <div className="import-review-row" key={row.rowId}>
                    <div className="import-review-fields">
                      <select
                        aria-label="Day of week"
                        value={row.weekday}
                        onChange={(e) => updateSlot(row.rowId, { weekday: Number(e.target.value) })}
                      >
                        {weekdays.map((dayName, dIdx) => (
                          <option key={dayName} value={dIdx}>
                            {dayName}
                          </option>
                        ))}
                      </select>
                      <input
                        type="time"
                        aria-label="Start time"
                        value={row.startTime}
                        onChange={(e) => updateSlot(row.rowId, { startTime: e.target.value })}
                      />
                      <input
                        type="time"
                        aria-label="End time"
                        value={row.endTime}
                        onChange={(e) => updateSlot(row.rowId, { endTime: e.target.value })}
                      />
                      <input
                        type="text"
                        aria-label="Subject name"
                        placeholder="Subject"
                        maxLength={80}
                        value={row.subjectName}
                        onChange={(e) => updateSlot(row.rowId, { subjectName: e.target.value })}
                      />
                      <input
                        type="text"
                        aria-label="Room"
                        placeholder="Room (optional)"
                        maxLength={60}
                        value={row.room ?? ''}
                        onChange={(e) => updateSlot(row.rowId, { room: e.target.value })}
                      />
                      <IconButton
                        icon={Trash2}
                        label="Remove class row"
                        onClick={() => removeSlot(row.rowId)}
                      />
                    </div>
                    {status.invalid && (
                      <span className="import-conflict-badge error" role="alert">
                        <AlertTriangle aria-hidden="true" /> {status.invalid}
                      </span>
                    )}
                    {!status.invalid && status.conflictLabel && (
                      <span className="import-conflict-badge" role="status">
                        <AlertTriangle aria-hidden="true" /> {status.conflictLabel}
                      </span>
                    )}
                  </div>
                )
              })}
              {!slots.length && (
                <p className="fine">All rows removed. Choose another file or cancel.</p>
              )}
            </div>

            <div className="row between wrap photo-actions">
              <button type="button" className="text-link" onClick={onClose}>
                Cancel
              </button>
              <button
                type="button"
                className="primary"
                disabled={!slots.length || hasInvalidRow}
                onClick={commitImport}
              >
                <Check aria-hidden="true" /> Import schedule
              </button>
            </div>
          </>
        )}
      </div>
    </LocalSheet>
  )
}
