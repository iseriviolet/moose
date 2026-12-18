import type { Marker, MarkerKind } from './contract'
import { elapsed, iso, uid, type Library } from './model'

export type PendingAndroidMarker = {
  kind: MarkerKind
  atMs: number
  elapsedSec: number
}

type MooseAndroidNative = {
  startRecordingService?: (subject: string, active: boolean, elapsedSec: number, detail: string) => void
  stopRecordingService?: () => void
  drainPendingMarkers?: () => string
  clearPendingMarkers?: () => void
}

const VALID_KINDS = new Set<string>(['confused', 'exam_hint', 'key_concept'])

function bridge(): MooseAndroidNative | undefined {
  if (typeof window === 'undefined') return undefined
  return (window as Window & { MooseAndroid?: MooseAndroidNative }).MooseAndroid
}

export function syncRecordingNotification(opts: {
  subject: string
  active: boolean
  elapsedSec: number
  detail?: string
}) {
  try {
    bridge()?.startRecordingService?.(
      opts.subject || 'Lecture',
      !!opts.active,
      Math.max(0, Number.isFinite(opts.elapsedSec) ? opts.elapsedSec : 0),
      opts.detail ?? '',
    )
  } catch {
    // Ignore native bridge errors outside Android.
  }
}

export function stopRecordingNotification() {
  try {
    bridge()?.stopRecordingService?.()
  } catch {
    // Ignore native bridge errors outside Android.
  }
}

export function clearAndroidMarkers() {
  try {
    bridge()?.clearPendingMarkers?.()
  } catch {
    // Ignore native bridge errors outside Android.
  }
}

export function drainAndroidMarkers(): PendingAndroidMarker[] {
  try {
    const raw = bridge()?.drainPendingMarkers?.()
    if (!raw || raw === '[]') return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const out: PendingAndroidMarker[] = []
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue
      const row = item as Record<string, unknown>
      if (typeof row.kind !== 'string' || !VALID_KINDS.has(row.kind)) continue
      if (typeof row.atMs !== 'number' || !Number.isFinite(row.atMs)) continue
      if (typeof row.elapsedSec !== 'number' || !Number.isFinite(row.elapsedSec) || row.elapsedSec < 0) continue
      out.push({
        kind: row.kind as MarkerKind,
        atMs: row.atMs,
        elapsedSec: row.elapsedSec,
      })
    }
    return out
  } catch {
    return []
  }
}

export function applyAndroidMarkers(
  db: Library,
  pending: PendingAndroidMarker[],
  fallbackSec?: number,
): Library {
  const session = db.session
  if (!session || !pending.length) return db
  const additions: Marker[] = []
  for (const m of pending) {
    if (!VALID_KINDS.has(m.kind)) continue
    const rawSec = Number.isFinite(m.elapsedSec) && m.elapsedSec >= 0
      ? m.elapsedSec
      : (fallbackSec ?? elapsed(session))
    const timestampSec = Math.max(0, rawSec)
    const createdAt = Number.isFinite(m.atMs) ? iso(new Date(m.atMs)) : iso()
    additions.push({
      id: uid(),
      lectureId: session.lecture.id,
      kind: m.kind,
      timestampSec,
      createdAt,
    })
  }
  if (!additions.length) return db
  return {
    ...db,
    session: {
      ...session,
      markers: [...session.markers, ...additions],
    },
  }
}
