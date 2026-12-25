import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, KeyRound, LockKeyhole } from 'lucide-react'
import { DrivePanel } from './DrivePanel'
import {
  AI_PROVIDERS,
  defaultAiProvider,
  defaultLanguage,
  defaultModel,
  KEY_PROVIDERS,
  MODEL_CATALOG,
  providers,
  THEMES,
} from './model'
import { languages } from './desktop'
import { defaultCapabilities, providerKeys } from './native'
import { Choice, Sheet, useStore } from './shared'
import type { AiProvider, AppSettings, BackTapSensitivity, Provider } from './contract'

function DeviceKeys() {
  const { keys, keyError, checkKeys, keyBusy, updateKeys, caps = defaultCapabilities } = useStore()
  const [selected, setSelected] = useState<Provider>('openrouter')
  const [message, report] = useState('')
  const [remove, confirm] = useState(false)
  const input = useRef<HTMLInputElement>(null)

  const meta = KEY_PROVIDERS.find(p => p.id === selected) ?? KEY_PROVIDERS[0]
  const configured = !!keys?.[selected]
  const busy = !!keyBusy

  function selectProvider(next: Provider) {
    setSelected(next)
    report('')
    confirm(false)
    if (input.current) input.current.value = ''
  }

  async function run(action: 'store' | 'test' | 'clear') {
    if (busy) return
    report('')
    confirm(false)
    try {
      const node = input.current!
      const request = action === 'store'
        ? providerKeys.store(selected, node.value)
        : action === 'test'
          ? providerKeys.test(selected)
          : providerKeys.clear(selected)
      node.value = ''
      await updateKeys(selected, request)
      report(action === 'test' ? 'Connection verified' : action === 'clear' ? 'Key removed' : 'Saved on this device')
    } catch { /* The shared status reports only the mapped provider error. */ }
  }

  return <>
    <h3 className="row"><LockKeyhole />Device keys</h3>
    <p>{!keys ? 'Checking the device vault…' : keys.persistent
      ? caps.platform === 'android'
        ? 'Encrypted app storage keeps your keys on this phone. Keys are also safely included inside AES-256-GCM encrypted Drive backups.'
        : caps.platform === 'linux'
          ? 'Encrypted local storage keeps your keys on this computer. Keys are also safely included inside AES-256-GCM encrypted Drive backups.'
          : 'Windows Credential Manager keeps your keys on this PC. Keys are also safely included inside AES-256-GCM encrypted Drive backups.'
      : 'Keys last only until you close this app. When you back up to Drive, configured keys are encrypted with AES-256-GCM using your pairing code.'}</p>

    {keyError && <div className="notice error" role="alert">{keyError}
      <button className="text-link" disabled={!!keyBusy} onClick={checkKeys}>Check vault again</button></div>}

    <div className="provider-pills" role="group" aria-label="Configured providers">
      {KEY_PROVIDERS.map(item => {
        const isConfigured = !!keys?.[item.id]
        return <button
          key={item.id}
          type="button"
          className={'provider-pill' + (isConfigured ? ' configured' : '') + (selected === item.id ? ' active' : '')}
          aria-pressed={selected === item.id}
          onClick={() => selectProvider(item.id)}
        >
          {isConfigured && <Check aria-hidden="true" />}
          <span>{item.name}</span>
        </button>
      })}
    </div>

    <section className="keyfield" aria-label="Manage provider API key">
      <div className="form">
        <label>Provider
          <select value={selected} disabled={busy || !keys} onChange={e => selectProvider(e.target.value as Provider)}>
            {KEY_PROVIDERS.map(item => (
              <option key={item.id} value={item.id}>
                {item.name}{keys?.[item.id] ? ' · Configured' : ''}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="row between">
        <label htmlFor="provider-api-key">{meta.name} API key</label>
        <span className={'fine ' + (configured ? 'green' : '')}>
          {!keys ? 'Checking…' : configured ? 'Configured' : 'Not configured'}
        </span>
      </div>
      <div className="fine">{meta.detail}</div>
      <form className="row" autoComplete="off" onSubmit={e => { e.preventDefault(); void run('store') }}>
        <input
          id="provider-api-key"
          ref={input}
          type="password"
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="new-password"
          required
          maxLength={1024}
          disabled={busy || !keys}
          placeholder={configured ? 'Enter a replacement key' : `Paste your ${meta.name} key`}
        />
        <button type="submit" className="primary" disabled={busy || !keys}>{configured ? 'Replace' : 'Save'}</button>
      </form>
      <div className="row between">
        <button type="button" className="text-link" disabled={busy || !configured} onClick={() => void run('test')}>
          Test connection
        </button>
        {remove ? <div className="row">
          <button type="button" className="text-link error" disabled={busy} onClick={() => void run('clear')}>
            Confirm removal
          </button>
          <button type="button" className="text-link" onClick={() => confirm(false)}>Cancel</button>
        </div> : <button type="button" className="text-link" disabled={busy || !configured} onClick={() => confirm(true)}>
          Remove
        </button>}
      </div>
      <div className="fine green" role="status">
        {keyBusy === selected ? 'Working…' : message && <span className="row"><Check />{message}</span>}
      </div>
    </section>
    <p className="fine">Testing checks a saved key with its provider. No lectures or audio are sent.</p>
  </>
}

function ModelSettings({ set }: { set: (data: Partial<AppSettings>) => void }) {
  const { db } = useStore()
  const provider: AiProvider = db.settings.tutorProvider || defaultAiProvider
  const catalog = MODEL_CATALOG[provider] ?? MODEL_CATALOG[defaultAiProvider]
  const active = db.settings.tutorModel || catalog[0]?.id || defaultModel
  const inCatalog = catalog.some(m => m.id === active)
  const [customMode, setCustomMode] = useState(!inCatalog)
  const [error, fail] = useState('')
  const [message, report] = useState('')
  const providerMeta = AI_PROVIDERS.find(p => p.id === provider) ?? AI_PROVIDERS[0]
  const showCustom = customMode || !inCatalog

  function onProviderChange(nextProvider: AiProvider) {
    const nextCatalog = MODEL_CATALOG[nextProvider]
    const nextModel = nextCatalog.some(m => m.id === active) ? active : nextCatalog[0].id
    setCustomMode(false)
    fail('')
    report('')
    set({ tutorProvider: nextProvider, tutorModel: nextModel })
  }

  function onModelSelect(value: string) {
    fail('')
    report('')
    if (value === '__custom__') {
      setCustomMode(true)
      return
    }
    setCustomMode(false)
    set({ tutorModel: value })
  }

  return <>
    <h3>AI tutor</h3>
    <div className="form">
      <label>Provider
        <select value={provider} onChange={e => onProviderChange(e.target.value as AiProvider)}>
          {AI_PROVIDERS.map(item => (
            <option key={item.id} value={item.id}>{item.name}</option>
          ))}
        </select>
      </label>
      <label>Model
        <select value={showCustom ? '__custom__' : active} onChange={e => onModelSelect(e.target.value)}>
          {catalog.map(m => (
            <option key={m.id} value={m.id}>{m.label} · {m.note}</option>
          ))}
          <option value="__custom__">Custom model ID…</option>
        </select>
      </label>
      {showCustom && <form key={provider + ':' + active} onSubmit={e => {
        e.preventDefault()
        const input = e.currentTarget.elements.namedItem('model') as HTMLInputElement
        const id = input.value.trim()
        if (!/^[A-Za-z0-9._:/-]{2,180}$/.test(id) || /^sk-/i.test(id))
          return fail('Enter a valid model ID without spaces.')
        set({ tutorModel: id })
        report('Model saved')
      }}>
        <label>Custom model ID
          <div className="row">
            <input
              name="model"
              required
              maxLength={180}
              autoComplete="off"
              spellCheck={false}
              defaultValue={inCatalog ? '' : active}
              placeholder={provider === 'openrouter' || provider === 'groq' ? 'provider/model' : 'model-id'}
              onInput={() => { fail(''); report('') }}
            />
            <button className="secondary" type="submit">Apply</button>
          </div>
        </label>
        {error && <span role="alert" className="error">{error}</span>}
        <span className="fine" role="status">{message || 'In use · ' + active}</span>
      </form>}
    </div>
    <p className="fine">Questions and selected study excerpts go to {providerMeta.name} when you ask. Paid models use your provider balance.</p>
  </>
}

export function Settings() {
  const { db, change, modal, keys, locked, hasCode, caps = defaultCapabilities } = useStore()
  const [tab, select] = useState<'general' | 'keys' | 'sync'>(
    modal === 'sync' ? 'sync' : modal === 'keys' ? 'keys' : 'general',
  )
  const [guarded, guard] = useState(false)
  const [guardNotice, setGuardNotice] = useState('')
  const p = db.settings
  const activeProvider: AiProvider = p.tutorProvider || defaultAiProvider

  function set(values: Partial<AppSettings>) {
    change(d => ({ ...d, settings: { ...d.settings, ...values } }))
  }
  const setGuarded = useCallback((next: boolean) => {
    guard(next)
    if (!next) setGuardNotice('')
  }, [])
  const noteBlocked = useCallback((reason: 'close' | 'tab') => {
    if (!hasCode.current) return
    setGuardNotice(
      reason === 'tab'
        ? 'Settings stayed on Backups. Confirm you saved the pairing code above before switching tabs.'
        : 'Settings stayed open. Confirm you saved the pairing code above before closing.',
    )
    const box = document.getElementById('saved-pairing')
    box?.scrollIntoView({ block: 'nearest' })
    box?.focus()
  }, [hasCode])
  useEffect(() => {
    const onBlocked = () => noteBlocked('close')
    window.addEventListener('moose:pairing-blocked', onBlocked)
    return () => window.removeEventListener('moose:pairing-blocked', onBlocked)
  }, [noteBlocked])
  function switchTo(t: typeof tab) {
    if (hasCode.current) {
      if (t !== tab) noteBlocked('tab')
      return
    }
    if (locked) return
    select(t)
    document.querySelector('dialog.drawer')?.scrollTo(0, 0)
  }
  const missingKeyNote = p.transcriptionProvider === 'deepgram' && !keys?.deepgram
    ? 'Add Deepgram key · recording locally'
    : !keys?.[activeProvider]
      ? `Add ${AI_PROVIDERS.find(a => a.id === activeProvider)?.name ?? 'AI'} key`
      : 'Manage device keys'

  return <Sheet title="Settings" drawer canClose={!guarded && !locked} onBlockedClose={() => noteBlocked('close')}>
    <div className="row tabs settings-tabs">
      <button aria-pressed={tab === 'general'} onClick={() => switchTo('general')}>Preferences</button>
      <button aria-pressed={tab === 'keys'} onClick={() => switchTo('keys')}>API keys</button>
      <button aria-pressed={tab === 'sync'} onClick={() => switchTo('sync')}>Backups</button>
    </div>
    {tab === 'general' ? <>
      <h3>Appearance</h3>
      <div className="theme-grid" role="group" aria-label="Color theme">
        {THEMES.map(theme => {
          const active = p.theme === theme.id
          return <button
            key={theme.id}
            type="button"
            className={'theme-card' + (active ? ' active' : '')}
            aria-pressed={active}
            onClick={() => set({ theme: theme.id })}
          >
            <span className="theme-swatches" aria-hidden="true">
              {theme.swatches.map((hex, i) => <span key={i} style={{ background: hex }} />)}
            </span>
            <span className="theme-card-copy">
              <span className="row between">
                <strong>{theme.name}</strong>
                {active && <Check className="accent" aria-hidden="true" />}
              </span>
              <span className="fine">{theme.tagline}</span>
            </span>
          </button>
        })}
      </div>
      <h3>Transcription</h3>
      <p className="fine">Applies to new recordings. Audio stays on this device unless you use Deepgram.</p>
      <div className="provider-list">{providers.map(item =>
        <Choice key={item.key} active={p.transcriptionProvider === item.key}
          onSelect={() => set({ transcriptionProvider: item.key })}>
          <span>{item.name}<span className="fine">{item.note}</span></span>
        </Choice>)}</div>
      <div className="form">
        <label>Default transcription language
          <select value={p.transcriptionLanguage || defaultLanguage} onChange={e => set({ transcriptionLanguage: e.target.value })}>
            {languages.map(([code, name]) => <option key={code} value={code}>{name} · {code}</option>)}
          </select>
        </label>
      </div>
      <button type="button" className="text-link" onClick={() => switchTo('keys')}><KeyRound />{missingKeyNote}</button>
      {caps.platform === 'android' && <>
        <h3>Back-tap markers</h3>
        <label className="auto-backup-card">
          <input
            type="checkbox"
            checked={p.backTapEnabled !== false}
            onChange={e => set({ backTapEnabled: e.target.checked })}
          />
          <span>
            <strong>Tap back of phone while recording</strong>
            <span className="fine">
              1 tap: ? Confused · 2 taps: * Key concept · 3 taps: ! Exam hint. Works face up or face down.
            </span>
          </span>
        </label>
        {p.backTapEnabled !== false && <>
          <label className="auto-backup-card">
            <input
              type="checkbox"
              checked={p.backTapHaptics !== false}
              onChange={e => set({ backTapHaptics: e.target.checked })}
            />
            <span>
              <strong>Light vibration feedback</strong>
              <span className="fine">
                1, 2, or 3 short low-amplitude pulses when a tap registers. Turn off on hard desks if audible.
              </span>
            </span>
          </label>
          <div className="form">
            <label>Tap sensitivity
              <select
                value={p.backTapSensitivity || 'medium'}
                onChange={e => set({ backTapSensitivity: e.target.value as BackTapSensitivity })}
              >
                <option value="low">Low · Firmer tap (fewer desk bumps)</option>
                <option value="medium">Medium · Balanced (default)</option>
                <option value="high">High · Lighter tap (thick cases)</option>
              </select>
            </label>
          </div>
        </>}
      </>}
      <ModelSettings set={set} />
    </> : tab === 'keys' ? <DeviceKeys /> : <DrivePanel guard={setGuarded} guardNotice={guardNotice} />}
  </Sheet>
}
