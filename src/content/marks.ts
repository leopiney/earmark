import { sentences, spanAt } from '../shared/text.ts'
import type { Place, Spoken } from '../shared/types.ts'
import { charAt, rangeOf } from './extract.ts'
import type { Follower } from './follow.ts'
import type { Reading } from './reading.ts'

export interface Marked {
  roots: Element[]
  lang: string
  reading: Reading
}

const INTERACTIVE =
  'a, button, input, select, textarea, label, summary, video, audio, [role=button], [role=link], [contenteditable]'

/** Shows on the page what is queued and what is being read, and turns clicks into places to read from. */
export class Marks {
  private readonly items = new Map<string, Marked>()
  /** Items the engine has acknowledged. */
  private readonly known = new Set<string>()
  private readonly sentence = new Highlight()
  private readonly word = new Highlight()
  private readonly hover = new Highlight()
  private readonly listeners = new AbortController()
  private currentBlock: Element | null = null
  private frame = 0

  constructor(
    private readonly follower: Follower,
    onJump: (to: Place) => void,
    onPress: (item: string, block: number) => void,
  ) {
    this.word.priority = 2
    this.sentence.priority = 1
    CSS.highlights.set('earmark-sentence', this.sentence)
    CSS.highlights.set('earmark-word', this.word)
    CSS.highlights.set('earmark-hover', this.hover)
    const { signal } = this.listeners
    // What the page looked like before, to find out what the listener opens. Before the page itself reacts.
    document.addEventListener(
      'pointerdown',
      ({ isTrusted, target }) => {
        if (!isTrusted || !(target instanceof Element)) return
        for (const { reading } of this.items.values()) reading.touch(target)
      },
      { signal, capture: true },
    )
    document.addEventListener(
      'click',
      (event) => {
        if (!event.isTrusted || !(event.target instanceof Element)) return
        for (const [item, { reading }] of this.items) {
          const block = reading.touched(event.target)
          if (block !== null) onPress(item, block)
        }
      },
      { signal, capture: true },
    )
    document.addEventListener(
      'click',
      (event) => {
        if (!event.isTrusted || event.defaultPrevented || !getSelection()?.isCollapsed) return
        const place = this.placeAt(event)
        if (place) onJump(place)
      },
      { signal },
    )
    document.addEventListener(
      'mousemove',
      (event) => {
        cancelAnimationFrame(this.frame)
        this.frame = requestAnimationFrame(() => this.preview(event))
      },
      { signal, passive: true },
    )
  }

  destroy() {
    this.listeners.abort()
    cancelAnimationFrame(this.frame)
    for (const id of [...this.items.keys()]) this.remove(id)
    this.setBlock(null)
    for (const name of ['earmark-sentence', 'earmark-word', 'earmark-hover']) CSS.highlights.delete(name)
  }

  get(id: string) {
    return this.items.get(id)
  }

  /** Where the word being read is, if it can be seen. */
  get spot(): DOMRect | null {
    const [range] = [...this.word, ...this.sentence]
    const rect = range && 'getBoundingClientRect' in range ? (range as Range).getBoundingClientRect() : null
    return rect?.height && rect.top > 0 && rect.bottom < innerHeight ? rect : null
  }

  add(id: string, item: Marked) {
    this.items.set(id, item)
    for (const root of item.roots) root.setAttribute('data-earmark', '')
  }

  /** Forgets everything the engine no longer has. */
  keep(ids: Set<string>) {
    for (const id of ids) this.known.add(id)
    // An item it hasn't mentioned yet was only just sent.
    for (const id of [...this.items.keys()]) if (!ids.has(id) && this.known.has(id)) this.remove(id)
  }

  private remove(id: string) {
    const item = this.items.get(id)
    this.items.delete(id)
    for (const root of item?.roots ?? []) {
      if (![...this.items.values()].some((other) => other.roots.includes(root))) root.removeAttribute('data-earmark')
    }
  }

  show(spoken: Spoken | null) {
    this.sentence.clear()
    this.word.clear()
    if (!spoken) this.follower.forget()
    const found = spoken && this.items.get(spoken.item)?.reading.sources[spoken.block]
    const source = found?.shown ? found : null
    this.setBlock(source && !spoken?.sentence ? source.element : null)
    if (!spoken || !source) return
    const sentence = spoken.sentence && rangeOf(source, spoken.sentence)
    const word = spoken.word && rangeOf(source, spoken.word)
    if (sentence) this.sentence.add(sentence)
    if (word) this.word.add(word)
    this.follower.follow(word || sentence || source.element, source.element)
  }

  /** Outlines a whole table, image or code block, whose narration has no matching words on the page. */
  private setBlock(el: Element | null) {
    if (el === this.currentBlock) return
    this.currentBlock?.removeAttribute('data-earmark-now')
    el?.setAttribute('data-earmark-now', '')
    this.currentBlock = el
  }

  private placeAt({ target, clientX, clientY }: MouseEvent): Place | null {
    if (!(target instanceof Element) || target.closest(INTERACTIVE)) return null
    const caret = document.caretPositionFromPoint(clientX, clientY)
    // Later picks win when selections overlap.
    for (const [item, { reading, lang }] of [...this.items].reverse()) {
      const { sources } = reading
      const block = sources.findLastIndex(
        (s) =>
          s.shown &&
          !s.control &&
          s.element.contains(target) &&
          (s.block.kind !== 'text' || (caret && charAt(s, caret.offsetNode, caret.offset) !== null)),
      )
      const source = sources[block]
      if (!source) continue
      if (source.block.kind !== 'text' || !caret) return { item, block, char: 0 }
      const char = charAt(source, caret.offsetNode, caret.offset) ?? 0
      return { item, block, char: spanAt(sentences(source.block.text, lang), char)?.start ?? 0 }
    }
    return null
  }

  /** Underlines the sentence a click would start from. */
  private preview(event: MouseEvent) {
    this.hover.clear()
    const place = this.placeAt(event)
    if (!place) return
    const item = this.items.get(place.item)
    const source = item?.reading.sources[place.block]
    if (!item || source?.block.kind !== 'text') return
    const span = spanAt(sentences(source.block.text, item.lang), place.char)
    const range = span && rangeOf(source, span)
    if (range) this.hover.add(range)
  }
}
