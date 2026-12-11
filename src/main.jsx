import React, { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource/inter/latin-400.css'
import '@fontsource/inter/latin-500.css'
import '@fontsource/inter/latin-600.css'
import { reviewerApi } from './api.js'
import './styles.css'

const tabs = ['rollouts', 'approvals', 'audit']
const tabNames = { rollouts: 'Rollouts', approvals: 'Approvals', audit: 'Audit Log' }
const requestLabels = { pending: 'Pending', approved: 'Approved · waiting for agent', applied: 'Applied', rejected: 'Rejected' }
const tones = { pending: 'amber', approved: 'iris', applied: 'sage', rejected: 'coral', rolling: 'amber', paused: 'sage' }
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })
const stamp = (value) => value && Number.isFinite(new Date(value).getTime()) ? timeFormat.format(new Date(value)) : '—'
const rolloutLabel = (state) => state === 'paused' ? 'Paused' : state === 'rolling' ? 'Rolling out' : state

function locationSelection() {
  const [tab, requestId] = window.location.hash.slice(1).split('/')
  return { tab: tabs.includes(tab) ? tab : 'rollouts', requestId: requestId && /^[A-Za-z0-9_-]{1,128}$/.test(requestId) ? requestId : null }
}

function Badge({ tone = 'neutral', children }) {
  return <span className={`status-badge tone-${tone}`}>{children}</span>
}

function Feedback({ notice, resultRef, onCurrentRollout }) {
  if (!notice) return null
  return <div className={`notice notice-${notice.tone}`} role="status" tabIndex={-1} ref={resultRef}>
    <p>{notice.message}</p>
    {notice.showCurrent && <button className="btn btn-ghost" onClick={onCurrentRollout}>View current rollout</button>}
  </div>
}

function Evidence({ evidence, note }) {
  return <section className="section" aria-label="Error rate evidence">
    <div className="section-header"><h2>Error rate comparison</h2><span className="muted">{evidence.metrics.windowMinutes}-minute fixture</span></div>
    <div className="metric-comparison">
      <div className="metric"><span className="metric-label">Candidate <span className="mono">{evidence.candidateVersion}</span></span>
        <strong className="metric-value tone-coral">{evidence.metrics.candidateErrorRate}<span>%</span></strong><span className="metric-note">Candidate error rate</span></div>
      <div className="metric"><span className="metric-label">Stable <span className="mono">{evidence.stableVersion}</span></span>
        <strong className="metric-value">{evidence.metrics.stableErrorRate}<span>%</span></strong><span className="metric-note">Stable error rate</span></div>
    </div>
    {note ? <p className="evidence-note">{note}</p> : <p className="muted">Seeded telemetry for this rollout. CI results are recorded separately.</p>}
  </section>
}

function RolloutsView({ workspace, selectedId, onSelect, onReview, onRun, disabled, busy, results, notice, resultRef }) {
  const rollout = workspace.rollouts.find((item) => item.id === selectedId) ?? workspace.rollouts[0]
  const latest = workspace.pauseRequests.filter((item) => item.rolloutId === rollout.id).at(-1)
  const recordedSteps = workspace.auditEvents.filter((event) => event.actor === 'demo-agent'
    && ['get_rollout', 'add_observation', 'request_pause'].includes(event.tool)).slice(-4)
  const stepTitles = ['Billing scope check', 'Read Checkout rollout', 'Save error observation', 'Request pause']
  const steps = results.length ? results.map((result, index) => ({
    title: stepTitles[index], outcome: result.status === 403 && index === 0 ? 'Denied'
      : result.status === 200 ? ['Allowed', 'Allowed', 'Observed', 'Requested'][index] : 'Stopped', reason: result.body.error,
  })) : recordedSteps.map((event) => ({ title: event.tool === 'get_rollout' ? `${event.target.service} scope check`
    : event.tool === 'add_observation' ? 'Save error observation' : 'Request pause', outcome: event.outcome }))
  return <div className="split-view">
    <aside className="item-list" aria-label="Services">
      <div className="split-heading"><span className="eyebrow">Services</span><span className="muted">{workspace.rollouts.length}</span></div>
      {workspace.rollouts.map((item) => <button key={item.id} className={`list-item ${rollout.id === item.id ? 'is-selected' : ''}`}
        aria-pressed={rollout.id === item.id} onClick={() => onSelect(item.id)}>
        <span className="list-item-title">{item.service}<span className={`status-dot tone-${tones[item.state] ?? 'neutral'}`} aria-hidden="true" /></span>
        <span className="list-item-meta"><span className="mono">{item.candidateVersion}</span><span>{item.trafficPercent}% traffic</span></span><span className="muted">{rolloutLabel(item.state)}</span>
      </button>)}
      <p className="footer-note">Demo agent scope<br /><strong>Checkout only</strong></p>
    </aside>
    <section className="detail-pane" aria-label={`${rollout.service} rollout`}>
      <header className="detail-header"><div><p className="eyebrow">Selected rollout</p><h1>{rollout.service}</h1><p className="mono muted">{rollout.id}</p></div>
        <div className="rollout-summary-actions"><div className="metadata"><Badge tone={tones[rollout.state]}>{rolloutLabel(rollout.state)}</Badge><strong>{rollout.trafficPercent}% traffic</strong></div>
          {rollout.service === 'Checkout' && <button className="btn btn-primary" disabled={disabled || rollout.state !== 'rolling'} onClick={onRun}>{busy === 'demo' ? 'Running agent…' : 'Run demo agent'}</button>}
        </div></header>
      <dl className="key-value-grid">
        <div><dt>Candidate</dt><dd className="mono">{rollout.candidateVersion}</dd></div><div><dt>Stable</dt><dd className="mono">{rollout.stableVersion}</dd></div>
        <div><dt>CI result</dt><dd><Badge tone={rollout.ci.verdict === 'passed' ? 'sage' : 'coral'}>CI {rollout.ci.verdict === 'passed' ? 'Passed' : 'Failed'}</Badge></dd></div>
        <div><dt>CI checked</dt><dd><time dateTime={rollout.ci.checkedAt}>{stamp(rollout.ci.checkedAt)}</time></dd></div>
      </dl>
      <Evidence evidence={rollout} />
      {latest && <section className="request-summary" aria-label="Latest pause request"><div><p className="eyebrow">Latest pause request</p>
        <Badge tone={tones[latest.status]}>{requestLabels[latest.status]}</Badge><p className="mono muted">{latest.id}</p></div>
        <button className="btn btn-secondary" onClick={() => onReview(latest.id)}>Review pause request <span aria-hidden="true">↗</span></button></section>}
      {rollout.service === 'Checkout' ? <section className="section" aria-label="Demo agent">
        <div className="section-header"><div><h2>Scoped demo agent</h2><p className="muted">Checks access, reads Checkout, saves evidence, and requests a pause.</p></div></div>
        {steps.length > 0 && <ol className="agent-results" aria-label="Demo agent outcomes">{steps.map((step, index) => <li className="agent-result" key={`${index}-${step.title}`}>
          <span className="result-icon" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span><span>{step.title}</span>
          <Badge tone={step.outcome === 'Denied' ? 'coral' : step.outcome === 'Stopped' ? 'amber' : 'sage'}>{step.outcome}</Badge>
          {step.reason && step.outcome === 'Stopped' && <span className="muted">{step.reason}</span>}
        </li>)}</ol>}
        {rollout.state !== 'rolling' && <p className="muted">This rollout is paused. Reset the demo for a fresh run.</p>}
        {busy === 'demo' && <p className="muted">The four outcomes will appear when the run finishes.</p>}
        <Feedback notice={notice} resultRef={resultRef} />
      </section> : <section className="section"><h2>Outside agent scope</h2><p className="muted">You can inspect Billing as the reviewer. The demo agent is restricted to Checkout.</p></section>}
    </section>
  </div>
}

function ApprovalsView({ workspace, selectedId, onSelect, onDecision, onApply, onAudit, onCurrentRollout, disabled, busy, notice, resultRef }) {
  const requests = [...workspace.pauseRequests].reverse()
  const selected = requests.find((item) => item.id === selectedId) ?? requests[0]
  const rollout = selected && workspace.rollouts.find((item) => item.id === selected.rolloutId)
  const observation = selected && workspace.observations.find((item) => item.id === selected.observationId)
  const pending = requests.filter((item) => item.status === 'pending').length
  return <div className="split-view">
    <aside className="item-list" aria-label="Pause requests"><div className="split-heading"><span className="eyebrow">Requests</span><span className="muted">{pending} pending</span></div>
      {pending === 0 && <p className="muted">No pending requests</p>}
      {requests.map((item) => <button className={`list-item ${selected?.id === item.id ? 'is-selected' : ''}`} key={item.id} aria-pressed={selected?.id === item.id} onClick={() => onSelect(item.id)}>
        <span className="list-item-title">Pause Checkout <Badge tone={tones[item.status]}>{item.status === 'approved' ? 'Approved' : requestLabels[item.status]}</Badge></span>
        <span className="list-item-meta"><span className="mono">{item.rolloutId}</span><time dateTime={item.createdAt}>{stamp(item.createdAt)}</time></span><span className="mono muted">{item.id.slice(0, 8)}</span>
      </button>)}
    </aside>
    {selected && rollout ? <section className="detail-pane" aria-label="Pause request details">
      <header className="detail-header"><div><p className="eyebrow">Human review</p><h1>Pause Checkout</h1><p className="mono muted">{selected.id}</p></div><Badge tone={tones[selected.status]}>{requestLabels[selected.status]}</Badge></header>
      <dl className="key-value-grid"><div><dt>Requested by</dt><dd className="mono">{selected.agentId}</dd></div><div><dt>Exact rollout</dt><dd className="mono">{selected.rolloutId}</dd></div>
        <div><dt>Observed revision</dt><dd className="mono">{selected.rolloutRevision}</dd></div><div><dt>Current rollout</dt><dd><Badge tone={tones[rollout.state]}>{rolloutLabel(rollout.state)} · {rollout.trafficPercent}%</Badge></dd></div></dl>
      {observation ? <Evidence evidence={observation.evidence} note={observation.note} /> : <div className="notice notice-error">The attached observation is unavailable. Refresh before deciding.</div>}
      <section className="section" aria-label="Change preview"><h2>{selected.status === 'applied' ? 'Applied change' : 'Proposed change'}</h2>
        <div className="change-preview"><div className="preview-state"><span className="eyebrow">From</span><strong>Rolling out at {observation?.evidence.trafficPercent ?? rollout.trafficPercent}%</strong></div>
          <span className="preview-arrow" aria-hidden="true">→</span><div className="preview-state"><span className="eyebrow">To</span><strong>Paused at {observation?.evidence.trafficPercent ?? rollout.trafficPercent}%</strong></div></div>
        <p className="muted">Traffic stays fixed. Approval gives this agent permission to apply this exact pause once.</p>
      </section>
      <section className="section" aria-label="Request actions"><div className="metadata">
        <span>Requested <time dateTime={selected.createdAt}>{stamp(selected.createdAt)}</time></span>
        {selected.decidedAt && <span>{selected.status === 'rejected' ? 'Rejected' : 'Approved'} <time dateTime={selected.decidedAt}>{stamp(selected.decidedAt)}</time></span>}
        {selected.appliedAt && <span>Applied <time dateTime={selected.appliedAt}>{stamp(selected.appliedAt)}</time></span>}
      </div>
        {selected.status === 'approved' && <p className="muted">Approval expires at {stamp(selected.grant?.expiresAt)}. The rollout stays active until the agent applies it.</p>}
        {selected.status === 'rejected' && <p className="muted">You denied this request. The rollout has not been paused by this decision.</p>}
        <div className="action-bar">
          {selected.status === 'pending' && <><button className="btn btn-primary" disabled={disabled || !observation} onClick={() => onDecision(selected, 'approve')}>{busy === 'approve' ? 'Saving…' : 'Approve pause'}</button>
            <button className="btn btn-secondary" disabled={disabled} onClick={() => onDecision(selected, 'reject')}>{busy === 'reject' ? 'Saving…' : 'Deny'}</button></>}
          {selected.status === 'approved' && <button className="btn btn-primary" disabled={disabled} onClick={() => onApply(selected)}>{busy === 'apply' ? 'Applying…' : 'Run agent apply'}</button>}
          {['applied', 'rejected'].includes(selected.status) && <button className="btn btn-primary" onClick={onAudit}>View audit log</button>}
          {selected.status === 'applied' && <button className="btn btn-secondary" disabled={disabled} onClick={() => onApply(selected, true)}>{busy === 'retry' ? 'Checking retry…' : 'Retry agent apply'}</button>}
        </div>
        <Feedback notice={notice?.requestId === selected.id ? notice : null} resultRef={resultRef} onCurrentRollout={onCurrentRollout} />
      </section>
    </section> : <section className="detail-pane empty-state"><span className="eyebrow">Approvals</span><h1>No pause requests yet</h1><p>Run the demo agent from Checkout to attach evidence and request a pause.</p><button className="btn btn-primary" onClick={onCurrentRollout}>View Checkout rollout</button></section>}
  </div>
}

function eventTitle(event) {
  const service = event.target.service
  if (event.outcome === 'Requested') return `Agent requested a pause for ${service}`
  if (event.outcome === 'Approved') return `Reviewer approved the pause for ${service}`
  if (event.outcome === 'Applied') return `Agent applied the pause to ${service}`
  if (event.outcome === 'Rejected') return `Reviewer rejected the pause for ${service}`
  if (event.outcome === 'Already applied') return `Agent retry refused for ${service}`
  if (event.outcome === 'Observed') return `Agent saved error evidence for ${service}`
  if (event.outcome === 'Allowed') return `Agent read the ${service} rollout`
  return `${event.actor.startsWith('reviewer-') ? 'Reviewer action' : 'Agent action'} denied for ${service}`
}

function AuditView({ workspace }) {
  return <section className="detail-pane" aria-label="Audit log"><header className="detail-header"><div><p className="eyebrow">Persisted history</p><h1>Audit Log</h1><p className="muted">Separate decisions. Separate outcomes. Newest first.</p></div><Badge>{workspace.auditEvents.length} events</Badge></header>
    {workspace.auditEvents.length === 0 ? <div className="empty-state"><h2>No events yet</h2><p>Run the demo agent to see its scope checks and request history.</p></div>
      : <ol className="audit-list" aria-label="Audit events">{workspace.auditEvents.map((event, index) => ({ event, index })).reverse().map(({ event, index }) => <li className="audit-row" key={`${workspace._id}-${index}`}>
        <time className="audit-time" dateTime={event.time} title={new Date(event.time).toLocaleString()}>{stamp(event.time)}</time>
        <div className="audit-content"><div className="section-header"><h2>{eventTitle(event)}</h2><Badge tone={event.outcome === 'Denied' || event.outcome === 'Rejected' ? 'coral' : event.outcome === 'Requested' || event.outcome === 'Already applied' ? 'amber' : event.outcome === 'Approved' ? 'iris' : 'sage'}>{event.outcome}</Badge></div>
          <details><summary>Details</summary><dl className="audit-details"><div><dt>Request</dt><dd className="mono">{event.requestId}</dd></div><div><dt>Actor</dt><dd className="mono">{event.actor}</dd></div><div><dt>Action</dt><dd className="mono">{event.tool}</dd></div><div><dt>Target</dt><dd className="mono">{event.target.rolloutId}</dd></div><div><dt>Reason</dt><dd>{event.reason}</dd></div></dl></details>
        </div>
      </li>)}</ol>}
  </section>
}

function App() {
  const initialSelection = useRef(locationSelection()).current
  const [auth, setAuth] = useState('checking')
  const [workspace, setWorkspace] = useState(null)
  const [tab, setTab] = useState(initialSelection.tab)
  const [selectedRequestId, setSelectedRequestId] = useState(initialSelection.requestId)
  const [selectedRolloutId, setSelectedRolloutId] = useState('checkout-r42')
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

  const navigate = useCallback((nextTab, requestId) => {
    setTab(nextTab)
    if (requestId !== undefined) setSelectedRequestId(requestId)
    window.history.replaceState(null, '', `#${nextTab}${nextTab === 'approvals' && requestId ? `/${requestId}` : ''}`)
  }, [])

  const acceptWorkspace = useCallback((next, fresh = false) => {
    if (!next || !['rollouts', 'observations', 'pauseRequests', 'auditEvents'].every((field) => Array.isArray(next[field]))) {
      throw new Error('Invalid workspace response')
    }
    if (fresh || (workspaceRef.current && workspaceRef.current._id !== next._id)) {
      setSelectedRequestId(null)
      setSelectedRolloutId('checkout-r42')
      setDemoResults([])
      setNotice(null)
      setResetConfirm(false)
      navigate('rollouts')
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
    mutate('demo', '/demo/run', {}, 'The agent recorded its evidence and requested a pause. Checkout is still rolling at 10%.', {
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
      { requestId: request.id, focus: !retry })
  }

  const currentRollout = () => { setSelectedRolloutId('checkout-r42'); navigate('rollouts') }
  const disabled = Boolean(busy) || needsReconcile
  const brand = <div className="brand"><span className="brand-mark" aria-hidden="true">◈</span><div><strong>Rollout Console</strong><span className="eyebrow">Agent-safe operations</span></div></div>

  if (auth === 'checking') return <main className="app-shell" aria-busy="true">{brand}<p role="status">Opening your workspace…</p><div className="skeleton-panel"><div className="skeleton" /><div className="skeleton" /><div className="skeleton" /></div></main>
  if (auth === 'unavailable') return <main className="signin-shell"><section className="signin-card">{brand}<h1>Workspace unavailable</h1><p>The console could not load your session. Your existing run has not been reset.</p><button className="btn btn-primary" disabled={refreshing} onClick={() => refresh()}>{refreshing ? 'Connecting…' : 'Try again'}</button></section></main>
  if (auth === 'signed-out') return <main className="signin-shell"><section className="signin-card">{brand}<p className="eyebrow">Reviewer access</p><h1>Review the rollout.<br />Control the pause.</h1><p className="muted">Inspect the agent’s evidence, approve an exact change, and verify what happened.</p>
    {authMessage && <p className="notice notice-info">{authMessage}</p>}
    <form onSubmit={signIn}><label className="field-label" htmlFor="access-code">Demo access code</label><input className="text-input" id="access-code" type="password" autoComplete="off" required maxLength={2000}
      value={accessCode} onChange={(event) => setAccessCode(event.target.value)} aria-invalid={Boolean(signInError)} aria-describedby="access-code-help signin-error" disabled={Boolean(busy)} autoFocus />
      <p id="access-code-help" className="muted">Sign in to start your own isolated demo run.</p><p id="signin-error" className="form-error" role="alert">{signInError}</p>
      <button className="btn btn-primary" type="submit" disabled={Boolean(busy) || !accessCode.trim()}>{busy === 'signin' ? 'Signing in…' : 'Sign in'}</button>
    </form><p className="footer-note">Simulated rollout · Seeded CI and telemetry</p></section></main>

  const pendingCount = workspace.pauseRequests.filter((request) => request.status === 'pending').length
  return <div className="app-shell">
    <header className="topbar">{brand}<nav className="nav-tabs" aria-label="Primary navigation">{tabs.map((item) => <a key={item} href={`#${item}`} className={`tab-button ${tab === item ? 'is-active' : ''}`} aria-current={tab === item ? 'page' : undefined}
      onClick={(event) => { event.preventDefault(); navigate(item, item === 'approvals' ? selectedRequestId : undefined) }}>{tabNames[item]}{item === 'approvals' && pendingCount > 0 && <span className="tab-count">{pendingCount}</span>}</a>)}</nav>
      <div className="header-actions"><button className="btn btn-ghost" ref={resetButtonRef} disabled={disabled} onClick={() => setResetConfirm(true)}>Reset demo</button></div>
    </header>
    <div className="toolbar"><div className="workspace-meta"><Badge tone="sage">Workspace active</Badge><span className="muted">Simulated rollout · Your session</span></div><div className="metadata"><span className="muted">Last updated <time dateTime={updatedAt?.toISOString()}>{stamp(updatedAt)}</time></span><button className="btn btn-ghost" disabled={Boolean(busy) || refreshing} onClick={() => refresh()}>{refreshing ? 'Refreshing…' : 'Refresh'}</button></div></div>
    {resetConfirm && <section className="inline-confirm" aria-label="Reset confirmation"><div><h2>Start a fresh demo run?</h2><p>This replaces the run in your session. Other reviewers keep their runs, and previous data is preserved.</p></div><div className="action-bar"><button className="btn btn-danger" disabled={disabled} onClick={() => mutate('reset', '/reset', {}, 'Fresh workspace ready. Checkout is rolling at 10%.', { onSuccess: () => setResetConfirm(false) })}>{busy === 'reset' ? 'Resetting…' : 'Confirm reset'}</button><button className="btn btn-secondary" disabled={Boolean(busy)} onClick={() => { setResetConfirm(false); resetButtonRef.current?.focus() }}>Cancel</button></div></section>}
    {refreshError && <div className="notice notice-error" role="alert"><p>{refreshError}</p></div>}
    {notice?.scope === 'reset' && <Feedback notice={notice} />}
    <main>
      {tab === 'rollouts' && <RolloutsView workspace={workspace} selectedId={selectedRolloutId} onSelect={setSelectedRolloutId}
        onReview={(id) => navigate('approvals', id)} onRun={runDemo} disabled={disabled} busy={busy} results={demoResults} notice={notice?.scope === 'demo' ? notice : null} resultRef={resultRef} />}
      {tab === 'approvals' && <ApprovalsView workspace={workspace} selectedId={selectedRequestId} onSelect={(id) => navigate('approvals', id)}
        onDecision={decide} onApply={apply} onAudit={() => navigate('audit')} onCurrentRollout={currentRollout} disabled={disabled} busy={busy} notice={notice?.scope === 'request' ? notice : null} resultRef={resultRef} />}
      {tab === 'audit' && <AuditView workspace={workspace} />}
    </main><footer className="footer-note">Agent actions stay scoped to Checkout. Approval and application are recorded separately.</footer>
  </div>
}

createRoot(document.getElementById('root')).render(<App />)
