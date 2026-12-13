import { isIP } from 'node:net'
import { MongoClient } from 'mongodb'
import { createApp } from '../server/app.js'

const mongoUri = process.env.MONGODB_URI
if (!mongoUri) throw new Error('MONGODB_URI must be set for the Vercel API')

const client = new MongoClient(mongoUri, { maxPoolSize: 5, serverSelectionTimeoutMS: 5000 })
const productionDomain = process.env.VERCEL_PROJECT_PRODUCTION_URL
const productionOrigin = process.env.VERCEL_ENV === 'production' && productionDomain
  ? `https://${productionDomain}`
  : ''

export default createApp(client.db(), {
  agentToken: process.env.AGENT_TOKEN,
  workspaceId: process.env.AGENT_WORKSPACE_ID,
  sessionSecret: process.env.SESSION_SECRET,
  appOrigin: process.env.APP_ORIGIN || productionOrigin,
  provisioningClientIp(request) {
    // Vercel supplies the public client IP. Local Express uses the socket address.
    const ip = request.get('x-vercel-forwarded-for') ?? ''
    return isIP(ip) ? ip : request.ip
  },
})
