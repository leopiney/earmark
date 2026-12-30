import { describe, expect, it } from 'vitest'
import { type Alignment, SpeechError, Take } from '../../src/offscreen/take.ts'

const SECOND = 16_000
const TEXT = 'Hello there, world.'

/** 100 ms per character. */
const align = (chars: string, startMs: number): Alignment => ({
  chars: [...chars],
  char_start_times_ms: [...chars].map((_, i) => startMs + i * 100),
  char_durations_ms: [...chars].map(() => 100),
})

describe('Take timing', () => {
  it.each([
    ['restart with each chunk', 0],
    ['count from the beginning', 1000],
  ])('follows the text when times %s', (_, secondStart) => {
    const take = new Take(TEXT, 0)
    take.push(new Uint8Array(SECOND), align(TEXT.slice(0, 10), 0))
    take.push(new Uint8Array(SECOND), align(TEXT.slice(10), secondStart))
    expect(take.charAt(0.35)).toBe(3)
    expect(take.charAt(1.35)).toBe(13)
  })

  it('stays in step when the voice adds or drops characters', () => {
    const take = new Take(TEXT, 0)
    take.push(new Uint8Array(2 * SECOND), align(' Hello  there world.', 0))
    expect(TEXT[take.charAt(1.45)]).toBe('w')
  })

  it('starts partway through the text', () => {
    const take = new Take(TEXT, 6)
    take.push(new Uint8Array(SECOND), align(TEXT.slice(6), 0))
    expect(take.charAt(0)).toBe(6)
    expect(take.covers(0)).toBe(false)
    expect(take.covers(8)).toBe(true)
  })

  it('assumes an even pace without timing data', async () => {
    const take = new Take(TEXT, 0)
    take.push(new Uint8Array(2 * SECOND), null)
    take.finish()
    expect(take.charAt(1)).toBe(Math.floor(TEXT.length / 2))
    expect(await take.timeFor(10)).toBeCloseTo((2 * 10) / TEXT.length)
  })

  it('waits for audio that is still on its way', async () => {
    const take = new Take(TEXT, 0)
    const time = take.timeFor(5)
    take.push(new Uint8Array(SECOND), align(TEXT, 0))
    expect(await time).toBeCloseTo(0.5)
  })

  it('reports a failure to whoever is waiting', async () => {
    const take = new Take(TEXT, 0)
    const time = take.timeFor(5)
    take.fail(new SpeechError('nope', false))
    await expect(time).rejects.toThrow('nope')
  })
})
