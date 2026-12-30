import { ELEVEN_WS } from '../shared/endpoints.ts'
import type { Settings } from '../shared/settings.ts'
import { type Alignment, SpeechError, type Take } from './take.ts'

type ServerMessage = {
  context_id?: string
  audio?: string
  alignment?: Alignment | null
  is_final?: boolean
  error?: string
  message?: string
}

/** The server allows 5 contexts per connection. One stays free for the next jump. */
const MAX_OPEN = 4
/** The server drops a context after 20 silent seconds. */
const KEEP_ALIVE_MS = 12_000
const MAX_WARM_MS = 90_000

/**
 * ElevenLabs' multi-context dialogue socket, the only way to stream Eleven v4 Turbo.
 * Each take gets its own context, so passages can be recorded ahead and abandoned freely.
 */
export class Eleven {
  private socket: WebSocket | null = null
  private authenticated = false
  private lastError: SpeechError | null = null
  /** Contexts the server is working on. `null` once nobody wants the audio any more. */
  private open = new Map<string, Take | null>()
  private waiting: { take: Take; text: string }[] = []
  private warmContext: string | null = null
  private warmTimer: ReturnType<typeof setInterval> | undefined
  private ids = 0

  constructor(private readonly settings: () => Settings) {}

  /** Connects and registers the voice ahead of time, so the next take only has to send text. */
  warm() {
    if (this.warmContext && this.isLive()) return
    const id = this.openContext()
    this.warmContext = id
    const started = Date.now()
    clearInterval(this.warmTimer)
    this.warmTimer = setInterval(() => {
      if (Date.now() - started > MAX_WARM_MS) this.cool()
      else this.send({ context_id: id, keep_alive: true })
    }, KEEP_ALIVE_MS)
  }

  private cool() {
    clearInterval(this.warmTimer)
    if (this.warmContext && this.isLive()) this.send({ context_id: this.warmContext, close_context: true })
    this.warmContext = null
  }

  record(take: Take) {
    this.waiting.push({ take, text: take.text.slice(take.from) })
    this.next()
  }

  /** Drops everything except the given takes, which stay useful after a jump. */
  abandon(except: Set<Take>) {
    this.waiting = this.waiting.filter(({ take }) => except.has(take))
    for (const [id, take] of this.open) if (take && !except.has(take)) this.open.set(id, null)
    // Abandoned contexts still hold their slots until they finish. Don't wait for them.
    const busy = [...this.open].filter(([id]) => id !== this.warmContext)
    if (busy.length >= MAX_OPEN && busy.every(([, take]) => !take)) this.close()
  }

  close() {
    clearInterval(this.warmTimer)
    this.warmContext = null
    this.open.clear()
    const socket = this.socket
    this.socket = null
    socket?.close()
  }

  private next() {
    while (this.waiting.length) {
      const busy = this.open.size - (this.warmContext ? 1 : 0)
      if (this.isLive() && busy >= MAX_OPEN) return
      const { take, text } = this.waiting.shift() as (typeof this.waiting)[number]
      const id = this.isLive() && this.warmContext ? this.warmContext : this.openContext()
      if (id === this.warmContext) {
        this.warmContext = null
        clearInterval(this.warmTimer)
      }
      this.open.set(id, take)
      this.send({ context_id: id, inputs: [{ text, voice_id: this.settings().voiceId }] })
      this.send({ context_id: id, close_context: true })
    }
  }

  private isLive() {
    return this.socket !== null && this.socket.readyState <= WebSocket.OPEN
  }

  private openContext() {
    if (!this.isLive()) this.connect()
    const { voiceId, elevenKey } = this.settings()
    const id = `c${++this.ids}`
    this.open.set(id, null)
    this.send({
      context_id: id,
      voices: [voiceId],
      ...(this.authenticated ? {} : { xi_api_key: elevenKey }),
    })
    this.authenticated = true
    return id
  }

  private send(message: object) {
    const socket = this.socket
    if (!socket) return
    const data = JSON.stringify(message)
    if (socket.readyState === WebSocket.OPEN) socket.send(data)
    else if (socket.readyState === WebSocket.CONNECTING) socket.addEventListener('open', () => socket.send(data), { once: true })
  }

  private connect() {
    const query = new URLSearchParams({
      model_id: this.settings().ttsModel,
      output_format: 'mp3_44100_128',
      sync_alignment: 'true',
    })
    const socket = new WebSocket(`${ELEVEN_WS}/v1/text-to-dialogue/multi-stream-input?${query}`)
    this.socket = socket
    this.authenticated = false
    this.lastError = null
    this.open.clear()
    this.warmContext = null
    socket.onmessage = (event) => {
      if (socket === this.socket) this.receive(JSON.parse(event.data as string))
    }
    socket.onclose = () => {
      if (socket !== this.socket) return
      this.socket = null
      clearInterval(this.warmTimer)
      this.warmContext = null
      const error = this.lastError ?? new SpeechError('Lost the connection to ElevenLabs.', true)
      const takes = [...this.open.values()]
      this.open.clear()
      for (const take of takes) take?.fail(error)
      if (this.waiting.length) this.next()
    }
  }

  private receive(message: ServerMessage) {
    if (message.error) {
      this.lastError = explain(message)
      return // The server closes the connection next, which fails the open takes.
    }
    const id = message.context_id
    if (!id) return
    const take = this.open.get(id)
    if (take && (message.audio || message.alignment)) {
      take.push(message.audio ? Uint8Array.fromBase64(message.audio) : new Uint8Array(), message.alignment ?? null)
    }
    if (message.is_final) {
      this.open.delete(id)
      if (id === this.warmContext) this.warmContext = null
      take?.finish()
      this.next()
    }
  }
}

function explain({ error = '', message = '' }: ServerMessage) {
  const text = message || error
  if (/api_key|auth|permission/i.test(error)) return new SpeechError(`ElevenLabs rejected the API key. ${text}`, false, true)
  if (/voice/i.test(error)) return new SpeechError(`This voice isn't available. ${text}`, false, true)
  if (/quota|credit|payment/i.test(error)) return new SpeechError(`ElevenLabs: ${text}`, false)
  return new SpeechError(`ElevenLabs: ${text}`, true)
}
