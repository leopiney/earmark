import { clean, isCounter, isSpeakable, isTricky } from '../shared/text.ts'
import type { Block, Span } from '../shared/types.ts'
import { type Control, isOpen, panelOf, type Scope } from './controls.ts'
import {
  childrenOf,
  imageOf,
  isHidden,
  isInline,
  isLargePicture,
  isPicture,
  NO_WORDS,
  parentOf,
  TABLE,
  tableCells,
  tableHasHeader,
  textOf,
} from './dom.ts'

/** Where a stretch of raw text came from. */
interface Run {
  node: Text
  /** Offset of the stretch inside the node. */
  from: number
  /** Offset of the stretch inside the raw text. */
  at: number
  length: number
}

/** A block, plus what's needed to find its words on the page again. */
export interface Source {
  block: Block
  element: Element
  runs: Run[]
  /** For each character of the block's text, its offset in the raw text. */
  map: number[]
  /** False inside something that's still closed. */
  shown: boolean
  /** This is the label of a control. */
  control: Control | null
  /** The control that shows this. */
  owner: Control | null
}

/** Interface furniture, notes and invisible things that would only get in the way. */
const SKIPPED = [
  'script, style, noscript, template, head, iframe, object, embed, video, audio, dialog:not([open])',
  'button, input, select, textarea, option, progress, meter, nav, footer',
  '[role=button], [role=navigation], [role=menu], [role=menubar], [role=toolbar], [role=tooltip], [role=tablist], [role=contentinfo]',
  '[aria-hidden=true], [hidden], [inert]',
  'sup.reference, .footnote-ref, [role=doc-noteref], [role=doc-backlink], .mw-editsection',
  'a.anchor, a.headerlink, a.heading-anchor, a.hash-link',
  // Wikipedia's editorial notes, cross-references and navigation.
  '.noprint, .hatnote, .navbox, .reflist, .references, .toc, .metadata',
].join(', ')

const HEADING = 'h1, h2, h3, h4, h5, h6, [role=heading]'
/** Elements whose name says something about the text in them. */
const TELLING = 'p, li, dt, dd, blockquote, figcaption, label, legend, summary, address, time, small'
const MATH = 'math, .katex, mjx-container, .MathJax'

/**
 * Reads an element, or a text selection, into blocks in the order they appear. What a control shows comes right
 * after it, wherever it is on the page, and even if it isn't open yet.
 */
export function extract(target: Scope | Range, controls: Control[] = []): Source[] {
  const range = target instanceof Range ? target : null
  const root = target instanceof Range ? elementOf(target.commonAncestorContainer) : target.root
  const ignored = target instanceof Range ? new Set() : target.ignored
  const out: Source[] = []

  const controlsAt = Map.groupBy(controls, (control) => control.element)
  const above = new Set<Element>()
  for (const { element } of controls) for (let up = parentOf(element); up; up = parentOf(up)) above.add(up)
  /** What was read already, with the control that shows it. */
  const placed = new Set<Node>(controls.flatMap(({ element }) => (element instanceof HTMLInputElement ? labelsOf(element) : [])))
  let owner: Control | null = null
  /** Inside something that isn't open. */
  let closed = false
  /** Inside a toolbar or list of tabs, where only the controls count. */
  let controlsOnly = false

  let raw = ''
  let runs: Run[] = []
  let math = false

  const flush = (element: Element, isLabel = false) => {
    const { text, map } = clean(raw)
    if (isSpeakable(text) && (isLabel || !(isCounter(text) || controlsOnly))) {
      const heading = Boolean(runs[0]?.node.parentElement?.closest(HEADING))
      const tricky = math || isTricky(text)
      const tag = heading ? 'h2' : (element.closest(TELLING)?.localName ?? 'div')
      out.push({
        block: { kind: 'text', text, raw: raw.replace(/\s+/g, ' ').trim(), tag, heading, tricky },
        element,
        runs,
        map,
        shown: !closed,
        control: null,
        owner,
      })
    }
    raw = ''
    runs = []
    math = false
  }

  const push = (block: Block, element: Element) => {
    if (!controlsOnly) out.push({ block, element, runs: [], map: [], shown: !closed, control: null, owner })
  }

  const readText = (node: Text) => {
    let from = 0
    let to = node.data.length
    if (range) {
      if (!range.intersectsNode(node)) return
      if (node === range.startContainer) from = range.startOffset
      if (node === range.endContainer) to = range.endOffset
    }
    if (to <= from) return
    runs.push({ node, from, at: raw.length, length: to - from })
    raw += node.data.slice(from, to)
  }

  const visit = (node: Node, block: Element) => {
    if (node instanceof Text) return readText(node)
    if (!(node instanceof Element) || (range && !range.intersectsNode(node))) return
    if (placed.has(node) || ignored.has(node)) return
    if (node !== root && !node.matches('input') && (closed ? isOff(node) : isHidden(node))) return
    const here = controlsAt.get(node)
    if (here) return visitControl(here, node, block)
    if (node !== root && node.matches(SKIPPED)) {
      if (!above.has(node)) return
      const before = controlsOnly
      controlsOnly = true
      visitChildren(node, node)
      flush(node)
      controlsOnly = before
      return
    }
    if (node.localName === 'br') {
      raw += ' '
      return
    }
    if (node.localName === 'sup' && /^[-−+]?\d+$/.test(textOf(node))) {
      // 10⁶ and km² are powers. A number stuck to a longer word, or to a full stop, is a footnote.
      if (/(?:\p{L}{3}|[.,;:!?”"’])$/u.test(raw)) return
      if (/[\p{L}\p{N})]$/u.test(raw)) {
        raw += '^'
        math = true
      }
    }
    if (node.matches(MATH)) {
      raw += ` ${latexOf(node)} `
      math = true
      return
    }
    if (isPicture(node)) {
      if (node !== root && !isLargePicture(node)) return
      flush(block)
      return push(readPicture(node), node)
    }
    if (node.matches(TABLE)) {
      const cells = tableCells(node)
      if (cells) {
        flush(block)
        return push(readTable(node, cells), node)
      }
    }
    if (node.localName === 'pre') {
      flush(block)
      const text = (node.textContent ?? '').trim()
      if (text) push({ kind: 'code', text, language: languageOf(node) }, node)
      return
    }

    const display = getComputedStyle(node).display
    if (isInline(node)) {
      const apart = display.startsWith('inline-')
      if (apart) raw += ' '
      visitChildren(node, block)
      if (apart) raw += ' '
      return
    }
    flush(block)
    if (node.localName === 'li' && node.parentElement?.localName === 'ol') {
      const siblings = [...node.parentElement.children].filter((el) => el.localName === 'li')
      raw += `${((node.parentElement as HTMLOListElement).start || 1) + siblings.indexOf(node)}. `
    }
    visitChildren(node, node)
    flush(node)
  }

  const visitChildren = (el: Element, block: Element) => {
    for (const child of childrenOf(el)) visit(child, block)
  }

  const readLabel = (el: Element) => {
    for (const child of childrenOf(el)) {
      if (child instanceof Text) readText(child)
      if (!(child instanceof Element) || child.matches(NO_WORDS) || isHidden(child)) continue
      if (!isInline(child)) raw += ' '
      readLabel(child)
      if (!isInline(child)) raw += ' '
    }
  }

  const visitControl = (list: Control[], element: Element, block: Element) => {
    flush(block)
    const outside = { owner, closed, controlsOnly }
    const words = (element instanceof HTMLInputElement && labelsOf(element)[0]) || element
    for (const control of list) {
      control.owner = outside.owner
      if (control.option === null) readLabel(words)
      // Options, and buttons that are only a picture, have no words to highlight.
      const visible = isSpeakable(raw)
      if (!visible) {
        raw = control.label
        runs = []
      }
      const count = out.length
      flush(words, true)
      const label = out.length > count && out.at(-1)
      if (label) {
        label.control = control
        if (label.block.kind === 'text') label.block.control = { group: -1, readable: !words.closest(SKIPPED), visible }
      }

      const panel = panelOf(control).filter((node) => !placed.has(node) && !ignored.has(node))
      const isShown = isOpen(control)
      const isVisible = panel.some((node) => node instanceof Element && !isHidden(node))
      // One panel can serve many tabs. Then what it shows belongs to the one that's open.
      if (panel.length && (isShown || !isVisible)) {
        owner = control
        closed = outside.closed || !isVisible
        controlsOnly = false
        for (const node of panel) {
          placed.add(node)
          if (node instanceof Text) readText(node)
          else if (node instanceof Element) panel.length > 1 ? readPart(node, element) : visitChildren(node, node)
        }
        flush(panel.find((node) => node instanceof Element) ?? element)
      }
      owner = outside.owner
      closed = outside.closed
      controlsOnly = outside.controlsOnly
    }
  }

  /** A part of what a control shows. It's marked as placed, so go around that. */
  const readPart = (node: Element, block: Element) => {
    placed.delete(node)
    visit(node, block)
    placed.add(node)
  }

  visit(root, root)
  flush(root)
  return out
}

/** Hidden by itself, not by what's around it. */
const isOff = (el: Element) => getComputedStyle(el).display === 'none' || el.matches('details:not([open]) > :not(summary)')

const labelsOf = (input: HTMLInputElement): Element[] => [...(input.labels ?? [])]

const elementOf = (node: Node) => (node instanceof Element ? node : (node.parentElement as Element))

function latexOf(el: Element) {
  const tex = el.querySelector('annotation[encoding="application/x-tex"]')?.textContent
  const written = tex || el.getAttribute('alttext') || el.getAttribute('aria-label')
  const math = el.localName === 'math' ? el : el.querySelector('math')
  return (written || (math ? linear(math) : el.textContent) || '').trim()
}

/** Writes MathML on one line. Its plain text would turn x² into x2 and fractions into one number. */
function linear(el: Element): string {
  const parts = [...el.children].filter((c) => !c.localName.startsWith('annotation')).map(linear)
  if (!parts.length) return textOf(el)
  const [a, b, c] = parts
  switch (el.localName) {
    case 'msup':
      return `${a}^(${b})`
    case 'msub':
      return `${a}_(${b})`
    case 'msubsup':
      return `${a}_(${b})^(${c})`
    case 'mfrac':
      return `(${a})/(${b})`
    case 'msqrt':
      return `sqrt(${parts.join(' ')})`
    default:
      return parts.join(' ')
  }
}

function languageOf(pre: Element) {
  const names = `${pre.className} ${pre.querySelector('code')?.className ?? ''}`
  return /(?:language|lang|highlight-source)-([\w+#-]+)/.exec(names)?.[1] ?? ''
}

function readTable(table: Element, cells: Element[][]): Block {
  const labelled = table.getAttribute('aria-labelledby')
  const caption =
    table.querySelector('caption')?.textContent ??
    table.getAttribute('aria-label') ??
    (labelled && document.getElementById(labelled)?.textContent) ??
    ''
  return {
    kind: 'table',
    rows: cells.map((row) => row.map((cell) => clean(textOf(cell)).text.replace(/\.$/, ''))),
    hasHeader: tableHasHeader(table, cells),
    caption: clean(caption || '').text,
  }
}

function readPicture(el: Element): Block {
  const image = imageOf(el)
  const alt = image?.alt || el.getAttribute('aria-label') || el.querySelector('title')?.textContent || ''
  return {
    kind: 'image',
    url: /^https:/.test(image?.currentSrc ?? '') ? (image as HTMLImageElement).currentSrc : '',
    alt: clean(alt).text,
    caption: clean(el.closest('figure')?.querySelector('figcaption')?.textContent ?? '').text,
  }
}

const MAX_SIDE = 1280

/** Captures an image as the user sees it, including ones behind a login or drawn by scripts. */
export async function imageData(el: Element): Promise<string | null> {
  try {
    if (el instanceof HTMLCanvasElement) return toJpeg(el, el.width, el.height)
    const image = imageOf(el)
    if (image) {
      try {
        return toJpeg(image, image.naturalWidth || image.width, image.naturalHeight || image.height)
      } catch {
        // Images from other sites can be shown but not copied, unless their server allows it.
      }
      const response = await fetch(image.currentSrc)
      const bitmap = await createImageBitmap(await response.blob())
      return toJpeg(bitmap, bitmap.width, bitmap.height)
    }
    if (el instanceof SVGSVGElement) {
      const { width, height } = el.getBoundingClientRect()
      const drawing = new Image()
      drawing.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(standaloneSvg(el, width, height))}`
      await drawing.decode()
      return toJpeg(drawing, width, height)
    }
  } catch {
    // Out of reach from here. If the image has a public URL, the model can still open that.
  }
  return null
}

function toJpeg(source: CanvasImageSource, width: number, height: number) {
  const scale = Math.min(1, MAX_SIDE / Math.max(width, height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width * scale))
  canvas.height = Math.max(1, Math.round(height * scale))
  const context = canvas.getContext('2d') as CanvasRenderingContext2D
  context.fillStyle = '#fff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.drawImage(source, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/jpeg', 0.85)
}

/** Charts are usually styled by the page's CSS, which a detached copy would lose. */
function standaloneSvg(svg: SVGSVGElement, width: number, height: number) {
  const copy = svg.cloneNode(true) as SVGSVGElement
  const originals = svg.querySelectorAll('*')
  copy.querySelectorAll<SVGElement>('*').forEach((el, i) => {
    const style = getComputedStyle(originals[i] as Element)
    for (const name of ['fill', 'stroke', 'stroke-width', 'opacity', 'display', 'font-size', 'font-family', 'text-anchor']) {
      el.style?.setProperty(name, style.getPropertyValue(name))
    }
  })
  copy.setAttribute('width', `${width}`)
  copy.setAttribute('height', `${height}`)
  copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
  return new XMLSerializer().serializeToString(copy)
}

/** The place on the page of a span of a block's text. */
export function rangeOf(source: Source, { start, end }: Span): Range | null {
  const from = locate(source, source.map[start])
  const to = locate(source, source.map[Math.min(end, source.map.length) - 1])
  if (!from || !to) return null
  const range = document.createRange()
  range.setStart(from.node, from.offset)
  range.setEnd(to.node, Math.min(to.offset + 1, to.node.data.length))
  return range
}

function locate({ runs }: Source, raw: number | undefined) {
  if (raw === undefined) return null
  // Characters we inserted, like list numbers, belong to the text that follows them.
  const run = runs.find((r) => raw < r.at + r.length) ?? runs.at(-1)
  if (!run) return null
  const offset = run.from + Math.min(Math.max(0, raw - run.at), run.length - 1)
  return offset < run.node.data.length ? { node: run.node, offset } : null
}

/** The character of a block's text at a position on the page. */
export function charAt({ runs, map }: Source, node: Node, offset: number): number | null {
  const run = runs.find((r) => r.node === node && offset >= r.from && offset <= r.from + r.length)
  if (!run) return null
  const raw = run.at + offset - run.from
  const found = map.findIndex((at) => at >= raw)
  return found < 0 ? map.length - 1 : found
}
