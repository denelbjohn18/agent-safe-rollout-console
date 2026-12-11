import { test, expect } from '@playwright/test'
import { MongoClient } from 'mongodb'

const accessCode = process.env.DEMO_ACCESS_CODE
const origin = process.env.APP_ORIGIN ?? 'http://127.0.0.1:5173'

test.beforeAll(() => {
  if (!accessCode?.trim()) throw new Error('Set DEMO_ACCESS_CODE before running the browser walkthrough.')
})

async function signIn(page, landingScreenshot) {
  await page.goto('/')
  const start = page.getByRole('button', { name: 'Start guided demo', exact: true })
  await expect(start).toBeInViewport()
  const accessInput = page.getByLabel(/access code/i)
  const signInButton = page.getByRole('button', { name: /^Sign in$/i })
  await expect(accessInput).toBeHidden()
  if (landingScreenshot) {
    await expectLaptopStage(page, start, page.getByRole('figure'))
    const landing = page.locator('.landing')
    await expectViewportEdges(landing)
    await expect.poll(() => viewportBottomGap(landing)).toBeLessThanOrEqual(1)
    await page.screenshot({ path: landingScreenshot, fullPage: true })
  }
  await start.click()
  if (landingScreenshot) await expectLaptopStage(page, accessInput, signInButton)
  await accessInput.fill(accessCode)
  await signInButton.click()
  await expect(page.getByRole('heading', { name: 'Checkout', exact: true })).toBeVisible()
}

async function workspace(page) {
  const response = await page.request.get(new URL('/api/reviewer/workspace', origin).href)
  expect(response.status()).toBe(200)
  return (await response.json()).workspace
}

function checkout(saved) {
  return saved.rollouts.find((rollout) => rollout.id === 'checkout-r42')
}

function requestDetails(page) {
  return page.getByRole('region', { name: 'Pause request details' }).locator('summary').filter({ hasText: /^Request details$/ })
}

async function runAndReview(page, { verifyLaptopFit = false } = {}) {
  await expect(page.getByRole('button', { name: 'Approve pause', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Run demo agent', exact: true }).click()
  const review = page.getByRole('button', { name: 'Review pause request', exact: true })
  const outcomes = page.getByRole('list', { name: 'Demo agent outcomes' })
  await expect(review).toBeVisible()
  await expect(outcomes.getByRole('listitem')
    .filter({ hasText: 'Billing' }).getByText('Denied', { exact: true })).toBeVisible()
  if (verifyLaptopFit) {
    await expectLaptopGuideFrame(page, outcomes, review)
    await expect.poll(() => viewportBottomGap(page.locator('main .work-panel'))).toBeLessThanOrEqual(60)
    await page.screenshot({ path: test.info().outputPath('agent-run.png') })
  }
  const saved = await workspace(page)
  expect(saved.pauseRequests).toHaveLength(1)
  expect(saved.pauseRequests[0].status).toBe('pending')
  expect(saved.auditEvents.some((event) => event.target.service === 'Billing' && event.outcome === 'Denied')).toBe(true)
  await review.click()
  await expect(page.getByRole('button', { name: 'Approve pause', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Run demo agent', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Run agent apply', exact: true })).toHaveCount(0)
  return saved.pauseRequests[0]
}

async function tabTo(page, target, maximum = 24) {
  for (let step = 0; step < maximum; step += 1) {
    if (await target.evaluate((element) => element === document.activeElement)) return
    await page.keyboard.press('Tab')
  }
  await expect(target).toBeFocused()
}

async function expectFocusIndicator(target) {
  await expect(target).toBeFocused()
  expect(await target.evaluate((element) => {
    const style = getComputedStyle(element)
    return (style.outlineStyle !== 'none' && Number.parseFloat(style.outlineWidth) > 0)
      || style.boxShadow !== 'none'
  })).toBe(true)
}

async function expectNoHorizontalOverflow(page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
}

async function expectLaptopStage(page, ...elements) {
  await expectNoHorizontalOverflow(page)
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)
  for (const element of elements) await expect(element).toBeInViewport({ ratio: 1 })
}

function viewportBottomGap(locator) {
  return locator.evaluate((element) => window.innerHeight - element.getBoundingClientRect().bottom)
}

async function expectViewportEdges(locator) {
  await expect.poll(() => locator.evaluate((element) => {
    const { left, right } = element.getBoundingClientRect()
    return Math.max(Math.abs(left), Math.abs(window.innerWidth - right))
  })).toBeLessThanOrEqual(1)
}

async function expectLaptopGuideFrame(page, ...elements) {
  await expectLaptopStage(page, ...elements)
  await expectViewportEdges(page.locator('.guide-nav'))
  await expectViewportEdges(page.locator('main .work-panel'))
  await expect.poll(async () => Math.abs(await viewportBottomGap(page.locator('.guide-footer')))).toBeLessThanOrEqual(1)
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight)).toBeLessThanOrEqual(1)
}

test('reviewer completes the persisted walkthrough at 1280×600', async ({ page }) => {
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.setViewportSize({ width: 1280, height: 600 })
  await signIn(page, test.info().outputPath('landing.png'))
  const evidence = page.getByRole('region', { name: 'Error rate evidence' })
  await expect(evidence.getByText('v42', { exact: true })).toBeVisible()
  await expect(page.getByText('5.2%', { exact: true })).toBeVisible()
  await expect(page.getByText('0.4%', { exact: true })).toBeVisible()
  const rolloutDetails = page.getByRole('region', { name: 'Checkout rollout' })
  await expect(rolloutDetails.getByText('Rolling out', { exact: true })).toBeVisible()
  await expect(rolloutDetails.getByText('10% traffic', { exact: true })).toBeVisible()
  await expect(rolloutDetails.getByText('CI Passed', { exact: true }).filter({ visible: true })).toBeVisible()
  await expectLaptopGuideFrame(page, evidence, page.getByRole('button', { name: 'Run demo agent', exact: true }))
  const seeded = await workspace(page)
  expect(checkout(seeded)).toMatchObject({ state: 'rolling', trafficPercent: 10, revision: 1, ci: { verdict: 'passed' } })
  await page.screenshot({ path: test.info().outputPath('rollouts.png'), fullPage: true })

  const selected = await runAndReview(page, { verifyLaptopFit: true })
  const approve = page.getByRole('button', { name: 'Approve pause', exact: true })
  const preview = page.getByRole('region', { name: 'Change preview' })
  await expectLaptopGuideFrame(page, evidence, preview, approve)
  const requestId = page.getByText(selected.id, { exact: true })
  await expect(requestId).toBeHidden()
  await requestDetails(page).click()
  await expect(requestId).toBeVisible()
  await requestDetails(page).click()
  await page.evaluate(() => window.scrollTo(0, 0))
  await approve.click()
  const apply = page.getByRole('button', { name: 'Run agent apply', exact: true })
  await expectLaptopGuideFrame(page, preview, apply)
  await expect(page.getByRole('region', { name: 'Pause request details' })
    .getByText('Approved · waiting for agent', { exact: true })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Pause request details' })
    .getByText('Rolling out · 10%', { exact: true })).toBeVisible()
  const approved = await workspace(page)
  expect(checkout(approved)).toEqual(checkout(seeded))
  expect(approved.pauseRequests[0].status).toBe('approved')
  await page.screenshot({ path: test.info().outputPath('approved.png'), fullPage: true })

  await apply.click()
  const retry = page.getByRole('button', { name: 'Retry agent apply', exact: true })
  await expectLaptopGuideFrame(page, preview, retry)
  const viewAudit = page.getByRole('button', { name: 'View audit log', exact: true })
  await expect(viewAudit).toHaveCount(0)
  const applied = await workspace(page)
  expect(checkout(applied)).toEqual({ ...checkout(seeded), state: 'paused', revision: 2 })
  expect(applied.pauseRequests[0].status).toBe('applied')
  await expect(page.getByRole('region', { name: 'Pause request details' })
    .getByText('Paused · 10%', { exact: true })).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('applied.png'), fullPage: true })

  const duplicateResponse = page.waitForResponse((response) =>
    response.url().endsWith('/api/reviewer/demo/apply') && response.request().method() === 'POST')
  await retry.click()
  expect((await duplicateResponse).status()).toBe(409)
  await expect(page.getByRole('status')).toContainText(/Already applied/i)
  await expect(retry).toHaveCount(0)
  await expectLaptopGuideFrame(page, viewAudit)
  await viewAudit.click()
  const audit = page.getByRole('list', { name: 'Audit events' })
  await expectLaptopGuideFrame(page, audit.getByRole('listitem').last())
  for (const outcome of ['Requested', 'Approved', 'Applied', 'Already applied', 'Denied']) {
    const rows = audit.getByRole('listitem').filter({ has: page.getByText(outcome, { exact: true }) })
    await expect(rows).toHaveCount(1)
    await expect(rows.getByText(outcome, { exact: true }).first()).toBeVisible()
  }
  const persisted = await workspace(page)
  const lifecycle = ['Requested', 'Approved', 'Applied'].map((outcome) => {
    const events = persisted.auditEvents.filter((event) => event.requestId === selected.id && event.outcome === outcome)
    expect(events).toHaveLength(1)
    expect(Number.isFinite(Date.parse(events[0].time))).toBe(true)
    return events[0]
  })
  expect(Date.parse(lifecycle[0].time)).toBeLessThanOrEqual(Date.parse(lifecycle[1].time))
  expect(Date.parse(lifecycle[1].time)).toBeLessThanOrEqual(Date.parse(lifecycle[2].time))

  await page.reload()
  await expect(page.getByRole('link', { name: 'Audit Log', exact: true })).toBeVisible()
  expect(await workspace(page)).toEqual(persisted)
  await page.getByRole('link', { name: 'Audit Log', exact: true }).click()
  await expect(page.getByRole('list', { name: 'Audit events' }).getByRole('listitem')
    .filter({ has: page.getByText('Applied', { exact: true }) })).toHaveCount(1)
  expect(errors).toEqual([])
})

test('two reviewers stay isolated and reset preserves the abandoned workspace', async ({ browser }) => {
  const firstContext = await browser.newContext({ baseURL: origin, viewport: { width: 1280, height: 720 } })
  const secondContext = await browser.newContext({ baseURL: origin })
  const mongo = new MongoClient(process.env.MONGODB_URI ?? 'mongodb://127.0.0.1:27018/release_ledger', {
    serverSelectionTimeoutMS: 2000,
  })
  try {
    await mongo.connect()
    const first = await firstContext.newPage()
    const second = await secondContext.newPage()
    await signIn(first)
    await signIn(second)
    const selected = await runAndReview(first)
    await first.getByRole('button', { name: 'Approve pause', exact: true }).click()
    await expect(first.getByRole('button', { name: 'Run agent apply', exact: true })).toBeVisible()
    const firstBefore = await workspace(first)
    const secondSelected = await runAndReview(second)
    const secondBefore = await workspace(second)
    expect(firstBefore._id).not.toBe(secondBefore._id)
    expect(selected.id).not.toBe(secondSelected.id)
    await requestDetails(second).click()
    await expect(second.getByText(secondSelected.id, { exact: true })).toBeVisible()
    await expect(second.getByText(selected.id, { exact: true })).toHaveCount(0)
    const storedBefore = await mongo.db().collection('workspaces').findOne({ _id: firstBefore._id })

    await first.getByRole('button', { name: 'Reset demo', exact: true }).click()
    const confirmation = first.getByRole('region', { name: 'Reset confirmation' })
    await expect(confirmation).toBeVisible()
    await confirmation.getByRole('button', { name: 'Confirm reset', exact: true }).click()
    await expect(first.getByRole('heading', { name: 'Checkout', exact: true })).toBeVisible()
    await expect.poll(async () => (await workspace(first))._id).not.toBe(firstBefore._id)
    const fresh = await workspace(first)
    expect(checkout(fresh)).toMatchObject({ state: 'rolling', trafficPercent: 10, revision: 1 })
    expect(fresh.observations).toEqual([])
    expect(fresh.pauseRequests).toEqual([])
    await expect(first.getByRole('button', { name: 'Run demo agent', exact: true })).toBeInViewport()
    await expect(first.getByText('5.2%', { exact: true })).toBeInViewport()
    await expect(first.getByText('0.4%', { exact: true })).toBeInViewport()
    await expect(first.getByText(selected.id, { exact: true })).toHaveCount(0)
    await second.getByRole('button', { name: 'Refresh', exact: true }).click()
    expect(await workspace(second)).toEqual(secondBefore)
    await expect(second.getByText(secondSelected.id, { exact: true }).first()).toBeVisible()
    expect(await mongo.db().collection('workspaces').findOne({ _id: firstBefore._id })).toEqual(storedBefore)

    await second.getByRole('button', { name: 'Deny', exact: true }).click()
    await expect(second.getByRole('region', { name: 'Pause request details' })
      .getByText('Rejected', { exact: true }).filter({ visible: true })).toBeVisible()
    await expect(second.getByRole('button', { name: 'Run agent apply', exact: true })).toHaveCount(0)
    const rejected = await workspace(second)
    expect(rejected.pauseRequests.find((request) => request.id === secondSelected.id).status).toBe('rejected')
    expect(checkout(rejected)).toEqual(checkout(secondBefore))
    expect(checkout(rejected)).toMatchObject({ state: 'rolling', trafficPercent: 10, ci: { verdict: 'passed' } })
    expect(rejected.auditEvents.filter((event) => event.outcome === 'Rejected' && event.requestId === secondSelected.id)).toHaveLength(1)
    expect(rejected.auditEvents.filter((event) => event.outcome === 'Applied')).toHaveLength(0)
  } finally {
    await Promise.all([firstContext.close(), secondContext.close(), mongo.close()])
  }
})

test('390px keyboard review keeps controls focused and the evidence readable', async ({ browser }) => {
  const context = await browser.newContext({ baseURL: origin, viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' })
  try {
    const page = await context.newPage()
    await page.goto('/')
    await expectNoHorizontalOverflow(page)
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1)
    const start = page.getByRole('button', { name: 'Start guided demo', exact: true })
    await expect(start).toBeInViewport()
    await page.screenshot({ path: test.info().outputPath('mobile-landing.png'), fullPage: true })
    await tabTo(page, start)
    await expectFocusIndicator(start)
    await page.keyboard.press('Enter')
    const accessInput = page.getByLabel(/access code/i)
    await expect(accessInput).toBeFocused()
    await expectNoHorizontalOverflow(page)
    await page.keyboard.type(accessCode)
    const signInButton = page.getByRole('button', { name: /^Sign in$/i })
    await tabTo(page, signInButton)
    await expectFocusIndicator(signInButton)
    await page.keyboard.press('Enter')
    await expect(page.getByRole('heading', { name: 'Checkout', exact: true })).toBeVisible()
    await expectNoHorizontalOverflow(page)
    await expect(page.getByText('5.2%', { exact: true })).toBeVisible()
    await expect(page.getByText('0.4%', { exact: true })).toBeVisible()

    const run = page.getByRole('button', { name: 'Run demo agent', exact: true })
    await tabTo(page, run)
    await expectFocusIndicator(run)
    await page.keyboard.press('Enter')
    const review = page.getByRole('button', { name: 'Review pause request', exact: true })
    await expect(review).toBeVisible()
    await tabTo(page, review)
    await expectFocusIndicator(review)
    await page.keyboard.press('Enter')
    await expect(page.getByRole('heading', { name: 'Review the pause', exact: true })).toBeFocused()
    const approve = page.getByRole('button', { name: 'Approve pause', exact: true })
    await expect(approve).toBeVisible()
    await tabTo(page, approve)
    await expectFocusIndicator(approve)
    await expectNoHorizontalOverflow(page)
    await page.screenshot({ path: test.info().outputPath('mobile-approvals.png'), fullPage: true })
    await page.keyboard.press('Enter')
    await expect(page.getByRole('button', { name: 'Run agent apply', exact: true })).toBeVisible()
    await expect.poll(() => page.evaluate(() => document.activeElement?.textContent ?? '')).toMatch(/Approved/i)
    await expectNoHorizontalOverflow(page)
    expect(checkout(await workspace(page))).toMatchObject({ state: 'rolling', trafficPercent: 10 })
  } finally {
    await context.close()
  }
})

test('a failed workspace refresh preserves the selected request and recovers with Refresh', async ({ page }) => {
  await signIn(page)
  const selected = await runAndReview(page)
  const before = await workspace(page)
  await requestDetails(page).click()
  let failReads = true
  await page.route('**/api/reviewer/workspace', async (route) => {
    if (failReads && route.request().method() === 'GET') return route.abort('failed')
    return route.continue()
  })
  await page.getByRole('button', { name: 'Refresh', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText(/last confirmed|stale|refresh|connection/i)
  await expect(page.getByText(selected.id, { exact: true }).first()).toBeVisible()
  await expect(page.getByText('5.2%', { exact: true }).first()).toBeVisible()
  await expect(page.getByRole('button', { name: 'Approve pause', exact: true })).toBeVisible()
  expect(await workspace(page)).toEqual(before)

  failReads = false
  await page.getByRole('button', { name: 'Refresh', exact: true }).click()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page.getByText(selected.id, { exact: true }).first()).toBeVisible()
  expect(await workspace(page)).toEqual(before)
})
