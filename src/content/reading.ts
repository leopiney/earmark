import type { Block, Group, Opened, Piece, Way } from '../shared/types.ts'
import {
  arrange,
  type Control,
  declaredWay,
  findControls,
  isOpen,
  isUsable,
  kindOf,
  press,
  type Scope,
  scopeOf,
} from './controls.ts'
import { around, containsDeep, isAside, isHidden, parentOf } from './dom.ts'
import { extract, type Source } from './extract.ts'

/** A source the engine knows by its number, which is its index in the reading. */
export interface Placed extends Source {
  id: number
  via: number | null
}

/** Beyond this many different buttons, it's a control panel and not something to read. */
const MAX_GROUPS = 40
/** Up to this many, neighbours may do different things: "Previous" and "Next". */
const FEW = 4
/** A button that now says more than this didn't just turn into "Show less". It's a card that was flipped. */
const LONG_LABEL = 24

const CHECK_MS = 50
/** How long the page has to stay as it is before we believe it's done. */
const STILL_MS = 100
/** How long to wait for the first sign of a change: when nothing at all happens, and when something does. */
const NOTHING_MS = 250
const SOMETHING_MS = 900
const LONGEST_MS = 4000

const MOVES =
  /^(?:transform|translate|rotate|(?:max-|min-)?(?:height|width|block-size|inline-size)|left|top|right|margin.*|grid-template-.*)$/

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** What a block says, to recognise it when the page has built it anew. */
function wordsOf(block: Block): string {
  switch (block.kind) {
    case 'text':
      return block.text
    case 'table':
      return JSON.stringify(block.rows)
    case 'code':
      return block.text
    case 'image':
      return `${block.url} ${block.alt} ${block.caption}`
  }
}

/**
 * The sources in one list whose words the other list doesn't have. Of many that say the same, like "Show more", the
 * ones that didn't change are told by their element.
 */
function without(list: Source[], other: Source[]) {
  const left = new Set(other)
  const byElement = Map.groupBy(other, (s) => s.element)
  const changed = list.filter((source) => {
    const same = byElement.get(source.element)?.find((s) => left.has(s) && wordsOf(s.block) === wordsOf(source.block))
    return !same || !left.delete(same)
  })
  const counts = new Map<string, number>()
  for (const { block } of left) counts.set(wordsOf(block), (counts.get(wordsOf(block)) ?? 0) + 1)
  return changed.filter(({ block }) => {
    const count = counts.get(wordsOf(block)) ?? 0
    counts.set(wordsOf(block), count - 1)
    return count <= 0
  })
}

/**
 * The part of the page that was picked, and everything in it that opens. The engine decides what to press and when.
 * What that shows is found by comparing the page before and after, so it doesn't matter how the page was made.
 */
export class Reading {
  readonly sources: Placed[] = []
  readonly scope: Scope
  private readonly range: Range | null
  /** By element, so that a button is still the same button after the page has changed. */
  private controls: Control[] = []
  private readonly groups = new Map<Control, number>()
  private groupCount = 0
  /** Where the parts of a set of tabs show up. */
  private readonly regions = new Map<Control[], Element>()
  /** A control the listener is pressing, and the page before that. */
  private byHand: { control: Control; before: Source[]; at: number } | null = null

  constructor(target: Element | Range) {
    this.range = target instanceof Range ? target : null
    this.scope = target instanceof Range ? { root: document.body, ignored: new Set() } : scopeOf(target)
  }

  get outlined(): Element[] {
    const { root, ignored } = this.scope
    return ignored.size ? [...root.children].filter((child) => !ignored.has(child)) : [root]
  }

  begin(): { pieces: Piece[]; groups: Group[] } {
    const seen = this.look()
    const placed = this.commit(seen, new Set(seen), null)
    return { pieces: placed.map((p) => this.pieceOf(p)), groups: this.describeNew(seen) }
  }

  /** Something is about to be pressed by the listener. */
  touch(target: Element) {
    const source = this.sources.findLast((s) => s.control?.option === null && containsDeep(wordsAround(s), target))
    const control = source?.control
    this.byHand = null
    if (!source || !control || isOpen(control) || this.sources.some((s) => s.via === source.id && s.shown)) return
    this.byHand = { control, before: this.look(), at: performance.now() }
  }

  /** The control the listener has just opened. */
  touched(target: Element): number | null {
    const { byHand } = this
    if (!byHand) return null
    return this.sources.find((s) => s.control === byHand.control && containsDeep(wordsAround(s), target))?.id ?? null
  }

  /**
   * Opens a control, unless it's open already. `approved` has the groups that may be pressed, and `show` lets the
   * listener see it happen.
   */
  async open(id: number, way: Way, approved: number[], show: (control: Control) => Promise<void>): Promise<Opened> {
    const opener = this.sources[id]
    const control = opener?.control
    let before = this.look()
    const nothing = () => {
      this.commit(before, new Set(), null)
      return this.report([], [], [])
    }
    if (!opener || !control || !isUsable(control)) return nothing()

    const { byHand } = this
    this.byHand = null
    const pressed = byHand?.control === control && performance.now() - byHand.at < 5000
    const isDone = way !== 'next' && (isOpen(control) || this.sources.some((s) => s.via === id && s.shown))
    if (isDone && !pressed) {
      const own = before.filter((s) => s.shown && isWithin(s, control))
      if (own.length || way !== 'tabs') return this.settle(before, own, opener, [])
    }

    let after = before
    if (pressed) {
      before = byHand.before
      after = await this.calm(before)
    } else {
      await show(control)
      if (!isDone) after = await this.push(control, before)
    }
    const inSet = (s: Source) => s.control !== null && control.set.includes(s.control)
    /** What one has and the other hasn't, except for the names of these controls themselves: "Show less". */
    const only = (some: Source[], others: Source[]) => without(visible(some), visible(others)).filter((s) => !inSet(s))
    let fresh = only(after, before)
    let gone = only(before, after)
    const mayPress = (c: Control) => c !== control && approved.includes(this.groups.get(c) ?? -1) && isUsable(c)
    const other = way === 'tabs' && !this.regions.has(control.set) ? control.set.find(mayPress) : undefined

    if (!fresh.length && gone.length && way !== 'next') {
      // It was open, and now it's closed. Undo that: what went away is what it shows.
      after = await this.push(control, after)
      const words = new Set(gone.map((s) => wordsOf(s.block)))
      return this.settle(
        after,
        visible(after).filter((s) => words.has(wordsOf(s.block))),
        opener,
        [],
      )
    }
    if (!fresh.length && other) {
      // It was open all along, but the page doesn't say what it shows. Another tab replaces that, and gives it away.
      const meanwhile = await this.push(other, after)
      gone = only(meanwhile, after)
      after = await this.push(control, meanwhile)
      fresh = only(after, meanwhile)
    }
    const declared = visible(after).filter((s) => isWithin(s, control))
    const own = declared.length ? declared : gone.length || way === 'tabs' ? this.regionOf(control, after, fresh, gone) : fresh
    return this.settle(after, own, opener, gone, way === 'next' && own.length > 0)
  }

  private async push(control: Control, before: Source[]) {
    const windows = openWindows()
    navigation.addEventListener('navigate', stay)
    try {
      press(control)
      const after = await this.calm(before)
      for (const opened of openWindows()) if (!windows.includes(opened)) closeWindow(opened)
      return after
    } finally {
      navigation.removeEventListener('navigate', stay)
    }
  }

  /** Reads the page as it is now. Controls that were there before are the same objects as before. */
  private look(): Source[] {
    if (this.range) return extract(this.range)
    const { root, ignored } = this.scope
    const found = findControls(root, ignored)
    const left = new Set(this.controls)
    const added: Control[] = []
    const all = found.map((control) => {
      const isSame = (c: Control) => c.element === control.element && c.option === control.option
      // The page may have built it anew.
      const isRebuilt = (c: Control) => !c.element.isConnected && c.label === control.label && kindOf(c) === kindOf(control)
      const same = [...left].find(isSame) ?? [...left].find(isRebuilt)
      if (!same) {
        added.push(control)
        return control
      }
      left.delete(same)
      same.element = control.element
      return same
    })
    arrange(added)
    this.controls.push(...added)

    const seen = extract(this.scope, all)
    for (const source of seen) {
      if (all.length) source.shown &&= !isAside(source.element, root)
      const { control, block } = source
      if (!control || block.kind !== 'text' || !block.control) continue
      block.control.group = this.groups.get(control) ?? -1
      const label = this.sources.find((s) => s.control === control)
      if (label && block.text.length > LONG_LABEL && block.text !== wordsOf(label.block)) {
        // Not a button any more, but the back of the card it was.
        source.block = { ...block, control: undefined }
        source.control = null
        source.owner = control
      }
    }
    return seen
  }

  /** Waits until the page is done reacting to a press. */
  private async calm(before: Source[]): Promise<Source[]> {
    const sign = (list: Source[]) =>
      visible(list)
        .map((s) => wordsOf(s.block))
        .join('\n')
    let reacted = false
    const observer = new MutationObserver(() => {
      reacted = true
    })
    observer.observe(document, { subtree: true, childList: true, characterData: true, attributes: true })
    const began = performance.now()
    const old = sign(before)
    let last = old
    let since = began
    try {
      for (;;) {
        await sleep(CHECK_MS)
        const seen = this.look()
        const now = performance.now()
        const signed = sign(seen)
        if (signed !== last) {
          last = signed
          since = now
        }
        const busy = this.isMoving() || this.isLoading(seen, before)
        const patience = signed !== old ? 0 : reacted ? SOMETHING_MS : NOTHING_MS
        if ((!busy && now - since >= STILL_MS && now - began >= patience) || now - began > LONGEST_MS) return seen
      }
    } finally {
      observer.disconnect()
    }
  }

  /** Colours may still be changing. That doesn't matter for reading. */
  private isMoving() {
    return document.getAnimations().some((animation) => {
      if (
        !(animation instanceof CSSTransition) ||
        animation.playState !== 'running' ||
        !MOVES.test(animation.transitionProperty)
      ) {
        return false
      }
      const target = (animation.effect as KeyframeEffect | null)?.target
      return Boolean(target && (containsDeep(this.scope.root, target) || containsDeep(target, this.scope.root)))
    })
  }

  private isLoading(seen: Source[], before: Source[]) {
    if (this.scope.root.querySelector('[aria-busy=true]')) return true
    const fresh = without(visible(seen), visible(before))
    return fresh.length === 1 && /^[^.…]{3,20}(?:…|\.{3})$/.test(wordsOf((fresh[0] as Source).block))
  }

  /** Everything in the place where something changed. Some of it may say the same as before, like a heading. */
  private regionOf(control: Control, after: Source[], fresh: Source[], gone: Source[]): Source[] {
    const { set } = control
    const changed = [...fresh, ...gone].map((s) => s.element).filter((el) => containsDeep(this.scope.root, el) && !isHidden(el))
    const known = this.regions.get(set)
    const region = around(known?.isConnected ? [known, ...changed] : changed)
    const inSet = (s: Source) => s.control !== null && set.includes(s.control)
    if (region && !set.some((c) => containsDeep(region, c.element))) {
      this.regions.set(set, region)
      return visible(after).filter((s) => containsDeep(region, s.element) && !inSet(s))
    }
    const [first, last] = [after.indexOf(fresh[0] as Source), after.indexOf(fresh.at(-1) as Source)]
    return first < 0 ? [] : visible(after.slice(first, last + 1)).filter((s) => !inSet(s))
  }

  private settle(after: Source[], own: Source[], opener: Placed, gone: Source[], again = false): Opened {
    // What the controls in it show, open or not, comes with it.
    const chosen = new Set(own)
    const controls = new Set(own.flatMap((s) => s.control ?? []))
    for (const source of after) {
      if (source.owner && (controls.has(source.owner) || (source.owner === opener.control && !source.shown))) {
        chosen.add(source)
        if (source.control) controls.add(source.control)
      }
    }
    const { set } = opener.control as Control
    const isInSet = (id: number | null): boolean => {
      const source = id === null ? undefined : this.sources[id]
      return Boolean(source && ((source.control && set.includes(source.control)) || isInSet(source.via)))
    }
    const before = this.sources.filter((s) => s.shown)
    const placed = this.commit(after, chosen, opener)
    const region = this.regions.get(set)
    const replaced = before.filter((s) => {
      if (placed.includes(s) || isInSet(s.id)) return false
      return !s.shown || (gone.length > 0 && region !== undefined && containsDeep(region, s.element))
    })
    const pieces = placed.map((p) => this.pieceOf(p))
    if (again) {
      const { control, block, element, runs, map } = opener
      const next = { ...opener, control, block, element, runs, map, id: this.sources.length, via: opener.id, shown: true }
      this.sources.push(next)
      pieces.push(this.pieceOf(next))
    }
    return this.report(
      pieces,
      replaced.map((s) => s.id),
      this.describeNew(after),
    )
  }

  private report(own: Piece[], replaced: number[], groups: Group[]): Opened {
    return { own, replaced, groups, shown: this.sources.filter((s) => s.shown).map((s) => s.id) }
  }

  /** Updates what we know to what's on the page now, and gives numbers to what's new. Returns the chosen ones. */
  private commit(after: Source[], chosen: Set<Source>, opener: Placed | null): Placed[] {
    const free = new Set(this.sources)
    for (const source of this.sources) source.shown = false
    const out: Placed[] = []
    const idOf = (control: Control) => this.sources.findLast((s) => s.control === control)?.id ?? null
    for (const source of after) {
      if (source.control) {
        // The same button can be in the reading more than once: "Next".
        const same = this.sources.filter((s) => s.control === source.control)
        for (const { id, via } of same) {
          free.delete(this.sources[id] as Placed)
          Object.assign(this.sources[id] as Placed, source, { id, via })
        }
        if (same.length) {
          if (chosen.has(source)) out.push(same.at(-1) as Placed)
          continue
        }
      }
      const isChosen = chosen.has(source)
      const via = source.owner ? idOf(source.owner) : isChosen ? (opener?.id ?? null) : undefined
      const words = wordsOf(source.block)
      const matches = [...free].filter((s) => !s.control && (via === undefined || s.via === via) && wordsOf(s.block) === words)
      const match = matches.find((s) => s.element === source.element) ?? matches[0]
      if (match) {
        free.delete(match)
        Object.assign(match, source, { id: match.id, via: match.via })
        if (isChosen) out.push(match)
      } else if (isChosen) {
        const placed = { ...source, id: this.sources.length, via: via ?? null }
        this.sources.push(placed)
        out.push(placed)
      }
    }
    return out
  }

  private pieceOf({ id, block, via, shown, element }: Placed): Piece {
    const cut = this.controls.length > 0 && shown && block.kind === 'text' && !block.control && isCut(block.raw, element)
    return { id, block, via, shown, cut }
  }

  /** Describes the controls that nobody has decided about yet. */
  private describeNew(seen: Source[]): Group[] {
    const out: Group[] = []
    const fresh = seen.filter((s) => s.control && !this.groups.has(s.control))
    const sets = new Set(fresh.map((s) => (s.control as Control).set))
    for (const set of sets) {
      const members = fresh.filter((s) => set.includes(s.control as Control))
      const [first] = members
      if (!first?.control) continue
      const declared = declaredWay(first.control)
      const isAlike = declared || set.length > FEW || first.control.option !== null || kindOf(first.control) === 'radio button'
      for (const part of isAlike ? [members] : members.map((m) => [m])) {
        const id = this.groupCount++
        for (const { control, block } of part) {
          this.groups.set(control as Control, id)
          if (block.kind === 'text' && block.control) block.control.group = id
        }
        if (out.length < MAX_GROUPS) out.push(this.describe(id, part, set, seen, declared))
      }
    }
    return out
  }

  private describe(id: number, part: Source[], set: Control[], seen: Source[], declared: Way | null): Group {
    const controls = part.map((s) => s.control as Control)
    const says = (list: Source[]) =>
      list
        .flatMap((s) => (s.shown && !s.control && s.block.kind === 'text' ? s.block.text : []))
        .join(' ')
        .trim()
    const [first, last] = [seen.indexOf(part[0] as Source), seen.indexOf(part.at(-1) as Source)]
    const states = controls.map(isOpen)
    const labels = controls.map((c) => c.label)
    const place = this.placeOf(set, seen)
    return {
      id,
      kind: kindOf(controls[0] as Control),
      labels: labels.slice(0, 8).map((label) => label.slice(0, 60)),
      beside: controls.length > 1 ? [] : set.filter((c) => !controls.includes(c)).map((c) => c.label.slice(0, 60)),
      state: states.every((s) => s === null)
        ? ''
        : states.some(Boolean)
          ? controls.length > 1
            ? 'one is open'
            : 'open'
          : 'closed',
      before: says(seen.slice(0, first)).slice(-160),
      after: says(seen.slice(last + 1)).slice(0, 200),
      declared,
      numbered:
        set.length > 1 && new Set(set.map((c) => c.label.replace(/[\d\s]+/g, ''))).size === 1 && /\d/.test(labels[0] ?? ''),
      first: this.idOf(place[0]),
      last: this.idOf(place.at(-1)),
    }
  }

  /** The text that a set of controls belongs to: whatever is closest around them, or the slides in that. */
  private placeOf(set: Control[], seen: Source[]): Source[] {
    const texts = seen.filter((s) => !s.control)
    const near = (elements: Element[]) => {
      for (let up = around(elements); up; up = parentOf(up)) {
        const inside = texts.filter((s) => containsDeep(up as Element, s.element))
        if (inside.some((s) => s.shown)) return inside
        if (up === this.scope.root) break
      }
      return []
    }
    const place = near(set.map((c) => c.element))
    const waiting = place.filter((s) => !s.shown && !s.owner)
    return waiting.length ? near(waiting.map((s) => s.element)) : place
  }

  private idOf(source: Source | undefined) {
    return source
      ? (this.sources.find((s) => s.element === source.element && wordsOf(s.block) === wordsOf(source.block))?.id ?? -1)
      : -1
  }
}

const visible = (list: Source[]) => list.filter((s) => s.shown)

const wordsAround = ({ control, element }: Source) =>
  control && !(control.element instanceof HTMLInputElement) ? control.element : element

/** Whether a control shows a source, directly or through another control. */
function isWithin(source: Source, control: Control) {
  for (let owner = source.owner; owner; owner = owner.owner) if (owner === control) return true
  return false
}

/** Ends in dots, or is cut off by the box it's in. */
function isCut(raw: string, element: Element) {
  if (/(?:…|\.{3})\s*$/.test(raw)) return true
  let up: Element | null = element
  for (let i = 0; up && i < 4; i++, up = parentOf(up)) {
    const { overflowY } = getComputedStyle(up)
    if ((overflowY === 'hidden' || overflowY === 'clip') && up.scrollHeight > up.clientHeight + 4) return true
  }
  return false
}

/** What was pressed goes to another page after all. That would be the end of the reading, so don't let it. */
function stay(event: NavigateEvent) {
  if (event.cancelable && !event.userInitiated && !event.destination.sameDocument) event.preventDefault()
}

const openWindows = () => [...document.querySelectorAll('dialog:modal, [aria-modal=true]')].filter((el) => !isHidden(el))

/** What was pressed opened a window over the page. Nobody asked for that. */
function closeWindow(el: Element) {
  if (el instanceof HTMLDialogElement) return el.close()
  const key = { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true, composed: true }
  el.dispatchEvent(new KeyboardEvent('keydown', key))
}
