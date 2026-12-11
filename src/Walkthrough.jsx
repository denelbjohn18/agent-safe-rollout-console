import React from 'react'

const rolloutLabel = (state) => state === 'paused' ? 'Paused' : state === 'rolling' ? 'Rolling out' : state
const requestLabels = { pending: 'Pending', approved: 'Approved · waiting for agent', applied: 'Applied', rejected: 'Rejected' }
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })
const stamp = (value) => value && Number.isFinite(new Date(value).getTime()) ? timeFormat.format(new Date(value)) : '—'

export function Brand() {
  return <div className="console-brand">
    <span className="console-mark" aria-hidden="true"><i /><i /><i /></span>
    <span>Agent-Safe Rollout Console</span>
  </div>
}

export function Feedback({ notice, resultRef, onCurrentRollout }) {
  if (!notice) return null
  return <div className="notice" data-tone={notice.tone} role="status" tabIndex={-1} ref={resultRef}>
    <p>{notice.message}</p>
    {notice.showCurrent && <button className="btn btn-quiet" onClick={onCurrentRollout}>View current rollout</button>}
  </div>
}

function StageHeading({ title, description }) {
  return <header className="stage-heading">
    <h1 data-stage-heading tabIndex={-1}>{title}</h1>
    {description && <p>{description}</p>}
  </header>
}

function GuideFooter({ updatedAt, refreshButton, notice, children }) {
  return <footer className="guide-footer">
    {notice && <Feedback notice={notice} />}
    {children}
    <div className="guide-sync"><span>Last updated <time dateTime={updatedAt?.toISOString()}>{stamp(updatedAt)}</time></span>{refreshButton}</div>
  </footer>
}

function Status({ children, tone }) {
  return <span className="state-label" data-tone={tone}>{children}</span>
}

export function GuideNav({ tab, requestStatus, onNavigate, requestId, busy }) {
  const applying = ['approved', 'applied'].includes(requestStatus)
  const steps = [
    { id: 'rollouts', label: 'Rollouts' },
    { id: 'approvals', label: 'Approvals' },
    { id: 'apply', label: 'Apply' },
    { id: 'audit', label: 'Audit Log' },
  ]
  const step = tab === 'approvals' && applying ? 'apply' : tab
  return <nav aria-label="Demo steps" className="guide-nav">
    <ol>
      {steps.map(({ id, label }, index) => {
        const current = step === id ? 'step' : undefined
        const destination = id === 'apply' ? 'approvals' : id
        const canNavigate = id === 'apply' ? applying : id !== 'approvals' || !applying
        const content = <><span className="step-index" aria-hidden="true">{index + 1}</span><span>{label}</span></>
        return <li key={id}>
          {canNavigate
            ? <a className="guide-link" aria-current={current} aria-disabled={busy || undefined}
                href={destination === 'approvals' && requestId ? `#approvals/${requestId}` : `#${destination}`}
                onClick={(event) => {
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
                  event.preventDefault()
                  if (!busy) onNavigate(destination, destination === 'approvals' ? requestId : undefined)
                }}>{content}</a>
            : <span className="guide-link" aria-current={current}>{content}</span>}
        </li>
      })}
    </ol>
  </nav>
}

function Evidence({ evidence }) {
  const { candidateErrorRate, stableErrorRate, windowMinutes } = evidence.metrics
  const scale = Math.max(10, candidateErrorRate, stableErrorRate)
  const metrics = [
    { label: 'Candidate', version: evidence.candidateVersion, value: candidateErrorRate },
    { label: 'Stable', version: evidence.stableVersion, value: stableErrorRate },
  ]
  return <section className="evidence" aria-label="Error rate evidence">
    <div className="grid-caption"><h2>Error rate</h2><span>{windowMinutes}-minute sample</span></div>
    <div className="evidence-grid">
      {metrics.map(({ label, version, value }) => <div className="metric" key={label}>
        <span className="metric-label">{label} <span className="mono">{version}</span></span>
        <strong className="metric-value">{value}%</strong>
        <div className="metric-track" aria-hidden="true"><span style={{ width: `${value / scale * 100}%` }} /></div>
      </div>)}
    </div>
  </section>
}

const actionNames = ['Billing scope check', 'Read Checkout rollout', 'Save error observation', 'Request pause']
const actionOutcomes = ['Allowed', 'Allowed', 'Observed', 'Requested']

function AgentOutcomes({ results, history }) {
  const steps = results.length
    ? results.map(({ status, body }, index) => ({
      title: actionNames[index],
      outcome: status === 403 && index === 0 ? 'Denied' : status === 200 ? actionOutcomes[index] : 'Stopped',
      reason: body.error,
    }))
    : history.map((event) => ({
      title: event.tool === 'get_rollout' ? (event.target.service === 'Billing' ? actionNames[0] : actionNames[1])
        : event.tool === 'add_observation' ? actionNames[2] : actionNames[3],
      outcome: event.outcome,
    }))
  return <ol className="outcome-list" aria-label="Demo agent outcomes">
    {steps.map(({ title, outcome, reason }, index) => <li key={index}>
      <span>{title}{outcome === 'Stopped' && reason && <small>{reason}</small>}</span>
      <Status tone={outcome === 'Denied' || outcome === 'Stopped' ? 'blocked' : undefined}>{outcome}</Status>
    </li>)}
  </ol>
}

export function RolloutsView({ workspace, onReview, onRun, disabled, busy, results, notice, resultRef, footer }) {
  const checkout = workspace.rollouts.find((item) => item.service === 'Checkout')
  const billing = workspace.rollouts.find((item) => item.service === 'Billing')
  const latest = workspace.pauseRequests.filter((item) => item.rolloutId === checkout.id).at(-1)
  const history = workspace.auditEvents.filter((event) => event.actor === 'demo-agent'
    && ['get_rollout', 'add_observation', 'request_pause'].includes(event.tool)).slice(-4)
  const hasOutcomes = results.length > 0 || history.length > 0
  const expired = latest?.status === 'approved' && Date.parse(latest.grant?.expiresAt) <= Date.now()
  const canReview = latest && latest.status !== 'rejected' && !expired
  const description = hasOutcomes
    ? 'See what the scoped agent could do before a human makes the decision.'
    : 'The candidate passed CI. Its simulated error rate is higher than the stable release.'
  return <section className="guide-stage" aria-label="Checkout rollout">
    <StageHeading title="Checkout" description={description} />
    <div className="work-panel">
      <div className="panel-summary">
        <div><span className="subtle-label">Rollout</span><span className="mono">{checkout.id}</span></div>
        <div><span className="subtle-label">Status</span><Status tone={checkout.state === 'rolling' ? 'active' : undefined}>{rolloutLabel(checkout.state)}</Status></div>
        <div><span className="subtle-label">Traffic</span><strong>{checkout.trafficPercent}% traffic</strong></div>
        <div><span className="subtle-label">Build check</span><Status tone={checkout.ci.verdict === 'passed' ? undefined : 'blocked'}>CI {checkout.ci.verdict === 'passed' ? 'Passed' : 'Failed'}</Status></div>
      </div>
      {hasOutcomes ? <div className="panel-body">
        <div className="grid-caption"><h2>Agent run</h2><span>Checkout scope</span></div>
        <AgentOutcomes results={results} history={history} />
      </div> : <div className="panel-body"><Evidence evidence={checkout} /></div>}
      <Feedback notice={notice} resultRef={resultRef} />
      <div className="panel-footer">
        <p>{canReview ? 'Open the exact request and its saved evidence.' : 'The agent can read Checkout data and request a pause.'}</p>
        {canReview
          ? <button className="btn btn-primary" disabled={Boolean(busy)} onClick={() => onReview(latest.id)}>Review pause request <span aria-hidden="true">→</span></button>
          : <button className="btn btn-primary" disabled={disabled || checkout.state !== 'rolling'} onClick={onRun}>{busy === 'demo' ? 'Running agent…' : 'Run demo agent'} <span aria-hidden="true">→</span></button>}
      </div>
    </div>
    <GuideFooter {...footer}>
      {billing && <details className="extra-details">
        <summary>Inspect Billing rollout</summary>
        <p>Billing is visible to the reviewer and outside the agent’s scope.</p>
        <dl className="details-grid">
          <div><dt>Rollout</dt><dd className="mono">{billing.id}</dd></div>
          <div><dt>Current state</dt><dd>{rolloutLabel(billing.state)} · {billing.trafficPercent}% traffic</dd></div>
          <div><dt>Candidate</dt><dd className="mono">{billing.candidateVersion}</dd></div>
          <div><dt>Stable</dt><dd className="mono">{billing.stableVersion}</dd></div>
          <div><dt>Build check</dt><dd>CI {billing.ci.verdict === 'passed' ? 'Passed' : 'Failed'}</dd></div>
          <div><dt>CI checked</dt><dd><time dateTime={billing.ci.checkedAt}>{stamp(billing.ci.checkedAt)}</time></dd></div>
        </dl>
        <Evidence evidence={billing} />
      </details>}
    </GuideFooter>
  </section>
}

function ChangePreview({ traffic, applied }) {
  return <section className="change-section" aria-label="Change preview">
    <div className="grid-caption"><h2>{applied ? 'Verified change' : 'Proposed change'}</h2><span>Traffic stays fixed</span></div>
    <div className="change-grid">
      <div><span className="subtle-label">Before</span><strong>Rolling out at {traffic}%</strong></div>
      <span className="change-arrow" aria-hidden="true">→</span>
      <div><span className="subtle-label">{applied ? 'After' : 'After apply'}</span><strong>Paused at {traffic}%</strong></div>
    </div>
  </section>
}

function RequestDetails({ selected, observation, requests, onSelect }) {
  return <details className="extra-details">
    <summary>Request details</summary>
    <dl className="details-grid">
      <div><dt>Request ID</dt><dd className="mono">{selected.id}</dd></div>
      <div><dt>Agent</dt><dd className="mono">{selected.agentId}</dd></div>
      <div><dt>Observed revision</dt><dd className="mono">{selected.rolloutRevision}</dd></div>
      <div><dt>Requested</dt><dd><time dateTime={selected.createdAt}>{stamp(selected.createdAt)}</time></dd></div>
      {selected.decidedAt && <div><dt>Decision time</dt><dd><time dateTime={selected.decidedAt}>{stamp(selected.decidedAt)}</time></dd></div>}
      {selected.appliedAt && <div><dt>Applied at</dt><dd><time dateTime={selected.appliedAt}>{stamp(selected.appliedAt)}</time></dd></div>}
    </dl>
    {observation && selected.status !== 'pending' && <Evidence evidence={observation.evidence} />}
    <p>{observation ? observation.note : 'Attached evidence is unavailable.'}</p>
    {requests.length > 1 && <ul className="request-list" aria-label="Other pause requests">
      {requests.filter((item) => item.id !== selected.id).map((request) => <li key={request.id}>
        <button className="btn btn-secondary" onClick={() => onSelect(request.id)}>{requestLabels[request.status]} <time dateTime={request.createdAt}>{stamp(request.createdAt)}</time></button>
      </li>)}
    </ul>}
  </details>
}

const requestCopy = {
  pending: ['Review the pause', 'Check the evidence, then decide whether the agent can pause this exact rollout.'],
  approved: ['Apply the pause', 'The reviewer approved one pause. The rollout is still active until the agent applies it.'],
  applied: ['Checkout paused', 'The pause held traffic at the same percentage. The approval has been used.'],
  rejected: ['Pause rejected', 'The reviewer denied this request. Checkout continues rolling at its current traffic share.'],
}

export function ApprovalsView({ workspace, selectedId, onSelect, onDecision, onApply, onAudit, onCurrentRollout, disabled, busy, notice, resultRef, footer }) {
  const requests = [...workspace.pauseRequests].reverse()
  const selected = requests.find((item) => item.id === selectedId) ?? requests[0]
  const rollout = selected && workspace.rollouts.find((item) => item.id === selected.rolloutId)
  if (!rollout) return <section className="guide-stage">
    <StageHeading title="No pause requests yet" description="Run the demo agent on Checkout to gather evidence and request a pause." />
    <button className="btn btn-primary" onClick={onCurrentRollout}>View Checkout rollout <span aria-hidden="true">→</span></button>
    <GuideFooter {...footer} />
  </section>

  const observation = workspace.observations.find((item) => item.id === selected.observationId)
  const { status } = selected
  const pending = status === 'pending'
  const approved = status === 'approved'
  const expired = approved && Date.parse(selected.grant?.expiresAt) <= Date.now()
  const applied = status === 'applied'
  const retryRecorded = workspace.auditEvents.some((event) => event.requestId === selected.id && event.outcome === 'Already applied')
  const [title, description] = requestCopy[status]
  let nextAction = { label: 'View audit log', run: onAudit, disabled: Boolean(busy) }
  if (pending) nextAction = { label: busy === 'approve' ? 'Saving…' : 'Approve pause', run: () => onDecision(selected, 'approve'), disabled: disabled || !observation }
  if (approved && !expired) nextAction = { label: busy === 'apply' ? 'Applying…' : 'Run agent apply', run: () => onApply(selected), disabled }
  if (expired) nextAction = { label: 'Back to Checkout', run: onCurrentRollout, disabled: Boolean(busy) }
  if (applied && !retryRecorded) nextAction = { label: busy === 'retry' ? 'Checking retry…' : 'Retry agent apply', run: () => onApply(selected, true), disabled }
  return <section className="guide-stage" aria-label="Pause request details">
    <StageHeading title={title} description={description} />
    <div className="work-panel">
      <div className="panel-summary request-state">
        <div><span className="subtle-label">Exact rollout</span><span className="mono">{selected.rolloutId}</span></div>
        <div><span className="subtle-label">Request</span><Status tone={pending || approved ? 'active' : applied ? undefined : 'blocked'}>{expired ? 'Approval expired' : requestLabels[status]}</Status></div>
        <div><span className="subtle-label">Current rollout</span><strong>{rolloutLabel(rollout.state)} · {rollout.trafficPercent}%</strong></div>
      </div>
      <div className="panel-body">
        {pending && (observation
          ? <Evidence evidence={observation.evidence} />
          : <p className="notice" data-tone="error">Attached evidence is unavailable. Refresh before deciding.</p>)}
        {status !== 'rejected' && <ChangePreview traffic={observation?.evidence.trafficPercent ?? rollout.trafficPercent} applied={applied} />}
      </div>
      <Feedback notice={notice?.requestId === selected.id ? notice : null} resultRef={resultRef} onCurrentRollout={onCurrentRollout} />
      <div className="panel-footer">
        {pending && <button className="btn btn-quiet" disabled={disabled} onClick={() => onDecision(selected, 'reject')}>{busy === 'reject' ? 'Saving…' : 'Deny'}</button>}
        {approved && <p>{expired ? 'Run the agent again to create a new request.' : <>Single-use approval expires at <time dateTime={selected.grant?.expiresAt}>{stamp(selected.grant?.expiresAt)}</time>.</>}</p>}
        {applied && !retryRecorded && <p>Retry once to see what happens when the agent reuses an approval.</p>}
        <button className="btn btn-primary" onClick={nextAction.run} disabled={nextAction.disabled}>{nextAction.label} <span aria-hidden="true">→</span></button>
      </div>
    </div>
    <GuideFooter {...footer}>
      <RequestDetails selected={selected} observation={observation} requests={requests} onSelect={onSelect} />
    </GuideFooter>
  </section>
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

export function AuditView({ workspace, onCurrentRollout, footer }) {
  return <section className="guide-stage" aria-label="Audit log">
    <StageHeading title="Audit Log" description="Review who requested, approved, and applied the pause. Newest events appear first." />
    {workspace.auditEvents.length === 0
      ? <div className="work-panel empty-audit"><h2>No events yet</h2><p>The log records actions once you run the agent.</p><button className="btn btn-primary" onClick={onCurrentRollout}>View Checkout rollout <span aria-hidden="true">→</span></button></div>
      : <ol className="audit-list work-panel" aria-label="Audit events">
        {workspace.auditEvents.map((event, index) => ({ event, index })).reverse().map(({ event, index }) => <li className="audit-row" key={`${workspace._id}-${index}`}>
          <time className="mono audit-time" dateTime={event.time} title={new Date(event.time).toLocaleString()}>{stamp(event.time)}</time>
          <details>
            <summary><span>{eventTitle(event)}</span><Status tone={['Denied', 'Rejected', 'Already applied'].includes(event.outcome) ? 'blocked' : event.outcome === 'Applied' ? 'active' : undefined}>{event.outcome}</Status></summary>
            <dl className="details-grid">
              <div><dt>Request</dt><dd className="mono">{event.requestId}</dd></div>
              <div><dt>Actor</dt><dd className="mono">{event.actor}</dd></div>
              <div><dt>Action</dt><dd className="mono">{event.tool}</dd></div>
              <div><dt>Target</dt><dd className="mono">{event.target.rolloutId}</dd></div>
              <div><dt>Reason</dt><dd>{event.reason}</dd></div>
            </dl>
          </details>
        </li>)}
      </ol>}
    <GuideFooter {...footer} />
  </section>
}
