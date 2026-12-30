// Stands in for ElevenLabs, the AI Gateway and a website. Follows the documented dialogue
// protocol strictly, so misuse fails here instead of on a real account. Everything it hears is
// logged per API key, which lets tests share one server.
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { WebSocketServer } from 'ws'

const PORT = 8787
const CHARS_PER_SECOND = 45 // Three times a normal voice, to keep tests short.
const FIRST_AUDIO_MS = 120
const logs = new Map()
const logFor = (key) => {
  if (!logs.has(key)) logs.set(key, { spoken: [], errors: [], connections: 0, prompts: [], decisions: [] })
  return logs.get(key)
}

/** A silent but valid 128 kbps, 44.1 kHz MP3 frame. */
const FRAME = Buffer.alloc(417)
FRAME.set([0xff, 0xfb, 0x90, 0x00])
const FRAME_MS = 26.122

const json = (res, status, body) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const VOICES = [
  { voice_id: 'old', name: 'Rachel', category: 'premade' },
  { voice_id: 'voice-1', name: 'Nora', category: 'professional', labels: { accent: 'american' } },
]

/** Prepares text the way the model is asked to, by a few fixed rules. */
function rewritten(prompt) {
  return [...prompt.matchAll(/^\[(\d+)\] <(\w+)>(.*)<\/\2>$/gm)]
    .filter(([, , , text]) => !/min read|^Mark as/.test(text))
    .map(([, number, , text]) => {
      const words = text
        .replace(/^\d+\. /, '')
        .replace('$20', 'twenty dollars')
        .replace('→', 'to')
        .replace('E = mc^2', 'E equals m c squared')
      return `[${number}] ${/[.!?]$/.test(words) ? words : `${words}.`}`
    })
    .join('\n')
}

function narration(messages) {
  const content = messages.at(-1).content
  const text = typeof content === 'string' ? content : content[0].text
  if (/^\[1\] </m.test(text)) return rewritten(text)
  if (text.includes('Narrate this table'))
    return 'The Pro plan costs twenty dollars and includes five seats. The Team plan costs eighty dollars and includes twenty seats.'
  if (text.includes('Describe this image'))
    return text.includes('Decorative') ? 'SKIP' : 'The chart shows sales doubling between January and June.'
  return 'This code adds two numbers together and returns the result.'
}

/** Decides by a few words what the decision model would. */
function decision(description) {
  const labels = /^Labels?: (.*)$/m.exec(description)[1]
  if (/\bNext\b(?!-)|Continue/.test(labels)) return 'next'
  if (/Read more|Show more|Show all/.test(labels)) return 'more'
  if (/npm|Python/.test(labels)) return 'variants'
  if (/refund|flip|Phase|Hallucination/.test(labels)) return 'expand'
  if (/Knowledge|Overview|Requirements|Benefits|Discovery|slide \d/.test(labels)) return 'tabs'
  return 'other'
}

async function body(req) {
  let data = ''
  for await (const chunk of req) data += chunk
  return JSON.parse(data)
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`)
  if (req.method === 'OPTIONS')
    return res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }).end()
  if (url.pathname === '/private.svg') {
    // Can be shown, but not read by scripts: no CORS headers.
    res.setHeader('content-type', 'image/svg+xml')
    return res.end(
      '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="120"><rect width="300" height="120" fill="teal"/></svg>',
    )
  }
  res.setHeader('access-control-allow-origin', '*')
  const bearer = req.headers.authorization?.replace('Bearer ', '')

  if (url.pathname === '/log') return json(res, 200, logFor(url.searchParams.get('key')))
  if (url.pathname === '/article' || url.pathname === '/other') {
    res.setHeader('content-type', 'text/html')
    // As strict as real sites get, to prove nothing we inject depends on the page's permission.
    res.setHeader('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data: http://localhost:8787")
    return res.end(await readFile(new URL('article.html', import.meta.url)))
  }
  if (url.pathname === '/never') return // A frame that keeps loading.
  if (/^\/(course|tall|lesson|guide|parts)$/.test(url.pathname)) {
    res.setHeader('content-type', 'text/html')
    return res.end(await readFile(new URL(`.${url.pathname}.html`, import.meta.url)))
  }
  if (url.pathname === '/eleven/v2/voices') {
    if (req.headers['xi-api-key'].startsWith('bad')) {
      return json(res, 401, { detail: { status: 'invalid_api_key', message: 'Invalid API key' } })
    }
    return json(res, 200, { voices: VOICES, has_more: false, total_count: 2 })
  }
  if (url.pathname === '/gateway/v1/credits') return json(res, bearer.startsWith('bad') ? 401 : 200, {})
  if (url.pathname === '/gateway/v1/models') return json(res, 200, { data: [] })
  if (url.pathname === '/gateway/v1/decisions') {
    const request = await body(req)
    logFor(bearer).decisions.push(request)
    if (bearer.startsWith('broken')) return json(res, 500, { error: { message: 'down' } })
    await sleep(200)
    const groups = request.input.split(/\n\n(?=Group \d)/).slice(1)
    return json(res, 200, {
      model: request.model,
      answers: groups.map((group, i) => ({
        type: 'choice',
        name: `group${i + 1}`,
        choice: decision(group),
        probabilities: [
          { value: decision(group), probability: 0.9 },
          { value: 'other', probability: 0.1 },
        ],
      })),
    })
  }
  if (url.pathname === '/gateway/v1/chat/completions') {
    const request = await body(req)
    logFor(bearer).prompts.push(request)
    if (bearer.startsWith('broken')) return json(res, 500, { error: { message: 'down' } })
    await sleep(900)
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const word of narration(request.messages).split(/(?<= )/)) {
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: word } }] })}\n\n`)
      await sleep(15)
    }
    return res.end('data: [DONE]\n\n')
  }
  json(res, 404, {})
})

const sockets = new WebSocketServer({ server })
sockets.on('connection', (ws, req) => {
  const { searchParams, pathname } = new URL(req.url, 'http://x')
  const contexts = new Map()
  let log = null
  const send = (message) => ws.readyState === 1 && ws.send(JSON.stringify(message))
  const refuse = (error, message, code = 1008) => {
    log?.errors.push(error)
    send({ error, message, code })
    ws.close(code)
  }
  if (!pathname.endsWith('/text-to-dialogue/multi-stream-input')) return refuse('not_found', pathname)
  if (!searchParams.get('model_id')?.startsWith('eleven_v4')) return refuse('invalid_model', 'Wrong model')

  const speak = async (id, context) => {
    const { text } = context
    log.spoken.push(text)
    const lengthMs = (text.length / CHARS_PER_SECOND) * 1000
    await sleep(FIRST_AUDIO_MS)
    const chunkMs = 400
    for (let at = 0; at < lengthMs; at += chunkMs) {
      const frames = Math.ceil(Math.min(chunkMs, lengthMs - at) / FRAME_MS)
      const msPerChar = 1000 / CHARS_PER_SECOND
      const chars = [...text].map((c, i) => [c, i * msPerChar]).filter(([, t]) => t >= at && t < at + chunkMs)
      send({
        context_id: id,
        audio: Buffer.concat(Array(frames).fill(FRAME)).toString('base64'),
        alignment: {
          chars: chars.map(([c]) => c),
          char_start_times_ms: chars.map(([, t]) => Math.round(t - at)),
          char_durations_ms: chars.map(() => Math.round(msPerChar)),
        },
      })
      await sleep(chunkMs / 12)
    }
    send({ context_id: id, is_final: true })
    clearTimeout(context.idle)
    contexts.delete(id)
  }

  ws.on('message', (data) => {
    const message = JSON.parse(data)
    const { context_id: id } = message
    if (!log) {
      if (!message.xi_api_key) return refuse('authentication_required', 'Missing key')
      log = logFor(message.xi_api_key)
      log.connections++
      if (message.xi_api_key.startsWith('bad')) return refuse('invalid_api_key', 'Invalid API key')
    } else if (message.xi_api_key) return refuse('protocol', 'Credentials sent twice')
    if (!id) return refuse('missing_context_id', 'context_id is required')

    let context = contexts.get(id)
    if (!context) {
      if (message.voices?.length !== 1) return refuse('voices_required', 'Exactly one voice')
      if (contexts.size >= 5) return refuse('context_limit', 'Too many contexts')
      context = { text: '', closing: false, voice: message.voices[0] }
      contexts.set(id, context)
    } else if (message.voices) return refuse('protocol', 'Voices sent twice')
    if (context.closing) return refuse('context_closing', 'Context is closing')

    clearTimeout(context.idle)
    context.idle = setTimeout(() => {
      if (context.closing) return
      contexts.delete(id)
      send({ context_id: id, is_final: true })
    }, 20_000)

    for (const input of message.inputs ?? []) {
      if (input.voice_id !== context.voice) return refuse('unregistered_voice', input.voice_id)
      context.text += input.text
    }
    if (message.close_context) {
      context.closing = true
      if (context.text) speak(id, context)
      else {
        contexts.delete(id)
        send({ context_id: id, is_final: true })
      }
    }
  })
})

server.listen(PORT, '127.0.0.1')
