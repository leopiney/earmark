import { expect, SITE, test } from './fixtures.ts'

const INTRO =
  'Riverton grew quickly. Its old harbour became a market in 1921. Dr. Lane called it a small miracle. Then the railway arrived and changed everything for good.'

test('reads what you click, quickly, and follows along', async ({ app }) => {
  await app.configure()
  await app.activate()
  await app.page.locator('#intro').hover()
  await expect(app.page.locator('.pick-box')).toBeVisible()
  const delay = app.page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        let clicked = 0
        const detail = document.querySelector('earmark-layer')?.shadowRoot?.querySelector('.detail') as Element
        new MutationObserver(() => {
          if (detail.textContent === 'Starting…') clicked ||= performance.now()
          if (detail.textContent?.endsWith('left')) resolve(performance.now() - clicked)
        }).observe(detail, { childList: true })
      }),
  )
  await app.page.locator('#intro').click()
  console.log(`click to sound: ${Math.round(await delay)} ms, of which 120 ms is the mock voice`)
  expect(await delay).toBeLessThan(400)

  await app.hears(/^Its old harbour became a market in 1921\.$/)
  expect(INTRO).toContain(await app.highlighted('word'))
  await expect(app.detail).toHaveText('Finished')
  const log = await app.log()
  expect(log).toMatchObject({ spoken: [INTRO], errors: [], connections: 1, prompts: [] })
})

test('reads a whole article in order, narrating what is not prose', async ({ app }) => {
  await app.configure({ rate: 2.5 })
  await app.activate()
  await app.page.locator('#intro').hover()
  await app.page.keyboard.press('ArrowUp')
  await app.page.keyboard.press('Enter')
  await expect(app.detail).toHaveText('Finished', { timeout: 45_000 })

  const { spoken, errors, prompts } = await app.log()
  expect(errors).toEqual([])
  expect(spoken).toEqual([
    'The Riverton report.',
    INTRO,
    'Plans and prices. Plan, Price, Seats.',
    'The Pro plan costs twenty dollars and includes five seats.',
    'The Team plan costs eighty dollars and includes twenty seats.',
    'The chart shows sales doubling between January and June.',
    'Sales in the first half.',
    'This code adds two numbers together and returns the result.',
    'The energy is E equals m c squared, as everyone knows, and light covers 10^8 metres a second.',
    'Open the gate.',
    'Walk to the river.',
    'The story ends beside the water, where the boats still leave every morning before dawn.',
  ])
  expect(prompts.every((p) => p.model === 'google/gemini-helium')).toBe(true)
  const images = prompts
    .flatMap((p) => p.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])))
    .filter((c) => c.image_url)
  expect(images).toHaveLength(2)
  for (const { image_url } of images) expect(image_url?.url).toMatch(/^data:image\/jpeg;base64,.{400}/)
  expect(JSON.stringify(prompts)).toContain('The energy is E = mc^2 , as everyone knows, and light covers 10^8 metres a second.')
})

test('starts from any sentence, and jumps around freely', async ({ app }) => {
  await app.configure()
  await app.pick('#last')
  await expect(app.detail).toHaveText(/left$/)
  await app.pick('#intro', { modifiers: ['Alt'] })
  await expect(app.title).toHaveText(/^Riverton grew/)

  const point = await app.page.evaluate(() => {
    const node = document.querySelector('#intro')?.lastElementChild?.previousSibling as Text
    const range = document.createRange()
    range.setStart(node, node.data.indexOf('railway'))
    range.setEnd(node, node.data.indexOf('railway') + 7)
    const { x, y, width, height } = range.getBoundingClientRect()
    return { x: x + width / 2, y: y + height / 2 }
  })
  await app.page.mouse.click(point.x, point.y)
  await app.hears(/^Then the railway arrived and changed everything for good\.$/)

  // Links still work, and don't move the reading position.
  await app.page.locator('#link').click()
  expect(app.page.url()).toContain('#link')

  // Hammer it: more jumps than the server allows open contexts.
  for (let i = 0; i < 9; i++) {
    await app.page.locator('#intro').click({ position: { x: 30 + i * 12, y: 12 } })
    await app.page.mouse.click(point.x, point.y)
  }
  await app.hears(/^Then the railway arrived and changed everything for good\.$/)
  expect((await app.log()).errors).toEqual([])
})

test('queues, skips, removes and stops', async ({ app }) => {
  await app.configure()
  await app.activate()
  await app.page.locator('#intro').click({ modifiers: ['Shift'] })
  await app.page.locator('#plans').click({ modifiers: ['Shift'] })
  await app.page.locator('#last').click()
  await expect(app.page.locator('.pick-hint')).toBeHidden()
  await expect(app.player.locator('.count span')).toHaveText('3')

  await app.player.getByRole('button', { name: 'Skip this part' }).click()
  await expect(app.title).toHaveText(/^The Pro plan costs/)
  await expect(app.page.locator('#plans')).toHaveAttribute('data-earmark-now', '')
  await app.player.getByRole('button', { name: 'Back' }).click()
  await app.player.getByRole('button', { name: 'Queue' }).click()
  await app.player.locator('.row').nth(2).locator('.pick').click()
  await app.hears(/^The story ends/)
  await app.player.getByRole('button', { name: /^Remove The story/ }).click()
  await expect(app.player.locator('.row')).toHaveCount(2)
  await expect(app.page.locator('#last')).not.toHaveAttribute('data-earmark')

  await app.player.getByRole('button', { name: 'Stop and close' }).click()
  await expect(app.player).toBeHidden()
  await expect.poll(app.engineIsRunning).toBe(false)
  expect(await app.page.locator('[data-earmark]').count()).toBe(0)
  // And it starts again from scratch.
  await app.pick('#intro')
  await expect(app.detail).toHaveText(/left$/)
  expect((await app.log()).errors).toEqual([])
})

test('a long pause loses nothing', async ({ app }) => {
  await app.configure()
  await app.pick('#intro')
  await app.hears(/^Its old harbour/)
  await app.player.getByRole('button', { name: 'Pause' }).click()
  await expect(app.detail).toHaveText(/^Paused/)
  const word = await app.highlighted('word')
  // Chrome closes audio-only offscreen documents after 30 s, ElevenLabs its contexts after 20.
  await app.page.waitForTimeout(35_000)
  expect(await app.highlighted('word')).toBe(word)
  await app.player.getByRole('button', { name: 'Play' }).click()
  await app.hears(/^Dr. Lane/)
  await expect(app.detail).toHaveText('Finished')
  expect((await app.log()).spoken).toEqual([INTRO])
})

test('reads selected text straight away', async ({ app }) => {
  await app.configure()
  await app.page.evaluate(() => {
    const [first, , , last] = [...(document.querySelector('#intro')?.childNodes ?? [])].filter((n) => n instanceof Text)
    getSelection()?.setBaseAndExtent(first as Text, 9, last as Text, 9)
  })
  await app.activate()
  await expect(app.detail).toHaveText(/left$/)
  await expect(app.page.locator('.pick-hint')).toHaveCount(0)
  expect((await app.log()).spoken).toEqual(['grew quickly. Its old harbour became a market in 1921.'])
})

test('works without the model, and when it fails', async ({ app }) => {
  const rows = 'Pro: Price $20, Seats 5. Team: Price $80, Seats 20.'
  await app.configure({ gatewayKey: '' })
  await app.pick('#plans')
  await expect(app.detail).toHaveText('Finished')
  await app.configure({ gatewayKey: `broken-${app.key}` })
  await app.pick('#plans')
  await expect
    .poll(async () => (await app.log()).spoken)
    .toEqual(Array(2).fill(['Plans and prices. Plan, Price, Seats.', rows]).flat())
})

test("doesn't ask the model about a picture it can't have", async ({ app }) => {
  await app.configure()
  await app.pick('#private')
  await expect.poll(async () => (await app.log()).spoken).toEqual(['The old harbour at dawn.'])
  expect((await app.log()).prompts).toEqual([])
})

test('explains a rejected key and recovers once it is fixed', async ({ app }) => {
  await app.configure({ elevenKey: 'bad' })
  await app.pick('#intro')
  await expect(app.player.getByRole('alert')).toContainText('rejected the API key')
  await expect(app.player.getByRole('alert').getByRole('button', { name: 'Settings' })).toBeVisible()
  await app.configure()
  await app.player.getByRole('button', { name: 'Play' }).click()
  await app.hears(/^Riverton/)
  await expect(app.player.getByRole('alert')).toBeHidden()
})

test('keeps one queue across tabs', async ({ app }) => {
  await app.configure()
  await app.pick('#intro')
  const other = await app.context.newPage()
  await other.goto(`${SITE}/other`)
  await app.activate(other)
  await other.locator('#last').click()
  await expect(other.locator('.player .count span')).toHaveText('2')
  await expect(app.player.locator('.count span')).toHaveText('2')
  // Leaving a page takes its sections with it.
  await app.page.goto(`${SITE}/other`)
  await expect(other.locator('.player .count span')).toHaveText('1')
  await expect(other.locator('.player .title')).toHaveText(/^The story ends/)
})

test('sets up from the settings page', async ({ app }) => {
  const opened = app.context.waitForEvent('page', { predicate: (p) => p.url().includes('options.html') }).catch(() => null)
  await app.activate() // Without keys, the button leads here.
  const options = app.context.pages().find((p) => p.url().includes('options.html')) ?? (await opened)
  if (!options) throw new Error('The settings page did not open')
  await options.getByLabel('ElevenLabs API key').fill('bad')
  await expect(options.locator('#elevenStatus')).toHaveText('Invalid API key')
  await options.getByLabel('ElevenLabs API key').fill(app.key)
  await options.getByLabel('Vercel AI Gateway key').fill(app.key)
  await expect(options.locator('#elevenStatus')).toHaveText('Connected')
  await expect(options.locator('#gatewayStatus')).toHaveText('Connected')
  await expect(options.getByLabel('Voice', { exact: true })).toHaveValue('voice-1') // Not the retiring one.
  await expect(options.locator('#ready')).toContainText('Ready')
  await app.pick('#intro')
  await expect(app.detail).toHaveText(/left$/)
})
