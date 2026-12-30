import type { Settings } from '../shared/settings.ts'
import { secondsFor, spanAt, wordAt } from '../shared/text.ts'
import type { Group, NewItem, Opened, Place, PlayerState, Spoken, Status, ToPage, Way } from '../shared/types.ts'
import { decide } from './decide.ts'
import { Eleven } from './eleven.ts'
import { type Passage, Script, type ScriptHost } from './script.ts'
import { Section } from './section.ts'
import { SpeechError, Take } from './take.ts'
import { Voice } from './voice.ts'

interface Item extends Omit<NewItem, 'pieces' | 'groups'> {
  owner: Page
  host: ScriptHost
  /** In the order they're read. */
  scripts: Script[]
  /** Also those that aren't on the page any more, by number. */
  all: Map<number, Script>
  groups: Map<number, Group>
  /** What the controls of each group do. Null is for controls to leave alone. */
  ways: Map<number, Way | null>
  deciding: Promise<void> | null
  /** What is being pressed. */
  presses: Map<number, { done: Promise<void>; finish(): void }>
  pressed: number
  /** The control that was pressed last. */
  open: number | null
  /** Stops the model when the item leaves the queue. */
  gone: AbortController
}

/** A page, or a frame inside one. */
export interface Page {
  tab: number
  post(message: ToPage): void
}

const TICK_MS = 60
/** How much to record beyond the current passage: enough to never wait, little enough to not waste. */
const AHEAD_CHARS = 700
const AHEAD_TAKES = 3
/** How far ahead, and for how many separate requests, to have the model write. */
const AHEAD_WRITTEN_CHARS = 1500
const AHEAD_REQUESTS = 3

/** Enough for any page made for reading. Keeps one that never ends from being pressed forever. */
const MAX_PRESSES = 120
const PRESS_TIMEOUT_MS = 12_000

const REST_IN_BLOCK = 60
const REST_AFTER_BLOCK = 320
const REST_AFTER_HEADING = 480

/** Owns the queue: decides what plays, what is recorded ahead, and tells every page about it. */
export class Engine {
  private items: Item[] = []
  private place: Place | null = null
  private activity: Exclude<Status, 'paused'> = 'idle'
  /** A run of the play loop is in progress, even if it's paused. */
  private running = false
  private paused = false
  private current: { passage: Passage; script: Script; take: Take } | null = null
  private error: PlayerState['error'] = null
  private away = false
  private run = 0
  private lastSpoken = ''
  private opening: string | null = null
  private readonly pages = new Set<Page>()
  private readonly images = new Map<string, (data: string | null) => void>()
  private readonly eleven: Eleven
  private readonly voice: Voice
  private ticker: ReturnType<typeof setInterval> | undefined

  constructor(
    private settings: Settings,
    private readonly release: () => void,
  ) {
    this.eleven = new Eleven(() => this.settings)
    this.voice = new Voice((waiting) => {
      if (this.running) this.setActivity(waiting ? 'loading' : 'playing')
    })
    this.voice.rate = settings.rate
  }

  private get status(): Status {
    const halted = this.activity === 'idle' && this.place
    return (this.running && this.paused) || halted ? 'paused' : this.activity
  }

  // Pages

  connect(page: Page) {
    this.pages.add(page)
    page.post({ type: 'state', state: this.stateFor(page) })
  }

  /** The page navigated away or closed. What it queued goes with it. */
  disconnect(page: Page) {
    this.pages.delete(page)
    this.remove((item) => item.owner === page)
    if (!this.pages.size) this.clear()
  }

  updateSettings(next: Settings) {
    const old = this.settings
    this.settings = next
    this.voice.rate = next.rate
    if (old.voiceId !== next.voiceId || old.ttsModel !== next.ttsModel || old.elevenKey !== next.elevenKey) {
      this.eleven.close()
      for (const item of this.items) for (const script of item.scripts) for (const p of script.passages) p.takes = []
      if (this.running && !this.paused && this.place) this.jump(this.place)
      else this.halt(this.activity === 'ended' ? 'ended' : 'idle')
    }
    this.broadcast()
  }

  warm() {
    if (!this.running) this.eleven.warm()
  }

  // Queue

  add(input: NewItem, owner: Page, now: boolean) {
    const { pieces, groups, ...about } = input
    const gone = new AbortController()
    const item: Item = {
      ...about,
      owner,
      gone,
      host: {
        signal: gone.signal,
        settings: () => this.settings,
        image: (i) => this.requestImage(item, i),
        changed: () => this.recordAhead(),
      },
      scripts: [],
      all: new Map(),
      groups: new Map(),
      ways: new Map(),
      deciding: null,
      presses: new Map(),
      pressed: 0,
      open: null,
    }
    item.scripts = pieces.map((piece) => new Script(piece, item, item.host))
    for (const script of item.scripts) item.all.set(script.id, script)
    this.prepare(item, item.scripts, groups)
    const current = this.items.findIndex((i) => i.id === this.place?.item)
    if (now && current >= 0) this.items.splice(current + 1, 0, item)
    else this.items.push(item)

    if (now || !this.place || this.activity === 'error') this.jumpOnPage(startOf(item))
    else {
      this.recordAhead()
      this.broadcast()
    }
  }

  remove(match: (item: Item) => boolean) {
    const gone = this.items.filter(match)
    if (!gone.length) return
    const index = this.items.findIndex((i) => i.id === this.place?.item)
    const next = this.items.slice(Math.max(0, index)).find((i) => !gone.includes(i))
    this.items = this.items.filter((i) => !gone.includes(i))
    for (const item of gone) this.letGo(item)
    if (!this.items.length) return this.clear()
    if (gone.some((i) => i.id === this.place?.item)) {
      const play = this.running && !this.paused
      this.place = next ? startOf(next) : null
      if (this.place && play) return this.jump(this.place)
      this.halt(next ? 'idle' : 'ended')
    }
    this.broadcast()
  }

  /** Lets go of everything, unless something is queued. */
  rest() {
    if (!this.items.length) this.clear()
  }

  clear() {
    const gone = this.items
    this.items = []
    for (const item of gone) this.letGo(item)
    this.place = null
    this.halt('idle')
    this.eleven.close()
    this.broadcast()
    this.release()
  }

  private letGo(item: Item) {
    item.gone.abort()
    for (const press of [...item.presses.values()]) press.finish()
  }

  // Playback

  toggle() {
    if (this.running) {
      this.paused = !this.paused
      if (this.paused) this.voice.pause()
      else this.voice.resume()
      return this.broadcast()
    }
    const first = this.items[0]
    const from = this.place ?? (first && startOf(first))
    if (from) this.jump(from)
  }

  setFollow(follow: boolean) {
    this.settings = { ...this.settings, follow }
    this.comeBack()
  }

  /** The listener chose what to hear, so the page goes there. */
  private comeBack() {
    this.away = false
    for (const page of this.pages) page.post({ type: 'return' })
    this.broadcast()
  }

  /** The listener scrolled away from the reading, or came back to it. */
  setAway(away: boolean) {
    this.away = away
    this.broadcast()
  }

  setRate(rate: number) {
    this.settings = { ...this.settings, rate }
    this.voice.rate = rate
    this.broadcast()
  }

  jump(to: Place) {
    void this.play(to)
  }

  start(id: string) {
    const item = this.items.find((i) => i.id === id)
    if (item) this.jumpOnPage(startOf(item))
  }

  /** Starts from a place on the page, where the words may not be the ones that are spoken. */
  jumpOnPage(to: Place) {
    if (!this.scriptAt(to)) return
    void this.play(to, true)
    this.comeBack()
  }

  /** Next block, or back to the start of this one, or to the one before if it just started. */
  skip(by: 1 | -1) {
    const { place } = this
    if (!place) return by < 0 ? this.toggle() : undefined
    if (by > 0 && this.itemOf(place)?.presses.has(place.block)) {
      // What comes next isn't there yet, so only skip the name of what's opening.
      return this.jump({ ...place, char: Number.MAX_SAFE_INTEGER })
    }
    if (by < 0 && place.char > 40) return this.jumpOnPage({ ...place, char: 0 })
    let to: Place | null = place
    do to = this.neighbour(to, by)
    while (to && by < 0 && this.scriptAt(to)?.done && !this.scriptAt(to)?.passages.length)
    if (to) this.jumpOnPage(to)
    else if (by < 0) this.jumpOnPage({ ...place, char: 0 })
    else {
      this.place = null
      this.halt('ended')
      this.broadcast()
    }
  }

  provideImage(item: string, block: number, data: string | null) {
    this.images.get(`${item}/${block}`)?.(data)
  }

  private async play(from: Place, onPage = false) {
    const run = ++this.run
    const stale = () => run !== this.run
    this.voice.stop()
    this.running = true
    this.paused = false
    this.error = null
    this.current = null
    this.place = from
    this.activity = 'loading'
    this.startTicking()
    this.broadcast()

    let at: Place | null = from
    let failedAt = -1
    let entered: Script | null = null
    let opened: Promise<void> | null = null
    try {
      const target = onPage && from.char ? this.scriptAt(from) : null
      if (target) {
        target.hurry()
        if (!target.done) this.setActivity('thinking')
        at = { ...from, char: await target.placeFor(from.char) }
        if (stale()) return
      }
      while (at) {
        this.place = at
        const item = this.itemOf(at)
        const script = this.scriptAt(at)
        if (!item || !script) return
        // The rest of a text that was cut short may be a press away.
        if ((script.group !== null || (script.cut && !script.heard)) && item.deciding) {
          this.setActivity('thinking')
          const index = item.scripts.indexOf(script)
          await item.deciding
          if (stale()) return
          // Something may have been put in its place.
          const here = item.scripts[index]
          at = here && here !== script ? { item: item.id, block: here.id, char: 0 } : at
          continue
        }
        if (script !== entered) {
          entered = script
          script.heard = true
          opened = script.way && this.press(item, script)
          if (!script.way) void this.bringBack(item, script)
          if (script.from && !at.char) {
            at = { ...at, char: await script.placeFor(script.from) }
            if (stale()) return
          }
        }
        script.hurry()
        if (!script.passages.some((p) => p.end > (at as Place).char) && !script.done) this.setActivity('thinking')
        const passage = await script.passageAt(at.char)
        if (stale()) return
        if (!passage) {
          if (opened) {
            if (item.presses.has(script.id)) this.setActivity('loading')
            await opened
            if (stale()) return
            opened = null
          }
          at = this.neighbour(at, 1)
          continue
        }
        this.setActivity('loading')
        if (at.char < passage.start) at = { ...at, char: passage.start }
        this.place = at

        const offset = at.char - passage.start
        this.abandonExcept(at, passage)
        const take = this.takeFor(passage, offset, script)
        this.current = { passage, script, take }
        this.recordAhead()
        this.broadcast()
        try {
          const time = await take.timeFor(offset)
          if (stale()) return
          await this.voice.play(take, time)
        } catch (error) {
          if (stale()) return
          const here = (this.place as Place).char
          const retry = error instanceof SpeechError && error.transient && failedAt !== here
          if (!retry) throw error
          failedAt = here
          at = { ...at, char: here }
          continue
        }
        if (stale()) return
        this.current = null
        const last = passage === script.passages.at(-1) && script.done
        const heading = script.block.kind === 'text' && script.block.heading
        at = { ...at, char: passage.end }
        this.place = at
        await this.voice.rest(!last ? REST_IN_BLOCK : heading ? REST_AFTER_HEADING : REST_AFTER_BLOCK)
        if (stale()) return
      }
      this.place = null
      this.halt('ended')
    } catch (error) {
      if (stale()) return
      console.error('Earmark:', error)
      this.halt('error')
      this.error = {
        message: error instanceof Error ? error.message : String(error),
        settings: error instanceof SpeechError && error.settings,
      }
    }
    this.broadcast()
  }

  private halt(activity: Exclude<Status, 'paused'>) {
    this.run++
    this.running = false
    this.paused = false
    this.current = null
    this.voice.stop()
    clearInterval(this.ticker)
    this.activity = activity
  }

  // Opening parts of the page

  /** Finds out what the controls among these scripts do, and then has their text prepared. */
  private prepare(item: Item, scripts: Script[], groups: Group[]) {
    if (!groups.length) return this.arrange(item, scripts)
    for (const group of groups) item.groups.set(group.id, group)
    const before = item.deciding
    const deciding = Promise.all([decide(groups, this.settings, item.gone.signal), before]).then(([ways]) => {
      if (item.deciding === deciding) item.deciding = null
      if (item.gone.signal.aborted) return
      for (const [id, way] of ways) item.ways.set(id, way)
      this.arrange(item, scripts)
      this.recordAhead()
      this.broadcast()
    })
    item.deciding = deciding
  }

  private arrange(item: Item, scripts: Script[]) {
    for (const script of scripts) {
      const group = item.groups.get(script.group ?? -1)
      if (!group) continue
      const rivals = [...item.groups.values()].filter((g) => g.first === group.first && g.last === group.last)
      const way = item.ways.get(group.id) ?? null
      // The dots under a slideshow do the same as its "Next".
      const isSpare = group.numbered && rivals.some((g) => item.ways.get(g.id) === 'next')
      const isFirst = item.scripts[0] === script
      script.decide(isSpare ? null : way, group.numbered || way === 'more' || way === 'next')
      if (!script.way) this.drop(item, (s) => s.via === script.id && !s.shown)
      else {
        this.moveToPlace(item, script, group)
        if (isFirst && way !== 'more' && way !== 'next') item.title = [...group.labels, ...group.beside].join(', ')
      }
    }
    for (const script of scripts) script.settle()
    Section.divide(
      scripts.filter((s) => item.scripts.includes(s)),
      item,
      item.host,
    )
    for (const script of scripts) script.nudge()
  }

  /** Puts a control where a reader would press it, which isn't always where it is on the page. */
  private moveToPlace(item: Item, script: Script, group: Group) {
    const { scripts } = item
    const isOne = group.labels.length === 1
    let to = scripts.indexOf(script)
    if (isOne && (script.way === 'more' || script.way === 'expand')) {
      // Don't read half a text first.
      while (scripts[to - 1]?.cut && !scripts[to - 1]?.heard) to--
    } else if (script.way === 'next' || script.way === 'tabs') {
      const isInPlace = (s: Script) => s.id >= group.first && s.id <= group.last && s.via === script.via
      // Slides that are waiting beside the first one come when it's their turn.
      this.drop(item, (s) => isInPlace(s) && !s.shown && !s.way && s.group === null)
      if (script.way === 'next')
        to = Math.max(
          to,
          item.scripts.findLastIndex((s) => isInPlace(s)),
        )
    }
    const from = item.scripts.indexOf(script)
    item.scripts.splice(from, 1)
    item.scripts.splice(to, 0, script)
  }

  /** Takes scripts out of the reading, with everything they show. They may come back. */
  private drop(item: Item, match: (script: Script) => boolean) {
    const gone = new Set<number>()
    for (const script of item.all.values()) {
      if (!script.heard && (match(script) || (script.via !== null && gone.has(script.via)))) gone.add(script.id)
    }
    item.scripts = item.scripts.filter((s) => !gone.has(s.id))
  }

  /** Has the page press a control. Resolves when what it shows is in the queue. */
  private press(item: Item, script: Script): Promise<void> {
    const pressing = item.presses.get(script.id)
    if (pressing) return pressing.done
    const { way, block } = script
    // Pressing "Next" again would go one too far.
    const isOnce = way === 'more' || way === 'next'
    if (!way || (isOnce && script.tried) || item.pressed >= MAX_PRESSES) return Promise.resolve()
    script.tried = true
    item.pressed++
    item.open = script.id
    const name = block.kind === 'text' ? block.text.replace(/\.$/, '') : ''
    this.opening = way === 'more' ? 'Showing the rest…' : way === 'next' ? 'Going on…' : `Opening “${name}”…`

    const { promise: done, resolve } = Promise.withResolvers<void>()
    const finish = () => {
      clearTimeout(timer)
      item.presses.delete(script.id)
      if (!this.items.some((i) => i.presses.size)) this.opening = null
      resolve()
      this.broadcast()
    }
    const timer = setTimeout(finish, PRESS_TIMEOUT_MS)
    item.presses.set(script.id, { done, finish })
    const approved = [...item.ways].flatMap(([id, w]) => (w === 'tabs' || w === 'expand' ? id : []))
    item.owner.post({ type: 'open', item: item.id, block: script.id, way, approved })
    this.broadcast()
    return done
  }

  /** Opens the part of the page that a script is in, if another has taken its place since. */
  private async bringBack(item: Item, script: Script) {
    const opener = script.via === null ? undefined : item.all.get(script.via)
    if (script.shown || !opener || opener.id === item.open || (opener.way !== 'tabs' && opener.way !== 'expand')) return
    await this.bringBack(item, opener)
    await this.press(item, opener)
  }

  /** The listener opened something by hand while listening, so that's what they want to hear. */
  pressed(id: string, block: number) {
    if (!this.running || this.paused || this.place?.item !== id) return
    const script = this.scriptAt({ item: id, block, char: 0 })
    if (script?.way || script?.group !== null) this.jumpOnPage({ item: id, block, char: 0 })
  }

  /** The page did what was asked. */
  opened(id: string, block: number, { own, shown, replaced, groups }: Opened) {
    const item = this.items.find((i) => i.id === id)
    const opener = item?.all.get(block)
    if (!item || !opener) return
    const isShown = new Set(shown)
    for (const script of item.all.values()) script.shown = isShown.has(script.id)
    const isOwn = new Set(own.map((p) => p.id))
    this.drop(item, (s) => replaced.includes(s.id) || (s.via === block && !isOwn.has(s.id)))

    const said = new Set([...item.all.values()].flatMap((s) => (s.heard && s.block.kind === 'text' ? s.block.text : [])))
    const isNew = own.filter((p) => !item.scripts.some((s) => s.id === p.id))
    // A slideshow that starts over, or a second way to get to the same text.
    const isRepeated = isNew.every((p) => p.block.kind === 'text' && (p.block.control || said.has(p.block.text)))
    if (isNew.length && !isRepeated) {
      const added = isNew.map((piece) => item.all.get(piece.id) ?? new Script(piece, item, item.host))
      for (const script of added) item.all.set(script.id, script)
      const scripts = own.flatMap((p) => item.all.get(p.id) ?? [])
      const others = item.scripts.filter((s) => !isOwn.has(s.id))
      others.splice(others.indexOf(opener) + 1, 0, ...scripts)
      item.scripts = others
      this.goOnFrom(item, opener, added)
      const waiting = added.filter((s) => s.pending)
      this.prepare(item, waiting, groups)
    }
    item.presses.get(block)?.finish()
    this.recordAhead()
    this.broadcast()
  }

  /** When half a text was read before the rest was there, don't start over. */
  private goOnFrom({ all }: Item, opener: Script, added: Script[]) {
    if (opener.way !== 'more' && opener.way !== 'expand') return
    for (const { heard, cut, block } of all.values()) {
      if (!heard || !cut || block.kind !== 'text') continue
      const start = block.text.replace(/[\s.…]+$/, '')
      const whole = added.find((s) => s.block.kind === 'text' && s.block.text.startsWith(start))
      if (whole) whole.from = start.length
    }
  }

  // Recording

  private takeFor(passage: Passage, offset: number, script: Script): Take {
    const found = passage.takes.find((t) => t.covers(offset))
    if (found) return found
    // Start on the sentence, so the voice gets the intonation right.
    const sentence = spanAt(script.sentences, passage.start + offset)
    const from =
      sentence && sentence.start > passage.start && sentence.start <= passage.start + offset ? sentence.start - passage.start : 0
    const take = new Take(passage.text, offset - from < 200 ? from : offset)
    passage.takes = [...passage.takes.filter((t) => !t.error), take]
    this.eleven.record(take)
    return take
  }

  /** After a jump, recordings for places the listener has left aren't worth waiting for. */
  private abandonExcept(at: Place, passage: Passage) {
    const keep = new Set(passage.takes)
    for (const { passage: p } of this.upcoming(at, passage)) for (const take of p.takes) keep.add(take)
    this.eleven.abandon(keep)
    for (const item of this.items) {
      for (const script of item.scripts) {
        for (const p of script.passages) p.takes = p.takes.filter((t) => t.done || keep.has(t))
      }
    }
  }

  private recordAhead() {
    const { current, place } = this
    if (!current || !place) return
    for (const { passage, script } of this.upcoming(place, current.passage)) this.takeFor(passage, 0, script)

    const next = this.neighbour(place, 1)
    const after = next?.item === place.item ? this.scriptAt(next) : undefined
    const isLast = current.script.done && current.passage === current.script.passages.at(-1)
    // Nothing on screen goes away, so have the rest ready in time.
    const item = this.itemOf(place)
    if (item && isLast && after?.way === 'more') void this.press(item, after)

    let chars = 0
    const requests = new Set<object>()
    for (let at: Place | null = place; at && chars < AHEAD_WRITTEN_CHARS; at = this.neighbour(at, 1)) {
      const script = this.scriptAt(at)
      if (!script) return
      chars += script.length
      if (script.done || script.pending) continue
      requests.add(script.section ?? script)
      if (requests.size > AHEAD_REQUESTS) return
      script.start()
    }
  }

  /** The passages after the current one that should be recorded by now. */
  private upcoming(from: Place, passage: Passage) {
    const out: { passage: Passage; script: Script }[] = []
    let chars = 0
    let after = passage.start
    for (let at: Place | null = from; at; at = this.neighbour(at, 1), after = -1) {
      const script = this.scriptAt(at)
      if (!script) break
      for (const p of script.passages) {
        if (p.start <= after) continue
        if (chars >= AHEAD_CHARS || out.length >= AHEAD_TAKES) return out
        out.push({ passage: p, script })
        chars += p.text.length
      }
      if (!script.done) break // Order matters: don't record past something still being written.
    }
    return out
  }

  // Navigation

  private scriptAt({ item, block }: Place) {
    return this.items.find((i) => i.id === item)?.scripts.find((s) => s.id === block)
  }

  private neighbour({ item, block }: Place, by: 1 | -1): Place | null {
    const index = this.items.findIndex((i) => i.id === item)
    const here = this.items[index]
    const beside = here?.scripts[here.scripts.findIndex((s) => s.id === block) + by]
    if (beside) return { item, block: beside.id, char: 0 }
    const next = here && this.items[index + by]
    return next ? { item: next.id, block: next.scripts.at(by > 0 ? 0 : -1)?.id ?? 0, char: 0 } : null
  }

  private requestImage(item: Item, block: number): Promise<string | null> {
    const { owner } = item
    if (!this.pages.has(owner)) return Promise.resolve(null)
    const key = `${item.id}/${block}`
    return new Promise<string | null>((resolve) => {
      this.images.set(key, resolve)
      setTimeout(() => resolve(null), 4000)
      owner.post({ type: 'image', item: item.id, block })
    }).finally(() => this.images.delete(key))
  }

  // Reporting

  private startTicking() {
    clearInterval(this.ticker)
    this.lastSpoken = ''
    let ticks = 0
    this.ticker = setInterval(() => {
      const { current, place } = this
      if (!current || !place || this.status !== 'playing') return
      const char = current.passage.start + current.take.charAt(this.voice.time)
      this.place = { ...place, char }
      const { script } = current
      const sentence = spanAt(script.sentences, char)
      const lang = this.itemOf(place)?.lang ?? ''
      // On a space, move on to the next word instead of blinking.
      const word = wordAt(script.text, lang, char) ?? wordAt(script.text, lang, char + 1)
      const onPage = script.onPage(sentence, word)
      const spoken: Spoken = {
        item: place.item,
        block: place.block,
        ...onPage,
        caption: onPage.sentence || !sentence ? null : script.text.slice(sentence.start, sentence.end),
      }
      const key = JSON.stringify(spoken)
      if (key !== this.lastSpoken) {
        this.lastSpoken = key
        for (const page of this.pages) page.post({ type: 'spoken', spoken })
      }
      if (++ticks % 16 === 0) this.broadcast()
    }, TICK_MS)
  }

  private itemOf(place: Place) {
    return this.items.find((i) => i.id === place.item)
  }

  private setActivity(activity: Exclude<Status, 'paused'>) {
    if (this.activity === activity) return
    this.activity = activity
    this.broadcast()
  }

  private broadcast() {
    for (const page of this.pages) page.post({ type: 'state', state: this.stateFor(page) })
  }

  private stateFor(page: Page): PlayerState {
    const sizes = this.items.map((i) => i.scripts.map((s) => s.length))
    const total = sizes.flat().reduce((a, b) => a + b, 0)
    let read = this.activity === 'ended' ? total : 0
    const index = this.items.findIndex((i) => i.id === this.place?.item)
    if (this.place && index >= 0) {
      read = sizes
        .slice(0, index)
        .flat()
        .reduce((a, b) => a + b, 0)
      const { block, char } = this.place
      const position = this.items[index]?.scripts.findIndex((s) => s.id === block) ?? 0
      read += (sizes[index] ?? []).slice(0, position).reduce((a, b) => a + b, 0)
      read += Math.min(char, sizes[index]?.[position] ?? 0)
    }
    return {
      status: this.status,
      error: this.error,
      items: this.items.map((item, i) => ({
        id: item.id,
        title: item.title,
        mine: item.owner.tab === page.tab,
        seconds: secondsFor((sizes[i] ?? []).reduce((a, b) => a + b, 0)),
      })),
      at: this.place && { item: this.place.item, block: this.place.block },
      progress: total ? Math.min(1, read / total) : 0,
      secondsLeft: secondsFor(total - read) / this.settings.rate,
      rate: this.settings.rate,
      follow: this.settings.follow,
      away: this.away,
      opening: this.opening,
    }
  }
}

const startOf = (item: Item): Place => ({ item: item.id, block: item.scripts[0]?.id ?? 0, char: 0 })
