import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import net from 'node:net'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import { MongoClient } from 'mongodb'

const projectRoot = fileURLToPath(new URL('../', import.meta.url))
const databaseName = `rollout_production_check_${randomUUID().replaceAll('-', '')}`
const sessionSecret = randomBytes(32).toString('hex')
const agentToken = process.env.AGENT_TOKEN || randomBytes(32).toString('hex')
const appOrigin = 'https://local-render-check.example'
const secrets = [sessionSecret, agentToken, process.env.SESSION_SECRET].filter(Boolean)
const interrupted = new AbortController()
let client
let database
let connected = false
let child
let childClosed
let childOutput = ''
let childFailure
let baseUrl

function same(actual, expected, message) {
  assert.ok(isDeepStrictEqual(actual, expected), message)
}

function isolatedMongoUri() {
  let uri
  try { uri = new URL(process.env.MONGODB_URI ?? 'mongodb://127.0.0.1:27018/release_ledger') } catch {
    assert.fail('MONGODB_URI must be a single loopback mongodb:// URI for this check.')
  }
  assert.ok(uri.protocol === 'mongodb:' && ['127.0.0.1', 'localhost', '[::1]'].includes(uri.hostname),
    'This check only permits a single loopback MongoDB host: 127.0.0.1, localhost, or ::1.')
  assert.ok(!uri.hash, 'MONGODB_URI must not contain a fragment.')
  if (uri.username && !uri.searchParams.has('authSource')) {
    uri.searchParams.set('authSource', decodeURIComponent(uri.pathname.slice(1)) || 'admin')
  }
  uri.pathname = `/${databaseName}`
  // A loopback seed must never discover and contact additional replica-set hosts.
  uri.searchParams.set('directConnection', 'true')
  return uri.toString()
}

async function freePort() {
  const reservation = net.createServer()
  reservation.listen(0, '127.0.0.1')
  await once(reservation, 'listening')
  const port = reservation.address().port
  await new Promise((resolve, reject) => reservation.close((error) => error ? reject(error) : resolve()))
  return port
}

function signal(timeout = 5000) {
  return AbortSignal.any([interrupted.signal, AbortSignal.timeout(timeout)])
}

async function request(path, { body, cookie, origin = appOrigin, authorization } = {}) {
  const response = await fetch(new URL(path, baseUrl), {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json', origin }),
      ...(cookie ? { cookie } : {}), ...(authorization ? { authorization } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: signal(),
  })
  const setCookie = response.headers.get('set-cookie')
  const cookieValue = setCookie?.split(';')[0]
  if (cookieValue) secrets.push(cookieValue)
  return { status: response.status, body: await response.json(), setCookie, cookie: cookieValue }
}

async function waitForServer(port) {
  const deadline = Date.now() + 12000
  while (Date.now() < deadline) {
    interrupted.signal.throwIfAborted()
    assert.ok(!childFailure && child.exitCode === null && child.signalCode === null,
      'The production server exited before becoming ready; check the entrypoint configuration.')
    try {
      const response = await fetch(new URL('/api/health', baseUrl), { signal: signal(1000) })
      if (response.status === 200) {
        same(await response.json(), { database: 'connected' }, 'The production API must report MongoDB connected.')
        assert.ok(childOutput.includes(`API listening at http://127.0.0.1:${port}`),
          'The server must report the selected PORT and loopback BIND_HOST.')
        return
      }
    } catch (error) {
      if (error.code === 'ERR_ASSERTION') throw error
    }
    await delay(100)
  }
  assert.fail('The production server did not become healthy on its selected loopback port.')
}

async function stopChild() {
  if (!child) return
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
  if (await Promise.race([childClosed.then(() => true), delay(3000).then(() => false)])) return
  child.kill('SIGKILL')
  assert.ok(await Promise.race([childClosed.then(() => true), delay(2000).then(() => false)]),
    'The temporary production server did not exit during cleanup.')
}

const onInterrupt = () => { interrupted.abort(); child?.kill('SIGTERM') }
process.once('SIGINT', onInterrupt)
process.once('SIGTERM', onInterrupt)

try {
  const mongoUri = isolatedMongoUri()
  const builtHtml = await readFile(new URL('../dist/index.html', import.meta.url), 'utf8')
  const scriptPaths = [...builtHtml.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map((match) => match[1])
  assert.ok(scriptPaths.length > 0, 'Build the frontend before running this check; dist must include a JavaScript bundle.')
  client = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 2000 })
  database = client.db(databaseName)
  await client.connect()
  connected = true
  const port = await freePort()
  baseUrl = `http://127.0.0.1:${port}`
  const childEnvironment = { ...process.env }
  delete childEnvironment.DEMO_ACCESS_CODE
  child = spawn(process.execPath, ['server/index.js'], {
    cwd: projectRoot,
    env: {
      ...childEnvironment,
      NODE_ENV: 'production', PORT: String(port), BIND_HOST: '127.0.0.1',
      MONGODB_URI: mongoUri, AGENT_WORKSPACE_ID: 'unused-production-check', AGENT_TOKEN: '',
      SESSION_SECRET: sessionSecret, APP_ORIGIN: appOrigin,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.on('error', (error) => { childFailure = error })
  childClosed = new Promise((resolve) => child.once('close', resolve))
  const capture = (chunk) => { childOutput = (childOutput + chunk.toString()).slice(-16384) }
  child.stdout.on('data', capture)
  child.stderr.on('data', capture)
  await waitForServer(port)

  const index = await fetch(baseUrl, { signal: signal() })
  assert.equal(index.status, 200, 'The normal production entrypoint must serve the built frontend.')
  assert.ok(index.headers.get('content-type')?.includes('text/html'), 'The root response must be HTML.')
  assert.equal(await index.text(), builtHtml, 'The root response must be the existing Vite build.')
  for (const path of scriptPaths) {
    assert.ok(/^\/assets\/[A-Za-z0-9_-]+\.js$/.test(path), 'The build must reference local JavaScript assets only.')
    const asset = await fetch(new URL(path, baseUrl), { signal: signal() })
    assert.equal(asset.status, 200, 'Every built JavaScript asset must be served.')
    assert.ok(asset.headers.get('content-type')?.includes('javascript'), 'Built scripts need a JavaScript content type.')
    const bytes = Buffer.from(await asset.arrayBuffer())
    const localBytes = await readFile(new URL(`../dist${path}`, import.meta.url))
    assert.ok(bytes.equals(localBytes), 'The served JavaScript must match the existing build.')
    for (const secret of secrets) assert.ok(!bytes.includes(Buffer.from(secret)), 'Built JavaScript must not contain credentials.')
  }

  const agent = await request('/api/agent/tools', {
    body: { tool: 'get_rollout', service: 'Checkout', rolloutId: 'checkout-r42' },
    authorization: `Bearer ${agentToken}`,
  })
  assert.equal(agent.status, 401, 'An empty production AGENT_TOKEN must disable direct bearer-agent access.')
  const deniedStart = await request('/api/reviewer/sign-in', {
    body: {}, origin: 'https://other-origin.example',
  })
  assert.equal(deniedStart.status, 403, 'Starting a demo from another origin must be refused.')

  const signedIn = await request('/api/reviewer/sign-in', { body: {} })
  assert.equal(signedIn.status, 200, 'The reviewer must be able to start the demo without a code.')
  assert.ok(signedIn.cookie && signedIn.setCookie, 'Starting the demo must set a session cookie.')
  for (const flag of ['Secure', 'HttpOnly', 'SameSite=Strict', 'Path=/api/reviewer']) {
    assert.ok(signedIn.setCookie.split(';').map((part) => part.trim()).includes(flag),
      `The HTTPS-origin session cookie must include ${flag}.`)
  }
  const workspaceId = signedIn.body.workspace?._id
  assert.ok(typeof workspaceId === 'string', 'Starting the demo must return its isolated workspace.')
  const workspaces = database.collection('workspaces')
  const original = await workspaces.findOne({ _id: workspaceId })
  assert.ok(original, 'The reviewer workspace must persist in the generated test database.')
  const originalCheckout = original.rollouts.find((item) => item.id === 'checkout-r42')
  assert.ok(originalCheckout, 'The production fixture must include Checkout.')

  // Manually forwarding the Secure cookie simulates the HTTPS-terminating proxy;
  // these requests stay on loopback HTTP and do not claim to test TLS itself.
  const run = await request('/api/reviewer/demo/run', { cookie: signedIn.cookie, body: {} })
  assert.equal(run.status, 200, 'The fixed production demo scenario must succeed.')
  same(run.body.results?.map((result) => result.status), [403, 200, 200, 200],
    'The fixed scenario must deny Billing, read Checkout, observe, and request a pause.')
  const pending = run.body.results.at(-1).body.pauseRequest
  assert.ok(pending?.id && pending.status === 'pending', 'The scenario must return a pending pause request.')
  const approved = await request(`/api/reviewer/requests/${encodeURIComponent(pending.id)}/decision`, {
    cookie: signedIn.cookie, body: { decision: 'approve', rolloutRevision: pending.rolloutRevision },
  })
  assert.equal(approved.status, 200, 'The production reviewer must be able to approve the request.')
  const beforeApply = await workspaces.findOne({ _id: workspaceId })
  same(beforeApply.rollouts, original.rollouts, 'Request and approval must preserve rolling state, traffic, and CI.')
  const applied = await request('/api/reviewer/demo/apply', { cookie: signedIn.cookie, body: { requestId: pending.id } })
  assert.equal(applied.status, 200, 'The approved pause must apply through the production entrypoint.')
  const retry = await request('/api/reviewer/demo/apply', { cookie: signedIn.cookie, body: { requestId: pending.id } })
  assert.equal(retry.status, 409, 'A repeated apply must return 409.')
  assert.equal(retry.body.error, 'Already applied', 'The retry must identify the already-consumed approval.')

  const stored = await workspaces.findOne({ _id: workspaceId })
  const checkout = stored.rollouts.find((item) => item.id === 'checkout-r42')
  same(checkout, { ...originalCheckout, state: 'paused', revision: 2 },
    'The stored Checkout rollout must be paused at 10%, revision 2, with its other fixture fields preserved.')
  assert.equal(checkout.trafficPercent, 10, 'Applying must preserve 10% traffic.')
  same(stored.rollouts.filter((item) => item.id !== 'checkout-r42'),
    original.rollouts.filter((item) => item.id !== 'checkout-r42'), 'Billing and other rollouts must remain unchanged.')
  const lifecycle = ['Requested', 'Approved', 'Applied'].map((outcome) => {
    const events = stored.auditEvents.filter((event) => event.requestId === pending.id && event.outcome === outcome)
    assert.equal(events.length, 1, `The request must have exactly one ${outcome} event.`)
    assert.ok(events[0].time instanceof Date, `${outcome} must have its own persisted server timestamp.`)
    return events[0]
  })
  assert.ok(lifecycle[0].time <= lifecycle[1].time && lifecycle[1].time <= lifecycle[2].time,
    'The separate lifecycle timestamps must be chronologically ordered.')
  assert.equal(stored.auditEvents.filter((event) => event.outcome === 'Applied').length, 1,
    'The workspace must contain exactly one Applied event after the retry.')
  assert.equal(stored.auditEvents.filter((event) => event.requestId === pending.id && event.outcome === 'Already applied').length, 1,
    'The duplicate apply must have its own Already applied audit outcome.')
  for (const secret of secrets) assert.ok(!JSON.stringify(stored.auditEvents).includes(secret), 'Audit events must exclude secrets.')
  const crossOrigin = await request('/api/reviewer/reset', {
    cookie: signedIn.cookie, body: {}, origin: 'https://other-origin.example',
  })
  assert.equal(crossOrigin.status, 403, 'Another origin must not authorize a reviewer write.')
  same(await workspaces.findOne({ _id: workspaceId }), stored, 'The cross-origin write must leave stored data unchanged.')

  console.log('PASS: Actual production entrypoint honored PORT and loopback BIND_HOST; MongoDB, built HTML, and JavaScript assets are healthy.')
  console.log('PASS: Direct agent access is disabled; HTTPS-origin cookie flags and origin checks passed using a local proxy simulation.')
  console.log('PASS: Reviewer approval/apply/retry persisted one pause at 10%, revision 2, and separate lifecycle audit events.')
} catch (error) {
  let message = error.code === 'ERR_ASSERTION' ? error.message
    : error.code === 'ENOENT' ? 'Build the frontend before running this check; dist/index.html or a referenced asset is missing.'
      : 'Local production verification failed; check the entrypoint, built assets, and loopback MongoDB.'
  for (const secret of secrets) message = message.replaceAll(secret, '[redacted]')
  console.error(`Check failed: ${message}`)
  process.exitCode = 1
} finally {
  try {
    await stopChild()
  } catch {
    console.error('Cleanup failed: the temporary server could not be stopped.')
    process.exitCode = 1
  }
  try {
    if (connected) {
      assert.ok(/^rollout_production_check_[a-f0-9]{32}$/.test(databaseName) && database.databaseName === databaseName,
        'Cleanup is restricted to this generated test database.')
      await database.dropDatabase()
    }
  } catch {
    console.error('Cleanup failed: the generated test database could not be removed.')
    process.exitCode = 1
  } finally {
    await client?.close()
    process.removeListener('SIGINT', onInterrupt)
    process.removeListener('SIGTERM', onInterrupt)
  }
}
