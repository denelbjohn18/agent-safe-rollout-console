import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { createApp } from './app.js'
import { createWorkspace } from './fixtures.js'

test('reports MongoDB health and returns 503 when MongoDB fails', async (context) => {
  let databaseAvailable = true
  const database = {
    async command(query) {
      assert.deepEqual(query, { ping: 1 })
      if (!databaseAvailable) throw new Error('Database unavailable')
    },
  }

  const server = createApp(database).listen(0, '127.0.0.1')
  context.after(() => server.close())
  await once(server, 'listening')
  const healthUrl = `http://127.0.0.1:${server.address().port}/api/health`

  const connected = await fetch(healthUrl)
  assert.equal(connected.status, 200)
  assert.deepEqual(await connected.json(), { database: 'connected' })

  databaseAvailable = false
  const unavailable = await fetch(healthUrl)
  assert.equal(unavailable.status, 503)
  assert.deepEqual(await unavailable.json(), { database: 'unavailable' })
})

const agentToken = 'test-agent-token'
const checkoutInput = { tool: 'get_rollout', service: 'Checkout', rolloutId: 'checkout-r42' }
const billingInput = { ...checkoutInput, service: 'Billing', rolloutId: 'billing-r17' }
const checkout = createWorkspace().rollouts[0]
const persisted = { acknowledged: true, matchedCount: 1, modifiedCount: 1 }

function databaseDouble(overrides = {}) {
  const finds = []
  const writes = []
  return {
    finds,
    writes,
    collection(name) {
      assert.equal(name, 'workspaces')
      return {
        async findOne(filter, options) {
          finds.push({ filter, options })
          return overrides.findOne ? overrides.findOne(filter, options) : { rollouts: [checkout] }
        },
        async updateOne(filter, update) {
          writes.push({ filter, update })
          return overrides.updateOne ? overrides.updateOne(filter, update) : persisted
        },
      }
    },
  }
}

async function serve(context, database, config = { agentToken, workspaceId: 'test-workspace' }) {
  const server = createApp(database, config).listen(0, '127.0.0.1')
  context.after(() => new Promise((resolve) => {
    server.closeAllConnections()
    server.close(resolve)
  }))
  await once(server, 'listening')
  const url = `http://127.0.0.1:${server.address().port}/api/agent/tools`
  return (input = checkoutInput, options = {}) => fetch(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${agentToken}`, 'content-type': 'application/json' },
    body: JSON.stringify(input),
    ...options,
  })
}

test('rejects missing, invalid, or malformed credentials before database access', async (context) => {
  const database = { collection() { assert.fail('unauthenticated database access') } }
  const request = await serve(context, database)
  for (const authorization of [undefined, 'Bearer wrong', 'Bearer', 'Basic test', `Bearer ${agentToken} extra`]) {
    const headers = { 'content-type': 'application/json' }
    if (authorization !== undefined) headers.authorization = authorization
    const response = await request(checkoutInput, { headers, body: '{malformed' })
    assert.equal(response.status, 401)
    assert.deepEqual(await response.json(), { error: 'Unauthorized' })
  }
  for (const token of [undefined, '', '   ']) {
    const unconfigured = await serve(context, database, { agentToken: token })
    assert.equal((await unconfigured()).status, 401)
  }
})

test('rejects malformed, oversized, and authority-overriding input before database access', async (context) => {
  const request = await serve(context, { collection() { assert.fail('invalid input reached database') } })
  for (const input of [
    null, [], {}, { ...checkoutInput, rolloutId: { $ne: null } },
    { ...checkoutInput, service: '' }, { ...checkoutInput, rolloutId: 'x'.repeat(129) },
    { ...checkoutInput, actor: 'reviewer' }, { ...checkoutInput, workspaceId: 'other' },
    { ...checkoutInput, permissions: ['Billing'] }, { ...checkoutInput, ci: { verdict: 'failed' } },
  ]) {
    const response = await request(input)
    assert.equal(response.status, 400)
    assert.deepEqual(await response.json(), { error: 'Invalid input' })
  }
  for (const body of ['{malformed', JSON.stringify({ ...checkoutInput, extra: 'x'.repeat(9000) })]) {
    assert.equal((await request(undefined, { body })).status, 400)
  }
})

test('reads only the paired Checkout target and persists a sanitized Allowed event', async (context) => {
  const database = databaseDouble()
  const request = await serve(context, database)
  const response = await request()
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.deepEqual(body, { requestId: body.requestId, rollout: JSON.parse(JSON.stringify(checkout)) })
  assert.match(body.requestId, /^[a-f0-9-]{36}$/)
  assert.equal(database.finds.length, 1)
  const { filter, options } = database.finds[0]
  assert.equal(filter._id, 'test-workspace')
  assert.ok(filter.expiresAt.$gt instanceof Date)
  assert.deepEqual(filter.rollouts, { $elemMatch: { id: 'checkout-r42', service: 'Checkout' } })
  assert.deepEqual(options.projection, { _id: 0, rollouts: filter.rollouts })
  assert.equal(database.writes.length, 1)
  const write = database.writes[0]
  assert.equal(write.filter._id, 'test-workspace')
  assert.ok(write.filter.expiresAt.$gt >= filter.expiresAt.$gt)
  const event = write.update.$push.auditEvents
  assert.deepEqual(event, {
    requestId: body.requestId,
    time: event.time,
    actor: 'demo-agent',
    tool: 'get_rollout',
    target: { service: 'Checkout', rolloutId: 'checkout-r42' },
    outcome: 'Allowed',
    reason: 'Scoped rollout read',
  })
  assert.ok(event.time instanceof Date)
  assert.ok(!JSON.stringify(event).includes(agentToken))
})

test('denies Billing and unsupported tools with an audit but no rollout read', async (context) => {
  const database = databaseDouble({ findOne() { assert.fail('disallowed target queried') } })
  const request = await serve(context, database)
  for (const [input, error] of [[billingInput, 'Target not allowed'], [{ ...checkoutInput, tool: 'delete_rollout' }, 'Tool not allowed']]) {
    const response = await request(input)
    assert.equal(response.status, 403)
    const body = await response.json()
    assert.deepEqual(body, { requestId: body.requestId, error })
    const write = database.writes.at(-1)
    assert.deepEqual(write.filter, { _id: 'test-workspace' })
    assert.equal(write.update.$push.auditEvents.outcome, 'Denied')
    assert.equal(write.update.$push.auditEvents.requestId, body.requestId)
  }
  assert.equal(database.finds.length, 0)
})

test('unmatched scoped targets are denied without an unscoped fallback', async (context) => {
  const database = databaseDouble({ findOne: () => null })
  const request = await serve(context, database)
  for (const rolloutId of ['billing-r17', 'unknown']) {
    const response = await request({ ...checkoutInput, rolloutId })
    assert.equal(response.status, 403)
    const body = await response.json()
    assert.deepEqual(body, { requestId: body.requestId, error: 'Target not allowed' })
    assert.deepEqual(database.finds.at(-1).filter.rollouts.$elemMatch, { id: rolloutId, service: 'Checkout' })
    assert.equal(database.writes.at(-1).update.$push.auditEvents.outcome, 'Denied')
  }
  assert.equal(database.finds.length, 2)
})

test('withholds both HTTP outcomes until the audit write finishes', { timeout: 3000 }, async (context) => {
  for (const input of [checkoutInput, billingInput]) {
    let releaseWrite
    let notifyWrite
    const started = new Promise((resolve) => { notifyWrite = resolve })
    const gate = new Promise((resolve) => { releaseWrite = resolve })
    const database = databaseDouble({ async updateOne() { notifyWrite(); await gate; return persisted } })
    const request = await serve(context, database)
    let responseFinished = false
    const pending = request(input).then((response) => { responseFinished = true; return response })
    try {
      await Promise.race([started, pending.then(() => assert.fail('response arrived before audit started'))])
      await new Promise((resolve) => setTimeout(resolve, 30))
      assert.equal(responseFinished, false)
    } finally { releaseWrite() }
    assert.equal((await pending).status, input.service === 'Checkout' ? 200 : 403)
  }
})

test('audit errors and unacknowledged or unmatched writes never return rollout data', async (context) => {
  for (const input of [checkoutInput, billingInput]) {
    for (const updateOne of [
      () => { throw new Error('private database details') },
      () => ({ ...persisted, acknowledged: false }),
      () => ({ ...persisted, matchedCount: 0 }),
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

test('read failure and workspace expiry during a read withhold rollout data', async (context) => {
  const failedDatabase = databaseDouble({ findOne() { throw new Error('private database details') } })
  const failedRequest = await serve(context, failedDatabase)
  assert.equal((await failedRequest()).status, 503)
  assert.equal(failedDatabase.writes.length, 0)

  let readAt
  const expiredDatabase = databaseDouble({
    async findOne(filter) {
      readAt = filter.expiresAt.$gt
      await new Promise((resolve) => setTimeout(resolve, 10))
      return { rollouts: [checkout] }
    },
    updateOne(filter) {
      assert.ok(filter.expiresAt.$gt > readAt, 'expiry must be rechecked at audit time')
      return { ...persisted, matchedCount: 0, modifiedCount: 0 }
    },
  })
  const expiredRequest = await serve(context, expiredDatabase)
  const response = await expiredRequest()
  assert.equal(response.status, 503)
  const body = await response.json()
  assert.deepEqual(body, { requestId: body.requestId, error: 'Rollout service unavailable' })
})
