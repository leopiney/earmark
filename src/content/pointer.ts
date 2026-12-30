import type { Way } from '../shared/types.ts'
import type { Control } from './controls.ts'
import { h } from './ui.ts'

/** About as long as the page takes to scroll to what's pressed. */
const GLIDE_MS = 520
const LINGER_MS = 1100

const ARROW = 'M5 3l14 8.2-6.3 1.4-3.4 5.6z'

/** Shows what Earmark presses, so that nothing on the page seems to happen by itself. */
export class Pointer {
  private readonly ring = h('div', { class: 'press-ring' })
  private readonly note = h('span', { class: 'press-note' })
  private readonly hand = h('div', { class: 'press-hand' }, arrow(), this.note)
  private frame = 0
  private fading: ReturnType<typeof setTimeout> | undefined

  constructor(private readonly layer: ShadowRoot) {}

  destroy() {
    cancelAnimationFrame(this.frame)
    clearTimeout(this.fading)
    this.ring.remove()
    this.hand.remove()
  }

  /** Moves to a control. Resolves when it's time to press. */
  async glide(control: Control, way: Way, from: DOMRect | null) {
    // In a tab in the background nothing would move, and there's nobody to see it.
    if (document.hidden) return
    clearTimeout(this.fading)
    cancelAnimationFrame(this.frame)
    this.note.textContent = noteFor(control, way)
    const start = from ? { x: from.right, y: from.bottom } : { x: innerWidth / 2, y: innerHeight - 90 }
    this.ring.className = 'press-ring'
    this.hand.className = 'press-hand'
    this.layer.append(this.ring, this.hand)

    const target = placeOf(control)
    const follow = (part: number) => {
      const { left, top, width, height } = target.getBoundingClientRect()
      Object.assign(this.ring.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` })
      const [x, y] = [left + Math.min(width * 0.6, width - 6), top + height * 0.6]
      this.hand.style.transform = `translate(${start.x + (x - start.x) * part}px, ${start.y + (y - start.y) * part}px)`
      this.note.classList.toggle('left', x > innerWidth - 220)
    }
    const duration = matchMedia('(prefers-reduced-motion: reduce)').matches ? 1 : GLIDE_MS
    const began = performance.now()
    await new Promise<void>((resolve) => {
      const step = (now: number) => {
        const t = Math.min(1, Math.max(0, now - began) / duration)
        follow(1 - (1 - t) ** 3)
        // Stays on the control afterwards, because the page may still be scrolling.
        this.frame = requestAnimationFrame(step)
        if (t === 1) resolve()
      }
      this.frame = requestAnimationFrame(step)
      setTimeout(resolve, duration + 400) // The tab may go to the background halfway.
    })
    this.ring.classList.add('pressed')
    this.hand.classList.add('pressed')
    this.fading = setTimeout(() => {
      this.ring.classList.add('gone')
      this.hand.classList.add('gone')
      this.fading = setTimeout(() => this.destroy(), 300)
    }, LINGER_MS)
  }
}

function noteFor({ label, option }: Control, way: Way) {
  if (way === 'more') return 'Showing the rest'
  if (way === 'next') return 'Going on'
  return `${option === null ? 'Opening' : 'Choosing'} “${label.length > 40 ? `${label.slice(0, 38).trim()}…` : label}”`
}

/** Radio buttons are often invisible, with only their label to see. */
export const placeOf = ({ element: el }: Control): Element => (el instanceof HTMLInputElement && el.labels?.[0]) || el

function arrow() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('class', 'press-arrow')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  path.setAttribute('d', ARROW)
  svg.append(path)
  return svg
}
