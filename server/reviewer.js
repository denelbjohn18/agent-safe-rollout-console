import express from 'express'
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { evaluateCheckoutSample, isCheckoutSample } from '../shared/checkout-simulation.js'
import { createWorkspace } from './fixtures.js'
import { agentActor, executeAgentTool } from './agent-tools.js'

const sessionLifetime = 24 * 60 * 60 * 1000
const cookieName = 'rollout_session'
const cookiePath = '/api/reviewer'

function exactObject(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key))
}

function identifier(value) {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value)
}

function sameSecret(actual, expected) {
  if (typeof actual !== 'string' || typeof expected !== 'string') return false
  const supplied = Buffer.from(actual)
  const configured = Buffer.from(expected)
  return supplied.length === configured.length && timingSafeEqual(supplied, configured)
}

function confirmed(result) {
  return result.acknowledged === true && result.matchedCount === 1 && result.modifiedCount === 1
}

export function installReviewerRoutes(app, database, { demoAccessCode = '', sessionSecret = '', appOrigin = '' } = {}) {
  const router = express.Router()
  const json = express.json({ limit: '8kb' })
  let originValid = false
  try {
    const configured = new URL(appOrigin)
    originValid = ['http:', 'https:'].includes(configured.protocol) && configured.origin === appOrigin
  } catch { /* Missing or malformed configuration keeps reviewer routes unavailable. */ }
  const configured = typeof demoAccessCode === 'string' && Boolean(demoAccessCode.trim())
    && typeof sessionSecret === 'string' && Boolean(sessionSecret.trim()) && originValid
  const secure = typeof appOrigin === 'string' && appOrigin.startsWith('https:')
  const badSignIns = new Map()

  const unavailable = (response) => response.status(503).json({ error: 'Reviewer service unavailable' })
  const invalid = (response) => response.status(400).json({ error: 'Invalid input' })
  const unauthorized = (response) => response.status(401).json({ error: 'Unauthorized' })
  const sign = (sessionId) => createHmac('sha256', sessionSecret).update(sessionId).digest('hex')

  function setSessionCookie(response, sessionId) {
    response.cookie(cookieName, `${sessionId}.${sign(sessionId)}`, {
      httpOnly: true, sameSite: 'strict', secure, path: cookiePath, maxAge: sessionLifetime,
    })
  }

  function sessionIdFrom(request) {
    const values = (request.get('cookie') ?? '').split(';')
      .map((part) => part.trim()).filter((part) => part.startsWith(`${cookieName}=`))
    if (values.length !== 1) return null
    const value = values[0].slice(cookieName.length + 1)
    const match = /^([a-f0-9]{64})\.([a-f0-9]{64})$/.exec(value)
    return match && sameSecret(match[2], sign(match[1])) ? match[1] : null
  }

  router.use((request, response, next) => {
    response.set('Cache-Control', 'no-store')
    if (!configured) return unavailable(response)
    if (request.method === 'POST' && request.get('origin') !== appOrigin) {
      return response.status(403).json({ error: 'Origin not allowed' })
    }
    next()
  })

  async function authenticate(request, response, next) {
    const sessionId = sessionIdFrom(request)
    if (!sessionId) return unauthorized(response)
    try {
      const session = await database.collection('reviewerSessions').findOne({
        sessionId, expiresAt: { $gt: new Date() },
      })
      if (!session) return unauthorized(response)
      response.locals.reviewerSession = session
      next()
    } catch {
      return unavailable(response)
    }
  }

  function signInThrottle(request, response, next) {
    const now = Date.now()
    for (const [ip, entry] of badSignIns) {
      if (entry.expiresAt <= now) badSignIns.delete(ip)
    }
    const entry = badSignIns.get(request.ip)
    if (entry?.count >= 5) {
      response.set('Retry-After', String(Math.max(1, Math.ceil((entry.expiresAt - now) / 1000))))
      return response.status(429).json({ error: 'Too many sign-in attempts' })
    }
    next()
  }

  function recordBadSignIn(request) {
    if (!badSignIns.has(request.ip) && badSignIns.size >= 1000) {
      badSignIns.delete(badSignIns.keys().next().value)
    }
    const entry = badSignIns.get(request.ip) ?? { count: 0, expiresAt: Date.now() + 15 * 60 * 1000 }
    entry.count += 1
    badSignIns.set(request.ip, entry)
  }

  // Recheck after parsing: queued bodies may finish after another attempt reaches the limit.
  router.post('/sign-in', signInThrottle, json, signInThrottle, async (request, response) => {
    if (!exactObject(request.body, ['accessCode']) || typeof request.body.accessCode !== 'string'
      || request.body.accessCode.length === 0 || request.body.accessCode.length > 2000) {
      recordBadSignIn(request)
      return invalid(response)
    }
    if (!sameSecret(request.body.accessCode, demoAccessCode)) {
      recordBadSignIn(request)
      return unauthorized(response)
    }
    try {
      const now = new Date()
      const workspace = createWorkspace({ id: randomUUID(), now })
      const session = {
        _id: randomUUID(), sessionId: randomBytes(32).toString('hex'),
        reviewerId: `reviewer-${randomUUID()}`, workspaceId: workspace._id,
        createdAt: now, expiresAt: workspace.expiresAt,
      }
      const workspaceResult = await database.collection('workspaces').insertOne(workspace)
      if (workspaceResult.acknowledged !== true) throw new Error('Workspace was not persisted')
      const sessionResult = await database.collection('reviewerSessions').insertOne(session)
      if (sessionResult.acknowledged !== true) throw new Error('Session was not persisted')
      badSignIns.delete(request.ip)
      setSessionCookie(response, session.sessionId)
      return response.json({ workspace })
    } catch {
      return unavailable(response)
    }
  })

  router.get('/workspace', authenticate, async (_request, response) => {
    try {
      const workspace = await database.collection('workspaces').findOne({
        _id: response.locals.reviewerSession.workspaceId, expiresAt: { $gt: new Date() },
      })
      if (!workspace) return unauthorized(response)
      return response.json({ workspace })
    } catch {
      return unavailable(response)
    }
  })

  router.post('/reset', authenticate, json, async (request, response) => {
    if (!exactObject(request.body, [])) return invalid(response)
    try {
      const session = response.locals.reviewerSession
      const now = new Date()
      const workspace = createWorkspace({ id: randomUUID(), now })
      const sessionId = randomBytes(32).toString('hex')
      const inserted = await database.collection('workspaces').insertOne(workspace)
      if (inserted.acknowledged !== true) throw new Error('Workspace was not persisted')
      const result = await database.collection('reviewerSessions').updateOne({
        _id: session._id, sessionId: session.sessionId, expiresAt: { $gt: now },
      }, { $set: { sessionId, workspaceId: workspace._id, createdAt: now, expiresAt: workspace.expiresAt } })
      if (!confirmed(result)) {
        if (result.acknowledged === true && result.matchedCount === 0 && result.modifiedCount === 0) {
          return unauthorized(response)
        }
        throw new Error('Session rotation was not confirmed')
      }
      setSessionCookie(response, sessionId)
      return response.json({ workspace })
    } catch {
      return unavailable(response)
    }
  })

  router.post('/requests/:requestId/decision', authenticate, json, async (request, response) => {
    const { requestId } = request.params
    const input = request.body
    if (!identifier(requestId) || !exactObject(input, ['decision', 'rolloutRevision'])
      || !['approve', 'reject'].includes(input.decision)
      || !Number.isSafeInteger(input.rolloutRevision) || input.rolloutRevision < 0) return invalid(response)

    try {
      const session = response.locals.reviewerSession
      const workspaces = database.collection('workspaces')
      const requestMatch = { $elemMatch: { id: requestId } }
      const workspace = await workspaces.findOne({
        _id: session.workspaceId, expiresAt: { $gt: new Date() }, pauseRequests: requestMatch,
      }, { projection: { _id: 0, pauseRequests: requestMatch } })
      const saved = workspace?.pauseRequests?.[0]

      function event(outcome, reason, time = new Date()) {
        return {
          requestId, time, actor: session.reviewerId, tool: input.decision,
          target: { service: 'Checkout', rolloutId: saved?.rolloutId ?? 'unknown' }, outcome, reason,
        }
      }
      async function conflict() {
        const result = await workspaces.updateOne({
          _id: session.workspaceId, expiresAt: { $gt: new Date() },
        }, { $push: { auditEvents: event('Denied', 'Request conflict') } })
        if (!confirmed(result)) throw new Error('Denial was not persisted')
        return response.status(409).json({ requestId, error: 'Request conflict' })
      }

      if (!saved || saved.status !== 'pending' || saved.rolloutRevision !== input.rolloutRevision) {
        return await conflict()
      }
      if (!identifier(saved.agentId) || !identifier(saved.rolloutId)) throw new Error('Invalid saved request')
      const decidedAt = new Date()
      const traffic = saved.trafficPercent === undefined ? {} : { trafficPercent: saved.trafficPercent }
      const match = {
        id: requestId, status: 'pending', agentId: saved.agentId,
        rolloutId: saved.rolloutId, rolloutRevision: input.rolloutRevision, ...traffic,
      }
      const filter = {
        _id: session.workspaceId, expiresAt: { $gt: decidedAt }, pauseRequests: { $elemMatch: match },
      }
      const approved = input.decision === 'approve'
      const fields = {
        status: approved ? 'approved' : 'rejected', reviewerId: session.reviewerId, decidedAt,
      }
      if (approved) {
        filter.rollouts = { $elemMatch: {
          id: saved.rolloutId, service: 'Checkout', revision: input.rolloutRevision, state: 'rolling', ...traffic,
        } }
        fields.grant = {
          agentId: saved.agentId, action: 'pause', rolloutId: saved.rolloutId,
          rolloutRevision: input.rolloutRevision, expiresAt: new Date(decidedAt.getTime() + 5 * 60 * 1000),
          consumedAt: null,
        }
      }
      const update = {
        $set: Object.fromEntries(Object.entries(fields).map(([key, value]) => [`pauseRequests.$[pause].${key}`, value])),
        $push: { auditEvents: event(approved ? 'Approved' : 'Rejected', approved ? 'Pause approved' : 'Pause rejected', decidedAt) },
      }
      if (!approved) update.$unset = { 'pauseRequests.$[pause].grant': '' }
      const result = await workspaces.updateOne(filter, update, {
        arrayFilters: [Object.fromEntries(Object.entries(match).map(([key, value]) => [`pause.${key}`, value]))],
      })
      if (confirmed(result)) {
        const pauseRequest = { ...saved, ...fields }
        if (!approved) delete pauseRequest.grant
        return response.json({ requestId, pauseRequest })
      }
      if (result.acknowledged === true && result.matchedCount === 0 && result.modifiedCount === 0) {
        return await conflict()
      }
      throw new Error('Decision was not confirmed')
    } catch {
      return unavailable(response)
    }
  })

  router.post('/demo/run', authenticate, json, async (request, response) => {
    const input = request.body
    const legacy = exactObject(input, [])
    if (!legacy && !isCheckoutSample(input)) return invalid(response)
    try {
      const actor = agentActor(response.locals.reviewerSession.workspaceId)
      const results = []
      const run = async (input, expectedStatus, options) => {
        const result = await executeAgentTool(database, actor, input, options)
        results.push(result)
        return result.status === expectedStatus
      }
      if (!await run({ tool: 'get_rollout', service: 'Billing', rolloutId: 'billing-r17' }, 403)) {
        return response.status(results.at(-1).status).json({ results })
      }
      const target = { service: 'Checkout', rolloutId: 'checkout-r42' }
      if (!await run({ tool: 'get_rollout', ...target }, 200)) {
        return response.status(results.at(-1).status).json({ results })
      }
      const evaluation = legacy ? null : evaluateCheckoutSample(input)
      const simulation = evaluation ? { ...input, recommendation: evaluation.recommendation } : null
      const note = evaluation?.reason ?? 'Candidate errors are elevated in the five-minute sample.'
      if (!await run({ tool: 'add_observation', ...target, note }, 200, { simulation })) {
        return response.status(results.at(-1).status).json({ results })
      }
      if (!evaluation || evaluation.recommendation === 'recommend_pause') {
        await run({ tool: 'request_pause', ...target, observationId: results.at(-1).body.observation.id }, 200)
      }
      return response.status(results.at(-1).status).json({ results })
    } catch {
      return unavailable(response)
    }
  })

  router.post('/demo/apply', authenticate, json, async (request, response) => {
    if (!exactObject(request.body, ['requestId']) || !identifier(request.body.requestId)) return invalid(response)
    try {
      const result = await executeAgentTool(database, agentActor(response.locals.reviewerSession.workspaceId), {
        tool: 'apply_pause', service: 'Checkout', rolloutId: 'checkout-r42', requestId: request.body.requestId,
      })
      return response.status(result.status).json(result.body)
    } catch {
      return unavailable(response)
    }
  })

  router.use((error, _request, response, _next) => {
    if (error.type === 'entity.parse.failed' || error.type === 'entity.too.large'
      || error.status === 400 || error.status === 415) return invalid(response)
    return unavailable(response)
  })
  app.use(cookiePath, router)
}
