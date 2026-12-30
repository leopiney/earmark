/** A readable part of the page. Text is already cleaned for speech. */
export type Block =
  /** `raw` is the text as written and `tag` the kind of element it's in. `tricky` text can't be spoken as written. */
  | { kind: 'text'; text: string; raw: string; tag: string; heading: boolean; tricky: boolean; control?: ControlInfo }
  | { kind: 'table'; rows: string[][]; hasHeader: boolean; caption: string }
  | { kind: 'code'; text: string; language: string }
  | { kind: 'image'; url: string; alt: string; caption: string }

/** Something on the page that may show more of it when pressed. The text of its block is its label. */
export interface ControlInfo {
  group: number
  /** It's text like any other if it turns out not to open anything. The label of a button isn't. */
  readable: boolean
  /** Its words can be seen on the page. Those of an option or a button with only a picture can't. */
  visible: boolean
}

/** Controls that do the same kind of thing, described for the model that decides what that is. */
export interface Group {
  id: number
  /** The kind of element: tab, button, option… */
  kind: string
  labels: string[]
  /** Other controls right next to it. */
  beside: string[]
  state: string
  before: string
  after: string
  /** What the page itself says it is, for when there's no model to ask. */
  declared: Way | null
  /** Only told apart by a number, like the dots under a slideshow. */
  numbered: boolean
  /** The first and last piece in the part of the page these controls belong to. */
  first: number
  last: number
}

/** What a control does for a reader. The rest is none of our business, and is never pressed. */
export type Way =
  /** Shows another part of the content in the same place. */
  | 'tabs'
  /** Opens the text that belongs to it. */
  | 'expand'
  /** Shows the rest of something that was cut short. */
  | 'more'
  /** Goes on to the next slide or step. */
  | 'next'

/** A block and where it belongs. Pieces come and go as parts of the page open and close, but keep their number. */
export interface Piece {
  id: number
  block: Block
  /** The control that shows it. */
  via: number | null
  /** It's on screen, or can be scrolled to. */
  shown: boolean
  /** It ends halfway, and a control may show the rest. */
  cut: boolean
}

export interface NewItem {
  id: string
  title: string
  lang: string
  /** Title of the page, given to the model as context. */
  page: string
  /** True when the user picked exactly one table, image or code block. */
  solo: boolean
  pieces: Piece[]
  groups: Group[]
}

/** What the page shows after a control was pressed. */
export interface Opened {
  /** What the control brought, in reading order. */
  own: Piece[]
  /** Everything that can be seen now. */
  shown: number[]
  /** What was there before and turned out to belong to another control. */
  replaced: number[]
  /** Controls that weren't there before. */
  groups: Group[]
}

/** A place in the queue: a character offset in the spoken text of one piece. */
export interface Place {
  item: string
  block: number
  char: number
}

export type Status = 'idle' | 'loading' | 'thinking' | 'playing' | 'paused' | 'ended' | 'error'

export interface PlayerState {
  status: Status
  error: { message: string; settings: boolean } | null
  items: { id: string; title: string; mine: boolean; seconds: number }[]
  at: { item: string; block: number } | null
  /** Keep the line being read at the same height. */
  follow: boolean
  /** The listener has scrolled to another part of the page. */
  away: boolean
  /** 0 to 1 across the whole queue. */
  progress: number
  secondsLeft: number
  rate: number
  /** What is happening on the page right now, such as "Opening “Benefits”…". */
  opening: string | null
}

/** What is being spoken right now. Ranges index into the block's text on the page. */
export interface Spoken {
  item: string
  block: number
  sentence: Span | null
  word: Span | null
  /** The narration itself, when its words aren't on the page. */
  caption: string | null
}

export interface Span {
  start: number
  end: number
}

export type PickMode = 'add' | 'add-more' | 'now'

/** What the frames of a tab tell each other while picking. The pointer can be in one and the keyboard in another. */
export type Signal =
  /** The pointer is over the sender now. */
  { do: 'point' } | { do: 'resize'; by: 1 | -1 } | { do: 'pick'; mode: PickMode } | { do: 'end'; picked: boolean }

export interface FrameStatus {
  id: string
  path: string
  picking: boolean
  hasSelection: boolean
  hasFocus: boolean
}

/** Page to engine, over the `earmark` port. */
export type ToEngine =
  | { type: 'warm' }
  | { type: 'add'; item: NewItem; now: boolean }
  | { type: 'toggle' }
  /** To a place in the text on the page. */
  | { type: 'jump'; to: Place }
  /** The listener opened something by hand. */
  | { type: 'pressed'; item: string; block: number }
  /** From the beginning of an item. */
  | { type: 'start'; item: string }
  | { type: 'skip'; by: 1 | -1 }
  | { type: 'remove'; item: string }
  | { type: 'clear' }
  /** Picking was cancelled, so stop waiting if there's nothing to read. */
  | { type: 'rest' }
  | { type: 'rate'; rate: number }
  | { type: 'follow'; follow: boolean }
  | { type: 'away'; away: boolean }
  | { type: 'image'; item: string; block: number; data: string | null }
  | { type: 'opened'; item: string; block: number; opened: Opened }

/** Engine to page, over the same port. */
export type ToPage =
  | { type: 'state'; state: PlayerState }
  | { type: 'spoken'; spoken: Spoken }
  | { type: 'image'; item: string; block: number }
  /** Press a control, unless it's open already, and tell what it shows. Only the approved groups may be pressed. */
  | { type: 'open'; item: string; block: number; way: Way; approved: number[] }
  /** Go back to the line being read. */
  | { type: 'return' }

/** One-off messages between the extension's own contexts. */
export type Internal =
  /** To every frame. `reached` has the paths of the frames Earmark runs in. */
  | { type: 'pick'; reached: string[] }
  | { type: 'read-selection'; frame: string }
  | { type: 'signal'; from: string; signal: Signal }
  /** From a frame. */
  | { type: 'pick-again' }
  | { type: 'unlock'; site: string }
  | { type: 'open-settings' }
  | { type: 'get-settings' }
  | { type: 'settings-changed' }
  | { type: 'save'; patch: { rate: number } | { follow: boolean } }
  | { type: 'toggle' }
  | { type: 'release' }

export const PORT = 'earmark'
