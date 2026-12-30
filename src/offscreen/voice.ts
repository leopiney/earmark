import type { Take } from './take.ts'

/** Plays one take at a time, starting as soon as its first bytes arrive. */
export class Voice {
  private audio: HTMLAudioElement | null = null
  private stopCurrent: (() => void) | null = null
  private resumers: (() => void)[] = []
  private paused = false
  private speed = 1

  constructor(private readonly onBuffering: (waiting: boolean) => void) {}

  get time() {
    return this.audio?.currentTime ?? 0
  }

  set rate(rate: number) {
    this.speed = rate
    if (this.audio) this.audio.playbackRate = rate
  }

  pause() {
    this.paused = true
    this.audio?.pause()
  }

  resume() {
    this.paused = false
    void this.audio?.play().catch(() => {})
    for (const go of this.resumers.splice(0)) go()
  }

  stop() {
    this.stopCurrent?.()
    this.resumers = []
    this.paused = false
  }

  /** Resolves when the take has been played to the end, or when it is stopped. */
  play(take: Take, from: number): Promise<void> {
    this.stopCurrent?.()
    const source = new MediaSource()
    const url = URL.createObjectURL(source)
    const audio = new Audio(url)
    audio.preservesPitch = true
    audio.defaultPlaybackRate = this.speed
    audio.playbackRate = this.speed
    this.audio = audio

    return new Promise<void>((resolve, reject) => {
      let buffer: SourceBuffer | null = null
      let appended = 0
      const settle = (error?: Error) => {
        unwatch()
        if (this.audio === audio) this.audio = null
        this.stopCurrent = null
        audio.onended = audio.onerror = audio.onwaiting = audio.onplaying = null
        audio.pause()
        audio.removeAttribute('src')
        URL.revokeObjectURL(url)
        if (error) reject(error)
        else resolve()
      }
      const pump = () => {
        if (take.isSilent) return settle()
        if (!buffer || buffer.updating || source.readyState !== 'open') return
        const chunk = take.audio[appended]
        if (chunk) {
          appended++
          buffer.appendBuffer(chunk)
        } else if (take.done) {
          source.endOfStream()
        } else if (take.error) {
          // Play what did arrive before reporting the failure.
          const end = buffer.buffered.length ? buffer.buffered.end(buffer.buffered.length - 1) : 0
          if (audio.currentTime >= end - 0.15) settle(take.error)
        }
      }
      const unwatch = take.watch(pump)
      this.stopCurrent = () => settle()
      source.addEventListener(
        'sourceopen',
        () => {
          buffer = source.addSourceBuffer('audio/mpeg')
          buffer.addEventListener('updateend', pump)
          pump()
        },
        { once: true },
      )
      audio.onended = () => settle()
      audio.onerror = () => settle(new Error(audio.error?.message || 'The audio could not be played.'))
      audio.onplaying = () => this.onBuffering(false)
      audio.onwaiting = () => {
        this.onBuffering(true)
        pump()
      }
      if (from > 0) audio.currentTime = from
      if (!this.paused) void audio.play().catch(() => {})
    })
  }

  /** A pause between passages. Waits longer if the listener has paused. */
  async rest(ms: number) {
    await new Promise((resolve) => setTimeout(resolve, ms / this.speed))
    if (this.paused) await new Promise<void>((resolve) => this.resumers.push(resolve))
  }
}
