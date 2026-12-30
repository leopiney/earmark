export const parentOf = (el: Element): Element | null => {
  if (el.parentElement) return el.parentElement
  const root = el.getRootNode()
  return root instanceof ShadowRoot ? root.host : null
}

export const textOf = (el: Element) => (el.textContent ?? '').replace(/\s+/g, ' ').trim()

export const NO_WORDS = 'script, style, svg, [aria-hidden=true], [hidden]'

/** Without what's inside but can't be seen, like the back of a card. */
export function visibleTextOf(el: Element): string {
  return [...childrenOf(el)]
    .map((child) => {
      if (child instanceof Text) return child.data
      if (!(child instanceof Element) || child.matches(NO_WORDS) || isHidden(child)) return ''
      return isInline(child) ? visibleTextOf(child) : ` ${visibleTextOf(child)} `
    })
    .join('')
}

export const isInline = (el: Element) => /^(?:inline|contents|ruby)/.test(getComputedStyle(el).display)

const PICTURE = 'img, svg, canvas, picture'

export const imageOf = (el: Element) => (el instanceof HTMLImageElement ? el : el.querySelector('img'))

export const isPicture = (el: Element) => el.matches(PICTURE)

/** Icons, avatars, spacers and hidden frames aren't worth reading. */
export function isLarge(el: Element) {
  const { width, height } = el.getBoundingClientRect()
  return width >= 120 && height >= 80
}

/** A <picture> has no size of its own. */
export const isLargePicture = (el: Element) => isLarge(imageOf(el) ?? el)

const rowsOf = (table: Element): Element[] =>
  table instanceof HTMLTableElement ? [...table.rows] : [...table.querySelectorAll('[role=row]')]

const cellsOf = (row: Element): Element[] =>
  row instanceof HTMLTableRowElement
    ? [...row.cells]
    : [...row.querySelectorAll('[role=cell], [role=gridcell], [role=columnheader], [role=rowheader]')]

export const TABLE = 'table, [role=table], [role=grid], [role=treegrid]'

/** The cells of a table that holds data, or null when it's only there for layout. */
export function tableCells(table: Element): Element[][] | null {
  if (!table.matches(TABLE) || table.querySelector('table')) return null
  const rows = rowsOf(table)
    .map(cellsOf)
    .filter((cells) => cells.length)
  const columns = Math.max(0, ...rows.map((cells) => cells.length))
  if (rows.length < 2 || columns < 2) return null
  const chars = rows.flat().reduce((sum, cell) => sum + textOf(cell).length, 0)
  return chars / rows.flat().length > 400 ? null : rows
}

export function tableHasHeader(table: Element, cells: Element[][]) {
  if (table instanceof HTMLTableElement && table.tHead?.rows.length) return true
  return Boolean(cells[0]?.every((cell) => cell.matches('th, [role=columnheader]')))
}

/** Whether an element can't be seen, however far you scroll. */
export function isHidden(el: Element) {
  const style = getComputedStyle(el)
  if (!el.checkVisibility({ visibilityProperty: true })) return style.display !== 'contents'
  const { width, height } = el.getBoundingClientRect()
  // Text meant only for screen readers usually repeats or labels something visible.
  if (width <= 1 && height <= 1 && style.position === 'absolute') return true
  // Collapsed parts are often still there, but squeezed to nothing.
  if ((height < 1 && style.overflowY !== 'visible') || (width < 1 && style.overflowX !== 'visible')) return true
  return style.backfaceVisibility === 'hidden' && facesAway(el)
}

/** The back of a card that can be flipped. */
function facesAway(el: Element) {
  let turned = new DOMMatrix()
  for (let up: Element | null = el; up; up = parentOf(up)) {
    const { transform, transformStyle } = getComputedStyle(up)
    if (up !== el && transformStyle !== 'preserve-3d') break
    if (transform !== 'none') turned = new DOMMatrix(transform).multiply(turned)
  }
  return turned.m33 < 0
}

/** Outside the visible part of a box that cuts off what sticks out, like the next slide of a slideshow. */
export function isAside(el: Element, root: Element) {
  const { left, right, width } = el.getBoundingClientRect()
  if (!width) return false
  for (let up = parentOf(el); up; up = parentOf(up)) {
    if (getComputedStyle(up).overflowX !== 'visible') {
      const box = up.getBoundingClientRect()
      if (right <= box.left + 2 || left >= box.right - 2) return true
    }
    if (up === root) break
  }
  return false
}

export const childrenOf = (el: Element): Iterable<Node> =>
  el instanceof HTMLSlotElement ? el.assignedNodes({ flatten: true }) : (el.shadowRoot?.childNodes ?? el.childNodes)

/** The smallest element around all of these. */
export function around(elements: Element[]): Element | null {
  const [first] = elements
  for (let up: Element | null = first ?? null; up; up = parentOf(up)) {
    if (elements.every((el) => containsDeep(up as Element, el))) return up
  }
  return null
}

/** Like `contains`, but through shadow roots. */
export function containsDeep(outer: Element, inner: Element) {
  for (let up: Element | null = inner; up; up = parentOf(up)) if (up === outer) return true
  return false
}
