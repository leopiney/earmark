export interface Settings {
  elevenKey: string
  gatewayKey: string
  voiceId: string
  ttsModel: string
  llmModel: string
  /** Decides what the buttons and tabs on a page do. */
  decisionModel: string
  /** Have the model prepare all text for listening, not only what can't be read as it is. */
  rewriteText: boolean
  describeImages: boolean
  /** Press tabs, collapsed sections and the like, to read what they show. */
  openParts: boolean
  rate: number
  /** Scroll along, keeping the line being read at the same height. */
  follow: boolean
}

export const DEFAULTS: Settings = {
  elevenKey: '',
  gatewayKey: '',
  // Chosen from the account's own voices when the key is checked. ElevenLabs retires its
  // long-standing default voices on 2026-12-31, so no id is safe to hardcode.
  voiceId: '',
  ttsModel: 'eleven_v4_turbo',
  llmModel: 'google/gemini-helium',
  decisionModel: 'typesafe-ai/jev',
  rewriteText: true,
  describeImages: true,
  openParts: true,
  rate: 1,
  follow: true,
}

/** Service worker and options page only: other contexts have no access to storage. */
export async function loadSettings(): Promise<Settings> {
  return { ...DEFAULTS, ...(await chrome.storage.local.get<Partial<Settings>>()) }
}

export const saveSettings = (patch: Partial<Settings>) => chrome.storage.local.set(patch)

export const isReady = (s: Settings) => Boolean(s.elevenKey && s.voiceId)
