import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { restriction } from '../apps/web/src/simulation/engine'
import type { DemoData } from '../apps/web/src/simulation/types'

const productionPolicy = readFileSync(new URL('../netlify.toml', import.meta.url), 'utf8')
  .match(/Content-Security-Policy = "([^"]+)"/)?.[1]

async function staticOnly(page: Page) {
  const external: string[] = []
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    if (url.hostname !== '127.0.0.1' || url.pathname.startsWith('/api') || /replays?|shift-demo/.test(url.pathname)) {
      external.push(url.href)
      return route.abort()
    }
    if (route.request().isNavigationRequest() && productionPolicy) {
      const response = await route.fetch()
      return route.fulfill({ response, headers: { ...response.headers(), 'Content-Security-Policy': productionPolicy } })
    }
    return route.continue()
  })
  return { external, errors }
}

test('runs the live 3D presenter flow, changes forecasts, undoes placement and positions cargo', async ({ page }, info) => {
  const { external, errors } = await staticOnly(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto('/')
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'light')
  const twin = page.getByRole('region', { name: 'Facility viewer' })
  await expect(twin.locator('canvas')).toBeVisible()
  const header = await page.getByRole('banner').boundingBox()
  expect(header!.width).toBeLessThan(650)
  expect(header!.height).toBeLessThan(54)
  expect(header!.x + header!.width / 2).toBeCloseTo(720, 0)
  await expect(page.getByText('Jebel Ali, Dubai', { exact: true })).toHaveCSS('border-right-width', '1px')
  await expect(page.getByRole('link', { name: 'Engineering', exact: true })).toBeVisible()
  await expect.poll(() => twin.locator('canvas').evaluate((canvas: HTMLCanvasElement) => canvas.width)).toBeGreaterThan(500)
  await expect.poll(() => twin.locator('canvas').boundingBox()).toEqual({ x: 0, y: 0, width: 1440, height: 900 })
  expect(await page.evaluate(() => document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.tagName)).toBe('CANVAS')
  const render = await twin.locator('canvas').evaluate((canvas: HTMLCanvasElement) => ({
    width: canvas.width, height: canvas.height,
    hasWebGL2: !!canvas.getContext('webgl2'), elapsedMs: performance.now(), agent: navigator.userAgent,
  }))
  expect(render.hasWebGL2).toBe(true)
  expect(render.width).toBeGreaterThan(500)
  expect(render.height).toBeGreaterThan(250)
  console.log('3D startup profile', JSON.stringify(render))
  await expect(page.getByText('Step 1 / 3', { exact: true })).toBeVisible()
  await expect(page.getByText('JA-DEMO-001', { exact: true })).toBeVisible()
  await expect(page.getByText('Dubai Electronics Trading', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', {name: 'Previous'})).toBeDisabled()
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 2)).toBe(true)
  await page.screenshot({ path:info.outputPath('arrival.png') })

  await page.getByRole('button', {name:'Next · Predict'}).click()
  await expect(page.getByText('Step 2 / 3', { exact: true })).toBeVisible()
  await expect(page.getByRole('heading', {name:'Recommended slot'})).toBeVisible()
  const original = await page.locator('.prediction-number').textContent()
  await page.getByLabel('Simulation date').fill('2026-03-10')
  await expect(page.locator('.prediction-number')).not.toHaveText(original!)
  await expect(page.getByText('Ramadan', { exact: true })).toBeVisible()
  await page.getByRole('button', {name:'Previous'}).click()
  await expect(page.locator('.prediction-number')).toHaveText(original!)
  await page.screenshot({ path:info.outputPath('predicted.png') })
  await page.setViewportSize({ width:1366,height:768 })
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 2)).toBe(true)
  await expect(page.getByRole('heading', {name:'Recommended slot'})).toBeInViewport()
  await page.setViewportSize({ width:1440, height:900 })

  await page.getByRole('button', {name:'Next · Place container'}).click()
  await expect(page.getByRole('button', {name:'Previous'})).toBeDisabled()
  await expect(page.getByText('Spreader extending sideways', {exact:true})).toBeVisible({ timeout: 11000 })
  await page.screenshot({ path:info.outputPath('sideways-insertion.png') })
  await expect(page.getByText('Step 3 / 3', { exact: true })).toBeVisible({ timeout: 12000 })
  await expect(page.getByRole('region', {name:'Business impact'})).toContainText('46 / 64 cells')
  await page.getByRole('button', {name:'Previous'}).click()
  await expect(page.getByRole('region', {name:'Business impact'})).toContainText('45 / 64 cells')

  await page.emulateMedia({ reducedMotion:'reduce' })
  await page.getByRole('button', {name:'Next · Place container'}).click()
  await expect(page.getByRole('heading', {name:'Placement complete'})).toBeVisible()
  await expect(page.getByRole('region', {name:'Business impact'})).toContainText('1 move')
  await page.getByRole('button', {name:'Next container'}).click()
  await expect(page.getByText('JA-DEMO-002', {exact:true})).toBeVisible()
  await expect(page.getByText('GCC Consumer Goods', {exact:true})).toBeVisible()
  await expect(page.getByRole('region', {name:'Business impact'})).toContainText('46 / 64 cells')
  expect(external).toEqual([])
  expect(errors).toEqual([])
})

test('shows all model inputs for the current prediction', async ({ page }) => {
  await staticOnly(page)
  await page.goto('/')
  const trigger = page.getByRole('button', { name: 'View model inputs' })
  await expect(trigger).toBeHidden()
  await page.getByRole('button', { name: 'Next · Predict' }).click()
  await trigger.click()

  const dialog = page.getByRole('dialog', { name: 'Prediction inputs' })
  const value = (feature: string) => dialog.getByRole('rowheader', { name: feature, exact: true }).locator('..').locator('code')
  await expect(dialog.locator('tbody tr')).toHaveCount(21)
  await expect(dialog).toContainText('Dubai Electronics Trading · 3.2 days estimated dwell')
  await expect(value('Congestion')).toHaveText('0.12')
  await expect(value('Seasonal window')).toHaveText('6')
  await expect(value('Priority')).toHaveText('1')
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(trigger).toBeFocused()

  await page.getByLabel('Simulation date').fill('2026-03-10')
  await page.getByRole('combobox', { name: 'Handling priority' }).selectOption('2')
  await trigger.click()
  await expect(dialog.locator('tbody tr')).toHaveCount(21)
  await expect(value('Seasonal window')).toHaveText('1')
  await expect(value('Priority')).toHaveText('2')
  await dialog.getByRole('button', { name: 'Close' }).click()
  await expect(dialog).toBeHidden()
})

test('validates manual rack coordinates, applies priority to the prediction and stores the override', async ({ page }, info) => {
  const { external,errors } = await staticOnly(page)
  await page.emulateMedia({ reducedMotion:'reduce' })
  await page.goto('/')
  await page.getByRole('button', {name:'2D map'}).click()
  const map = page.getByLabel('Two-dimensional storage map')
  await expect(map).toBeVisible()
  await page.getByRole('button', {name:'Next · Predict'}).click()
  const original = await page.locator('.prediction-number').textContent()
  await page.getByText('Override position', {exact:true}).click()
  await page.getByRole('combobox', {name:'Rack', exact:true}).selectOption('A')
  await page.getByRole('combobox', {name:'Row', exact:true}).selectOption('1')
  await page.getByRole('combobox', {name:'Column', exact:true}).selectOption('1')
  await expect(page.getByText(/Reserved for urgent cargo/)).toBeVisible()
  const place = page.getByRole('button', {name:'Next · Place container'})
  await expect(place).toBeDisabled()
  await page.getByRole('combobox', {name:'Handling priority', exact:true}).selectOption('2')
  await expect(page.locator('.prediction-number')).not.toHaveText(original!)
  const cell = map.getByRole('button', {name:/A01-1/})
  await expect(cell).toHaveAttribute('data-custom','true')
  await expect(cell).toHaveCSS('border-color', 'rgb(21, 94, 145)')
  await expect(place).toBeEnabled()
  await page.screenshot({ path:info.outputPath('position-override.png') })
  await place.click()
  await expect(page.getByRole('heading',{name:'Placement complete'})).toBeVisible()
  await expect(page.getByText('Rack A · Row 1 · Column 01', {exact:true})).toBeVisible()
  await expect(cell).toHaveAttribute('title', /JA-DEMO-001/)
  await expect(page.getByText(/is unavailable/)).toHaveCount(0)
  await expect(page.getByRole('button',{name:'Optimize',exact:true})).toHaveCount(0)
  await page.getByRole('button', {name:'Previous'}).click()
  await expect(page.getByRole('combobox', {name:'Handling priority', exact:true})).toHaveValue('2')
  await expect(cell).toHaveAttribute('data-custom','true')
  expect(external).toEqual([])
  expect(errors).toEqual([])
})

test('recovers a blocked JA-DEMO-015 at 59 cells and can complete handling without animation', async ({ page }) => {
  const { external, errors } = await staticOnly(page)
  const data = JSON.parse(readFileSync(new URL('../apps/web/public/demo-data/jebel-ali.json', import.meta.url), 'utf8')) as DemoData
  const occupied = new Set(data.initial.map((item) => item.slot))
  const unavailable = new Set(['A01-1', 'B01-1', 'B06-4', 'B07-3', 'B07-4'])
  for (const slot of data.cells) {
    if (occupied.has(slot.id) || unavailable.has(slot.id)) continue
    const cargo = data.incoming.find((item) => !restriction(item, slot, data.scenarios[0]))
    if (!cargo) throw Error(`No fixture cargo for ${slot.id}`)
    data.initial.push({ cargo: { ...cargo, id: `TEST-${slot.id}` }, slot: slot.id, ageDays: 1, actualDwellDays: 3 })
  }
  data.incoming = data.incoming.slice(14)
  await page.route('**/demo-data/jebel-ali.json', (route) => route.fulfill({ json: data }))
  await page.goto('/')
  const impact = page.getByRole('region', { name: 'Business impact' })
  const animations = page.getByRole('switch', { name: 'Animations' })
  await expect(animations).toBeChecked()
  await expect(impact).toContainText('59 / 64 cells')
  await expect(page.getByText('JA-DEMO-015', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Next · Predict' }).click()
  await expect(page.getByRole('heading', { name: 'No compatible slot' })).toBeVisible()
  await expect(page.getByText('Reserved for urgent cargo · 2 cells')).toBeVisible()
  await expect(page.getByText('Container size · 2 cells')).toBeVisible()
  await page.getByRole('button', { name: 'Hold instead' }).click()
  await expect(page.getByText('JA-DEMO-016', { exact: true })).toBeVisible()
  await expect(impact).toContainText('59 / 64 cells')
  await page.getByRole('button', { name: 'Previous' }).click()

  await animations.uncheck()
  await page.getByRole('button', { name: 'Advance to pickup' }).click()
  await expect(page.getByRole('heading', { name: 'Recommended slot' })).toBeVisible()
  await expect(page.getByText('JA-DEMO-015', { exact: true })).toBeVisible()
  await expect(impact).toContainText('58 / 64 cells')
  await expect(page.getByLabel('Simulation date')).not.toHaveValue(data.defaultDate)
  await expect(page.locator('.motion-status')).toHaveCount(0)

  await animations.check()
  await page.getByRole('button', { name: 'Next · Place container' }).click()
  await expect(page.getByText('Rail pallet moving', { exact: true })).toBeVisible()
  await animations.uncheck()
  await expect(page.getByRole('heading', { name: 'Placement complete' })).toBeVisible()
  await expect(impact).toContainText('59 / 64 cells')
  await expect(page.locator('.motion-status')).toHaveCount(0)
  expect(external).toEqual([])
  expect(errors).toEqual([])
})

test('restricts and reopens slots on the 2D map and ranks an alternative', async ({ page }) => {
  await staticOnly(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await expect(page.getByLabel('Simulation date')).toHaveValue('2026-12-19')
  await page.getByRole('button', { name: '2D map' }).click()
  const map = page.getByLabel('Two-dimensional storage map')
  await expect(map.getByText('Select a slot to manage access.')).toBeVisible()
  await page.getByRole('button', { name: 'Next · Predict' }).click()
  const recommended = map.locator('button[data-recommended="true"]')
  const originalLabel = (await recommended.getAttribute('aria-label'))!
  const id = originalLabel.split(' · ')[0]
  const originalSlot = map.getByRole('button', { name: new RegExp(`^${id} ·`) })
  const dwell = page.locator('.prediction-number')
  const prediction = (await dwell.textContent())!
  await originalSlot.click()
  await map.getByRole('button', { name: 'Restrict slot', exact: true }).click()
  await expect(originalSlot).toHaveAttribute('data-state', 'Restricted')
  await expect(originalSlot).toHaveAttribute('data-recommended', 'false')
  await expect(recommended).toHaveCount(1)
  await expect(dwell).toHaveText(prediction)
  await expect(page.getByRole('button', { name: 'Next · Place container' })).toBeEnabled()
  await map.getByRole('button', { name: 'Remove restriction' }).click()
  await expect(originalSlot).toHaveAttribute('data-state', 'Open')
  await expect(originalSlot).toHaveAttribute('data-recommended', 'true')
  await page.getByRole('button', { name: 'Previous' }).click()
  await expect(originalSlot).toHaveAttribute('data-state', 'Restricted')

  const predefined = map.getByRole('button', { name: 'B06-4 · Restricted' })
  await predefined.click()
  await map.getByRole('button', { name: 'Remove restriction' }).click()
  await expect(map.getByRole('button', { name: 'B06-4 · Open' })).toBeVisible()
})

test('supports mobile, direct engineering routing, and live A/B inference', async ({ page },info) => {
  const { external,errors } = await staticOnly(page)
  await page.setViewportSize({ width:390, height:844 })
  await page.goto('/')
  const canvas = page.getByRole('region', { name: 'Facility viewer' }).locator('canvas')
  await expect.poll(() => canvas.boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 844 })
  const header = await page.getByRole('banner').boundingBox()
  expect(header!.x + header!.width).toBeLessThan(390)
  expect(header!.x + header!.width / 2).toBeCloseTo(195, 0)
  await expect(page.getByRole('link', { name: 'Engineering', exact: true })).toBeVisible()
  const details = page.getByRole('button', { name: 'Show AI details' })
  await expect(details).toHaveAttribute('aria-expanded', 'false')
  const summaryBottom = (await details.boundingBox())!
  const metricTop = (await page.getByRole('region', { name: 'Business impact' }).boundingBox())!
  expect(summaryBottom.y + summaryBottom.height).toBeLessThan(metricTop.y)
  await page.screenshot({ path: info.outputPath('mobile-3d.png') })
  await page.getByRole('button', { name: 'Next · Predict' }).click()
  await page.getByRole('button', { name: 'Show AI details' }).click()
  await expect(page.getByRole('heading', { name: 'AI prediction' })).toBeVisible()
  await page.getByRole('button', { name: 'Hide AI details' }).click()
  await page.getByRole('button', {name:'2D map'}).click()
  await expect(page.getByLabel('Two-dimensional storage map')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await page.screenshot({ path:info.outputPath('mobile.png'),fullPage:true })
  await page.goto('/engineering')
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'light')
  await expect(page.getByRole('heading',{name:'Engineering the live decision'})).toBeVisible()
  const current = await page.locator('.playground-card .result').last().textContent()
  await page.getByLabel('Input B arrival date').fill('2026-12-19')
  await expect(page.locator('.playground-card .result').last()).not.toHaveText(current!)
  await expect(page.getByRole('heading',{name:'Matched simulation benchmarks'})).toBeVisible()
  await expect(page.getByText('Predictive placement', {exact:true})).toBeVisible()
  expect(external).toEqual([])
  expect(errors).toEqual([])
})

test('surfaces unavailable model artifacts', async ({ page }) => {
  await page.route('**/models/*.json', (route) => route.fulfill({status:404}))
  await page.goto('/')
  await expect(page.getByRole('alert')).toContainText('Model assets unavailable')
  await expect(page.getByRole('button', {name:'Next · Predict'})).toHaveCount(0)
})


test('keeps the demo functional when WebGL is unavailable', async ({ page }) => {
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      value(kind: string, options?: unknown) {
        return kind.startsWith('webgl') || kind === 'experimental-webgl' ? null
          : Reflect.apply(original, this, [kind, options])
      },
    })
  })
  await page.goto('/')
  await expect(page.getByLabel('Two-dimensional storage map')).toBeVisible()
  await page.getByRole('button', {name:'Next · Predict'}).click()
  await expect(page.getByText('Step 2 / 3', {exact:true})).toBeVisible()
  await expect(page.getByRole('heading', {name:'Recommended slot'})).toBeVisible()
})
