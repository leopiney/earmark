export class SpeechError extends Error {
  constructor(
    message: string,
    /** Worth trying again without the user changing anything. */
    readonly transient: boolean,
    /** Fixable on the settings page. */
    readonly settings = false,
  ) {
    super(message)
  }
}

/** `mp3_44100_128` is constant bitrate, so bytes convert straight to time. */
const BYTES_PER_SECOND = 128_000 / 8

/** One recording of a passage: audio that is still arriving, and when each character is spoken. */
export class Take {
  readonly audio: Uint8Array<ArrayBuffer>[] = []
  done = false
  error: SpeechError | null = null
  private bytes = 0
  private readonly times: number[] = []
  private readonly chars: number[] = []
  private pointer: number
  private readonly watchers = new Set<() => void>()

  constructor(
    readonly text: string,
    /** Where in the text this recording starts. */
    readonly from: number,
  ) {
    this.pointer = from
  }

  get seconds() {
    return this.bytes / BYTES_PER_SECOND
  }

  get isSilent() {
    return this.done && this.bytes === 0
  }

  watch(fn: () => void) {
    this.watchers.add(fn)
    return () => void this.watchers.delete(fn)
  }

  private notify() {
    for (const fn of [...this.watchers]) fn()
  }

  push(audio: Uint8Array<ArrayBuffer>, alignment: Alignment | null) {
    if (alignment) this.align(alignment)
    if (audio.length) this.audio.push(audio)
    this.bytes += audio.length
    this.notify()
  }

  finish() {
    this.done = true
    this.notify()
  }

  fail(error: SpeechError) {
    this.error = error
    this.notify()
  }

  private align({ chars, char_start_times_ms: starts }: Alignment) {
    if (!starts.length) return
    // The docs don't say whether times restart with each chunk. If they fall behind the audio
    // already received, they did.
    const elapsed = this.seconds
    const first = (starts[0] as number) / 1000
    const base = first < elapsed - 0.25 ? elapsed : 0
    chars.forEach((char, i) => {
      // The voice may add or drop characters, so look slightly ahead instead of counting.
      // Not for spaces: there's always one nearby, and an extra one would skip a word.
      const found = this.text.indexOf(char, this.pointer)
      if (!char || found < 0 || found - this.pointer > (char.trim() ? 12 : 0)) return
      this.chars.push(found)
      this.times.push(base + (starts[i] as number) / 1000)
      this.pointer = found + char.length
    })
  }

  /** The character being spoken at a time. */
  charAt(time: number): number {
    if (!this.times.length) {
      // No timing data: assume an even pace.
      const share = this.done && this.seconds ? time / this.seconds : (time * 15) / Math.max(1, this.text.length - this.from)
      return Math.min(this.text.length - 1, this.from + Math.floor(share * (this.text.length - this.from)))
    }
    let low = 0
    let high = this.times.length - 1
    while (low < high) {
      const mid = (low + high + 1) >> 1
      if ((this.times[mid] as number) <= time) low = mid
      else high = mid - 1
    }
    return this.chars[low] as number
  }

  private timeOf(char: number): number | null {
    if (char <= this.from) return 0
    const i = this.chars.findIndex((c) => c >= char)
    if (i >= 0) return this.times[i] as number
    if (!this.done) return null
    return this.chars.length ? this.seconds : (this.seconds * (char - this.from)) / (this.text.length - this.from)
  }

  /** Whether playing from here is quicker than recording again from this point. */
  covers(char: number) {
    return !this.error && char >= this.from && (this.timeOf(char) !== null || char - this.pointer < 200)
  }

  async timeFor(char: number): Promise<number> {
    for (;;) {
      if (this.error) throw this.error
      const time = this.timeOf(char)
      if (time !== null) return time
      await new Promise<void>((resolve) => {
        const stop = this.watch(() => {
          stop()
          resolve()
        })
      })
    }
  }
}

export interface Alignment {
  chars: string[]
  char_start_times_ms: number[]
  char_durations_ms: number[]
}
