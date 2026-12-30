import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import {
  type BrowserContext,
  test as base,
  type CDPSession,
  chromium,
  expect,
  type Frame,
  type Page,
  type Worker,
} from '@playwright/test'

const extension = resolve(import.meta.dirname, '../../dist-mock')
const MOCK = 'http://127.0.0.1:8787'
/** Plain http and a name of its own, so the extension gets no more from it than from any website. */
export const SITE = 'http://page.test:8787'

interface Log {
  spoken: string[]
  errors: string[]
  connections: number
  decisions: { model: string; input: string }[]
  prompts: { model: string; messages: { content: string | { type: string; text?: string; image_url?: { url: string } }[] }[] }[]
}

export class App {
  key = `key-${randomUUID()}`
  constructor(
    readonly context: BrowserContext,
    readonly worker: Worker,
    readonly page: Page,
    private readonly browser: CDPSession,
  ) {}

  configure(settings: object = {}) {
    return this.worker.evaluate((s) => chrome.storage.local.set(s), {
      elevenKey: this.key,
      gatewayKey: this.key,
      voiceId: 'voice-1',
      ...settings,
    })
  }

  get id() {
    return new URL(this.worker.url()).host
  }

  /** Presses the toolbar button, which is what gives the extension access to the page. */
  async activate(page = this.page) {
    await page.bringToFront()
    const { targetInfos } = await this.browser.send('Target.getTargets', { filter: [{ type: 'tab' }] })
    const targetId = targetInfos.find((t) => t.url === page.url())?.targetId
    if (!targetId) throw new Error(`No tab shows ${page.url()}`)
    await this.browser.send('Extensions.triggerAction', { id: this.id, targetId })
  }

  async startPicking() {
    await this.activate()
    await expect(this.page.locator('.pick-hint')).toBeVisible()
  }

  async pick(selector: string, options: { modifiers?: ('Alt' | 'Shift')[]; position?: { x: number; y: number } } = {}) {
    await this.startPicking()
    await this.page.locator(selector).click(options)
  }

  log = async (key = this.key): Promise<Log> => (await fetch(`${MOCK}/log?key=${key}`)).json() as Promise<Log>

  get player() {
    return this.page.locator('.player')
  }
  get detail() {
    return this.page.locator('.player .detail')
  }
  get title() {
    return this.page.locator('.player .title')
  }

  highlighted = (name: 'word' | 'sentence', frame: Page | Frame = this.page) =>
    frame.evaluate((n) => [...(CSS.highlights.get(`earmark-${n}`) ?? [])].map(String).join(''), name)

  /** Waits for a sentence to be read. Checks every frame: at test speed, polling could miss a short one. */
  hears = async (sentence: RegExp, frame: Page | Frame = this.page) => {
    await frame.waitForFunction(
      (pattern) => new RegExp(pattern).test([...(CSS.highlights.get('earmark-sentence') ?? [])].map(String).join('')),
      sentence.source,
      { polling: 'raf', timeout: 8000 },
    )
  }

  /**
   * Starts noting every highlighted sentence and word, so that none is missed however busy the computer is. Also
   * what is heard, in order. What isn't on the page is heard with its words in the player.
   */
  record = (frame: Page | Frame = this.page) =>
    frame.evaluate(() => {
      const highlighted = { sentence: new Set<string>(), word: new Set<string>() }
      const heard: string[] = []
      Object.assign(window, { highlighted, heard })
      let last = ''
      const look = () => {
        const caption = document.querySelector('earmark-layer')?.shadowRoot?.querySelector('.now.caption .title')?.textContent
        const now = [...(CSS.highlights.get('earmark-sentence') ?? [])].map(String).join('') || caption || ''
        if (now && now !== last) heard.push(now.replace(/\s+/g, ' ').trim())
        last = now
        for (const name of ['sentence', 'word'] as const) {
          for (const range of CSS.highlights.get(`earmark-${name}`) ?? []) highlighted[name].add(String(range))
        }
        requestAnimationFrame(look)
      }
      look()
    })

  recorded = (name: 'word' | 'sentence', frame: Page | Frame = this.page) =>
    frame.evaluate((n) => [...((window as unknown as { highlighted: Record<string, Set<string>> }).highlighted[n] ?? [])], name)

  /** Every sentence that was heard since recording began, in order. */
  heard = () => this.page.evaluate(() => (window as unknown as { heard: string[] }).heard)

  engineIsRunning = () => this.worker.evaluate(() => chrome.offscreen.hasDocument())
}

export const test = base.extend<{ app: App }>({
  // biome-ignore lint/correctness/noEmptyPattern: Playwright reads the fixture's dependencies from this pattern.
  app: async ({}, use) => {
    const context = await chromium.launchPersistentContext('', {
      channel: 'chromium',
      headless: true,
      viewport: { width: 1100, height: 760 },
      args: [
        `--disable-extensions-except=${extension}`,
        `--load-extension=${extension}`,
        '--enable-unsafe-extension-debugging', // To press the toolbar button.
        '--host-resolver-rules=MAP *.test 127.0.0.1',
      ],
    })
    context.setDefaultTimeout(6000) // One broken step shouldn't use up the whole test.
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker', { timeout: 6000 }))
    // Installing opens the settings, in the blank tab if there is one.
    await expect.poll(() => context.pages().some((p) => p.url().includes('options.html'))).toBe(true)
    const page = await context.newPage()
    const browser = await context.browser()?.newBrowserCDPSession()
    if (!browser) throw new Error('No browser')
    // A click before the extension has started would be lost.
    await expect.poll(() => worker.evaluate(() => chrome.action.onClicked.hasListeners())).toBe(true)
    const app = new App(context, worker, page, browser)
    await page.goto(`${SITE}/article`)
    await use(app)
    await context.close()
  },
})

export { expect }
