import { MongoClient } from 'mongodb'
import { createApp } from './app.js'

const mongoUri = process.env.MONGODB_URI ?? 'mongodb://127.0.0.1:27018/release_ledger'
const client = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 2000 })
const port = Number(process.env.PORT ?? 3001)
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be an integer from 1 to 65535')
const host = process.env.BIND_HOST || (process.env.PORT ? '0.0.0.0' : '127.0.0.1')

createApp(client.db(), {
  agentToken: process.env.AGENT_TOKEN,
  workspaceId: process.env.AGENT_WORKSPACE_ID ?? 'local-demo',
  demoAccessCode: process.env.DEMO_ACCESS_CODE,
  sessionSecret: process.env.SESSION_SECRET,
  appOrigin: process.env.APP_ORIGIN ?? 'http://127.0.0.1:5173',
}).listen(port, host, () => {
  console.log(`API listening at http://${host}:${port}`)
})
