import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  CalendarDays,
  LibraryBig,
  MessagesSquare,
  Moon,
  Plus,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Settings as Cog,
  Sun,
  Sunrise,
} from 'lucide-react'
import { useWorkspace } from './useWorkspace'
import { dateText, day, lesson, type Library } from './model'
import { library, problem } from './native'
import {
  AddSubject,
  Circle,
  Empty,
  Context,
  go,
  IconButton,
  readRoute,
  SearchSheet,
  SyncPill,
  Timer,
  useStore,
  type Modal,
} from './shared'
import { ChooseClass, ClockSheet, Today } from './Today'
import { LibraryView, SlotEditor, SubjectEditor } from './Shelf'
import { Timetable } from './Timetable'
import { Reader } from './Reader'
import { Tutor } from './Tutor'
import { Settings } from './Settings'
import { ImportSheet } from './ImportSheet'
import { Frond, Mark } from './woodcut'

const links = [
  ['today', 'Today', Sunrise],
  ['timetable', 'Timetable', CalendarDays],
  ['library', 'Library', LibraryBig],
  ['tutor', 'Tutor', MessagesSquare],
] as const
function Brand() {
  return (
    <button className="brand row" onClick={() => go('today')} aria-label="moose home">
      <Mark />
      <span>moose</span>
    </button>
  )
}
function Navigation() {
  const { db, change, page, open } = useStore()
  return (
    <aside className="sidebar">
      <div className="logo-row row between">
        <Brand />
        <IconButton
          icon={db.compact ? PanelLeftOpen : PanelLeftClose}
          className="collapse"
          label={db.compact ? 'Expand sidebar' : 'Collapse sidebar'}
          onClick={() => change((d) => ({ ...d, compact: !d.compact }))}
        />
      </div>
      <button
        className="find row"
        onClick={() => open('search')}
        aria-label="Search lectures"
        title="Search lectures"
      >
        <Search />
        <span>Search</span>
        <kbd>Ctrl K</kbd>
      </button>
      <nav aria-label="Main">
        {links.map(([route, name, Icon]) => (
          <button
            key={route}
            className="nav-link"
            aria-label={name}
            title={name}
            onClick={() => go(route)}
            aria-current={
              page.view === route || (route === 'library' && page.view === 'reader') ? 'page' : undefined
            }
          >
            <Icon />
            <span>{name}</span>
            {route === 'today' && db.session && <span className="record-dot" />}
          </button>
        ))}
      </nav>
      <div className="subject-nav">
        <div className="caps row between">Subjects <IconButton icon={Plus} label="Add subject" onClick={()=>open({editSubject:''})}/></div>
        {db.subjects.map((s) => (
          <button
            className="nav-link"
            title={s.name}
            aria-label={s.name}
            aria-current={page.view === 'library' && page.id === s.id ? 'page' : undefined}
            key={s.id}
            onClick={() => go('library/' + s.id)}
          >
            <Circle s={s} />
            <span>{s.name}</span>
          </button>
        ))}
      </div>
      <div className="sidebar-foot">
        <Frond />
        <button className="nav-link" title="Settings" onClick={() => open('settings')}>
          <Cog />
          <span>Settings</span>
        </button>
      </div>
    </aside>
  )
}
function Top() {
  const { db, page, now, change, open, capture } = useStore()
  const light = db.settings.theme === 'light'
  const title =
    page.view === 'reader'
      ? 'Lecture'
      : page.view === 'library' && page.id
        ? 'Subject library'
        : links.find((l) => l[0] === page.view)?.[1] || 'Today'
  return (
    <header>
      <div className="mobile-head">
        <Brand />
        <div className="row">
          <IconButton
            icon={light ? Moon : Sun}
            label={'Switch to ' + (light ? 'dark' : 'light') + ' theme'}
            onClick={() => change((d) => ({ ...d, settings: { ...d.settings, theme: light ? 'dark' : 'light' } }))} />
          <IconButton icon={Search} label="Search" onClick={() => open('search')} />
          <IconButton icon={Cog} label="Settings" onClick={() => open('settings')} />
        </div>
      </div>
      <div className="page-heading row between">
        <div className="row title-date">
          <h1>{title}</h1>
          {page.view === 'today' && <span className="date">{dateText(now, 'full')}</span>}
        </div>
        <div className="row tools">
          {db.session && page.view !== 'today' ? (
            <button
              className="row recording-badge"
              title="Return to recorder"
              onClick={() => go('today')}
            >
              <span className="record-dot" />
              {capture.reports[db.session.lecture.id]?.state==='recording' ? 'Rec' : 'Paused'} <Timer />
            </button>
          ) : (
            <SyncPill />
          )}
          <IconButton
            icon={light ? Moon : Sun}
            label={'Switch to ' + (light ? 'dark' : 'light') + ' theme'}
            onClick={() =>
              change((d) => ({ ...d, settings: { ...d.settings, theme: light ? 'dark' : 'light' } }))
            }
          />
        </div>
      </div>
    </header>
  )
}
function App({initial}: {initial: Library}) {
  const workspace = useWorkspace(initial)
  const {db,saveStatus,locked,hasCode,importing,issue,fail} = workspace
  const [page, route] = useState(readRoute)
  const missing = page.view==='reader' && !lesson(db,page.id)
  const [modal, open] = useState<Modal>(null),
    [chosen, choose] = useState('')
  const [, setDate] = useState(() => new Date())
  const [message, announce] = useState('')
  const timer = useRef(0)
  const hasSamples = Object.keys(db.samples).length > 0
  // Default to device clock; only allow optional demo preview time when sample lectures are loaded.
  const now = hasSamples && !db.useClock ? day(new Date(), 0, db.previewTime) : new Date()
  function toast(text: string) {
    announce(text)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => announce(''), 3000)
  }
  useEffect(() => {
    function move() {
      if (importing.current) {
        if (importing.current === 'unsaved') window.dispatchEvent(new CustomEvent('moose:import-blocked'))
        return
      }
      if (hasCode.current) {
        window.dispatchEvent(new CustomEvent('moose:pairing-blocked'))
        document.getElementById('saved-pairing')?.focus()
        return
      }
      open(null)
      route(readRoute())
      window.scrollTo({ top: 0 })
      document.querySelector('main')?.focus({ preventScroll: true })
    }
    function key(e: KeyboardEvent) {
      if (e.key.toLowerCase() === 'k' && (e.metaKey || e.ctrlKey) && !document.querySelector('dialog')) {
        e.preventDefault()
        open('search')
      }
    }
    window.addEventListener('hashchange', move)
    window.addEventListener('keydown', key)
    const tick = () => setDate(new Date())
    window.addEventListener('focus', tick)
    const id = window.setInterval(tick, 15000)
    return () => {
      window.removeEventListener('hashchange', move)
      window.removeEventListener('keydown', key)
      window.removeEventListener('focus',tick)
      clearInterval(id)
    }
  }, [])
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = db.settings.theme
  }, [db.settings.theme])
  const unsaved = !['Saving…', 'Saved locally'].includes(saveStatus)
  return (
    <Context.Provider
      value={{
        ...workspace,
        now,
        page,
        open,
        modal,
        chosen,
        choose,
        toast,
      }}
    >
      <div inert={locked} className={'app' + (db.compact ? ' compact' : '')}>
        <Navigation />
        <main
          tabIndex={-1}
          className={
            page.view === 'timetable'
              ? 'calendar-page'
              : page.view === 'tutor'
                ? 'tutor-page'
                : page.view === 'reader'
                  ? 'reader-page'
                  : ''
          }
        >
          <div className="page">
            <Top />
            {issue && <div className="notice row between" role="alert">{issue}<button className="text-link" onClick={()=>fail('')}>Dismiss</button></div>}
            {unsaved && (
              <p role="status" className="notice">
                {saveStatus}
              </p>
            )}
            {missing ? <Empty title="This lecture is no longer here">
              <p>Open another lecture from the library or record a new one on Today.</p>
              {db.subjects.length ? <button className="secondary" onClick={()=>go('library')}>Open library</button> : <AddSubject/>}
            </Empty> : page.view === 'library' ? (
              <LibraryView key={page.id} />
            ) : page.view === 'reader' ? (
              <Reader key={workspace.revision + ':' + page.id} />
            ) : page.view === 'timetable' ? (
              <Timetable />
            ) : page.view === 'tutor' ? (
              <Tutor key={workspace.revision} />
            ) : (
              <Today />
            )}
          </div>
        </main>
      </div>
      {modal === 'settings' || modal === 'sync' || modal === 'keys' ? (
        <Settings />
      ) : modal === 'search' ? (
        <SearchSheet />
      ) : modal === 'choose' ? (
        <ChooseClass />
      ) : modal === 'clock' && hasSamples ? (
        <ClockSheet />
      ) : (
        modal && typeof modal === 'object' && (
          'importSubject' in modal ? <ImportSheet subjectId={modal.importSubject} />
            : 'editSubject' in modal ? <SubjectEditor id={modal.editSubject} thenImport={modal.thenImport} />
            : <SlotEditor slot={modal} />
        )
      )}
      <div role="status" className={'toast' + (message ? ' visible' : '')}>
        {message}
      </div>
    </Context.Provider>
  )
}
const root = createRoot(document.getElementById('root')!)
library.load().then(
  (initial) => root.render(<App initial={initial} />),
  (error) => root.render(
    <main className="page"><h1>moose</h1>
      <p role="alert">{problem(error)} The saved library has been left untouched.</p>
      <button className="primary" onClick={() => window.location.reload()}>Try again</button>
    </main>,
  ),
)
