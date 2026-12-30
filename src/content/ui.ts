type Child = Node | string

/** Creates an element. Attributes that are functions become listeners for the user's own events, not the page's. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attributes: Record<string, string | boolean | ((event: Event) => void)> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  for (const [name, value] of Object.entries(attributes)) {
    if (typeof value === 'function') el.addEventListener(name, (event) => event.isTrusted && value(event))
    else if (typeof value === 'boolean') el.toggleAttribute(name, value)
    else el.setAttribute(name, value)
  }
  el.append(...children)
  return el
}

const PATHS = {
  play: 'M7 4.5v15l12-7.5z',
  pause: 'M7 5h3.5v14H7zM13.5 5H17v14h-3.5z',
  back: 'M18 5.5v13L8.5 12zM6 5.5h2v13H6z',
  next: 'M6 5.5v13l9.5-6.5zM16 5.5h2v13h-2z',
  add: 'M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6z',
  close: 'M6.4 5 12 10.6 17.6 5 19 6.4 13.4 12l5.6 5.6-1.4 1.4-5.6-5.6L6.4 19 5 17.6l5.6-5.6L5 6.4z',
  follow: 'M4 5h16v2H4zM4 11h8v2H4zM4 17h6v2H4zM16 10h2v6.2l2.1-2.1 1.4 1.4L17 20l-4.5-4.5 1.4-1.4 2.1 2.1z',
  queue: 'M4 6h16v2H4zM4 11h16v2H4zM4 16h10v2H4z',
} as const

export function icon(name: keyof typeof PATHS) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  path.setAttribute('d', PATHS[name])
  svg.append(path)
  return svg
}
