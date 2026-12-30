import type { Span } from './types.ts'

/** A word that is both spoken and on the page, and where it is in each. */
export interface Pair {
  spoken: Span
  page: Span
}

interface Word extends Span {
  key: string
}

/** A word, or an abbreviation that's spelled out: "A P I" is one word, the same as "API". */
const WORD = /(?<![\p{L}\p{N}])\p{Lu}(?:[ .]\p{Lu})+(?![\p{L}\p{N}])|[\p{L}\p{M}\p{N}]+(?:['’][\p{L}\p{M}]+)*/gu
/** Beyond this, comparing every word with every other gets slow. No paragraph is that long. */
const MAX_COMPARISONS = 4_000_000

const wordsOf = (text: string): Word[] =>
  [...text.matchAll(WORD)].map((m) => ({
    key: m[0]
      .normalize('NFKD')
      .replace(/[\p{M} .]/gu, '')
      .replaceAll('’', "'")
      .toLowerCase(),
    start: m.index,
    end: m.index + m[0].length,
  }))

/**
 * Pairs the words of a rewritten text with the words on the page, in order: their longest common subsequence.
 * This is what lets the page follow along although the model never says where its words came from.
 */
export function align(spokenText: string, pageText: string): Pair[] {
  const a = wordsOf(spokenText)
  const b = wordsOf(pageText)
  const pairs: Pair[] = []
  const pair = (i: number, j: number) => {
    const [spoken, page] = [a[i] as Word, b[j] as Word]
    pairs.push({ spoken: { start: spoken.start, end: spoken.end }, page: { start: page.start, end: page.end } })
  }

  // Most of a text is left as it was, so there is usually little to compare.
  let from = 0
  while (from < a.length && from < b.length && a[from]?.key === b[from]?.key) pair(from, from++)
  let tail = 0
  while (tail < a.length - from && tail < b.length - from && a.at(-1 - tail)?.key === b.at(-1 - tail)?.key) tail++

  const rows = a.length - from - tail
  const columns = b.length - from - tail
  if (rows * columns <= MAX_COMPARISONS) {
    const width = columns + 1
    const best = new Uint16Array((rows + 1) * width)
    const at = (i: number, j: number) => best[i * width + j] as number
    const same = (i: number, j: number) => a[from + i]?.key === b[from + j]?.key
    for (let i = rows - 1; i >= 0; i--) {
      for (let j = columns - 1; j >= 0; j--) {
        best[i * width + j] = same(i, j) ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1))
      }
    }
    for (let i = 0, j = 0; i < rows && j < columns; ) {
      if (same(i, j)) pair(from + i++, from + j++)
      else if (at(i + 1, j) >= at(i, j + 1)) i++
      else j++
    }
  }
  for (let k = tail; k > 0; k--) pair(a.length - k, b.length - k)
  return pairs
}

/** Where a spoken sentence is on the page, or null when too little of it is there. */
export function sentenceOnPage(pairs: Pair[], { start, end }: Span, spokenText: string, pageText: string): Span | null {
  const inside = pairs.filter((p) => p.spoken.start >= start && p.spoken.end <= end)
  const [first] = inside
  const last = inside.at(-1)
  if (!first || !last || inside.length < wordsOf(spokenText.slice(start, end)).length * 0.4) return null
  const mark = /^[.!?…"”’)]+/.exec(pageText.slice(last.page.end))?.[0].length ?? 0
  return { start: first.page.start, end: last.page.end + mark }
}

/** Where a spoken word is on the page. "Twenty dollars" is found at "$20", between the words around it. */
export function wordOnPage(pairs: Pair[], { start, end }: Span, sentence: Span, pageText: string): Span | null {
  let before: Pair | undefined
  let after: Pair | undefined
  for (const pair of pairs) {
    if (pair.spoken.start < end && pair.spoken.end > start) return pair.page
    if (pair.spoken.end <= start) before = pair
    else {
      after = pair
      break
    }
  }
  const from = before?.page.end ?? 0
  const between = pageText.slice(from, after?.page.start ?? pageText.length)
  const written = /[^\s.,;:!?()"'“”‘’–—-](?:.*[^\s.,;:!?()"'“”‘’–—-])?/su.exec(between)
  if (written && written[0].length <= 40) return { start: from + written.index, end: from + written.index + written[0].length }
  // Added by the model: stay on the last word instead of blinking.
  return before && before.spoken.start >= sentence.start ? before.page : null
}

/** The place in the spoken text that says what's at a place on the page. */
export const spokenAt = (pairs: Pair[], pageChar: number) =>
  (pairs.find((p) => p.page.end > pageChar) ?? pairs.at(-1))?.spoken.start ?? 0
