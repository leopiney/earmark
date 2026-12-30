import { parentOf } from './dom.ts'

const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '])
/** Where the line being read is kept, as a part of the height of what scrolls. */
const HEIGHT = 0.35
const [HIGHEST, LOWEST] = [0.1, 0.75]
/** What counts as another line, in pixels. Words on one line can differ a little. */
const LINE = 8
/** How long the page has to be still before the listener is done scrolling. */
const STILL_MS = 500
/** Stiffness of the motion. This settles in about half a second. */
const SPRING = 11

/** Something that scrolls: a window, or a part of the page with its own scrollbar. */
interface Scroller {
  key: Element
  /** Top of what's visible of it, in the coordinates of its window. */
  top: number
  height: number
  at: number
  end: number
}

/** Scrolling that's under way. */
interface Motion {
  at: number
  speed: number
  goal: number
}

/** Scrolls along so that the line being read stays at the same height, unless the listener scrolls elsewhere. */
export class Follower {
  /** The button in the player. */
  on = true
  private height = HEIGHT
  private away = false
  private readonly motions = new Map<Element, Motion>()
  /**
   * Where everything was when we last looked. If it's elsewhere now, the listener has scrolled. Listening for the
   * wheel isn't enough: it says nothing about the scrollbar, and the page can move well after the event.
   */
  private readonly known = new Map<Element, number>()
  private frame = 0
  private touched = false
  private touchedAt = -STILL_MS
  private current: { place: Range | Element; element: Element } | null = null
  private readonly watched = new Set<Window>()
  private readonly listeners = new AbortController()

  constructor(private readonly onAway: (away: boolean) => void) {}

  destroy() {
    this.listeners.abort()
    this.stop()
  }

  forget() {
    this.current = null
  }

  /** Back to what's being read. */
  comeBack() {
    this.away = this.touched = false
    this.touchedAt = -STILL_MS
    this.known.clear()
    this.stop()
    if (this.current) this.follow(this.current.place, this.current.element)
  }

  follow(place: Range | Element, element: Element) {
    this.current = { place, element }
    const rect = place.getBoundingClientRect()
    if (!rect.height) return
    const line = place.getClientRects()[0] ?? rect
    // Something tall, like a table, is shown from its top instead of being cut off below.
    const tall = place instanceof Range ? 0 : rect.height

    const chain = [...this.scrollersUp(element)]
    const holder = holderIn(chain.map(({ scroller }) => scroller))
    if (!holder) return
    if (chain.some(({ scroller }) => this.isMoved(scroller.key))) this.touch()
    for (const { scroller } of chain) this.known.set(scroller.key, scroller.at)
    if (performance.now() - this.touchedAt < STILL_MS) return
    if (this.touched || this.away) this.settle(chain, holder, line.top)
    if (!this.on || this.away) return

    let y = line.top
    for (const { scroller, offset } of chain) {
      y += offset
      const { key, top, height, at, end } = scroller
      const seen = y - top
      const isHolder = scroller === holder
      // Around what scrolls, only make sure that it can be seen.
      if (!isHolder && seen > height * 0.08 && seen < height * 0.82) continue
      const wanted = Math.min(this.height * height, Math.max(height * 0.06, height * 0.85 - tall))
      const goal = Math.max(0, Math.min(end, at + seen - wanted))
      const heading = this.motions.get(key)?.goal ?? at
      if (Math.abs(goal - heading) >= (isHolder ? LINE : 1)) this.scroll(key, goal)
      y -= goal - at
    }
  }

  /** After the listener scrolled: a little means they want the line higher or lower, a lot that they've left. */
  private settle(chain: { scroller: Scroller; offset: number }[], holder: Scroller, lineTop: number) {
    let y = lineTop
    let visible = true
    for (const { scroller, offset } of chain) {
      y += offset
      const part = (y - scroller.top) / scroller.height
      if (part < 0 || part > 0.95) visible = false
      if (scroller === holder && visible) this.height = Math.max(HIGHEST, Math.min(LOWEST, part))
    }
    this.touched = false
    this.stop()
    if (this.away === visible) {
      this.away = !visible
      this.onAway(this.away)
    }
  }

  private isMoved(key: Element) {
    return Math.abs(key.scrollTop - (this.known.get(key) ?? key.scrollTop)) > 2
  }

  /** The listener is scrolling. */
  private touch() {
    this.stop()
    this.touched = true
    this.touchedAt = performance.now()
  }

  private stop() {
    this.motions.clear()
    cancelAnimationFrame(this.frame)
    this.frame = 0
  }

  /**
   * Not left to the browser's smooth scrolling, which ignores the wheel until it's done. With a scroll at every
   * line, that would make the page feel stuck.
   */
  private scroll(key: Element, goal: number) {
    const motion = this.motions.get(key) ?? { at: key.scrollTop, speed: 0, goal }
    motion.goal = goal
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) motion.at = goal
    this.motions.set(key, motion)
    if (!this.frame) this.frame = requestAnimationFrame((now) => this.step(now, now))
  }

  private step(before: number, now: number) {
    const seconds = Math.min(0.05, (now - before) / 1000)
    let moving = false
    for (const [key, motion] of this.motions) {
      if (this.isMoved(key)) return this.touch()
      // A critically damped spring: starts gently, never overshoots, and can change its goal halfway.
      const distance = motion.at - motion.goal
      const pull = (motion.speed + SPRING * distance) * seconds
      const fade = Math.exp(-SPRING * seconds)
      motion.at = motion.goal + (distance + pull) * fade
      motion.speed = (motion.speed - SPRING * pull) * fade
      const arrived = Math.abs(motion.at - motion.goal) < 0.5
      key.scrollTo({ top: arrived ? motion.goal : motion.at, behavior: 'instant' })
      this.known.set(key, key.scrollTop)
      if (arrived) this.motions.delete(key)
      else moving = true
    }
    this.frame = moving ? requestAnimationFrame((next) => this.step(now, next)) : 0
  }

  /**
   * Everything that scrolls around an element, from the inside out, through the frames of the same site. `offset`
   * is added to a height when going from one window to the one around it.
   */
  private *scrollersUp(start: Element): Generator<{ scroller: Scroller; offset: number }> {
    let offset = 0
    for (let from = start; ; ) {
      const { documentElement, body, scrollingElement, defaultView: view } = from.ownerDocument
      if (!view) return
      this.watch(view)
      const page = scrollingElement ?? documentElement
      for (let el: Element | null = from; el; el = parentOf(el)) {
        const end = el.scrollHeight - el.clientHeight
        // What's set on the body applies to the window, unless the root element has its own.
        const isWindow = el === page || el === documentElement || (el === body && !scrolls(documentElement))
        if (end < 2 || isWindow || !scrolls(el)) continue
        const top = el.getBoundingClientRect().top + el.clientTop
        yield { scroller: { key: el, top, height: el.clientHeight, at: el.scrollTop, end }, offset }
        offset = 0
      }
      const height = view.innerHeight
      yield { scroller: { key: page, top: 0, height, at: page.scrollTop, end: page.scrollHeight - height }, offset }
      const frame = view.frameElement
      if (!frame) return
      offset = frame.getBoundingClientRect().top + frame.clientTop
      from = frame
    }
  }

  private watch(view: Window) {
    if (this.watched.has(view)) return
    this.watched.add(view)
    for (const type of ['wheel', 'touchmove', 'keydown'] as const) {
      view.addEventListener(
        type,
        (event) => {
          if ('key' in event && !SCROLL_KEYS.has(event.key)) return
          this.touch()
        },
        { signal: this.listeners.signal, passive: true },
      )
    }
  }
}

/**
 * What keeps the line at its height: the innermost thing that really scrolls. Not a frame or panel that's taller
 * than the screen, because only a part of it is ever visible. There it's the page around it that has to move.
 */
function holderIn(scrollers: Scroller[]) {
  const scrolling = scrollers.filter(({ end }) => end > 40)
  const screen = scrollers.at(-1)?.height ?? 0
  return scrolling.find(({ height }) => height <= screen) ?? scrolling[0]
}

const scrolls = (el: Element) => /auto|scroll|overlay/.test(el.ownerDocument.defaultView?.getComputedStyle(el).overflowY ?? '')
