import { MongoClient } from 'mongodb'
import { createApp } from './app.js'

const mongoUri = process.env.MONGODB_URI ?? 'mongodb://127.0.0.1:27018/release_ledger'
const client = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 2000 })

createApp(client.db()).listen(3001, '127.0.0.1', () => {
  console.log('API listening at http://127.0.0.1:3001')
})
