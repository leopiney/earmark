import { type App, expect, SITE, test } from './fixtures.ts'

/** Picks a whole section, the way a listener does: point at something in it and grow the selection. */
async function read(app: App, section: string, settings = {}) {
  await app.configure({ rate: 2, ...settings })
  await app.page.goto(`${SITE}/parts`)
  await app.record()
  await app.startPicking()
  await app.page.locator(section).click({ position: { x: 4, y: 4 } })
}

const pressed = (app: App) => app.page.evaluate(() => (window as unknown as { pressed: string[] }).pressed.slice(1))

const finished = (app: App) => expect(app.detail).toHaveText('Finished', { timeout: 30_000 })

const PROPERTIES = [
  'Four properties',
  'Select each property to see what it means.',
  'Next-token prediction',
  'It predicts one piece of text after another.',
  'Is there a refund for wrong words?',
  'No, but you can try again as often as you like.',
  'Knowledge',
  'It knows what was written before it was trained.',
  'Steerability',
  'Short instructions work better than long ones.',
  'That was all about the properties.',
]

test('opens every tab in order, and reads what it shows', async ({ app }) => {
  await read(app, '#tabs')
  await expect(app.page.locator('.press-note')).toHaveText('Opening “Next-token prediction”')
  await app.hears(/^No, but you can try again/) // The answer to a question inside a tab.
  await expect(app.page.locator('#t2')).toHaveAttribute('aria-selected', 'false')
  await app.hears(/^It knows/)
  await expect(app.page.locator('#t2')).toHaveAttribute('aria-selected', 'true')
  await finished(app)
  expect(await app.heard()).toEqual(PROPERTIES)
  const { errors, decisions } = await app.log()
  expect(errors).toEqual([])
  expect(decisions.map((d) => d.model)).toEqual(['typesafe-ai/jev', 'typesafe-ai/jev'])
})

test('picking what a tab shows reads all the tabs', async ({ app }) => {
  await read(app, '#p3')
  await finished(app)
  expect(await app.heard()).toEqual(PROPERTIES.slice(2, -1))
  await expect(app.title).toHaveText('Next-token prediction, Knowledge, Steerability')
})

test('works out what tabs show when the page says nothing', async ({ app }) => {
  await app.configure({ rate: 2 })
  await app.page.goto(`${SITE}/parts`)
  await app.record()
  await app.startPicking()
  await app.page.locator('#plain-panel h4').first().hover()
  await app.page.keyboard.press('ArrowUp')
  await app.page.keyboard.press('Enter')
  await finished(app)
  const part = (name: string, short: string, detail: string) => [name, 'In short', short, 'In detail', detail]
  expect(await app.heard()).toEqual([
    ...part('Overview', 'You will look after our data.', 'It is a small team with big plans.'),
    ...part('Requirements', 'Five years of experience are enough.', 'You speak Spanish and English.'),
    ...part('Benefits', 'There are thirty days of holiday.', 'You work from wherever you like.'),
  ])
})

test('opens questions one by one', async ({ app }) => {
  await read(app, '#questions')
  await finished(app)
  expect(await app.heard()).toEqual([
    'Questions people ask',
    'What is the refund policy?',
    'You get your money back within a month.',
    'Who gets a refund first?',
    'Whoever asks first gets it first.',
    'Where is the small print?',
    'It is printed at the bottom of every page.',
  ])
})

test('shows the rest of a text before reading it', async ({ app }) => {
  await read(app, '#cut')
  await finished(app)
  expect(await app.heard()).toEqual([
    'The city was founded as a small harbour and grew quickly thanks to its merchants.',
    'They came from everywhere.',
    'The next part of the story is about the sea.',
  ])
  await expect(app.page.locator('#more')).toHaveText('Read less')
})

test('tells apart buttons with the same name', async ({ app }) => {
  await read(app, '#list')
  await finished(app)
  expect(await app.heard()).toEqual([
    'The harbour',
    'Boats left it every morning.',
    'The market',
    'It opened on the first Sunday.',
    'The railway',
    'It changed everything for good.',
  ])
  expect(await pressed(app)).toEqual(['Show more', 'Show more', 'Show more'])
})

test('goes through a slideshow, with the slide being read in view', async ({ app }) => {
  await read(app, '#show')
  await app.hears(/^The second slide/)
  const inView = await app.page
    .locator('.slide')
    .nth(1)
    .evaluate((slide) => {
      const [a, b] = [slide, slide.closest('.strip') as Element].map((el) => el.getBoundingClientRect().left)
      return Math.abs((a as number) - (b as number)) < 2
    })
  expect(inView).toBe(true)
  await finished(app)
  expect(await app.heard()).toEqual([
    'The first slide sets the scene for you.',
    'The second slide explains the whole idea.',
    'The third slide wraps the story up nicely.',
    'This line comes after the slides.',
  ])
  expect(await pressed(app)).not.toContain('Previous')
})

test('turns cards around', async ({ app }) => {
  await read(app, '#cards')
  await finished(app)
  expect(await app.heard()).toEqual([
    'Click a card to turn it around.',
    'Hallucination',
    'A model states something false as if it were true.',
  ])
})

test('goes through a list of options', async ({ app }) => {
  await read(app, '#choose')
  await finished(app)
  expect(await app.heard()).toEqual([
    'Pick a phase of the project to see it.',
    'Discovery.',
    'Talk to people before you build anything.',
    'Benefits.',
    'Everybody saves an hour every day.',
  ])
})

test('stays on the page, even if the model is wrong about a button', async ({ app }) => {
  await read(app, '#away')
  await finished(app)
  expect(await pressed(app)).toEqual(['Next lesson'])
  await app.page.waitForTimeout(500)
  expect(app.page.url()).toBe(`${SITE}/parts`)
  expect(await app.heard()).toEqual(['This was the whole lesson, and there is another one after it.'])
  // The listener can still go there.
  await app.page.locator('#away button').click()
  await expect(app.page).toHaveURL(`${SITE}/other`)
})

test('leaves everything else alone', async ({ app }) => {
  await read(app, '#hands-off')
  await finished(app)
  expect(await pressed(app)).toEqual([])
  expect(app.page.url()).toBe(`${SITE}/parts`)
  // Neither forms, links nor menus are even considered.
  const asked = (await app.log()).decisions.map((d) => d.input).join()
  for (const label of ['payment', 'chapter', 'menu']) expect(asked).not.toContain(label)
  expect(asked).toContain('Mark as complete')
})

test('goes back to a tab that was closed again', async ({ app }) => {
  await read(app, '#p3')
  await app.hears(/^It knows/)
  await app.hears(/^Short instructions/)
  await expect(app.page.locator('#p2')).toBeHidden()
  const back = app.player.getByRole('button', { name: 'Back', exact: true })
  await back.click() // To the start of this text or its name, and from there to the tab before.
  await back.click()
  await back.click()
  await app.hears(/^It knows/)
  await expect(app.page.locator('#p2')).toBeVisible()
  await finished(app)
  expect((await app.heard()).slice(-3)).toEqual(PROPERTIES.slice(-4, -1))
})

test('follows the listener to a tab they open themselves', async ({ app }) => {
  await read(app, '#tabs')
  await app.hears(/^It predicts/)
  await app.page.locator('#t3').click()
  await app.hears(/^Short instructions/)
  await finished(app)
  expect(await app.heard()).toEqual([...PROPERTIES.slice(0, 4), ...PROPERTIES.slice(-3)])
})

test('opens only what is clear when there is no model to ask', async ({ app }) => {
  await read(app, '#tabs', { gatewayKey: '' })
  await finished(app)
  // The button inside the first tab doesn't say that it opens something.
  expect(await app.heard()).toEqual(PROPERTIES.filter((sentence) => !/^(?:Is there|No, but)/.test(sentence)))
  expect((await app.log()).decisions).toEqual([])
})

test('opens nothing when that is turned off', async ({ app }) => {
  await app.configure()
  const options = await app.context.newPage()
  await options.goto(`chrome-extension://${app.id}/options.html`)
  await options.getByLabel('Open tabs and collapsed parts').uncheck()
  await app.page.goto(`${SITE}/parts`)
  await app.record()
  await app.startPicking()
  await app.page.locator('#tabs').click({ position: { x: 4, y: 4 } })
  await finished(app)
  expect(await app.heard()).toEqual([...PROPERTIES.slice(0, 2), ...PROPERTIES.slice(-2)])
  expect((await app.log()).decisions).toEqual([])
})
