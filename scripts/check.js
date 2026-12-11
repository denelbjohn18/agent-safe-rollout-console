import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'
import { MongoClient } from 'mongodb'

const mongoUri = process.env.MONGODB_URI ?? 'mongodb://127.0.0.1:27018/release_ledger'
const workspaceId = process.env.AGENT_WORKSPACE_ID ?? 'local-demo'
const agentToken = process.env.AGENT_TOKEN
const apiUrl = process.env.API_URL ?? 'http://127.0.0.1:3001'
const client = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 2000 })

function same(actual, expected, message) {
  assert.ok(isDeepStrictEqual(actual, expected), message)
}

async function readRollout(service, rolloutId) {
  const response = await fetch(new URL('/api/agent/tools', apiUrl), {
    method: 'POST',
    headers: {
      authorization: `Bearer ${agentToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ tool: 'get_rollout', service, rolloutId }),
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
  assert.ok(Array.isArray(before.rollouts) && Array.isArray(before.auditEvents),
    'The configured workspace must contain rollouts and auditEvents arrays.')

  const checkout = before.rollouts.find((rollout) => rollout.id === 'checkout-r42')
  const billing = before.rollouts.find((rollout) => rollout.id === 'billing-r17')
  assert.ok(checkout && billing, 'The workspace must contain Checkout and Billing fixtures.')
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
  }, 'Checkout must match the first-milestone fixture before the check.')
  assert.ok(checkout.ci.checkedAt instanceof Date, 'The Checkout CI check needs a persisted timestamp.')
  assert.equal(billing.service, 'Billing', 'The Billing fixture must belong to Billing.')
  assert.notEqual(billing.candidateVersion, checkout.candidateVersion,
    'Billing must have a distinct candidate version.')

  const health = await fetch(new URL('/api/health', apiUrl), {
    signal: AbortSignal.timeout(5000),
  })
  assert.equal(health.status, 200, 'The API health check must return 200.')
  same(await health.json(), { database: 'connected' }, 'The API must report MongoDB connected.')

  const startedAt = new Date()
  const denied = await readRollout('Billing', 'billing-r17')
  assert.equal(denied.status, 403, 'Billing must return 403.')
  assert.ok(typeof denied.body.requestId === 'string' && denied.body.requestId.length > 0,
    'The Billing response must contain a request ID.')
  same(denied.body, { requestId: denied.body.requestId, error: 'Target not allowed' },
    'Billing must return only its request ID and a safe denial message.')

  const allowed = await readRollout('Checkout', 'checkout-r42')
  assert.equal(allowed.status, 200, 'Checkout must return 200.')
  assert.ok(typeof allowed.body.requestId === 'string' && allowed.body.requestId.length > 0,
    'The Checkout response must contain a request ID.')
  assert.notEqual(allowed.body.requestId, denied.body.requestId, 'Each request needs a unique ID.')
  same(allowed.body, {
    requestId: allowed.body.requestId,
    rollout: JSON.parse(JSON.stringify(checkout)),
  }, 'Checkout must return only its request ID and the matching persisted rollout.')

  const after = await workspaces.findOne({ _id: workspaceId })
  assert.ok(after, 'The workspace must remain present after the check.')
  same(after.rollouts, before.rollouts, 'Both read attempts must leave all rollout fields unchanged.')
  assert.equal(after.auditEvents.length, before.auditEvents.length + 2,
    'The two requests must append exactly two audit events; run the check without concurrent agent calls.')
  same(after.auditEvents.slice(0, before.auditEvents.length), before.auditEvents,
    'Previously stored audit events must remain unchanged.')

  const events = after.auditEvents.slice(before.auditEvents.length)
  for (const [result, service, rolloutId, outcome] of [
    [denied, 'Billing', 'billing-r17', 'Denied'],
    [allowed, 'Checkout', 'checkout-r42', 'Allowed'],
  ]) {
    const event = events.find((item) => item.requestId === result.body.requestId)
    assert.ok(event, `MongoDB must contain the ${service} request outcome.`)
    same(Object.keys(event).sort(), ['actor', 'outcome', 'reason', 'requestId', 'target', 'time', 'tool'],
      'Audit events must contain only the sanitized audit fields.')
    assert.equal(event.actor, 'demo-agent', 'Audit actors must use the server-resolved agent identity.')
    assert.equal(event.tool, 'get_rollout', 'Audit events must identify get_rollout.')
    same(event.target, { service, rolloutId }, 'Audit events must identify the validated target.')
    assert.equal(event.outcome, outcome, 'Audit events must record the correct outcome.')
    assert.ok(event.time instanceof Date && event.time >= startedAt && event.time <= new Date(),
      'Audit events must contain a fresh server timestamp.')
    assert.ok(typeof event.reason === 'string' && event.reason.length > 0 && event.reason.length <= 200,
      'Audit events must contain a short reason.')
    assert.ok(!JSON.stringify(event).includes(agentToken), 'Audit events must never contain the agent token.')
  }

  console.log('PASS: API and MongoDB are healthy.')
  console.log('PASS: Checkout returned its fixture; Billing returned 403 without rollout data.')
  console.log('PASS: MongoDB stored both sanitized audit outcomes and preserved all rollout data.')
} catch (error) {
  const message = error.code === 'ERR_ASSERTION'
    ? error.message
    : 'HTTP or MongoDB verification failed; confirm the local API, database, and configuration.'
  console.error(`Check failed: ${agentToken ? message.replaceAll(agentToken, '[redacted]') : message}`)
  process.exitCode = 1
} finally {
  await client.close()
}
