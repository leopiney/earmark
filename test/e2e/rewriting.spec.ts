import { expect, SITE, test } from './fixtures.ts'

const INTRO =
  'Every project starts with one question. The answer decides almost everything that follows, from the cost to the way people work.'
const BUDGET = 'Estimate the budget, at twenty dollars for each seat, before you promise anything to anyone.'

test('prepares text for listening, and still follows it on the page', async ({ app }) => {
  await app.configure()
  await app.page.goto(`${SITE}/guide`)
  await app.record()
  await app.startPicking()
  await app.page.locator('#intro').hover()
  await app.page.keyboard.press('ArrowUp')
  await app.page.keyboard.press('Enter')
  await app.hears(/^Map requirements → surfaces$/)
  await expect(app.player.locator('.caption')).toHaveCount(0) // The words are on the page, so no need to repeat them.
  await app.hears(/^Estimate the budget, at \$20/)
  await expect(app.detail).toHaveText('Finished')

  const { spoken, errors, prompts } = await app.log()
  expect(spoken).toEqual(['Choosing the right surface.', INTRO, 'Map requirements to surfaces.', BUDGET, 'Discover.'])
  expect(errors).toEqual([])
  expect(prompts).toHaveLength(1)
  expect(await app.recorded('word')).toEqual(expect.arrayContaining(['Map', 'surfaces', '$20', 'seat']))
})

test("doesn't wait for the model when the text is ordinary", async ({ app }) => {
  await app.configure()
  await app.page.goto(`${SITE}/guide`)
  await app.startPicking()
  await app.page.locator('#title').click({ modifiers: ['Shift'] })
  await expect(app.detail).toHaveText(/left$/, { timeout: 700 }) // The mock model needs 900 ms.
  await app.page.locator('#intro').click()
  await expect(app.detail).toHaveText('Finished')
  expect(await app.log()).toMatchObject({ spoken: ['Choosing the right surface.', INTRO], errors: [] })
})

test('starts from a sentence that was reworded', async ({ app }) => {
  await app.configure()
  await app.page.goto(`${SITE}/guide`)
  await app.startPicking()
  await app.page.locator('ol').click({ position: { x: 2, y: 2 } })
  await app.hears(/^Map/)
  await app.page.locator('#budget').click({ position: { x: 60, y: 45 } })
  await app.hears(/^Estimate the budget, at \$20/)
  await expect(app.detail).toHaveText('Finished')
  expect((await app.log()).spoken).toEqual(['Map requirements to surfaces.', BUDGET])
})

test('can be turned off in the settings', async ({ app }) => {
  await app.configure()
  const options = await app.context.newPage()
  await options.goto(`chrome-extension://${app.id}/options.html`)
  const box = options.getByLabel('Prepare all text for listening')
  await expect(box).toBeChecked()
  await box.uncheck()
  await app.page.goto(`${SITE}/guide`)
  await app.startPicking()
  await app.page.locator('ol').click({ position: { x: 2, y: 2 } })
  await expect(app.detail).toHaveText('Finished')
  const { spoken, prompts } = await app.log()
  expect(spoken[0]).toBe('1. Map requirements, surfaces.')
  expect(prompts).toEqual([])
})

test('reads the text as it is when the model fails', async ({ app }) => {
  await app.configure({ gatewayKey: `broken-${app.key}` })
  await app.page.goto(`${SITE}/guide`)
  await app.startPicking()
  await app.page.locator('#map').click()
  await expect.poll(async () => (await app.log()).spoken).toEqual(['1. Map requirements, surfaces.'])
})
