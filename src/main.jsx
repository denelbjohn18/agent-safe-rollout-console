import React, { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource/geist/latin-400.css'
import '@fontsource/geist/latin-500.css'
import '@fontsource/geist/latin-600.css'
import '@fontsource/geist-mono/latin-400.css'
import { reviewerApi } from './api.js'
import './styles.css'
import Landing from './Landing.jsx'
import { ApprovalsView, AuditView, Brand, Feedback, GuideNav, RolloutsView, stamp } from './Walkthrough.jsx'

const tabs = ['rollouts', 'approvals', 'audit']

function focusStage() {
  requestAnimationFrame(() => document.querySelector('[data-stage-heading]')?.focus())
}

function locationSelection() {
  const [tab, requestId] = window.location.hash.slice(1).split('/')
  return { tab: tabs.includes(tab) ? tab : 'rollouts', requestId: requestId && /^[A-Za-z0-9_-]{1,128}$/.test(requestId) ? requestId : null }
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
  const [notice, setNotice] = useState(null)
  const [resetConfirm, setResetConfirm] = useState(false)
  const workspaceRef = useRef(null)
  const busyRef = useRef(false)
  const readSequence = useRef(0)
  const readController = useRef(null)
  const mounted = useRef(true)
  const resultRef = useRef(null)
  const resetButtonRef = useRef(null)

  const navigate = useCallback((nextTab, requestId, { replace = false } = {}) => {
    setTab(nextTab)
    if (requestId !== undefined) setSelectedRequestId(requestId)
    const hash = `#${nextTab}${nextTab === 'approvals' && requestId ? `/${requestId}` : ''}`
    if (window.location.hash !== hash) window.history[replace ? 'replaceState' : 'pushState'](null, '', hash)
    focusStage()
  }, [])

  useEffect(() => {
    function updateLocation() {
      const next = locationSelection()
      setTab(next.tab)
      setSelectedRequestId(next.requestId)
      focusStage()
    }
    window.addEventListener('hashchange', updateLocation)
    return () => window.removeEventListener('hashchange', updateLocation)
  }, [])

  const acceptWorkspace = useCallback((next, fresh = false) => {
    if (!next || !['rollouts', 'observations', 'pauseRequests', 'auditEvents'].every((field) => Array.isArray(next[field]))) {
      throw new Error('Invalid workspace response')
    }
    if (fresh || (workspaceRef.current && workspaceRef.current._id !== next._id)) {
      setSelectedRequestId(null)
      setDemoResults([])
      setNotice(null)
      setResetConfirm(false)
      navigate('rollouts', null, { replace: true })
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
        setRefreshError('Refresh failed. The last confirmed data is still shown. Refresh to reconnect before taking another action.')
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

  useEffect(() => {
    if (!notice?.focus) return
    const frame = requestAnimationFrame(() => resultRef.current?.focus({ preventScroll: true }))
    return () => cancelAnimationFrame(frame)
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

  async function signIn(event) {
    event.preventDefault()
    if (!beginAction('signin')) return
    setSignInError('')
    try {
      const body = await reviewerApi('/sign-in', { method: 'POST', body: { accessCode } })
      acceptWorkspace(body.workspace, true)
      setAccessCode('')
      setAuthMessage('')
    } catch (error) {
      setSignInError(error.status === 401 ? 'That access code was not accepted.' : error.status === 429
        ? 'Too many sign-in attempts. Please try again later.' : error.status === 403
          ? 'Sign-in is unavailable from this address. Open the configured app address.'
          : 'Sign-in could not be completed. Please try again.')
    } finally {
      busyRef.current = false
      setBusy('')
    }
  }

  async function mutate(name, path, input, successMessage, { requestId, onSuccess, focus = false } = {}) {
    if (needsReconcile || !beginAction(name)) return
    let message = successMessage
    let tone = 'success'
    let showCurrent = false
    let uncertain = false
    try {
      const body = await reviewerApi(path, { method: 'POST', body: input })
      if (body.workspace) acceptWorkspace(body.workspace, true)
      else mergeConfirmed(body)
      onSuccess?.(body)
    } catch (error) {
      if (error.body?.results) { setDemoResults(error.body.results); mergeConfirmed(error.body) }
      tone = 'error'
      if (error.status === 401) {
        signedOut()
        setAuthMessage('Your session ended. Sign in to start a fresh run.')
      } else if (error.status === 409 && error.body?.error === 'Already applied') {
        message = 'Already applied. The retry was refused; Checkout remains paused at 10%.'
        tone = 'info'
      } else if (error.status === 409) {
        message = error.body?.error === 'Approval expired'
          ? 'This approval expired. Return to Checkout and run the agent to request a new pause.'
          : 'The request or rollout changed. Review the current state before trying again.'
        showCurrent = true
      } else if (error.status === 403) {
        message = 'This action was refused. Refresh and check that you are using the configured app address.'
      } else {
        message = 'The action could not be confirmed.'
        uncertain = true
        setNeedsReconcile(true)
      }
    }
    const reconciled = workspaceRef.current ? await refresh({ allowBusy: true }) : null
    if (reconciled && uncertain) message = 'The action’s response was interrupted. The current workspace is now refreshed; review its state before retrying.'
    if (!reconciled && workspaceRef.current) {
      message += ' Refresh before taking another action.'
      setNeedsReconcile(true)
    }
    busyRef.current = false
    setBusy('')
    if (workspaceRef.current) setNotice({ scope: name === 'demo' ? 'demo' : name === 'reset' ? 'reset' : 'request',
      requestId, message, tone, showCurrent, focus, sequence: Date.now() })
  }

  function runDemo() {
    mutate('demo', '/demo/run', {}, 'Pause request saved.', {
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
      decision === 'approve' ? 'Approved · waiting for agent. Checkout is still rolling at 10%.' : 'Request rejected. Checkout continues at its current traffic share.',
      { requestId: request.id, focus: true })
  }

  function apply(request, retry = false) {
    mutate(retry ? 'retry' : 'apply', '/demo/apply', { requestId: request.id }, 'Applied. Checkout is paused at 10%.',
      { requestId: request.id, focus: true })
  }

  const currentRollout = () => navigate('rollouts')
  const disabled = Boolean(busy) || needsReconcile
  const refreshButton = <button className="btn btn-quiet" disabled={Boolean(busy) || refreshing} onClick={() => refresh()}>
    {refreshing ? 'Refreshing…' : 'Refresh'}
  </button>

  if (auth !== 'ready') return <Landing checking={auth === 'checking' || refreshing} unavailable={auth === 'unavailable'} onReconnect={() => refresh()}
    accessCode={accessCode} onAccessCodeChange={setAccessCode}
    onSubmit={signIn} busy={busy} signInError={signInError} authMessage={authMessage} />

  const shownRequest = workspace.pauseRequests.find((item) => item.id === selectedRequestId) ?? workspace.pauseRequests.at(-1)
  return <div className="console-shell">
    <a className="skip-link" href="#walkthrough" onClick={(event) => { event.preventDefault(); focusStage() }}>Skip to demo</a>
    <header className="console-header">
      <div className="console-header-inner">
        <Brand />
        <button className="btn btn-quiet" ref={resetButtonRef} disabled={disabled}
          aria-expanded={resetConfirm} onClick={() => setResetConfirm(!resetConfirm)}>Reset demo</button>
      </div>
    </header>
    <div className="guide-shell">
      <GuideNav tab={tab} requestStatus={shownRequest?.status} requestId={shownRequest?.id} onNavigate={navigate} busy={Boolean(busy)} />
      {resetConfirm && <section className="reset-confirm" aria-label="Reset confirmation">
        <div><h2>Start a fresh demo run?</h2><p>Reset creates a new workspace for your session.</p></div>
        <div className="reset-actions">
          <button className="btn btn-quiet" disabled={Boolean(busy)} onClick={() => { setResetConfirm(false); resetButtonRef.current?.focus() }}>Cancel</button>
          <button className="btn btn-secondary" disabled={disabled} onClick={() => mutate('reset', '/reset', {}, 'Fresh workspace ready. Checkout is rolling at 10%.', { onSuccess: () => setResetConfirm(false) })}>{busy === 'reset' ? 'Resetting…' : 'Confirm reset'}</button>
        </div>
      </section>}
      {refreshError && <div className="notice connection-notice" data-tone="error" role="alert"><p>{refreshError}</p>{refreshButton}</div>}
      <main id="walkthrough" className="guide-content">
        {tab === 'rollouts' && <RolloutsView workspace={workspace} onReview={(id) => navigate('approvals', id)} onRun={runDemo}
          disabled={disabled} busy={busy} results={demoResults} notice={notice?.scope === 'demo' ? notice : null} resultRef={resultRef} />}
        {tab === 'approvals' && <ApprovalsView workspace={workspace} selectedId={shownRequest?.id} onSelect={(id) => navigate('approvals', id)}
          onDecision={decide} onApply={apply} onAudit={() => navigate('audit')} onCurrentRollout={currentRollout}
          disabled={disabled} busy={busy} notice={notice?.scope === 'request' ? notice : null} resultRef={resultRef} />}
        {tab === 'audit' && <AuditView workspace={workspace} onCurrentRollout={currentRollout} />}
      </main>
      <footer className="guide-footer">
        {notice?.scope === 'reset' && <Feedback notice={notice} />}
        <div><span>Last updated <time dateTime={updatedAt?.toISOString()}>{stamp(updatedAt)}</time></span>{!refreshError && refreshButton}</div>
      </footer>
    </div>
  </div>
}

createRoot(document.getElementById('root')).render(<App />)
