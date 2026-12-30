// A page is a tree of frames, each with its own copy of this script. Frames on other sites can't be looked
// into, but anyone may count them, and that's enough to agree on which frame is which.

/** The child numbers leading from the top page down to this frame, like `0.2.` */
export function framePath(): string {
  let path = ''
  for (let view: Window = window; view !== view.parent; view = view.parent) path = `${indexIn(view.parent, view)}.${path}`
  return path
}

/** -1 for frames inside a shadow root, which aren't counted. */
function indexIn(parent: Window, child: Window | null) {
  for (let i = 0; i < parent.length; i++) if (parent[i] === child) return i
  return -1
}

/** Whether Earmark runs inside a frame, given the paths of all the frames it runs in. */
export const isReached = (frame: HTMLIFrameElement, reached: string[]) =>
  Boolean(frame.contentDocument) || reached.includes(`${framePath()}${indexIn(window, frame.contentWindow)}.`)

/** The site to ask access for, or null when a frame has no address of its own. */
export function siteOf(frame: HTMLIFrameElement): string | null {
  const url = URL.parse(frame.src)
  return url?.protocol.startsWith('http') ? url.hostname.replace(/^www\./, '') : null
}
