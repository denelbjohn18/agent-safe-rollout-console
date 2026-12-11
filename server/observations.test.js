import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { createApp } from './app.js'
import { createWorkspace } from './fixtures.js'

const agentToken = 'observation-test-token'
const rollout = createWorkspace().rollouts[0]
const observation = {
  id: 'saved-observation', rolloutId: rollout.id, rolloutRevision: rollout.revision,
  agentId: 'demo-agent', note: 'Candidate errors are elevated.',
  evidence: {
    candidateVersion: rollout.candidateVersion, stableVersion: rollout.stableVersion,
    trafficPercent: rollout.trafficPercent, metrics: rollout.metrics,
  },
  createdAt: new Date(),
}
const observeInput = { tool: 'add_observation', service: 'Checkout', rolloutId: rollout.id, note: observation.note }
const pauseInput = { tool: 'request_pause', service: 'Checkout', rolloutId: rollout.id, observationId: observation.id }
const persisted = { acknowledged: true, matchedCount: 1, modifiedCount: 1 }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

function databaseDouble(overrides = {}) {
  const finds = []
  const writes = []
  return {
    finds, writes,
    collection(name) {
      assert.equal(name, 'workspaces')
      return {
        async findOne(filter, options) {
          finds.push({ filter, options })
          return overrides.findOne
            ? overrides.findOne(filter, options)
            : { rollouts: [rollout], observations: [observation] }
        },
        async updateOne(filter, update) {
          writes.push({ filter, update })
          return overrides.updateOne ? overrides.updateOne(filter, update) : persisted
        },
      }
    },
  }
}

async function serve(context, database) {
  const server = createApp(database, { agentToken, workspaceId: 'observation-workspace' }).listen(0, '127.0.0.1')
  context.after(() => new Promise((resolve) => {
    server.closeAllConnections()
    server.close(resolve)
  }))
  await once(server, 'listening')
  return (body, token = agentToken) => fetch(`http://127.0.0.1:${server.address().port}/api/agent/tools`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

test('observation tools reject invalid credentials, notes, authority, and CI/evidence overrides before database access', async (context) => {
  const request = await serve(context, { collection() { assert.fail('invalid input reached database') } })
  for (const input of [observeInput, pauseInput]) {
    assert.equal((await request(input, 'invalid-token')).status, 401)
    for (const extra of [
      { ci: { verdict: 'failed' } }, { metrics: { candidateErrorRate: 0 } },
      { evidence: {} }, { agentId: 'reviewer' }, { workspaceId: 'other' },
      { rolloutRevision: 999 }, { status: 'approved' },
    ]) {
      assert.equal((await request({ ...input, ...extra })).status, 400)
    }
  }
  for (const note of ['', '   ', null, {}, 'x'.repeat(2001)]) {
    assert.equal((await request({ ...observeInput, note })).status, 400)
  }
  const { note: _note, ...missingNote } = observeInput
  assert.equal((await request(missingNote)).status, 400)
  for (const observationId of ['', { $ne: null }, 'x'.repeat(129)]) {
    assert.equal((await request({ ...pauseInput, observationId })).status, 400)
  }
})

test('both new tools deny Billing before querying rollout or observation data', async (context) => {
  const database = databaseDouble({ findOne() { assert.fail('Billing data queried') } })
  const request = await serve(context, database)
  for (const input of [observeInput, pauseInput]) {
    const response = await request({ ...input, service: 'Billing', rolloutId: 'billing-r17' })
    assert.equal(response.status, 403)
    const body = await response.json()
    assert.deepEqual(body, { requestId: body.requestId, error: 'Target not allowed' })
    assert.equal(database.writes.at(-1).update.$push.auditEvents.outcome, 'Denied')
  }
  assert.equal(database.finds.length, 0)
})

test('each new record and its sanitized audit share one guarded append', async (context) => {
  for (const [input, recordKey, responseKey, outcome] of [
    [{ ...observeInput, note: `  ${observation.note}  ` }, 'observations', 'observation', 'Observed'],
    [pauseInput, 'pauseRequests', 'pauseRequest', 'Requested'],
  ]) {
    const database = databaseDouble()
    const request = await serve(context, database)
    const response = await request(input)
    assert.equal(response.status, 200)
    const body = await response.json()
    assert.deepEqual(Object.keys(body).sort(), [responseKey, 'requestId'].sort())
    assert.equal(database.writes.length, 1)
    const { filter, update } = database.writes[0]
    assert.equal(filter._id, 'observation-workspace')
    assert.ok(filter.expiresAt.$gt instanceof Date)
    assert.equal(filter.rollouts.$elemMatch.id, rollout.id)
    assert.equal(filter.rollouts.$elemMatch.service, 'Checkout')
    assert.equal(filter.rollouts.$elemMatch.revision, rollout.revision)
    assert.deepEqual(Object.keys(update), ['$push'])
    assert.deepEqual(Object.keys(update.$push).sort(), ['auditEvents', recordKey].sort())
    const record = update.$push[recordKey]
    const event = update.$push.auditEvents
    assert.match(body.requestId, uuid)
    assert.match(record.id, uuid)
    assert.deepEqual(body[responseKey], JSON.parse(JSON.stringify(record)))
    assert.equal(record.agentId, 'demo-agent')
    assert.equal(record.rolloutId, rollout.id)
    assert.equal(record.rolloutRevision, rollout.revision)
    assert.ok(record.createdAt instanceof Date)
    assert.equal(event.requestId, body.requestId)
    assert.equal(event.outcome, outcome)
    assert.equal(event.actor, 'demo-agent')
    assert.deepEqual(event.target, { service: 'Checkout', rolloutId: rollout.id })
    assert.deepEqual(Object.keys(event).sort(), ['actor', 'outcome', 'reason', 'requestId', 'target', 'time', 'tool'])
    assert.ok(!JSON.stringify(event).includes(observation.note))
    assert.ok(!JSON.stringify(event).includes(agentToken))
    if (recordKey === 'observations') {
      assert.notEqual(record.id, body.requestId)
      assert.equal(record.note, observation.note)
      assert.deepEqual(record.evidence, observation.evidence)
    } else {
      assert.equal(record.id, body.requestId)
      assert.equal(record.status, 'pending')
      assert.equal(record.observationId, observation.id)
      assert.equal(filter.rollouts.$elemMatch.state, 'rolling')
      assert.deepEqual(filter.observations.$elemMatch, {
        id: observation.id, rolloutId: rollout.id, rolloutRevision: rollout.revision, agentId: 'demo-agent',
      })
    }
  }
})

test('a note at the 2,000-unit boundary is accepted intact', async (context) => {
  const request = await serve(context, databaseDouble())
  const note = 'x'.repeat(2000)
  const response = await request({ ...observeInput, note })
  assert.equal(response.status, 200)
  assert.equal((await response.json()).observation.note, note)
})

test('new tools wait for the combined record/audit write before responding', { timeout: 3000 }, async (context) => {
  for (const input of [observeInput, pauseInput]) {
    let release
    let started
    const gate = new Promise((resolve) => { release = resolve })
    const entered = new Promise((resolve) => { started = resolve })
    const request = await serve(context, databaseDouble({ async updateOne() {
      started()
      await gate
      return persisted
    } }))
    let finished = false
    const pending = request(input).then((response) => { finished = true; return response })
    try {
      await Promise.race([entered, pending.then(() => assert.fail('response preceded write'))])
      await new Promise((resolve) => setTimeout(resolve, 30))
      assert.equal(finished, false)
    } finally { release() }
    assert.equal((await pending).status, 200)
  }
})

test('write failures withhold newly created observations and requests', async (context) => {
  for (const input of [observeInput, pauseInput]) {
    for (const updateOne of [
      () => { throw new Error('private database details') },
      () => ({ ...persisted, acknowledged: false }),
      () => ({ ...persisted, modifiedCount: 0 }),
    ]) {
      const request = await serve(context, databaseDouble({ updateOne }))
      const response = await request(input)
      assert.equal(response.status, 503)
      const body = await response.json()
      assert.deepEqual(body, { requestId: body.requestId, error: 'Rollout service unavailable' })
    }
  }
})

test('revision changes during conditional writes withhold records and append only a denial', async (context) => {
  for (const input of [observeInput, pauseInput]) {
    let readTime
    let revisionChanged = false
    const database = databaseDouble({
      async findOne(filter) {
        readTime ??= filter.expiresAt.$gt
        await new Promise((resolve) => setTimeout(resolve, 10))
        return {
          rollouts: [{ ...rollout, revision: revisionChanged ? rollout.revision + 1 : rollout.revision }],
          observations: [observation],
        }
      },
      updateOne(filter, update) {
        if (update.$push.observations || update.$push.pauseRequests) {
          assert.ok(filter.expiresAt.$gt > readTime)
          revisionChanged = true
          return { ...persisted, matchedCount: 0, modifiedCount: 0 }
        }
        assert.equal(update.$push.auditEvents.outcome, 'Denied')
        return persisted
      },
    })
    const request = await serve(context, database)
    const response = await request(input)
    assert.equal(response.status, 409)
    const body = await response.json()
    assert.deepEqual(Object.keys(body).sort(), ['error', 'requestId'])
    assert.equal(database.writes.length, 2)
  }
})

test('expiry during conditional writes returns a safe denial without a created record', async (context) => {
  for (const input of [observeInput, pauseInput]) {
    let expired = false
    const database = databaseDouble({
      findOne() { return expired ? null : { rollouts: [rollout], observations: [observation] } },
      updateOne(_filter, update) {
        if (update.$push.observations || update.$push.pauseRequests) {
          expired = true
          return { ...persisted, matchedCount: 0, modifiedCount: 0 }
        }
        assert.equal(update.$push.auditEvents.outcome, 'Denied')
        return persisted
      },
    })
    const request = await serve(context, database)
    const response = await request(input)
    assert.equal(response.status, 403)
    const body = await response.json()
    assert.deepEqual(body, { requestId: body.requestId, error: 'Target not allowed' })
    assert.equal(database.writes.length, 2)
  }
})

test('unexplained conditional misses and malformed stored revisions fail closed', async (context) => {
  for (const input of [observeInput, pauseInput]) {
    const noMatch = databaseDouble({ updateOne: () => ({ ...persisted, matchedCount: 0, modifiedCount: 0 }) })
    const noMatchRequest = await serve(context, noMatch)
    assert.equal((await noMatchRequest(input)).status, 503)
    assert.equal(noMatch.writes.length, 1)

    for (const revision of [undefined, '1', -1, 1.5]) {
      const malformed = databaseDouble({
        findOne: () => ({ rollouts: [{ ...rollout, revision }], observations: [observation] }),
      })
      const request = await serve(context, malformed)
      const response = await request(input)
      assert.equal(response.status, 503)
      const body = await response.json()
      assert.deepEqual(body, { requestId: body.requestId, error: 'Rollout service unavailable' })
      assert.equal(malformed.writes.length, 0)
    }
  }
})

test('pause races classify changed state and missing or mismatched evidence with a persisted denial', async (context) => {
  for (const [current, reason] of [
    [{ rollouts: [{ ...rollout, state: 'paused' }], observations: [observation] }, 'Rollout state conflict'],
    [{ rollouts: [rollout], observations: [] }, 'Observation conflict'],
    [{ rollouts: [rollout], observations: [{ ...observation, agentId: 'another-agent' }] }, 'Observation conflict'],
  ]) {
    let changed = false
    const database = databaseDouble({
      findOne: () => changed ? current : { rollouts: [rollout], observations: [observation] },
      updateOne(_filter, update) {
        if (update.$push.pauseRequests) {
          changed = true
          return { ...persisted, matchedCount: 0, modifiedCount: 0 }
        }
        return persisted
      },
    })
    const request = await serve(context, database)
    const response = await request(pauseInput)
    const body = await response.json()
    assert.equal(response.status, 409)
    assert.deepEqual(body, { requestId: body.requestId, error: reason })
    assert.equal(database.finds.length, 2)
    assert.equal(database.writes.length, 2)
    assert.deepEqual(Object.keys(database.writes[1].update.$push), ['auditEvents'])
    assert.equal(database.writes[1].update.$push.auditEvents.outcome, 'Denied')
    assert.equal(database.writes[1].update.$push.auditEvents.reason, reason)
  }
})

test('classification read errors and failed denial audits return 503 without retrying the record write', async (context) => {
  for (const input of [observeInput, pauseInput]) {
    for (const failure of ['classification-read', 'denial-throws', 'denial-unacknowledged', 'denial-unmatched']) {
      let changed = false
      const database = databaseDouble({
        findOne() {
          if (!changed) return { rollouts: [rollout], observations: [observation] }
          if (failure === 'classification-read') throw new Error('private database details')
          return null
        },
        updateOne(_filter, update) {
          if (update.$push.observations || update.$push.pauseRequests) {
            changed = true
            return { ...persisted, matchedCount: 0, modifiedCount: 0 }
          }
          if (failure === 'denial-throws') throw new Error('private database details')
          return failure === 'denial-unacknowledged'
            ? { acknowledged: false }
            : { ...persisted, matchedCount: 0, modifiedCount: 0 }
        },
      })
      const request = await serve(context, database)
      const response = await request(input)
      const body = await response.json()
      assert.equal(response.status, 503)
      assert.deepEqual(body, { requestId: body.requestId, error: 'Rollout service unavailable' })
      assert.equal(database.finds.length, 2)
      assert.equal(database.writes.length, failure === 'classification-read' ? 1 : 2)
      assert.equal(database.writes.filter(({ update }) => update.$push.observations || update.$push.pauseRequests).length, 1)
    }
  }
})
