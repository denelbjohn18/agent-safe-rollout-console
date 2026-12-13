import assert from 'node:assert/strict'
import { once } from 'node:events'
import { request as httpRequest } from 'node:http'
import test from 'node:test'
import express from 'express'
import { installReviewerRoutes } from './reviewer.js'

const settings = {
  sessionSecret: 'test-session-secret', appOrigin: 'http://127.0.0.1:5173',
}
const provisioningLimit = 30

function memoryDatabase() {
  const stored = { workspaces: new Map(), reviewerSessions: new Map() }
  const calls = []
  const matches = (document, filter) => Object.entries(filter).every(([key, value]) =>
    value && typeof value === 'object' && '$gt' in value ? document[key] > value.$gt : document[key] === value)
  return {
    stored,
    calls,
    collection(name) {
      assert.ok(Object.hasOwn(stored, name))
      return {
        async insertOne(document) {
          calls.push({ name, operation: 'insertOne', document: structuredClone(document) })
          stored[name].set(document._id, structuredClone(document))
          return { acknowledged: true, insertedId: document._id }
        },
        async findOne(filter) {
          calls.push({ name, operation: 'findOne', filter })
          const document = [...stored[name].values()].find((item) => matches(item, filter))
          return document ? structuredClone(document) : null
        },
        async updateOne(filter, update) {
          calls.push({ name, operation: 'updateOne', filter, update })
          const document = [...stored[name].values()].find((item) => matches(item, filter))
          if (!document) return { acknowledged: true, matchedCount: 0, modifiedCount: 0 }
          assert.ok(update.$set, 'this test double only supports session rotation')
          Object.assign(document, structuredClone(update.$set))
          return { acknowledged: true, matchedCount: 1, modifiedCount: 1 }
        },
      }
    },
  }
}

async function serve(context, database, config = settings) {
  const app = express()
  installReviewerRoutes(app, database, config)
  const server = app.listen(0, '127.0.0.1')
  context.after(() => new Promise((resolve) => {
    server.closeAllConnections()
    server.close(resolve)
  }))
  await once(server, 'listening')
  return (path, { method = 'GET', body, headers = {}, cookie } = {}) => fetch(
    `http://127.0.0.1:${server.address().port}/api/reviewer${path}`,
    {
      method,
      headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(cookie ? { cookie } : {}), ...headers },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    },
  )
}

async function signIn(request, origin = settings.appOrigin) {
  const response = await request('/sign-in', {
    method: 'POST', body: {}, headers: { origin },
  })
  assert.equal(response.status, 200)
  const setCookie = response.headers.get('set-cookie')
  return { cookie: setCookie.split(';')[0], setCookie, body: await response.json() }
}

test('missing reviewer configuration fails closed without database access', async (context) => {
  const database = { collection() { assert.fail('unconfigured reviewer database access') } }
  for (const config of [{}, { ...settings, sessionSecret: '' },
    { ...settings, appOrigin: 'https://example.com/path' }]) {
    const request = await serve(context, database, config)
    assert.equal((await request('/workspace')).status, 503)
    assert.equal((await request('/sign-in', {
      method: 'POST', body: {}, headers: { origin: settings.appOrigin },
    })).status, 503)
  }
})

test('a demo start body held open cannot bypass a throttle reached by concurrent requests', { timeout: 5000 }, async (context) => {
  const database = memoryDatabase()
  const app = express()
  let entered
  const pendingBody = new Promise((resolve) => { entered = resolve })
  app.use((request, _response, next) => {
    if (request.get('x-delayed-body')) entered()
    next()
  })
  installReviewerRoutes(app, database, settings)
  const server = app.listen(0, '127.0.0.1')
  context.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve) }))
  await once(server, 'listening')
  const body = JSON.stringify({})
  let complete
  const response = new Promise((resolve, reject) => {
    complete = httpRequest({
      hostname: '127.0.0.1', port: server.address().port, path: '/api/reviewer/sign-in', method: 'POST',
      headers: { origin: settings.appOrigin, 'content-type': 'application/json',
        'content-length': Buffer.byteLength(body), 'x-delayed-body': 'true' },
    }, (result) => { result.resume(); resolve(result.statusCode) })
    complete.on('error', reject)
    complete.write(body.slice(0, 1))
  })
  await pendingBody
  for (let attempt = 0; attempt < provisioningLimit; attempt += 1) {
    const started = await fetch(`http://127.0.0.1:${server.address().port}/api/reviewer/sign-in`, {
      method: 'POST', headers: { origin: settings.appOrigin, 'content-type': 'application/json' },
      body,
    })
    assert.equal(started.status, 200)
    await started.arrayBuffer()
  }
  complete.end(body.slice(1))
  assert.equal(await response, 429)
  assert.equal(database.stored.reviewerSessions.size, provisioningLimit)
})

test('every reviewer POST requires the exact configured Origin before database access', async (context) => {
  const database = { collection() { assert.fail('cross-origin database access') } }
  const request = await serve(context, database)
  for (const path of ['/sign-in', '/reset', '/requests/request-1/decision', '/demo/run', '/demo/apply']) {
    for (const headers of [{}, { origin: 'https://attacker.example' },
      { origin: 'null', 'x-forwarded-origin': settings.appOrigin },
      { origin: `${settings.appOrigin}/` }]) {
      const response = await request(path, { method: 'POST', body: {}, headers })
      assert.equal(response.status, 403)
      assert.deepEqual(await response.json(), { error: 'Origin not allowed' })
    }
  }
})

test('starting the demo creates isolated persistent sessions and secure configured cookie flags', async (context) => {
  const database = memoryDatabase()
  const request = await serve(context, database)
  const first = await signIn(request)
  const second = await signIn(request)
  assert.notEqual(first.body.workspace._id, second.body.workspace._id)
  assert.match(first.cookie, /^rollout_session=[a-f0-9]{64}\.[a-f0-9]{64}$/)
  for (const flag of ['HttpOnly', 'SameSite=Strict', 'Path=/api/reviewer', 'Max-Age=86400']) {
    assert.ok(first.setCookie.includes(flag))
  }
  assert.ok(!first.setCookie.includes('Secure'))
  assert.equal(database.stored.reviewerSessions.size, 2)
  for (const session of database.stored.reviewerSessions.values()) {
    assert.match(session.reviewerId, /^reviewer-[a-f0-9-]{36}$/)
    assert.equal(session.expiresAt - session.createdAt, 86_400_000)
    assert.ok(database.stored.workspaces.has(session.workspaceId))
  }
  for (const signedIn of [first, second]) {
    const response = await request('/workspace', { cookie: signedIn.cookie })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.deepEqual(await response.json(), signedIn.body)
  }
  const httpsRequest = await serve(context, memoryDatabase(), { ...settings, appOrigin: 'https://console.example' })
  const secure = await signIn(httpsRequest, 'https://console.example')
  assert.ok(secure.setCookie.includes('Secure'), 'configured HTTPS must set Secure even behind a local proxy')
})

test('reviewer access rejects bearer-only, tampered, duplicate, and expired sessions', async (context) => {
  const database = memoryDatabase()
  const request = await serve(context, database)
  const signedIn = await signIn(request)
  const tampered = signedIn.cookie.slice(0, -1) + (signedIn.cookie.endsWith('0') ? '1' : '0')
  for (const options of [
    {}, { headers: { authorization: 'Bearer agent-token' } },
    { cookie: tampered }, { cookie: `${signedIn.cookie}; ${signedIn.cookie}` },
  ]) {
    assert.equal((await request('/workspace', options)).status, 401)
  }
  const session = [...database.stored.reviewerSessions.values()][0]
  session.expiresAt = new Date(Date.now() - 1)
  assert.equal((await request('/workspace', { cookie: signedIn.cookie })).status, 401)
})

test('reset rotates the session credential and preserves the previous workspace', async (context) => {
  const database = memoryDatabase()
  const request = await serve(context, database)
  const signedIn = await signIn(request)
  const oldWorkspace = structuredClone(database.stored.workspaces.get(signedIn.body.workspace._id))
  const response = await request('/reset', {
    method: 'POST', cookie: signedIn.cookie, headers: { origin: settings.appOrigin }, body: {},
  })
  assert.equal(response.status, 200)
  const newCookie = response.headers.get('set-cookie').split(';')[0]
  const { workspace } = await response.json()
  assert.notEqual(newCookie, signedIn.cookie)
  assert.notEqual(workspace._id, oldWorkspace._id)
  assert.equal(database.stored.reviewerSessions.size, 1)
  assert.deepEqual(database.stored.workspaces.get(oldWorkspace._id), oldWorkspace)
  assert.equal((await request('/workspace', { cookie: signedIn.cookie })).status, 401)
  const active = await request('/workspace', { cookie: newCookie })
  assert.equal(active.status, 200)
  assert.equal((await active.json()).workspace._id, workspace._id)
  const rotation = database.calls.find((call) => call.operation === 'updateOne')
  assert.equal(rotation.name, 'reviewerSessions')
  assert.ok(rotation.filter.sessionId)
  assert.ok(rotation.filter.expiresAt.$gt instanceof Date)
})

test('demo starts and resets share a provisioning limit that forwarded IP headers cannot bypass', async (context) => {
  const database = memoryDatabase()
  const request = await serve(context, database)
  const { cookie } = await signIn(request)
  const reset = await request('/reset', {
    method: 'POST', cookie, body: {}, headers: { origin: settings.appOrigin },
  })
  assert.equal(reset.status, 200)
  const activeCookie = reset.headers.get('set-cookie').split(';')[0]
  await reset.arrayBuffer()
  for (let attempt = 2; attempt < provisioningLimit; attempt += 1) {
    const response = await request('/sign-in', {
      method: 'POST', body: {},
      headers: {
        origin: settings.appOrigin,
        'x-forwarded-for': `192.0.2.${attempt}`,
        'x-vercel-forwarded-for': `198.51.100.${attempt}`,
      },
    })
    assert.equal(response.status, 200)
    await response.arrayBuffer()
  }
  for (const path of ['/sign-in', '/reset']) {
    const limited = await request(path, {
      method: 'POST', cookie: activeCookie, body: {}, headers: { origin: settings.appOrigin },
    })
    assert.equal(limited.status, 429)
    assert.deepEqual(await limited.json(), { error: 'Too many demo requests' })
    assert.ok(Number(limited.headers.get('retry-after')) > 0)
    assert.equal(limited.headers.get('set-cookie'), null)
  }
  assert.equal(database.stored.workspaces.size, provisioningLimit)
  assert.equal((await request('/workspace', { cookie: activeCookie })).status, 200)
})

test('starting the demo accepts only an empty JSON object', async (context) => {
  const database = { collection() { assert.fail('invalid demo start database access') } }
  const request = await serve(context, database)
  for (const body of [undefined, [], null, { accessCode: 'obsolete' }, { workspaceId: 'other-workspace' }]) {
    const response = await request('/sign-in', { method: 'POST', body, headers: { origin: settings.appOrigin } })
    assert.equal(response.status, 400)
    assert.equal(response.headers.get('set-cookie'), null)
  }
})

test('extra client authority fields fail before workspace mutations', async (context) => {
  const database = memoryDatabase()
  const request = await serve(context, database)
  const signedIn = await signIn(request)
  const mutationsBefore = database.calls.filter((call) => call.operation !== 'findOne').length
  for (const [path, body] of [
    ['/reset', { workspaceId: 'other-workspace' }],
    ['/demo/run', { service: 'Billing' }],
    ['/demo/run', { candidateErrorRate: 5.2, requestCount: 1000, stableErrorRate: 0 }],
    ['/demo/run', { candidateErrorRate: 5.2, requestCount: 1000, recommendation: 'recommend_pause' }],
    ['/demo/apply', { requestId: 'request-1', workspaceId: 'other-workspace' }],
    ['/requests/request-1/decision', { decision: 'approve', rolloutRevision: 1, reviewerId: 'other-reviewer' }],
  ]) {
    const response = await request(path, {
      method: 'POST', cookie: signedIn.cookie, headers: { origin: settings.appOrigin }, body,
    })
    assert.equal(response.status, 400)
  }
  assert.equal(database.calls.filter((call) => call.operation !== 'findOne').length, mutationsBefore)
})

test('the reviewer demo rejects malformed simulated samples before dispatch', async (context) => {
  const database = memoryDatabase()
  const request = await serve(context, database)
  const { cookie } = await signIn(request)
  const callsBefore = database.calls.length
  for (const body of [
    { candidateErrorRate: 5.2 }, { requestCount: 1000 },
    { candidateErrorRate: '5.2', requestCount: 1000 }, { candidateErrorRate: -1, requestCount: 1000 },
    { candidateErrorRate: 101, requestCount: 1000 }, { candidateErrorRate: 5.2, requestCount: -1 },
    { candidateErrorRate: 5.2, requestCount: 1000.5 }, { candidateErrorRate: 5.2, requestCount: '1000' },
    ...[-1, 101, 25.5, '25', null].map((trafficPercent) => ({ candidateErrorRate: 5.2, requestCount: 1000, trafficPercent })),
  ]) {
    const response = await request('/demo/run', {
      method: 'POST', cookie, headers: { origin: settings.appOrigin }, body,
    })
    assert.equal(response.status, 400)
    assert.deepEqual(await response.json(), { error: 'Invalid input' })
  }
  assert.ok(database.calls.slice(callsBefore).every(({ name, operation }) =>
    name === 'reviewerSessions' && operation === 'findOne'))
})

test('an unacknowledged demo start write never returns a session cookie', async (context) => {
  const request = await serve(context, {
    collection(name) {
      assert.equal(name, 'workspaces', 'unconfirmed workspace must not create a session')
      return { async insertOne() { return { acknowledged: false } } }
    },
  })
  const response = await request('/sign-in', {
    method: 'POST', body: {}, headers: { origin: settings.appOrigin },
  })
  assert.equal(response.status, 503)
  assert.equal(response.headers.get('set-cookie'), null)
})

function decisionDatabase(updateOne) {
  const database = memoryDatabase()
  const collection = database.collection.bind(database)
  const writes = []
  const reads = []
  const pauseRequest = {
    id: 'request-1', agentId: 'demo-agent', rolloutId: 'checkout-r42', rolloutRevision: 1,
    observationId: 'observation-1', status: 'pending', createdAt: new Date(),
  }
  database.collection = (name) => {
    const original = collection(name)
    if (name !== 'workspaces') return original
    return {
      ...original,
      async findOne(filter, options) {
        if (!filter.pauseRequests) return original.findOne(filter, options)
        reads.push({ filter, options })
        return { pauseRequests: [structuredClone(pauseRequest)] }
      },
      async updateOne(filter, update, options) {
        const write = { filter, update, options }
        writes.push(write)
        return updateOne ? updateOne(write, writes.length) : { acknowledged: true, matchedCount: 1, modifiedCount: 1 }
      },
    }
  }
  return { database, writes, reads, pauseRequest }
}

async function decide(request, cookie, decision = 'approve') {
  return request('/requests/request-1/decision', {
    method: 'POST', cookie, headers: { origin: settings.appOrigin }, body: { decision, rolloutRevision: 1 },
  })
}

test('approval and rejection persist a guarded decision and lifecycle audit in one write', async (context) => {
  for (const decision of ['approve', 'reject']) {
    const { database, writes, reads, pauseRequest } = decisionDatabase()
    const request = await serve(context, database)
    const signedIn = await signIn(request)
    const response = await decide(request, signedIn.cookie, decision)
    assert.equal(response.status, 200)
    const result = await response.json()
    assert.equal(result.requestId, pauseRequest.id)
    assert.equal(result.pauseRequest.status, decision === 'approve' ? 'approved' : 'rejected')
    assert.equal(reads.length, 1)
    assert.deepEqual(reads[0].options.projection, { _id: 0, pauseRequests: { $elemMatch: { id: pauseRequest.id } } })
    assert.equal(writes.length, 1)
    const { filter, update, options } = writes[0]
    assert.equal(filter._id, signedIn.body.workspace._id)
    assert.ok(filter.expiresAt.$gt instanceof Date)
    const match = {
      id: pauseRequest.id, status: 'pending', agentId: pauseRequest.agentId,
      rolloutId: pauseRequest.rolloutId, rolloutRevision: pauseRequest.rolloutRevision,
    }
    assert.deepEqual(filter.pauseRequests, { $elemMatch: match })
    assert.deepEqual(options.arrayFilters, [Object.fromEntries(
      Object.entries(match).map(([key, value]) => [`pause.${key}`, value]),
    )])
    const event = update.$push.auditEvents
    assert.equal(event.requestId, pauseRequest.id)
    assert.equal(event.tool, decision)
    assert.equal(event.outcome, decision === 'approve' ? 'Approved' : 'Rejected')
    assert.match(event.actor, /^reviewer-/)
    assert.deepEqual(event.target, { service: 'Checkout', rolloutId: pauseRequest.rolloutId })
    assert.deepEqual(Object.keys(event).sort(), ['actor', 'outcome', 'reason', 'requestId', 'target', 'time', 'tool'])
    assert.ok(event.time instanceof Date)
    assert.equal(update.$set['pauseRequests.$[pause].reviewerId'], event.actor)
    assert.deepEqual(update.$set['pauseRequests.$[pause].decidedAt'], event.time)
    if (decision === 'approve') {
      assert.deepEqual(filter.rollouts, { $elemMatch: {
        id: pauseRequest.rolloutId, service: 'Checkout', revision: pauseRequest.rolloutRevision, state: 'rolling',
      } })
      const grant = update.$set['pauseRequests.$[pause].grant']
      assert.deepEqual(grant, {
        agentId: pauseRequest.agentId, action: 'pause', rolloutId: pauseRequest.rolloutId,
        rolloutRevision: pauseRequest.rolloutRevision,
        expiresAt: new Date(event.time.getTime() + 300_000), consumedAt: null,
      })
    } else {
      assert.equal(filter.rollouts, undefined)
      assert.equal(result.pauseRequest.grant, undefined)
      assert.deepEqual(update.$unset, { 'pauseRequests.$[pause].grant': '' })
    }
  }
})

test('unconfirmed decision writes fail closed and are never retried', async (context) => {
  for (const decision of ['approve', 'reject']) {
    for (const updateOne of [
      () => { throw new Error('private storage failure') },
      () => ({ acknowledged: false }),
      () => ({ acknowledged: true, matchedCount: 1, modifiedCount: 0 }),
      () => ({ acknowledged: true, matchedCount: 0, modifiedCount: 1 }),
    ]) {
      const { database, writes } = decisionDatabase(updateOne)
      const request = await serve(context, database)
      const signedIn = await signIn(request)
      const response = await decide(request, signedIn.cookie, decision)
      assert.equal(response.status, 503)
      assert.deepEqual(await response.json(), { error: 'Reviewer service unavailable' })
      assert.equal(writes.length, 1)
    }
  }
})

test('confirmed conditional misses return 409 only after a persisted Denied audit', async (context) => {
  for (const denialAcknowledged of [true, false]) {
    const { database, writes } = decisionDatabase((_write, count) => count === 1
      ? { acknowledged: true, matchedCount: 0, modifiedCount: 0 }
      : { acknowledged: denialAcknowledged, matchedCount: 1, modifiedCount: 1 })
    const request = await serve(context, database)
    const signedIn = await signIn(request)
    const response = await decide(request, signedIn.cookie)
    assert.equal(response.status, denialAcknowledged ? 409 : 503)
    const body = await response.json()
    assert.equal(body.pauseRequest, undefined)
    assert.equal(writes.length, 2)
    assert.deepEqual(Object.keys(writes[1].update), ['$push'])
    assert.equal(writes[1].update.$push.auditEvents.outcome, 'Denied')
    assert.equal(writes[1].update.$push.auditEvents.requestId, 'request-1')
  }
})

test('reviewer success waits for the atomic decision write acknowledgement', { timeout: 3000 }, async (context) => {
  let finishWrite
  let notifyStarted
  const started = new Promise((resolve) => { notifyStarted = resolve })
  const gate = new Promise((resolve) => { finishWrite = resolve })
  const { database } = decisionDatabase(async () => {
    notifyStarted()
    await gate
    return { acknowledged: true, matchedCount: 1, modifiedCount: 1 }
  })
  const request = await serve(context, database)
  const signedIn = await signIn(request)
  let responded = false
  const pending = decide(request, signedIn.cookie).then((response) => { responded = true; return response })
  try {
    await Promise.race([started, pending.then(() => assert.fail('response arrived before the decision write'))])
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.equal(responded, false)
  } finally {
    finishWrite()
  }
  assert.equal((await pending).status, 200)
})
