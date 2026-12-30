import { type App, expect, SITE, test } from './fixtures.ts'

/** Samples how high the word being read is on screen, once per line, after the scrolling has settled. */
async function heights(app: App, ms: number) {
  return app.page.evaluate(async (duration) => {
    const tops: number[] = []
    const until = performance.now() + duration
    let settled = performance.now()
    let last = -1
    while (performance.now() < until) {
      await new Promise(requestAnimationFrame)
      const [word] = [...(CSS.highlights.get('earmark-word') ?? [])] as Range[]
      const top = word?.getClientRects()[0]?.top
      if (top === undefined) continue
      if (Math.abs(top - last) > 1) settled = performance.now()
      else if (performance.now() - settled > 120) tops.push(Math.round(top))
      last = top
    }
    return tops
  }, ms)
}
const spread = (tops: number[]) => Math.max(...tops) - Math.min(...tops)

test('keeps the line being read at the same height', async ({ app }) => {
  await app.configure({ rate: 0.8 })
  await app.page.goto(`${SITE}/guide`)
  await app.startPicking()
  await app.page.locator('#long').click()
  await app.hears(/^The second one/)
  const follow = app.player.getByRole('button', { name: 'Follow the text' })
  await expect(follow).toHaveAttribute('aria-pressed', 'true')

  // The text is in a panel that scrolls by itself, inside a page that scrolls too.
  const tops = await heights(app, 4000)
  expect(tops.length).toBeGreaterThan(20)
  expect(spread(tops)).toBeLessThanOrEqual(12)
  expect(await app.page.locator('#panel').evaluate((el) => el.scrollTop)).toBeGreaterThan(20)

  // Off: the page stays put.
  await follow.click()
  await expect(follow).toHaveAttribute('aria-pressed', 'false')
  const at = () => app.page.evaluate(() => [scrollY, document.querySelector('#panel')?.scrollTop])
  await app.page.waitForTimeout(800)
  const before = await at()
  await app.page.waitForTimeout(1500)
  expect(await at()).toEqual(before)
  expect(await app.worker.evaluate(() => chrome.storage.local.get('follow'))).toEqual({ follow: false })
})

test('leaves the listener alone after scrolling away, until asked back', async ({ app }) => {
  await app.configure({ rate: 0.8 })
  await app.page.goto(`${SITE}/guide`)
  await app.startPicking()
  await app.page.locator('#long').click()
  await app.hears(/^The second one/)
  const follow = app.player.getByRole('button', { name: 'Follow the text' })
  await app.page.waitForTimeout(700)

  await app.page.mouse.move(600, 100)
  await app.page.mouse.wheel(0, -900)
  await expect(follow).toHaveAttribute('aria-pressed', 'false')
  const away = await app.page.evaluate(() => scrollY)
  await app.page.waitForTimeout(1200)
  expect(await app.page.evaluate(() => scrollY)).toBe(away)

  await follow.click()
  await expect(follow).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(() => app.page.evaluate(() => scrollY)).toBeGreaterThan(away + 400)

  // Dragging the scrollbar sends nothing but the new position.
  await app.page.waitForTimeout(900)
  await app.page.evaluate(() => scrollTo({ top: 200, behavior: 'instant' }))
  await expect(follow).toHaveAttribute('aria-pressed', 'false')
  await app.page.waitForTimeout(800)
  expect(await app.page.evaluate(() => scrollY)).toBe(200)
})
