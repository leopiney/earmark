import {
  type FrameStatus,
  type Internal,
  type NewItem,
  type PickMode,
  PORT,
  type ToEngine,
  type ToPage,
} from '../shared/types.ts'
import { imageData } from './extract.ts'
import { Follower } from './follow.ts'
import { framePath } from './frames.ts'
import { Marks } from './marks.ts'
import { Picker } from './picker.ts'
import { Player } from './player.ts'
import { Pointer, placeOf } from './pointer.ts'
import { type Placed, Reading } from './reading.ts'
import styles from './ui.css'

declare global {
  // Survives repeated injection into the same page.
  var earmark: Session | undefined
}

const isTop = window === window.parent

// Not crypto.randomUUID, which doesn't exist on plain http pages.
const newId = () => crypto.getRandomValues(new Uint32Array(3)).join('-')

const tell = <T>(message: Internal) => chrome.runtime.sendMessage<Internal, T>(message)

/**
 * Everything Earmark has in one frame of a page. The player is only in the top one. The queue itself lives in
 * the engine.
 */
class Session {
  private readonly id = newId()
  private readonly host = document.createElement('earmark-layer')
  private readonly layer = this.host.attachShadow({ mode: 'open' })
  private port: chrome.runtime.Port | null = null
  private marks: Marks | null = null
  private follower: Follower | null = null
  private player: Player | null = null
  private picker: Picker | null = null
  private pointer: Pointer | null = null
  private playing = false
  /** Presses one thing at a time. */
  private pressing: Promise<void> = Promise.resolve()

  constructor() {
    const sheet = new CSSStyleSheet() // Not blocked by the page's content security policy.
    sheet.replaceSync(styles)
    this.layer.adoptedStyleSheets = [sheet]
    chrome.runtime.onMessage.addListener((message: Internal) => {
      if (message.type === 'pick') this.pick(message.reached)
      if (message.type === 'read-selection') this.readSelection(message.frame)
      if (message.type === 'signal' && message.from !== this.id) this.picker?.obey(message.signal)
    })
  }

  /** False once the extension has been reloaded or updated under us. */
  get isAlive() {
    return Boolean(chrome.runtime?.id)
  }

  status(): FrameStatus {
    return {
      id: this.id,
      path: framePath(),
      picking: this.picker !== null,
      hasSelection: Boolean(selectedRange()),
      hasFocus: document.hasFocus() && !(document.activeElement instanceof HTMLIFrameElement),
    }
  }

  destroy() {
    this.picker?.close()
    this.reset()
  }

  private readSelection(frame: string) {
    if (isTop) this.connect()
    const range = frame === this.id && selectedRange()
    if (!range) return
    getSelection()?.removeAllRanges() // Otherwise it hides the highlight of what's being read.
    this.add(range, 'add')
  }

  private pick(reached: string[]) {
    if (isTop) {
      this.connect()
      this.send({ type: 'warm' })
    }
    document.documentElement.append(this.host)
    this.picker ??= new Picker({
      layer: this.layer,
      showHint: isTop,
      busy: () => this.playing,
      signal: (signal) => this.isAlive && void tell({ type: 'signal', from: this.id, signal }),
      onPick: (element, mode) => this.add(element, mode),
      onUnlock: (frame, site) => void this.unlock(frame, site),
      onFrameLoaded: () => this.isAlive && void tell({ type: 'pick-again' }),
      onClose: (picked) => {
        this.picker = null
        if (!picked) this.send({ type: 'rest' })
        if (!this.port) this.host.remove()
      },
    })
    this.picker.update(reached)
  }

  private async unlock(frame: HTMLIFrameElement, site: string) {
    const reached = await tell<string[] | null>({ type: 'unlock', site })
    if (!reached) return
    this.picker?.update(reached)
    this.picker?.giveUp(frame)
  }

  private add(target: Element | Range, mode: PickMode) {
    const reading = new Reading(target)
    const { pieces, groups } = reading.begin()
    const [first] = reading.sources
    if (!first) return
    this.connect()
    const root = target instanceof Range ? first.element : target
    const lang = root.closest('[lang]')?.getAttribute('lang') || navigator.language
    const item: NewItem = {
      id: newId(),
      title: titleOf(reading.sources).replace(/\.$/, ''),
      lang,
      page: document.title || location.hostname,
      solo: pieces.length === 1,
      pieces,
      groups,
    }
    this.marks?.add(item.id, { roots: target instanceof Range ? [root] : reading.outlined, lang, reading })
    this.send({ type: 'add', item, now: mode === 'now' })
    this.playing = true
  }

  /** Presses something on the page, in plain sight, and reports what it shows. */
  private async open({ item, block, way, approved }: Extract<ToPage, { type: 'open' }>) {
    const reading = this.marks?.get(item)?.reading
    if (!reading) return
    const opened = await reading.open(block, way, approved, async (control) => {
      const from = this.marks?.spot ?? null
      const place = placeOf(control)
      this.follower?.follow(place, place)
      this.pointer ??= new Pointer(this.layer)
      await this.pointer.glide(control, way, from)
    })
    this.send({ type: 'opened', item, block, opened })
  }

  private send(message: ToEngine) {
    this.port?.postMessage(message)
  }

  private connect() {
    if (this.port) return
    document.documentElement.append(this.host)
    this.follower = new Follower((away) => this.send({ type: 'away', away }))
    this.marks = new Marks(
      this.follower,
      (to) => this.send({ type: 'jump', to }),
      (item, block) => this.send({ type: 'pressed', item, block }),
    )
    if (isTop) {
      this.player = new Player({
        layer: this.layer,
        send: (message) => this.send(message),
        pick: () => void tell({ type: 'pick-again' }),
        openSettings: () => void tell({ type: 'open-settings' }),
      })
    }
    const port = chrome.runtime.connect({ name: PORT })
    this.port = port
    port.onMessage.addListener((message: ToPage) => this.receive(message))
    port.onDisconnect.addListener(() => {
      if (this.port === port) this.reset()
    })
  }

  private reset() {
    this.port?.disconnect()
    this.port = null
    this.playing = false
    this.marks?.destroy()
    this.follower?.destroy()
    this.player?.destroy()
    this.pointer?.destroy()
    this.pointer = null
    this.marks = this.follower = this.player = null
    if (!this.picker) this.host.remove()
  }

  private receive(message: ToPage) {
    switch (message.type) {
      case 'state': {
        const { status, items } = message.state
        const playing = items.length > 0 && status !== 'ended'
        if (playing !== this.playing) {
          this.playing = playing
          this.picker?.describe()
        }
        if (this.follower) this.follower.on = message.state.follow
        this.player?.render(message.state)
        this.marks?.keep(new Set(items.map((i) => i.id)))
        if (status === 'ended' || status === 'error' || status === 'loading') this.marks?.show(null)
        return
      }
      case 'spoken':
        this.marks?.show(message.spoken)
        this.player?.spoken(message.spoken)
        return
      case 'return':
        this.follower?.comeBack()
        return
      case 'open':
        this.pressing = this.pressing.then(() => this.open(message)).catch((error) => console.warn('Earmark:', error))
        return
      case 'image': {
        const { item, block } = message
        const element = this.marks?.get(item)?.reading.sources[block]?.element
        void Promise.resolve(element ? imageData(element) : null).then((data) => this.send({ type: 'image', item, block, data }))
      }
    }
  }
}

function selectedRange() {
  const selection = getSelection()
  return selection && !selection.isCollapsed && selection.toString().trim().length > 1
    ? selection.getRangeAt(0).cloneRange()
    : null
}

function titleOf(sources: Placed[]): string {
  const blocks = sources.filter((s) => s.shown && !s.control).map((s) => s.block)
  // Sections often open with a label such as "Lesson 2 of 9".
  const heading = blocks.slice(0, 3).find((b) => b.kind === 'text' && b.heading)
  const text = heading ?? blocks.find((b) => b.kind === 'text')
  if (text?.kind === 'text') return text.text.slice(0, 90)
  const [block] = blocks
  if (block?.kind === 'table') return block.caption || `Table: ${(block.rows[0] ?? []).filter(Boolean).join(', ')}`.slice(0, 90)
  if (block?.kind === 'image') return block.caption || block.alt || 'Image'
  return block ? 'Code' : sources.flatMap((s) => s.control?.label ?? []).join(', ')
}

if (!globalThis.earmark?.isAlive) {
  globalThis.earmark?.destroy()
  globalThis.earmark = new Session()
}
