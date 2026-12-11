import assert from 'node:assert/strict'
import test from 'node:test'
import { agentActor, executeAgentTool } from './agent-tools.js'
import { createWorkspace } from './fixtures.js'

const actor = agentActor('apply-workspace')
const input = { tool: 'apply_pause', service: 'Checkout', rolloutId: 'checkout-r42', requestId: 'pause-request' }
const persisted = { acknowledged: true, matchedCount: 1, modifiedCount: 1 }
const missed = { acknowledged: true, matchedCount: 0, modifiedCount: 0 }

function approvedWorkspace() {
  const workspace = createWorkspace({ id: actor.workspaceId })
  workspace.pauseRequests.push({
    id: input.requestId, agentId: actor.id, rolloutId: input.rolloutId, rolloutRevision: 1,
    observationId: 'saved-observation', status: 'approved', reviewerId: 'reviewer-1',
    decidedAt: new Date(),
    grant: {
      agentId: actor.id, action: 'pause', rolloutId: input.rolloutId, rolloutRevision: 1,
      expiresAt: new Date(Date.now() + 300000), consumedAt: null,
    },
  })
  return workspace
}

function databaseDouble({ workspace = approvedWorkspace(), findOne, updateOne } = {}) {
  const reads = []
  const writes = []
  return {
    reads, writes,
    collection(name) {
      assert.equal(name, 'workspaces')
      return {
        async findOne(filter, options) {
          reads.push({ filter, options })
          return findOne ? findOne(filter, options) : workspace
        },
        async updateOne(filter, update, options) {
          writes.push({ filter, update, options })
          return updateOne ? updateOne(filter, update, options) : persisted
        },
      }
    },
  }
}

test('apply validates exact inputs and rejects direct Billing before any scoped read', async () => {
  const forbidden = { collection() { assert.fail('invalid input reached database') } }
  const { requestId: _requestId, ...missing } = input
  for (const bad of [missing, { ...input, requestId: { $ne: null } }, { ...input, grant: {} },
    { ...input, workspaceId: 'other' }, { ...input, revision: 1 }, { ...input, action: 'pause' }]) {
    assert.deepEqual(await executeAgentTool(forbidden, actor, bad), { status: 400, body: { error: 'Invalid input' } })
  }
  const database = databaseDouble()
  const result = await executeAgentTool(database, actor, { ...input, service: 'Billing', rolloutId: 'billing-r17' })
  assert.equal(result.status, 403)
  assert.equal(database.reads.length, 0)
  assert.equal(database.writes[0].update.$push.auditEvents.outcome, 'Denied')
})

test('apply waits for one guarded state/permit/audit write and preserves traffic and evidence', async () => {
  const workspace = approvedWorkspace()
  let release
  let entered
  const gate = new Promise((resolve) => { release = resolve })
  const started = new Promise((resolve) => { entered = resolve })
  const database = databaseDouble({ workspace, async updateOne() { entered(); await gate; return persisted } })
  let finished = false
  const pending = executeAgentTool(database, actor, input).then((result) => { finished = true; return result })
  await started
  try {
    await new Promise((resolve) => setTimeout(resolve, 25))
    assert.equal(finished, false)
  } finally { release() }
  const result = await pending
  assert.equal(result.status, 200)
  assert.equal(result.body.requestId, input.requestId)
  assert.deepEqual(result.body.rollout, { ...workspace.rollouts[0], state: 'paused', revision: 2 })
  assert.equal(result.body.pauseRequest.status, 'applied')
  assert.ok(result.body.pauseRequest.grant.consumedAt instanceof Date)
  assert.equal(database.writes.length, 1)
  const { filter, update, options } = database.writes[0]
  assert.equal(filter._id, actor.workspaceId)
  assert.equal(filter.pauseRequests.$elemMatch['grant.action'], 'pause')
  assert.ok(filter.pauseRequests.$elemMatch['grant.expiresAt'].$gt instanceof Date)
  assert.deepEqual(filter.rollouts.$elemMatch, { id: input.rolloutId, service: 'Checkout', revision: 1, state: 'rolling' })
  assert.deepEqual(update.$inc, { 'rollouts.$[rollout].revision': 1 })
  assert.equal(update.$set['rollouts.$[rollout].state'], 'paused')
  assert.equal(update.$push.auditEvents.outcome, 'Applied')
  assert.equal(update.$push.auditEvents.requestId, input.requestId)
  assert.equal(options.arrayFilters[1]['request.grant.agentId'], actor.id)
  assert.ok(!JSON.stringify(update).includes('trafficPercent'))
  assert.ok(!JSON.stringify(update).includes('metrics'))
  assert.ok(!JSON.stringify(update).includes('ci'))
})

test('uncertain apply writes return 503 without a payload or retry', async () => {
  for (const result of [new Error('private details'), { acknowledged: false },
    { ...persisted, modifiedCount: 0 }, { ...missed, modifiedCount: 1 }]) {
    const database = databaseDouble({ updateOne() { if (result instanceof Error) throw result; return result } })
    const actual = await executeAgentTool(database, actor, input)
    assert.deepEqual(actual, { status: 503, body: { requestId: input.requestId, error: 'Rollout service unavailable' } })
    assert.equal(database.writes.length, 1)
    assert.equal(database.reads.length, 1)
  }
})

test('a concurrent winner is classified as Already applied before stale rollout checks', async () => {
  const workspace = approvedWorkspace()
  const database = databaseDouble({ workspace, updateOne(_filter, update) {
    if (update.$set) {
      workspace.rollouts[0].state = 'paused'
      workspace.rollouts[0].revision = 2
      workspace.pauseRequests[0].status = 'applied'
      workspace.pauseRequests[0].grant.consumedAt = new Date()
      return missed
    }
    return persisted
  } })
  const result = await executeAgentTool(database, actor, input)
  assert.deepEqual(result, { status: 409, body: { requestId: input.requestId, error: 'Already applied' } })
  assert.equal(database.reads.length, 2)
  assert.equal(database.writes.length, 2)
  assert.equal(database.writes[1].update.$push.auditEvents.outcome, 'Already applied')
})

test('apply classifies expiry, revision, and missing-target races without another state write', async () => {
  for (const race of ['grant-expired', 'revision', 'workspace-expired']) {
    let changed = false
    const workspace = approvedWorkspace()
    const database = databaseDouble({
      findOne: () => changed && race === 'workspace-expired' ? null : workspace,
      updateOne(_filter, update) {
        if (!update.$set) return persisted
        changed = true
        if (race === 'grant-expired') workspace.pauseRequests[0].grant.expiresAt = new Date(0)
        if (race === 'revision') workspace.rollouts[0].revision += 1
        return missed
      },
    })
    const result = await executeAgentTool(database, actor, input)
    assert.equal(result.status, race === 'workspace-expired' ? 403 : 409)
    assert.equal(database.writes.filter(({ update }) => update.$set).length, 1)
    assert.equal(database.writes[1].update.$push.auditEvents.outcome, 'Denied')
  }
})

test('apply fails closed on unchanged conditional misses, failed classification, and failed denial persistence', async () => {
  for (const failure of ['unchanged', 'read', 'audit']) {
    let changed = false
    const workspace = approvedWorkspace()
    const database = databaseDouble({
      findOne() {
        if (changed && failure === 'read') throw new Error('private details')
        return workspace
      },
      updateOne(_filter, update) {
        if (!update.$set) throw new Error('private details')
        changed = true
        if (failure === 'audit') workspace.pauseRequests[0].status = 'applied'
        return missed
      },
    })
    const result = await executeAgentTool(database, actor, input)
    assert.deepEqual(result, { status: 503, body: { requestId: input.requestId, error: 'Rollout service unavailable' } })
    assert.equal(database.writes.filter(({ update }) => update.$set).length, 1)
  }
})
