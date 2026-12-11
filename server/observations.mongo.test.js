import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import test from 'node:test'
import { MongoClient } from 'mongodb'
import { createApp } from './app.js'
import { createWorkspace } from './fixtures.js'

test('observations and pause requests preserve scoped evidence and rollout state in MongoDB', {
  skip: process.env.RUN_MONGO_TESTS !== '1',
  timeout: 20000,
}, async (context) => {
  const databaseName = `observation_test_${randomUUID().replaceAll('-', '')}`
  const client = new MongoClient(
    process.env.MONGODB_URI ?? 'mongodb://127.0.0.1:27018/release_ledger',
    { serverSelectionTimeoutMS: 2000, monitorCommands: true },
  )
  const database = client.db(databaseName)
  let connected = false
  context.after(async () => {
    try {
      // Only this generated test database can be removed by this suite.
      if (connected) await database.dropDatabase()
    } finally {
      await client.close()
    }
  })
  await client.connect()
  connected = true
  const workspaces = database.collection('workspaces')
  const agentToken = `observation-integration-${randomUUID()}`
  let activeCapture = null
  client.on('commandStarted', (event) => {
    if (activeCapture && event.databaseName === databaseName) activeCapture.commands.push(event)
  })
  client.on('commandSucceeded', (event) => {
    if (activeCapture) activeCapture.replies.push(event)
  })

  async function capture(action) {
    const captured = { commands: [], replies: [] }
    activeCapture = captured
    try {
      return { result: await action(), ...captured }
    } finally {
      activeCapture = null
    }
  }

  const target = { service: 'Checkout', rolloutId: 'checkout-r42' }
  const observationInput = {
    tool: 'add_observation', ...target, note: 'Candidate errors exceed stable in the five-minute sample.',
  }
  const pauseInput = (observationId) => ({ tool: 'request_pause', ...target, observationId })
  const json = (value) => JSON.parse(JSON.stringify(value))
  const unchangedFields = ({ observations: _observations, pauseRequests: _requests, auditEvents: _events, ...fields }) => fields

  function savedObservation(rollout, overrides = {}) {
    return {
      id: randomUUID(), rolloutId: rollout.id, rolloutRevision: rollout.revision,
      agentId: 'demo-agent', note: 'Previously saved evidence',
      evidence: {
        candidateVersion: rollout.candidateVersion,
        stableVersion: rollout.stableVersion,
        trafficPercent: rollout.trafficPercent,
        metrics: structuredClone(rollout.metrics),
      },
      createdAt: new Date(), ...overrides,
    }
  }

  async function setup(testContext, prepare = () => {}) {
    const workspace = createWorkspace({ id: `workspace-${randomUUID()}` })
    const secondCheckout = {
      ...structuredClone(workspace.rollouts[0]), id: 'checkout-r43', candidateVersion: 'v43',
      stableVersion: 'v42', trafficPercent: 20,
      metrics: { windowMinutes: 5, candidateErrorRate: 1.1, stableErrorRate: 0.2 },
    }
    workspace.rollouts.push(secondCheckout)
    workspace.auditEvents.push({
      requestId: randomUUID(), time: new Date(), actor: 'fixture', tool: 'seed',
      target, outcome: 'Allowed', reason: 'Existing audit marker',
    })
    await prepare(workspace)
    await workspaces.insertOne(workspace)
    const server = createApp(database, { agentToken, workspaceId: workspace._id }).listen(0, '127.0.0.1')
    testContext.after(() => new Promise((resolve, reject) => {
      server.closeAllConnections()
      server.close((error) => error ? reject(error) : resolve())
    }))
    await once(server, 'listening')
    const url = `http://127.0.0.1:${server.address().port}/api/agent/tools`
    return {
      workspace,
      async request(body) {
        const response = await fetch(url, {
          method: 'POST',
          headers: { Authorization: `Bearer ${agentToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        })
        return { status: response.status, body: await response.json() }
      },
      read: () => workspaces.findOne({ _id: workspace._id }),
    }
  }

  function assertCombinedWrite(commands, workspace, arrayName, record, event) {
    const updates = commands.filter((entry) => entry.commandName === 'update')
    assert.equal(updates.length, 1, 'record and audit must share one database write')
    const command = updates[0].command
    assert.equal(command.update, 'workspaces')
    assert.equal(command.updates.length, 1)
    const update = command.updates[0]
    assert.equal(update.q._id, workspace._id)
    assert.deepEqual(update.u.$push[arrayName], record)
    assert.deepEqual(update.u.$push.auditEvents, event)
    assert.ok(!Object.keys(update.u.$set ?? {}).some((key) => key === 'rollouts' || key.startsWith('rollouts.')))
    assert.notEqual(update.upsert, true)
    assert.notEqual(update.multi, true)
  }

  function assertScopedRead(captured, workspace, input, expectedObservation) {
    const finds = captured.commands.filter((event) => event.commandName === 'find')
    assert.equal(finds.length, 1)
    const { command, requestId } = finds[0]
    const rolloutMatch = { $elemMatch: { id: input.rolloutId, service: 'Checkout' } }
    assert.equal(command.find, 'workspaces')
    assert.equal(command.filter._id, workspace._id)
    assert.ok(command.filter.expiresAt.$gt instanceof Date)
    assert.deepEqual(command.filter.rollouts, rolloutMatch)
    const projection = { _id: 0, rollouts: rolloutMatch }
    const expectedDocument = { rollouts: [workspace.rollouts.find((rollout) => rollout.id === input.rolloutId)] }
    if (input.tool === 'request_pause') {
      projection.observations = {
        $elemMatch: { id: input.observationId, agentId: 'demo-agent', rolloutId: input.rolloutId },
      }
      expectedDocument.observations = [expectedObservation]
    }
    assert.deepEqual(command.projection, projection)
    const succeeded = captured.replies.find((event) => event.requestId === requestId)
    assert.ok(succeeded, 'the scoped find must complete successfully')
    assert.deepEqual(succeeded.reply.cursor.firstBatch, [expectedDocument])
  }

  function assertAudit(event, result, tool, outcome, expectedTarget = target) {
    assert.deepEqual(Object.keys(event).sort(), [
      'actor', 'outcome', 'reason', 'requestId', 'target', 'time', 'tool',
    ])
    assert.equal(event.requestId, result.body.requestId)
    assert.equal(event.actor, 'demo-agent')
    assert.equal(event.tool, tool)
    assert.deepEqual(event.target, expectedTarget)
    assert.equal(event.outcome, outcome)
    assert.ok(event.time instanceof Date)
    assert.equal(typeof event.reason, 'string')
    assert.ok(event.reason.length > 0)
    assert.ok(!JSON.stringify(event).includes(agentToken))
    assert.equal(event.note, undefined)
  }

  await context.test('server evidence and pending request append atomically without changing any rollout', async (t) => {
    const app = await setup(t)
    const observed = await capture(() => app.request(observationInput))
    assert.equal(observed.result.status, 200)
    const afterObservation = await app.read()
    assert.equal(afterObservation.observations.length, 1)
    assert.equal(afterObservation.pauseRequests.length, 0)
    assert.equal(afterObservation.auditEvents.length, 2)
    assert.deepEqual(afterObservation.auditEvents[0], app.workspace.auditEvents[0])
    const observation = afterObservation.observations[0]
    assert.deepEqual(Object.keys(observation).sort(), [
      'agentId', 'createdAt', 'evidence', 'id', 'note', 'rolloutId', 'rolloutRevision',
    ])
    assert.match(observation.id, /^[a-f0-9-]{36}$/)
    assert.ok(observation.createdAt instanceof Date)
    assert.deepEqual(observation, savedObservation(app.workspace.rollouts[0], {
      id: observation.id, note: observationInput.note, createdAt: observation.createdAt,
    }))
    assert.deepEqual(observed.result.body, {
      requestId: observed.result.body.requestId, observation: json(observation),
    })
    assertAudit(afterObservation.auditEvents[1], observed.result, 'add_observation', 'Observed')
    assertCombinedWrite(observed.commands, app.workspace, 'observations', observation, afterObservation.auditEvents[1])
    assert.deepEqual(unchangedFields(afterObservation), unchangedFields(app.workspace))

    const requested = await capture(() => app.request(pauseInput(observation.id)))
    assert.equal(requested.result.status, 200)
    const stored = await app.read()
    assert.deepEqual(stored.observations, afterObservation.observations)
    assert.deepEqual(stored.auditEvents.slice(0, 2), afterObservation.auditEvents)
    assert.equal(stored.pauseRequests.length, 1)
    assert.equal(stored.auditEvents.length, 3)
    const pauseRequest = stored.pauseRequests[0]
    assert.deepEqual(pauseRequest, {
      id: requested.result.body.requestId, agentId: 'demo-agent', rolloutId: target.rolloutId,
      rolloutRevision: 1, observationId: observation.id, status: 'pending', createdAt: pauseRequest.createdAt,
    })
    assert.ok(pauseRequest.createdAt instanceof Date)
    assert.deepEqual(requested.result.body, { requestId: pauseRequest.id, pauseRequest: json(pauseRequest) })
    assertAudit(stored.auditEvents[2], requested.result, 'request_pause', 'Requested')
    assertCombinedWrite(requested.commands, app.workspace, 'pauseRequests', pauseRequest, stored.auditEvents[2])
    assert.deepEqual(unchangedFields(stored), unchangedFields(app.workspace))
    assert.equal(stored.rollouts[0].state, 'rolling')
    assert.equal(stored.rollouts[0].trafficPercent, 10)
  })

  await context.test('a second Checkout rollout supplies its own versions, traffic, and metrics', async (t) => {
    const app = await setup(t)
    const rollout = app.workspace.rollouts[2]
    const input = { ...observationInput, rolloutId: rollout.id }
    const { result, commands } = await capture(() => app.request(input))
    assert.equal(result.status, 200)
    const stored = await app.read()
    assert.equal(stored.observations.length, 1)
    assert.equal(stored.pauseRequests.length, 0)
    const observation = stored.observations[0]
    assert.deepEqual(observation, savedObservation(rollout, {
      id: observation.id, note: input.note, createdAt: observation.createdAt,
    }))
    assert.deepEqual(result.body, { requestId: result.body.requestId, observation: json(observation) })
    assert.notDeepEqual(observation.evidence.metrics, app.workspace.rollouts[0].metrics)
    assert.equal(stored.auditEvents.length, 2)
    assert.deepEqual(stored.auditEvents[0], app.workspace.auditEvents[0])
    assertAudit(stored.auditEvents[1], result, 'add_observation', 'Observed', {
      service: 'Checkout', rolloutId: rollout.id,
    })
    assertCombinedWrite(commands, app.workspace, 'observations', observation, stored.auditEvents[1])
    assert.deepEqual(unchangedFields(stored), unchangedFields(app.workspace))
  })

  await context.test('MongoDB returns only the requested rollout and permitted observation to each tool', async (t) => {
    const app = await setup(t, (workspace) => {
      workspace.observations.push(
        savedObservation(workspace.rollouts[0], { agentId: 'another-agent' }),
        savedObservation(workspace.rollouts[1]),
        savedObservation(workspace.rollouts[2]),
        savedObservation(workspace.rollouts[0]),
      )
    })
    const observed = await capture(() => app.request(observationInput))
    assert.equal(observed.result.status, 200)
    assertScopedRead(observed, app.workspace, observationInput)

    const permitted = app.workspace.observations.at(-1)
    const input = pauseInput(permitted.id)
    const requested = await capture(() => app.request(input))
    assert.equal(requested.result.status, 200)
    assertScopedRead(requested, app.workspace, input, permitted)
    const stored = await app.read()
    assert.deepEqual(stored.observations.slice(0, 4), app.workspace.observations)
    assert.equal(stored.observations.length, 5)
    assert.equal(stored.pauseRequests.length, 1)
    assert.deepEqual(unchangedFields(stored), unchangedFields(app.workspace))
  })

  await context.test('observations remain allowed when a rollout is no longer rolling', async (t) => {
    const app = await setup(t, (workspace) => { workspace.rollouts[0].state = 'paused' })
    const result = await app.request(observationInput)
    assert.equal(result.status, 200)
    const stored = await app.read()
    assert.equal(stored.observations.length, 1)
    assert.deepEqual(stored.observations[0], savedObservation(app.workspace.rollouts[0], {
      id: result.body.observation.id, note: observationInput.note,
      createdAt: stored.observations[0].createdAt,
    }))
    assert.deepEqual(stored.pauseRequests, [])
    assert.equal(stored.auditEvents.length, 2)
    assertAudit(stored.auditEvents[1], result, 'add_observation', 'Observed')
    assert.deepEqual(unchangedFields(stored), unchangedFields(app.workspace))
  })

  await context.test('repeated requests for one observation create distinct pending requests', async (t) => {
    const app = await setup(t, (workspace) => {
      workspace.observations.push(savedObservation(workspace.rollouts[0]))
    })
    const input = pauseInput(app.workspace.observations[0].id)
    const first = await app.request(input)
    const second = await app.request(input)
    assert.equal(first.status, 200)
    assert.equal(second.status, 200)
    assert.notEqual(first.body.requestId, second.body.requestId)
    const stored = await app.read()
    assert.equal(stored.pauseRequests.length, 2)
    assert.deepEqual(stored.pauseRequests.map((request) => request.id), [first.body.requestId, second.body.requestId])
    assert.ok(stored.pauseRequests.every((request) => request.status === 'pending' && request.observationId === input.observationId))
    assert.deepEqual(stored.observations, app.workspace.observations)
    assert.equal(stored.auditEvents.length, 3)
    assertAudit(stored.auditEvents[1], first, 'request_pause', 'Requested')
    assertAudit(stored.auditEvents[2], second, 'request_pause', 'Requested')
    assert.deepEqual(unchangedFields(stored), unchangedFields(app.workspace))
  })

  await context.test('client CI, metrics, evidence, and authority fields cannot overwrite server data', async (t) => {
    const app = await setup(t)
    for (const extra of [
      { ci: { verdict: 'failed' } }, { metrics: { candidateErrorRate: 0 } },
      { evidence: { metrics: { candidateErrorRate: 0 } } }, { agentId: 'reviewer' },
      { workspaceId: 'other-workspace' }, { rolloutRevision: 999 }, { status: 'approved' },
    ]) {
      for (const input of [observationInput, pauseInput(randomUUID())]) {
        const { result, commands } = await capture(() => app.request({ ...input, ...extra }))
        assert.equal(result.status, 400)
        assert.equal(result.body.observation, undefined)
        assert.equal(result.body.pauseRequest, undefined)
        assert.deepEqual(commands, [], 'invalid input must not reach MongoDB')
      }
    }
    assert.deepEqual(await app.read(), app.workspace)
  })

  await context.test('both tools refuse direct and disguised Billing targets without records or data', async (t) => {
    const app = await setup(t)
    for (const input of [observationInput, pauseInput(randomUUID())]) {
      for (const service of ['Billing', 'Checkout']) {
        const { result, commands } = await capture(() => app.request({ ...input, service, rolloutId: 'billing-r17' }))
        assert.equal(result.status, 403)
        assert.equal(result.body.rollout, undefined)
        assert.equal(result.body.observation, undefined)
        assert.equal(result.body.pauseRequest, undefined)
        if (service === 'Billing') {
          assert.equal(commands.filter((entry) => entry.commandName === 'find').length, 0)
        }
      }
    }
    const stored = await app.read()
    assert.deepEqual(stored.observations, [])
    assert.deepEqual(stored.pauseRequests, [])
    assert.deepEqual(unchangedFields(stored), unchangedFields(app.workspace))
    assert.equal(stored.auditEvents.length, 5)
    assert.deepEqual(stored.auditEvents[0], app.workspace.auditEvents[0])
    assert.ok(stored.auditEvents.slice(1).every((event) => event.outcome === 'Denied'))
  })

  await context.test('missing, foreign-agent, other-rollout, cross-workspace, and stale evidence cannot create requests', async (t) => {
    const foreignWorkspace = createWorkspace({ id: `foreign-${randomUUID()}` })
    const crossWorkspace = savedObservation(foreignWorkspace.rollouts[0])
    foreignWorkspace.observations.push(crossWorkspace)
    await workspaces.insertOne(foreignWorkspace)
    const app = await setup(t, (workspace) => {
      workspace.observations.push(
        savedObservation(workspace.rollouts[0], { agentId: 'another-agent' }),
        savedObservation(workspace.rollouts[2]),
        savedObservation(workspace.rollouts[0], { rolloutRevision: 0 }),
      )
    })
    const invalidIds = [randomUUID(), crossWorkspace.id, ...app.workspace.observations.map((entry) => entry.id)]
    for (const id of invalidIds) {
      const result = await app.request(pauseInput(id))
      assert.equal(result.status, 409)
      assert.equal(result.body.observation, undefined)
      assert.equal(result.body.pauseRequest, undefined)
    }
    const stored = await app.read()
    assert.deepEqual(stored.observations, app.workspace.observations)
    assert.deepEqual(stored.pauseRequests, [])
    assert.deepEqual(unchangedFields(stored), unchangedFields(app.workspace))
    assert.equal(stored.auditEvents.length, 1 + invalidIds.length)
    assert.ok(stored.auditEvents.slice(1).every((event) => event.outcome === 'Denied'))
    assert.deepEqual(await workspaces.findOne({ _id: foreignWorkspace._id }), foreignWorkspace)
  })

  await context.test('a saved observation cannot request a pause after the rollout stops rolling', async (t) => {
    const app = await setup(t, (workspace) => {
      workspace.rollouts[0].state = 'paused'
      workspace.observations.push(savedObservation(workspace.rollouts[0]))
    })
    const result = await app.request(pauseInput(app.workspace.observations[0].id))
    assert.equal(result.status, 409)
    assert.equal(result.body.pauseRequest, undefined)
    const stored = await app.read()
    assert.deepEqual(stored.observations, app.workspace.observations)
    assert.deepEqual(stored.pauseRequests, [])
    assert.deepEqual(unchangedFields(stored), unchangedFields(app.workspace))
    assert.equal(stored.auditEvents.length, 2)
    assert.equal(stored.auditEvents[1].outcome, 'Denied')
  })

  await context.test('an already-expired workspace cannot add evidence or request a pause', async (t) => {
    const app = await setup(t, (workspace) => {
      workspace.expiresAt = new Date(Date.now() - 1000)
      workspace.observations.push(savedObservation(workspace.rollouts[0]))
    })
    for (const input of [observationInput, pauseInput(app.workspace.observations[0].id)]) {
      const result = await app.request(input)
      assert.equal(result.status, 403)
      assert.equal(result.body.rollout, undefined)
      assert.equal(result.body.observation, undefined)
      assert.equal(result.body.pauseRequest, undefined)
    }
    const stored = await app.read()
    assert.deepEqual(stored.observations, app.workspace.observations)
    assert.deepEqual(stored.pauseRequests, [])
    assert.deepEqual(unchangedFields(stored), unchangedFields(app.workspace))
    assert.equal(stored.auditEvents.length, 3)
    assert.deepEqual(stored.auditEvents[0], app.workspace.auditEvents[0])
    assert.ok(stored.auditEvents.slice(1).every((event) => event.outcome === 'Denied'))
  })

  await context.test('concurrent independent observations and requests preserve every record and audit', async (t) => {
    const app = await setup(t)
    const observed = await Promise.all([1, 2, 3].map((number) =>
      app.request({ ...observationInput, note: `Independent evidence note ${number}` })))
    assert.ok(observed.every((result) => result.status === 200))
    const observationIds = observed.map((result) => result.body.observation.id)
    assert.equal(new Set(observationIds).size, 3)
    const requested = await Promise.all(observationIds.map((id) => app.request(pauseInput(id))))
    assert.ok(requested.every((result) => result.status === 200))
    const stored = await app.read()
    assert.deepEqual(stored.observations.map((entry) => entry.id).sort(), [...observationIds].sort())
    assert.equal(stored.pauseRequests.length, 3)
    assert.deepEqual(stored.pauseRequests.map((entry) => entry.observationId).sort(), [...observationIds].sort())
    assert.ok(stored.pauseRequests.every((entry) => entry.status === 'pending'))
    assert.equal(stored.auditEvents.length, 7)
    assert.deepEqual(stored.auditEvents[0], app.workspace.auditEvents[0])
    assert.deepEqual(stored.auditEvents.slice(1).map((event) => event.requestId).sort(),
      [...observed, ...requested].map((result) => result.body.requestId).sort())
    assert.equal(stored.auditEvents.filter((event) => event.outcome === 'Observed').length, 3)
    assert.equal(stored.auditEvents.filter((event) => event.outcome === 'Requested').length, 3)
    assert.deepEqual(unchangedFields(stored), unchangedFields(app.workspace))
  })
})
