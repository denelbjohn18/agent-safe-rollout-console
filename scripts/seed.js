import { MongoClient } from 'mongodb'
import { createWorkspace } from '../server/fixtures.js'

const mongoUri = process.env.MONGODB_URI ?? 'mongodb://127.0.0.1:27018/release_ledger'
const workspaceId = process.env.AGENT_WORKSPACE_ID ?? 'local-demo'
const client = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 2000 })

try {
  await client.connect()
  const result = await client.db().collection('workspaces').updateOne(
    { _id: workspaceId },
    { $setOnInsert: createWorkspace({ id: workspaceId }) },
    { upsert: true },
  )
  console.log(result.upsertedCount === 1
    ? `Created workspace ${workspaceId} with Checkout and Billing fixtures.`
    : `Workspace ${workspaceId} already exists; preserved its data.`)
} finally {
  await client.close()
}
