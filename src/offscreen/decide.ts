import { GATEWAY } from '../shared/endpoints.ts'
import type { Settings } from '../shared/settings.ts'
import type { Group, Way } from '../shared/types.ts'

/** Pressing the wrong thing is worse than leaving something closed. */
const SURE = 0.7
const PER_REQUEST = 10
const TIMEOUT_MS = 2500

const WAYS: Record<Way, string> = {
  tabs: 'Shows a different part of the content in the same place, one at a time. The parts say different things, so a reader wants all of them.',
  expand:
    'Opens hidden text that belongs to it: a question and its answer, a collapsed section, a card to flip, a marker on a diagram.',
  more: 'Shows the rest of a text or list that was cut short.',
  next: 'Goes forward to the next slide, card, step or part inside this page.',
}
const CHOICES = [
  ...Object.entries(WAYS).map(([value, description]) => ({ value, description })),
  {
    value: 'variants',
    description:
      'Shows the same thing in another version: programming language, package manager, operating system, price period. A reader needs only one.',
  },
  // On its own, because "Next lesson" sounds so much like the next part.
  {
    value: 'leave',
    description:
      'Leaves this page for another one: the next lesson, chapter, module, unit, article, video or page of results. Or finishes a lesson or course.',
  },
  {
    value: 'other',
    description:
      'Anything else: answers a quiz, submits, saves, marks as done, goes back, copies, shares, buys, plays media, signs in, sorts, filters, changes a preference or language, opens a menu, or goes to another page or place.',
  },
]

interface Answer {
  name: string
  probabilities?: { value: string; probability: number }[]
}

const quote = (text: string) => `"${text}"`

function describe({ kind, labels, beside, state, before, after }: Group, index: number) {
  return [
    `Group ${index + 1}: ${labels.length} × ${kind}${state && `, ${state}`}`,
    `${labels.length > 1 ? 'Labels' : 'Label'}: ${labels.map(quote).join(', ')}`,
    ...(beside.length ? [`Beside it: ${beside.map(quote).join(', ')}`] : []),
    `Text before: ${before ? quote(before) : 'none'}`,
    `Text after: ${after ? quote(after) : 'none'}`,
  ].join('\n')
}

/**
 * Finds out what the controls on a page do for a reader. Null means: don't press. A decision model answers with
 * probabilities instead of text, which takes a fraction of a second and next to no tokens.
 */
export async function decide(groups: Group[], settings: Settings, outer: AbortSignal): Promise<Map<number, Way | null>> {
  if (!settings.openParts) return new Map(groups.map((g) => [g.id, null]))
  // Without the model, only what says itself that it opens something.
  const ways = new Map(groups.map((g) => [g.id, g.declared]))
  // A collapsed section is one by definition.
  const unclear = groups.filter((g) => g.kind !== 'collapsed section')
  if (!settings.gatewayKey) return ways

  const signal = AbortSignal.any([outer, AbortSignal.timeout(TIMEOUT_MS)])
  const batches = Array.from({ length: Math.ceil(unclear.length / PER_REQUEST) }, (_, i) =>
    unclear.slice(i * PER_REQUEST, (i + 1) * PER_REQUEST),
  )
  await Promise.all(
    batches.map(async (batch) => {
      try {
        for (const [i, answer] of (await ask(batch, settings, signal)).entries()) {
          const id = (batch[i] as Group).id
          const odds = (answer.probabilities ?? []).filter((p) => p.value in WAYS).sort((a, b) => b.probability - a.probability)
          const sum = odds.reduce((total, p) => total + p.probability, 0)
          ways.set(id, sum >= SURE ? (odds[0]?.value as Way) : null)
        }
      } catch (error) {
        if (!outer.aborted) console.warn('Earmark: deciding without the model.', error)
      }
    }),
  )
  return ways
}

async function ask(batch: Group[], settings: Settings, signal: AbortSignal): Promise<Answer[]> {
  const response = await fetch(`${GATEWAY}/v1/decisions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${settings.gatewayKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: settings.decisionModel,
      input: `Someone listens to a web page being read aloud. These are groups of controls on the page.\n\n${batch.map(describe).join('\n\n')}`,
      questions: batch.map((group, i) => ({
        type: 'choice',
        name: `group${i + 1}`,
        instructions: `What does using ${group.labels.length > 1 ? 'the controls of ' : ''}group ${i + 1} do?`,
        choices: CHOICES,
      })),
    }),
    signal,
  })
  if (!response.ok) throw new Error(`AI Gateway answered ${response.status}: ${await response.text()}`)
  const { answers } = (await response.json()) as { answers: Answer[] }
  if (answers?.length !== batch.length) throw new Error('The model left questions open.')
  return answers
}
