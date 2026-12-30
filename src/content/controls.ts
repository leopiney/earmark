import type { Way } from '../shared/types.ts'
import { around, childrenOf, containsDeep, isHidden, isInline, parentOf, textOf, visibleTextOf } from './dom.ts'

/** Something to press that may show more of the page. */
export interface Control {
  element: Element
  /** The index of an option, when the element is a select. */
  option: number | null
  /** What it says, or what it's called. */
  label: string
  /** The controls it stands with, such as the other tabs. Includes itself. */
  set: Control[]
  /** The control that shows this one. */
  owner: Control | null
}

/** Elements made to be pressed. */
const PRESSABLE = 'summary, button, [role=button], [role=tab], [aria-expanded], select, input[type=radio], a, [onclick]'
const MAX_LABEL = 160
const MAX_OPTIONS = 12

/**
 * Never pressed, whatever the model thinks: what sends a form, opens a menu or window, or can't be used. Links to
 * other pages are left out below.
 */
const OFF_LIMITS = [
  ':disabled, [aria-disabled=true], [download], [contenteditable]:not([contenteditable=false])',
  '[aria-haspopup]:not([aria-haspopup=false]), [role=menuitem], [role=switch], [role=checkbox], [role=combobox], [role=option]',
].join(', ')
const OUT_OF_REACH = '[aria-hidden=true], [inert], video, audio, iframe, svg, earmark-layer'
/** What opens in here isn't part of the text. Some tabs are in a <nav> of their own, though. */
const FURNITURE = [
  'nav:not(:has([role=tab])), [role=navigation]:not(:has([role=tab])), footer, [role=contentinfo], [role=menu], [role=menubar]',
  '.navbox, .reflist, .references, .toc, .metadata, .noprint',
].join(', ')

/** Everything in an element that might show more of it. Generous: what each one does is decided later. */
export function findControls(root: Element, ignored: Set<Element>): Control[] {
  const found: Control[] = []
  const add = (element: Element, label: string, option: number | null = null) => {
    if (label && label.length <= MAX_LABEL) found.push({ element, option, label, set: [], owner: null })
  }
  const visit = (el: Element, pointed: boolean) => {
    if (el.matches(OUT_OF_REACH) || ignored.has(el) || (el !== root && el.matches(FURNITURE))) return
    if (el instanceof HTMLInputElement) {
      if (el.type === 'radio' && isTabLike(el)) add(el, textOf(el.labels?.[0] as Element))
      return
    }
    if (isHidden(el)) return
    if (el instanceof HTMLSelectElement) {
      const options = [...el.options]
      if (el.matches(OFF_LIMITS) || el.multiple || options.length < 2 || options.length > MAX_OPTIONS) return
      for (const [i, option] of options.entries()) if (option.value && !option.disabled) add(el, option.text.trim(), i)
      return
    }
    const points = getComputedStyle(el).cursor === 'pointer'
    // Many pages make plain elements clickable. The pointer they show is the only trace of that.
    const pressable = el.matches(PRESSABLE) || (points && !pointed && !el.matches('label') && !el.querySelector('a, label'))
    if (pressable && !el.querySelector(PRESSABLE)) {
      if (!isForbidden(el) && !isInSentence(el)) add(el, labelOf(el))
      return
    }
    for (const child of childrenOf(el)) if (child instanceof Element) visit(child, points)
  }
  visit(root, false)
  return found
}

/** A word that can be pressed, with the sentence going on after it. */
function isInSentence(el: Element) {
  for (let up: Element | null = el; up && isInline(up); up = up.parentElement) {
    for (let next = up.nextSibling; next; next = next.nextSibling) {
      if (next instanceof Text && /\p{L}/u.test(next.data)) return true
    }
  }
  return false
}

/** Tabs are sometimes built from radio buttons. Then one is always chosen, unlike in a question. */
function isTabLike(radio: HTMLInputElement) {
  const label = radio.labels?.[0]
  const group = radio.name && document.querySelectorAll<HTMLInputElement>(`input[type=radio][name="${CSS.escape(radio.name)}"]`)
  return Boolean(label && !isHidden(label) && !radio.disabled && group && group.length > 1 && [...group].some((r) => r.checked))
}

function isForbidden(el: Element) {
  if (el.matches(OFF_LIMITS)) return true
  // In a form, a button sends it unless it says otherwise.
  if (el instanceof HTMLButtonElement) return Boolean(el.form) && el.type !== 'button'
  const link = el.closest('a')
  if (!link?.hasAttribute('href')) return false
  const href = link.getAttribute('href') as string
  if (/^(?:#|#!|javascript:.*)?$/.test(href)) return false
  const url = URL.parse(href, document.baseURI)
  const isHere = url && url.href.split('#')[0] === location.href.split('#')[0] && url.hash.length > 1
  // A link to something that's in view already only jumps there.
  const target = isHere && document.getElementById(decodeURIComponent(url.hash.slice(1)))
  return !target || !isHidden(target)
}

function labelOf(el: Element) {
  const seen = visibleTextOf(el).replace(/\s+/g, ' ').trim()
  if (/[\p{L}\p{N}]/u.test(seen)) return seen
  const named = el.getAttribute('aria-label') || el.getAttribute('title') || el.querySelector('title, img[alt]')
  const name = typeof named === 'string' ? named : named?.getAttribute('alt') || named?.textContent
  // An arrow without a name. What the page's makers called it still says a lot.
  return (name || `${el.id} ${el.getAttribute('class') ?? ''}`).replace(/\s+/g, ' ').trim().slice(0, 80)
}

/** Puts together what stands together: a list of tabs, or the same button in every row of a list. */
export function arrange(controls: Control[]) {
  const together = (set: Control[]) => {
    for (const control of set) control.set = set
  }
  const named = Map.groupBy(controls, ({ element: el }) => {
    if (el instanceof HTMLInputElement) return `radio ${el.name}`
    if (el instanceof HTMLSelectElement) return el
    const tabs = el.closest('[role=tablist]')
    // Other buttons can stand among the tabs, to copy what's in them.
    return tabs && (el.matches('[role=tab]') || !tabs.querySelector('[role=tab]')) ? tabs : null
  })
  for (const [key, set] of named) if (key) together(set)

  let rest = named.get(null) ?? []
  for (let up = 1; up <= 4 && rest.length; up++) {
    const places = new Map<Element | null, Map<string, Control[]>>()
    for (const control of rest) {
      let path = `${control.element.localName}/${control.element.getAttribute('role')}`
      let at = parentOf(control.element)
      for (let i = 1; i < up && at; i++, at = parentOf(at)) path += `<${at.localName}`
      const paths = places.get(at) ?? new Map<string, Control[]>()
      places.set(at, paths.set(path, [...(paths.get(path) ?? []), control]))
    }
    for (const paths of places.values()) for (const set of paths.values()) if (set.length > 1) together(set)
    rest = rest.filter((control) => !control.set.length)
  }
  for (const control of rest) control.set = [control]
}

/** What the page's own markup says a control does. */
export function declaredWay({ element: el }: Control): Way | null {
  if (el.matches('[role=tablist] [role=tab]')) return 'tabs'
  if (el.localName === 'summary' || (el.hasAttribute('aria-expanded') && el.hasAttribute('aria-controls'))) return 'expand'
  return null
}

export const kindOf = ({ element: el }: Control) =>
  el instanceof HTMLSelectElement
    ? 'option of a select'
    : el instanceof HTMLInputElement
      ? 'radio button'
      : el.getAttribute('role') || (el.localName === 'summary' ? 'collapsed section' : el.localName)

/** Null when the page doesn't say. */
export function isOpen({ element: el, option }: Control): boolean | null {
  if (el instanceof HTMLSelectElement) return el.selectedIndex === option
  if (el instanceof HTMLInputElement) return el.checked
  if (el.localName === 'summary') return el.parentElement?.hasAttribute('open') ?? false
  for (const name of ['aria-selected', 'aria-expanded', 'aria-pressed', 'aria-current']) {
    const value = el.getAttribute(name)
    if (value) return value !== 'false'
  }
  return null
}

/** What a control says it shows, if it does. */
export function panelOf({ element: el }: Control): Node[] {
  if (el.localName === 'summary') return [...(el.parentElement?.childNodes ?? [])].filter((node) => node !== el)
  const home = el.getRootNode() as Document | ShadowRoot
  const hash = /^#(.+)/.exec(el.getAttribute('href') ?? el.getAttribute('data-bs-target') ?? el.getAttribute('data-target') ?? '')
  const id = el.getAttribute('aria-controls')?.trim().split(/\s+/)[0] || hash?.[1]
  const panel =
    (id && home.getElementById(id)) ||
    (el.id && home.querySelector(`[role=tabpanel][aria-labelledby~="${CSS.escape(el.id)}"]`)) ||
    null
  return panel && !containsDeep(panel, el) ? [panel] : []
}

export function isUsable({ element: el, option }: Control) {
  const visible = el instanceof HTMLInputElement ? el.labels?.[0] : el
  return el.isConnected && !el.matches(OFF_LIMITS) && Boolean(visible && !isHidden(visible)) && (option ?? 0) >= 0
}

/** Does what a mouse would. Some pages act on the first event of a click, others only on the last. */
export function press({ element: el, option }: Control) {
  if (el instanceof HTMLSelectElement) {
    el.selectedIndex = option ?? 0
    for (const type of ['input', 'change']) el.dispatchEvent(new Event(type, { bubbles: true, composed: true }))
    return
  }
  if (el instanceof HTMLInputElement) return el.click()
  const { left, top, width, height } = el.getBoundingClientRect()
  const at = {
    clientX: left + width / 2,
    clientY: top + height / 2,
    bubbles: true,
    cancelable: true,
    composed: true,
    view: window,
  }
  const pointer = { ...at, pointerId: 1, pointerType: 'mouse', isPrimary: true }
  el.dispatchEvent(new PointerEvent('pointerdown', { ...pointer, buttons: 1 }))
  el.dispatchEvent(new MouseEvent('mousedown', { ...at, buttons: 1, detail: 1 }))
  el.dispatchEvent(new PointerEvent('pointerup', pointer))
  el.dispatchEvent(new MouseEvent('mouseup', { ...at, detail: 1 }))
  el.dispatchEvent(new MouseEvent('click', { ...at, detail: 1 }))
}

/** What to read, when it's more than one element of its own. */
export interface Scope {
  root: Element
  /** Parts of it that weren't picked. */
  ignored: Set<Element>
}

/** Picking everything a tab shows means picking the tabs with it. */
export function scopeOf(target: Element): Scope {
  const said = textOf(target)
  for (let el: Element | null = target; el && textOf(el) === said; el = parentOf(el)) {
    const strip = stripOf(el)
    const root = strip && !containsDeep(target, strip) && around([strip, el])
    if (!root || root === strip) continue
    const others = [...root.children].filter(
      (child) => !containsDeep(child, strip) && !containsDeep(child, target) && !isHidden(child) && textOf(child),
    )
    return { root, ignored: new Set(others) }
  }
  return { root: target, ignored: new Set() }
}

/** The tabs that belong to a panel. */
function stripOf(panel: Element): Element | null {
  const home = panel.getRootNode() as Document | ShadowRoot
  const tab =
    (panel.id && home.querySelector(`[role=tab][aria-controls~="${CSS.escape(panel.id)}"]`)) ||
    (panel.matches('[role=tabpanel][aria-labelledby]') &&
      home.getElementById((panel.getAttribute('aria-labelledby') as string).split(/\s+/)[0] as string)) ||
    null
  if (tab) return tab.closest('[role=tablist]') ?? tab.parentElement
  let above = panel.previousElementSibling
  while (above && (isHidden(above) || !textOf(above))) above = above.previousElementSibling
  if (!above) return null
  const controls = findControls(above, new Set())
  const labels = controls.map((c) => c.label).join('')
  return controls.length > 1 && labels.replace(/\s/g, '') === textOf(above).replace(/\s/g, '') ? above : null
}
