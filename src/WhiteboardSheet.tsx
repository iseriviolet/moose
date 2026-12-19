import { useMemo, useRef, useState, type ChangeEvent, type DragEvent, type ReactNode } from 'react'
import {
  Camera,
  Check,
  FileUp,
  KeyRound,
  Sparkles,
} from 'lucide-react'
import type { AiProvider, WhiteboardVisualResult } from './contract'
import { saveLectureVisuals } from './desktop'
import { SafeMarkdown } from './markdown'
import { clock, defaultModel } from './model'
import { library, problem } from './native'
import { Context, Sheet, useStore, type Modal } from './shared'
import { VisualStudio } from './visuals'

const MAX_IMAGE_BYTES = 8 * 1024 * 1024
const SUPPORTED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp'])

const PROVIDER_NAMES: Record<AiProvider, string> = {
  openrouter: 'OpenRouter',
  google: 'Google Gemini',
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  groq: 'Groq',
}

function resolveImageMime(file: File): string {
  if (SUPPORTED_IMAGE_TYPES.has(file.type)) return file.type
  const name = file.name.toLowerCase()
  if (name.endsWith('.png')) return 'image/png'
  if (name.endsWith('.jpg') || name.endsWith('.jpeg')) return 'image/jpeg'
  if (name.endsWith('.webp')) return 'image/webp'
  return ''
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

export function WhiteboardSheet({
  lectureId,
  lectureTitle,
  timestampSec,
  onClose,
}: {
  lectureId: string
  lectureTitle: string
  timestampSec: number
  onClose: () => void
}) {
  const { db, keys, change, toast, open } = useStore()
  const inputRef = useRef<HTMLInputElement>(null)
  const reqSeq = useRef(0)

  const provider: AiProvider = db.settings.tutorProvider || 'openrouter'
  const providerName = PROVIDER_NAMES[provider] || provider
  const model = db.settings.tutorModel || defaultModel
  const hasKey = !!keys?.[provider]

  const [dragging, setDragging] = useState(false)
  const [fileName, setFileName] = useState('')
  const [previewUrl, setPreviewUrl] = useState('')
  const [imageBase64, setImageBase64] = useState('')
  const [mimeType, setMimeType] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<WhiteboardVisualResult | null>(null)
  const [includeSummary, setIncludeSummary] = useState(true)

  function resetPhoto() {
    reqSeq.current += 1
    setFileName('')
    setPreviewUrl('')
    setImageBase64('')
    setMimeType('')
    setBusy(false)
    setError('')
    setResult(null)
  }

  function handleFile(file: File | undefined) {
    if (!file) return
    setError('')
    setResult(null)
    const mime = resolveImageMime(file)
    if (!mime) {
      setError('Choose a PNG, JPEG, or WebP whiteboard or slide photo.')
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
    handleFile(file)
  }

  function onDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault()
    setDragging(false)
    handleFile(e.dataTransfer.files?.[0])
  }

  async function convertPhoto() {
    if (!imageBase64 || !mimeType || busy) return
    if (!hasKey) {
      setError(`Add a ${providerName} API key in Settings → API keys first.`)
      return
    }
    const currentReq = ++reqSeq.current
    setBusy(true)
    setError('')
    try {
      const next = await library.whiteboardToVisual({
        lectureId,
        imageBase64,
        mimeType,
        timestampSec: Math.max(0, Math.round(timestampSec)),
        provider,
        model,
      })
      if (currentReq !== reqSeq.current) return
      setResult(next)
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

  const canSave = !!result && (result.visuals.length > 0 || (includeSummary && !!result.summaryMd.trim()))

  function saveToLecture() {
    if (!result || !canSave) return
    const summaryBullet = includeSummary && result.summaryMd.trim() ? result.summaryMd.trim() : undefined
    change((d) => saveLectureVisuals(d, lectureId, result.visuals, summaryBullet))
    toast('Saved whiteboard visual to lecture')
    onClose()
  }

  return (
    <LocalSheet title="Whiteboard → visual" onClose={onClose}>
      <div className="whiteboard-sheet">
        <p className="fine">
          Snap or upload a board or slide photo from <strong>{lectureTitle}</strong> at{' '}
          <time>{clock(timestampSec)}</time> to turn equations and diagrams into interactive visuals
          using {providerName}.
        </p>

        <input
          ref={inputRef}
          type="file"
          accept="image/*"
          hidden
          onChange={onInputChange}
        />

        {!previewUrl && (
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
            <strong>Drop a whiteboard or slide photo here</strong>
            <span className="fine">PNG, JPEG, or WebP up to 8 MiB</span>
            <button
              type="button"
              className="secondary"
              onClick={() => inputRef.current?.click()}
            >
              <Camera aria-hidden="true" /> Choose photo
            </button>
          </div>
        )}

        {previewUrl && (
          <div className="photo-preview">
            <img src={previewUrl} alt={fileName || 'Whiteboard photo preview'} />
            <div className="row between wrap photo-actions">
              <span className="fine">{fileName}</span>
              <div className="row wrap">
                <button
                  type="button"
                  className="text-link"
                  onClick={() => {
                    resetPhoto()
                    inputRef.current?.click()
                  }}
                >
                  Change photo
                </button>
                {!result && (
                  <button
                    type="button"
                    className="primary"
                    disabled={busy || !hasKey}
                    onClick={() => void convertPhoto()}
                  >
                    <Sparkles aria-hidden="true" />
                    {busy ? 'Recreating visual…' : 'Create visual'}
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {keys && !hasKey && (
          <div className="notice row between wrap" role="status">
            <span>Add a {providerName} key in Settings → API keys to convert whiteboard photos.</span>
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

        {error && (
          <div className="notice error row between wrap" role="alert">
            <span>{error}</span>
            {!hasKey && (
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

        {result && (
          <div className="whiteboard-preview">
            <h3>{result.title}</h3>
            {result.visuals.length > 0 && (
              <VisualStudio
                visuals={result.visuals}
                scopeKey={`whiteboard:${lectureId}:${result.title}`}
                heading="Recreated visuals"
                compact
              />
            )}
            {result.summaryMd.trim() && (
              <SafeMarkdown content={result.summaryMd} citations={[]} onCite={() => {}} />
            )}
            {result.summaryMd.trim() && (
              <label className="whiteboard-checkbox row">
                <input
                  type="checkbox"
                  checked={includeSummary}
                  onChange={(e) => setIncludeSummary(e.target.checked)}
                />
                <span>Also add summary to Lecture brief</span>
              </label>
            )}
            <div className="row between wrap photo-actions">
              <button type="button" className="text-link" onClick={onClose}>
                Cancel
              </button>
              <button
                type="button"
                className="primary"
                disabled={!canSave}
                onClick={saveToLecture}
              >
                <Check aria-hidden="true" /> Save to lecture
              </button>
            </div>
          </div>
        )}
      </div>
    </LocalSheet>
  )
}
