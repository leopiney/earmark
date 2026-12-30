# Earmark

A Chrome extension that reads any part of a page aloud. Press the button, click a section, listen.

## Install

```sh
pnpm install
pnpm build
```

Open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked** and select `dist`. The settings page opens and asks for two keys:

- **ElevenLabs**, with access to Text to Speech and Voices (read). It speaks.
- **Vercel AI Gateway**. It prepares the page for listening: leaves out counters and labels, says lists, symbols and formulas naturally, and describes tables, images and code. Optional: without it, text is read as it is, tables row by row and images by their alt text. You can also turn it off for text only. It also decides which tabs and buttons to open, see below.

Keys are kept in this browser's extension storage. Web pages can't read them.

## Use

| To                               | Do                                                                                  |
| -------------------------------- | ----------------------------------------------------------------------------------- |
| Pick a section                   | Toolbar button or `Alt+R` (`⌥R`), then click. `↑` `↓` grow and shrink the selection |
| Read selected text               | Select it, then `Alt+R`                                                             |
| Queue several                    | Shift-click while picking, or press `Alt+R` again at any time                       |
| Read something now               | Alt-click while picking                                                             |
| Start from any sentence          | Click it, anywhere inside a queued section                                          |
| Play or pause                    | `Alt+P` or the player                                                               |
| Skip a paragraph, table or image | ⏭ in the player                                                                     |

The page scrolls along and keeps the line being read at the same height. Scroll a little to move it higher or lower. Scroll away and it leaves you there until you press the follow button in the player, which also turns this off.

**Hidden parts are opened for you.** When a section has tabs, collapsed questions, a cut-off text with "Read more", a slideshow, cards to flip or a list of options, Earmark opens each one when the reading gets there. A pointer on the page and the player show what it is pressing. Picking only what a tab shows includes the other tabs. Click a tab yourself and the reading goes there. Links, forms, menus, quizzes and buttons that save, send, copy or buy are left alone, and so are tabs that show the same thing in another version, such as npm and pnpm. Turn it off in the settings under **Open tabs and collapsed parts**. Selected text is read as it is, without opening anything.

Change the shortcuts at `chrome://extensions/shortcuts`.

Sections inside iframes work the same way. If an iframe comes from another site, click it while picking and Chrome asks whether Earmark may read that site. It asks once per site, and you can take the access back at `chrome://extensions`.

## How it works

- `src/content` runs in the page. It finds what you point at, splits it into blocks (`extract.ts`) and highlights what is being read. Every spoken character maps back to its place in the DOM, which is what makes word highlighting and click-to-start work.
- Every frame of the page runs its own copy of `src/content`, so highlights and clicks work inside iframes. Only the top frame shows the player. While picking, the frames tell each other through `src/background.ts` where the pointer is, which keys were pressed and when to stop.
- `src/offscreen` is the engine, in an offscreen document so audio survives tab switches. `engine.ts` owns the queue, `script.ts` turns blocks into passages, `eleven.ts` records them and `voice.ts` plays them.
- `src/background.ts` wires the two together and is the only part besides the settings page that reads the keys from storage.

**Starting fast.** The ElevenLabs socket opens while you are still picking. Ordinary sentences are read as they are and never wait for the language model. Tables open with their caption and column names while the model writes the rest, and its answer is spoken sentence by sentence as it streams. Only about 700 characters are recorded ahead, so skipping wastes little.

**Preparing text.** `section.ts` sends consecutive text blocks to the model as numbered elements with their tag, about 3,000 characters at a time, so it can see that "01" is a counter or that a list is a series of steps. It answers per element, and may leave out what only makes sense on screen, but not whole paragraphs. `align.ts` then matches the words it wrote with the words on the page, which keeps highlighting and click-to-start working. If the model fails, the text is read as it is.

**Opening parts of the page** takes three steps:

1. `controls.ts` finds everything that might open something, and rules out what must never be pressed, such as links and form buttons.
2. `decide.ts` asks a decision model, [Jev](https://vercel.com/docs/ai-gateway/modalities/decision), what each group of controls does, given its labels and the text around it. It answers with probabilities in about 0.3 seconds, for around $0.00002 a question. A control is pressed only if it's at least 70% likely to show more of the page. If the model can't be reached, only tabs and collapsed sections that are marked up as such are opened.
3. `reading.ts` presses it and compares the text on the page before and after, so it works however the page is made. What turned up goes into the queue right after the control. While it is pressed, the page can't navigate away.

The name of a tab is spoken while it opens, which hides most of the wait. Text that is already in the page but hidden is prepared and recorded ahead.

**Eleven v4 Turbo** is only served by the Text to Dialogue WebSocket, so the extension uses its multi-context variant with one context per passage. v4 treats `[brackets]` as audio tags and `/slashes/` as phonetics, so `src/shared/text.ts` removes both from page text.

## Develop

```sh
pnpm dev        # rebuild on change, then reload the extension
pnpm check      # types and lint
pnpm test       # unit tests
pnpm test:e2e   # real browser, mocked ElevenLabs and AI Gateway
```

Known limits: PDFs and Chrome's own pages can't be read. The page can't be kept from moving on when it swaps its content without a real navigation, so there a wrongly judged "Next lesson" would go through. When an iframe from another site is as tall as its content, the page around it doesn't scroll along.
