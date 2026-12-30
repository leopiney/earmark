import { isReady, loadSettings, saveSettings } from './shared/settings.ts'
import type { FrameStatus, Internal } from './shared/types.ts'

const OFFSCREEN = 'offscreen.html'

// Keys stay out of reach of the scripts that run inside web pages.
void chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })

let creating: Promise<void> | null = null

/** The offscreen document holds the keys, the queue and the audio, so playback outlives the tab's focus. */
async function ensureEngine() {
  if (await chrome.offscreen.hasDocument()) return
  creating ??= chrome.offscreen
    .createDocument({
      url: OFFSCREEN,
      // AUDIO_PLAYBACK alone would have Chrome close the document after 30 quiet seconds, losing a paused queue.
      reasons: [chrome.offscreen.Reason.AUDIO_PLAYBACK, chrome.offscreen.Reason.BLOBS],
      justification: 'Plays the narration of the sections you pick and keeps the queue while paused.',
    })
    .finally(() => {
      creating = null
    })
  await creating
}

const tell = (tabId: number, message: Internal) => void chrome.tabs.sendMessage<Internal>(tabId, message).catch(() => {})

/** Puts Earmark in every frame of the page it may read: those of the same site, and of sites the user has allowed. */
async function inject(tabId: number): Promise<FrameStatus[]> {
  // Without injectImmediately, one frame that never finishes loading holds up all of them.
  const everywhere = { target: { tabId, allFrames: true }, injectImmediately: true }
  await Promise.all([
    ensureEngine(),
    chrome.scripting.insertCSS({ target: everywhere.target, files: ['page.css'] }),
    chrome.scripting.executeScript({ ...everywhere, files: ['content.js'] }),
  ])
  const frames = await chrome.scripting.executeScript({
    ...everywhere,
    func: () => (globalThis as { earmark?: { status(): FrameStatus } }).earmark?.status(),
  })
  return frames.flatMap(({ result }) => result ?? [])
}

function pick(tabId: number, frames: FrameStatus[]) {
  const reached = frames.map((f) => f.path)
  tell(tabId, { type: 'pick', reached })
  return reached
}

async function activate(tab: chrome.tabs.Tab) {
  if (tab.id === undefined) return
  if (!isReady(await loadSettings())) return chrome.runtime.openOptionsPage()
  try {
    const frames = await inject(tab.id)
    if (frames.some((f) => f.picking)) {
      return tell(tab.id, { type: 'signal', from: '', signal: { do: 'end', picked: false } })
    }
    const selected = frames.filter((f) => f.hasSelection)
    const frame = selected.find((f) => f.hasFocus) ?? selected[0]
    if (frame) tell(tab.id, { type: 'read-selection', frame: frame.id })
    else pick(tab.id, frames)
  } catch (error) {
    // Chrome's own pages, the Web Store and PDFs don't allow extensions.
    console.warn(error)
    await chrome.action.setBadgeText({ tabId: tab.id, text: '×' })
    await chrome.action.setTitle({ tabId: tab.id, title: "Earmark can't read this page" })
  }
}

/** Asks for a site the page embeds, and carries on picking inside it. Has to start while the user's click is fresh. */
async function unlock(tabId: number, site: string) {
  const isAddress = /^[\d.]+$|:/.test(site)
  const granted = await chrome.permissions.request({ origins: [`*://${isAddress ? '' : '*.'}${site}/*`] })
  return granted ? pick(tabId, await inject(tabId)) : null
}

chrome.action.onClicked.addListener((tab) => void activate(tab))

chrome.commands.onCommand.addListener(async (command) => {
  if (command === 'toggle-playback' && (await chrome.offscreen.hasDocument())) {
    await chrome.runtime.sendMessage<Internal>({ type: 'toggle' })
  }
})

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  if (reason === 'install') await chrome.runtime.openOptionsPage()
})

chrome.runtime.onMessage.addListener((message: Internal, sender, respond) => {
  const tabId = sender.tab?.id
  switch (message.type) {
    case 'get-settings':
      if (sender.url !== chrome.runtime.getURL(OFFSCREEN)) return
      void loadSettings().then(respond)
      return true
    case 'signal':
      if (tabId !== undefined) tell(tabId, message)
      return
    case 'pick-again':
      if (tabId !== undefined) void inject(tabId).then((frames) => pick(tabId, frames), console.warn)
      return
    case 'unlock':
      if (tabId === undefined) return
      void unlock(tabId, message.site).then(respond, () => respond(null))
      return true
    case 'open-settings':
      void chrome.runtime.openOptionsPage()
      return
    case 'save':
      void saveSettings(message.patch)
      return
    case 'release':
      void chrome.offscreen.closeDocument().catch(() => {})
      return
  }
})

chrome.storage.local.onChanged.addListener(async (changes) => {
  // These changes come from the engine itself.
  if (Object.keys(changes).every((key) => key === 'rate' || key === 'follow')) return
  if (await chrome.offscreen.hasDocument()) await chrome.runtime.sendMessage<Internal>({ type: 'settings-changed' })
})
