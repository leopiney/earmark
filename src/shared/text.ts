import type { Span } from './types.ts'

/** Text that remembers which source character each of its characters came from. */
export class Mapped {
  constructor(
    public text: string,
    public map: number[],
  ) {}

  static from(raw: string) {
    return new Mapped(
      raw,
      Array.from({ length: raw.length }, (_, i) => i),
    )
  }

  replace(pattern: RegExp, by: string | ((...groups: string[]) => string)) {
    let text = ''
    const map: number[] = []
    let last = 0
    for (const match of this.text.matchAll(pattern)) {
      const found = match[0]
      const next = typeof by === 'string' ? by : by(...match)
      text += this.text.slice(last, match.index) + next
      for (let i = last; i < match.index; i++) map.push(this.map[i] as number)
      // When the replacement is part of the match, keep pointing at the exact characters.
      const inside = Math.max(0, found.indexOf(next))
      for (let i = 0; i < next.length; i++) {
        map.push(this.map[match.index + Math.min(inside + i, found.length - 1)] as number)
      }
      last = match.index + found.length
    }
    for (let i = last; i < this.text.length; i++) map.push(this.map[i] as number)
    this.text = text + this.text.slice(last)
    this.map = map
    return this
  }
}

const IPA = /[ˈˌəɪʊɛɔæʃʒθðŋɑɹɾʔ]/

/**
 * Removes what a voice would trip over. Rules are language neutral: they never add words.
 * Square brackets, angle brackets and /slashes/ matter most, because Eleven v4 reads them
 * as audio tags, markup and phonetic spelling.
 */
export function clean(raw: string): Mapped {
  const out = Mapped.from(raw)
    .replace(/[\u00AD\u200B\u2060\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    // Citations: [12], [3, 4], [a], [citation needed]. Not "[T]he".
    .replace(/ ?\[(?:\d+(?:\s?[,–-]\s?\d+)*|[a-z]|(?:citation|clarification) needed|note \d+)\](?!\w)/gi, '')
    .replace(/https?:\/\/(?:www\.)?([^\s/?#)\]]+)[^\s)\]]*/g, (_, host) => host as string)
    .replace(/(?![©®™])\p{Extended_Pictographic}(?:\uFE0F|\u200D|[\u{1F3FB}-\u{1F3FF}]|\p{Extended_Pictographic})*/gu, '')
    .replace(/<\/?([a-zA-Z][^<>]*?)\/?>/g, (_, tag) => tag as string)
    .replace(/\[/g, '(')
    .replace(/\]/g, ')')
    .replace(/(?<=^|[\s("'])\/([^\s/]+(?:\/[^\s/]+)*)\/(?=$|[\s.,;:)"'])/g, (all, inner) =>
      IPA.test(inner as string) ? (all as string) : (inner as string).replaceAll('/', ' '),
    )
    .replace(/\s*[→⇒➜⟶|•·▪◦‣○●■□◆◇►▸]+\s*/g, ', ')
    .replace(/([-=_*~#])\1{2,}/g, ' ')
    .replace(/\s*[¶#]\s*$/g, '')
    .replace(/\s+/g, ' ')
    .replace(/ ([,.;:!?]+)(?=[\s"')]|$)/g, (_, mark) => mark as string)
    .replace(/,(?:\s*,)+/g, ',')
    .replace(/^[\s,;:.]+/g, '')
    .replace(/[\s,;]+$/g, '')
  // Without a full stop, headings and list items run into whatever follows them.
  if (/[\p{L}\p{N})"'”’%]$/u.test(out.text)) {
    out.text += '.'
    out.map.push(out.map.at(-1) as number)
  }
  return out
}

export const isSpeakable = (text: string) => /[\p{L}\p{N}]/u.test(text)

/** Prose that needs rewording to be spoken: formulas, code identifiers, paths, flags. */
export function isTricky(text: string) {
  const codeLike = text.match(/\w+\([^)\s]*\)|\w+_\w+|(?<!\S)--?[a-z][\w-]+|[\w.]+\/[\w.]+\/|[=<>+*^\\{}]{1,}/g)
  return (codeLike?.length ?? 0) >= 3 && (codeLike?.length ?? 0) / text.split(' ').length > 0.04
}

/**
 * Whole sentences of ordinary words, which a voice reads just as well untouched. It's what may be read without
 * waiting for the model, so when in doubt the answer is no.
 */
export function isPlain(raw: string, heading: boolean) {
  const text = raw.replace(/\p{Extended_Pictographic}|\u200D|\uFE0F|\[\d+\]/gu, '').trim()
  const complete = heading || /[.!?…]["”’')]*$/.test(text)
  const ordinary = /^["“‘'(¿¡]?\p{L}(?:[\p{L}\p{M}\p{N}\s.,;:!?'’‘"“”()¿¡…–—%&-]|[$€£](?=\d))*$/u.test(text)
  // Units (45m, not 2nd or 1990s), names of files and sites, titles in capitals, command flags.
  const odd = /\d(?!(?:s|st|nd|rd|th|D)\b)\p{L}|\p{L}[.:]\p{L}{2}|\p{Lu}{4,}\s+\p{Lu}{4,}|\s--?\p{L}/u.test(text)
  return complete && ordinary && !odd && text.length >= (heading ? 8 : 40)
}

/** Counters such as "01" are there to be seen. */
export const isCounter = (text: string) => /^0\d\.?$/.test(text)

const segmenters = new Map<string, Intl.Segmenter>()

function segmenter(lang: string, granularity: 'sentence' | 'word') {
  const key = `${lang}/${granularity}`
  let found = segmenters.get(key)
  if (!found) {
    try {
      found = new Intl.Segmenter(lang || undefined, { granularity })
    } catch {
      found = new Intl.Segmenter(undefined, { granularity }) // The page declared a malformed lang.
    }
    segmenters.set(key, found)
  }
  return found
}

const UNFINISHED = /(?:^|[\s(])(?:Mr|Mrs|Ms|Dr|Prof|Sr|Sra|Jr|St|vs|e\.g|i\.e|Fig|approx|al|\p{Lu})\.$|^\d+\.$/u

export function sentences(text: string, lang: string): Span[] {
  const out: Span[] = []
  for (const { segment, index } of segmenter(lang, 'sentence').segment(text)) {
    const end = index + segment.trimEnd().length
    if (end === index) continue
    const last = out.at(-1)
    if (last && UNFINISHED.test(text.slice(last.start, last.end))) last.end = end
    else out.push({ start: index, end })
  }
  return out
}

export function wordAt(text: string, lang: string, char: number): Span | null {
  const found = segmenter(lang, 'word').segment(text).containing(char)
  return found?.isWordLike ? { start: found.index, end: found.index + found.segment.length } : null
}

export const spanAt = (spans: Span[], char: number) => spans.find((s) => char < s.end) ?? spans.at(-1) ?? null

function splitLong(text: string, { start, end }: Span, max: number): Span[] {
  const out: Span[] = []
  while (end - start > max) {
    const window = text.slice(start, start + max)
    const clause = Math.max(...[', ', '; ', ': ', ' – ', ' — '].map((mark) => window.lastIndexOf(mark) + mark.length - 1))
    const space = window.lastIndexOf(' ')
    const cut = clause > max / 3 ? clause : space > 0 ? space : max
    out.push({ start, end: start + cut })
    start += cut
    while (text[start] === ' ') start++
  }
  out.push({ start, end })
  return out
}

/**
 * Splits a block into the passages sent to the voice, always on sentence boundaries when it
 * can. Long enough to keep a natural intonation, short enough that skipping wastes little.
 */
export function passages(text: string, lang: string, max = 450): Span[] {
  const out: Span[] = []
  for (const sentence of sentences(text, lang)) {
    for (const part of splitLong(text, sentence, max)) {
      const last = out.at(-1)
      const fits = last && (part.end - last.start <= max || part.end - part.start < 25)
      if (last && fits) last.end = part.end
      else out.push({ ...part })
    }
  }
  return out
}

/** Rough listening time at normal speed. */
export const secondsFor = (chars: number) => chars / 15
