import { isPlain } from '../shared/text.ts'
import { rewrite } from './narrator.ts'
import type { Context, Script, ScriptHost } from './script.ts'

const MAX_CHARS = 3000
/** From here on, a heading is a good place to begin the next section. */
const GOOD_CHARS = 1500
/** The model leaves out what only makes sense on screen. That's never a paragraph, or most of what's left. */
const TOO_MUCH_TO_LEAVE_OUT = 200

const MARKER = /(?:^|\n)\s*\[(\d+)\][ \t]*/g
const HALF_MARKER = /(?:^|\n)\s*(?:\[\d*)?$/

/**
 * Consecutive text blocks that the model prepares in one go. It needs to see them together to tell what's only
 * there to be seen, and one answer that streams is faster than many that each have to start.
 */
export class Section {
  private readonly waiting: Script[]

  private constructor(
    private readonly scripts: Script[],
    private readonly item: Context,
    private readonly host: ScriptHost,
  ) {
    this.waiting = [...scripts]
    for (const script of scripts) if (script.block.kind === 'text') script.section = this
  }

  static divide(scripts: Script[], item: Context, host: ScriptHost) {
    let part: Script[] = []
    let chars = 0
    const close = () => {
      if (part.some((s) => s.block.kind === 'text' && !s.done)) new Section(part, item, host)
      part = []
      chars = 0
    }
    for (const script of scripts) {
      const { block } = script
      if (block.kind === 'text') {
        if (chars > MAX_CHARS || (block.heading && chars > GOOD_CHARS)) close()
        chars += block.text.length
      }
      part.push(script)
    }
    close()
  }

  /** Has everything from here on prepared. What's before may never be needed, if the listener started here. */
  start(from: Script) {
    const at = this.waiting.indexOf(from)
    if (at >= 0) void this.write(this.waiting.splice(at))
  }

  private async write(batch: Script[]) {
    const texts = batch.filter((s) => s.block.kind === 'text' && !s.done)
    const { page, lang } = this.item
    const elements = batch.flatMap(({ block, done }) =>
      block.kind !== 'text' ? [null] : done ? [] : [{ tag: block.tag, text: block.raw }],
    )
    const before = this.scripts
      .slice(0, this.scripts.indexOf(batch[0] as Script))
      .flatMap(({ block }) => (block.kind === 'text' ? [block.text] : []))
      .join(' ')
      .slice(-300)

    let current = -1
    let answer = ''
    let read = 0
    const pass = (end: number) => {
      texts[current]?.feed(answer.slice(read, end))
      read = end
    }
    const next = (number: number) => {
      for (; current < number; current++) if (current >= 0) this.close(texts[current] as Script)
    }
    try {
      for await (const words of rewrite({ page, lang, before, elements }, this.host.settings(), this.host.signal)) {
        answer += words
        MARKER.lastIndex = read
        for (let found = MARKER.exec(answer); found; found = MARKER.exec(answer)) {
          pass(found.index)
          read = MARKER.lastIndex
          const number = Math.min(Number(found[1]) - 1, texts.length - 1)
          if (number > current) next(number)
          else texts[current]?.feed(' ')
        }
        const half = HALF_MARKER.exec(answer.slice(read))
        pass(half ? read + half.index : answer.length)
      }
      if (current < 0) throw new Error(`The model answered in an unknown form: ${answer.slice(0, 200)}`)
      this.close(texts[current] as Script)
      const left = texts.slice(current + 1)
      const chars = left.reduce((sum, s) => sum + s.length, 0)
      for (const script of left) chars > TOO_MUCH_TO_LEAVE_OUT ? script.readAsIs() : this.close(script)
    } catch (error) {
      if (this.host.signal.aborted) return
      console.warn('Earmark: reading the text as it is.', error)
      for (const script of texts.slice(Math.max(0, current))) script.readAsIs()
    }
  }

  private close(script: Script) {
    const { block, text, draft } = script
    if (block.kind !== 'text') return
    const isParagraph = block.text.length > TOO_MUCH_TO_LEAVE_OUT && isPlain(block.raw, block.heading)
    if (!text && !draft && isParagraph) script.readAsIs()
    else script.finish()
  }
}
