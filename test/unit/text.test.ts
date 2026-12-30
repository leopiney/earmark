import { describe, expect, it } from 'vitest'
import { clean, isPlain, isTricky, passages, sentences, wordAt } from '../../src/shared/text.ts'

const spoken = (raw: string) => clean(raw).text

describe('clean', () => {
  it.each([
    ['The city grew.[12][3] It thrived.[citation needed]', 'The city grew. It thrived.'],
    ['Lists like this[1, 2] and that[4–6] too.', 'Lists like this and that too.'],
    ['He said "[T]he end" was near.', 'He said "(T)he end" was near.'],
    ['[laughs] Audio tags are not for pages.', '(laughs) Audio tags are not for pages.'],
    ['See https://www.example.com/a/b?c=1 for more.', 'See example.com for more.'],
    ['Launch day 🚀👩🏽‍💻 is here ✨', 'Launch day is here.'],
    ['Home › Docs • 5 min read | Updated', 'Home › Docs, 5 min read, Updated.'],
    ['Edit /usr/local/bin/ now.', 'Edit usr local bin now.'],
    ['Say /ˈwɪki/ like that, and/or not.', 'Say /ˈwɪki/ like that, and/or not.'],
    ['Use <break time="2s"/> here.', 'Use break time="2s" here.'],
    ['Installation ¶', 'Installation.'],
    ['One -------- two', 'One two.'],
    ['Styles such as ::selection in .NET apps , too', 'Styles such as ::selection in .NET apps, too.'],
    ['  spaced\n\t out ,  text  ', 'spaced out, text.'],
    ['¿Qué tal? Muy bien', '¿Qué tal? Muy bien.'],
    ['Costs 5% (net)', 'Costs 5% (net).'],
    ['© 2026 Acme™', '© 2026 Acme™'],
    ['---', ''],
  ])('%j becomes %j', (raw, expected) => expect(spoken(raw)).toBe(expected))

  it('remembers where every character came from', () => {
    const raw = '  Growth[1] was  strong 🚀 in https://www.acme.com/x and beyond'
    const { text, map } = clean(raw)
    expect(map).toHaveLength(text.length)
    for (const word of ['Growth', 'was', 'strong', 'acme.com', 'beyond']) {
      const at = text.indexOf(word)
      expect(raw.slice(map[at], (map[at + word.length - 1] as number) + 1)).toBe(word)
    }
  })
})

describe('sentences', () => {
  const split = (text: string) => sentences(text, 'en').map(({ start, end }) => text.slice(start, end))
  it('keeps abbreviations, initials and list numbers together', () => {
    expect(split('Dr. Smith met J. Doe, e.g. at noon. They spoke. 1. Install it.')).toEqual([
      'Dr. Smith met J. Doe, e.g. at noon.',
      'They spoke.',
      '1. Install it.',
    ])
  })
  it('ends a sentence after a year', () => expect(split('It opened in 1921. Then it closed.')).toHaveLength(2))
  it('survives a malformed page language', () => expect(sentences('One. Two.', 'not_a_lang')).toHaveLength(2))
})

describe('passages', () => {
  const text = Array.from({ length: 30 }, (_, i) => `Sentence number ${i} says a little something.`).join(' ')
  it('covers all the text in order, within the limit, on sentence boundaries', () => {
    const parts = passages(text, 'en', 200)
    expect(parts.length).toBeGreaterThan(5)
    expect(parts.map(({ start, end }) => text.slice(start, end)).join(' ')).toBe(text)
    for (const { start, end } of parts) {
      expect(end - start).toBeLessThanOrEqual(200)
      expect(text[end - 1]).toBe('.')
    }
  })
  it('splits a sentence that is too long, losing nothing', () => {
    const long = `${'word, '.repeat(200)}end.`
    const parts = passages(long, 'en', 200)
    expect(parts.every(({ start, end }) => end - start <= 226)).toBe(true)
    expect(parts.map(({ start, end }) => long.slice(start, end)).join(' ')).toBe(long)
  })
})

describe('isTricky', () => {
  it('sends code-heavy prose to the model', () =>
    expect(isTricky('Call user_id with --force and x = y^2 in src/lib/a')).toBe(true))
  it('leaves ordinary prose alone', () => {
    expect(
      isTricky('Revenue grew 12% to $4.5M, a well-known result (up from 2024). An iPhone and a JavaScript talk followed.'),
    ).toBe(false)
  })
})

it('finds words', () => expect(wordAt('Hello big world', 'en', 7)).toEqual({ start: 6, end: 9 }))

describe('isPlain', () => {
  const plain = (raw: string, heading = false) => isPlain(raw, heading)
  it.each([
    'Dr. Lane, who moved here in 1921, called GitHub "a small miracle" & paid $20 for it.',
    'It opened in the 1990s, on the 2nd of May; 40% of the town came – e.g. the mayor. 🚀',
    '¿Quién lo diría? La ciudad creció sin que nadie se diera cuenta.',
  ])('reads %j right away', (raw) => expect(plain(raw)).toBe(true))
  it.each([
    'Module 2 of 9',
    '1. Open the gate and walk all the way down to the river.',
    'We cut the slowest answers down to 900ms after a week of work.',
    'Map requirements → surfaces, and write down what you find there.',
    'Set the key in src/config.ts before you start the server again.',
    'Run the installer with --force when it refuses to go any further.',
    'A line without its full stop is probably not part of a paragraph',
  ])('leaves %j to the model', (raw) => expect(plain(raw)).toBe(false))
  it('takes headings without a full stop', () => {
    expect(plain('Choosing the right surface', true)).toBe(true)
    expect(plain('01 Choosing the right surface', true)).toBe(false)
  })
})
