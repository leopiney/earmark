<div align="center">

<img src="public/icons/icon.svg" alt="" width="84" height="84">

# Earmark

**A Chrome extension that reads any part of a page aloud.**<br>
Press the button, click a section, listen.

[Install](#install) · [Use](#use) · [Privacy](#privacy-and-cost) · [How it works](#how-it-works) · [Develop](#develop)

</div>

![Picking a section with three tabs. Earmark highlights each word as it reads, and opens the tabs one after another.](docs/demo.gif)

- **Pick anything.** A paragraph, a whole article, a table or a section inside an iframe.
- **Follow along.** The word being read is highlighted, and the page scrolls with it. Click any sentence to continue from there.
- **Hear the hidden parts too.** Tabs, collapsed questions, "Read more" and slideshows are opened when the reading reaches them, and you can see what is being pressed.
- **Text made for listening.** Lists, symbols and formulas are said the way a person would say them. Tables, images and code are described.
- **Line things up.** Queue several sections, skip, pause, or change the speed.

## Install

You need Chrome 140 or newer and an [ElevenLabs](https://elevenlabs.io) account. A [Vercel AI Gateway](https://vercel.com/ai-gateway) key is optional, but most of the smart parts need it.

**1. Get the extension**

Download the `earmark-….zip` file (not "Source code") from the [latest release](https://github.com/leopiney/earmark/releases/latest) and unzip it into a folder you'll keep. Chrome runs it from there.

<details>
<summary>Or build it yourself</summary>

With a current version of [Node.js](https://nodejs.org) and [pnpm](https://pnpm.io):

```sh
git clone https://github.com/leopiney/earmark.git
cd earmark
pnpm install
pnpm build
```

The extension is now in the `dist` folder.

</details>

**2. Add it to Chrome**

1. Open `chrome://extensions`.
2. Turn on **Developer mode**, at the top right.
3. Press **Load unpacked** and choose the folder.
4. Pin Earmark from the puzzle icon in the toolbar, so its button is always there.

**3. Add your keys**

The settings page opens by itself. Later, find it by right-clicking the Earmark button and choosing **Options**.

- **[ElevenLabs](https://elevenlabs.io/app/settings/api-keys)** (required) is the voice. Give the key access to **Text to Speech** and **Voices** (read).
- **[Vercel AI Gateway](https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai-gateway%2Fapi-keys)** (optional) prepares text for listening, describes tables, images and code, and decides which buttons to press.

Pick a voice, and you're ready. If the list is empty, add a voice to your account from the ElevenLabs Voice Library first.

Without the gateway key, text is read as it is, tables row by row and images by their alt text. Only tabs and collapsed sections that are clearly marked up as such are opened.

**To update,** replace the files in the same folder and press the reload arrow on Earmark's card in `chrome://extensions`. Your settings stay.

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

## Privacy and cost

Earmark has no server, account or tracking of its own. It talks to two services, with your keys, and you pay them directly for what you listen to:

- **ElevenLabs** receives the text to be spoken.
- **Vercel AI Gateway** passes the text, tables and images you picked to a language model, and the names of buttons and tabs with a little of the text around them to a decision model. By default these are Google's `gemini-helium` and TypeSafe's `jev`. You can choose others in the settings, stop it from describing images inside articles, or leave the key out.

Nothing on a page is read or sent until you press the Earmark button or its shortcut there. Your keys are kept in this browser's extension storage, where web pages can't read them. Think twice before listening to something confidential: its text goes to these services.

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
pnpm test:e2e   # real browser, with stand-ins for ElevenLabs and the AI Gateway
```

The browser tests need Playwright's Chromium once: `pnpm exec playwright install chromium`. No keys are needed for any of the tests.

Issues and pull requests are welcome. For a page that isn't read well, a link to it helps most.

## Known limits

- PDFs and Chrome's own pages can't be read.
- Which buttons to press is a model's judgement, and now and then it's wrong. Turn off **Open tabs and collapsed parts** on pages where a stray click would matter.
- Earmark stops a page from navigating away while it presses something, but not a page that swaps its content without a real navigation. There, a wrongly judged "Next lesson" would go through.
- When an iframe from another site is as tall as its content, the page around it doesn't scroll along.

## License

[MIT](LICENSE)
