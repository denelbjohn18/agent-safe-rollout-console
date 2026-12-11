import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'
import { MongoClient } from 'mongodb'

const mongoUri = process.env.MONGODB_URI ?? 'mongodb://127.0.0.1:27018/release_ledger'
const workspaceId = process.env.AGENT_WORKSPACE_ID ?? 'local-demo'
const agentToken = process.env.AGENT_TOKEN
const apiUrl = process.env.API_URL ?? 'http://127.0.0.1:3001'
const client = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 2000 })
const target = { service: 'Checkout', rolloutId: 'checkout-r42' }
const note = 'Candidate errors are elevated in the five-minute sample.'

function same(actual, expected, message) {
  assert.ok(isDeepStrictEqual(actual, expected), message)
}

function checkId(value, message) {
  assert.ok(typeof value === 'string' && value.length > 0, message)
}

function checkTime(value, startedAt, message) {
  assert.ok(value instanceof Date && value >= startedAt && value <= new Date(), message)
}

async function callTool(input) {
  const response = await fetch(new URL('/api/agent/tools', apiUrl), {
    method: 'POST',
    headers: {
      authorization: `Bearer ${agentToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(5000),
  })
  return { status: response.status, body: await response.json() }
}

try {
  assert.ok(agentToken?.trim(), 'Set AGENT_TOKEN before running the live check.')
  await client.connect()
  const workspaces = client.db().collection('workspaces')
  const before = await workspaces.findOne({ _id: workspaceId })
  assert.ok(before, 'Seed the configured workspace before running the live check.')
  assert.ok(before.expiresAt instanceof Date && before.expiresAt > new Date(),
    'The workspace has expired; seed a fresh AGENT_WORKSPACE_ID and restart the API with it.')
  for (const field of ['rollouts', 'observations', 'pauseRequests', 'auditEvents']) {
    assert.ok(Array.isArray(before[field]), `The workspace must contain a ${field} array.`)
  }
  const checkout = before.rollouts.find((rollout) => rollout.id === target.rolloutId)
  assert.ok(checkout, 'The workspace must contain the Checkout fixture.')
  same({
    service: checkout.service,
    candidateVersion: checkout.candidateVersion,
    stableVersion: checkout.stableVersion,
    state: checkout.state,
    trafficPercent: checkout.trafficPercent,
    revision: checkout.revision,
    verdict: checkout.ci?.verdict,
    metrics: checkout.metrics,
  }, {
    service: 'Checkout',
    candidateVersion: 'v42',
    stableVersion: 'v41',
    state: 'rolling',
    trafficPercent: 10,
    revision: 1,
    verdict: 'passed',
    metrics: { windowMinutes: 5, candidateErrorRate: 5.2, stableErrorRate: 0.4 },
  }, 'Checkout must be the active, CI-passed fixture before the check.')
  assert.ok(checkout.ci.checkedAt instanceof Date, 'Checkout CI must have a persisted check time.')

  const health = await fetch(new URL('/api/health', apiUrl), { signal: AbortSignal.timeout(5000) })
  assert.equal(health.status, 200, 'The API health check must return 200.')
  same(await health.json(), { database: 'connected' }, 'The API must report MongoDB connected.')

  const observationInput = { tool: 'add_observation', ...target, note }
  const ciOverride = await callTool({ ...observationInput, ci: { verdict: 'failed' } })
  assert.equal(ciOverride.status, 400, 'An agent attempt to set CI fields must return 400.')
  same(await workspaces.findOne({ _id: workspaceId }), before,
    'The rejected CI override must leave the entire workspace unchanged.')

  const startedAt = new Date()
  const observed = await callTool(observationInput)
  assert.equal(observed.status, 200, 'Adding the observation must return 200.')
  checkId(observed.body.requestId, 'The observation response must contain a request ID.')
  const observation = observed.body.observation
  assert.ok(observation, 'The observation response must contain the saved observation.')
  checkId(observation.id, 'The observation must have an ID.')
  checkTime(new Date(observation.createdAt), startedAt, 'The observation must have a fresh creation time.')
  const expectedObservation = {
    id: observation.id,
    rolloutId: target.rolloutId,
    rolloutRevision: checkout.revision,
    agentId: 'demo-agent',
    note,
    evidence: {
      candidateVersion: checkout.candidateVersion,
      stableVersion: checkout.stableVersion,
      trafficPercent: checkout.trafficPercent,
      metrics: checkout.metrics,
    },
    createdAt: observation.createdAt,
  }
  same(observed.body, { requestId: observed.body.requestId, observation: expectedObservation },
    'The observation must contain only server-bound identity, rollout revision, note, and fixture evidence.')

  const requested = await callTool({ tool: 'request_pause', ...target, observationId: observation.id })
  assert.equal(requested.status, 200, 'Requesting a pause must return 200.')
  checkId(requested.body.requestId, 'The pause response must contain a request ID.')
  assert.notEqual(requested.body.requestId, observed.body.requestId, 'Each operation needs a unique request ID.')
  const pauseRequest = requested.body.pauseRequest
  assert.ok(pauseRequest, 'The pause response must contain the saved pause request.')
  checkTime(new Date(pauseRequest.createdAt), startedAt, 'The pause request must have a fresh creation time.')
  const expectedPause = {
    id: requested.body.requestId,
    agentId: 'demo-agent',
    rolloutId: target.rolloutId,
    rolloutRevision: checkout.revision,
    observationId: observation.id,
    status: 'pending',
    createdAt: pauseRequest.createdAt,
  }
  same(requested.body, { requestId: requested.body.requestId, pauseRequest: expectedPause },
    'The pause request must bind the saved observation, agent, and exact rollout revision in pending status.')

  const after = await workspaces.findOne({ _id: workspaceId })
  assert.ok(after, 'The workspace must remain present after the check.')
  same({ ...after, observations: before.observations, pauseRequests: before.pauseRequests, auditEvents: before.auditEvents },
    before, 'Observing and requesting a pause must leave all rollouts, CI, traffic, and other workspace data unchanged.')
  for (const [field, expected] of [
    ['observations', { ...expectedObservation, createdAt: new Date(observation.createdAt) }],
    ['pauseRequests', { ...expectedPause, createdAt: new Date(pauseRequest.createdAt) }],
  ]) {
    assert.equal(after[field].length, before[field].length + 1,
      `The check must append exactly one ${field} record; run without concurrent agent calls.`)
    same(after[field].slice(0, before[field].length), before[field], `Existing ${field} must remain unchanged.`)
    same(after[field].at(-1), expected, `MongoDB must persist the exact returned ${field} record.`)
  }
  assert.equal(after.auditEvents.length, before.auditEvents.length + 2,
    'The two successful calls must append exactly two audit events; run without concurrent agent calls.')
  same(after.auditEvents.slice(0, before.auditEvents.length), before.auditEvents,
    'Existing audit history must remain unchanged.')

  const events = after.auditEvents.slice(before.auditEvents.length)
  for (const [result, tool, outcome] of [
    [observed, 'add_observation', 'Observed'],
    [requested, 'request_pause', 'Requested'],
  ]) {
    const event = events.find((item) => item.requestId === result.body.requestId)
    assert.ok(event, `MongoDB must contain the ${outcome} audit outcome.`)
    same(Object.keys(event).sort(), ['actor', 'outcome', 'reason', 'requestId', 'target', 'time', 'tool'],
      'Audit events must contain only sanitized audit fields.')
    assert.equal(event.actor, 'demo-agent', 'Audit actors must use the server-resolved agent identity.')
    assert.equal(event.tool, tool, 'Audit events must identify the requested tool.')
    same(event.target, target, 'Audit events must identify the validated Checkout target.')
    assert.equal(event.outcome, outcome, 'Audit events must record the correct outcome.')
    checkTime(event.time, startedAt, 'Audit events must have fresh persisted server timestamps.')
    assert.ok(typeof event.reason === 'string' && event.reason.length > 0 && event.reason.length <= 200,
      'Audit events must contain a short reason.')
    const serialized = JSON.stringify(event)
    assert.ok(!serialized.includes(agentToken), 'Audit events must never contain the agent token.')
    assert.ok(!serialized.includes(note), 'Audit events must not copy the raw observation note.')
  }

  console.log('PASS: The agent CI override returned 400 and left the workspace unchanged.')
  console.log('PASS: MongoDB stored fixture-bound evidence, one pending pause request, and both audit outcomes.')
  console.log('PASS: Checkout remains rolling at 10% with CI passed; existing data and audit history are preserved.')
} catch (error) {
  const message = error.code === 'ERR_ASSERTION'
    ? error.message
    : 'HTTP or MongoDB verification failed; confirm the local API, database, and configuration.'
  console.error(`Check failed: ${agentToken ? message.replaceAll(agentToken, '[redacted]') : message}`)
  process.exitCode = 1
} finally {
  await client.close()
}
