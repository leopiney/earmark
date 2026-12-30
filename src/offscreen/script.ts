import { align, type Pair, sentenceOnPage, spokenAt, wordOnPage } from '../shared/align.ts'
import type { Settings } from '../shared/settings.ts'
import { tableAloud, tableLead } from '../shared/table.ts'
import { clean, isPlain, isSpeakable, passages, sentences } from '../shared/text.ts'
import type { Block, NewItem, Piece, Span, Way } from '../shared/types.ts'
import { narrate, SKIP } from './narrator.ts'
import type { Section } from './section.ts'
import type { Take } from './take.ts'

/** A stretch of a block's spoken text that is recorded in one go. */
export interface Passage extends Span {
  text: string
  takes: Take[]
}

export interface ScriptHost {
  /** Aborted when the item leaves the queue. */
  signal: AbortSignal
  settings(): Settings
  /** Asks the page for an image it can see and we may not be able to fetch. */
  image(block: number): Promise<string | null>
  /** Something new can be recorded. */
  changed(): void
}

/** What the model needs to know about the item a script belongs to. */
export type Context = Pick<NewItem, 'page' | 'lang' | 'solo'>

/** A name that sounds right as it is: "Knowledge". */
const NAME = /^\p{L}[\p{L}\p{M}\s'’&-]*$/u

/** What is said for one block: its own words, or what the model makes of them. */
export class Script {
  readonly id: number
  /** The control that shows this. */
  readonly via: number | null
  readonly cut: boolean
  block: Block
  shown: boolean
  /** The listener has been here. */
  heard = false
  /** What pressing this does, when it's a control that opens something. */
  way: Way | null = null
  /** It has been pressed. */
  tried = false
  /** Where to begin on the page, when the start was heard before the rest was there. */
  from = 0
  /** Waits for a decision, on this or on something near it, before the model can prepare it. */
  pending = true
  readonly passages: Passage[] = []
  text = ''
  done = false
  sentences: Span[] = []
  /** The text blocks this one is prepared with. */
  section: Section | null = null
  /** Read as it is, so offsets in `text` are offsets in the text on the page. */
  private literal = false
  private started = false
  /** Words from the model that don't make a sentence yet. */
  draft = ''
  private pairs: Pair[] = []
  private pairedLength = 0
  private readonly waiters: (() => void)[] = []

  constructor(
    { id, block, via, shown, cut }: Piece,
    private readonly item: Context,
    private readonly host: ScriptHost,
  ) {
    this.id = id
    this.via = via
    this.cut = cut
    this.block = block
    this.shown = shown
  }

  /** The group of a control nobody has decided about yet. */
  get group(): number | null {
    return this.pending && this.block.kind === 'text' && this.block.control ? this.block.control.group : null
  }

  /** It's known now what a control does. A quiet one is pressed without saying its name. */
  decide(way: Way | null, quiet: boolean) {
    const { block } = this
    if (block.kind !== 'text' || !block.control) return
    const { readable } = block.control
    this.way = way
    if (way) this.block = { ...block, tag: 'tab', heading: true }
    if (way ? quiet : !readable) this.finish()
    else if (way && NAME.test(block.raw)) this.readAsIs()
  }

  /** Everything around it is known, so it can be prepared. */
  settle() {
    if (!this.pending) return
    this.pending = false
    const { block } = this
    if (block.kind !== 'text') return
    const { gatewayKey, rewriteText } = this.host.settings()
    if (!gatewayKey || !(rewriteText || block.tricky)) this.readAsIs()
  }

  /** Characters to hear, estimated until the narration exists. */
  get length() {
    if (this.done) return this.text.length
    const { block } = this
    const guess = block.kind === 'text' ? block.text.length : block.kind === 'table' ? Math.min(900, block.rows.length * 90) : 250
    return Math.max(guess, this.text.length)
  }

  /** The passage at or after a character, once it is written. `null` when there are no more. */
  async passageAt(char: number): Promise<Passage | null> {
    for (;;) {
      this.start()
      const found = this.passages.find((p) => p.end > char)
      if (found) return found
      if (this.done) return null
      await this.news()
    }
  }

  /** Where in the spoken text to start for a place on the page. */
  async placeFor(pageChar: number): Promise<number> {
    for (; !this.done; await this.news()) this.start()
    if (this.literal || !pageChar) return pageChar
    const char = spokenAt(this.paired(), pageChar)
    return this.sentences.find((s) => s.end > char)?.start ?? 0
  }

  start() {
    if (this.started || this.done) return
    if (this.pending && this.block.kind === 'text') return
    if (this.section) return this.section.start(this)
    this.started = true
    void this.write().finally(() => this.finish())
  }

  /** The listener is here. Ordinary sentences don't need the model, so don't wait for it. */
  hurry() {
    const { block } = this
    if (this.group !== null) return
    if (block.kind === 'text' && !this.done && !this.text && isPlain(block.raw, block.heading)) this.readAsIs()
  }

  readAsIs() {
    if (this.block.kind !== 'text' || this.done) return
    this.literal = !this.text
    // If the model broke off halfway, go on from the last thing it said.
    const said = this.literal ? 0 : (this.paired().at(-1)?.page.end ?? 0)
    this.draft = ''
    this.add(this.block.text.slice(said).replace(/^[\s.,;:!?)]+/, ''))
    this.finish()
  }

  /** Takes words from the model, and passes on whole sentences instead of waiting for the rest. */
  feed(words: string) {
    if (this.done) return
    this.draft += words
    this.release()
  }

  /**
   * Lets go of the sentences that are complete. Text is prepared well ahead, so unless the listener is waiting,
   * keep together what sounds best in one recording.
   */
  private release() {
    // The last sentence may still be growing. Very short ones sound better with company.
    const ready = sentences(this.draft, this.item.lang).at(-2)?.end ?? 0
    if (ready < (this.waiters.length || this.block.kind !== 'text' ? 40 : 400)) return
    this.add(clean(this.draft.slice(0, ready)).text)
    this.draft = this.draft.slice(ready)
  }

  finish() {
    if (this.done) return
    const rest = this.draft.trim()
    if (rest.replace(/\W/g, '') !== SKIP) this.add(clean(rest).text)
    this.done = true
    this.wake()
  }

  /** Where a spoken sentence, and a word in it, are on the page. */
  onPage(sentence: Span | null, word: Span | null): { sentence: Span | null; word: Span | null } {
    const { block } = this
    if (block.kind !== 'text' || block.control?.visible === false) return { sentence: null, word: null }
    if (this.literal || !sentence) return { sentence, word }
    const { text } = block
    const pairs = this.paired()
    const found = sentenceOnPage(pairs, sentence, this.text, text)
    return { sentence: found, word: found && word && wordOnPage(pairs, word, sentence, text) }
  }

  private paired() {
    if (this.block.kind === 'text' && this.pairedLength !== this.text.length) {
      this.pairs = align(this.text, this.block.text)
      this.pairedLength = this.text.length
    }
    return this.pairs
  }

  private news() {
    return new Promise<void>((resolve) => {
      this.waiters.push(resolve)
      this.release()
    })
  }

  /** Tells whoever is waiting that something about it is different now. */
  nudge() {
    if (this.waiters.length) this.wake()
  }

  private wake() {
    for (const go of this.waiters.splice(0)) go()
    this.host.changed()
  }

  private add(spoken: string) {
    if (!isSpeakable(spoken)) return
    const offset = this.text ? this.text.length + 1 : 0
    this.text = this.text ? `${this.text} ${spoken}` : spoken
    for (const { start, end } of passages(spoken, this.item.lang)) {
      this.passages.push({ text: spoken.slice(start, end), start: offset + start, end: offset + end, takes: [] })
    }
    this.sentences = sentences(this.text, this.item.lang)
    this.wake()
  }

  private async write() {
    const { block, item, host } = this
    const settings = host.settings()
    if (block.kind === 'text' || (block.kind === 'image' && !settings.describeImages && !item.solo)) return

    const lead = block.kind === 'table' ? tableLead(block) : ''
    this.add(lead)
    const before = this.passages.length
    const image = block.kind === 'image' ? (await host.image(this.id)) || block.url : null
    // Without the picture itself, the model would make one up.
    if (settings.gatewayKey && image !== '') {
      try {
        const request = { block, lead, page: item.page, lang: item.lang, solo: item.solo, image }
        for await (const words of narrate(request, settings, host.signal)) this.feed(words)
        return
      } catch (error) {
        if (host.signal.aborted) return
        console.warn('Earmark: reading without the model.', error)
      }
    }
    if (this.passages.length === before) {
      this.draft = ''
      this.add(this.fallback(block))
    }
  }

  private fallback(block: Exclude<Block, { kind: 'text' }>): string {
    switch (block.kind) {
      case 'table':
        return tableAloud(block)
      case 'image':
        return block.alt
      case 'code':
        // Raw code is unpleasant to hear, so only read it when it's all the user asked for.
        return this.item.solo ? clean(block.text).text : ''
    }
  }
}
