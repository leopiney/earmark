import { ELEVEN_HTTP, GATEWAY } from '../shared/endpoints.ts'
import { DEFAULTS, isReady, loadSettings, type Settings, saveSettings } from '../shared/settings.ts'

interface VoiceInfo {
  voice_id: string
  name: string
  category?: string
  preview_url?: string | null
  labels?: Record<string, string>
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const input = (id: keyof Settings) => $<HTMLInputElement>(id)

const voiceSelect = $<HTMLSelectElement>('voiceId')
const player = new Audio()
let voices: VoiceInfo[] = []

function report(id: string, message: string, kind: 'good' | 'bad' | '' = '') {
  const output = $(id)
  output.textContent = message
  output.className = kind
}

async function save(patch: Partial<Settings>) {
  await saveSettings(patch)
  await showReady()
}

async function showReady() {
  const settings = await loadSettings()
  if (!isReady(settings)) return
  const commands = await chrome.commands.getAll()
  const shortcut = commands.find((c) => c.name === '_execute_action')?.shortcut
  const intro = $('ready')
  intro.className = 'intro done'
  intro.replaceChildren(
    'Ready. On any page, click the Earmark button',
    ...(shortcut ? [' or press ', Object.assign(document.createElement('kbd'), { textContent: shortcut })] : []),
    ', then click what you want to hear.',
  )
}

async function checkEleven(key: string, voiceId: string) {
  $('voiceField').hidden = true
  if (!key) return report('elevenStatus', '')
  report('elevenStatus', 'Checking…')
  let response: Response
  try {
    response = await fetch(`${ELEVEN_HTTP}/v2/voices?page_size=100`, { headers: { 'xi-api-key': key } })
  } catch {
    return report('elevenStatus', "Couldn't reach ElevenLabs. Check your connection.", 'bad')
  }
  if (!response.ok) {
    const { detail } = await response.json().catch(() => ({ detail: null }))
    return report('elevenStatus', detail?.message ?? `ElevenLabs answered ${response.status}.`, 'bad')
  }
  voices = ((await response.json()) as { voices: VoiceInfo[] }).voices
  if (!voices.length) {
    return report(
      'elevenStatus',
      'The key works, but the account has no voices. Add one from the Voice Library, then reload this page.',
      'bad',
    )
  }
  // ElevenLabs is retiring its default ("premade") voices, so prefer any other.
  voices.sort((a, b) => Number(a.category === 'premade') - Number(b.category === 'premade'))
  voiceSelect.replaceChildren(
    ...voices.map((v) => new Option([v.name, v.labels?.language, v.labels?.accent].filter(Boolean).join(' · '), v.voice_id)),
  )
  const chosen = voices.find((v) => v.voice_id === voiceId) ?? (voices[0] as VoiceInfo)
  voiceSelect.value = chosen.voice_id
  $('voiceField').hidden = false
  report('elevenStatus', 'Connected', 'good')
  await save({ elevenKey: key, voiceId: chosen.voice_id })
}

async function checkGateway(key: string) {
  if (!key) {
    report('gatewayStatus', '')
    return save({ gatewayKey: '' })
  }
  report('gatewayStatus', 'Checking…')
  try {
    const response = await fetch(`${GATEWAY}/v1/credits`, { headers: { authorization: `Bearer ${key}` } })
    if (!response.ok)
      return report(
        'gatewayStatus',
        response.status === 401 ? "This key isn't valid." : `AI Gateway answered ${response.status}.`,
        'bad',
      )
  } catch {
    return report('gatewayStatus', "Couldn't reach the AI Gateway. Check your connection.", 'bad')
  }
  report('gatewayStatus', 'Connected', 'good')
  await save({ gatewayKey: key })
}

async function suggestModels() {
  const response = await fetch(`${GATEWAY}/v1/models`)
  const { data } = (await response.json()) as { data: { id: string; type: string; tags?: string[] }[] }
  $('models').replaceChildren(
    ...data.filter((m) => m.type === 'language' && m.tags?.includes('vision')).map((m) => new Option(m.id)),
  )
}

function whenChanged(field: HTMLInputElement, act: (value: string) => void) {
  let timer: ReturnType<typeof setTimeout>
  let last = field.value.trim()
  field.addEventListener('input', () => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      const value = field.value.trim()
      if (value !== last) act(value)
      last = value
    }, 350)
  })
}

async function start() {
  const settings = await loadSettings()
  for (const id of ['elevenKey', 'gatewayKey', 'ttsModel', 'llmModel', 'decisionModel'] as const) input(id).value = settings[id]
  for (const id of ['rewriteText', 'openParts', 'describeImages'] as const) {
    input(id).checked = settings[id]
    input(id).addEventListener('change', () => void save({ [id]: input(id).checked }))
  }

  whenChanged(input('elevenKey'), (key) => void checkEleven(key, voiceSelect.value))
  whenChanged(input('gatewayKey'), (key) => void checkGateway(key))
  whenChanged(input('ttsModel'), (value) => void save({ ttsModel: value || DEFAULTS.ttsModel }))
  whenChanged(input('llmModel'), (value) => void save({ llmModel: value || DEFAULTS.llmModel }))
  whenChanged(input('decisionModel'), (value) => void save({ decisionModel: value || DEFAULTS.decisionModel }))
  voiceSelect.addEventListener('change', () => void save({ voiceId: voiceSelect.value }))
  $('preview').addEventListener('click', () => {
    const url = voices.find((v) => v.voice_id === voiceSelect.value)?.preview_url
    if (!url) return report('elevenStatus', 'This voice has no sample.')
    player.src = url
    void player.play()
  })

  void showReady()
  void checkEleven(settings.elevenKey, settings.voiceId)
  void checkGateway(settings.gatewayKey)
  $('models')
    .closest('details')
    ?.addEventListener('toggle', () => void suggestModels(), { once: true })
}

void start()
