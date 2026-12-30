import { describe, expect, it } from 'vitest'
import { align, sentenceOnPage, spokenAt, wordOnPage } from '../../src/shared/align.ts'

const find = (text: string, part: string) => ({ start: text.indexOf(part), end: text.indexOf(part) + part.length })

describe('align', () => {
  const page = '2. Estimate the budget, at $20 for each seat → before you promise anything (see §4).'
  const spoken = 'Then, estimate the budget, at twenty dollars for each seat, before you promise anything. See section four.'
  const pairs = align(spoken, page)
  const [first, second] = [find(spoken, spoken.slice(0, spoken.indexOf('anything.') + 9)), find(spoken, 'See section four.')]
  const word = (said: string) => {
    const span = wordOnPage(pairs, find(spoken, said), first, page)
    return span && page.slice(span.start, span.end)
  }

  it('finds a reworded sentence on the page', () => {
    const { start, end } = sentenceOnPage(pairs, first, spoken, page) ?? { start: 0, end: 0 }
    expect(page.slice(start, end)).toBe('Estimate the budget, at $20 for each seat → before you promise anything')
  })
  it('finds words, and what reworded ones stand for', () => {
    expect(word('budget')).toBe('budget')
    expect(word('twenty')).toBe('$20')
    expect(word('dollars')).toBe('$20')
    expect(word('seat')).toBe('seat')
  })
  it('starts speaking where the page was clicked', () => {
    expect(spoken.slice(spokenAt(pairs, page.indexOf('each')))).toMatch(/^each seat/)
    expect(spoken.slice(spokenAt(pairs, page.indexOf('20')))).toMatch(/^for each/)
  })
  it("gives up on a sentence that isn't there", () => {
    const other = 'Nobody wrote this down anywhere.'
    expect(sentenceOnPage(align(other, page), find(other, other), other, page)).toBeNull()
    expect(sentenceOnPage(pairs, second, spoken, page)).toBeNull()
  })
  it('keeps accents, apostrophes and repeated words apart', () => {
    const was = "The café’s the place. The café isn't the river, the river is."
    const now = "The cafe's the place. The café is not the river; the river is."
    const found = align(now, was)
    const start = (t: string, at: { start: number; end: number }) => t.slice(at.start, at.end).normalize('NFKD').slice(0, 3)
    for (const pair of found) expect(start(now, pair.spoken)).toBe(start(was, pair.page))
    expect(found.at(-1)?.page).toEqual({ start: was.length - 3, end: was.length - 1 })
    expect(found.length).toBeGreaterThanOrEqual(10)
  })
  it('recognises an abbreviation that is spelled out', () => {
    const was = 'Map requirements → surfaces (API, Bedrock, Vertex)'
    const now = 'Map requirements to surfaces, such as the A P I, Bedrock, or Vertex.'
    const found = align(now, was)
    const sentence = sentenceOnPage(found, find(now, now), now, was)
    expect(was.slice(sentence?.start, sentence?.end)).toBe('Map requirements → surfaces (API, Bedrock, Vertex)')
    for (const letter of ['A P', 'P I', 'I,']) {
      const at = now.indexOf(letter)
      expect(wordOnPage(found, { start: at, end: at + 1 }, find(now, now), was)).toEqual(find(was, 'API'))
    }
    expect(align('Plan A, by John F Kennedy', 'Plan A, by John F Kennedy')).toHaveLength(6)
  })
  it('handles a very long text quickly', () => {
    const long = Array.from({ length: 1500 }, (_, i) => `word${i % 97}`).join(' ')
    const start = performance.now()
    expect(align(`${long} end`, `start ${long}`).length).toBeGreaterThan(1300)
    expect(performance.now() - start).toBeLessThan(400)
  })
})
