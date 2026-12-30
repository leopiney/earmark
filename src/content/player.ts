import type { PlayerState, Spoken, ToEngine } from '../shared/types.ts'
import { formatTime } from './picker.ts'
import { h, icon } from './ui.ts'

const RATES = [0.8, 1, 1.2, 1.5, 1.75, 2, 2.5]
const mac = navigator.platform.startsWith('Mac')
const shortcut = (key: string) => (mac ? `⌥${key}` : `Alt+${key}`)

interface Options {
  layer: ShadowRoot
  send(message: ToEngine): void
  pick(): void
  openSettings(): void
}

/** The small bar at the bottom of the page. A plain view of the engine's state. */
export class Player {
  private readonly root = h('section', { class: 'player', 'aria-label': 'Earmark player', hidden: true })
  private readonly main: HTMLButtonElement
  private readonly title = h('div', { class: 'title' })
  private readonly detail = h('div', { class: 'detail' })
  private readonly now = h('div', { class: 'now' }, this.title, this.detail)
  private readonly rate: HTMLButtonElement
  private readonly follow: HTMLButtonElement
  private readonly count = h('span')
  private readonly fill = h('div')
  private readonly error = h('div', { class: 'error', role: 'alert', hidden: true })
  private readonly queue = h('div', { class: 'queue', hidden: true })
  private state: PlayerState | null = null
  private caption: string | null = null
  private queueKey = ''

  constructor(private readonly options: Options) {
    const { send } = options
    const button = (label: string, name: Parameters<typeof icon>[0], onclick: () => void, cls = '') =>
      h('button', { type: 'button', 'aria-label': label, title: label, class: cls, click: onclick }, icon(name))
    this.main = button('Play', 'play', () => send({ type: 'toggle' }), 'main')
    this.rate = h('button', { type: 'button', class: 'rate', title: 'Speed', click: () => this.nextRate() })
    this.follow = button('Follow the text', 'follow', () => {
      const { follow = true, away = false } = this.state ?? {}
      // After scrolling away, the button leads back.
      send({ type: 'follow', follow: !follow || away })
    })
    this.root.append(
      this.queue,
      this.error,
      h(
        'div',
        { class: 'bar' },
        button('Back', 'back', () => send({ type: 'skip', by: -1 })),
        this.main,
        button('Skip this part', 'next', () => send({ type: 'skip', by: 1 })),
        this.now,
        this.follow,
        this.rate,
        button(`Add another section (${shortcut('R')})`, 'add', () => options.pick()),
        h(
          'button',
          { type: 'button', class: 'count', title: 'Queue', 'aria-label': 'Queue', click: () => this.toggleQueue() },
          icon('queue'),
          this.count,
        ),
        button('Stop and close', 'close', () => send({ type: 'clear' })),
      ),
      h('div', { class: 'track' }, this.fill),
    )
    options.layer.append(this.root)
  }

  get isEmpty() {
    return !this.state?.items.length
  }

  destroy() {
    this.root.remove()
  }

  render(state: PlayerState) {
    this.state = state
    const { status, items, at, error } = state
    this.root.hidden = !items.length
    const busy = status === 'loading' || status === 'thinking'
    const active = busy || status === 'playing'
    this.root.classList.toggle('busy', busy)
    if (this.main.dataset.active !== `${active}`) {
      this.main.dataset.active = `${active}`
      this.main.replaceChildren(icon(active ? 'pause' : 'play'))
      const label = `${active ? 'Pause' : 'Play'} (${shortcut('P')})`
      this.main.title = label
      this.main.ariaLabel = label
    }
    const following = state.follow && !state.away
    this.follow.ariaPressed = `${following}`
    this.follow.title = following ? 'Following the text. Click to stop' : state.follow ? 'Back to the text' : 'Follow the text'
    this.rate.textContent = `${state.rate}×`
    this.rate.ariaLabel = `Speed: ${state.rate}×`
    this.count.textContent = `${items.length}`
    this.fill.style.transform = `scaleX(${state.progress})`
    if (status !== 'playing' && status !== 'paused') this.caption = null

    this.error.hidden = !error
    if (error && this.error.dataset.message !== error.message) {
      this.error.dataset.message = error.message
      this.error.replaceChildren(
        h('span', {}, error.message),
        ...(error.settings ? [h('button', { type: 'button', click: () => this.options.openSettings() }, 'Settings')] : []),
      )
    }

    const doing = {
      idle: '',
      loading: 'Starting…',
      thinking: 'Preparing what to say…',
      playing: `${formatTime(state.secondsLeft)} left`,
      paused: `Paused · ${formatTime(state.secondsLeft)} left`,
      ended: 'Finished',
      error: 'Press play to try again',
    }[status]
    this.detail.textContent = (active && state.opening) || doing
    this.renderTitle(items.find((i) => i.id === at?.item)?.title ?? items.at(-1)?.title ?? '')
    this.renderQueue()
  }

  /** Narration of a table or image isn't on the page, so show the words here. */
  spoken({ caption }: Spoken) {
    if (caption === this.caption) return
    this.caption = caption
    if (this.state) this.render(this.state)
  }

  private renderTitle(title: string) {
    this.now.classList.toggle('caption', this.caption !== null)
    this.title.textContent = this.caption ?? title
    this.detail.hidden = this.caption !== null
  }

  private toggleQueue() {
    this.queue.hidden = !this.queue.hidden
  }

  private renderQueue() {
    const { items, at } = this.state as PlayerState
    const key = JSON.stringify([items.map((i) => [i.id, Math.round(i.seconds / 5)]), at?.item])
    if (key === this.queueKey) return
    this.queueKey = key
    this.queue.replaceChildren(
      ...items.map(({ id, title, mine, seconds }) => {
        const remove = h(
          'button',
          {
            type: 'button',
            'aria-label': `Remove ${title}`,
            title: 'Remove',
            click: () => this.options.send({ type: 'remove', item: id }),
          },
          icon('close'),
        )
        return h(
          'div',
          { class: id === at?.item ? 'row on' : 'row' },
          h(
            'button',
            {
              type: 'button',
              class: 'pick',
              click: () => this.options.send({ type: 'start', item: id }),
            },
            h('span', {}, title),
            h('span', { class: 'time' }, mine ? formatTime(seconds) : `other tab · ${formatTime(seconds)}`),
          ),
          remove,
        )
      }),
      h('div', { class: 'foot' }, h('button', { type: 'button', click: () => this.options.openSettings() }, 'Settings')),
    )
  }

  private nextRate() {
    const rate = this.state?.rate ?? 1
    this.options.send({ type: 'rate', rate: RATES.find((r) => r > rate) ?? (RATES[0] as number) })
  }
}
