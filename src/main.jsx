import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource/geist/latin-400.css'
import '@fontsource/geist/latin-500.css'
import '@fontsource/geist/latin-600.css'
import '@fontsource/geist-mono/latin-400.css'
import { reviewerApi } from './api.js'
import { AGENT_LOADING_DURATION } from './AgentMascot.jsx'
import './styles.css'
import Brand from './Brand.jsx'
import Landing from './Landing.jsx'
import { ApprovalsView, AuditView, GuideNav, RolloutsView } from './Walkthrough.jsx'
import { DEFAULT_CHECKOUT_SAMPLE } from '../shared/checkout-simulation.js'

const tabs = ['rollouts', 'approvals', 'audit']

function focusStage() {
  requestAnimationFrame(() => document.querySelector('[data-stage-heading]')?.focus())
}

function locationSelection() {
  const [tab, requestId] = window.location.hash.slice(1).split('/')
  return {
    tab: tab ? (tabs.includes(tab) ? tab : 'rollouts') : 'home',
    requestId: requestId && /^[A-Za-z0-9_-]{1,128}$/.test(requestId) ? requestId : null,
  }
}

function App() {
  const initialSelection = useRef(locationSelection()).current
  const [auth, setAuth] = useState('checking')
  const [workspace, setWorkspace] = useState(null)
  const [tab, setTab] = useState(initialSelection.tab)
  const [selectedRequestId, setSelectedRequestId] = useState(initialSelection.requestId)
  const [accessCode, setAccessCode] = useState('')
  const [signInError, setSignInError] = useState('')
  const [authMessage, setAuthMessage] = useState('')
  const [busy, setBusy] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const [refreshError, setRefreshError] = useState('')
  const [needsReconcile, setNeedsReconcile] = useState(false)
  const [updatedAt, setUpdatedAt] = useState(null)
  const [demoResults, setDemoResults] = useState([])
  const [demoWorkspace, setDemoWorkspace] = useState(null)
  const [sample, setSample] = useState(DEFAULT_CHECKOUT_SAMPLE)
  const [notice, setNotice] = useState(null)
  const [resetConfirm, setResetConfirm] = useState(false)
  const workspaceRef = useRef(null)
  const demoDestination = useRef(window.history.state?.demoDestination ?? null)
  const busyRef = useRef(false)
  const readSequence = useRef(0)
  const readController = useRef(null)
  const mounted = useRef(true)
  const resultRef = useRef(null)
  const resetButtonRef = useRef(null)
  const visibleWorkspace = demoWorkspace ?? workspace
  const shownRequest = visibleWorkspace?.pauseRequests.find((item) => item.id === selectedRequestId) ?? visibleWorkspace?.pauseRequests.at(-1)
  const workspaceId = workspace?._id
  const shownRequestId = shownRequest?.id

  const navigate = useCallback((nextTab, requestId, { replace = false } = {}) => {
    const goingHome = nextTab === 'home'
    setTab(nextTab)
    if (requestId !== undefined) setSelectedRequestId(requestId)
    if (goingHome) setResetConfirm(false)
    const hash = goingHome ? '' : `#${nextTab}${nextTab === 'approvals' && requestId ? `/${requestId}` : ''}`
    if (window.location.hash !== hash) {
      const url = hash || window.location.pathname + window.location.search
      const state = goingHome ? { demoDestination: demoDestination.current } : null
      window.history[replace ? 'replaceState' : 'pushState'](state, '', url)
    }
    focusStage()
  }, [])

  useEffect(() => {
    function updateLocation() {
      const next = locationSelection()
      setTab(next.tab)
      setSelectedRequestId(next.requestId)
      if (next.tab === 'home') setResetConfirm(false)
      focusStage()
    }
    window.addEventListener('hashchange', updateLocation)
    return () => window.removeEventListener('hashchange', updateLocation)
  }, [])

  useLayoutEffect(() => {
    if (auth === 'ready' && tab !== 'home') {
      const requestId = tab === 'approvals' ? shownRequestId ?? null : undefined
      demoDestination.current = { workspaceId, tab, requestId }
    }
  }, [auth, tab, workspaceId, shownRequestId])

  const acceptWorkspace = useCallback((next, { fresh = false, enterDemo = false } = {}) => {
    if (!next || !['rollouts', 'observations', 'pauseRequests', 'auditEvents'].every((field) => Array.isArray(next[field]))) {
      throw new Error('Invalid workspace response')
    }
    if (fresh || (workspaceRef.current && workspaceRef.current._id !== next._id)) {
      demoDestination.current = null
      setSelectedRequestId(null)
      setDemoResults([])
      setSample(DEFAULT_CHECKOUT_SAMPLE)
      setNotice(null)
      setResetConfirm(false)
      const atHome = locationSelection().tab === 'home'
      if (enterDemo || !atHome) navigate('rollouts', null, { replace: !atHome })
    }
    workspaceRef.current = next
    setWorkspace(next)
    setAuth('ready')
    setUpdatedAt(new Date())
    setRefreshError('')
    setNeedsReconcile(false)
  }, [navigate])

  const signedOut = useCallback(() => {
    workspaceRef.current = null
    demoDestination.current = null
    setWorkspace(null)
    setAuth('signed-out')
    setSelectedRequestId(null)
    setDemoResults([])
    setNotice(null)
    setResetConfirm(false)
    setRefreshError('')
  }, [])

  const refresh = useCallback(async ({ allowBusy = false } = {}) => {
    if (busyRef.current && !allowBusy) return null
    const sequence = ++readSequence.current
    readController.current?.abort()
    const controller = new AbortController()
    readController.current = controller
    setRefreshing(true)
    try {
      const body = await reviewerApi('/workspace', { signal: controller.signal })
      if (!mounted.current || sequence !== readSequence.current) return null
      acceptWorkspace(body.workspace)
      return body.workspace
    } catch (error) {
      if (!mounted.current || sequence !== readSequence.current || controller.signal.aborted) return null
      if (error.status === 401) {
        if (workspaceRef.current) setAuthMessage('Your session ended. Sign in to start a fresh run.')
        signedOut()
      } else {
        setRefreshError('We couldn’t refresh the demo. You’re seeing the last saved information. Refresh before making another change.')
        setNeedsReconcile(true)
        if (!workspaceRef.current) setAuth('unavailable')
      }
      return null
    } finally {
      if (mounted.current && sequence === readSequence.current) setRefreshing(false)
    }
  }, [acceptWorkspace, signedOut])

  useEffect(() => {
    mounted.current = true
    refresh()
    return () => { mounted.current = false; ++readSequence.current; readController.current?.abort() }
  }, [refresh])

  useEffect(() => {
    if (auth !== 'ready') return
    const onVisible = () => { if (document.visibilityState === 'visible') refresh() }
    const interval = window.setInterval(onVisible, 15000)
    document.addEventListener('visibilitychange', onVisible)
    return () => { clearInterval(interval); document.removeEventListener('visibilitychange', onVisible) }
  }, [auth, refresh])

  useLayoutEffect(() => {
    if (notice?.focus) resultRef.current?.focus({ preventScroll: true })
  }, [notice])

  function beginAction(name) {
    if (busyRef.current) return false
    busyRef.current = true
    setBusy(name)
    ++readSequence.current
    readController.current?.abort()
    setRefreshing(false)
    setNotice(null)
    return true
  }

  function mergeConfirmed(body) {
    if (!workspaceRef.current) return
    let next = workspaceRef.current
    for (const item of [body, ...(body.results ?? []).filter((result) => result.status === 200).map((result) => result.body)]) {
      for (const [key, field] of [['rollout', 'rollouts'], ['observation', 'observations'], ['pauseRequest', 'pauseRequests']]) {
        if (item[key]) {
          const record = item[key]
          next = { ...next, [field]: next[field].some((old) => old.id === record.id)
            ? next[field].map((old) => old.id === record.id ? record : old) : [...next[field], record] }
        }
      }
    }
    workspaceRef.current = next
    setWorkspace(next)
  }

  function trafficFor(requestId) {
    const current = workspaceRef.current
    return current.pauseRequests.find((request) => request.id === requestId)?.trafficPercent
      ?? current.rollouts.find((rollout) => rollout.service === 'Checkout').trafficPercent
  }

  async function signIn(event) {
    event.preventDefault()
    if (!beginAction('signin')) return
    setSignInError('')
    try {
      const body = await reviewerApi('/sign-in', { method: 'POST', body: { accessCode } })
      acceptWorkspace(body.workspace, { fresh: true, enterDemo: true })
      setAccessCode('')
      setAuthMessage('')
    } catch (error) {
      setSignInError(error.status === 401 ? 'That access code was not accepted.' : error.status === 429
        ? 'Too many sign-in attempts. Please try again later.' : error.status === 403
          ? 'Sign-in is unavailable from this address. Open the demo from its original link.'
          : 'Sign-in could not be completed. Please try again.')
    } finally {
      busyRef.current = false
      setBusy('')
    }
  }

  async function mutate(name, path, input, successMessage, { requestId, onSuccess, focus = false } = {}) {
    if (needsReconcile || !beginAction(name)) return
    const runningDemo = name === 'demo'
    const demoStartedAt = runningDemo ? performance.now() : 0
    if (runningDemo) setDemoWorkspace(workspaceRef.current)
    let message = successMessage
    let tone = 'success'
    let showCurrent = false
    let uncertain = false
    try {
      const body = await reviewerApi(path, { method: 'POST', body: input })
      if (body.workspace) acceptWorkspace(body.workspace, { fresh: true })
      else mergeConfirmed(body)
      onSuccess?.(body)
    } catch (error) {
      if (error.body?.results) { setDemoResults(error.body.results); mergeConfirmed(error.body) }
      tone = 'error'
      if (error.status === 401) {
        signedOut()
        setAuthMessage('Your session ended. Sign in to start a fresh run.')
      } else if (error.status === 409 && error.body?.error === 'Already applied') {
        message = `This approval was already used. Checkout is still paused at ${trafficFor(requestId)}%.`
        tone = 'info'
      } else if (error.status === 409) {
        message = error.body?.error === 'Approval expired'
          ? 'This approval expired. Go to Checkout and run the agent to ask for a new pause.'
          : 'The request or update changed. Check the current state before trying again.'
        showCurrent = true
      } else if (error.status === 403) {
        message = 'This action is unavailable from this address. Open the demo from its original link and try again.'
      } else {
        message = 'We couldn’t confirm that action.'
        uncertain = true
        setNeedsReconcile(true)
      }
    }
    const reconciled = workspaceRef.current ? await refresh({ allowBusy: true }) : null
    if (reconciled && uncertain) message = 'The response was interrupted. The demo is up to date. Check what happened before trying again.'
    if (!reconciled && workspaceRef.current) {
      message += ' Refresh before making another change.'
      setNeedsReconcile(true)
    }
    if (runningDemo && tone === 'success' && reconciled && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const remaining = AGENT_LOADING_DURATION - (performance.now() - demoStartedAt)
      if (remaining > 0) await new Promise((resolve) => window.setTimeout(resolve, remaining))
    }
    busyRef.current = false
    if (!mounted.current) return
    if (runningDemo) setDemoWorkspace(null)
    setBusy('')
    if (workspaceRef.current) setNotice({ scope: name === 'demo' ? 'demo' : name === 'reset' ? 'reset' : 'request',
      requestId, message, tone, showCurrent, focus, sequence: Date.now() })
  }

  function runDemo(trafficPercent) {
    mutate('demo', '/demo/run', { ...sample, trafficPercent }, 'The agent saved the sample.', {
      focus: true,
      onSuccess: (body) => {
        setDemoResults(body.results)
        const request = body.results.at(-1)?.body.pauseRequest
        if (request) setSelectedRequestId(request.id)
      },
    })
  }

  function decide(request, decision) {
    mutate(decision, `/requests/${encodeURIComponent(request.id)}/decision`, { decision, rolloutRevision: request.rolloutRevision },
      decision === 'approve' ? 'You approved the pause. The update is still in progress.' : 'You declined the request. The update will continue.',
      { requestId: request.id, focus: true })
  }

  function apply(request, retry = false) {
    mutate(retry ? 'retry' : 'apply', '/demo/apply', { requestId: request.id }, `The agent paused the update. The new version still serves ${trafficFor(request.id)}% of requests.`,
      { requestId: request.id, focus: true })
  }

  function continueDemo() {
    const destination = demoDestination.current
    const current = workspaceRef.current
    if (destination && current?._id === destination.workspaceId && tabs.includes(destination.tab)
      && (!destination.requestId || current.pauseRequests.some((item) => item.id === destination.requestId))) {
      navigate(destination.tab, destination.requestId)
    } else {
      navigate('rollouts', null)
    }
  }

  const goHome = () => navigate('home')
  const currentRollout = () => navigate('rollouts')
  const disabled = Boolean(busy) || needsReconcile
  const refreshButton = <button className="btn btn-quiet" disabled={Boolean(busy) || refreshing} onClick={() => refresh()}>
    {refreshing ? 'Refreshing…' : 'Refresh'}
  </button>

  if (tab === 'home' || auth !== 'ready') return <Landing signedIn={auth === 'ready'} onContinue={continueDemo} onHome={goHome}
    checking={auth === 'checking' || (auth !== 'ready' && refreshing)} unavailable={auth === 'unavailable'} onReconnect={() => refresh()}
    accessCode={accessCode} onAccessCodeChange={setAccessCode}
    onSubmit={signIn} busy={busy} signInError={signInError} authMessage={authMessage} />

  const footer = { updatedAt, refreshButton: !refreshError && refreshButton, notice: notice?.scope === 'reset' ? notice : null }
  return <div className="console-shell">
    <a className="skip-link" href="#walkthrough" onClick={(event) => { event.preventDefault(); focusStage() }}>Skip to demo</a>
    <header className="console-header">
      <div className="console-header-inner">
        <Brand className="console-brand" onHome={goHome} />
        <button className="btn btn-quiet" ref={resetButtonRef} disabled={disabled}
          aria-expanded={resetConfirm} onClick={() => setResetConfirm(!resetConfirm)}>Reset demo</button>
      </div>
    </header>
    <div className="guide-shell">
      <GuideNav tab={tab} requestStatus={shownRequest?.status} requestId={shownRequest?.id} onNavigate={navigate} busy={Boolean(busy)} />
      {resetConfirm && <section className="reset-confirm" aria-label="Reset confirmation">
        <div><h2>Start a fresh demo?</h2><p>This starts over with the new version serving 10% of Checkout requests.</p></div>
        <div className="reset-actions">
          <button className="btn btn-quiet" disabled={Boolean(busy)} onClick={() => { setResetConfirm(false); resetButtonRef.current?.focus() }}>Cancel</button>
          <button className="btn btn-secondary" disabled={disabled} onClick={() => mutate('reset', '/reset', {}, 'New demo ready. The new version is serving 10% of requests.', { onSuccess: () => setResetConfirm(false) })}>{busy === 'reset' ? 'Resetting…' : 'Confirm reset'}</button>
        </div>
      </section>}
      {refreshError && <div className="notice connection-notice" data-tone="error" role="alert"><p>{refreshError}</p>{refreshButton}</div>}
      <main id="walkthrough" className="guide-content">
        {tab === 'rollouts' && <RolloutsView workspace={visibleWorkspace} sample={sample} onSampleChange={setSample}
          onReview={(id) => navigate('approvals', id)} onRun={runDemo}
          disabled={disabled} busy={busy} results={demoResults} notice={notice?.scope === 'demo' ? notice : null} resultRef={resultRef} footer={footer} />}
        {tab === 'approvals' && <ApprovalsView workspace={visibleWorkspace} selectedId={shownRequest?.id} onSelect={(id) => navigate('approvals', id)}
          onDecision={decide} onApply={apply} onAudit={() => navigate('audit')} onCurrentRollout={currentRollout}
          disabled={disabled} busy={busy} notice={notice?.scope === 'request' ? notice : null} resultRef={resultRef} footer={footer} />}
        {tab === 'audit' && <AuditView workspace={visibleWorkspace} onCurrentRollout={currentRollout} footer={footer} />}
      </main>
    </div>
  </div>
}

createRoot(document.getElementById('root')).render(<App />)
