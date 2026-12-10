import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { createApp } from './app.js'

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
