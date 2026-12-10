import express from 'express'
import { fileURLToPath } from 'node:url'

export function createApp(database) {
  const app = express()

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
