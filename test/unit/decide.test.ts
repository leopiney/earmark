import { afterEach, describe, expect, it, vi } from 'vitest'
import { decide } from '../../src/offscreen/decide.ts'
import { DEFAULTS } from '../../src/shared/settings.ts'
import type { Group } from '../../src/shared/types.ts'

const group = (id: number, more: Partial<Group> = {}): Group => ({
  id,
  kind: 'button',
  labels: [`Button ${id}`],
  beside: [],
  state: '',
  before: '',
  after: '',
  declared: null,
  numbered: false,
  first: 0,
  last: 0,
  ...more,
})

type Odds = Record<string, number>

/** Answers every question with these probabilities. */
function model(answer: (question: number) => Odds, status = 200) {
  const requests: { input: string; questions: { name: string }[] }[] = []
  vi.stubGlobal('fetch', async (_: string, { body }: { body: string }) => {
    const request = JSON.parse(body)
    requests.push(request)
    const answers = request.questions.map(({ name }: { name: string }, i: number) => ({
      name,
      probabilities: Object.entries(answer(i)).map(([value, probability]) => ({ value, probability })),
    }))
    return new Response(JSON.stringify({ answers }), { status })
  })
  return requests
}

const ask = async (groups: Group[], settings = {}) =>
  Object.fromEntries(await decide(groups, { ...DEFAULTS, gatewayKey: 'key', ...settings }, new AbortController().signal))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('decide', () => {
  it('presses what the model is sure about', async () => {
    model((i) => [{ tabs: 0.95, other: 0.05 }, { other: 0.9, next: 0.1 }, { variants: 1 }][i] as Odds)
    expect(await ask([group(4), group(5), group(6)])).toEqual({ 4: 'tabs', 5: null, 6: null })
  })

  it('may be unsure how something opens, but not whether it does', async () => {
    model(
      (i) =>
        [
          { expand: 0.45, more: 0.35, other: 0.2 },
          { expand: 0.6, other: 0.4 },
        ][i] as Odds,
    )
    expect(await ask([group(0), group(1)])).toEqual({ 0: 'expand', 1: null })
  })

  it('believes the model over the page', async () => {
    model(() => ({ variants: 0.9, tabs: 0.1 }))
    expect(await ask([group(0, { declared: 'tabs', labels: ['npm', 'pnpm'] })])).toEqual({ 0: null })
  })

  it('needs no model for a collapsed section', async () => {
    const requests = model(() => ({ other: 1 }))
    expect(await ask([group(0, { kind: 'collapsed section', declared: 'expand' })])).toEqual({ 0: 'expand' })
    expect(requests).toEqual([])
  })

  it('goes by what the page says when there is no answer', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const groups = [group(0, { declared: 'tabs' }), group(1)]
    const requests = model(() => ({ next: 1 }), 500)
    expect(await ask(groups)).toEqual({ 0: 'tabs', 1: null })
    expect(await ask(groups, { gatewayKey: '' })).toEqual({ 0: 'tabs', 1: null })
    expect(requests).toHaveLength(1)
  })

  it('asks about many at the same time, and keeps the answers apart', async () => {
    const requests = model((i) => ({ [i === 1 ? 'expand' : 'other']: 1 }))
    const ways = await ask(Array.from({ length: 23 }, (_, id) => group(id)))
    expect(requests.map((r) => r.questions.length)).toEqual([10, 10, 3])
    expect(requests[1]?.input).toContain('Group 2: 1 × button\nLabel: "Button 11"')
    expect(Object.keys(ways).filter((id) => ways[Number(id)])).toEqual(['1', '11', '21'])
  })

  it('asks nothing when it is turned off', async () => {
    const requests = model(() => ({ tabs: 1 }))
    expect(await ask([group(0, { declared: 'tabs' })], { openParts: false })).toEqual({ 0: null })
    expect(requests).toEqual([])
  })
})
