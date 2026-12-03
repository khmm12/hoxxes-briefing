import { readFile } from 'node:fs/promises'
import { expect, type Page, test } from '@playwright/test'
import { v1 } from '@hoxxes-briefing/contracts'

test.beforeEach(async ({ request }) => {
  await request.post('/__test/deploy/one')
})

test('renders Season 7 High Gravity and its game description under the unverified advisory', async ({ page }) => {
  const briefing = await season7Briefing()
  await page.route('**/api/v1/briefing', async (route) => {
    expect(route.request().headers()[v1.BRIEFING_CONTRACT_HEADER]).toBe(String(v1.CONTRACT_REV))
    await route.fulfill({
      headers: { [v1.BRIEFING_CONTRACT_HEADER]: String(v1.CONTRACT_REV) },
      json: briefing,
    })
  })

  await page.goto('/')
  await expect(page.getByRole('heading', { name: "Karl's Summit" })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Fragile Digs' })).toBeVisible()
  await expect(page.getByText('Unverified briefing', { exact: true })).toBeVisible()
  const warning = page.getByText('High Gravity', { exact: true })
  await expect(warning).toHaveCount(2)
  await warning.last().hover()
  await expect(page.getByRole('tooltip')).toContainText('Use the provided Power Boots')
})

test('shows Easy Stage and Dive grades without hiding a low-pressure High Gravity Warning', async ({ page }) => {
  const briefing = await season7Briefing()
  // Synthetic, wire-valid calibration input; not an observed weekly pair.
  const clean: v1.DeepDiveMission = {
    primaryObjective: { kind: 'MiningExpedition', morkite: 200 },
    secondaryObjective: { kind: 'EggHunt', eggs: 2 },
    anomaly: null,
    warning: null,
  }
  const normal: v1.DeepDive = {
    ...briefing.dives.normal,
    name: 'High Gravity Calibration',
    missions: [{ ...clean, warning: 'HighGravity' }, { ...clean, warning: 'EliteThreat' }, clean],
  }
  await page.route('**/api/v1/briefing', async (route) => {
    await route.fulfill({
      headers: { [v1.BRIEFING_CONTRACT_HEADER]: String(v1.CONTRACT_REV) },
      json: { ...briefing, dives: { ...briefing.dives, normal } },
    })
  })

  await page.goto('/')
  const slab = page.getByRole('article').filter({
    has: page.getByRole('heading', { name: normal.name }),
  })
  const firstStage = slab.getByRole('listitem').first()
  await expect(firstStage.getByText('High Gravity', { exact: true })).toBeVisible()
  await expect(firstStage.getByText('Easy', { exact: true })).toBeVisible()
  await expect(slab.locator('header').getByText('Easy', { exact: true })).toBeVisible()
})

test('updates a retired, controlled app only after the new shell is installed, then works offline', async ({
  page,
  request,
  context,
}) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Bright Ravine' })).toBeVisible()
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
  })
  await page.reload()
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true)

  await request.post('/__test/retire')
  await page.getByRole('button', { name: 'Refresh', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'A new version is available' })).toBeVisible()
  await request.post('/__test/deploy/two')
  let navigations = 0
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) navigations++
  })
  await page.getByRole('button', { name: 'Update app', exact: true }).click()
  await expect.poll(async () => (await (await request.get('/__test/status')).json()).heldInstalls).toBe(1)

  // Give an erroneous eager reload time to fire while installation is held.
  await page.waitForTimeout(250)
  expect(navigations).toBe(0)
  await expect(page.locator('meta[name="test-build"]')).toHaveAttribute('content', 'one')
  await expect(page.getByRole('heading', { name: 'A new version is available' })).toBeVisible()

  await request.post('/__test/release-install')
  await expect(page.locator('meta[name="test-build"]')).toHaveAttribute('content', 'two')
  await expect(page.getByRole('heading', { name: 'Bright Ravine' })).toBeVisible()
  expect(navigations).toBe(1)
  await expect.poll(() => page.evaluate(async () => Boolean(await caches.match('/api/v1/briefing')))).toBe(true)

  await context.setOffline(true)
  await page.reload()
  await expect(page.locator('meta[name="test-build"]')).toHaveAttribute('content', 'two')
  await expect(page.getByRole('heading', { name: 'Bright Ravine' })).toBeVisible()
})

test('activates a ready update only after confirmation and preserves the worker URL and app data', async ({
  page,
  request,
}) => {
  await page.addInitScript(() => {
    const register = navigator.serviceWorker.register
    navigator.serviceWorker.register = function (url, options) {
      sessionStorage.setItem('test:pwa-worker-type', options?.type ?? 'classic')
      return register.call(this, url, options)
    }
  })
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Bright Ravine' })).toBeVisible()
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
    const cache = await caches.open('pwa-update-probe')
    await cache.put('/preserved-data', new Response('keep'))
  })
  await page.reload()
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true)

  await request.post('/__test/deploy/two')
  // Some engines settle update() after installation, so release the held
  // precache fetch concurrently rather than waiting for update() first.
  await Promise.all([
    page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration()
      if (!registration) throw new Error('Missing service worker registration')
      await registration.update()
    }),
    (async () => {
      await expect.poll(async () => (await (await request.get('/__test/status')).json()).heldInstalls).toBe(1)
      await request.post('/__test/release-install')
    })(),
  ])
  await expect(page.getByRole('heading', { name: 'New version ready' })).toBeVisible()
  await expect(page.locator('meta[name="test-build"]')).toHaveAttribute('content', 'one')

  let navigations = 0
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) navigations++
  })
  await page.getByRole('button', { name: 'Update app', exact: true }).click()
  await expect(page.locator('meta[name="test-build"]')).toHaveAttribute('content', 'two')
  await expect(page.getByRole('heading', { name: 'Bright Ravine' })).toBeVisible()
  expect(navigations).toBe(1)
  expect(
    await page.evaluate(async () => {
      const registrations = await navigator.serviceWorker.getRegistrations()
      return {
        workerPath: new URL(navigator.serviceWorker.controller?.scriptURL ?? '').pathname,
        scopePath: new URL(registrations[0]?.scope ?? '').pathname,
        registrations: registrations.length,
        workerType: sessionStorage.getItem('test:pwa-worker-type'),
        preservedData: await (await caches.match('/preserved-data'))?.text(),
      }
    }),
  ).toEqual({ workerPath: '/sw.js', scopePath: '/', registrations: 1, workerType: 'module', preservedData: 'keep' })
})

test('keeps the mobile switch pinned across restored scroll, font reflow and layout changes', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 568 })
  await page.goto('/')
  const board = page.getByRole('region', { name: 'Deep dive mission board' })
  await expect(board).toBeVisible()
  await page.evaluate(async () => {
    await document.fonts.ready
  })
  const pin = await board.evaluate(($host) => {
    const $bar = $host.firstElementChild
    if (!$bar) throw new Error('Missing dive switch')
    const bleed = Math.max(0, -Number.parseFloat(getComputedStyle($bar).marginBlockStart))
    return $host.getBoundingClientRect().top + window.scrollY - bleed
  })
  await page.evaluate((top) => window.scrollTo({ top, behavior: 'instant' }), pin + 24)
  await expect.poll(() => progress(page)).toBeCloseTo(0.5, 1)
  await expect
    .poll(() => board.locator('fieldset').evaluate(($bar) => $bar.getBoundingClientRect().top))
    .toBeCloseTo(0, 0)

  await page.reload()
  await expect(board).toBeVisible()
  // The router owns navigation scroll policy. Replay the saved position after
  // remount to exercise the shrink controller's response to restored scroll.
  await page.evaluate((top) => window.scrollTo({ top, behavior: 'instant' }), pin + 24)
  await expect.poll(() => progress(page)).toBeCloseTo(0.5, 1)

  await page.evaluate(() => {
    document.documentElement.style.fontSize = '18px'
    document.fonts.dispatchEvent(new Event('loadingdone'))
  })
  await expect.poll(() => progressError(page)).toBeLessThan(0.03)
  await page.setViewportSize({ width: 1280, height: 900 })
  await expect.poll(() => board.evaluate(($host) => $host.style.getPropertyValue('--shrink-progress'))).toBe('')
  await page.setViewportSize({ width: 390, height: 844 })
  await expect.poll(() => progressError(page)).toBeLessThan(0.03)
})

async function season7Briefing(): Promise<v1.BriefingResponse> {
  const fixture: unknown = JSON.parse(
    await readFile(new URL('../../../../test/fixtures/generator/season7-3562671059.json', import.meta.url), 'utf8'),
  )
  if (typeof fixture !== 'object' || fixture === null) throw new Error('Invalid Season 7 fixture')
  return v1.parseBriefingResponse({
    ...fixture,
    confidence: 'unverified',
    release: new Date(Date.now() - 86_400_000).toISOString(),
    expiration: new Date(Date.now() + 6 * 86_400_000).toISOString(),
  })
}

function progress(page: Page) {
  return page
    .getByRole('region', { name: 'Deep dive mission board' })
    .evaluate(($host) => Number.parseFloat($host.style.getPropertyValue('--shrink-progress')))
}

function progressError(page: Page) {
  return page.getByRole('region', { name: 'Deep dive mission board' }).evaluate(($host) => {
    const $bar = $host.firstElementChild
    if (!$bar) throw new Error('Missing dive switch')
    const bleed = Math.max(0, -Number.parseFloat(getComputedStyle($bar).marginBlockStart))
    const distance = $host.getBoundingClientRect().top + window.scrollY - bleed
    const expected = Math.min(1, Math.max(0, (window.scrollY - distance) / 48))
    return Math.abs(Number.parseFloat($host.style.getPropertyValue('--shrink-progress')) - expected)
  })
}
