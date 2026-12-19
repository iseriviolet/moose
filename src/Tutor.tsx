import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import {
  ArrowUp,
  ArrowUpRight,
  BookOpen,
  Brain,
  ChartSpline,
  ChevronDown,
  History,
  KeyRound,
  Plus,
  RotateCcw,
  Square,
  Trash2,
} from 'lucide-react'
import type { AiProvider, ChatCitation, ChatMessage, TutorStreamEvent } from './contract'
import { appendAnswer, deleteThread, replaceLastAssistantAnswer } from './desktop'
import { clock, dateText, defaultModel, iso, latest, lesson, subject, uid } from './model'

const PROVIDER_LABELS: Record<AiProvider, string> = {
  openrouter: 'OpenRouter',
  google: 'Google Gemini',
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  groq: 'Groq',
}
import { library, problem } from './native'
import { SafeMarkdown } from './markdown'
import { AddSubject, Empty, go, IconButton, Label, useStore } from './shared'
import { visualIcon, VisualStudio } from './visuals'
import { Mark } from './woodcut'

export function CitationDisclosure({
  citations,
  initialOpen = false,
  onOpen,
  hasLecture,
  action,
}: {
  citations: ChatCitation[]
  initialOpen?: boolean
  onOpen: (c: ChatCitation) => void
  hasLecture: (lectureId: string) => boolean
  action?: ReactNode
}) {
  const [open, setOpen] = useState(initialOpen)
  const listId = useId()
  const count = citations.length
  if (!count) return null
  const toggle = (
    <button
      type="button"
      className="citations-toggle row"
      aria-expanded={open}
      aria-controls={listId}
      onClick={() => setOpen((v) => !v)}
    >
      <BookOpen aria-hidden="true" />
      <span>{count === 1 ? '1 citation' : `${count} citations`}</span>
      <ChevronDown className="citations-chevron" aria-hidden="true" />
    </button>
  )
  return (
    <div className="citations-box">
      {action ? (
        <div className="row wrap citations-bar">
          {toggle}
          {action}
        </div>
      ) : (
        toggle
      )}
      <div id={listId} hidden={!open}>
        {open && (
          <ol className="citation-list" aria-label="Cited lecture moments">
            {citations.map((c, i) => {
              const exists = hasLecture(c.lectureId)
              return (
                <li key={`${c.lectureId}-${c.startSec}-${i}`}>
                  <button
                    type="button"
                    className="citation"
                    disabled={!exists}
                    title={c.quote}
                    onClick={() => onOpen(c)}
                  >
                    <span className="cite-num">{i + 1}</span>
                    <BookOpen />
                    <span className="cite-title">{c.lectureTitle}</span>
                    <time>{clock(c.startSec)}</time>
                    <ArrowUpRight />
                  </button>
                </li>
              )
            })}
          </ol>
        )}
      </div>
    </div>
  )
}

export function ThoughtDisclosure({
  reasoning,
  steps,
  initialOpen = false,
}: {
  reasoning?: string
  steps?: string[]
  initialOpen?: boolean
}) {
  const [open, setOpen] = useState(initialOpen)
  const panelId = useId()
  const cleanReasoning = reasoning?.trim() || ''
  const cleanSteps = (steps ?? []).map((s) => s.trim()).filter(Boolean)
  if (!cleanReasoning && !cleanSteps.length) return null
  const label = cleanReasoning
    ? cleanSteps.length
      ? `Thought process & ${cleanSteps.length} ${cleanSteps.length === 1 ? 'step' : 'steps'}`
      : 'Thought process'
    : `${cleanSteps.length} ${cleanSteps.length === 1 ? 'step' : 'steps'}`
  return (
    <div className="thought-box">
      <button
        type="button"
        className="citations-toggle thought-toggle row"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((v) => !v)}
      >
        <Brain aria-hidden="true" />
        <span>{label}</span>
        <ChevronDown className="citations-chevron" aria-hidden="true" />
      </button>
      <div id={panelId} hidden={!open}>
        {open && (
          <div className="thought-panel">
            {cleanSteps.length > 0 && (
              <ol className="thought-steps" aria-label="Tutor steps">
                {cleanSteps.map((step, i) => (
                  <li key={`${i}-${step.slice(0, 24)}`}>{step}</li>
                ))}
              </ol>
            )}
            {cleanReasoning && (
              <div className="thought-reasoning">
                <SafeMarkdown content={cleanReasoning} citations={[]} onCite={() => {}} />
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

function useFastReveal(content: string, active: boolean, onTick?: () => void, onDone?: () => void) {
  const [shown, setShown] = useState(() => (active ? 0 : content.length))
  const doneRef = useRef(onDone)
  const tickRef = useRef(onTick)
  doneRef.current = onDone
  tickRef.current = onTick

  useEffect(() => {
    if (!active) {
      setShown(content.length)
      return
    }
    if (
      !content.length ||
      typeof window === 'undefined' ||
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    ) {
      setShown(content.length)
      doneRef.current?.()
      return
    }
    setShown(0)
    const duration = Math.min(1300, Math.max(380, content.length * 4))
    let raf = 0
    let start = 0
    function step(ts: number) {
      if (!start) start = ts
      const progress = Math.min(1, (ts - start) / duration)
      const next = Math.ceil(progress * content.length)
      setShown(next)
      tickRef.current?.()
      if (progress < 1) {
        raf = window.requestAnimationFrame(step)
      } else {
        doneRef.current?.()
      }
    }
    raf = window.requestAnimationFrame(step)
    return () => window.cancelAnimationFrame(raf)
  }, [active, content])

  const typing = active && shown < content.length
  return { text: typing ? content.slice(0, shown) : content, typing }
}

export function Response({
  msg,
  animate = false,
  onRevealTick,
  onRevealDone,
  selectedVisualMsgId,
  selectedVisualIndex,
  onSelectVisuals,
  onRetry,
  retryDisabled = false,
}: {
  msg: ChatMessage
  animate?: boolean
  onRevealTick?: () => void
  onRevealDone?: () => void
  selectedVisualMsgId?: string
  selectedVisualIndex?: number
  onSelectVisuals?: (messageId: string, visualIndex: number) => void
  onRetry?: () => void
  retryDisabled?: boolean
}) {
  const { db } = useStore()
  const isLegacySample = msg.visuals.length > 0 && msg.citations.some((c) => !!db.samples[c.lectureId])
  const { text, typing } = useFastReveal(msg.contentMd, animate, onRevealTick, onRevealDone)
  function openCitation(c: ChatCitation) {
    if (!lesson(db, c.lectureId)) return
    go('reader/' + c.lectureId + '/' + c.startSec)
  }
  const hasVisualPills = !typing && msg.visuals.length > 0 && !!onSelectVisuals
  const hasCitations = !typing && msg.citations.length > 0
  const retryButton =
    !typing && onRetry ? (
      <button
        type="button"
        className="secondary retry-btn"
        aria-label="Retry response"
        title="Retry"
        disabled={retryDisabled}
        onClick={onRetry}
      >
        <RotateCcw aria-hidden="true" />
      </button>
    ) : null
  return (
    <div className={'answer' + (typing ? ' typing' : '')}>
      <div className="row byline">
        <Mark />
        moose <span>· {isLegacySample ? 'sample conversation' : dateText(msg.createdAt)}</span>
      </div>
      <ThoughtDisclosure reasoning={msg.reasoning} steps={msg.steps} />
      <SafeMarkdown content={text} citations={msg.citations} onCite={openCitation} />
      {typing && <span className="typing-caret" aria-hidden="true" />}
      {hasVisualPills && (
        <div className="visual-pills row wrap" role="group" aria-label="Visuals in this answer">
          {msg.visuals.map((v, i) => {
            const Icon = visualIcon(v.kind)
            const active =
              selectedVisualMsgId === msg.id &&
              (selectedVisualIndex === undefined || selectedVisualIndex === i)
            return (
              <button
                key={`${msg.id}:${i}:${v.id}`}
                type="button"
                className="visual-pill"
                aria-pressed={active}
                onClick={() => onSelectVisuals!(msg.id, i)}
              >
                <Icon aria-hidden="true" />
                <span>{v.title}</span>
              </button>
            )
          })}
          {retryButton}
        </div>
      )}
      {!typing && (
        <CitationDisclosure
          citations={msg.citations}
          onOpen={openCitation}
          hasLecture={(lectureId) => !!lesson(db, lectureId)}
          action={!hasVisualPills ? retryButton : undefined}
        />
      )}
      {!hasVisualPills && !hasCitations && retryButton && (
        <div className="answer-actions row">{retryButton}</div>
      )}
    </div>
  )
}

export function Tutor() {
  const { db, change, current, page, now, open, keys, toast, generation } = useStore()
  const isFor = page.key.startsWith('for-')
  const isDebrief = page.key.startsWith('debrief-')
  const isGraph = page.key.startsWith('graph-')
  const selected =
    !isFor && !isDebrief && !isGraph
      ? db.threads.find((t) => t.id === page.key) ?? (!page.id ? db.threads[0] : undefined)
      : undefined
  const routeSubject = page.id && page.id !== 'all' ? subject(db, page.id)?.id : ''
  const subjectId = selected ? selected.subjectId ?? '' : routeSubject
  const messages = selected ? db.messages.filter((m) => m.threadId === selected.id) : []

  const pinnedId = isFor
    ? page.key.slice(4)
    : isDebrief
      ? page.key.slice(8)
      : isGraph
        ? page.key.slice(6)
        : selected?.lectureId ?? ''
  const pinned = pinnedId ? lesson(db, pinnedId) : undefined
  const latestInSubject = subjectId ? latest(db, subjectId, now) : undefined
  const activeLecture = pinned || latestInSubject

  const [text, setText] = useState('')
  const [history, setHistory] = useState(false)
  const [asking, setAsking] = useState(false)
  const [retryingMsgId, setRetryingMsgId] = useState('')
  const [pending, setPending] = useState<{
    id: string
    threadId: string
    subjectId: string
    contentMd: string
    createdAt: string
  } | null>(null)
  const [animatingMsgId, setAnimatingMsgId] = useState('')
  const [live, setLive] = useState<{
    requestId: string
    steps: string[]
    reasoning: string
    contentMd: string
  } | null>(null)
  const [askError, setAskError] = useState('')
  const [confirmDeleteId, setConfirmDeleteId] = useState('')
  const [pickedVisual, setPickedVisual] = useState<{ messageId: string; index: number } | null>(null)
  const autoPrompted = useRef('')
  const activeRequestId = useRef('')
  const streamedContentRef = useRef(false)
  const feed = useRef<HTMLDivElement>(null)
  const studioRef = useRef<HTMLDivElement>(null)

  const provider: AiProvider = db.settings.tutorProvider || 'openrouter'
  const providerName = PROVIDER_LABELS[provider] || provider
  const hasKey = !!keys?.[provider]
  const keyChecked = !!keys
  const model = db.settings.tutorModel || defaultModel

  const latestVisualMsg = [...messages].reverse().find((m) => m.visuals.length > 0)
  const pickedMsg = pickedVisual
    ? messages.find((m) => m.id === pickedVisual.messageId && m.visuals.length > 0)
    : undefined
  const activeVisualMsg = pickedMsg ?? latestVisualMsg
  const activeVisuals = activeVisualMsg?.visuals ?? []
  const rawVisualIndex =
    pickedVisual && activeVisualMsg && pickedVisual.messageId === activeVisualMsg.id
      ? pickedVisual.index
      : 0
  const activeVisualIndex =
    activeVisuals.length > 0 ? Math.max(0, Math.min(rawVisualIndex, activeVisuals.length - 1)) : 0
  const studioCollapsed = db.studioCollapsed === true

  function selectVisual(messageId: string, index: number) {
    setPickedVisual({ messageId, index })
    if (studioCollapsed) change((d) => ({ ...d, studioCollapsed: false }))
    // Measure after the panel has reopened and the selected graph has laid out.
    requestAnimationFrame(() => {
      const studio = studioRef.current
      if (!studio) return
      const bounds = studio.getBoundingClientRect()
      if (bounds.top < 0 || bounds.bottom > window.innerHeight) {
        studio.scrollIntoView({
          behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
          block: bounds.height > window.innerHeight ? 'start' : 'nearest',
        })
      }
    })
  }

  useEffect(() => {
    setPickedVisual(null)
  }, [selected?.id, latestVisualMsg?.id])

  function scrollFeedToBottom() {
    const el = feed.current
    if (!el) return
    el.scrollTop = el.scrollHeight
  }

  useEffect(() => {
    let unlisten: (() => void) | undefined
    let dead = false
    Promise.resolve(
      library.onTutorStream((e: TutorStreamEvent) => {
        if (dead || !e || e.requestId !== activeRequestId.current) return
        if (e.kind === 'step' && e.text) {
          setLive((prev) =>
            prev && prev.requestId === e.requestId
              ? { ...prev, steps: [...prev.steps, e.text!] }
              : prev,
          )
        } else if (e.kind === 'reasoning' && e.text) {
          setLive((prev) =>
            prev && prev.requestId === e.requestId
              ? { ...prev, reasoning: prev.reasoning + e.text! }
              : prev,
          )
        } else if (e.kind === 'content' && e.text) {
          streamedContentRef.current = true
          setLive((prev) =>
            prev && prev.requestId === e.requestId
              ? { ...prev, contentMd: prev.contentMd + e.text! }
              : prev,
          )
        }
      }),
    )
      .then((fn) => {
        if (dead) fn()
        else unlisten = fn
      })
      .catch(() => {})
    return () => {
      dead = true
      unlisten?.()
    }
  }, [])

  useEffect(() => {
    if (messages.length > 0 || pending || asking) {
      scrollFeedToBottom()
    }
  }, [selected?.id, messages.length, pending?.id, asking, live?.contentMd.length, live?.reasoning.length, live?.steps.length])

  useEffect(() => {
    setAskError('')
    setConfirmDeleteId('')
  }, [page.id, page.key])

  async function askTutor(
    rawQuestion: string,
    opts?: {
      lectureId?: string
      subjectId?: string
      threadId?: string
      retryUserMsgId?: string
      retryAssistantMsgId?: string
    },
  ) {
    const question = rawQuestion.trim()
    if (!question || asking) return
    if (!keys?.[provider]) {
      setAskError(`Add a ${providerName} API key in Settings first.`)
      return
    }
    const gen = generation.current
    const targetLectureId = opts?.lectureId ?? pinned?.id
    const targetSubjectId = opts?.subjectId ?? (subjectId || pinned?.subjectId || undefined)
    const threadId = opts?.threadId ?? selected?.id
    const isRetry = !!(opts?.retryUserMsgId && threadId)
    const fromComposer = !opts
    const requestId = uid()
    activeRequestId.current = requestId
    streamedContentRef.current = false
    setAsking(true)
    setRetryingMsgId(isRetry ? (opts?.retryAssistantMsgId || '') : '')
    setAskError('')
    setLive({ requestId, steps: [], reasoning: '', contentMd: '' })
    if (!isRetry) {
      setPending({
        id: uid(),
        threadId: threadId || '',
        subjectId: targetSubjectId || '',
        contentMd: question,
        createdAt: iso(),
      })
    }
    if (fromComposer) setText('')
    try {
      await library.save(current())
      const answer = await library.ask({
        question,
        provider,
        model,
        lectureId: targetLectureId || undefined,
        subjectId: targetSubjectId || undefined,
        threadId: threadId || undefined,
        requestId,
      })
      if (gen !== generation.current) return
      const nextThreadId = threadId || uid()
      let nextDb = current()
      let replyId = ''
      if (isRetry && opts?.retryUserMsgId) {
        nextDb = replaceLastAssistantAnswer(current(), nextThreadId, opts.retryUserMsgId, answer)
        const userIdx = nextDb.messages.findIndex((m) => m.id === opts.retryUserMsgId)
        replyId = userIdx >= 0 ? (nextDb.messages[userIdx + 1]?.id || '') : (nextDb.messages.at(-1)?.id || '')
      } else {
        const scope = {
          subjectId: targetSubjectId || undefined,
          lectureId: targetLectureId || undefined,
        }
        nextDb = appendAnswer(current(), scope, nextThreadId, question, answer)
        replyId = nextDb.messages.at(-1)?.id || ''
      }
      activeRequestId.current = ''
      setLive(null)
      setPending(null)
      setRetryingMsgId('')
      setAnimatingMsgId(streamedContentRef.current ? '' : replyId)
      change(() => nextDb)
      if (!isRetry) {
        go('tutor/' + (targetSubjectId || 'all') + '/' + nextThreadId)
      }
    } catch (err) {
      if (gen === generation.current) {
        activeRequestId.current = ''
        setLive(null)
        setPending(null)
        setRetryingMsgId('')
        if (fromComposer) setText((prev) => prev || question)
        if (err !== 'cancelled') {
          const msg = problem(err)
          if (err === 'no_transcript' && pinned && db.samples[pinned.id]) {
            setAskError(msg + ' Record a class on Today so the live tutor can read your transcript.')
          } else {
            setAskError(msg)
          }
        }
      }
    } finally {
      if (gen === generation.current) {
        activeRequestId.current = ''
        setAsking(false)
        setRetryingMsgId('')
      }
    }
  }

  function findPrecedingUserMessage(assistantMsgId: string): ChatMessage | undefined {
    const idx = messages.findIndex((m) => m.id === assistantMsgId)
    for (let i = idx - 1; i >= 0; i--) {
      if (messages[i].role === 'user') return messages[i]
    }
    return undefined
  }

  function retryResponse(assistantMsgId: string) {
    if (!selected || asking || !hasKey) return
    const userMsg = findPrecedingUserMessage(assistantMsgId)
    if (!userMsg) return
    void askTutor(userMsg.contentMd, {
      lectureId: selected.lectureId ?? pinned?.id,
      subjectId: selected.subjectId ?? (subjectId || pinned?.subjectId || undefined),
      threadId: selected.id,
      retryUserMsgId: userMsg.id,
      retryAssistantMsgId: assistantMsgId,
    })
  }

  // Trigger real OpenRouter debrief or graph once when opened from Reader shortcuts.
  useEffect(() => {
    if ((!isDebrief && !isGraph) || !pinned || !keyChecked || !hasKey) return
    const key = page.id + '/' + page.key
    if (autoPrompted.current === key) return
    autoPrompted.current = key
    const prompt = isDebrief
      ? `Debrief my confused moments (?) in "${pinned.title}" step by step, with citations.`
      : `Graph a key concept from "${pinned.title}" with an interactive visual and citations.`
    void askTutor(prompt, { lectureId: pinned.id, subjectId: pinned.subjectId, threadId: '' })
  }, [isDebrief, isGraph, pinned?.id, keyChecked, hasKey, page.id, page.key])

  function removeThread(id: string) {
    change((d) => deleteThread(d, id))
    setConfirmDeleteId('')
    toast('Chat deleted')
    if (selected?.id === id) {
      go('tutor/' + (subjectId || 'all'))
    }
  }

  if (!db.subjects.length && !db.threads.length) {
    return (
      <Empty title="A quiet desk for questions">
        <p>
          Add a subject and record your first lecture, then ask moose anything with clickable links
          back to the exact timestamp.
        </p>
        <div className="row wrap empty-actions">
          <AddSubject />
          <button className="secondary" onClick={() => open('keys')}>
            <KeyRound /> Configure {providerName} key
          </button>
        </div>
      </Empty>
    )
  }

  const confusedTarget = pinned?.markerCount.confused
    ? pinned
    : activeLecture?.markerCount.confused
      ? activeLecture
      : undefined

  return (
    <div className="tutor">
      <div className="row between tutor-top wrap">
        <select
          value={subjectId}
          aria-label="Tutor subject"
          onChange={(e) => go('tutor/' + (e.target.value || 'all'))}
        >
          <option value="">All subjects</option>
          {db.subjects.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
        <div className="row">
          <button className="back" aria-expanded={history} onClick={() => setHistory(!history)}>
            <History />
            Chats ({db.threads.length})
          </button>
          {selected &&
            (confirmDeleteId === selected.id ? (
              <div className="row">
                <button
                  type="button"
                  className="text-link error"
                  onClick={() => removeThread(selected.id)}
                >
                  Confirm delete
                </button>
                <button
                  type="button"
                  className="text-link"
                  onClick={() => setConfirmDeleteId('')}
                >
                  Cancel
                </button>
              </div>
            ) : (
              <IconButton
                icon={Trash2}
                label="Delete this chat"
                onClick={() => setConfirmDeleteId(selected.id)}
              />
            ))}
          <button
            className="secondary"
            onClick={() => {
              setHistory(false)
              setText('')
              setAskError('')
              go('tutor/' + (subjectId || 'all'))
            }}
          >
            <Plus />
            New chat
          </button>
        </div>
      </div>

      {history && (
        <section className="histories" aria-label="Saved chats">
          {db.threads.length ? (
            db.threads.map((t) => {
              const ts = t.subjectId ? subject(db, t.subjectId) : undefined
              return (
                <div className="thread-row row between" key={t.id}>
                  <button
                    className="thread-line row"
                    onClick={() => {
                      setHistory(false)
                      go('tutor/' + (t.subjectId || 'all') + '/' + t.id)
                    }}
                  >
                    <span>{t.title}</span>
                    <span className="fine">{ts ? ts.name : 'All subjects'}</span>
                  </button>
                  {confirmDeleteId === t.id ? (
                    <div className="row thread-confirm">
                      <button
                        type="button"
                        className="text-link error"
                        onClick={() => removeThread(t.id)}
                      >
                        Delete
                      </button>
                      <button
                        type="button"
                        className="text-link"
                        onClick={() => setConfirmDeleteId('')}
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <IconButton
                      icon={Trash2}
                      label={'Delete chat ' + t.title}
                      onClick={() => setConfirmDeleteId(t.id)}
                    />
                  )}
                </div>
              )
            })
          ) : (
            <p className="fine history-empty">No saved chats yet.</p>
          )}
        </section>
      )}

      {keyChecked && !hasKey && (
        <div className="notice tutor-key-banner row between wrap" role="status">
          <span>
            Connect a {providerName} API key to ask real questions about your transcripts (model:{' '}
            <code>{model}</code>).
          </span>
          <button type="button" className="primary" onClick={() => open('keys')}>
            <KeyRound /> Settings → API keys
          </button>
        </div>
      )}

      <div className={'tutor-grid' + (!activeVisuals.length ? ' empty-chat' : studioCollapsed ? ' studio-collapsed' : '')}>
        <section className="conversation">
          <div className="feed" ref={feed} role="log" aria-label="Tutor conversation">
            {messages.length || pending ? (
              <>
                {messages.map((m) =>
                  m.role === 'user' ? (
                    <p className="bubble" key={m.id}>
                      {m.contentMd}
                    </p>
                  ) : asking && retryingMsgId === m.id ? (
                    <div className="answer thinking" key={m.id} role="status" aria-label="Generating reply">
                      <div className="row byline">
                        <Mark />
                        moose{' '}
                        <span>
                          ·{' '}
                          {live?.contentMd
                            ? 'responding'
                            : live?.reasoning
                              ? 'thinking'
                              : 'consulting your notes'}
                        </span>
                      </div>
                      <ThoughtDisclosure reasoning={live?.reasoning} steps={live?.steps} />
                      {live?.contentMd ? (
                        <>
                          <SafeMarkdown content={live.contentMd} citations={[]} onCite={() => {}} />
                          <span className="typing-caret" aria-hidden="true" />
                        </>
                      ) : (
                        <div className="typing-dots" aria-hidden="true">
                          <i />
                          <i />
                          <i />
                        </div>
                      )}
                    </div>
                  ) : (
                    <Response
                      key={m.id}
                      msg={m}
                      animate={m.id === animatingMsgId}
                      onRevealTick={scrollFeedToBottom}
                      onRevealDone={() => setAnimatingMsgId((id) => (id === m.id ? '' : id))}
                      selectedVisualMsgId={studioCollapsed ? undefined : activeVisualMsg?.id}
                      selectedVisualIndex={activeVisualIndex}
                      onSelectVisuals={selectVisual}
                      onRetry={
                        findPrecedingUserMessage(m.id) ? () => retryResponse(m.id) : undefined
                      }
                      retryDisabled={asking || !hasKey}
                    />
                  ),
                )}
                {pending && (
                  <p className="bubble bubble-pending" key={pending.id}>
                    {pending.contentMd}
                  </p>
                )}
              </>
            ) : (
              <div className="welcome">
                <Mark />
                <h2>{pinned ? pinned.title : 'What should we revisit?'}</h2>
                <p className="fine">
                  {pinned
                    ? 'Ask about this lecture, its transcript, math formulas, or interactive graphs.'
                    : db.lectures.length
                      ? 'Ask about your timetable, recent classes, or any recorded lecture.'
                      : 'Record a lecture on Today so the tutor has transcripts to cite.'}
                </p>
                {hasKey && (
                  <div className="row wrap welcome-actions">
                    {confusedTarget && (
                      <button
                        type="button"
                        className="secondary suggestion"
                        disabled={asking}
                        onClick={() =>
                          void askTutor(
                            `Debrief my confused moments (?) in "${confusedTarget.title}" step by step, with citations.`,
                            {
                              lectureId: confusedTarget.id,
                              subjectId: confusedTarget.subjectId,
                              threadId: selected?.id,
                            },
                          )
                        }
                      >
                        <Label kind="confused" />
                        Debrief confused moments (?) <ArrowUpRight />
                      </button>
                    )}
                    {activeLecture && (
                      <button
                        type="button"
                        className="secondary suggestion"
                        disabled={asking}
                        onClick={() =>
                          void askTutor(
                            pinned
                              ? 'Walk me through the main ideas of this lecture with citations.'
                              : 'What did we cover in my last class?',
                          )
                        }
                      >
                        {pinned ? 'Walk me through this lecture' : 'What did we cover last class?'}{' '}
                        <ArrowUpRight />
                      </button>
                    )}
                    {activeLecture && (
                      <button
                        type="button"
                        className="secondary suggestion"
                        disabled={asking}
                        onClick={() =>
                          void askTutor(
                            `Graph a key concept from "${activeLecture.title}" with an interactive visual and citations.`,
                            {
                              lectureId: activeLecture.id,
                              subjectId: activeLecture.subjectId,
                              threadId: selected?.id,
                            },
                          )
                        }
                      >
                        <ChartSpline aria-hidden="true" />
                        Graph a key concept from this lecture <ArrowUpRight />
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
            {asking && !retryingMsgId && (
              <div className="answer thinking" role="status" aria-label="Generating reply">
                <div className="row byline">
                  <Mark />
                  moose{' '}
                  <span>
                    ·{' '}
                    {live?.contentMd
                      ? 'responding'
                      : live?.reasoning
                        ? 'thinking'
                        : 'consulting your notes'}
                  </span>
                </div>
                <ThoughtDisclosure reasoning={live?.reasoning} steps={live?.steps} />
                {live?.contentMd ? (
                  <>
                    <SafeMarkdown content={live.contentMd} citations={[]} onCite={() => {}} />
                    <span className="typing-caret" aria-hidden="true" />
                  </>
                ) : (
                  <div className="typing-dots" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </div>
                )}
              </div>
            )}
          </div>

          {askError && (
            <div className="notice error tutor-error row between wrap" role="alert">
              <span>{askError}</span>
              <button type="button" className="text-link" onClick={() => open('keys')}>
                <KeyRound /> API keys
              </button>
            </div>
          )}

          <form
            className="composer"
            onSubmit={(e) => {
              e.preventDefault()
              void askTutor(text)
            }}
          >
            <div className="question row">
              <textarea
                aria-label="Ask moose"
                rows={2}
                maxLength={1200}
                disabled={asking || !hasKey}
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder={
                  !hasKey
                    ? `Add a ${providerName} key in Settings to start chatting…`
                    : pinned
                      ? 'Ask about this lecture…'
                      : 'Ask about your classes, transcripts, or ? markers…'
                }
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    void askTutor(text)
                  }
                }}
              />
              {asking ? (
                <IconButton
                  icon={Square}
                  className="play stop-btn"
                  label="Stop generating"
                  onClick={() => {
                    if (activeRequestId.current) void library.cancelAsk(activeRequestId.current)
                  }}
                />
              ) : (
                <IconButton
                  icon={ArrowUp}
                  className="play"
                  label="Send question"
                  disabled={!text.trim() || !hasKey}
                  onClick={() => void askTutor(text)}
                />
              )}
            </div>
          </form>
        </section>
        {activeVisuals.length > 0 && activeVisualMsg && (
          <div className="tutor-studio-slot" ref={studioRef}>
            <VisualStudio
              visuals={activeVisuals}
              scopeKey={activeVisualMsg.id}
              collapsed={studioCollapsed}
              onToggle={() => change((d) => ({ ...d, studioCollapsed: !d.studioCollapsed }))}
              selectedIndex={activeVisualIndex}
              onSelectIndex={(index) => setPickedVisual({ messageId: activeVisualMsg.id, index })}
            />
          </div>
        )}
      </div>
    </div>
  )
}
