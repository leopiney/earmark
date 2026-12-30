import { isSpeakable, secondsFor } from '../shared/text.ts'
import type { PickMode, Signal } from '../shared/types.ts'
import { isInline, isLarge, isLargePicture, isPicture, parentOf, TABLE, tableCells, tableHasHeader, textOf } from './dom.ts'
import { isReached, siteOf } from './frames.ts'
import { h } from './ui.ts'

interface Options {
  layer: ShadowRoot
  /** One frame explains the controls for all of them. */
  showHint: boolean
  busy(): boolean
  /** Tells the pickers in the page's other frames. */
  signal(signal: Signal): void
  onPick(element: Element, mode: PickMode): void
  /** The user wants to pick inside a frame of a site that Earmark has no access to. */
  onUnlock(frame: HTMLIFrameElement, site: string): void
  onFrameLoaded(): void
  onClose(picked: boolean): void
}

/** Makes a frame click-through, or it would keep the pointer to itself. */
const LOCKED = 'data-earmark-locked'
const PICKING = 'data-earmark-picking'

const BLOCKED = [
  'pointerdown',
  'pointerup',
  'mousedown',
  'mouseup',
  'click',
  'auxclick',
  'dblclick',
  'touchstart',
  'touchend',
] as const

/** Lets the user point at a part of the page. Highlights what a click would read. Each frame has its own. */
export class Picker {
  private readonly box = h('div', { class: 'pick-box' }, h('span', { class: 'pick-label' }))
  private readonly hint = h('div', { class: 'pick-hint' })
  private hovered: Element | null = null
  /** How many levels the user has grown the selection beyond what's under the pointer. */
  private levels = 0
  private target: Element | null = null
  private point = { x: -1, y: -1 }
  /** Whether the pointer is in this frame. */
  private active = false
  private picked = false
  private readonly locked = new Set<HTMLIFrameElement>()
  private readonly unreadable = new WeakSet<HTMLIFrameElement>()
  private readonly listeners = new AbortController()

  constructor(private readonly options: Options) {
    options.layer.append(this.box)
    if (options.showHint) options.layer.append(this.hint)
    document.documentElement.setAttribute(PICKING, '')
    const on = { capture: true, signal: this.listeners.signal, passive: false }
    addEventListener('pointermove', (e) => this.move(e.clientX, e.clientY), on)
    addEventListener('scroll', () => this.active && this.move(this.point.x, this.point.y), on)
    addEventListener('keydown', (e) => this.key(e), on)
    for (const type of BLOCKED) addEventListener(type, (e) => this.block(e), on)
    document.addEventListener('load', (e) => e.target instanceof HTMLIFrameElement && options.onFrameLoaded(), on)
    this.describe()
  }

  /** Finds out which frames are out of reach. */
  update(reached: string[]) {
    this.releaseFrames()
    for (const frame of document.querySelectorAll('iframe')) {
      if (isReached(frame, reached) || !siteOf(frame) || !isLarge(frame)) continue
      this.locked.add(frame)
      frame.setAttribute(LOCKED, '')
    }
    if (this.active) this.move(this.point.x, this.point.y)
  }

  /** Access was given, but the frame turned out to show another site. */
  giveUp(frame: HTMLIFrameElement) {
    if (this.locked.has(frame)) this.unreadable.add(frame)
    this.show()
  }

  /** Does what the picker in another frame asks. */
  obey(signal: Signal) {
    switch (signal.do) {
      case 'point':
        this.active = false
        this.hovered = null
        this.levels = 0
        return this.show()
      case 'resize':
        return this.active ? this.resize(signal.by) : undefined
      case 'pick':
        return this.active ? this.pick(signal.mode) : undefined
      case 'end':
        this.picked ||= signal.picked
        return this.close()
    }
  }

  private finish() {
    this.options.signal({ do: 'end', picked: this.picked })
    this.close()
  }

  private releaseFrames() {
    for (const frame of this.locked) frame.removeAttribute(LOCKED)
    this.locked.clear()
  }

  close() {
    this.listeners.abort()
    this.releaseFrames()
    this.box.remove()
    this.hint.remove()
    document.documentElement.removeAttribute(PICKING)
    this.options.onClose(this.picked)
  }

  private isOurs = (event: Event) => event.composedPath().includes(this.options.layer.host)

  private block(event: Event) {
    if (this.isOurs(event)) return
    event.preventDefault()
    event.stopImmediatePropagation()
    // Pages can fake clicks, and reading costs the user credits.
    if (event.type !== 'click' || !event.isTrusted) return
    const { clientX, clientY, shiftKey, altKey } = event as MouseEvent
    this.move(clientX, clientY)
    this.pick(shiftKey ? 'add-more' : altKey ? 'now' : 'add')
  }

  private pick(mode: PickMode) {
    const { target } = this
    if (!target) return
    if (target instanceof HTMLIFrameElement) {
      const site = siteOf(target)
      if (site && !this.unreadable.has(target)) this.options.onUnlock(target, site)
      return
    }
    this.picked = true
    // The crosshair hides the cursors of the page, which tell what can be pressed.
    document.documentElement.removeAttribute(PICKING)
    this.options.onPick(target, mode)
    if (mode !== 'add-more') return this.finish()
    document.documentElement.setAttribute(PICKING, '')
    this.describe()
  }

  private key(event: KeyboardEvent) {
    const keys: Record<string, Signal> = {
      Escape: { do: 'end', picked: this.picked },
      Enter: { do: 'pick', mode: event.shiftKey ? 'add-more' : event.altKey ? 'now' : 'add' },
      ArrowUp: { do: 'resize', by: 1 },
      ArrowDown: { do: 'resize', by: -1 },
    }
    const signal = keys[event.key]
    if (!signal || !event.isTrusted) return
    event.preventDefault()
    event.stopImmediatePropagation()
    if (signal.do === 'end') this.finish()
    else if (this.active) this.obey(signal)
    else this.options.signal(signal)
  }

  private move(x: number, y: number) {
    this.point = { x, y }
    if (!this.active) {
      this.active = true
      this.options.signal({ do: 'point' })
    }
    let el = this.elementAt(x, y)
    if (el === this.options.layer.host) return
    while (el?.shadowRoot) {
      const inner = el.shadowRoot.elementFromPoint(x, y)
      if (!inner || inner === el) break
      el = inner
    }
    const hovered = el && (el instanceof HTMLIFrameElement ? (this.locked.has(el) ? el : null) : nearestReadable(el))
    if (hovered !== this.hovered && !(this.levels && hovered && this.target?.contains(hovered))) {
      this.hovered = hovered
      this.levels = 0
    }
    this.show()
  }

  /** Sees locked frames again, just for a moment. */
  private elementAt(x: number, y: number) {
    for (const frame of this.locked) frame.removeAttribute(LOCKED)
    const el = document.elementFromPoint(x, y)
    for (const frame of this.locked) frame.setAttribute(LOCKED, '')
    return el
  }

  private resize(by: number) {
    if (!this.hovered || this.hovered instanceof HTMLIFrameElement) return
    const before = this.target
    this.levels = Math.max(0, this.levels + by)
    this.show()
    if (by > 0 && this.target === before) this.levels--
  }

  private show() {
    let target = this.hovered
    for (let i = 0; target && i < this.levels; i++) target = larger(target) ?? target
    this.target = target
    this.box.hidden = !target
    if (!target) return
    const { left, top, width, height } = target.getBoundingClientRect()
    Object.assign(this.box.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` })
    const label = this.box.firstElementChild as HTMLElement
    label.textContent = target instanceof HTMLIFrameElement ? this.labelForFrame(target) : labelFor(target)
    label.classList.toggle('inside', top < 30)
  }

  private labelForFrame(frame: HTMLIFrameElement) {
    const site = siteOf(frame)
    return this.unreadable.has(frame) ? `Earmark can't read inside this part` : `Click to allow reading inside ${site}`
  }

  describe() {
    const busy = this.options.busy()
    this.hint.replaceChildren(
      hintPart('Click', busy ? 'add to queue' : 'read'),
      ...(busy ? [hintPart(`${altName}-click`, 'read now')] : []),
      hintPart('Shift-click', 'pick several'),
      hintPart('↑ ↓', 'resize'),
      hintPart('Esc', 'cancel'),
    )
  }
}

const altName = navigator.platform.startsWith('Mac') ? '⌥' : 'Alt'

const hintPart = (key: string, what: string) => h('span', {}, h('kbd', {}, key), ` ${what}`)

const hasContent = (el: Element) =>
  isSpeakable(el.textContent ?? '') || [...el.querySelectorAll('img, svg, canvas')].some(isLargePicture)

function nearestReadable(start: Element): Element | null {
  for (let el: Element | null = start; el; el = parentOf(el)) {
    const table: Element | null = el.closest(TABLE)
    if (table && tableCells(table)) return table
    const code = el.closest('pre')
    if (code) return code
    if (el === document.documentElement) return null
    el = el.closest('svg') ?? el
    if (isPicture(el)) {
      if (isLargePicture(el)) return el
      continue // An icon belongs to whatever it decorates.
    }
    if (!isInline(el) && hasContent(el)) return el
  }
  return null
}

/** The closest ancestor that would add something to what gets read. */
function larger(el: Element): Element | null {
  const size = textOf(el).length
  for (let up = parentOf(el); up && up !== document.documentElement; up = parentOf(up)) {
    if (textOf(up).length > size || (isPicture(el) && up.localName === 'figure')) return up
  }
  return null
}

function labelFor(el: Element): string {
  const cells = tableCells(el)
  if (cells) {
    const rows = cells.length - Number(tableHasHeader(el, cells))
    return `Table · ${rows} ${rows === 1 ? 'row' : 'rows'}`
  }
  if (isPicture(el)) return 'Image'
  if (el.localName === 'pre') return 'Code'
  return formatTime(secondsFor(textOf(el).length))
}

export const formatTime = (seconds: number) =>
  seconds < 55 ? `${Math.max(5, Math.round(seconds / 5) * 5)} sec` : `${Math.round(seconds / 60)} min`
