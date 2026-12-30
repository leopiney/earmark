import type { Settings } from '../shared/settings.ts'
import { type Internal, PORT, type ToEngine } from '../shared/types.ts'
import { Engine } from './engine.ts'

// Offscreen documents only have chrome.runtime, so settings come from the service worker.
const ask = <T>(message: Internal) => chrome.runtime.sendMessage<Internal, T>(message)

const fetchSettings = () => ask<Settings>({ type: 'get-settings' })

const engine = fetchSettings().then((settings) => new Engine(settings, () => void ask({ type: 'release' })))

chrome.runtime.onConnect.addListener((port) => {
  const tab = port.sender?.tab?.id
  if (port.name !== PORT || tab === undefined) return
  const page = { tab, post: (message: unknown) => port.postMessage(message) }

  void engine.then((e) => e.connect(page))
  port.onDisconnect.addListener(() => void engine.then((e) => e.disconnect(page)))
  port.onMessage.addListener((message: ToEngine) => {
    void engine.then((e) => {
      switch (message.type) {
        case 'warm':
          return e.warm()
        case 'add':
          return e.add(message.item, page, message.now)
        case 'toggle':
          return e.toggle()
        case 'jump':
          return e.jumpOnPage(message.to)
        case 'start':
          return e.start(message.item)
        case 'pressed':
          return e.pressed(message.item, message.block)
        case 'opened':
          return e.opened(message.item, message.block, message.opened)
        case 'skip':
          return e.skip(message.by)
        case 'remove':
          return e.remove((item) => item.id === message.item)
        case 'clear':
          return e.clear()
        case 'rest':
          return e.rest()
        case 'rate':
          e.setRate(message.rate)
          return void ask({ type: 'save', patch: { rate: message.rate } })
        case 'follow':
          e.setFollow(message.follow)
          return void ask({ type: 'save', patch: { follow: message.follow } })
        case 'away':
          return e.setAway(message.away)
        case 'image':
          return e.provideImage(message.item, message.block, message.data)
      }
    })
  })
})

chrome.runtime.onMessage.addListener((message: Internal) => {
  if (message.type === 'toggle') void engine.then((e) => e.toggle())
  if (message.type === 'settings-changed') void Promise.all([engine, fetchSettings()]).then(([e, s]) => e.updateSettings(s))
})

for (const [action, run] of [
  ['play', (e: Engine) => e.toggle()],
  ['pause', (e: Engine) => e.toggle()],
  ['nexttrack', (e: Engine) => e.skip(1)],
  ['previoustrack', (e: Engine) => e.skip(-1)],
] as const) {
  navigator.mediaSession.setActionHandler(action, () => void engine.then(run))
}
