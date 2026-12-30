import { afterEach, describe, expect, it, vi } from 'vitest'
import { Script, type ScriptHost } from '../../src/offscreen/script.ts'
import { Section } from '../../src/offscreen/section.ts'
import { DEFAULTS } from '../../src/shared/settings.ts'
import { clean, isTricky } from '../../src/shared/text.ts'
import type { Block } from '../../src/shared/types.ts'

const PARAGRAPH =
  'This is a paragraph of ordinary prose that nobody would want to miss, because it is long. It goes on for a while, sentence after sentence. By the time it ends, the listener knows something they did not know before it began.'

const text = (raw: string, heading = false): Block => ({
  kind: 'text',
  text: clean(raw).text,
  raw,
  tag: heading ? 'h2' : 'p',
  heading,
  tricky: isTricky(raw),
})

/** Answers with these pieces, one network chunk each. */
function model(pieces: string[], finish = 'stop') {
  const prompts: string[] = []
  vi.stubGlobal('fetch', async (_: string, { body }: { body: string }) => {
    prompts.push(JSON.parse(body).messages[1].content)
    const events = [
      ...pieces.map((content) => ({ choices: [{ delta: { content } }] })),
      { choices: [{ delta: {}, finish_reason: finish }] },
    ]
    return new Response([...events.map((e) => `data: ${JSON.stringify(e)}\n\n`), 'data: [DONE]\n\n'].join(''))
  })
  return prompts
}

function item(blocks: Block[], settings = {}) {
  const input = { lang: 'en', page: 'A page', solo: false }
  const host: ScriptHost = {
    signal: new AbortController().signal,
    settings: () => ({ ...DEFAULTS, gatewayKey: 'key', ...settings }),
    image: async () => null,
    changed: () => {},
  }
  const scripts = blocks.map((block, id) => new Script({ id, block, via: null, shown: true, cut: false }, input, host))
  for (const script of scripts) script.settle()
  Section.divide(scripts, input, host)
  return scripts
}

async function read(scripts: Script[], from = 0) {
  scripts[from]?.start()
  for (const script of scripts.slice(from)) while (!script.done) await new Promise((r) => setTimeout(r))
  return scripts.map((s) => s.text)
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Section', () => {
  const blocks = [text('01'), text('Discover → decide', true), text('1. Map needs'), text('Mark as complete')]

  it('gives every element its own words, wherever the answer is cut', async () => {
    const answer = '[2] Discover, then decide.\n[3] Map needs [all of them].'
    const expected = ['', 'Discover, then decide.', 'Map needs (all of them).', '']
    for (const size of [1, 2, 3, 5, 100]) {
      const prompts = model(answer.match(new RegExp(`[^]{1,${size}}`, 'g')) as string[])
      expect(await read(item(blocks))).toEqual(expected)
      expect(prompts).toHaveLength(1)
      expect(prompts[0]).toContain('[1] <p>01</p>\n[2] <h2>Discover → decide</h2>\n[3] <p>1. Map needs</p>')
    }
  })

  it("doesn't let the model leave out a paragraph", async () => {
    model(['[1] A title.\n[3] The end is near now.'])
    expect(await read(item([text('A → title', true), text(PARAGRAPH), text('The end → near')]))).toEqual([
      'A title.',
      PARAGRAPH,
      'The end is near now.',
    ])
    model(['[1] A title.'])
    expect(await read(item([text('A → title', true), text('It stops → here'), text(PARAGRAPH)]))).toEqual([
      'A title.',
      'It stops, here.',
      PARAGRAPH,
    ])
  })

  it('reads the rest as it is when the model breaks off', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    model(['[1] The first sentence is about the harbour of the town. The second'], 'length')
    const raw = 'The first sentence is about the harbour of the town. The second is about 10km of river. The third ends it.'
    expect(await read(item([text(raw), text('Last → words')]))).toEqual([raw, 'Last, words.'])
  })

  it('reads the text as it is when the answer makes no sense', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    model(['Sure! Here is your text.'])
    expect(await read(item(blocks))).toEqual(['01.', 'Discover, decide.', '1. Map needs.', 'Mark as complete.'])
  })

  it('begins where the listener does, and mentions what came before', async () => {
    const prompts = model(['[1] Map needs.'])
    const scripts = item(blocks)
    await read(scripts, 2)
    expect(prompts[0]).toContain("don't repeat it: 01. Discover, decide.\n\n[1] <p>1. Map needs</p>")
    expect(scripts[0]?.done).toBe(false)
  })

  it('splits long texts at a heading', async () => {
    const long = Array.from({ length: 10 }, () => text(PARAGRAPH))
    const scripts = item([...long, text('Next', true), ...long])
    expect(new Set(scripts.map((s) => s.section)).size).toBe(2)
    expect(scripts[10]?.section).toBe(scripts[11]?.section)
    expect(scripts[9]?.section).not.toBe(scripts[10]?.section)
  })

  it('leaves text alone when turned off, except what no voice can read', async () => {
    const prompts = model(['[1] Call the get user function, with the flag dry run, in source, lib.'])
    const code = text('Call get_user(id) with --dry-run in src/lib/ and a_b = c')
    const scripts = item([text('1. Map needs'), code], { rewriteText: false })
    expect(scripts[0]).toMatchObject({ done: true, text: '1. Map needs.' })
    expect((await read(scripts, 1))[1]).toMatch(/^Call the get user function/)
    expect(prompts).toHaveLength(1)
  })
})
