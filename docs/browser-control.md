# Browser control: agents that can see, click, and debug

An agent can open a page, look at it, click it, type into it, read what it
logged and what it fetched, and reach any DevTools method the tools do not
model — in the Browser pane or a separate browser window. Seventeen
tools, one service, two engines behind the same interface. The person keeps
the say over which sites it may use, and takes the browser over for the steps
only they should do.

## Why it exists

The Browser plugin could *read* the web (`/browse`, page text, a history
panel), but no agent could **drive** a browser: open the thing it just built,
look at it, click it, press its keys. Verifying a web game meant you did
the looking. That is not a gap in a feature; it is the difference between an
agent that can finish a web task and one that hands it back half done.

Six tools bought that. They did not buy the second half: an agent that builds a
web app and cannot read the console it just filled with errors, or see the
request that 500'd, is doing the work with one eye shut. So the surface is now
the protocol's own shape — input, the DOM, console, network, emulation — with a
passthrough for everything not worth a method of its own.

## The tools

Registered by the Browser plugin, which is
[built in](../packages/plugins/src/browser.ts) — an agent that has to install
something before it can look at the page it just built has already lost the
turn.

| Tool | Does | Returns |
| --- | --- | --- |
| `browser_open {url}` | starts or reveals a browser, navigates | title/url + screenshot |
| `browser_screenshot {fullPage?, ref?, shot?, saveAs?}` | looks — viewport, document, or one element | title/url + screenshot |
| `browser_read_page {format?, query?, filter?}` | the page as named parts with `ref_N` handles, or as text | text |
| `browser_click {ref\|x,y, button?, count?, modifiers?}` | mouse press+release | screenshot after settle |
| `browser_pointer {action, …}` | hover · scroll · press · drag · pinch | screenshot after settle |
| `browser_key {key or keys, holdMs?, count?, modifiers?}` | keyboard (`Enter`, `ArrowLeft`, `⌘A`…) | screenshot after settle |
| `browser_type {text, ref?, submit?}` | types a string into a field | screenshot after settle |
| `browser_steps {steps, shot?, saveAs?}` | run actions in order on the same tab | one line per step and requested pictures |
| `picture_compare {pictures, labels, markChanges?, saveAs?}` | make a grid from saved picture ids or names | saved sheet and optional change measurements |
| `report_play_finding {title, steps, where, confidence, pictures?}` | record an observation with saved picture ids or names | play report |
| `browser_fill {ref, value}` | sets a control — text, select, checkbox | screenshot after settle |
| `browser_page {action, …}` | back · forward · reload · wait · emulate · pdf · upload | screenshot after settle, plus the measured size for emulate, or the saved path for pdf |
| `browser_console {onlyErrors?, pattern?}` | what the page logged, and what the browser logged about it | text |
| `browser_network {urlPattern?, requestId?}` | what the page fetched; one body in full by id | text |
| `browser_evaluate {expression}` | reads page state (a score, a DOM fact) | JSON text |
| `browser_cdp {method, params}` | any DevTools method at all; `events: true` reads the raw stream | JSON text (or text for events) |
| `browser_close` | closes the driven browser | text |
| `browser_sign_in {username?, shot?}` | asks to use a saved account on the current site | kinds filled, site, username, resulting page and optional screenshot |
| `browser_handoff {reason}` | gives the browser to the person for a sign-in, a CAPTCHA, a code or a payment, and waits | text, once they hand it back |

### Saved pictures

Set `saveAs` to a short name such as `landing` to keep a PNG and get its
id and path. On `browser_steps` the name applies to all returned pictures.
Multiple steps and multiple frames get numbered suffixes. A step can supply
its own name. A step with no pictures saves nothing.

For example, call `picture_compare` with
`{"pictures":["before","after"],"labels":["Start","After jump"],"markChanges":true}`.
Choose 2–9 ids or names in this conversation and one label per
picture. Labels appear below each picture in uppercase, up to 48 letters,
digits, spaces or simple punctuation. The sheet keeps native pixel sizes,
up to 24 million pixels total. Its default name is `comparison`.

Use the same names in `report_play_finding`, for example
`"pictures":["after","comparison"]`. Both tools accept a mix of ids and
names. If a name is unknown or ambiguous, the error identifies it and
lists the conversation’s saved names. Use the id from the capture when
names repeat. Reports store ids, so reusing a name later keeps the
original evidence attached.

For two equally sized pictures, `markChanges` draws up to eight merged
outlines on the second picture in the sheet. The originals stay unchanged.
`boxes` uses top-left pixel coordinates and dimensions. `changedShare` is
the fraction of pixels where any channel changed by more than 12 out of 255.
Other layouts return a plain sheet.

### Trying a moving page

For example, send this to `browser_steps` to move diagonally, jump and
check the score. Each step uses the fields of its matching tool.

```json
{
  "steps": [
    { "kind": "key", "keys": ["w", "d"], "holdMs": 2000, "frames": 4, "intervalMs": 400 },
    { "kind": "key", "key": "space" },
    { "kind": "wait", "ms": 250 },
    { "kind": "evaluate", "expression": "score" }
  ],
  "shot": "small"
}
```

Use 1 to 20 steps within 45 seconds, including time waiting for permission.
The kinds are `key`, `pointer`, `click`, `type`, `wait`, `evaluate` and
`screenshot`. Wait for `ms` milliseconds or use the page wait conditions
`selector`, `gone` or `text` with optional `timeoutMs`. A failed step,
including a condition that times out, ends the list. The answer names the
step and the reason and keeps earlier results. Each step checks the current
site again. A new site can raise a new question. Evaluate needs developer
access and masks only saved sign-in secrets. Upload and file commands stay separate.

- Give `browser_key` either one `key` or a `keys` list. Keys go down together,
  stay down for `holdMs` and come up in reverse order. Modifiers surround
  the hold. There is no automatic repeat. Use `count` for separate presses.
- For `browser_pointer`, aim with a `ref` or full screenshot `x` and `y`.
  Use `action: "press"` with `holdMs`, or `action: "drag"` with `toRef`
  or `toX` and `toY`. `durationMs` sets travel time (128 ms by default).
  A drag holds at its destination for `holdMs`. Add `touch: true` to either
  gesture for one finger. A pinch always uses two fingers, initially 64 CSS
  pixels apart around the target. Set `scale` to 2 to double the distance
  or 0.5 to halve it over `durationMs` (300 ms by default).
- Allow up to 30 seconds of movement and holding together per action,
  including repeats. Stop, hand-off, navigation or a closed tab ends
  a hold. The desk tries to release every input on the original tab.
- On a single key hold, press, drag or pinch, ask for `frames` at
  `intervalMs` (default 100 ms), up to 12 across the call. The first
  capture starts with the hold or movement. Each small frame gives elapsed
  time when the desk received it. A busy capture skips slots. The answer
  reports missing frames and releases on time without waiting for a picture.

Every tool that returns a picture accepts `shot`. The default `"full"`
keeps full screenshot pixels. `"small"` fits the long edge within about
640 pixels and reports the factor to multiply by before aiming.
`"none"` skips the automatic picture. A sequence takes one at the end,
unless its last step already took one. Override `shot` on any step to choose
its picture. Explicit screenshot steps and motion frames work even with `shot: "none"` on the sequence. Use a full viewport
picture or a ref to aim after a document or element crop.

Input and emulation use the driven tab in place. A hold and its frame timer
run on the host, independently of the page’s own animation and timers.

### Two ways to aim, and the second is better

A screenshot plus pixels is how a model looks at a page you designed.
`browser_read_page` hands the same page back as an accessibility-shaped
outline whose interactive parts carry handles:

```
- document "Harness CDP check" url="http://127.0.0.1:51999/"
  - heading "Sign in" level=1
  - textbox "Email address" [ref_1] value=""
  - combobox "Plan" [ref_2] value="free"
  - checkbox "I agree" [ref_3] unchecked
  - button "Sign in" [ref_4]
  - link "Read the docs" [ref_5] href="#docs"
```

Every pointer tool takes a `ref`: no measuring, no Retina arithmetic, and a
click that fails says *which* element went missing rather than landing on
whatever moved into those pixels. Pixels remain for what refs cannot express —
a canvas, a map, a game.

### A password is not part of the answer

One field never carries its value into that outline. A read of a page is not a
considered act — an agent runs it on arrival, before it knows what the page is
— so a filled password box would put the password in the model's context, in
the transcript on disk, and in the logs of whatever service answers the turn.
None of those can be un-said. From a sign-in page served over HTTP:

```
- textbox "Email" [ref_1] value="ada@example.com"
- textbox "Password" [ref_2] secret filled
- textbox "One-time code" [ref_4] secret filled
```

`secret` marks the field; `filled` or `empty` says whether anything is in it,
which is what you read off the dots and what a screenshot has always
shown. There is no stand-in value: a `value="(hidden)"` would put a lie in the
slot every other line uses for the truth. Chrome's own accessibility tree says
the same thing — role `textbox`, flagged *protected*.

A field is secret when it is `type="password"`, or when its `autocomplete`
carries `current-password`, `new-password`, `one-time-code`, `cc-number`,
`cc-csc`, `cc-exp`, `cc-exp-month` or `cc-exp-year`. The attribute matters on
its own: an OTP box and a card number are both usually `type="text"`, and
would read as ordinary textboxes otherwise. `cc-name` and `cc-type` are not on
the list — a cardholder's name and the word "Visa" are not the secret.

An unlabelled secret field is reported with **no name** rather than with its
own contents, because a `<textarea>` keeps its value in a child text node and
the accessible name would otherwise hand over exactly what the `secret` bit
beside it withheld. A `browser_page {action:"wait"}` will not take a selector
carrying a `[value=…]` predicate either: asked once a letter, that spells out
a server-rendered value one true/false at a time.

`browser_network` redacts the same way in the one place a URL can carry a
credential — the values of query parameters named like one (`code`, `token`,
`api_key`, anything ending `_secret`) are replaced, and the parameter names
stay, because an agent debugging a request needs to know what was sent.

`browser_fill` and `browser_type` still write into these fields — signing in is
the point — and `browser_fill` reports `{secret, filled}` instead of echoing
back what it wrote.

Developer tools can read field values. Console messages and network bodies
can contain them too. For [saved sign-ins](#saved-sign-ins), the host applies
an additional mask to every Browser tool's text, including errors.

**Coordinates are screenshot pixels; references are not.** `browser_click
{x,y}` divides by the page's own `devicePixelRatio`, so a model clicks where it
was shown to click on a Retina display as well as a 1× one. A `ref` is resolved
by the page and comes back in CSS pixels already — dividing it a second time
would click at half the distance, which is a test in
`packages/cordis-host/test/browser.test.ts` rather than a comment.

**The tree is a DOM walk, not `Accessibility.getFullAXTree`.** CDP's own answer
returns `backendNodeId`s that must be resolved through `DOM.resolveNode` before
anything can be clicked, go stale on the next mutation, and cost three round
trips per interaction. A walk of the live DOM answers in one
`Runtime.evaluate`, keeps the element itself rather than a number standing for
it, and reads the same ARIA. The AX tree is still one `browser_cdp` call away
for anyone who wants it — that is what the passthrough is for.

References live on `window.__hdRefs`, in the page. A navigation destroys them
with the document, so a stale ref fails loudly instead of resolving to whatever
now holds that index.

### Console and network

`browser_console` reports three things as one list: `console.*` calls,
uncaught exceptions, and the browser's own `Log` entries — a blocked
mixed-content load, a CSP refusal, a 404 for a stylesheet. The last of those
never reaches `console.log` and is usually what explains a blank page.

Electron's own security warning is filtered out by source URL. It is logged
into the pane guest's console by the shell, and reporting it as something the
page said would send an agent hunting a CSP bug in code that has none.

`browser_network` is one row per request, folded from its four events, with the
request id that `browser_network {requestId}` turns into the response body.
The id has to be one the page open now made: an id kept from an earlier page
is refused, because that body is the earlier site's, and the call was asked
about the page in front.

**Events are pulled, never pushed.** CDP pushes console and network events, and
a plugin runs in a child process reached by request and reply. The obvious
design is a reverse notification lane; that means a second direction on the
wire, a buffer at each end, and a child paying for events no plugin ever reads.
Instead the engine keeps a ring buffer and the service drains it on demand —
one direction, one buffer, and a turn that never asks costs nothing. An engine
that cannot subscribe at all says so by name rather than returning an empty
list, because "the page logged nothing" is a different claim from "I cannot hear
it".

**Plugins never see CDP** — except through the one door marked as such. The
service is `ctx.browser` in the plugin host (`cordis-host`), behind a manifest
permission `browser: true`, the same shape as `ctx.http` (host-gated) and
`ctx.shell` (no shell interpretation). Every operation carries a mandatory
timeout, because a hung page must not hang a turn.

`browser_cdp` is that door: any method, any parameters. It is not a hole in the
permission model — everything above is the same protocol, and a plugin that may
click a page may already read it — but it does mean `browser: true` grants the
*browser*, so the consent string says so in those words: "Open and control a
browser on this machine, and read its pages, console and network activity".
When an agent uses it, the person is asked first, as full developer access to
the conversation's browser (below).

## The engine

The browser service only ever spoke DevTools Protocol, so the transport is a
`BrowserEngine` (`packages/cordis-host/src/browser.ts`) with two
implementations. The seventeen tools do not know which one is behind them.

**The pane's `<webview>`, over `webContents.debugger`** — the desktop shell
(`packages/desktop/electron/browser-engine.mjs`). The pane names its guest by id
over IPC once `dom-ready` fires; main attaches the debugger and answers
`Page.navigate`, `Page.captureScreenshot`, `Input.dispatchMouseEvent` and
`Runtime.evaluate` from it.

**Your own Chrome, over a WebSocket** — headed and visible, so you watch the
agent drive rather than watching a streamed imitation. No bundled browser and
no new dependency: Node ≥22 has a WebSocket client, and Chrome writes
`DevToolsActivePort` when started with `--remote-debugging-port=0`. A
dedicated profile directory keeps the agent out of your own Chrome profile,
cookies included. Kept, that profile lives in the desk's own state directory
(`<HARNESSDESK_HOME>/browser-profile`, named by the host); not kept, it is a
directory made for that browser and removed with it.

**`Page.printToPDF` is answered by the shell.** Headed Chromium does not
implement the method — through the pane's debugger it answers "wasn't
found" — so the desktop engine prints the guest itself
(`packages/desktop/electron/pdf.mjs`) and returns the protocol's own `{ data }`.
A separate Chrome window cannot, and the tool says so in words rather than in
that error.

**Across the process boundary.** The built-in Browser plugin runs in-process.
Installed plugins use the same browser service through the supervised child
host's forwarding interface. The service uses the desktop shell's engine when
running inside the app, and starts Chrome otherwise.

**Guest isolation.** `webviewTag` is on for the one window; guests get no
preload and no Node (re-asserted in `will-attach-webview`), a partition of
their own (one per conversation or kept lane, `persist:harnessdesk-browser`
for the default browser), and only `http(s)`, `file` and
`about` sources. Guests carry `allowpopups`, because without it Chromium never
consults the shell's window-open handler at all — and that handler is the
whole mechanism: it denies every window and routes the URL to a tab here or
to the OS browser, so no popup is ever made. The web build has no webview and
falls back to a sandboxed iframe, with Chrome behind the tools.

## The Browser pane

The globe in the top-right of every conversation header — and *Show Browser*
in the palette — opens the pane beside the conversation, with back, forward,
reload and an address bar. Since 0.5.4 each conversation has a browser of its
own — its own tabs, cookies and sign-ins, even when conversations share a
checkout — and a kept isolated lane has one for the lane. The host names the
profile from the conversation (`packages/server/src/host.ts`) and refuses one
that no known conversation or kept lane owns; the shell maps it to a partition
(`packages/desktop/electron/browser-scopes.mjs`). A browser with no
conversation behind it uses the default one. A Seat tile can display its
conversation's browser.

**A tool can open it.** When an agent calls `browser_open` and no pane is open,
the shell opens one and waits for the view to load; `browser_close` asks for it
to go. A pane you close is gone until the next call.

### Which tab the tools drive

With one tab the question does not exist — driven and visible are the same
page, which is the promise the pane was built on. With several they can come
apart, and the failure is not theoretical: Chromium suspends timers and stops
rasterising a `<webview>` that is not on screen, so a tool that screenshots a
hidden tab gets a frozen or blank frame.

So the agent's tab is named, and it keeps painting:

> **The driven tab is a named tab. The agent works in it without taking the
> person's selection.**

One tab carries a `driven` mark (its agent's chip on the tab, `Browser tools
drive this tab` in its menu); the chip's light pulses while a turn is acting
there. `browser_open` navigates *that* tab. While the browser is the agent's
own — nobody has selected, added or typed into a tab — the tab comes to the
front for navigation. Input, pictures and sequences stay on the driven tab
without selecting or focusing it. Once you have a tab of your
own in front, it stays in front: the driven tab is laid out and painting
*behind* yours (`data-driven`: visible, under the active page, out of the
pointer's reach), so its screenshots stay live and nothing snaps away under
your cursor. A hand-off is the one exception — the agent's page is the one you
are asked to use, so it comes forward. A page you open yourself (the globe, a
link) goes to the driven tab and shows it. Closing the driven tab moves the
mark to its neighbour; there is always exactly one.

A browser that belongs to a conversation you are not reading is mounted but
parked out of sight, where Chromium draws nothing. For the length of a
screenshot the pane lays that tab out in the window, transparent and out of the
pointer's reach, and puts it back afterwards. The picture of its viewport is Electron's
capture, sized to the page's own pixels: CDP takes seconds over a tab just
brought back. CDP is asked only for what lies beyond the viewport, and only
once the page has drawn a frame, since a capture left waiting on a page that
draws none keeps its own scale on that page. If the page still cannot be drawn
(the window is minimised, say), the tool says to bring the window and that
conversation's browser on screen and ask again.

The alternative — driving whichever tab happens to be active — was rejected: it
makes an agent's turn depend on where your attention was three seconds ago.

### Device sizes

`Responsive` (the page fills the pane), `Mobile 375 × 812`,
`Tablet 768 × 1024`, `Desktop 1280 × 800` — per tab, not per pane, so the docs
can sit at desktop width while the app beside them is a phone.

A preset **sizes the guest's own box** rather than emulating one. The
`<webview>` element is given the device's width and height and centred on a
letterbox; if the pane is narrower than the device, the whole element is scaled
down with a CSS transform. The guest genuinely has that viewport, so
`Page.captureScreenshot` returns exactly those pixels and
`Input.dispatchMouseEvent` coordinates need no correction — the tools did not
have to learn about devices at all. The visual scale is a compositor transform,
so your clicks hit-test correctly through it too.

All presets resize the live page, keeping its state and navigation history.
Mobile also sets a phone user agent. Use **Reload** if the site chooses its
layout when the document loads. Tablet, Desktop and Responsive use the default
user agent. The presets control viewport size and user agent, while touch
emulation is a separate tool option.

`browser_page {action:"emulate", width:916, height:576}` sizes the open
driven tab the same way. Each supplied dimension must be a whole number from
1 to 4096 CSS pixels. Leave out an axis to keep its current size. The tool
waits up to two seconds for the page to report the requested viewport after
the pane acknowledges the change. It reports the size and any fit percentage.
Fitting the page leaves screenshot pixels and click coordinates at full size.
Where the display is dense, the answer also gives the screenshot's own size,
because a click is aimed in those pixels rather than the page's.
The separate browser window continues to size pages through its device
metrics override and reports its measured viewport.

**Device sizes** shows the custom size. The layout saves it with the tab and
its previous preset. Pick any preset to take over the tab's size. Emulation
with `reset:true` clears the custom size and reports the preset or responsive
size now in effect. A later preset choice stays in effect when the agent resets.
Custom sizes start at 100% page zoom. You can zoom the custom page as usual,
and the previous preset keeps its own zoom when restored.
The emulation options also support `mobile`, `deviceScaleFactor` and `touch`.

In the pane, the raw `Emulation.setDeviceMetricsOverride` and
`Emulation.clearDeviceMetricsOverride` commands use the same sizing path.
The set command accepts `width`, `height`, `mobile` and `deviceScaleFactor`.
An omitted or zero dimension keeps that axis at its current size.

### Annotating: pointing at the thing you mean

The gesture is the same wherever you have met it: rather than describing which
element is wrong, point at it. Comment on an element, drag a region, or draw
freehand over the page. The pane does all three.

The **✎ button in the address row** turns it on, and a bar appears under that
row — the find bar's twin, and there for the same reason: a control drawn over
the page hides the very thing it is about.

| Tool | Gesture | What it records |
| --- | --- | --- |
| Comment | hover highlights an element, click it | its own words, a CSS path, where it sits in the viewport |
| Comment | drag across empty space | the region's size and position |
| Draw | drag to draw | the strokes, and where they were made |

Each mark takes a comment inline — Enter commits it, Shift+Enter starts a new
line, Escape drops it — and
wears a number. **Add to message** hands them to the composer as a **chip**,
beside the page's own picture of them: the text box holds what you typed and
nothing else, so a block of envelope is never pasted into it for you to scroll
past or delete around. The chip quotes the first comment and counts the rest
(**Page comment: "…"**, **Page comments: "…" and 2 more**). Hover for the
first lines or open the chip to read the full note. You can remove it like any
other attachment. On send it goes as a `<context source="Page annotations">`
block — the transcript's
folded "Context added · Page annotations" row beside the sentence you typed.
While the picture waits in the composer, its notice says it goes with the next
message and is not kept if the app restarts before then.
The block is shaped the way models are already used to receiving this, because
a familiar shape is read correctly more often than a better one nobody has
seen. An agent that
says it takes no images gets the block alone, with a line saying the picture was
not attached rather than a reference to a picture that is not there.

The overlay lives **inside the guest page**, injected by `executeJavaScript`
([`lib/annotate.ts`](../packages/ui/src/lib/annotate.ts)), for a reason worth
stating: a `<webview>` is opaque to the window around it, so an overlay drawn
in the renderer could paint over the page but never know what is under the
pointer. Putting it in the page also makes the picture free — `capturePage`
photographs the marks because by then they *are* the page — the same reason a
marked-up screenshot works anywhere else.

Three things follow from that, and each is deliberate:

- **The marks follow the page.** An element is re-measured rather than
  remembered, so reflow cannot leave a box pointing at whatever slid into its
  place; regions and strokes are held in page coordinates and offset by the
  scroll.
- **A reload does not end the mode.** The overlay goes down with the document
  it was in; the pane notices within a tick and puts it back, because the mode
  belongs to the pane and not to the page.
- **Leaving takes it down.** Switching tabs, leaving the mode, or closing the
  pane removes the overlay in the page it was put up in — a page left dressed
  for annotating would swallow every click in a pane nobody is annotating in.
- **What the overlay handles stays in it.** A key or a click that lands in
  the overlay — the comment field, its save button, the layer over the page —
  stops there, and so does the key-up of the Enter that saved a comment: a
  page that starts on Enter or a click must not start under the comment.
- **The comment reads back whole.** The field grows with what is typed, up
  to five lines, then scrolls. Its button says **Add comment**: Enter keeps
  the comment, Shift+Enter starts a new line. Nothing goes to the agent until
  the person sends their message.
- **The field keeps the interface's size.** A page fitted smaller than its
  size (a device preset) is scaled whole; the pane tells the overlay how far,
  and the comment field and the mark numbers grow by the inverse, so they read
  like the toolbar above them. The marks themselves stay with the page.
- **Any tab of the pane takes it.** The shell runs the overlay in a tab it can
  prove is the pane's — a `<webview>` of this window in a partition the pane
  attached — not only in the tab an agent drives. A person's own tab is the
  pane's too, and Comment there opens its editor the same way.

### The pane's settings

The `⋮` menu, in the order that reads best rather than the order they were
built:

| Row | What it does |
| --- | --- |
| Save screenshot… | captures the active tab through the debugger main already holds, and writes what the save dialog names |
| Send page to chat | the page as a picture (or its text, for an agent that takes no images) into the conversation's message box |
| Open developer tools | Chromium's own, on the active guest |
| Find in page · Zoom in · Zoom out · Actual size | ⌘F, ⌘+, ⌘−, ⌘0 — the find bar under the address row, and Chrome's own zoom ladder |
| Open in default browser | hands the current URL to the OS |
| Browser tools drive this tab | moves the driven mark to the tab on screen |
| Open links in Browser pane | whether a page's `target=_blank` opens a tab here or leaves for the OS browser |
| Persist sessions | whether a conversation's browser, and the default one, keep cookies and logins on disk or in memory only; a kept lane's browser is always kept |
| Clear browsing data | empties this browser's partition — cookies, storage and caches |

The menu takes the room under its trigger. A fixed 400px ceiling used to
scroll this list with half the window empty beneath it, and the last three
rows — the ones about cookies — were found only by people who noticed the
scrollbar (2026-09-06).

**Downloads.** A page's download goes where a browser puts it: the Downloads
folder, under the name the server gave, a second copy numbered rather than
the first replaced. A notice says where it landed and offers *Show in
Finder*; the shell reveals only files it saved itself. Before 2026-09-06 a
`<webview>` guest with nobody listening for `will-download` dropped the file
on the floor — no dialog, no file, no word.

**Keys, while the pane is the one you are in:** ⌘T, ⌘⇧T, ⌘W, ⌘L, ⌘F, ⌘R
(⌘⇧R without caches), ⌘+, ⌘−, ⌘0, ⌘[ and ⌘], ⌘1–9.
On Windows and Linux the three zoom keys are Ctrl with +, − and 0, inside the
page too; on macOS Control with them is the page's.

These are **application** preferences, stored beside `listPrefs` in `app/state`,
not layout state: which pages are open belongs to a workspace, but whether this
app keeps cookies is a standing answer.

Two things this menu deliberately does not offer. There is no auto-verify
toggle, because nothing here behaves that way. And there is no **Open file…**
picker, because the address bar already takes `file:///…`, which is the
capability. The list of sites an agent may use is not here either: it lives in
**Settings › Browser › Sites**, beside the other standing answers, and is
described under [Sites](#which-sites-an-agent-may-use) below.

### What persists

`{ kind: 'browser', tabs: [{ id, url, title?, device? }], active, driven }`
replaces `{ kind: 'browser', url }` in the layout, per workspace. A layout
written by the old shape is read as a single tab on that URL, so no one loses
their page to the upgrade.

## The person's say: sites, hand-offs, and one card

Until 2026-11-26 the pane said it had no site allowlist, and that was true:
access was gated once, at the plugin permission, and after that an agent's
browser tools reached any site. What the person saw depended on the agent. One
agent asked about every single call — forty asks to check a page — and the
others asked about none. Neither is a say over *where* the agent goes. So the
host now asks about sites, once each, for every agent alike, and the per-call
asks are gone.

### Which sites an agent may use

The first time a conversation's browser tool acts on a site, the person is
asked once: **"Allow *agent* to use example.com?"** Acting is everything that
touches a page: opening it, clicking, typing, filling, keys, the pointer, the
page actions, reading it, reading where it is and what it is called, and
taking a screenshot. The answers:

| Answer | Lasts |
| --- | --- |
| Allow for this turn | until this turn ends |
| Allow in this conversation | until the conversation closes |
| Always allow *site* (named, e.g. "Always allow example.com") | until the person removes it in Settings |
| Don't allow | this turn; the call fails with "The person did not allow example.com." |

Later calls on an allowed site go straight through. Two calls that reach a new
site at the same moment share one question. A site the person refused is
refused for every kind of access for the rest of the turn, without asking
again.

**A site is its host and port.** `http` and `https` are one site. A name in
another script is shown and kept in its ASCII form (`xn--…`), so a lookalike
cannot pass for the name it imitates. A `blob:` page belongs to the site that
made it.

**Files on this computer are one site,** asked about once, as "Allow *agent*
to open files on this computer?". They are not covered by the local default
below: a file can be anything on the disk, not the thing the agent just built.

**Pages that reach no site** — `about:blank`, `about:srcdoc` and `data:` — are
used without asking, and nothing past using them is allowed. Developer access,
an upload or a download on one is refused with: "Open a site first: developer
access, uploads and downloads need a site the person can answer for."

**Only pages are opened.** The browser tools open `http`, `https`, `file`,
`about:blank`, `about:srcdoc`, `data` and `blob` addresses, decided on the
parsed scheme, and refuse every other address with a sentence that says why:

- a `javascript:` address, in any spelling (`JAVA\tSCRIPT:`, a leading control
  character), would run code in whatever page is open, so the agent is pointed
  at `browser_evaluate`;
- `view-source:`, `chrome:`, `chrome-extension:`, `devtools:` and any other
  `about:` page are the browser's own;
- `ftp:` and every other scheme are not pages.

This holds whoever asks, the person's own commands included.

**Local sites are allowed without asking.** `localhost`, `127.0.0.1`, `[::1]`,
`*.localhost` and `*.test` are what an agent is usually checking: the thing it
just built. The local default covers using such a site and developer access on
its pages (`browser_evaluate`), and nothing else: files on this computer,
uploads, downloads and full developer access to the browser are asked about on
a local page too. The default is a switch in Settings, not a rule hidden in
code. Turn it off and local sites are asked about like any other.

**Three things are asked about on their own,** with the same four answers,
even on a site already allowed:

- a **download** the agent's turn starts (see below);
- a **file upload** (`browser_page {action:"upload"}`);
- **developer access on the site**: `browser_evaluate`, which runs the agent's
  own code in the site's pages and can read what they hold, a signed-in
  session included.

Allowing developer access on a site also allows the site. Blocking a site
blocks every kind of access to it.

**Full developer access to the browser is a question of its own.**
`browser_cdp` can call any DevTools method, and many of them reach past the
page: every tab, every site's cookies and storage, request interception, the
debugger, where downloads go. So it is not asked about per site. The question
is **"Allow *agent* full developer access to this conversation's browser? It
can read and change every site open in it, including sign-ins."**, and its
answers are *Allow for this turn*, *Allow in this conversation* and *Don't allow*.
The card names the **Page** — the address the call opens, when its params
carry one, or the page in front, read from the tab's history and never by
code in it — and the protocol **Call**; neither decides the grant, which is
the browser's. There is no *Always*: the answer lasts the conversation at most and is never
written down, so Settings never lists it. The raw event stream
(`browser_cdp {events: true}`) is the same access. Developer access on a site
does not reach it, and it is refused while the person has the browser. Without
it, an agent's reads of a page's events carry only what using the site shows;
with it, a plugin's reads carry the whole stream, in its own process or not.

**Downloads are asked about while the agent is working.** A download that
begins while a turn of the conversation that owns the browser is running is
the agent's, and is asked about; any other download is the person's own, and
never is. While the question is open the download is paused. *Allow* resumes
it; *Don't allow* cancels it; so does the turn ending or the question being
withdrawn. A question that is still open is not a refusal: the agent's client
being told to call again leaves the download paused, not cancelled. The
question names where the file comes from: the address's site, the site that
made a `blob:`, or, for a `data:` address, "a file the page made", which is
asked as *Allow for this turn* or *Allow in this conversation* and never kept.
In a separate window the desk drives the browser over DevTools and has no
download of its own to pause, so the browser saves the file aside, under its
download id, while the question is open; *Allow* moves it into Downloads and
*Don't allow* stops it and removes what arrived. A download nobody is asked
about lands there as soon as it finishes.

**A plugin that uses another plugin's tool is asked about on its own.** When a
tool runs for [another plugin](extending.md#using-another-plugins-tools), the
question starts with both names, as in "Asked by Release, through Word count",
and its answers are *Allow once* and *Don't allow*. Nothing allowed before
answers it, *Always allow* included, and *Allow once* lasts for that one call,
or for a download, for that one file: the same address downloaded twice is two
questions. Blocked sites stay blocked. A site refused
in this turn, to the agent or to another such call, is refused without asking,
even to a call that was allowed it before. Local sites open as for an agent. A
browser handed over for such a call comes back when the call ends.

**Settings › Browser › Sites** lists what has been answered for good: every
site always allowed and every site blocked, each with a *Remove* button, a box
to add one by hand, and the local-sites switch. The host keeps the list in
`browser-sites.json` in its state folder, so every window and every
conversation reads the same one. A file that cannot be read, or that does not
have the list's shape, is never read as the defaults in silence: it is copied
aside to `browser-sites.json.corrupt-<time>`, the reset replaces it in one
rename (so a reset the disk refuses leaves the damaged file where it was, and
it is never read as a first run with local sites allowed), the host logs it,
and the Sites
page shows a banner — *The standing answers were reset* — naming the kept file
until the person dismisses it. Every site is asked about again, local ones
included: the local-sites switch starts off, because the damaged file may have
been the one that turned it off.

The question goes down the same path as every other approval — the same card,
the same queue, the same "waiting on you" on the conversation's row
(`BrowserAccessGate` in `packages/server/src/browser-access.ts`).

### Where the say is enforced

The gate sits in the browser service itself (`packages/cordis-host/src/browser.ts`),
so it holds for every in-process route: the host's own tools, the desk's MCP
server and an agent's dynamic tools. Each call is admitted for the page it is
about to act in, read from the browser's own history (the committed entry), so
knowing which site to ask about needs no code run in the page.

**A confined plugin process is held to it by its parent.** A third-party
plugin runs in its own process and speaks raw DevTools to the browser through
the host (`packages/extension-host/src/supervisor.ts`). The process asks first,
as a courtesy, but the parent is the boundary: before it forwards an agent's
call it decides what the call reaches and asks the gate itself, whether or not
the process asked.

The classification is an allowlist: a method nobody has read is never waved
through as using a page.

| What the process sends | Asked as |
| --- | --- |
| `Page.navigate` | the site of the address it goes to |
| reading and operating the page: `Input.*` events and text, screenshots, the accessibility tree, reading the DOM, the page's history, a plain reload | the page's site |
| `DOM.setFileInputFiles`, or a drag that carries files | the page's site, and an upload |
| running code in the page (`Runtime.evaluate`, `callFunctionOn`, `compileScript`, `runScript`, `getProperties`, an isolated world, a reload with a script) or rewriting its DOM | developer access on the page's site |
| any other method: other tabs, the browser itself, storage and cookies, the network and its headers, a response body named by id (which says nothing of the document that made it), request interception, scripts that outlive the page, the debugger, streams, where downloads go | full developer access to the browser |
| collecting the events the page sent | the page's site; only its console and its requests come back, each request as its method, address (secrets hidden), status and type, never headers or cookies (`browserSiteEvents`), and only the document in front's: a confined plugin's parent cuts what the engine kept from an earlier page before returning it (`currentDocumentEvents`) |
| starting or closing the browser | nothing, but refused while the person has the browser |

A call sent to the page is not held to its top document. An isolated world can
be made in any frame the page holds, and a node or an object taken from a
frame's document belongs to that frame. So a call that reaches the page's
documents — running code, rewriting the DOM, putting files in it, or reading
its DOM, its accessibility tree or where its frames are — is also asked about,
with the same kinds, for each other site framed in the page
(`browserFramedRequests`). A frame on about:, data: or a blob: no site made is
the page's own or nobody's. A frame on one of the browser's own pages, or a
frame tree that cannot be read, takes full developer access to the browser.
Input, screenshots and the rest of using the page are asked about by the page's
own site, because they are the page as the person sees it, frames and all.

While the person has the browser, every call is refused. A host with no gate to
ask refuses a call that belongs to a conversation rather than letting it
through unasked (`browserCdpAccess` is the classification). One consequence is
deliberate: a confined plugin that reads a page by running code in it needs
developer access on a public site, because from outside the process its read
and any other code look the same. On a local site the local default covers it.

### Calls that belong to no conversation

Every agent call is either asked about for its conversation or refused with a
reason; none passes unasked.

| Route | What happens |
| --- | --- |
| An agent's dynamic tools, and the desk's MCP server with a conversation's token | asked for that conversation |
| The desk's MCP server with no token, an external client through the tool gateway, or a token the host no longer knows | refused: "Browser tools act only for an agent in a conversation, and this call does not belong to one, so it was not run." |
| A call whose browser has no owning conversation | refused with the same sentence |
| A seat in a lane profile | asked for the seat's conversation; its pane is the lane's, so a hand-off shows as a card |
| A confined plugin's tool | asked by the parent for the conversation its lease names |
| The Lead | has no browser route of its own; its Teams' seats are conversations |
| A command the person runs from the palette | the person's own, never asked about |
| Context reads and hooks | a plugin's own work, not an agent's call: not asked about, as the host's own reads are not |

### What each agent asked before, and asks now

| Agent | Before | Now |
| --- | --- | --- |
| Codex | nothing; its dynamic tools ran without an ask | the site question |
| Claude Code | every `mcp__harnessdesk__browser_*` call, in its default mode, as a card: Allow, Always allow (this tool), Reject | the site question; its per-call ask is answered by the host |
| Cursor | nothing; `--approve-mcps` | the site question |
| other ACP agents | whatever the agent's own policy says | the site question, and the agent's own asks unchanged |

The per-call ask is answered with the agent's own **one-call** approval, never
"always allow", and only for the `harnessdesk` server's browser tools. Each
answer is written to the audit log under the rule *desk browser tool: the site
is asked about instead*. No agent setting the person controls is changed: a
person who runs an agent in a stricter mode keeps it for every other tool.

An agent whose own client gives up on a tool call before a person could answer
is told to call again, and the question stays up. Cursor's client gives up
after about a minute, so a question it raises is held for 50 seconds per call.

### Saved sign-ins

In **Settings › Browser › Saved sign-ins**, choose **Add…**, enter a host or
URL, check the site shown, then enter the username and password. A one-time
code can be generated from an optional base32 setup key. The desktop must
have encrypted storage available. The row menu replaces a password or
removes the account. Removal leaves existing browser sessions open.

On the sign-in page, the agent calls `browser_sign_in`. It cannot specify
a site. If several accounts match, it chooses a username. The approval names
both site and account. **Allow once** covers one use. **Allow for this
conversation** covers that saved account until the conversation closes. You
can also deny, with or without a reason; a denial stands until the turn ends.
Like the other questions, the card stays up when the agent's client gives up
on a call: the agent calls again to keep waiting, and an answer given in
between is used by its next call. Other browser access waits while a sign-in
is asked or under way. With no matching account, use `browser_handoff` or add
one in Settings. If the keychain is open but no longer has the key an account was
saved with, the agent is told that it can no longer be read: remove it and add it again.

Only the built-in browser can use these accounts, on HTTPS or a local web
site. Sign-in is refused while the conversation has developer access on that
site or full browser access, and for the rest of a conversation in which the
agent has run code in that site's pages or had full browser access. This includes the default developer access on
local sites. Turn off **Allow local sites without asking** to ask separately
there. A later request for developer access warns that the agent could read
what a signed-in page holds.

The host checks the site and document before typing into visible, enabled
fields in the page or a same-site frame. A page or frame holding a password field
is the sign-in, and the username comes from that field's own form, never from
another form or frame; only when none has one is it a username or code step. It generates a six-digit code only
for a code field, then presses Enter on the last field filled. The result
reports what was filled and shows the page afterward. Check the page to see
whether sign-in succeeded.

For the rest of the conversation, Browser tool text replaces filled passwords
and codes with `••••`, including URL, form, JSON-escaped and base64 forms in
network bodies, page reads, scripts and protocol results. This is a backstop
for known values. It cannot cover arbitrary transformations. Screenshots are
unchanged. As with typing by hand, the site's own scripts can see the input.
Use only sites you trust.

### Handing the browser to the person

`browser_handoff {reason}` gives the browser to the person. Where the
conversation's own Browser pane is open and visible, the pane comes to the
front with a bar across its top: **"*Agent* needs you"**, the agent's reason
under it, and two buttons, **Return control** and **Cancel**. It is a notice,
not a dialog: the page underneath is the thing the person is meant to use.

Everywhere else the same question is an ordinary approval card with the same
two buttons, so it can always be answered: pages placed in the system browser
or a separate window, a seat's lane profile, the phone, the web build, and a
pane that is closed, hidden or showing another conversation.

The call waits until the person presses one, and the agent is told "The
person returned control." or "The person cancelled." While the person has the
browser, every other browser tool refuses with a sentence saying so, reading
where the page is and what it is called included, and so does full developer
access. The conversation's row shows it as waiting on the person, the same as
an approval. The tool's description tells the model to use it for a sign-in, a
CAPTCHA, a two-factor code or a payment, and never to ask for a password, a
code or card details in chat.

### One card for a stretch of work

An agent working a page makes a dozen small calls, and drawn one row each they
bury the sentences either side of them. In the conversation, consecutive
browser calls in a turn fold into **one card**:

- the latest screenshot as a thumbnail (only a picture the result carried
  inline; a link is never fetched for a thumbnail);
- the page's title, or its host;
- the number of steps;
- while a step runs, what it is doing: *Typing*, *Reading the page*, *Waiting
  for you*.

Once the stretch is over the card reads as a short headline: **"Opened
localhost:5173 · 6 steps"**, and how many steps failed, if any did. Opening it
shows every call exactly as it is drawn anywhere else. The card stays folded
while it runs, because a running stretch is the one most likely to grow.

Only the desk's own browser tools fold: the `harnessdesk` MCP server's, the
browser plugin's dynamic tools, and those an agent reports as built in. A
`browser_*` tool of any other MCP server is someone else's tool and stays an
ordinary row.

Page titles and addresses are the page's words, so the card sanitizes them
before drawing them (`packages/ui/src/lib/sanitize.ts`). The reading is
`readBrowserStretch` in `packages/ui/src/lib/browser-stretch.ts`, and the card
is `StepGroup` with a mark, a summary and a detail
(`packages/ui/src/components/BrowserStretch.tsx`).

### When a turn ends

When a turn ends, finished or stopped:

- a hand-off still waiting is released, as cancelled, and its bar or card goes;
- questions still open are withdrawn, and a download held for one is cancelled;
- *Allow for this turn* and *Don't allow* answers lapse;
- the pane's driven-tab "working" state clears.

Stopping a turn does the first two at once, so nothing the person was asked
holds the interrupt up, and the agent reads "The turn was stopped before the
person …". That holds for every stop: the window's Stop, a phone's, the Lead's,
a Team that stops or lets go of a Seat, and Escape on the computer-use overlay. The
turn's answers lapse when the turn has actually ended, so a stop the agent
refuses leaves them as they were.

When a conversation closes, *Allow in this conversation* lapses too, full
developer access with it. Only the answers in Settings outlive it.

### What this does not cover

- **The page can move between the read and the act.** A call reads where the
  page is, is admitted for that site, reads where the page is again, and then
  acts. The second read is what keeps a question the person took minutes over
  from authorising a site they were not asked about: a page that went to
  another site meanwhile (the person using the pane, a redirect, a timer) is
  asked about there before anything acts, and one that keeps moving is refused
  (`admitBrowserRequests`, in the service and in a confined plugin's parent
  alike). A call that needs several yeses puts them all to the gate once more
  after the last, so a site refused while the next was asked about stays
  refused. What is left is the moment between that last read and the act: a
  navigation the page starts in it can still land the act on a site that was
  not asked about. Closing that would mean pausing the page around every call;
  it is accepted, and the next call is asked about wherever the page has gone.
- **A page reaches what it reaches.** The say is over what the agent's calls
  do. An allowed page's own scripts, frames and requests go where the page
  sends them, as they would for the person.
- **Developer access is a whole site.** Once allowed on a site, the agent's
  code can read anything that site's pages hold; the withholding of secret
  fields above is not a lock on it.

## Which agents actually get the tools

Plugin tools reach an agent one of two ways, and neither is universal:

- **Codex** takes client-provided tools when starting a thread, so every plugin
  tool is projected as a dynamic tool
  (`packages/adapter-codex/src/capabilities.ts`).
- **ACP agents** are offered an MCP server when initializing a session — the
  `harnessdesk` bridge (`packages/mcp-tools`), which forwards to the host's tool
  gateway over a unix socket in the state directory. Filesystem permissions
  authorize socket access; the bridge needs no window wire token. Its
  environment carries a per-session caller token so tool calls retain
  conversation identity.

| Agent | Browser tools | Why |
| --- | --- | --- |
| Claude Code | **yes** | takes the MCP server |
| Codex | **yes** | dynamic tools at thread start |
| Cursor | **yes** | a generated plugin directory, passed as `--plugin-dir` with `--approve-mcps` |
| DeepSeek Harness | **yes** | takes the MCP server per session (DSH's own `dsh --profile acp`, since 0.1.2-alpha.1) |

The table is the four agents whose routes were measured (below). Every other
ACP agent is offered the same `harnessdesk` bridge when a session opens, and
whether it takes it is the agent's own answer: one that refuses `mcpServers`
still opens sessions, without the plugin tools, and the refusal is remembered
until a different build answers (`packages/adapter-acp/src/runtime.ts`).
OpenClaw is one that refuses ("ACP bridge mode does not support per-session MCP
servers"), so it has no browser tools. For the rest, what reaches the model has
not been recorded per agent; the runtime's `pluginTools` capability says only
that the bridge was offered and not refused.

**Cursor's route** (closed 2026-08-27): `cursor-agent` does not take an MCP
server in the session request, but it takes a *plugin directory* on the
command line, and a plugin declares MCP servers in its `.mcp.json` — the
marketplace layout, `.cursor-plugin/plugin.json` beside `.mcp.json`. The
bridge writes one per chat under the temp directory and every turn passes
`--plugin-dir` with `--approve-mcps` (print mode cannot show the approval
prompt, and the only server in the directory is the one HarnessDesk itself
offered). Your own `~/.cursor/mcp.json` is never touched — a bridge has
no business editing it, and a per-chat directory is inspectable and dies with
the temp tree. Verified against the live CLI: asked to list its `harnessdesk`
tools it named all 44, `browser_open` among them, and a `git_status` call went
CLI → generated plugin → `mcp-tools` bridge → unix socket → tool gateway and
came back with the gateway's real answer.

**DeepSeek Harness's route, now** (2026-09-25): DSH's own ACP server,
`dsh --profile acp`, mounts the `mcpServers` a session request offers on that
session's agent, so DSH takes the MCP server the way Claude Code does, and each
conversation's bridge carries its own caller token. The composition route below
is retired: a server composed once is shared by every DeepSeek conversation,
so its board calls cannot say which conversation made them and the board
refuses them as unattributed. What follows is kept as the record of how the
route was first opened.

**DeepSeek Harness's route** (closed 2026-08-27): its ACP layer still refuses
a non-empty `mcpServers` outright (`packages/acp/acp/src/index.ts`, in DSH's
own tree), and that refusal stays *visible* — the adapter retries once
without the server and logs why the session-request road is shut. The road
that is open is DSH's own composition: DSH ships `@deepseek-ai/dsh-mcp-client`,
a Cordis plugin that spawns one stdio MCP server per composition entry and
registers its tools natively (`mcp__harnessdesk__git_status` and so on). One
entry in the profile's `cordis.yml` points it at the same `mcp-tools` bridge
every other agent gets:

```yaml
- id: harnessdesk-tools
  name: '@deepseek-ai/dsh-mcp-client'
  config:
    transport: stdio
    serverName: harnessdesk
    command: node
    args:
      - <harnessdesk>/packages/mcp-tools/dist/src/main.js
```

The bridge finds the gateway through `HD_TOOLS_SOCKET`, which the host now
sets in **every ACP agent's own environment** (`agentEnvironment` in
`packages/server/src/bootstrap.ts`) — not only in the MCP server offered at
session creation. A composition file cannot know which host will launch it, so
ambient env is the only road down to a composition-spawned child; DSH's env
scrub for MCP children passes it through. Outside HarnessDesk the bridge
finds no socket and the client degrades without failing the boot. Verified
end to end on 2026-08-27: a real DeepSeek turn listed all 59 tools on the
request wire (44 of them `mcp__harnessdesk__*`), the model called
`mcp__harnessdesk__git_status`, and the answer came back through
dsh-mcp-client → `mcp-tools` bridge → unix socket → tool gateway with the
workspace's real working-tree status. One trap the verification hit: the ACP
server answers `initialize` before the tree settles, so a prompt fired
within the first seconds of a fresh boot can assemble its toolset before the
client finishes enumerating — later turns see the full set.

Cursor's failure used to be invisible — the bridge accepted `mcpServers` and
dropped it, so HarnessDesk believed Cursor had tools the model was never
given, and the only symptom was an agent saying it could not open a browser;
then it refused honestly; now it delivers. DSH's story ends the same way by a
different door: every agent in the table reaches the plugin tools.

### One browser: the agents' own are turned off

Two agents bring a browser of their own. With two browsers in reach, the
model has to guess which one the person meant, and each vendor's prompt tells
it to prefer the vendor's. So in a HarnessDesk conversation the vendors' own
browser and computer-use surfaces are off, and HarnessDesk's browser says
what it is for.

**Codex.** The Codex app bundles four plugins in the `openai-bundled`
marketplace: `browser`, `chrome`, `computer-use` and `unified-computer-use`.
A person who has the app has them enabled in their own `config.toml`. Under
HarnessDesk they cannot work: their browser commands need a signed reply from
the app that launched Codex, and `codex app-server` has none. Their
instructions still point the model at them.

Every thread HarnessDesk starts, resumes or forks passes four `config`
overrides, one per plugin:

```text
plugins.<id>.enabled = false
```

The ids are `browser@openai-bundled`, `chrome@openai-bundled`,
`computer-use@openai-bundled` and `unified-computer-use@openai-bundled`.

They last as long as the thread. Nothing is written to `config.toml`, and a
thread the Codex app opens itself still has the plugins. They go in after a
profile's and a route's overrides, so neither can turn them back on
(`packages/adapter-codex/src/vendor-surfaces.ts`).

`script/probe/vendor-plugins-off.mjs` proves this against a real Codex,
with no turn and no model call. It builds a throwaway home that enables the
four plugins and asks each thread for its own tool servers. Without the
overrides, a thread loads the `cua_repl` server; with them, nothing from the
four loads. The thread beside it keeps its plugins. `thread/resume` and
`thread/fork` behave the same, and `config.toml` is unchanged at the end.
9/9 checks passed on 0.172.0 and on 0.160.0. A home without the plugins
takes the overrides too, as far back as 0.145.0, the oldest Codex
HarnessDesk supports. The probe reads tool servers, not the prompt, so a
plugin's own prompt text is not read directly.

**Claude Code.** Claude in Chrome and computer use. Every Claude Code the
bridge starts gets `CLAUDE_CODE_ENABLE_CFC=0` and
`CLAUDE_CODE_DISABLE_CFC_PROMPT=1`, both in its environment and in the
settings env Claude applies last. The first keeps Chrome from connecting,
even when a person turned it on by default. The second drops Chrome's
prompt section and skill; Claude Code keeps it for hosts that bring their own
browser. Every session also refuses `mcp__claude-in-chrome__*` and
`mcp__computer-use__*` through `disallowedTools`, which holds in every
permission mode (`packages/claude-acp/src/bridge.ts`). Both names were
checked in the Claude Code 2.1.332 bundle the bridge runs. A caller that
passes its own `--settings` file keeps Claude's normal precedence, so an env
that file sets wins over the two switches; HarnessDesk never passes one, and
the refusal by name still holds.

**What the browser says about itself.** A plugin manifest may carry a
`toolsDescription`: what its tools are for, said to the agent once. The
browser's reads: "This conversation's browser. Use these tools for any task
that opens, reads, tests or operates a web page, including localhost." Codex
gets it as the namespace description. An agent on the MCP bridge gets it in
the server's instructions, after the standing instruction. A plugin without
one keeps the old fallback.

Not turned off: an MCP server a person configured for their agent themselves,
such as a Playwright server. It is theirs, and HarnessDesk does not shadow an
agent's own setup.

## How this was built, and what each step measured

Parity here is measured, not claimed, so the sittings are recorded rather than
summarised away.

**2026-08-22 — the tools, against Chrome.** Two things already existed and had
never met: plugin tools reached Codex as dynamic tools but that path had never
been exercised by a live model, and `ToolResultPart` already supported
`{type:'image', url}` which `toCodexToolResponse` mapped to Codex `inputImage`
— a screenshot pipeline with no browser behind it. The validation was one flow
that exercised both: Codex built a small click game through HarnessDesk, then
played it through these tools — open, screenshot, click, read the score — while
the Chrome window showed the run live.

**2026-08-22, the same evening — the pane.** HarnessDesk initially showed pages
in a separate Chrome window. Adding the `<webview>` engine changed no tool
code. Validated with a small to-do app served on localhost: opened by
`browser_open` into the pane,
two items typed by `browser_key`, one clicked done by `browser_click`, state
read by `browser_evaluate` — and then by Claude Code through HarnessDesk, which
found `mcp__harnessdesk__browser_open`, passed the permission gate, and
reported the title and item count from the page in the pane.

**2026-08-23 — tabs, devices, settings, and who actually gets the tools.**
Measured through the bridge, against the running desktop app:

- `tools/list` returns **36 tools** on a fresh install, `browser_open` …
  `browser_close` among them. The six `browser_*` tools are built in;
  `examples/browser-plugin` is the worked example and installs nothing on top.
- `browser_open` navigated the driven tab and came back with the page title and
  a PNG.
- `browser_click` at **screenshot** pixels (606, 788) landed on a link at
  **CSS** (303, 394) and navigated. The two differ by the display's scale
  factor, and until this round the pane's tools ignored it — on any Retina Mac
  a model clicking what it had just been shown was landing at half the
  distance. Dividing by `devicePixelRatio` fixed it, and let Chrome stop being
  launched at `--force-device-scale-factor=1`, the flag that had made its
  window render at 1× on a 2× panel and look soft.

**2026-08-24 — the rest of the protocol.** Measured twice, because there are
two engines and they disagreed. Against a real Chrome (headless host, a local
page served over http) and then against the Browser pane in the running desktop
app, through the tool gateway socket:

- `tools/list` returns **44 tools** on a fresh install; the fourteen
  `browser_*` are all there under one namespace.
- The tree above is verbatim output from the real page: roles, accessible
  names, `value=`, `unchecked`, `href=`, and the `ref_N` handles. A secret
  field carries `secret filled`/`secret empty` in place of its `value=`; that
  page had none, so the shape is shown under *A password is not part of the
  answer* instead.
  `browser_read_page {query}` narrowed it to the one matching line;
  `format: "text"` returned what a person reads.
- One flow exercised the lot: `browser_type` into a named field,
  `browser_fill` on a select *by its label* and on a checkbox, `browser_click`
  on the button, `browser_page {action:"wait", text:"signed in"}`, and the
  page's own `console.log` came back reading
  `clicked with pane@harnessdesk.app pro true` — every value the page received
  is one a tool put there.
- `browser_console` reported the page's `console.error` with its line number,
  and the browser's two 404s that no `console` call produced.
  `browser_network` reported those same 404s as rows with status, MIME type,
  size and id.
- `browser_cdp` fetched `Accessibility.getFullAXTree` (36 nodes) — the tree
  this file chose not to build on, still one call away.
- `browser_page {action:"emulate", colorScheme:"dark"}` made
  `matchMedia("(prefers-color-scheme: dark)").matches` true in the page, and
  `reset` put it back. `fullPage` captured a 3200px document at four times the
  bytes of its 768px viewport, so `captureBeyondViewport` is doing the work
  the flag claims.

Two defects the sitting found, both fixed in it:

- **Typing into a fresh pane went nowhere and reported success.**
  `Input.insertText` is delivered to the *frame's* focused element, and a
  page-side `element.focus()` sets `document.activeElement` without focusing
  the frame — so on a guest nobody had clicked yet, the text vanished and the
  tool said "Typed". It only ever showed up when typing was the first thing an
  agent did, which is exactly what an agent does with a login form.
  `browser_type {ref}` now clicks the field first, the way a person does, and
  the shell focuses the guest before any `Input.*` command.
- **Electron's security warning was reported as something the page said.** It
  is logged into every `<webview>` guest by the shell; an agent reading it
  would go looking for a Content-Security-Policy bug in a page that has none.
  Filtered by source URL (`node:electron/…`).

One behaviour was left as it was at the time, and turned out to be a defect:
"on the first open the page can load twice". It was every open. React
reflected each change of the tab's URL into the `<webview>`'s `src`
attribute, and Electron treats a changed attribute as a navigation — the same
URL included, which it documents as a reload. So an agent's `Page.navigate`
was followed by React's reload of the page and then by the pane's own
`loadURL`: three loads, a 200 / `ERR_ABORTED` / 200 in the network view, and
the first document's response body gone by the time an agent asked for it by
id. Fixed 2026-09-06: the attribute is the guest's birth address and every
later navigation goes through `loadURL`, which is one request.

**2026-09-06 — every setting, driven through the real app.** A rig launched
the desktop app on a throwaway home against a fixture site and drove each
setting and each pane control both ways — through the tool gateway (the
route an agent takes) and through real input events on the pane — 112
checks, all green on the build that shipped. What it found, and what was
done, in the order the failures appeared:

- **`browser_close` closed nothing.** `closeBrowser()` looked for the pane in
  the split tree, and the browser has lived in the right-hand dock since the
  panel system. The next `browser_open` then waited on a guest the shell had
  let go of. Closed wherever it is mounted.
- **⌘⇧T never had anything to put back**, for the same reason: the closed tab
  was remembered only when the pane was in the split tree.
- **A labelled control was named after its options.** `<label>Plan
  <select>` read as `combobox "Plan FreePro"`, so a ref could not be found by
  its label. A label names its control by its own words now, and a landmark
  is not named after every option of every select inside it.
- **A link that wrapped could not be clicked.** The centre of an inline
  element's bounding box is the gap between its two line boxes; the click
  landed on the paragraph and the tool reported the link clicked. Refs aim
  at the largest line box.
- **`target=_blank` went nowhere in the pane** — guests had no `allowpopups`,
  so the shell's handler that turns a new window into a tab never ran.
- **The find bar read "No results" over a page of matches.** Chromium answers
  a request that spells out `findNext: false` with silence; a first request
  now leaves the option out. Enter had been the only way to get a count.
- **Print to PDF failed with "'Page.printToPDF' wasn't found".** Answered by
  the shell (above).
- **"Not kept" reused the kept profile** whenever a kept browser had run
  first in the same host; and the kept profile lived in `~/.harnessdesk`
  whatever `HARNESSDESK_HOME` said. Both go to the right directory now, and
  a throwaway profile is removed with its browser.
- **`browser_open` with pages set to the default browser failed after
  succeeding**: the page was handed to the OS and then the tool tried to
  screenshot it, which the same setting refuses. The tool now says the page
  went to the default browser and why nothing more can be done with it.
- **Two error messages named settings rows that do not exist** ("Browser
  application", "Where pages open"). They name the rows as drawn.
- **Send page to chat sent nothing** when chosen from the pane's own menu:
  the composer only listens while its pane has the focus, and the menu had
  taken it. The page and the annotations share one hand-over now, and say
  so when there is no conversation to hand to.
- **The pane's menu scrolled at 400px** and hid its last rows (above).
- **A download did nothing** (above).
- **A network row that failed after answering hid its status.** A stylesheet
  that came back 404 and was then abandoned read `FAILED net::ERR_ABORTED`;
  it reads `FAILED net::ERR_ABORTED (after 404)`.
- **Naming the same guest twice leaked a listener** on every re-announcement
  until Node warned about it.
- **And one that took the whole desk down.** A write to a helper's stdin
  after the helper had gone raised EPIPE as an uncaught exception in the
  main process, and Electron's answer to that is a modal error box — the
  window sat behind "A JavaScript error occurred in the main process" until
  it was killed, tools and agents frozen with it. Every child-stdin writer
  listens for the pipe's error now, and the shell never stops to ask: a pipe
  that went away is another process's exit and the shell carries on; any
  other uncaught exception is recorded and the shell relaunches itself —
  the layout and the conversations are on disk — unless it just did, in
  which case it exits rather than loop
  (`packages/desktop/electron/crash-policy.mjs`).

**The review round, 2026-09-06.** Three reviewers from three vendors — Claude
Code on Opus 5, Codex on GPT-5.6 Sol, Cursor on Gemini 3.8 Flash, seated in
one room by the desk itself — read the diff of the above. What they found,
and what changed:

- The download listener closed over the window it was made in; on a Mac the
  app outlives its window, and a download after the window was reopened
  told a destroyed one. It tells the window of the moment.
- Two `report.csv` downloads at once could be handed one destination, since
  only files already on disk counted as taken. A destination is reserved
  the moment it is named and released when the download ends.
- The shell's first answer to an uncaught exception was to carry on, which
  is right for a broken pipe and wrong for a failure nobody can vouch for.
  Hence the policy above.
- A label built from several elements ran its words together
  (`<span>First</span><span>name</span>` read "Firstname"); the spaces are kept.
- A throwaway Chrome profile was left behind whenever Chrome had died
  before the service closed it, because `exit` fires once.
- Sending a page or the marks to the composer dispatched on a guessed frame;
  the hand-over now asks for a receipt and retries until the composer has it,
  and says so when it never does (`packages/ui/src/lib/compose.ts`).
- The tab's mark flashed to a globe on every reload, because the same icon
  reported again was treated as a change.
- The gateway swallowed its stdin error silently; it is logged like the rest.
- Missing tests named by the reviewers were written: the plugin's hand-off
  to the default browser, the PDF refusal wording, a label's spacing, the
  composer's receipt, the name fallback past a thousand copies — and two
  tests that leaked (a temp directory, `window.innerHeight`) were tidied.

**The second round, same three reviewers.** Two approved; one asked for a
change, and the others' notes added three more:

- **A rejected promise nobody awaited was only logged.** The reasoning —
  nothing was mid-flight on the stack — is not a safety boundary: a promise
  callback routinely mutates state before it rejects, and Node's own default
  is to make an unhandled rejection fatal, which installing a listener
  silently downgrades. Both go through one policy now, and the whole
  lifecycle is a hook away from a test (`respondToCrash`): what was
  recorded, what was logged, whether the marker was written, and whether the
  process relaunched, exited or carried on.
- **A download named `..` left the folder.** It carries no separator, so the
  sanitiser passed it through and `join(dir, '..')` is the folder above
  Downloads. A name that is only dots is not a name; a NUL and a colon are
  disarmed with the separators, because `setSavePath` runs inside a
  `will-download` callback where a throw is an uncaught exception.
- **A clock that stepped backwards turned a relaunch into an exit**: the
  difference from a marker written in the future is negative, which is less
  than the window.
- **Two browsers started in the same millisecond shared one throwaway
  profile** — `Date.now()` in a directory name, now `mkdtemp`.
- The reviewers' remaining notes were measured and left alone, with reasons:
  `existsSync` returns false for a path with a NUL rather than throwing, so
  that half of the download finding was not a crash; and the compose retry
  is not cancellable, which is benign because the event carries its own
  content and the loop is half a second long.

**The third round.** Two approved; the third found two things the second round
had introduced:

- **The pipe exemption was too broad to mean what it said.** `ECONNRESET`,
  `ECONNABORTED` and `EIO` were treated as "a helper's pipe went away", but a
  reset connection is any socket in the process and an I/O error is any
  device — so an unrelated failure was being survived under a rule that
  claims to survive only helper pipes. The list is now the three codes that
  can only mean a write to a pipe that had gone, and the four child-stdin
  listeners remain the place where the fact is actually known.
- **A file downloaded twice could be evicted first.** `Set.add` on a value
  already there does not move it, so a path remembered long ago stayed at
  the oldest position when the same file arrived again, and the next
  download could evict the one just written — its own *Show in Finder* then
  refusing. The entry is deleted before it is re-added, and the test says so
  rather than asserting an order that happened to hold.
