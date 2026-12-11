import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import test from 'node:test'
import { MongoClient } from 'mongodb'
import { createApp } from './app.js'
import { createWorkspace } from './fixtures.js'

test('scoped rollout reads and audit history persist through HTTP and MongoDB', {
  skip: process.env.RUN_MONGO_TESTS !== '1',
  timeout: 15000,
}, async (context) => {
  const databaseName = `rollout_test_${randomUUID().replaceAll('-', '')}`
  const client = new MongoClient(
    process.env.MONGODB_URI ?? 'mongodb://127.0.0.1:27018/release_ledger',
    { serverSelectionTimeoutMS: 2000, monitorCommands: true },
  )
  const database = client.db(databaseName)
  let connected = false
  let server
  context.after(async () => {
    try {
      if (server) await new Promise((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve())
      })
    } finally {
      try {
        // This name is generated above, never taken from MONGODB_URI or app settings.
        if (connected) await database.dropDatabase()
      } finally {
        await client.close()
      }
    }
  })

  await client.connect()
  connected = true
  const workspaces = database.collection('workspaces')
  const workspace = createWorkspace({ id: 'agent-workspace' })
  const otherWorkspace = createWorkspace({ id: 'other-workspace' })
  const marker = {
    requestId: 'existing-marker',
    time: new Date(),
    actor: 'fixture',
    tool: 'seed',
    target: { service: 'Checkout', rolloutId: 'checkout-r42' },
    outcome: 'Allowed',
    reason: 'Existing audit history',
  }
  workspace.auditEvents.push(marker)
  await workspaces.insertMany([workspace, otherWorkspace])

  const agentToken = `integration-${randomUUID()}`
  server = createApp(database, { agentToken, workspaceId: workspace._id }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = `http://127.0.0.1:${server.address().port}/api/agent/tools`

  // Listeners collect evidence only. Assertions run after requests finish.
  let activeCapture = null
  client.on('commandStarted', (event) => {
    if (activeCapture && event.databaseName === databaseName) {
      activeCapture.started.push(event)
    }
  })
  client.on('commandSucceeded', (event) => {
    if (activeCapture) activeCapture.succeeded.push(event)
  })

  async function call(body, token = agentToken) {
    const commands = { started: [], succeeded: [] }
    activeCapture = commands
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      })
      return { status: response.status, body: await response.json(), commands }
    } finally {
      activeCapture = null
    }
  }

  const checkout = { tool: 'get_rollout', service: 'Checkout', rolloutId: 'checkout-r42' }
  const billing = { tool: 'get_rollout', service: 'Billing', rolloutId: 'billing-r17' }
  const nonAuditFields = ({ auditEvents: _auditEvents, ...fields }) => fields

  function assertScopedFind(commands, rolloutId, expectedDocuments) {
    const finds = commands.started.filter((event) => event.commandName === 'find')
    assert.equal(finds.length, 1)
    const { command, requestId } = finds[0]
    const match = { id: rolloutId, service: 'Checkout' }
    assert.equal(command.find, 'workspaces')
    assert.equal(command.filter._id, workspace._id)
    assert.ok(command.filter.expiresAt.$gt instanceof Date)
    assert.deepEqual(command.filter.rollouts, { $elemMatch: match })
    assert.deepEqual(command.projection, { _id: 0, rollouts: { $elemMatch: match } })
    const reply = commands.succeeded.find((event) => event.requestId === requestId)
    assert.ok(reply, 'the scoped find must complete successfully')
    assert.deepEqual(reply.reply.cursor.firstBatch, expectedDocuments)
  }

  function assertAuditWrite(commands, event, allowed) {
    const updates = commands.started.filter((entry) => entry.commandName === 'update')
    assert.equal(updates.length, 1)
    assert.equal(updates[0].command.update, 'workspaces')
    assert.equal(updates[0].command.updates.length, 1)
    const update = updates[0].command.updates[0]
    assert.equal(update.q._id, workspace._id)
    if (allowed) assert.ok(update.q.expiresAt.$gt instanceof Date)
    assert.deepEqual(update.u, { $push: { auditEvents: event } })
    assert.notEqual(update.upsert, true)
    assert.notEqual(update.multi, true)
  }

  function assertSafeEvent(event, result, target, outcome) {
    assert.deepEqual(Object.keys(event).sort(), [
      'actor', 'outcome', 'reason', 'requestId', 'target', 'time', 'tool',
    ])
    assert.equal(event.requestId, result.body.requestId)
    assert.match(event.requestId, /^[0-9a-f-]{36}$/)
    assert.ok(event.time instanceof Date)
    assert.equal(event.actor, 'demo-agent')
    assert.equal(event.tool, 'get_rollout')
    assert.deepEqual(event.target, { service: target.service, rolloutId: target.rolloutId })
    assert.equal(event.outcome, outcome)
    assert.equal(typeof event.reason, 'string')
    assert.ok(event.reason.length > 0 && event.reason.length <= 200)
    assert.ok(!JSON.stringify(event).includes(agentToken))
  }

  await context.test('Checkout is projected, Billing is never read, and both audits append', async () => {
    const allowed = await call(checkout)
    assert.equal(allowed.status, 200)
    assert.deepEqual(Object.keys(allowed.body).sort(), ['requestId', 'rollout'])
    assert.deepEqual(allowed.body.rollout, JSON.parse(JSON.stringify(workspace.rollouts[0])))
    assertScopedFind(allowed.commands, 'checkout-r42', [{ rollouts: [workspace.rollouts[0]] }])

    const denied = await call(billing)
    assert.equal(denied.status, 403)
    assert.deepEqual(denied.body, { requestId: denied.body.requestId, error: 'Target not allowed' })
    assert.equal(denied.commands.started.filter((event) => event.commandName === 'find').length, 0)

    const stored = await workspaces.findOne({ _id: workspace._id })
    assert.deepEqual(nonAuditFields(stored), nonAuditFields(workspace))
    assert.equal(stored.auditEvents.length, 3)
    assert.deepEqual(stored.auditEvents[0], marker)
    const [allowedEvent, deniedEvent] = stored.auditEvents.slice(1)
    assertSafeEvent(allowedEvent, allowed, checkout, 'Allowed')
    assertSafeEvent(deniedEvent, denied, billing, 'Denied')
    assert.notEqual(allowedEvent.requestId, deniedEvent.requestId)
    assertAuditWrite(allowed.commands, allowedEvent, true)
    assertAuditWrite(denied.commands, deniedEvent, false)
  })

  await context.test('a Billing ID disguised as Checkout matches no rollout', async () => {
    const spoof = { ...checkout, rolloutId: 'billing-r17' }
    const result = await call(spoof)
    assert.equal(result.status, 403)
    assert.deepEqual(result.body, { requestId: result.body.requestId, error: 'Target not allowed' })
    assertScopedFind(result.commands, 'billing-r17', [])
    const stored = await workspaces.findOne({ _id: workspace._id })
    assert.equal(stored.auditEvents.length, 4)
    assertSafeEvent(stored.auditEvents.at(-1), result, spoof, 'Denied')
    assertAuditWrite(result.commands, stored.auditEvents.at(-1), false)
    assert.deepEqual(nonAuditFields(stored), nonAuditFields(workspace))
  })

  await context.test('credentials and body fields cannot select another workspace', async () => {
    const unauthorized = await call(checkout, 'incorrect-token')
    assert.equal(unauthorized.status, 401)
    assert.deepEqual(unauthorized.commands.started, [])
    const override = await call({ ...checkout, workspaceId: otherWorkspace._id })
    assert.equal(override.status, 400)
    assert.equal(override.body.rollout, undefined)
    assert.deepEqual(override.commands.started, [])
    assert.deepEqual(await workspaces.findOne({ _id: otherWorkspace._id }), otherWorkspace)
    const stored = await workspaces.findOne({ _id: workspace._id })
    assert.equal(stored.auditEvents.length, 4)
  })

  await context.test('an expired workspace yields no rollout and records a denial', async () => {
    const expiresAt = new Date(Date.now() - 1000)
    await workspaces.updateOne({ _id: workspace._id }, { $set: { expiresAt } })
    const result = await call(checkout)
    assert.equal(result.status, 403)
    assert.deepEqual(result.body, { requestId: result.body.requestId, error: 'Target not allowed' })
    assertScopedFind(result.commands, 'checkout-r42', [])
    const stored = await workspaces.findOne({ _id: workspace._id })
    assert.equal(stored.auditEvents.length, 5)
    assertSafeEvent(stored.auditEvents.at(-1), result, checkout, 'Denied')
    assertAuditWrite(result.commands, stored.auditEvents.at(-1), false)
    assert.deepEqual(nonAuditFields(stored), { ...nonAuditFields(workspace), expiresAt })
  })
})
