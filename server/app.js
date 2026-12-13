import express from 'express'
import { timingSafeEqual } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { agentActor, executeAgentTool } from './agent-tools.js'
import { installReviewerRoutes } from './reviewer.js'

export function createApp(database, {
  agentToken = '', workspaceId = 'local-demo', sessionSecret = '',
  appOrigin = 'http://127.0.0.1:5173', provisioningClientIp,
} = {}) {
  const app = express()
  const expectedToken = Buffer.from(agentToken)

  function authenticate(request, response, next) {
    const authorizationCount = request.rawHeaders.filter((name, index) =>
      index % 2 === 0 && name.toLowerCase() === 'authorization').length
    const match = /^Bearer ([^\s,]+)$/i.exec(request.get('authorization') ?? '')
    const suppliedToken = Buffer.from(match?.[1] ?? '')
    if (authorizationCount !== 1 || !agentToken.trim() || !match
      || suppliedToken.length !== expectedToken.length || !timingSafeEqual(suppliedToken, expectedToken)) {
      return response.status(401).json({ error: 'Unauthorized' })
    }
    // Identity, workspace, tools, and service scope come only from server configuration.
    response.locals.actor = agentActor(workspaceId)
    next()
  }

  app.post('/api/agent/tools', authenticate, express.json({ limit: '8kb' }), async (request, response) => {
    response.set('Cache-Control', 'no-store')
    const result = await executeAgentTool(database, response.locals.actor, request.body)
    return response.status(result.status).json(result.body)
  })

  installReviewerRoutes(app, database, { sessionSecret, appOrigin, provisioningClientIp })

  app.use('/api/agent/tools', (error, _request, response, next) => {
    if (error.type === 'entity.parse.failed' || error.type === 'entity.too.large'
      || error.status === 400 || error.status === 415) {
      return response.status(400).json({ error: 'Invalid input' })
    }
    next(error)
  })

  app.get('/api/health', async (_request, response) => {
    try {
      await database.command({ ping: 1 })
      response.json({ database: 'connected' })
    } catch {
      response.status(503).json({ database: 'unavailable' })
    }
  })

  app.use(express.static(fileURLToPath(new URL('../dist', import.meta.url))))
  return app
}
