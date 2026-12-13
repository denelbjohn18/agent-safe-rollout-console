import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import test from 'node:test'
import { MongoClient } from 'mongodb'
import { createApp } from './app.js'
import { createWorkspace } from './fixtures.js'

test('reviewer approval and one-time agent apply persist through HTTP and MongoDB', {
  skip: process.env.RUN_MONGO_TESTS !== '1',
  timeout: 30000,
}, async (context) => {
  const databaseName = `approval_test_${randomUUID().replaceAll('-', '')}`
  const client = new MongoClient(
    process.env.MONGODB_URI ?? 'mongodb://127.0.0.1:27018/release_ledger',
    { serverSelectionTimeoutMS: 2000, monitorCommands: true },
  )
  const database = client.db(databaseName)
  let connected = false
  context.after(async () => {
    try {
      // Never drop the database named by the application or connection string.
      if (connected) await database.dropDatabase()
    } finally {
      await client.close()
    }
  })
  await client.connect()
  connected = true
  const workspaces = database.collection('workspaces')
  const sessions = database.collection('reviewerSessions')
  const appOrigin = 'http://127.0.0.1:5173'
  const agentToken = `agent-${randomUUID()}`
  const demoAccessCode = `access-${randomUUID()}`
  const sessionSecret = `${randomUUID()}${randomUUID()}`
  const target = { service: 'Checkout', rolloutId: 'checkout-r42' }
  const withoutAudit = ({ auditEvents: _events, ...fields }) => fields
  const applyInput = (requestId) => ({ tool: 'apply_pause', ...target, requestId })
  let activeCommands = null
  client.on('commandStarted', (event) => {
    if (activeCommands && event.databaseName === databaseName) activeCommands.push(event)
  })

  async function capture(action) {
    const commands = []
    activeCommands = commands
    try {
      return { result: await action(), commands }
    } finally {
      activeCommands = null
    }
  }

  function delayApplyWrite(timing) {
    return (realDatabase) => ({
      collection(name) {
        const collection = realDatabase.collection(name)
        return {
          findOne: (...args) => collection.findOne(...args),
          async updateOne(filter, update, options) {
            if (update.$set?.['rollouts.$[rollout].state'] === 'paused') {
              timing.count += 1
              timing.startedAt = new Date()
              await new Promise((resolve) => setTimeout(resolve, 400))
              timing.releasedAt = new Date()
            }
            return collection.updateOne(filter, update, options)
          },
        }
      },
    })
  }

  function seedApproval(workspace) {
    const rollout = workspace.rollouts[0]
    const createdAt = new Date(Date.now() - 1000)
    const decidedAt = new Date()
    const observation = {
      id: randomUUID(), rolloutId: rollout.id, rolloutRevision: rollout.revision,
      agentId: 'demo-agent', note: 'Candidate errors are elevated.', createdAt,
      evidence: {
        candidateVersion: rollout.candidateVersion, stableVersion: rollout.stableVersion,
        trafficPercent: rollout.trafficPercent, metrics: structuredClone(rollout.metrics),
      },
    }
    const request = {
      id: randomUUID(), agentId: 'demo-agent', rolloutId: rollout.id,
      rolloutRevision: rollout.revision, observationId: observation.id,
      status: 'approved', createdAt, reviewerId: 'reviewer-fixture', decidedAt,
      grant: {
        agentId: 'demo-agent', action: 'pause', rolloutId: rollout.id,
        rolloutRevision: rollout.revision, expiresAt: new Date(decidedAt.getTime() + 300000), consumedAt: null,
      },
    }
    workspace.observations.push(observation)
    workspace.pauseRequests.push(request)
    workspace.auditEvents.push(
      { requestId: request.id, time: createdAt, actor: 'demo-agent', tool: 'request_pause', target, outcome: 'Requested', reason: 'Pause requested' },
      { requestId: request.id, time: decidedAt, actor: 'reviewer-fixture', tool: 'approve', target, outcome: 'Approved', reason: 'Pause approved' },
    )
    return request
  }

  async function setup(testContext, prepare = () => {}, wrapDatabase = (value) => value) {
    const workspace = createWorkspace({ id: `configured-${randomUUID()}` })
    await prepare(workspace)
    await workspaces.insertOne(workspace)
    const server = createApp(wrapDatabase(database), {
      agentToken, workspaceId: workspace._id, demoAccessCode, sessionSecret, appOrigin,
    }).listen(0, '127.0.0.1')
    testContext.after(() => new Promise((resolve, reject) => {
      server.closeAllConnections()
      server.close((error) => error ? reject(error) : resolve())
    }))
    await once(server, 'listening')
    const baseUrl = `http://127.0.0.1:${server.address().port}`
    async function request(path, { body, cookie, token, origin = appOrigin, method = body === undefined ? 'GET' : 'POST' } = {}) {
      const headers = {}
      if (body !== undefined) headers['Content-Type'] = 'application/json'
      if (cookie) headers.Cookie = cookie
      if (token) headers.Authorization = `Bearer ${token}`
      if (method !== 'GET' && origin !== null) headers.Origin = origin
      const response = await fetch(`${baseUrl}${path}`, {
        method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
      return { status: response.status, body: await response.json(), headers: response.headers }
    }
    async function signIn() {
      const result = await request('/api/reviewer/sign-in', { body: { accessCode: demoAccessCode } })
      assert.equal(result.status, 200)
      const setCookie = result.headers.get('set-cookie')
      assert.ok(setCookie)
      assert.match(setCookie, /HttpOnly/i)
      assert.match(setCookie, /SameSite=Strict/i)
      assert.match(setCookie, /Path=\/api\/reviewer/i)
      assert.match(setCookie, /Max-Age=86400/i)
      assert.doesNotMatch(setCookie, /;\s*Secure(?:;|$)/i)
      const cookie = setCookie.split(';')[0]
      const read = await request('/api/reviewer/workspace', { cookie })
      assert.equal(read.status, 200)
      assert.equal(typeof read.body.workspace._id, 'string')
      assert.notEqual(read.body.workspace._id, workspace._id)
      for (const secret of [agentToken, demoAccessCode, sessionSecret]) {
        assert.ok(!JSON.stringify(read.body).includes(secret))
      }
      return { cookie, workspace: read.body.workspace }
    }
    async function run(cookie) {
      const result = await request('/api/reviewer/demo/run', { cookie, body: {} })
      assert.equal(result.status, 200)
      assert.ok(Array.isArray(result.body.results))
      assert.equal(result.body.results[0].status, 403)
      const created = result.body.results.at(-1)
      assert.equal(created.status, 200)
      assert.equal(created.body.pauseRequest.status, 'pending')
      return created.body.pauseRequest
    }
    return {
      workspace, request, signIn, run,
      read: (id = workspace._id) => workspaces.findOne({ _id: id }),
      apply: (requestId, extra = {}) => request('/api/agent/tools', { body: { ...applyInput(requestId), ...extra }, token: agentToken }),
      decide: (cookie, requestId, decision = 'approve', rolloutRevision = 1) => request(
        `/api/reviewer/requests/${requestId}/decision`, { cookie, body: { decision, rolloutRevision } },
      ),
      demoApply: (cookie, requestId) => request('/api/reviewer/demo/apply', { cookie, body: { requestId } }),
    }
  }

  function assertApplied(before, after, requestId) {
    const originalRollout = before.rollouts.find((rollout) => rollout.id === target.rolloutId)
    const expectedRollouts = structuredClone(before.rollouts)
    const changed = expectedRollouts.find((rollout) => rollout.id === target.rolloutId)
    changed.state = 'paused'
    changed.revision += 1
    assert.deepEqual(after.rollouts, expectedRollouts)
    assert.equal(after.rollouts[0].trafficPercent, originalRollout.trafficPercent)
    assert.deepEqual(after.observations, before.observations)
    assert.deepEqual(after.auditEvents.slice(0, before.auditEvents.length), before.auditEvents)
    const request = after.pauseRequests.find((entry) => entry.id === requestId)
    assert.equal(request.status, 'applied')
    assert.ok(request.appliedAt instanceof Date)
    assert.ok(request.grant.consumedAt instanceof Date)
    assert.equal(request.appliedAt.getTime(), request.grant.consumedAt.getTime())
    assert.equal(after.auditEvents.filter((event) => event.outcome === 'Applied').length, 1)
    const applied = after.auditEvents.find((event) => event.outcome === 'Applied')
    assert.equal(applied.requestId, requestId)
    assert.equal(applied.actor, 'demo-agent')
    assert.equal(applied.tool, 'apply_pause')
    assert.deepEqual(applied.target, target)
    assert.ok(applied.time instanceof Date)
  }

  function assertAtomicApply(commands, workspaceId, requestId) {
    const updates = commands.filter((event) => event.commandName === 'update')
    assert.equal(updates.length, 1, 'apply state, grant consumption, and audit must use one write')
    assert.equal(updates[0].command.update, 'workspaces')
    assert.equal(updates[0].command.updates.length, 1)
    const update = updates[0].command.updates[0]
    assert.equal(update.q._id, workspaceId)
    assert.notEqual(update.upsert, true)
    assert.notEqual(update.multi, true)
    const stateKey = Object.keys(update.u.$set).find((key) => /^rollouts\.\$\[[^\]]+\]\.state$/.test(key))
    const statusKey = Object.keys(update.u.$set).find((key) => /^pauseRequests\.\$\[[^\]]+\]\.status$/.test(key))
    const revisionKey = Object.keys(update.u.$inc).find((key) => /^rollouts\.\$\[[^\]]+\]\.revision$/.test(key))
    assert.equal(update.u.$set[stateKey], 'paused')
    assert.equal(update.u.$set[statusKey], 'applied')
    assert.equal(update.u.$inc[revisionKey], 1)
    assert.equal(update.u.$push.auditEvents.outcome, 'Applied')
    assert.equal(update.u.$push.auditEvents.requestId, requestId)
    assert.ok(!Object.keys(update.u.$set).some((key) => /trafficPercent|\.ci(?:\.|$)|\.metrics(?:\.|$)/.test(key)))
  }

  await context.test('reviewer approves a session request and the demo agent applies that exact grant', async (t) => {
    const app = await setup(t)
    const reviewer = await app.signIn()
    const pending = await app.run(reviewer.cookie)
    const requested = await app.read(reviewer.workspace._id)
    assert.equal(requested.rollouts[0].state, 'rolling')
    assert.equal(requested.rollouts[0].trafficPercent, 10)
    assert.equal(requested.rollouts[0].revision, 1)
    assert.equal(requested.pauseRequests[0].status, 'pending')

    const agentDecision = await app.request(`/api/reviewer/requests/${pending.id}/decision`, {
      body: { decision: 'approve', rolloutRevision: 1 }, token: agentToken,
    })
    assert.equal(agentDecision.status, 401)
    assert.deepEqual(await app.read(reviewer.workspace._id), requested)
    const approvedResponse = await app.decide(reviewer.cookie, pending.id)
    assert.equal(approvedResponse.status, 200)
    const approved = await app.read(reviewer.workspace._id)
    assert.deepEqual(approved.rollouts, requested.rollouts)
    assert.deepEqual(approved.observations, requested.observations)
    const grantRequest = approved.pauseRequests[0]
    assert.equal(grantRequest.status, 'approved')
    assert.match(grantRequest.reviewerId, /^reviewer-/)
    assert.ok(grantRequest.decidedAt instanceof Date)
    assert.deepEqual(grantRequest.grant, {
      agentId: 'demo-agent', action: 'pause', rolloutId: target.rolloutId, rolloutRevision: 1,
      expiresAt: new Date(grantRequest.decidedAt.getTime() + 300000), consumedAt: null,
    })
    assert.equal(approved.auditEvents.filter((event) => event.outcome === 'Approved').length, 1)
    assert.equal(approved.auditEvents.at(-1).requestId, pending.id)

    const applied = await capture(() => app.demoApply(reviewer.cookie, pending.id))
    assert.equal(applied.result.status, 200)
    assert.equal(applied.result.body.requestId, pending.id)
    assert.equal(applied.result.body.rollout.state, 'paused')
    assert.equal(applied.result.body.pauseRequest.status, 'applied')
    const stored = await app.read(reviewer.workspace._id)
    assertApplied(approved, stored, pending.id)
    assertAtomicApply(applied.commands, reviewer.workspace._id, pending.id)
    const lifecycle = ['Requested', 'Approved', 'Applied'].map((outcome) =>
      stored.auditEvents.find((event) => event.outcome === outcome && event.requestId === pending.id))
    assert.ok(lifecycle.every((event) => event?.time instanceof Date))
    assert.ok(lifecycle[0].time <= lifecycle[1].time && lifecycle[1].time <= lifecycle[2].time)
    const reload = await app.request('/api/reviewer/workspace', { cookie: reviewer.cookie })
    assert.equal(reload.status, 200)
    assert.equal(reload.body.workspace.rollouts[0].state, 'paused')
    assert.equal(reload.body.workspace.pauseRequests[0].status, 'applied')
    const replay = await app.demoApply(reviewer.cookie, pending.id)
    assert.equal(replay.status, 409)
    assert.equal(replay.body.error, 'Already applied')
    const afterReplay = await app.read(reviewer.workspace._id)
    assert.deepEqual(withoutAudit(afterReplay), withoutAudit(stored))
    assert.equal(afterReplay.auditEvents.at(-1).outcome, 'Already applied')
    assert.equal(afterReplay.auditEvents.at(-1).requestId, pending.id)
    assert.deepEqual(await app.read(), app.workspace)
  })

  await context.test('the demo saves every simulated sample and only a qualifying one opens a pause request', async (t) => {
    const app = await setup(t)
    const { cookie, workspace } = await app.signIn()
    const original = await app.read(workspace._id)
    const examples = [
      { candidateErrorRate: 0.4, requestCount: 1000, recommendation: 'continue' },
      { candidateErrorRate: 5.2, requestCount: 500, recommendation: 'collect_more_data' },
      { candidateErrorRate: 5.2, requestCount: 999, recommendation: 'collect_more_data' },
      { candidateErrorRate: 2.39, requestCount: 1000, recommendation: 'continue' },
      { candidateErrorRate: 2.4, requestCount: 1000, recommendation: 'recommend_pause' },
      { candidateErrorRate: 5.2, requestCount: 1000, recommendation: 'recommend_pause' },
    ]
    const expectedRequests = []
    for (const [index, { recommendation, ...sample }] of examples.entries()) {
      const response = await app.request('/api/reviewer/demo/run', { cookie, body: sample })
      assert.equal(response.status, 200)
      const { results } = response.body
      const shouldRequest = recommendation === 'recommend_pause'
      assert.deepEqual(results.map(({ status }) => status), shouldRequest ? [403, 200, 200, 200] : [403, 200, 200])
      const observation = results[2].body.observation
      assert.equal(observation.recommendation, recommendation)
      assert.match(observation.note, /requests observed|pause limit/)
      assert.deepEqual(observation.evidence, {
        candidateVersion: 'v42', stableVersion: 'v41', trafficPercent: 10, simulated: true,
        metrics: { ...sample, stableErrorRate: 0.4, windowMinutes: 5 },
      })
      if (shouldRequest) {
        const { pauseRequest } = results[3].body
        assert.equal(pauseRequest.status, 'pending')
        assert.equal(pauseRequest.observationId, observation.id)
        expectedRequests.push(pauseRequest)
      }
      const stored = await app.read(workspace._id)
      assert.deepEqual(stored.rollouts, original.rollouts)
      assert.equal(stored.observations.length, index + 1)
      assert.deepEqual(stored.observations.at(-1).evidence, observation.evidence)
      assert.equal(stored.observations.at(-1).recommendation, recommendation)
      assert.deepEqual(stored.pauseRequests.map(({ id }) => id), expectedRequests.map(({ id }) => id))
      assert.equal(stored.auditEvents.filter(({ outcome }) => outcome === 'Requested').length, expectedRequests.length)
    }

    const request = expectedRequests.at(-1)
    const reviewed = await app.request('/api/reviewer/workspace', { cookie })
    assert.equal(reviewed.status, 200)
    const evidence = reviewed.body.workspace.observations.find(({ id }) => id === request.observationId)
    assert.equal(evidence.evidence.metrics.candidateErrorRate, 5.2)
    assert.equal(evidence.evidence.metrics.requestCount, 1000)
    assert.equal((await app.demoApply(cookie, request.id)).status, 409)
    assert.equal((await app.decide(cookie, request.id)).status, 200)
    const approved = await app.read(workspace._id)
    assert.deepEqual(approved.rollouts, original.rollouts)
    assert.equal((await app.demoApply(cookie, request.id)).status, 200)
    assertApplied(approved, await app.read(workspace._id), request.id)
  })

  await context.test('a simulated traffic change binds the pause request and invalidates earlier approvals', async (t) => {
    const app = await setup(t)
    const { cookie, workspace } = await app.signIn()
    const initial = await app.read(workspace._id)

    async function runAt(trafficPercent, revision) {
      const response = await app.request('/api/reviewer/demo/run', {
        cookie, body: { candidateErrorRate: 5.2, requestCount: 1000, trafficPercent },
      })
      assert.equal(response.status, 200)
      const { results } = response.body
      const { observation } = results[2].body
      const { pauseRequest } = results[3].body
      assert.equal(observation.evidence.trafficPercent, trafficPercent)
      assert.equal(observation.rolloutRevision, revision)
      assert.equal(pauseRequest.trafficPercent, trafficPercent)
      assert.equal(pauseRequest.rolloutRevision, revision)
      assert.equal(pauseRequest.observationId, observation.id)
      const stored = await app.read(workspace._id)
      assert.deepEqual(stored.rollouts, [{ ...initial.rollouts[0], trafficPercent, revision }, initial.rollouts[1]])
      assert.equal(stored.pauseRequests.at(-1).trafficPercent, trafficPercent)
      return pauseRequest
    }

    const first = await runAt(25, 2)
    assert.equal((await app.decide(cookie, first.id, 'approve', first.rolloutRevision)).status, 200)
    const second = await runAt(40, 3)
    assert.equal((await app.demoApply(cookie, first.id)).status, 409)
    assert.equal((await app.decide(cookie, second.id, 'approve', second.rolloutRevision)).status, 200)
    const approved = await app.read(workspace._id)
    assert.equal(approved.rollouts[0].state, 'rolling')
    assert.equal(approved.rollouts[0].trafficPercent, 40)
    const applied = await app.demoApply(cookie, second.id)
    assert.equal(applied.status, 200)
    assert.equal(applied.body.rollout.trafficPercent, 40)
    assertApplied(approved, await app.read(workspace._id), second.id)
  })

  await context.test('eight simultaneous bearer applies produce one state change and one Applied event', async (t) => {
    const app = await setup(t, seedApproval)
    const requestId = app.workspace.pauseRequests[0].id
    const results = await Promise.all(Array.from({ length: 8 }, () => app.apply(requestId)))
    assert.equal(results.filter((result) => result.status === 200).length, 1)
    assert.equal(results.filter((result) => result.status === 409 && result.body.error === 'Already applied').length, 7)
    assert.ok(results.every((result) => result.body.requestId === requestId))
    const stored = await app.read()
    assertApplied(app.workspace, stored, requestId)
    assert.equal(stored.rollouts[0].revision, 2)
    assert.equal(stored.rollouts[0].trafficPercent, 10)
    assert.equal(stored.auditEvents.filter((event) => event.outcome === 'Already applied').length, 7)
    assert.equal(stored.auditEvents.length, app.workspace.auditEvents.length + 8)
  })

  await context.test('grant expiry before delayed MongoDB execution prevents application', async (t) => {
    let expiresAt
    const timing = { count: 0 }
    const app = await setup(t, (workspace) => {
      const request = seedApproval(workspace)
      expiresAt = new Date(Date.now() + 250)
      request.grant.expiresAt = expiresAt
    }, delayApplyWrite(timing))
    const requestId = app.workspace.pauseRequests[0].id
    const result = await app.apply(requestId)
    const stored = await app.read()
    assert.equal(timing.count, 1)
    assert.ok(timing.startedAt < expiresAt, 'the grant must still be valid when the app starts its write')
    assert.ok(timing.releasedAt > expiresAt, 'the real MongoDB write must execute after the grant deadline')
    assert.equal(result.status, 409,
      `expired before MongoDB execution: HTTP ${result.status}, rollout ${stored.rollouts[0].state}, revision ${stored.rollouts[0].revision}`)
    assert.equal(result.body.error, 'Approval expired')
    assert.deepEqual(withoutAudit(stored), withoutAudit(app.workspace))
    assert.equal(stored.auditEvents.filter((event) => event.outcome === 'Applied').length, 0)
    assert.equal(stored.auditEvents.at(-1).outcome, 'Denied')
    assert.equal(stored.auditEvents.at(-1).requestId, requestId)
  })

  await context.test('workspace expiry before delayed MongoDB execution prevents application', async (t) => {
    const timing = { count: 0 }
    const app = await setup(t, (workspace) => {
      seedApproval(workspace)
      workspace.expiresAt = new Date(Date.now() + 250)
    }, delayApplyWrite(timing))
    const requestId = app.workspace.pauseRequests[0].id
    const result = await app.apply(requestId)
    const stored = await app.read()
    assert.equal(timing.count, 1)
    assert.ok(timing.startedAt < app.workspace.expiresAt, 'the workspace must be active when the app starts its write')
    assert.ok(timing.releasedAt > app.workspace.expiresAt, 'the real MongoDB write must execute after workspace expiry')
    assert.ok(timing.releasedAt < app.workspace.pauseRequests[0].grant.expiresAt, 'the grant must remain valid throughout the delay')
    assert.equal(result.status, 403)
    assert.deepEqual(result.body, { requestId, error: 'Target not allowed' })
    assert.deepEqual(withoutAudit(stored), withoutAudit(app.workspace))
    assert.equal(stored.auditEvents.filter((event) => event.outcome === 'Applied').length, 0)
    assert.equal(stored.auditEvents.at(-1).outcome, 'Denied')
    assert.equal(stored.auditEvents.at(-1).requestId, requestId)
  })

  await context.test('pending, rejected, expired, mismatched, and stale approvals never mutate rollout or request state', async (t) => {
    const cases = [
      ['pending', (workspace) => { workspace.pauseRequests[0].status = 'pending'; delete workspace.pauseRequests[0].grant }],
      ['rejected', (workspace) => { workspace.pauseRequests[0].status = 'rejected'; delete workspace.pauseRequests[0].grant }],
      ['missing grant', (workspace) => { delete workspace.pauseRequests[0].grant }],
      ['expired grant', (workspace) => { workspace.pauseRequests[0].grant.expiresAt = new Date(Date.now() - 1000) }],
      ['consumed grant', (workspace) => { workspace.pauseRequests[0].grant.consumedAt = new Date() }],
      ['foreign requesting agent', (workspace) => { workspace.pauseRequests[0].agentId = 'other-agent' }],
      ['wrong grant agent', (workspace) => { workspace.pauseRequests[0].grant.agentId = 'other-agent' }],
      ['wrong grant action', (workspace) => { workspace.pauseRequests[0].grant.action = 'resume' }],
      ['wrong grant rollout', (workspace) => { workspace.pauseRequests[0].grant.rolloutId = 'billing-r17' }],
      ['wrong grant revision', (workspace) => { workspace.pauseRequests[0].grant.rolloutRevision = 99 }],
      ['stale rollout revision', (workspace) => { workspace.rollouts[0].revision = 2 }],
      ['inactive rollout', (workspace) => { workspace.rollouts[0].state = 'paused' }],
    ]
    for (const [name, mutate] of cases) await t.test(name, async (caseContext) => {
      const app = await setup(caseContext, (workspace) => { seedApproval(workspace); mutate(workspace) })
      const requestId = app.workspace.pauseRequests[0].id
      const result = await app.apply(requestId)
      assert.equal(result.status, 409)
      assert.deepEqual(Object.keys(result.body).sort(), ['error', 'requestId'])
      assert.equal(result.body.requestId, requestId)
      const stored = await app.read()
      assert.deepEqual(withoutAudit(stored), withoutAudit(app.workspace))
      assert.deepEqual(stored.auditEvents.slice(0, app.workspace.auditEvents.length), app.workspace.auditEvents)
      assert.equal(stored.auditEvents.length, app.workspace.auditEvents.length + 1)
      assert.equal(stored.auditEvents.at(-1).outcome, 'Denied')
      assert.equal(stored.auditEvents.at(-1).requestId, requestId)
      assert.equal(stored.auditEvents.filter((event) => event.outcome === 'Applied').length, 0)
    })
  })

  await context.test('Billing and unknown request IDs cannot use an otherwise valid grant', async (t) => {
    const app = await setup(t, seedApproval)
    const requestId = app.workspace.pauseRequests[0].id
    const billing = await capture(() => app.apply(requestId, { service: 'Billing', rolloutId: 'billing-r17' }))
    assert.equal(billing.result.status, 403)
    assert.equal(billing.commands.filter((event) => event.commandName === 'find').length, 0)
    const disguised = await app.apply(requestId, { rolloutId: 'billing-r17' })
    assert.equal(disguised.status, 403)
    const unknown = await app.apply(randomUUID())
    assert.equal(unknown.status, 409)
    const stored = await app.read()
    assert.deepEqual(withoutAudit(stored), withoutAudit(app.workspace))
    assert.equal(stored.auditEvents.filter((event) => event.outcome === 'Applied').length, 0)
  })

  await context.test('reviewer rejection and stale approval leave the rollout active', async (t) => {
    const app = await setup(t)
    const reviewer = await app.signIn()
    const pending = await app.run(reviewer.cookie)
    const before = await app.read(reviewer.workspace._id)
    const stale = await app.decide(reviewer.cookie, pending.id, 'approve', 99)
    assert.equal(stale.status, 409)
    const afterStale = await app.read(reviewer.workspace._id)
    assert.deepEqual(withoutAudit(afterStale), withoutAudit(before))
    const rejection = await app.decide(reviewer.cookie, pending.id, 'reject')
    assert.equal(rejection.status, 200)
    const rejected = await app.read(reviewer.workspace._id)
    assert.equal(rejected.pauseRequests[0].status, 'rejected')
    assert.ok(rejected.pauseRequests[0].decidedAt instanceof Date)
    assert.match(rejected.pauseRequests[0].reviewerId, /^reviewer-/)
    assert.deepEqual(rejected.rollouts, before.rollouts)
    assert.equal(rejected.auditEvents.at(-1).outcome, 'Rejected')
    assert.equal(rejected.auditEvents.at(-1).requestId, pending.id)
    const apply = await app.demoApply(reviewer.cookie, pending.id)
    assert.equal(apply.status, 409)
    const afterApply = await app.read(reviewer.workspace._id)
    assert.deepEqual(withoutAudit(afterApply), withoutAudit(rejected))
    assert.equal(afterApply.auditEvents.filter((event) => event.outcome === 'Applied').length, 0)
    assert.equal((await app.decide(reviewer.cookie, pending.id)).status, 409)
  })

  await context.test('simultaneous approval and rejection commit exactly one reviewer decision', async (t) => {
    const app = await setup(t)
    const reviewer = await app.signIn()
    const pending = await app.run(reviewer.cookie)
    const before = await app.read(reviewer.workspace._id)
    const decisions = await Promise.all(['approve', 'reject'].map(async (decision) => ({
      decision, result: await app.decide(reviewer.cookie, pending.id, decision),
    })))
    assert.equal(decisions.filter(({ result }) => result.status === 200).length, 1)
    assert.equal(decisions.filter(({ result }) => result.status === 409).length, 1)
    const winner = decisions.find(({ result }) => result.status === 200)
    const expectedStatus = winner.decision === 'approve' ? 'approved' : 'rejected'
    const expectedOutcome = winner.decision === 'approve' ? 'Approved' : 'Rejected'
    const stored = await app.read(reviewer.workspace._id)
    assert.deepEqual(stored.rollouts, before.rollouts)
    assert.deepEqual(stored.observations, before.observations)
    assert.equal(stored.pauseRequests.length, 1)
    const saved = stored.pauseRequests[0]
    assert.equal(saved.status, expectedStatus)
    assert.deepEqual(JSON.parse(JSON.stringify(saved)), winner.result.body.pauseRequest)
    if (expectedStatus === 'approved') {
      assert.equal(saved.grant.action, 'pause')
      assert.equal(saved.grant.consumedAt, null)
    } else {
      assert.equal(saved.grant, undefined)
    }
    assert.deepEqual(stored.auditEvents.slice(0, before.auditEvents.length), before.auditEvents)
    const events = stored.auditEvents.slice(before.auditEvents.length)
    assert.equal(events.length, 2)
    assert.equal(events.filter((event) => ['Approved', 'Rejected'].includes(event.outcome)).length, 1)
    assert.equal(events.filter((event) => event.outcome === expectedOutcome).length, 1)
    assert.equal(events.filter((event) => event.outcome === 'Denied').length, 1)
    assert.ok(events.every((event) => event.requestId === pending.id && event.actor === saved.reviewerId))
    assert.equal(stored.auditEvents.filter((event) => event.outcome === 'Applied').length, 0)
  })

  await context.test('two sign-ins and reset isolate workspaces, request IDs, and sessions', async (t) => {
    const app = await setup(t)
    const first = await app.signIn()
    const second = await app.signIn()
    assert.notEqual(first.workspace._id, second.workspace._id)
    assert.notEqual(first.cookie, second.cookie)
    const firstRequest = await app.run(first.cookie)
    const secondRequest = await app.run(second.cookie)
    assert.notEqual(firstRequest.id, secondRequest.id)
    const firstBefore = await app.read(first.workspace._id)
    assert.equal((await app.decide(second.cookie, firstRequest.id)).status, 409)
    assert.equal((await app.demoApply(second.cookie, firstRequest.id)).status, 409)
    assert.deepEqual(await app.read(first.workspace._id), firstBefore)
    const secondBeforeReset = await app.read(second.workspace._id)
    const reset = await app.request('/api/reviewer/reset', { cookie: first.cookie, body: {} })
    assert.equal(reset.status, 200)
    assert.notEqual(reset.body.workspace._id, first.workspace._id)
    const resetCookie = reset.headers.get('set-cookie').split(';')[0]
    assert.notEqual(resetCookie, first.cookie)
    assert.equal((await app.request('/api/reviewer/workspace', { cookie: first.cookie })).status, 401)
    const fresh = await app.request('/api/reviewer/workspace', { cookie: resetCookie })
    assert.equal(fresh.status, 200)
    assert.deepEqual(fresh.body.workspace.pauseRequests, [])
    assert.deepEqual(fresh.body.workspace.observations, [])
    assert.equal(fresh.body.workspace.rollouts[0].state, 'rolling')
    assert.equal(fresh.body.workspace.rollouts[0].trafficPercent, 10)
    assert.equal((await app.decide(resetCookie, firstRequest.id)).status, 409)
    assert.equal((await app.demoApply(resetCookie, firstRequest.id)).status, 409)
    assert.deepEqual(await app.read(second.workspace._id), secondBeforeReset)
    assert.deepEqual(await app.read(first.workspace._id), firstBefore)
  })

  await context.test('tampered or expired sessions, missing credentials, and wrong origins fail closed', async (t) => {
    const app = await setup(t)
    const reviewer = await app.signIn()
    const before = await app.read(reviewer.workspace._id)
    assert.equal((await app.request('/api/reviewer/workspace')).status, 401)
    const tampered = `${reviewer.cookie.slice(0, -1)}${reviewer.cookie.endsWith('a') ? 'b' : 'a'}`
    assert.equal((await app.request('/api/reviewer/workspace', { cookie: tampered })).status, 401)
    for (const origin of [null, 'https://untrusted.example']) {
      assert.equal((await app.request('/api/reviewer/reset', { cookie: reviewer.cookie, body: {}, origin })).status, 403)
      assert.equal((await app.request('/api/reviewer/sign-in', { body: { accessCode: demoAccessCode }, origin })).status, 403)
    }
    const browserAgent = await app.request('/api/agent/tools', { cookie: reviewer.cookie, body: applyInput(randomUUID()) })
    assert.equal(browserAgent.status, 401)
    assert.deepEqual(await app.read(reviewer.workspace._id), before)
    const session = await sessions.findOne({ workspaceId: reviewer.workspace._id })
    assert.ok(session)
    assert.ok(session.expiresAt instanceof Date)
    assert.equal(session.expiresAt.getTime() - session.createdAt.getTime(), 86400000)
    await sessions.updateOne({ _id: session._id }, { $set: { expiresAt: new Date(Date.now() - 1000) } })
    assert.equal((await app.request('/api/reviewer/workspace', { cookie: reviewer.cookie })).status, 401)
    assert.equal((await app.request('/api/reviewer/demo/run', { cookie: reviewer.cookie, body: {} })).status, 401)
    assert.deepEqual(await app.read(reviewer.workspace._id), before)
  })
})
