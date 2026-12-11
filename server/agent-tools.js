import { randomUUID } from 'node:crypto'

function validIdentifier(value) {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value)
}

function validInput(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return false
  const keys = ['tool', 'service', 'rolloutId']
  if (!keys.every((key) => Object.hasOwn(input, key) && validIdentifier(input[key]))) return false
  if (input.tool === 'add_observation') {
    keys.push('note')
    if (typeof input.note !== 'string' || input.note.length > 2000 || !input.note.trim()) return false
  } else if (input.tool === 'request_pause') {
    keys.push('observationId')
    if (!validIdentifier(input.observationId)) return false
  } else if (input.tool === 'apply_pause') {
    keys.push('requestId')
    if (!validIdentifier(input.requestId)) return false
  }
  return Object.keys(input).length === keys.length && keys.every((key) => Object.hasOwn(input, key))
}

function validRevision(rollout) {
  return Number.isSafeInteger(rollout?.revision) && rollout.revision >= 0
}

export function agentActor(workspaceId) {
  return {
    id: 'demo-agent', workspaceId, service: 'Checkout',
    tools: ['get_rollout', 'add_observation', 'request_pause', 'apply_pause'],
  }
}

export async function executeAgentTool(database, actor, input) {
  if (!validInput(input)) return { status: 400, body: { error: 'Invalid input' } }

  const { tool, service, rolloutId } = input
  const requestId = tool === 'apply_pause' ? input.requestId : randomUUID()

  try {
    const workspaces = database.collection('workspaces')
    function auditEvent(outcome, reason, time = new Date()) {
      return {
        requestId, time, actor: actor.id, tool,
        target: { service, rolloutId }, outcome, reason,
      }
    }

    async function audit(outcome, reason) {
      const time = new Date()
      const filter = { _id: actor.workspaceId }
      if (outcome === 'Allowed') filter.expiresAt = { $gt: time }
      const result = await workspaces.updateOne(filter, {
        $push: { auditEvents: auditEvent(outcome, reason, time) },
      })
      if (result.acknowledged !== true || result.matchedCount !== 1 || result.modifiedCount !== 1) {
        throw new Error('Audit was not persisted')
      }
    }

    async function deny(reason, status = 403) {
      await audit('Denied', reason)
      return { status, body: { requestId, error: reason } }
    }

    if (!actor.tools.includes(tool)) return await deny('Tool not allowed')
    if (service !== actor.service) return await deny('Target not allowed')

    // Match and project the same element: a Checkout label cannot expose a Billing ID.
    const rolloutMatch = { $elemMatch: { id: rolloutId, service: actor.service } }
    const observationMatch = {
      id: input.observationId, agentId: actor.id, rolloutId,
    }
    async function readTarget() {
      const projection = { _id: 0, rollouts: rolloutMatch }
      if (tool === 'request_pause') projection.observations = { $elemMatch: observationMatch }
      if (tool === 'apply_pause') {
        projection.pauseRequests = { $elemMatch: { id: requestId, agentId: actor.id, rolloutId } }
      }
      return workspaces.findOne({
        _id: actor.workspaceId,
        expiresAt: { $gt: new Date() },
        rollouts: rolloutMatch,
      }, { projection })
    }

    const workspace = await readTarget()

    if (!workspace) return await deny('Target not allowed')
    const rollout = workspace.rollouts[0]
    if (tool === 'get_rollout') {
      await audit('Allowed', 'Scoped rollout read')
      return { status: 200, body: { requestId, rollout } }
    }
    if (!validRevision(rollout)) throw new Error('Invalid stored rollout revision')

    if (tool === 'apply_pause') {
      function conflict(current, time) {
        const saved = current.pauseRequests?.[0]
        if (!saved || saved.id !== requestId || saved.agentId !== actor.id || saved.rolloutId !== rolloutId) {
          return 'Approval conflict'
        }
        // Classify a consumed request before checking the revision advanced by its application.
        if (saved.status === 'applied') return 'Already applied'
        const grant = saved.grant
        if (saved.status !== 'approved' || !grant || grant.agentId !== actor.id || grant.action !== 'pause'
          || grant.rolloutId !== rolloutId || grant.rolloutRevision !== saved.rolloutRevision
          || grant.consumedAt !== null || !(grant.expiresAt instanceof Date)
          || !Number.isFinite(grant.expiresAt.getTime())) return 'Approval conflict'
        if (grant.expiresAt <= time) return 'Approval expired'
        if (saved.rolloutRevision !== current.rollouts[0].revision || current.rollouts[0].state !== 'rolling') {
          return 'Rollout state conflict'
        }
        return null
      }
      async function refuse(reason) {
        await audit(reason === 'Already applied' ? 'Already applied' : 'Denied', reason)
        return { status: 409, body: { requestId, error: reason } }
      }
      const appliedAt = new Date()
      const reason = conflict(workspace, appliedAt)
      if (reason) return await refuse(reason)
      if (rollout.revision === Number.MAX_SAFE_INTEGER) throw new Error('Revision cannot advance')
      const saved = workspace.pauseRequests[0]
      const requestMatch = {
        id: requestId, agentId: actor.id, rolloutId, rolloutRevision: rollout.revision, status: 'approved',
        'grant.agentId': actor.id, 'grant.action': 'pause', 'grant.rolloutId': rolloutId,
        'grant.rolloutRevision': rollout.revision,
        'grant.expiresAt': { $eq: saved.grant.expiresAt, $gt: appliedAt }, 'grant.consumedAt': null,
      }
      const activeRollout = { id: rolloutId, service: actor.service, revision: rollout.revision, state: 'rolling' }
      // A single document update consumes the permit and commits state plus its audit.
      const result = await workspaces.updateOne({
        _id: actor.workspaceId, expiresAt: { $gt: appliedAt },
        rollouts: { $elemMatch: activeRollout }, pauseRequests: { $elemMatch: requestMatch },
        // Enforce expiry when MongoDB executes the write, including transport delays.
        $expr: { $and: [
          { $gt: ['$expiresAt', '$$NOW'] },
          { $gt: [{ $literal: saved.grant.expiresAt }, '$$NOW'] },
        ] },
      }, {
        $set: {
          'rollouts.$[rollout].state': 'paused',
          'pauseRequests.$[request].status': 'applied',
          'pauseRequests.$[request].appliedAt': appliedAt,
          'pauseRequests.$[request].grant.consumedAt': appliedAt,
        },
        $inc: { 'rollouts.$[rollout].revision': 1 },
        $push: { auditEvents: auditEvent('Applied', 'Approved pause applied', appliedAt) },
      }, {
        arrayFilters: [
          Object.fromEntries(Object.entries(activeRollout).map(([key, value]) => [`rollout.${key}`, value])),
          Object.fromEntries(Object.entries(requestMatch).map(([key, value]) => [`request.${key}`, value])),
        ],
      })
      if (result.acknowledged === true && result.matchedCount === 1 && result.modifiedCount === 1) {
        return { status: 200, body: {
          requestId,
          rollout: { ...rollout, state: 'paused', revision: rollout.revision + 1 },
          pauseRequest: { ...saved, status: 'applied', appliedAt, grant: { ...saved.grant, consumedAt: appliedAt } },
        } }
      }
      if (result.acknowledged === true && result.matchedCount === 0 && result.modifiedCount === 0) {
        const current = await readTarget()
        if (!current) return await deny('Target not allowed')
        if (!validRevision(current.rollouts[0])) throw new Error('Invalid stored rollout revision')
        const currentReason = conflict(current, new Date())
        if (currentReason) return await refuse(currentReason)
      }
      throw new Error('Apply was not confirmed')
    }

    function observationFor(currentWorkspace) {
      const saved = currentWorkspace.observations?.[0]
      return saved && saved.id === observationMatch.id && saved.agentId === actor.id
        && saved.rolloutId === rolloutId && saved.rolloutRevision === currentWorkspace.rollouts[0].revision
        ? saved : null
    }

    if (tool === 'request_pause') {
      if (rollout.state !== 'rolling') return await deny('Rollout state conflict', 409)
      if (!observationFor(workspace)) return await deny('Observation conflict', 409)
    }

    const createdAt = new Date()
    const filter = {
      _id: actor.workspaceId,
      expiresAt: { $gt: createdAt },
      rollouts: { $elemMatch: { ...rolloutMatch.$elemMatch, revision: rollout.revision } },
    }
    let record
    let recordKey
    let responseKey
    let event
    if (tool === 'add_observation') {
      record = {
        id: randomUUID(), rolloutId: rollout.id, rolloutRevision: rollout.revision,
        agentId: actor.id, note: input.note.trim(),
        evidence: {
          candidateVersion: rollout.candidateVersion, stableVersion: rollout.stableVersion,
          trafficPercent: rollout.trafficPercent, metrics: structuredClone(rollout.metrics),
        },
        createdAt,
      }
      recordKey = 'observations'
      responseKey = 'observation'
      event = auditEvent('Observed', 'Observation recorded', createdAt)
    } else {
      record = {
        id: requestId, agentId: actor.id, rolloutId: rollout.id, rolloutRevision: rollout.revision,
        observationId: observationFor(workspace).id, status: 'pending', createdAt,
      }
      recordKey = 'pauseRequests'
      responseKey = 'pauseRequest'
      event = auditEvent('Requested', 'Pause requested', createdAt)
      filter.rollouts.$elemMatch.state = 'rolling'
      filter.observations = { $elemMatch: { ...observationMatch, rolloutRevision: rollout.revision } }
    }

    // The record and its audit are committed together without changing the rollout.
    const result = await workspaces.updateOne(filter, {
      $push: { [recordKey]: record, auditEvents: event },
    })
    if (result.acknowledged === true && result.matchedCount === 1 && result.modifiedCount === 1) {
      return { status: 200, body: { requestId, [responseKey]: record } }
    }
    if (result.acknowledged === true && result.matchedCount === 0 && result.modifiedCount === 0) {
      // Recheck only the scoped target to classify a definite conditional miss.
      const current = await readTarget()
      if (!current) return await deny('Target not allowed')
      const currentRollout = current.rollouts[0]
      if (!validRevision(currentRollout)) throw new Error('Invalid stored rollout revision')
      if (currentRollout.revision !== rollout.revision
        || (tool === 'request_pause' && currentRollout.state !== 'rolling')) {
        return await deny('Rollout state conflict', 409)
      }
      if (tool === 'request_pause' && !observationFor(current)) return await deny('Observation conflict', 409)
    }
    throw new Error('Record and audit were not confirmed')
  } catch {
    return { status: 503, body: { requestId, error: 'Rollout service unavailable' } }
  }
}
