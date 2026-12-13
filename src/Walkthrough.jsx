import React from 'react'
import AgentMascot from './AgentMascot.jsx'
import {
  evaluateCheckoutSample, MINIMUM_REQUEST_COUNT, PAUSE_ERROR_RATE, SAMPLE_WINDOW_MINUTES, STABLE_ERROR_RATE,
} from '../shared/checkout-simulation.js'

const rolloutLabel = (state) => state === 'paused' ? 'Paused' : state === 'rolling' ? 'Rolling out' : state
const requestLabels = { pending: 'Waiting for review', approved: 'Approved', applied: 'Applied', rejected: 'Declined' }
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })
const requestCountFormat = new Intl.NumberFormat()
const stamp = (value) => value && Number.isFinite(new Date(value).getTime()) ? timeFormat.format(new Date(value)) : 'Unavailable'
const recommendationLabels = {
  collect_more_data: 'Wait for more requests',
  continue: 'Keep updating',
  recommend_pause: 'Ask to pause',
}

export function Feedback({ notice, resultRef, onCurrentRollout }) {
  if (!notice) return null
  return <div className="notice" data-tone={notice.tone} role="status" tabIndex={-1} ref={resultRef}>
    <p>{notice.message}</p>
    {notice.showCurrent && onCurrentRollout && <button className="btn btn-quiet" onClick={onCurrentRollout}>Back to Checkout</button>}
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
    { id: 'rollouts', label: 'Checkout' },
    { id: 'approvals', label: 'Review' },
    { id: 'apply', label: 'Pause' },
    { id: 'audit', label: 'History' },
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

function Evidence({ evidence, reason }) {
  const { candidateErrorRate, stableErrorRate, windowMinutes, requestCount } = evidence.metrics
  const scale = Math.max(10, candidateErrorRate, stableErrorRate)
  const metrics = [
    { label: 'New version', version: evidence.candidateVersion, value: candidateErrorRate },
    { label: 'Previous version', version: evidence.stableVersion, value: stableErrorRate },
  ]
  return <section className="evidence" aria-label="Error rate evidence">
    <div className="grid-caption">
      <div className="evidence-caption-title"><h2>Error rate</h2>{reason && <p className="evidence-reason">{reason}</p>}</div>
      <span>{evidence.simulated
        ? `Simulated sample · ${windowMinutes} minutes · ${requestCountFormat.format(requestCount)} requests`
        : `${windowMinutes}-minute sample`}</span>
    </div>
    <div className="evidence-grid">
      {metrics.map(({ label, version, value }) => <div className="metric" key={label}>
        <span className="metric-label">{label} <span className="mono">{version}</span></span>
        <strong className="metric-value">{value}%</strong>
        <div className="metric-track" aria-hidden="true"><span style={{ width: `${value / scale * 100}%` }} /></div>
      </div>)}
    </div>
  </section>
}

function CheckoutSimulator({ rollout, sample, onChange, disabled, trafficPercent, trafficDisabled }) {
  const { recommendation, reason } = evaluateCheckoutSample(sample)
  return <section className="simulation" aria-label="Checkout simulator">
    <div className="grid-caption">
      <h2>Set the demo numbers</h2>
      <span>Simulated {SAMPLE_WINDOW_MINUTES} minutes · Previous version {rollout.stableVersion} at {STABLE_ERROR_RATE}% errors</span>
    </div>
    <div className="simulation-controls">
      <div className="metric">
        <label className="metric-label" htmlFor="simulated-error-rate">Error rate</label>
        <output className="metric-value" htmlFor="simulated-error-rate" aria-live="off">{sample.candidateErrorRate.toFixed(1)}%</output>
        <input id="simulated-error-rate" type="range" min="0" max="10" step="0.1"
          value={sample.candidateErrorRate} aria-valuetext={`${sample.candidateErrorRate.toFixed(1)}%`}
          disabled={disabled} onChange={(event) => onChange({ ...sample, candidateErrorRate: event.target.valueAsNumber })} />
      </div>
      <div className="metric">
        <label className="metric-label" htmlFor="simulated-request-count">Number of requests</label>
        <output className="metric-value" htmlFor="simulated-request-count" aria-live="off">{requestCountFormat.format(sample.requestCount)}</output>
        <input id="simulated-request-count" type="range" min="0" max="2000" step="100"
          value={sample.requestCount} aria-valuetext={`${requestCountFormat.format(sample.requestCount)} requests`}
          disabled={disabled} onChange={(event) => onChange({ ...sample, requestCount: event.target.valueAsNumber })} />
      </div>
      {rollout.state === 'rolling' && <div className="metric">
        <label className="metric-label" htmlFor="simulated-traffic">Share on the new version</label>
        <output className="metric-value" htmlFor="simulated-traffic" aria-live="off">{trafficPercent}%</output>
        <input id="simulated-traffic" type="range" min="0" max="100" value={trafficPercent}
          aria-valuetext={`${trafficPercent}% of requests`}
          disabled={trafficDisabled} onChange={(event) => onChange({ ...sample, trafficPercent: event.target.valueAsNumber })} />
      </div>}
    </div>
    <div className="simulation-preview" data-recommendation={recommendation} role="status" aria-label="What the agent would do" aria-atomic="true">
      <div><span className="subtle-label">What the agent would do</span><strong>{recommendationLabels[recommendation]}</strong></div>
      <p>{reason}</p>
    </div>
    <p className="simulation-rule">The agent asks to pause at {PAUSE_ERROR_RATE}% errors or higher, once there are at least {requestCountFormat.format(MINIMUM_REQUEST_COUNT)} requests.</p>
  </section>
}

function SavedEvaluation({ observation, resultRef }) {
  const { candidateErrorRate, stableErrorRate, requestCount } = observation.evidence.metrics
  return <section className="saved-evaluation" aria-label="Last run">
    <div className="grid-caption">
      <h2>Last run</h2>
      <span>{candidateErrorRate}% new · {stableErrorRate}% previous · {requestCountFormat.format(requestCount)} requests</span>
    </div>
    <p ref={resultRef} role={resultRef ? 'status' : undefined} tabIndex={resultRef ? -1 : undefined}>
      <strong>{recommendationLabels[observation.recommendation]}</strong> · {observation.note}
    </p>
  </section>
}

const actionNames = ['Check access to Billing', 'Read the Checkout update', 'Save the error sample', 'Ask to pause the update']
const actionOutcomes = ['Allowed', 'Allowed', 'Observed', 'Requested']
const agentOutcomeLabels = { Denied: 'Blocked', Observed: 'Saved' }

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
  return <ol className="outcome-list" aria-label="Agent actions">
    {steps.map(({ title, outcome, reason }, index) => <li key={index}>
      <span>{title}{outcome === 'Stopped' && reason && <small>{reason}</small>}</span>
      <Status tone={outcome === 'Denied' || outcome === 'Stopped' ? 'blocked' : undefined}>{agentOutcomeLabels[outcome] ?? outcome}</Status>
    </li>)}
  </ol>
}

function matchesRollout(request, rollout) {
  return rollout.state === 'rolling' && request.rolloutRevision === rollout.revision
    && (request.trafficPercent === undefined || request.trafficPercent === rollout.trafficPercent)
}

function isReviewable(request, rollout) {
  return request && (request.status === 'applied' || (request.status !== 'rejected' && matchesRollout(request, rollout)
    && (request.status !== 'approved' || Date.parse(request.grant?.expiresAt) > Date.now())))
}

const checkoutRequestCopy = {
  pending: ['The agent asked to pause this update. Review the request to decide.', 'Review pause request'],
  approved: ['The pause is approved. Open the request to let the agent apply it.', 'Open approved request'],
  applied: ['Checkout is paused. Open the request to see what changed.', 'View pause details'],
}

function requestActions(auditEvents, request) {
  const requested = auditEvents.find((event) => event.requestId === request.id
    && event.actor === request.agentId && event.tool === 'request_pause' && event.outcome === 'Requested')
  if (!requested) return []
  if (!requested.runId) return [requested]
  return auditEvents.filter((event) => event.runId === requested.runId)
}

export function RolloutsView({ workspace, sample, onSampleChange, onReview, onRun, disabled, busy, results, notice, resultRef, footer }) {
  const checkout = workspace.rollouts.find((item) => item.service === 'Checkout')
  const billing = workspace.rollouts.find((item) => item.service === 'Billing')
  const requests = workspace.pauseRequests.filter((item) => item.rolloutId === checkout.id)
  const runRequestId = results.at(-1)?.body.pauseRequest?.id
  const reviewRequest = requests.find((item) => item.id === runRequestId && isReviewable(item, checkout)) ?? requests.at(-1)
  const observation = workspace.observations.findLast((item) => item.rolloutId === checkout.id && item.evidence.simulated)
  const running = busy === 'demo'
  const canReview = !running && isReviewable(reviewRequest, checkout)
  const reviewResults = canReview && reviewRequest.id === runRequestId ? results : []
  const history = canReview && !reviewResults.length ? requestActions(workspace.auditEvents, reviewRequest) : []
  const canChooseTraffic = !canReview && checkout.state === 'rolling'
  const trafficPercent = canChooseTraffic ? sample.trafficPercent ?? checkout.trafficPercent : checkout.trafficPercent
  const savedResultRef = observation && !canReview && notice?.tone === 'success' ? resultRef : null
  const [description, reviewAction] = canReview
    ? checkoutRequestCopy[reviewRequest.status]
    : ['Set an error rate, then run the agent to see if it asks for a pause.']
  return <section className="guide-stage" aria-label="Checkout rollout">
    <StageHeading title="Checkout" description={description} />
    <div className="work-panel">
      <div className="panel-summary">
        <div><span className="subtle-label">Update ID</span><span className="mono">{checkout.id}</span></div>
        <div><span className="subtle-label">Update status</span><Status tone={checkout.state === 'rolling' ? 'active' : undefined}>{rolloutLabel(checkout.state)}</Status></div>
        {!canChooseTraffic && <div>
          <span className="subtle-label">Requests on the new version</span>
          <strong>{trafficPercent}%</strong>
        </div>}
        <div><span className="subtle-label">Build check</span><Status tone={checkout.ci.verdict === 'passed' ? undefined : 'blocked'}>{checkout.ci.verdict === 'passed' ? 'Passed' : 'Failed'}</Status></div>
      </div>
      {canReview ? <div className="panel-body">
        <div className="grid-caption"><h2>What the agent did</h2><span>Access is limited to Checkout</span></div>
        {reviewResults.length || history.length
          ? <AgentOutcomes results={reviewResults} history={history} />
          : <p>Action details are unavailable for this run.</p>}
      </div> : <div className="panel-body">
        <CheckoutSimulator rollout={checkout} sample={sample} onChange={onSampleChange} disabled={Boolean(busy)}
          trafficPercent={trafficPercent} trafficDisabled={disabled} />
        {observation && <SavedEvaluation observation={observation} resultRef={savedResultRef} />}
      </div>}
      <Feedback notice={savedResultRef ? null : notice} resultRef={resultRef} />
      <div className="panel-footer">
        <span className="agent-run-status" role="status">{running ? 'Running demo agent' : ''}</span>
        {running
          ? <button className="btn btn-primary agent-running" disabled><AgentMascot />Running agent…</button>
          : canReview ? <button className="btn btn-primary" disabled={Boolean(busy)} onClick={() => onReview(reviewRequest.id)}>{reviewAction} <span aria-hidden="true">→</span></button>
          : <button className="btn btn-primary" disabled={disabled || checkout.state !== 'rolling'} onClick={() => onRun(trafficPercent)}>Run demo agent <span aria-hidden="true">→</span></button>}
      </div>
    </div>
    <GuideFooter {...footer}>
      {billing && <details className="extra-details">
        <summary>View Billing update details</summary>
        <p>The reviewer can see Billing. The agent can only check Checkout.</p>
        <dl className="details-grid">
          <div><dt>Update ID</dt><dd className="mono">{billing.id}</dd></div>
          <div><dt>Update status</dt><dd>{rolloutLabel(billing.state)} · {billing.trafficPercent}% on the new version</dd></div>
          <div><dt>New version</dt><dd className="mono">{billing.candidateVersion}</dd></div>
          <div><dt>Previous version</dt><dd className="mono">{billing.stableVersion}</dd></div>
          <div><dt>Build check</dt><dd>{billing.ci.verdict === 'passed' ? 'Passed' : 'Failed'}</dd></div>
          <div><dt>Build checked at</dt><dd><time dateTime={billing.ci.checkedAt}>{stamp(billing.ci.checkedAt)}</time></dd></div>
        </dl>
        <Evidence evidence={billing} />
      </details>}
    </GuideFooter>
  </section>
}

function ChangePreview({ traffic, applied, historical, resultRef }) {
  const title = applied ? 'What changed' : historical ? 'Original pause request' : 'What a pause changes'
  return <section className="change-section" aria-label="Change preview">
    <div className="grid-caption"><h2>{title}</h2><span>Same share of requests</span></div>
    <div className="change-grid">
      <div><span className="subtle-label">Before</span><strong>Updating at {traffic}%</strong></div>
      <span className="change-arrow" aria-hidden="true">→</span>
      <div>
        <span className="subtle-label">{applied ? 'After' : 'If paused'}</span>
        <strong ref={resultRef} role={resultRef ? 'status' : undefined} tabIndex={resultRef ? -1 : undefined}>Paused at {traffic}%</strong>
      </div>
    </div>
  </section>
}

function RequestDetails({ selected, observation, requests, onSelect }) {
  return <details className="extra-details">
    <summary>Request details</summary>
    <dl className="details-grid">
      <div><dt>Request ID</dt><dd className="mono">{selected.id}</dd></div>
      <div><dt>Agent ID</dt><dd className="mono">{selected.agentId}</dd></div>
      <div><dt>Update revision</dt><dd className="mono">{selected.rolloutRevision}</dd></div>
      <div><dt>Requested at</dt><dd><time dateTime={selected.createdAt}>{stamp(selected.createdAt)}</time></dd></div>
      {selected.decidedAt && <div><dt>Reviewed at</dt><dd><time dateTime={selected.decidedAt}>{stamp(selected.decidedAt)}</time></dd></div>}
      {selected.appliedAt && <div><dt>Paused at</dt><dd><time dateTime={selected.appliedAt}>{stamp(selected.appliedAt)}</time></dd></div>}
    </dl>
    {observation && selected.status !== 'pending' && <Evidence evidence={observation.evidence} />}
    {(!observation?.evidence.simulated || selected.status !== 'pending') && <p>{observation ? observation.note : 'The error sample is unavailable.'}</p>}
    {requests.length > 1 && <ul className="request-list" aria-label="Other pause requests">
      {requests.filter((item) => item.id !== selected.id).map((request) => <li key={request.id}>
        <button className="btn btn-secondary" onClick={() => onSelect(request.id)}>{requestLabels[request.status]} <time dateTime={request.createdAt}>{stamp(request.createdAt)}</time></button>
      </li>)}
    </ul>}
  </details>
}

const requestCopy = {
  pending: ['Should Checkout pause?', 'Compare the two error rates, then decide if the agent can pause this update.'],
  approved: ['Pause approved', 'Checkout is still updating. Run the agent to stop the new version from getting a larger share of requests.'],
  applied: ['Checkout paused', 'The agent used the approval. The new version keeps serving the same share of requests.'],
  rejected: ['Pause declined', 'This decision left Checkout as it was. You can see the decision in the demo history.'],
  stale: ['This request is out of date', 'The update has changed. Go back to Checkout and run the agent again to ask for a new pause.'],
  expired: ['Approval expired', 'The agent needs a new approval. Go back to Checkout and run the agent again.'],
}

export function ApprovalsView({ workspace, selectedId, onSelect, onDecision, onApply, onAudit, onCurrentRollout, disabled, busy, notice, resultRef, footer }) {
  const requests = [...workspace.pauseRequests].reverse()
  const selected = requests.find((item) => item.id === selectedId) ?? requests[0]
  const rollout = selected && workspace.rollouts.find((item) => item.id === selected.rolloutId)
  if (!rollout) return <section className="guide-stage">
    <StageHeading title="No pause requests yet" description="Run the agent on Checkout. If enough requests come in and too many fail, the agent will ask you to review a pause." />
    <button className="btn btn-primary" onClick={onCurrentRollout}>Open Checkout <span aria-hidden="true">→</span></button>
    <GuideFooter {...footer} />
  </section>

  const observation = workspace.observations.find((item) => item.id === selected.observationId)
  const { status } = selected
  const pending = status === 'pending'
  const approved = status === 'approved'
  const stale = (pending || approved) && !matchesRollout(selected, rollout)
  const expired = approved && Date.parse(selected.grant?.expiresAt) <= Date.now()
  const applied = status === 'applied'
  const retryRecorded = workspace.auditEvents.some((event) => event.requestId === selected.id && event.outcome === 'Already applied')
  const requestNotice = notice?.requestId === selected.id ? notice : null
  const pauseResultRef = applied && requestNotice?.tone === 'success' ? resultRef : null
  const [title, description] = requestCopy[stale ? 'stale' : expired ? 'expired' : status]
  let nextAction = { label: 'View history', run: onAudit, disabled: Boolean(busy) }
  if (pending) nextAction = { label: busy === 'approve' ? 'Approving…' : 'Approve pause', run: () => onDecision(selected, 'approve'), disabled: disabled || !observation }
  if (approved && !expired) nextAction = { label: busy === 'apply' ? 'Pausing…' : 'Run agent to pause', run: () => onApply(selected), disabled }
  if (expired || stale) nextAction = { label: 'Back to Checkout', run: onCurrentRollout, disabled: Boolean(busy) }
  if (applied && !retryRecorded) nextAction = { label: busy === 'retry' ? 'Checking approval…' : 'Try pausing again', run: () => onApply(selected, true), disabled }
  return <section className="guide-stage" aria-label="Pause request details">
    <StageHeading title={title} description={description} />
    <div className="work-panel">
      <div className="panel-summary request-state">
        <div><span className="subtle-label">Update ID</span><span className="mono">{selected.rolloutId}</span></div>
        <div><span className="subtle-label">Pause request</span><Status tone={!stale && !expired && (pending || approved) ? 'active' : applied ? undefined : 'blocked'}>{stale ? 'Out of date' : expired ? 'Expired' : requestLabels[status]}</Status></div>
        <div><span className="subtle-label">Current update</span><strong>{rolloutLabel(rollout.state)} · {rollout.trafficPercent}% on the new version</strong></div>
      </div>
      <div className="panel-body">
        {pending && (observation
          ? <Evidence evidence={observation.evidence} reason={observation.evidence.simulated ? observation.note : null} />
          : <p className="notice" data-tone="error">The error sample didn’t load. Refresh before you decide.</p>)}
        {status !== 'rejected' && <ChangePreview traffic={selected.trafficPercent ?? observation?.evidence.trafficPercent ?? rollout.trafficPercent}
          applied={applied} historical={stale || expired} resultRef={pauseResultRef} />}
      </div>
      <Feedback notice={pauseResultRef ? null : requestNotice} resultRef={resultRef} onCurrentRollout={onCurrentRollout} />
      <div className="panel-footer">
        {approved && !stale && !expired && <p>The agent can use this approval once, before <time dateTime={selected.grant?.expiresAt}>{stamp(selected.grant?.expiresAt)}</time>.</p>}
        {applied && !retryRecorded && <p>Try again to see how the console blocks reuse of the same approval.</p>}
        {pending && <button className="btn btn-quiet" disabled={disabled} onClick={() => onDecision(selected, 'reject')}>{busy === 'reject' ? 'Declining…' : 'Decline'}</button>}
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
  if (event.outcome === 'Requested') return `Agent asked to pause ${service}`
  if (event.outcome === 'Approved') return `Reviewer approved the pause for ${service}`
  if (event.outcome === 'Applied') return `Agent paused the ${service} update`
  if (event.outcome === 'Rejected') return `Reviewer declined the pause for ${service}`
  if (event.outcome === 'Already applied') return `Agent tried to pause ${service} again`
  if (event.outcome === 'Observed') return `Agent saved the ${service} error sample`
  if (event.outcome === 'Allowed') return `Agent checked the ${service} update`
  if (event.tool === 'get_rollout') return `Console blocked the agent from checking ${service}`
  return `Console blocked a ${event.actor.startsWith('reviewer-') ? 'reviewer' : 'agent'} action for ${service}`
}

const eventLabels = {
  Requested: 'Requested', Approved: 'Approved', Applied: 'Paused', Rejected: 'Declined',
  'Already applied': 'Already paused', Observed: 'Saved', Allowed: 'Read', Denied: 'Blocked',
}

const eventActions = new Map([
  ['get_rollout', 'Check the update'],
  ['add_observation', 'Save the error sample'],
  ['request_pause', 'Ask for a pause'],
  ['approve', 'Approve the request'],
  ['reject', 'Decline the request'],
  ['apply_pause', 'Pause the update'],
])

const eventReasons = {
  'Tool not allowed': 'The agent does not have permission to take this action.',
  'Target not allowed': 'The agent could not access this update.',
  'Scoped rollout read': 'The agent had permission to check this update.',
  'Observation recorded': 'The agent saved the error sample.',
  'Pause requested': 'The agent asked for a reviewer’s approval.',
  'Pause approved': 'The reviewer allowed the agent to pause the update.',
  'Pause rejected': 'The reviewer declined the request.',
  'Approved pause applied': 'The agent used the approval to pause the update.',
  'Already applied': 'The same approval can be used only once.',
  'Approval conflict': 'The agent could not use this approval.',
  'Approval expired': 'The approval was past its time limit.',
  'Rollout state conflict': 'The update had changed or was no longer in progress.',
  'Observation conflict': 'The agent could not use the saved error sample.',
  'Request conflict': 'The request was no longer ready for a decision.',
}

export function AuditView({ workspace, onCurrentRollout, footer }) {
  return <section className="guide-stage" aria-label="Demo history">
    <StageHeading title="Demo history" description="Follow the agent’s actions and the reviewer’s decisions. Open any entry to see why it happened. Newest actions come first." />
    {workspace.auditEvents.length === 0
      ? <div className="work-panel empty-audit"><h2>No activity yet</h2><p>Run the agent on Checkout to see its first actions here.</p><button className="btn btn-primary" onClick={onCurrentRollout}>Open Checkout <span aria-hidden="true">→</span></button></div>
      : <ol className="audit-list work-panel" aria-label="Demo events">
        {workspace.auditEvents.map((event, index) => ({ event, index })).reverse().map(({ event, index }) => <li className="audit-row" key={`${workspace._id}-${index}`}>
          <time className="mono audit-time" dateTime={event.time} title={new Date(event.time).toLocaleString()}>{stamp(event.time)}</time>
          <details>
            <summary><span>{eventTitle(event)}</span><Status tone={['Denied', 'Rejected', 'Already applied'].includes(event.outcome) ? 'blocked' : event.outcome === 'Applied' ? 'active' : undefined}>{eventLabels[event.outcome] ?? event.outcome}</Status></summary>
            <dl className="details-grid">
              <div><dt>Request ID</dt><dd className="mono">{event.requestId}</dd></div>
              <div><dt>Who acted</dt><dd className="mono">{event.actor}</dd></div>
              <div><dt>Action</dt><dd>{eventActions.get(event.tool) ?? event.tool}</dd></div>
              <div><dt>Update ID</dt><dd className="mono">{event.target.rolloutId}</dd></div>
              <div><dt>Why it happened</dt><dd>{Object.hasOwn(eventReasons, event.reason) ? eventReasons[event.reason] : event.reason}</dd></div>
            </dl>
          </details>
        </li>)}
      </ol>}
    <GuideFooter {...footer} />
  </section>
}
