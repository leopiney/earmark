import type { Frame } from '@playwright/test'
import { type App, expect, SITE, test } from './fixtures.ts'

const FIRST =
  'The first lesson is short. Its second sentence is worth hearing twice. The third one closes this part of the lesson.'

async function open(app: App, path: string): Promise<Frame> {
  await app.configure()
  // Not waiting for the page to load: it has a frame that never does.
  await app.page.goto(`${SITE}${path}`, { waitUntil: 'commit' })
  await app.page.frameLocator('#lesson').locator('#far').waitFor()
  return frameOf(app, '#lesson')
}

async function frameOf(app: App, selector: string) {
  const frame = await (await app.page.locator(selector).elementHandle())?.contentFrame()
  if (!frame) throw new Error(`${selector} has no frame`)
  return frame
}

test('picks a section inside a frame, and follows along there', async ({ app }) => {
  const lesson = await open(app, '/course')
  await app.startPicking()
  await app.page.locator('#heading').hover()
  await expect(app.page.locator('.pick-box')).toBeVisible()

  // The highlight moves into the frame, around the section and not the whole frame.
  await lesson.locator('#first').hover()
  const box = lesson.locator('.pick-box')
  await expect(box).toBeVisible()
  await expect(app.page.locator('.pick-box')).toBeHidden()
  expect((await box.boundingBox())?.height).toBeCloseTo((await lesson.locator('#first').boundingBox())?.height as number, 0)
  await expect(app.page.locator('.pick-hint')).toHaveCount(1)
  await expect(lesson.locator('.pick-hint')).toHaveCount(0)

  await lesson.locator('#first').click()
  await expect(app.page.locator('.pick-hint')).toHaveCount(0) // Picking ends everywhere.
  await expect(app.title).toHaveText(/^The first lesson/)
  await expect(lesson.locator('.player')).toHaveCount(0)
  await app.hears(/^Its second sentence/, lesson)
  expect(FIRST).toContain(await app.highlighted('word', lesson))
  await expect(app.detail).toHaveText('Finished')
  expect(await app.log()).toMatchObject({ spoken: [FIRST], errors: [] })
})

test('queues sections from the page and its frame, and starts from a sentence in either', async ({ app }) => {
  const lesson = await open(app, '/course')
  await app.startPicking()
  await app.page.locator('#heading').click({ modifiers: ['Shift'] })
  await lesson.locator('#first').click({ modifiers: ['Shift'] })
  await lesson.locator('#two').click()
  await expect(app.player.locator('.count span')).toHaveText('3')
  await app.player.getByRole('button', { name: 'Queue' }).click()
  await expect(app.player.locator('.time').filter({ hasText: 'other tab' })).toHaveCount(0)

  await app.player.locator('.row').nth(2).locator('.pick').click()
  await app.hears(/^Another section/, lesson)
  await lesson.locator('#first').click({ position: { x: 20, y: 10 } })
  await app.hears(/^The first lesson/, lesson)
  await app.page.locator('#heading').click({ position: { x: 20, y: 10 } })
  await app.hears(/^Solution design/)

  // The next lesson takes the place of this one, and of what was queued from it.
  await lesson.goto(`${SITE}/lesson?next`)
  await expect(app.player.locator('.count span')).toHaveText('1')
  // It can be picked from right away.
  await app.player.getByRole('button', { name: /^Add another section/ }).click()
  await lesson.locator('#two').click()
  await expect(app.player.locator('.count span')).toHaveText('2')
  expect((await app.log()).errors).toEqual([])
})

test('takes keys from one frame while the pointer is in another', async ({ app }) => {
  const lesson = await open(app, '/course')
  await app.page.locator('#heading').click() // Puts the keyboard in the page.
  await app.startPicking()
  await lesson.locator('#first').hover()
  await expect(lesson.locator('.pick-box')).toBeVisible()
  await app.page.keyboard.press('ArrowUp')
  await app.page.keyboard.press('Enter')
  await expect(app.page.locator('.pick-hint')).toHaveCount(0)
  await expect.poll(async () => (await app.log()).spoken).toEqual(['Where to begin.', FIRST])

  await app.startPicking()
  await lesson.locator('#two').hover()
  await expect(lesson.locator('.pick-box')).toBeVisible()
  await app.page.keyboard.press('Escape')
  await expect(app.page.locator('.pick-hint')).toHaveCount(0)
  await expect(lesson.locator('.pick-box')).toHaveCount(0)
  // The button cancels too.
  await app.activate()
  await expect(app.page.locator('.pick-hint')).toBeVisible()
  await app.activate()
  await expect(app.page.locator('.pick-hint')).toHaveCount(0)
})

test('reads text selected inside a frame', async ({ app }) => {
  const lesson = await open(app, '/course')
  await lesson.evaluate(() => {
    const text = document.querySelector('#first')?.firstChild as Text
    getSelection()?.setBaseAndExtent(text, 27, text, 70)
  })
  await app.record(lesson)
  await app.activate()
  await expect(app.title).toHaveText(/^Its second sentence/)
  await expect(app.detail).toHaveText('Finished')
  const sentence = 'Its second sentence is worth hearing twice.'
  expect((await app.log()).spoken).toEqual([sentence])
  expect(await app.recorded('sentence', lesson)).toEqual([sentence])
})

test('asks for access to a frame from another site', async ({ app }) => {
  await open(app, '/course')
  await app.page.frameLocator('#embed').locator('#far').waitFor()
  const embed = await frameOf(app, '#embed')
  // Chrome's own dialog can't be clicked from a test, so this answers it. The access itself is real.
  const settings = await app.context.newPage()
  await settings.goto('chrome://extensions')
  await settings.evaluate(
    (extensionId) =>
      // biome-ignore lint/suspicious/noExplicitAny: Private to chrome://extensions, so it has no types.
      (chrome as any).developerPrivate.updateExtensionConfiguration({ extensionId, hostAccess: 'ON_SPECIFIC_SITES' }),
    app.id,
  )
  const allow = (origin: string) =>
    settings.evaluate(
      // biome-ignore lint/suspicious/noExplicitAny: As above.
      ([id, o]) => (chrome as any).developerPrivate.addHostPermission(id, o),
      [app.id, origin],
    )
  await allow('http://127.0.0.1:8787/*')
  await app.worker.evaluate(() => {
    const state = self as unknown as { asked: unknown[]; answer(granted: boolean): void }
    state.asked = []
    chrome.permissions.request = ((wanted: unknown) => {
      state.asked.push(wanted)
      return new Promise<boolean>((resolve) => {
        state.answer = resolve
      })
    }) as typeof chrome.permissions.request
  })
  const asked = () => app.worker.evaluate(() => (self as unknown as { asked: unknown[] }).asked)
  const answer = (granted: boolean) =>
    app.worker.evaluate((g) => (self as unknown as { answer(granted: boolean): void }).answer(g), granted)

  await app.startPicking()
  const { x, y } = (await app.page.locator('#embed').boundingBox()) as { x: number; y: number }
  await app.page.mouse.move(x + 60, y + 70)
  const label = app.page.locator('.pick-label')
  await expect(label).toHaveText('Click to allow reading inside other.test')

  await app.page.mouse.click(x + 60, y + 70)
  await expect.poll(asked).toEqual([{ origins: ['*://*.other.test/*'] }])
  await answer(false)
  await expect(label).toBeVisible() // Still picking, and still possible.

  await app.page.mouse.click(x + 60, y + 70)
  await expect.poll(async () => (await asked()).length).toBe(2)
  await allow('*://*.other.test/*')
  expect(await app.worker.evaluate(async () => (await chrome.permissions.getAll()).origins)).toContain('*://*.other.test/*')
  await answer(true)
  await expect(app.page.locator('[data-earmark-locked]')).toHaveCount(0)
  await embed.locator('#first').hover()
  await expect(embed.locator('.pick-box')).toBeVisible()
  await expect(app.page.locator('.pick-box')).toBeHidden()
  await embed.locator('#first').click()
  await app.hears(/^Its second sentence/, embed)
  expect((await app.log()).spoken).toEqual([FIRST])
})

test('scrolls the page around a frame, but not against the listener', async ({ app }) => {
  const lesson = await open(app, '/tall')
  await app.configure({ rate: 1 })
  await app.startPicking()
  await lesson.locator('#first').click({ modifiers: ['Shift'] })
  await lesson.locator('#far').click()
  await app.page.evaluate(() => scrollTo(0, 0))
  const seen = () => app.page.evaluate(() => scrollY)
  await app.hears(/^This section is a long way/, lesson)
  await expect.poll(seen).toBeGreaterThan(1500)
  // The frame is taller than the screen and could scroll a little itself. Then the wheel would turn that first.
  const screen = await app.page.evaluate(() => innerHeight)
  const height = async () => ((await lesson.locator('#far').boundingBox())?.y ?? 0) / screen
  await expect.poll(height).toBeGreaterThan(0.25)
  await expect.poll(height).toBeLessThan(0.45)
  expect(await lesson.evaluate(() => scrollY)).toBe(0)

  await lesson.locator('#far').click({ position: { x: 40, y: 60 } })
  await app.page.waitForTimeout(500) // Nobody turns the wheel in the same instant.
  await app.record(lesson)
  await app.page.mouse.wheel(0, -1500)
  await expect.poll(seen).toBeLessThan(1000)
  const before = await seen()
  await expect(app.detail).toHaveText('Finished')
  expect(await app.recorded('sentence', lesson)).toContain('You only get here by scrolling to it.')
  expect(Math.abs((await seen()) - before)).toBeLessThan(5)
})
