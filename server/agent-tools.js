import { randomUUID } from 'node:crypto'
import { SAMPLE_WINDOW_MINUTES, STABLE_ERROR_RATE } from '../shared/checkout-simulation.js'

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

export async function executeAgentTool(database, actor, input, { simulation, runId } = {}) {
  if (!validInput(input)) return { status: 400, body: { error: 'Invalid input' } }

  const { tool, service, rolloutId } = input
  const requestId = tool === 'apply_pause' ? input.requestId : randomUUID()

  try {
    const workspaces = database.collection('workspaces')
    function auditEvent(outcome, reason, time = new Date()) {
      return {
        requestId, time, actor: actor.id, tool,
        target: { service, rolloutId }, outcome, reason,
        ...(runId ? { runId } : {}),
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
        const target = current.rollouts[0]
        if (saved.rolloutRevision !== target.revision || target.state !== 'rolling'
          || (saved.trafficPercent !== undefined && saved.trafficPercent !== target.trafficPercent)) {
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
      if (saved.trafficPercent !== undefined) {
        requestMatch.trafficPercent = saved.trafficPercent
        activeRollout.trafficPercent = saved.trafficPercent
      }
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
        && (!saved.evidence?.simulated || (saved.recommendation === 'recommend_pause'
          && saved.evidence.trafficPercent === currentWorkspace.rollouts[0].trafficPercent))
        ? saved : null
    }

    const requiresRolling = tool === 'request_pause' || Boolean(simulation)
    if (requiresRolling && rollout.state !== 'rolling') return await deny('Rollout state conflict', 409)
    const observation = tool === 'request_pause' ? observationFor(workspace) : null
    if (tool === 'request_pause' && !observation) return await deny('Observation conflict', 409)

    const createdAt = new Date()
    const filter = {
      _id: actor.workspaceId,
      expiresAt: { $gt: createdAt },
      rollouts: { $elemMatch: { ...rolloutMatch.$elemMatch, revision: rollout.revision } },
    }
    if (requiresRolling) filter.rollouts.$elemMatch.state = 'rolling'
    let record
    let recordKey
    let responseKey
    let event
    let updatedRollout
    if (tool === 'add_observation') {
      const trafficPercent = simulation?.trafficPercent ?? rollout.trafficPercent
      if (trafficPercent !== rollout.trafficPercent) {
        if (rollout.revision === Number.MAX_SAFE_INTEGER) throw new Error('Revision cannot advance')
        updatedRollout = { ...rollout, trafficPercent, revision: rollout.revision + 1 }
      }
      record = {
        id: randomUUID(), rolloutId: rollout.id, rolloutRevision: updatedRollout?.revision ?? rollout.revision,
        agentId: actor.id, note: input.note.trim(),
        evidence: {
          candidateVersion: rollout.candidateVersion, stableVersion: rollout.stableVersion,
          trafficPercent, metrics: structuredClone(rollout.metrics),
        },
        createdAt,
      }
      if (simulation) {
        record.recommendation = simulation.recommendation
        record.evidence.simulated = true
        record.evidence.metrics = {
          windowMinutes: SAMPLE_WINDOW_MINUTES,
          candidateErrorRate: simulation.candidateErrorRate,
          stableErrorRate: STABLE_ERROR_RATE,
          requestCount: simulation.requestCount,
        }
      }
      recordKey = 'observations'
      responseKey = 'observation'
      event = auditEvent('Observed', 'Observation recorded', createdAt)
    } else {
      record = {
        id: requestId, agentId: actor.id, rolloutId: rollout.id, rolloutRevision: rollout.revision,
        observationId: observation.id, status: 'pending', createdAt,
      }
      recordKey = 'pauseRequests'
      responseKey = 'pauseRequest'
      event = auditEvent('Requested', 'Pause requested', createdAt)
      filter.observations = { $elemMatch: { ...observationMatch, rolloutRevision: rollout.revision } }
      if (observation.evidence?.simulated) {
        record.trafficPercent = observation.evidence.trafficPercent
        filter.rollouts.$elemMatch.trafficPercent = record.trafficPercent
        filter.observations.$elemMatch.recommendation = 'recommend_pause'
        filter.observations.$elemMatch['evidence.trafficPercent'] = record.trafficPercent
      }
    }

    // A traffic change and the observation of that revision belong to the same simulation run.
    const update = { $push: { [recordKey]: record, auditEvents: event } }
    if (updatedRollout) {
      update.$set = { 'rollouts.$.trafficPercent': updatedRollout.trafficPercent }
      update.$inc = { 'rollouts.$.revision': 1 }
    }
    const result = await workspaces.updateOne(filter, update)
    if (result.acknowledged === true && result.matchedCount === 1 && result.modifiedCount === 1) {
      const body = { requestId, [responseKey]: record }
      if (updatedRollout) body.rollout = updatedRollout
      return { status: 200, body }
    }
    if (result.acknowledged === true && result.matchedCount === 0 && result.modifiedCount === 0) {
      // Recheck only the scoped target to classify a definite conditional miss.
      const current = await readTarget()
      if (!current) return await deny('Target not allowed')
      const currentRollout = current.rollouts[0]
      if (!validRevision(currentRollout)) throw new Error('Invalid stored rollout revision')
      if (currentRollout.revision !== rollout.revision
        || (requiresRolling && currentRollout.state !== 'rolling')) {
        return await deny('Rollout state conflict', 409)
      }
      if (tool === 'request_pause' && !observationFor(current)) return await deny('Observation conflict', 409)
    }
    throw new Error('Record and audit were not confirmed')
  } catch {
    return { status: 503, body: { requestId, error: 'Rollout service unavailable' } }
  }
}
