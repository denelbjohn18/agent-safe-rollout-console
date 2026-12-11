import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'
import { MongoClient } from 'mongodb'

const mongoUri = process.env.MONGODB_URI ?? 'mongodb://127.0.0.1:27018/release_ledger'
const workspaceId = process.env.AGENT_WORKSPACE_ID ?? 'local-demo'
const agentToken = process.env.AGENT_TOKEN
const accessCode = process.env.DEMO_ACCESS_CODE
const apiUrl = process.env.API_URL ?? 'http://127.0.0.1:3001'
const appOrigin = process.env.APP_ORIGIN ?? 'http://127.0.0.1:5173'
const client = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 2000 })
const secrets = [agentToken, accessCode, process.env.SESSION_SECRET].filter(Boolean)
const target = { service: 'Checkout', rolloutId: 'checkout-r42' }

function same(actual, expected, message) {
  assert.ok(isDeepStrictEqual(actual, expected), message)
}

async function request(path, { body, cookie, authorization } = {}) {
  const response = await fetch(new URL(path, apiUrl), {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json', origin: appOrigin }),
      ...(cookie ? { cookie } : {}),
      ...(authorization ? { authorization } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(5000),
  })
  const cookieValue = response.headers.get('set-cookie')?.split(';')[0]
  if (cookieValue) secrets.push(cookieValue)
  return { status: response.status, body: await response.json(), cookie: cookieValue }
}

async function readSession(cookie) {
  const result = await request('/api/reviewer/workspace', { cookie })
  assert.equal(result.status, 200, 'The reviewer session must read its workspace.')
  assert.ok(result.body.workspace?._id, 'The session response must identify its assigned workspace.')
  return result.body.workspace
}

async function signIn() {
  const result = await request('/api/reviewer/sign-in', { body: { accessCode } })
  assert.equal(result.status, 200, 'Reviewer sign-in must succeed with the configured demo access code.')
  assert.ok(result.cookie, 'Sign-in must set a reviewer session cookie.')
  return { cookie: result.cookie, workspace: await readSession(result.cookie) }
}

try {
  assert.ok(agentToken?.trim(), 'Set AGENT_TOKEN before running the live check.')
  assert.ok(accessCode?.trim(), 'Set DEMO_ACCESS_CODE before running the live check.')
  await client.connect()
  const workspaces = client.db().collection('workspaces')
  const existing = await workspaces.findOne({ _id: workspaceId })
  assert.ok(existing, 'Seed the configured agent workspace before running the live check.')

  const first = await signIn()
  const second = await signIn()
  assert.notEqual(first.workspace._id, second.workspace._id, 'Independent sign-ins need separate workspaces.')
  assert.notEqual(first.workspace._id, workspaceId, 'Reviewer sign-in must not reuse the configured agent workspace.')
  assert.notEqual(second.workspace._id, workspaceId, 'Each reviewer needs an isolated fixture workspace.')
  const original = await workspaces.findOne({ _id: first.workspace._id })
  const secondBefore = await workspaces.findOne({ _id: second.workspace._id })
  assert.ok(original && secondBefore, 'Both reviewer workspaces must persist in MongoDB.')
  const originalCheckout = original.rollouts.find((rollout) => rollout.id === target.rolloutId)
  assert.ok(originalCheckout, 'The fresh reviewer workspace must contain Checkout.')
  same({ state: originalCheckout.state, traffic: originalCheckout.trafficPercent, revision: originalCheckout.revision },
    { state: 'rolling', traffic: 10, revision: 1 }, 'The reviewer must start with the rolling 10% fixture.')

  const run = await request('/api/reviewer/demo/run', { cookie: first.cookie, body: {} })
  assert.equal(run.status, 200, 'The fixed demo-agent scenario must succeed.')
  assert.ok(Array.isArray(run.body.results), 'The scenario must return its individual tool outcomes.')
  same(run.body.results.map((result) => result.status), [403, 200, 200, 200],
    'The scenario must deny Billing, read Checkout, observe it, and request a pause.')
  const pauseRequest = run.body.results.at(-1).body.pauseRequest
  assert.ok(pauseRequest?.id, 'The scenario must return its saved pause request.')
  assert.equal(pauseRequest.status, 'pending', 'The scenario must leave its request pending.')
  const decisionPath = `/api/reviewer/requests/${encodeURIComponent(pauseRequest.id)}/decision`
  const decisionBody = { decision: 'approve', rolloutRevision: originalCheckout.revision }
  const pending = await workspaces.findOne({ _id: first.workspace._id })
  same(pending.rollouts, original.rollouts, 'Requesting a pause must not change any rollout.')

  const agentApproval = await request(decisionPath, {
    authorization: `Bearer ${agentToken}`, body: decisionBody,
  })
  assert.equal(agentApproval.status, 401, 'An agent bearer credential must not authorize reviewer approval.')
  same(await workspaces.findOne({ _id: first.workspace._id }), pending,
    'An unauthenticated approval attempt must leave the workspace unchanged.')

  const approval = await request(decisionPath, { cookie: first.cookie, body: decisionBody })
  assert.equal(approval.status, 200, 'The authenticated reviewer must be able to approve the pending request.')
  const approved = await workspaces.findOne({ _id: first.workspace._id })
  same(approved.rollouts, original.rollouts, 'Approval must leave the rollout rolling at 10% with CI unchanged.')
  const approvedRequest = approved.pauseRequests.find((item) => item.id === pauseRequest.id)
  assert.equal(approvedRequest?.status, 'approved', 'MongoDB must store approval before apply.')
  assert.ok(approvedRequest.decidedAt instanceof Date, 'The decision must have a persisted server timestamp.')
  assert.ok(approvedRequest.reviewerId && approvedRequest.reviewerId !== 'demo-agent',
    'The reviewer must have an identity distinct from the agent.')
  same(approvedRequest.grant, {
    agentId: 'demo-agent', action: 'pause', rolloutId: target.rolloutId, rolloutRevision: originalCheckout.revision,
    expiresAt: new Date(approvedRequest.decidedAt.getTime() + 5 * 60 * 1000), consumedAt: null,
  }, 'The stored grant must bind this agent, action, rollout, revision, and a five-minute expiry.')

  const applies = await Promise.all(Array.from({ length: 6 }, () => request('/api/reviewer/demo/apply', {
    cookie: first.cookie, body: { requestId: pauseRequest.id },
  })))
  assert.equal(applies.filter((result) => result.status === 200).length, 1,
    'Concurrent apply calls must produce exactly one success.')
  const retries = applies.filter((result) => result.status !== 200)
  assert.equal(retries.length, 5, 'Every competing apply must be refused.')
  for (const result of retries) {
    assert.equal(result.status, 409, 'A competing or repeated apply must return 409.')
    assert.equal(result.body.error, 'Already applied', 'The competing apply must identify the consumed request.')
  }

  const applied = await workspaces.findOne({ _id: first.workspace._id })
  const checkout = applied.rollouts.find((rollout) => rollout.id === target.rolloutId)
  same(checkout, { ...originalCheckout, state: 'paused', revision: originalCheckout.revision + 1 },
    'Apply must only pause Checkout and advance its revision once, preserving traffic, CI, metrics, and versions.')
  same(applied.rollouts.filter((rollout) => rollout.id !== target.rolloutId),
    original.rollouts.filter((rollout) => rollout.id !== target.rolloutId), 'Other rollouts must remain unchanged.')
  same(applied.observations, approved.observations, 'Applying a pause must preserve its evidence.')
  assert.equal(applied.pauseRequests.length, 1, 'Retries must not create more pause requests.')
  const appliedRequest = applied.pauseRequests[0]
  assert.equal(appliedRequest.status, 'applied', 'The request must be marked applied.')
  assert.ok(appliedRequest.appliedAt instanceof Date, 'The request must have a persisted application time.')
  same(appliedRequest.grant, { ...approvedRequest.grant, consumedAt: appliedRequest.appliedAt },
    'The same grant must be consumed at the application time.')
  same(applied.auditEvents.slice(0, approved.auditEvents.length), approved.auditEvents,
    'Application and retries must preserve existing audit history.')
  const lifecycle = ['Requested', 'Approved', 'Applied'].map((outcome) => {
    const matches = applied.auditEvents.filter((event) => event.requestId === pauseRequest.id && event.outcome === outcome)
    assert.equal(matches.length, 1, `MongoDB must contain exactly one ${outcome} event for this request.`)
    assert.ok(matches[0].time instanceof Date, `${outcome} must have a persisted server timestamp.`)
    same(matches[0].target, target, `${outcome} must identify the exact Checkout rollout.`)
    return matches[0]
  })
  assert.ok(lifecycle[0].time <= lifecycle[1].time && lifecycle[1].time <= lifecycle[2].time,
    'Requested, Approved, and Applied must be separate events in chronological order.')
  assert.equal(applied.auditEvents.filter((event) => event.outcome === 'Applied').length, 1,
    'The entire workspace must contain exactly one Applied event.')
  const auditText = JSON.stringify(applied.auditEvents)
  for (const secret of secrets) assert.ok(!auditText.includes(secret), 'Audit history must not contain credentials or cookies.')
  same(await workspaces.findOne({ _id: second.workspace._id }), secondBefore,
    'The second reviewer workspace must remain unchanged by the first reviewer.')
  same(await workspaces.findOne({ _id: workspaceId }), existing,
    'The configured agent workspace must remain unchanged by reviewer demo actions.')

  const reset = await request('/api/reviewer/reset', { cookie: first.cookie, body: {} })
  assert.equal(reset.status, 200, 'Reset must create a fresh workspace for the current reviewer.')
  assert.ok(reset.cookie, 'Reset must rotate the reviewer session cookie.')
  assert.notEqual(reset.cookie, first.cookie, 'Reset must replace the old reviewer session.')
  const fresh = await readSession(reset.cookie)
  assert.notEqual(fresh._id, first.workspace._id, 'Reset must switch away from the prior workspace.')
  assert.notEqual(fresh._id, second.workspace._id, 'Reset must not reuse another reviewer workspace.')
  assert.equal((await request('/api/reviewer/workspace', { cookie: first.cookie })).status, 401,
    'The old session cookie must stop authorizing reads after reset.')
  const oldApply = await request('/api/reviewer/demo/apply', {
    cookie: reset.cookie, body: { requestId: pauseRequest.id },
  })
  assert.ok(oldApply.status === 403 || oldApply.status === 409,
    'The new session workspace must not authorize an old workspace request.')
  assert.equal(oldApply.body.rollout, undefined, 'An old request must not expose the previous rollout.')
  assert.equal(oldApply.body.pauseRequest, undefined, 'An old request must not expose its stored approval.')
  const freshStored = await workspaces.findOne({ _id: fresh._id })
  assert.equal(freshStored.pauseRequests.length, 0, 'The reset workspace must contain no previous pause requests.')
  assert.equal(freshStored.observations.length, 0, 'The reset workspace must contain no previous observations.')
  assert.equal(freshStored.rollouts[0].state, 'rolling', 'The reset workspace must start rolling.')
  assert.equal(freshStored.rollouts[0].trafficPercent, 10, 'The reset workspace must start at 10% traffic.')
  same(await workspaces.findOne({ _id: first.workspace._id }), applied,
    'Reset must preserve the original workspace and its audit history.')
  same(await workspaces.findOne({ _id: second.workspace._id }), secondBefore,
    'Reset and replay must not affect the other reviewer workspace.')
  same(await workspaces.findOne({ _id: workspaceId }), existing,
    'The configured agent workspace must remain intact throughout this check.')

  console.log('PASS: Isolated reviewer sign-ins can approve; the agent credential cannot approve.')
  console.log('PASS: Approval kept Checkout rolling at 10%; six concurrent apply calls produced one pause and one Applied event.')
  console.log('PASS: MongoDB preserved traffic, CI, metrics, evidence, audit history, and other workspaces.')
  console.log('PASS: Reset rotated the session and isolated old requests while preserving prior data.')
} catch (error) {
  let message = error.code === 'ERR_ASSERTION'
    ? error.message
    : 'HTTP or MongoDB verification failed; confirm the local API, database, and reviewer configuration.'
  for (const secret of secrets) message = message.replaceAll(secret, '[redacted]')
  console.error(`Check failed: ${message}`)
  process.exitCode = 1
} finally {
  await client.close()
}
