import { test, expect } from '@playwright/test'
import { MongoClient } from 'mongodb'

const origin = process.env.APP_ORIGIN ?? 'http://127.0.0.1:5173'

async function startDemo(page, landingScreenshot) {
  await page.goto('/')
  const start = page.getByRole('button', { name: 'Try the demo', exact: true })
  await expect(start).toBeVisible()
  await expect(page.getByLabel(/access code/i)).toHaveCount(0)
  expect((await page.context().cookies()).some(({ name }) => name === 'rollout_session')).toBe(false)
  if (landingScreenshot) {
    await expectHomeHierarchy(page)
    await expectLaptopStage(page, homeHeading(page), start)
    await expectViewportEdges(page.locator('.landing'))
    await page.screenshot({ path: landingScreenshot, fullPage: true })
  }
  const started = page.waitForResponse((response) => response.request().method() === 'POST'
    && response.url().endsWith('/api/reviewer/sign-in'))
  await start.click()
  const response = await started
  expect(response.status()).toBe(200)
  expect(response.request().postDataJSON()).toEqual({})
  await expect(page.getByRole('heading', { name: 'Checkout', exact: true })).toBeVisible()
}

function homeHeading(page) {
  return page.getByRole('heading', { level: 1, name: 'Your agent spots simulated release errors and asks you to approve a pause.', exact: true })
}

function homeLink(page) {
  return page.getByRole('link', { name: /Agent-Safe Rollout Console/ })
}

function continueDemo(page) {
  return page.getByRole('button', { name: 'Continue Agent Demo', exact: true })
}

async function openHome(page) {
  await homeLink(page).click()
  await expect(page).toHaveURL(new URL('/', origin).href)
  await expect(homeHeading(page)).toBeFocused()
  await expect(continueDemo(page)).toBeVisible()
}

async function expectHomeHierarchy(page) {
  await expectNoHorizontalOverflow(page)
  const main = page.getByRole('main')
  await expectViewportEdges(main)
  await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1)
  const title = homeHeading(page)
  const demo = page.getByRole('heading', { level: 2, name: 'How the demo works', exact: true })
  const realRelease = page.getByRole('heading', { level: 2, name: 'In a real release', exact: true })
  const introduction = main.locator('p').first()
  const body = realRelease.locator('..').locator('p').first()
  const demoSection = page.getByRole('region', { name: 'How the demo works', exact: true })
  await expect(demoSection).toContainText('Choose Checkout’s simulated error rate and request count')
  await expect(demoSection).not.toContainText('5.2%')
  const [titleStyle, introStyle, demoStyle, releaseStyle, bodyStyle] = await Promise.all(
    [title, introduction, demo, realRelease, body].map((locator) => locator.evaluate((element) => ({
      size: Number.parseFloat(getComputedStyle(element).fontSize),
      top: element.getBoundingClientRect().top,
      left: element.getBoundingClientRect().left,
    }))),
  )
  expect(titleStyle.size).toBeGreaterThan(demoStyle.size)
  expect(demoStyle.size).toBe(releaseStyle.size)
  expect(releaseStyle.size).toBeGreaterThan(bodyStyle.size)
  expect(introStyle.top).toBeGreaterThan(titleStyle.top)
  expect(demoStyle.top).toBeGreaterThan(introStyle.top)
  expect(releaseStyle.top).toBeGreaterThan(demoStyle.top)
  expect(demoStyle.left).toBeCloseTo(titleStyle.left)
  expect(releaseStyle.left).toBeCloseTo(demoStyle.left)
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

function errorRateSlider(page) {
  return page.getByRole('slider', { name: 'Error rate' })
}

function requestCountSlider(page) {
  return page.getByRole('slider', { name: 'Number of requests' })
}

function simulatorPreview(page) {
  return page.getByRole('status', { name: 'What the agent would do' })
}

async function pausePresentationClock(page) {
  const now = Date.now()
  await page.clock.install({ time: now })
  await page.clock.pauseAt(now + 1000)
}

async function verifyAnimatedRun(page, run, review, outcomes) {
  await pausePresentationClock(page)
  const submitted = page.waitForResponse((response) => response.url().endsWith('/api/reviewer/demo/run')
    && response.request().method() === 'POST')
  const refreshed = page.waitForResponse((response) => response.url().endsWith('/api/reviewer/workspace')
    && response.request().method() === 'GET')
  await run.click()
  for (const response of await Promise.all([submitted, refreshed])) {
    expect(response.status()).toBe(200)
    await response.finished()
  }

  const loading = page.getByRole('button', { name: 'Running agent…', exact: true })
  const mascot = loading.locator('.agent-mascot')
  const eye = mascot.locator('.agent-mascot-eye').first()
  await expect(page.getByRole('status').filter({ hasText: /running demo agent/i })).toHaveCount(1)
  await expect(loading).toBeDisabled()
  await expect(mascot).toBeVisible()
  await expect(eye).toHaveCSS('opacity', '1')
  await expectLaptopGuideFrame(page, errorRateSlider(page), requestCountSlider(page), loading)
  await expect(errorRateSlider(page)).toHaveValue('5.2')
  await expect(page.getByRole('region', { name: 'Checkout simulator' })).toContainText(/previous.*0\.4%/i)

  await page.clock.runFor(1000)
  await expect(eye).toHaveCSS('opacity', '0')
  await expect(mascot.locator('.agent-mascot-dot').first()).not.toHaveCSS('opacity', '0')
  await page.clock.runFor(1600)
  await expect(eye).toHaveCSS('opacity', '1')
  const upward = await eye.evaluate((element) => element.getBoundingClientRect().y)
  await page.clock.runFor(520)
  expect(await eye.evaluate((element) => element.getBoundingClientRect().y)).toBeGreaterThan(upward + 3)

  await page.clock.runFor(279)
  await expect(loading).toBeDisabled()
  await expect(outcomes).toHaveCount(0)
  await expect(review).toHaveCount(0)
  await page.clock.runFor(1)
  await expect(review).toBeEnabled()
  await expect(outcomes).toBeVisible()
  await expect(mascot).toHaveCount(0)
  await page.clock.resume()
}

async function runAndReview(page, { verifyLaptopFit = false, verifyLoading = false } = {}) {
  await expect(page.getByRole('button', { name: 'Approve pause', exact: true })).toHaveCount(0)
  await errorRateSlider(page).fill('5.2')
  const run = page.getByRole('button', { name: 'Run demo agent', exact: true })
  const review = page.getByRole('button', { name: 'Review pause request', exact: true })
  const outcomes = page.getByRole('list', { name: 'Agent actions' })
  if (verifyLoading) await verifyAnimatedRun(page, run, review, outcomes)
  else await run.click()
  await expect(review).toBeVisible()
  await expect(outcomes.getByRole('listitem')
    .filter({ hasText: 'Billing' }).getByText('Blocked', { exact: true })).toBeVisible()
  if (verifyLaptopFit) {
    await expectLaptopGuideFrame(page, outcomes, review)
    await page.screenshot({ path: test.info().outputPath('agent-run.png') })
  }
  const saved = await workspace(page)
  expect(saved.pauseRequests).toHaveLength(1)
  expect(saved.pauseRequests[0].status).toBe('pending')
  expect(saved.auditEvents.some((event) => event.target.service === 'Billing' && event.outcome === 'Denied')).toBe(true)
  await review.click()
  await expect(page.getByRole('button', { name: 'Approve pause', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Run demo agent', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Run agent to pause', exact: true })).toHaveCount(0)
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
  const footer = page.locator('.guide-footer')
  await expectViewportEdges(footer)
  await expect.poll(() => footer.evaluate((element) => Math.abs(element.getBoundingClientRect().bottom - window.innerHeight)))
    .toBeLessThanOrEqual(1)
  const stepOffsets = await page.locator('.guide-nav ol > li').evaluateAll((steps) =>
    steps.map((step, index) => Math.abs(step.getBoundingClientRect().left - window.innerWidth * index / steps.length)))
  expect(Math.max(...stepOffsets)).toBeLessThanOrEqual(1)
  await expect(page.locator('.guide-nav [aria-current] .step-index')).toHaveCSS('border-top-width', '1px')
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight)).toBeLessThanOrEqual(1)
}

async function expectMetadataGrid(summary, count) {
  await expect(summary).toHaveCSS('display', 'grid')
  const cells = summary.locator(':scope > div')
  await expect(cells).toHaveCount(count)
  await expect(cells.nth(1)).toHaveCSS('border-left-width', '1px')
  const labelAndValue = await cells.evaluateAll((items) => items.map(({ children: [label, value] }) => ({
    labelBottom: label.getBoundingClientRect().bottom,
    valueTop: value.getBoundingClientRect().top,
    leftOffset: value.getBoundingClientRect().left - label.getBoundingClientRect().left,
  })))
  for (const { labelBottom, valueTop, leftOffset } of labelAndValue) {
    expect(valueTop).toBeGreaterThanOrEqual(labelBottom)
    expect(Math.abs(leftOffset)).toBeLessThanOrEqual(1)
  }
}

async function expectActionBand(action) {
  const band = action.locator('..')
  await expectViewportEdges(band)
  await expect(band).toHaveCSS('border-top-width', '1px')
  await expect.poll(() => band.evaluate((element) => {
    const footer = element.closest('.guide-stage').querySelector('.guide-footer')
    return Math.abs(footer.getBoundingClientRect().top - element.getBoundingClientRect().bottom)
  })).toBeLessThanOrEqual(1)
  const rightInset = await action.evaluate((element) =>
    window.innerWidth - element.getBoundingClientRect().right)
  expect(rightInset).toBeGreaterThan(0)
  expect(rightInset).toBeLessThanOrEqual(28)
}

async function expectPauseHierarchy(page, comparison, action) {
  await expectLaptopGuideFrame(page, comparison, action)
  const grid = comparison.locator('.change-grid')
  await expect(grid).toHaveCSS('display', 'grid')
  await expect(grid).toHaveCSS('border-top-width', '1px')
  const [beforeWidth, afterWidth] = await grid.locator(':scope > div').evaluateAll((cells) =>
    cells.map((cell) => cell.getBoundingClientRect().width))
  expect(Math.abs(beforeWidth - afterWidth)).toBeLessThanOrEqual(1)
  const gridBox = await grid.boundingBox()
  const actionBox = await action.boundingBox()
  const viewport = page.viewportSize()
  expect(Math.max(gridBox.x, viewport.width - gridBox.x - gridBox.width)).toBeLessThanOrEqual(28)
  expect(actionBox.y).toBeGreaterThanOrEqual(gridBox.y + gridBox.height)
  await expectActionBand(action)
}

test('reviewer completes the persisted walkthrough at 1280×600', async ({ page }) => {
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.setViewportSize({ width: 1280, height: 600 })
  await startDemo(page, test.info().outputPath('landing.png'))
  await expect(page.getByRole('heading', { name: 'Checkout', exact: true })).toBeFocused()
  const simulation = simulatorPreview(page)
  const errorRate = errorRateSlider(page)
  const requestCount = requestCountSlider(page)
  const traffic = page.getByRole('slider', { name: 'Share on the new version' })
  await expect(errorRate).toHaveValue('0.4')
  await expect(requestCount).toHaveValue('1000')
  await expect(traffic).toHaveValue('10')
  await expect(simulation.getByText('Keep updating', { exact: true })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Checkout simulator' })).toContainText(/previous.*0\.4%/i)
  const rolloutDetails = page.getByRole('region', { name: 'Checkout rollout' })
  await expect(rolloutDetails.getByText('Rolling out', { exact: true })).toBeVisible()
  await expect(rolloutDetails.getByText('10%', { exact: true })).toBeVisible()
  await expect(rolloutDetails.getByText('Passed', { exact: true }).filter({ visible: true })).toBeVisible()
  const runAgent = page.getByRole('button', { name: 'Run demo agent', exact: true })
  await expectLaptopGuideFrame(page, traffic, errorRate, requestCount, runAgent)
  await expectMetadataGrid(rolloutDetails.locator('.panel-summary'), 3)
  await expect(rolloutDetails.locator('.simulation-controls')).toHaveCSS('border-top-width', '1px')
  await expectActionBand(runAgent)
  const seeded = await workspace(page)
  expect(checkout(seeded)).toMatchObject({ state: 'rolling', trafficPercent: 10, revision: 1, ci: { verdict: 'passed' } })
  await page.screenshot({ path: test.info().outputPath('rollouts.png'), fullPage: true })

  await traffic.fill('25')
  await expect(rolloutDetails.getByText('25%', { exact: true })).toBeVisible()
  await errorRate.fill('2.3')
  await openHome(page)
  await continueDemo(page).click()
  await expect(page.getByRole('heading', { name: 'Checkout', exact: true })).toBeFocused()
  await expect(traffic).toHaveValue('25')
  await expect(errorRate).toHaveValue('2.3')
  await expect(simulation.getByText('Keep updating', { exact: true })).toBeVisible()
  await errorRate.fill('2.4')
  await expect(simulation).toContainText('Ask to pause')
  await errorRate.fill('5.2')
  await expect(simulation).toContainText('Ask to pause')
  await requestCount.fill('500')
  await expect(errorRate).toHaveValue('5.2')
  await expect(simulation).toContainText('Wait for more requests')
  await expect(simulation).toContainText('1,000')
  await requestCount.fill('1000')
  await expect(simulation).toContainText('Ask to pause')
  expect(await workspace(page)).toEqual(seeded)

  const selected = await runAndReview(page, { verifyLaptopFit: true, verifyLoading: true })
  expect(selected.trafficPercent).toBe(25)
  const evidence = page.getByRole('region', { name: 'Error rate evidence' })
  await expect(evidence.getByText('v42', { exact: true })).toBeVisible()
  await expect(evidence.getByText('5.2%', { exact: true })).toBeVisible()
  await expect(evidence.getByText('0.4%', { exact: true })).toBeVisible()
  await expect(evidence).toContainText(/1,000 requests/i)
  await expect(evidence).toContainText(/simulated/i)
  const requested = await workspace(page)
  expect(requested.observations.find(({ id }) => id === selected.observationId)).toMatchObject({
    recommendation: 'recommend_pause',
    evidence: {
      simulated: true,
      trafficPercent: 25,
      metrics: { candidateErrorRate: 5.2, stableErrorRate: 0.4, requestCount: 1000, windowMinutes: 5 },
    },
  })
  const approve = page.getByRole('button', { name: 'Approve pause', exact: true })
  const preview = page.getByRole('region', { name: 'Change preview' })
  await expect(preview).toContainText('Updating at 25%')
  await expect(preview).toContainText('Paused at 25%')
  await expectLaptopStage(page, evidence)
  await expectPauseHierarchy(page, preview, approve)
  await expectMetadataGrid(page.locator('.panel-summary'), 3)
  const evidenceGrid = evidence.locator('.evidence-grid')
  await expect(evidenceGrid).toHaveCSS('border-top-width', '1px')
  await expect(evidenceGrid.locator('.metric').last()).toHaveCSS('border-left-width', '1px')
  const requestId = page.getByText(selected.id, { exact: true })
  await expect(requestId).toBeHidden()
  await requestDetails(page).click()
  await expect(requestId).toBeVisible()
  await requestDetails(page).click()
  await page.evaluate(() => window.scrollTo(0, 0))
  await approve.click()
  const apply = page.getByRole('button', { name: 'Run agent to pause', exact: true })
  await expectLaptopGuideFrame(page, preview, apply)
  await expect(page.getByRole('region', { name: 'Pause request details' })
    .getByText('Approved', { exact: true })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Pause request details' })
    .getByText('Rolling out · 25% on the new version', { exact: true })).toBeVisible()
  const approved = await workspace(page)
  expect(checkout(requested)).toEqual({ ...checkout(seeded), trafficPercent: 25, revision: 2 })
  expect(checkout(approved)).toEqual(checkout(requested))
  expect(approved.pauseRequests[0].status).toBe('approved')
  await page.screenshot({ path: test.info().outputPath('approved.png'), fullPage: true })

  await openHome(page)
  await continueDemo(page).click()
  await expect(page.getByRole('heading', { name: 'Pause approved', exact: true })).toBeFocused()
  await apply.click()
  const retry = page.getByRole('button', { name: 'Try pausing again', exact: true })
  await expectPauseHierarchy(page, preview, retry)
  await expect(preview.getByRole('status')).toBeFocused()
  const viewAudit = page.getByRole('button', { name: 'View history', exact: true })
  await expect(viewAudit).toHaveCount(0)
  const applied = await workspace(page)
  expect(checkout(applied)).toEqual({ ...checkout(approved), state: 'paused', revision: 3 })
  expect(applied.pauseRequests[0].status).toBe('applied')
  await expect(page.getByRole('region', { name: 'Pause request details' })
    .getByText('Paused · 25% on the new version', { exact: true })).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('applied.png'), fullPage: true })
  await page.setViewportSize({ width: 1460, height: 838 })
  await expectPauseHierarchy(page, preview, retry)
  await page.screenshot({ path: test.info().outputPath('applied-tall.png'), fullPage: true })

  await page.getByRole('link', { name: 'Checkout', exact: true }).click()
  const outcomes = page.getByRole('list', { name: 'Agent actions', exact: true })
  const pauseDetails = page.getByRole('button', { name: 'View pause details', exact: true })
  await expectLaptopGuideFrame(page, outcomes, pauseDetails)
  await expectMetadataGrid(rolloutDetails.locator('.panel-summary'), 4)
  await expect(outcomes).toHaveCSS('border-top-width', '1px')
  await expect.poll(() => outcomes.evaluate((list) => {
    const { left, right } = list.getBoundingClientRect()
    return Math.max(left, window.innerWidth - right)
  })).toBeLessThanOrEqual(28)
  await pauseDetails.click()
  await page.setViewportSize({ width: 1280, height: 600 })
  await expectPauseHierarchy(page, preview, retry)

  const duplicateResponse = page.waitForResponse((response) =>
    response.url().endsWith('/api/reviewer/demo/apply') && response.request().method() === 'POST')
  await retry.click()
  expect((await duplicateResponse).status()).toBe(409)
  await expect(page.getByRole('status')).toContainText('This approval was already used. Checkout is still paused at 25%.')
  await expect(retry).toHaveCount(0)
  await expectLaptopGuideFrame(page, viewAudit)
  await viewAudit.click()
  const audit = page.getByRole('list', { name: 'Demo events' })
  await expectLaptopGuideFrame(page, audit.getByRole('listitem').last())
  const auditRows = audit.getByRole('listitem')
  await expect(auditRows.nth(1)).toHaveCSS('border-top-width', '1px')
  const eventColumns = await auditRows.evaluateAll((rows) => rows.map((row) => [
    row.querySelector('time').getBoundingClientRect().left,
    row.querySelector('summary').getBoundingClientRect().left,
    row.querySelector('summary .state-label').getBoundingClientRect().right,
  ]))
  expect(eventColumns[0][1]).toBeGreaterThan(eventColumns[0][0])
  for (const columns of eventColumns.slice(1)) expect(columns).toEqual(eventColumns[0])
  for (const outcome of ['Requested', 'Approved', 'Paused', 'Already paused', 'Blocked']) {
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

  await openHome(page)
  await continueDemo(page).click()
  await expect(page.getByRole('heading', { name: 'Demo history', exact: true })).toBeFocused()
  await page.reload()
  await expect(page.getByRole('link', { name: 'History', exact: true })).toBeVisible()
  expect(await workspace(page)).toEqual(persisted)
  await page.getByRole('link', { name: 'History', exact: true }).click()
  await expect(page.getByRole('list', { name: 'Demo events' }).getByRole('listitem')
    .filter({ has: page.getByText('Paused', { exact: true }) })).toHaveCount(1)
  expect(errors).toEqual([])
})

test('the agent saves samples without requesting a pause when the demo rules are not met', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 600 })
  await startDemo(page)
  const seeded = await workspace(page)
  const run = page.getByRole('button', { name: 'Run demo agent', exact: true })
  const lastRun = page.getByRole('region', { name: 'Last run', exact: true })
  const cases = [
    { candidateErrorRate: 0.4, requestCount: 1000, recommendation: 'continue' },
    { candidateErrorRate: 5.2, requestCount: 500, recommendation: 'collect_more_data' },
  ]

  for (const [index, { recommendation, ...sample }] of cases.entries()) {
    await errorRateSlider(page).fill(String(sample.candidateErrorRate))
    await requestCountSlider(page).fill(String(sample.requestCount))
    const submitted = page.waitForResponse((response) =>
      response.url().endsWith('/api/reviewer/demo/run') && response.request().method() === 'POST')
    await run.click()
    const response = await submitted
    expect(response.status()).toBe(200)
    expect(response.request().postDataJSON()).toEqual({ ...sample, trafficPercent: 10 })
    await expect(run).toBeEnabled()
    await expect(lastRun.getByRole('status')).toBeFocused()

    const saved = await workspace(page)
    expect(saved.observations).toHaveLength(index + 1)
    expect(saved.observations[index]).toMatchObject({
      recommendation,
      evidence: { simulated: true, metrics: { ...sample, stableErrorRate: 0.4, windowMinutes: 5 } },
    })
    expect(saved.pauseRequests).toEqual([])
    expect(saved.auditEvents.some(({ outcome }) => outcome === 'Requested')).toBe(false)
    expect(checkout(saved)).toEqual(checkout(seeded))
    await expect(page.getByRole('button', { name: 'Review pause request', exact: true })).toHaveCount(0)
    await expectLaptopGuideFrame(page, lastRun, run)
  }

  const persisted = await workspace(page)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Checkout', exact: true })).toBeVisible()
  await expect(lastRun).toContainText('Wait for more requests')
  await expect(lastRun).toContainText('5.2% new · 0.4% previous · 500 requests')
  expect(await workspace(page)).toEqual(persisted)
})

test('reloading shows only the selected pause request actions after another tab evaluates Checkout', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await startDemo(page)
  const selected = await runAndReview(page)
  const secondTab = await page.context().newPage()
  try {
    await secondTab.goto('/')
    await expect(continueDemo(secondTab)).toBeVisible()
    const newerRun = await secondTab.request.post(new URL('/api/reviewer/demo/run', origin).href, {
      headers: { origin },
      data: { candidateErrorRate: 0.4, requestCount: 1000, trafficPercent: 10 },
    })
    expect(newerRun.ok()).toBe(true)
    const saved = await workspace(page)
    expect(saved.pauseRequests).toHaveLength(1)
    expect(saved.auditEvents).toHaveLength(7)
    const requested = saved.auditEvents.find((event) => event.requestId === selected.id)
    expect(requested.runId).toEqual(expect.any(String))
    expect(saved.auditEvents.filter((event) => event.runId === requested.runId).map((event) => event.outcome))
      .toEqual(['Denied', 'Allowed', 'Observed', 'Requested'])
    expect(saved.auditEvents.at(-1).runId).not.toBe(requested.runId)

    await page.getByRole('link', { name: 'Checkout', exact: true }).click()
    await page.reload()
    const actions = page.getByRole('list', { name: 'Agent actions' }).getByRole('listitem')
    await expect(actions).toHaveText([
      /Check access to Billing.*Blocked/,
      /Read the Checkout update.*Allowed/,
      /Save the error sample.*Saved/,
      /Ask to pause the update.*Requested/,
    ])
    await page.getByRole('button', { name: 'Review pause request', exact: true }).click()
    await expect(page).toHaveURL(new URL(`/#approvals/${selected.id}`, origin).href)
  } finally {
    await secondTab.close()
  }
})

test('home resumes the displayed approval and clears it when the session ends', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await startDemo(page)
  const selected = await runAndReview(page)
  const before = await workspace(page)
  const approvalsUrl = new URL('/#approvals', origin).href
  const selectedUrl = `${approvalsUrl}/${selected.id}`
  const reviewHeading = page.getByRole('heading', { name: 'Should Checkout pause?', exact: true })

  await page.goto(approvalsUrl)
  await expect(reviewHeading).toBeVisible()
  await openHome(page)
  await page.goBack()
  await expect(page).toHaveURL(approvalsUrl)
  await expect(reviewHeading).toBeFocused()
  await page.goForward()
  await expect(homeHeading(page)).toBeFocused()

  const newerRun = await page.request.post(new URL('/api/reviewer/demo/run', origin).href, {
    headers: { origin },
    data: { candidateErrorRate: 6, requestCount: 1000, trafficPercent: 10 },
  })
  expect(newerRun.status()).toBe(200)
  const refreshed = page.waitForResponse((response) => response.url().endsWith('/api/reviewer/workspace') && response.ok())
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  const current = (await (await refreshed).json()).workspace
  expect(current.pauseRequests).toHaveLength(2)
  expect(current._id).toBe(before._id)
  await page.reload()
  await expect(continueDemo(page)).toBeVisible()
  await continueDemo(page).click()
  await expect(page).toHaveURL(selectedUrl)
  await expect(reviewHeading).toBeFocused()
  await page.reload()
  await expect(reviewHeading).toBeVisible()
  await requestDetails(page).click()
  await expect(page.getByText(selected.id, { exact: true })).toBeVisible()

  await page.getByRole('button', { name: 'Approve pause', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Pause approved', exact: true })).toBeVisible()
  await openHome(page)
  await page.clock.install({ time: Date.now() })
  await page.clock.fastForward(5 * 60 * 1000 + 2000)
  await continueDemo(page).click()
  await expect(page).toHaveURL(selectedUrl)
  await expect(page.getByRole('heading', { name: 'Approval expired', exact: true })).toBeFocused()

  await openHome(page)
  await page.context().clearCookies()
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(continueDemo(page)).toHaveCount(0)
  await expect(page.getByText('Your session ended. Start the demo to begin a fresh run.')).toBeVisible()
  await page.getByRole('button', { name: 'Try the demo', exact: true }).click()
  const checkoutHeading = page.getByRole('heading', { name: 'Checkout', exact: true })
  await expect(checkoutHeading).toBeFocused()
  expect((await workspace(page))._id).not.toBe(before._id)
  await openHome(page)
  await continueDemo(page).click()
  await expect(checkoutHeading).toBeFocused()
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
    await startDemo(first)
    await startDemo(second)
    const selected = await runAndReview(first)
    await first.getByRole('button', { name: 'Approve pause', exact: true }).click()
    await expect(first.getByRole('button', { name: 'Run agent to pause', exact: true })).toBeVisible()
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
    await expect(errorRateSlider(first)).toHaveValue('0.4')
    await expect(errorRateSlider(first)).toBeInViewport()
    await expect(requestCountSlider(first)).toHaveValue('1000')
    await expect(requestCountSlider(first)).toBeInViewport()
    await expect(first.getByText(selected.id, { exact: true })).toHaveCount(0)
    await openHome(first)
    await continueDemo(first).click()
    await expect(first.getByRole('heading', { name: 'Checkout', exact: true })).toBeFocused()
    expect(await workspace(first)).toEqual(fresh)
    await second.getByRole('button', { name: 'Refresh', exact: true }).click()
    expect(await workspace(second)).toEqual(secondBefore)
    await expect(second.getByText(secondSelected.id, { exact: true }).first()).toBeVisible()
    expect(await mongo.db().collection('workspaces').findOne({ _id: firstBefore._id })).toEqual(storedBefore)

    await second.getByRole('button', { name: 'Decline', exact: true }).click()
    await expect(second.getByRole('region', { name: 'Pause request details' })
      .getByText('Declined', { exact: true }).filter({ visible: true })).toBeVisible()
    await expect(second.getByRole('button', { name: 'Run agent to pause', exact: true })).toHaveCount(0)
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
    await page.setViewportSize({ width: 609, height: 828 })
    await page.goto('/')
    await expectHomeHierarchy(page)
    await expect(page.getByRole('button', { name: 'Try the demo', exact: true })).toBeInViewport({ ratio: 1 })
    await page.setViewportSize({ width: 390, height: 844 })
    await expectHomeHierarchy(page)
    const start = page.getByRole('button', { name: 'Try the demo', exact: true })
    await expect(start).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('mobile-landing.png'), fullPage: true })
    await tabTo(page, homeLink(page))
    await expectFocusIndicator(homeLink(page))
    await tabTo(page, start)
    await expectFocusIndicator(start)
    await page.keyboard.press('Enter')
    await expect(page.getByRole('heading', { name: 'Checkout', exact: true })).toBeFocused()
    await expect(page.getByLabel(/access code/i)).toHaveCount(0)
    await expectNoHorizontalOverflow(page)
    const errorRate = errorRateSlider(page)
    await expect(errorRate).toHaveValue('0.4')
    await tabTo(page, errorRate)
    await expectFocusIndicator(errorRate)
    await page.keyboard.press('End')
    await expect(simulatorPreview(page)).toContainText('Ask to pause')

    const run = page.getByRole('button', { name: 'Run demo agent', exact: true })
    await tabTo(page, run)
    await expectFocusIndicator(run)
    await pausePresentationClock(page)
    const pending = Promise.withResolvers()
    await page.route('**/api/reviewer/demo/run', async (route) => {
      await pending.promise
      await route.continue()
    }, { times: 1 })
    try {
      await page.keyboard.press('Enter')
      const mascot = page.getByRole('button', { name: 'Running agent…', exact: true }).locator('.agent-mascot')
      await expect(mascot).toBeVisible()
      const pose = () => mascot.evaluate((element) => [...element.children].map((child) => {
        const style = getComputedStyle(child)
        return [style.transform, style.opacity]
      }))
      const restingPose = await pose()
      await page.clock.runFor(1050)
      expect(await pose()).toEqual(restingPose)
    } finally {
      pending.resolve()
    }
    const review = page.getByRole('button', { name: 'Review pause request', exact: true })
    await expect(page.getByRole('status').filter({ hasText: 'The agent saved the sample.' })).toBeFocused()
    await expect(review).toBeEnabled()
    await page.clock.resume()
    await tabTo(page, review)
    await expectFocusIndicator(review)
    await page.keyboard.press('Enter')
    const reviewHeading = page.getByRole('heading', { name: 'Should Checkout pause?', exact: true })
    await expect(reviewHeading).toBeFocused()
    await tabTo(page, homeLink(page))
    await expectFocusIndicator(homeLink(page))
    await page.keyboard.press('Enter')
    await expect(homeHeading(page)).toBeFocused()
    await tabTo(page, continueDemo(page))
    await expectFocusIndicator(continueDemo(page))
    await page.keyboard.press('Enter')
    await expect(reviewHeading).toBeFocused()
    const approve = page.getByRole('button', { name: 'Approve pause', exact: true })
    await expect(approve).toBeVisible()
    await tabTo(page, approve)
    await expectFocusIndicator(approve)
    await expectNoHorizontalOverflow(page)
    await page.screenshot({ path: test.info().outputPath('mobile-approvals.png'), fullPage: true })
    await page.keyboard.press('Enter')
    await expect(page.getByRole('button', { name: 'Run agent to pause', exact: true })).toBeVisible()
    await expect.poll(() => page.evaluate(() => document.activeElement?.textContent ?? '')).toMatch(/Approved/i)
    await expectNoHorizontalOverflow(page)
    expect(checkout(await workspace(page))).toMatchObject({ state: 'rolling', trafficPercent: 10 })
  } finally {
    await context.close()
  }
})

test('a failed agent run reports the error without waiting for the animation', async ({ page }) => {
  await startDemo(page)
  await pausePresentationClock(page)
  await page.route('**/api/reviewer/demo/run', (route) => route.fulfill({
    status: 503,
    json: { error: 'Demo unavailable' },
  }), { times: 1 })
  const run = page.getByRole('button', { name: 'Run demo agent', exact: true })
  await run.click()
  await expect(page.getByRole('status').filter({ hasText: /response was interrupted|couldn’t confirm that action/i })).toBeVisible()
  await expect(run).toBeEnabled()
  await expect(page.getByRole('list', { name: 'Agent actions' })).toHaveCount(0)
  await expect(page.locator('.agent-mascot')).toHaveCount(0)
  await page.clock.resume()
})

test('a failed workspace refresh preserves the selected request and recovers with Refresh', async ({ page }) => {
  await startDemo(page)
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
