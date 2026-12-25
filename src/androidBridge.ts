import type { AppSettings, BackTapSensitivity, Marker, MarkerKind } from './contract'
import { elapsed, iso, uid, type Library } from './model'

export type PendingAndroidMarker = {
  kind: MarkerKind
  atMs: number
  elapsedSec: number
}

type MooseAndroidNative = {
  startRecordingService?: (subject: string, active: boolean, elapsedSec: number, detail: string) => void
  startRecordingServiceWithOptions?: (
    subject: string,
    active: boolean,
    elapsedSec: number,
    detail: string,
    backTapEnabled: boolean,
    backTapHaptics: boolean,
    backTapSensitivity: string,
  ) => void
  stopRecordingService?: () => void
  drainPendingMarkers?: () => string
  clearPendingMarkers?: () => void
}

const VALID_KINDS = new Set<string>(['confused', 'exam_hint', 'key_concept'])
const VALID_SENSITIVITIES = new Set<string>(['low', 'medium', 'high'])

export function backTapConfig(settings?: Pick<AppSettings, 'backTapEnabled' | 'backTapHaptics' | 'backTapSensitivity'>): {
  backTapEnabled: boolean
  backTapHaptics: boolean
  backTapSensitivity: BackTapSensitivity
} {
  const sensitivity = settings?.backTapSensitivity
  return {
    backTapEnabled: settings?.backTapEnabled !== false,
    backTapHaptics: settings?.backTapHaptics !== false,
    backTapSensitivity: sensitivity && VALID_SENSITIVITIES.has(sensitivity) ? sensitivity : 'medium',
  }
}

function bridge(): MooseAndroidNative | undefined {
  if (typeof window === 'undefined') return undefined
  return (window as Window & { MooseAndroid?: MooseAndroidNative }).MooseAndroid
}

export function syncRecordingNotification(opts: {
  subject: string
  active: boolean
  elapsedSec: number
  detail?: string
  backTapEnabled?: boolean
  backTapHaptics?: boolean
  backTapSensitivity?: BackTapSensitivity
}) {
  try {
    const subject = opts.subject || 'Lecture'
    const active = !!opts.active
    const sec = Math.max(0, Number.isFinite(opts.elapsedSec) ? opts.elapsedSec : 0)
    const detail = opts.detail ?? ''
    const native = bridge()
    if (native?.startRecordingServiceWithOptions) {
      const cfg = backTapConfig(opts)
      native.startRecordingServiceWithOptions(
        subject,
        active,
        sec,
        detail,
        cfg.backTapEnabled,
        cfg.backTapHaptics,
        cfg.backTapSensitivity,
      )
    } else {
      native?.startRecordingService?.(subject, active, sec, detail)
    }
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
