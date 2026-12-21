# Plugin cards on your phone

A plugin can mark one of its panels for the phone. The phone app draws it as a **card**, with its own views, from data the desk sends: the card is JSON, the phone runs nothing of the plugin's, and it fetches nothing for it. A button on a card names one of the plugin's commands; pressing it asks the desk to run that command, and a command that performs a step the plugin declared as needing a person asks first.

This page is the contract the phone app follows. How a plugin makes a card is in [extending.md](extending.md#on-the-phone-too). The shapes below are `packages/protocol/src/phone-cards.ts`, which the desk and the phone both build against.

## Who sees a card

- The plugin asks for `"ui": { "phone": true }` in its manifest. The install sheet says so in its own line, **Show cards on your phone**, and a plugin that does not ask shows no card.
- The panel lists both surfaces, `surfaces: ['desk', 'phone']`. A card is always a panel the desk can draw too; there are no phone-only cards.
- The plugin is installed, turned on and running. A plugin that stops takes its cards with it.
- Every button names one of the plugin's own commands as a press runs it: with no conversation, the first command of that name whose scope applies. Whether the button asks comes from that command. A card with a button whose command only a conversation has is not served.
- The phone is paired with the desk. Reading cards needs the phone's **read** tier, pressing a button **run**, and answering the question a button asks **answer**: the three tiers a phone gets by default, each of which the person can take away at the desk.

## Methods

Every method goes over the phone link like the phone's other calls. A phone that lacks the method's tier is refused with `tierNotGranted` before the desk does any work, and a request whose params are not exactly the ones below (an unknown field included) is refused with `badRequest`.

| Method | Tier | Params | Answer |
| --- | --- | --- | --- |
| `phone/cards/list` | read | `{ blockSet? }` | `PhoneCardsList` |
| `phone/cards/read` | read | `{ plugin, card, blockSet? }` | `PhoneCard` |
| `phone/cards/media` | read | `{ plugin, card, artifact, offset?, length? }` | `PhoneCardMedia` |
| `phone/cards/press` | run | `{ plugin, card, button }` | `PhoneCardPress` |
| `phone/cards/answer` | answer | `{ ask, yes }` | `PhoneCardAnswer` |

`plugin` is the plugin's manifest id, `card` the card's name (lower-case letters, digits and hyphens, at most 48), `blockSet` the newest block set the phone draws (below).

### `phone/cards/list`

Every running plugin with at least one card, in the desk's order, and each one's cards.

```json
{
  "v": 1,
  "blockSet": 1,
  "plugins": [
    {
      "plugin": "acme-arena",
      "name": "Arena",
      "cards": [
        { "card": "arena-today", "label": "Arena today", "title": "Arena · day 3 of 5", "revision": "5f0c1a9e2b7d4c31", "changedAt": 1797004260000 }
      ]
    }
  ]
}
```

`revision` changes whenever the card's content does, so a phone holding a card with the same revision need not read it again. `changedAt` is when the desk last saw it change, in milliseconds since the epoch.

### `phone/cards/read`

One card, as the phone draws it.

```json
{
  "v": 1,
  "plugin": "acme-arena",
  "name": "Arena",
  "card": "arena-today",
  "label": "Arena today",
  "title": "Arena · day 3 of 5",
  "revision": "5f0c1a9e2b7d4c31",
  "changedAt": 1797004260000,
  "blockSet": 1,
  "omitted": 0,
  "blocks": [
    { "type": "keyValue", "entries": [{ "label": "Profit", "value": "+4.2%" }, { "label": "Open positions", "value": "12" }] },
    { "type": "chart", "kind": "line", "label": "Profit this week", "value": "+4.2%", "points": [{ "value": 0.4 }, { "value": 1.1 }, { "value": 4.2 }] },
    { "type": "actions", "actions": [{ "label": "Stop all trading", "button": "9b1f3c0d2e4a5b6c", "asks": true }] }
  ]
}
```

`title` may be `null`. `omitted` is how many of the card's blocks belong to a newer block set than the phone said it draws (see **Versions**).

### `phone/cards/media`

A piece of a picture or video a `media` block on the card shows. Only an artifact the card shows now can be read, and only by its own plugin's card.

```json
{ "plugin": "acme-arena", "card": "arena-today", "artifact": "artifact:7c2e…", "offset": 0, "length": 524288 }
```

```json
{ "artifact": "artifact:7c2e…", "mimeType": "image/png", "size": 913204, "sha256": "e3b0c442…", "offset": 0, "data": "iVBORw0KGgo…" }
```

`data` is base64. A piece is at most 512 KB (`PHONE_CARD_MEDIA_PIECE_BYTES`, 524,288 bytes) before base64; a larger `length` is refused with `badRequest`. Leave `length` out, or send 0, to learn `mimeType`, `size` and `sha256` without any bytes; past the end, `data` is empty. Read the pieces in order, join them, and check the SHA-256 before showing the file. The desk sends an `image` block's artifact only when its type is `image/*`, and a `video` block's only when it is `video/*`.

### `phone/cards/press` and `phone/cards/answer`

A press names a button by its `button`, which the card gave the phone. The desk finds the button on the card as it is now, never trusting the phone for the command it runs, and then:

- For an ordinary command, runs it and answers `{ "status": "ran" }`.
- For a command that performs a step the plugin declared as needing a person (the button's `asks` is `true`), runs nothing and answers with the question:

```json
{
  "status": "ask",
  "ask": { "ask": "0b6f8f1e-6c1d-4f43-9f7e-2c35c8f0a4d1", "sentence": "Close every open position", "plugin": "acme-arena", "name": "Arena", "undoable": false, "expiresAt": 1797004560000 }
}
```

The phone shows the question as the desk's: the sentence as its title, who asked (the plugin's `name`) and whether it can be undone, with **Don't** and a button that says what the step does. The answer goes back as `phone/cards/answer` `{ "ask": "0b6f…", "yes": true }`; a yes runs the command and answers `{ "status": "ran" }`, a no answers `{ "status": "declined" }`. Every answer is recorded with the desk's other answers to plugin steps, and a yes that cannot be recorded is not acted on. Once a yes is recorded the desk reads the card again before it runs the command: if the button or its step changed while the answer was being written, nothing runs, the record says the question was withdrawn, and the answer is refused with `askGone`. Pressing the same button again while its question waits gives back the same question. A question is to the step it showed: if the plugin changes what the button performs before the answer (another declared step, or the same step with a new sentence or undo), the question is withdrawn, an answer is refused with `askGone`, and the next press asks about the step as it is. A question waits five minutes (`PHONE_CARD_ASK_MS`); after that it is a no, and an answer is refused with `askGone`. Nothing on a card offers a lasting yes: the next press asks again.

Cards take no typed input. A button is the only control.

## The `cards` topic

When a plugin starts, stops, is removed or shows a panel anew, the desk sends the topic `cards` (read tier) naming the plugins whose cards changed, those that went included:

```json
{ "v": 1, "plugins": ["acme-arena"] }
```

It carries no words of any card. It comes at most once a second however often the plugin updates, and not at all when the cards came out the same. A phone that hears it reads `phone/cards/list` again, and any card it shows of a named plugin.

## Blocks

A card is a `title` and a list of blocks. Each block is one of the shapes below and nothing else: the desk builds what it sends from these fields alone, so a field a plugin adds never reaches the phone. Text is plain; the desk does not send markup other than a `markdown` block's.

| Block | Set | Shape | The phone draws |
| --- | --- | --- | --- |
| `markdown` | 1 | `{ text }` | A paragraph. Links are shown, never fetched; images are not drawn. |
| `keyValue` | 1 | `{ entries: [{ label, value }] }` | Facts in two columns. |
| `list` | 1 | `{ items: [{ label, hint?, done? }] }` | Rows: ticked where `done` is `true`, an open task where it is `false`, a plain bullet where it is absent. |
| `table` | 1 | `{ columns: [{ key, label, align? }], rows: [{ [key]: text }], caption?, moreColumns? }` | Columns that line up. At most three columns are sent; `moreColumns` says how many more the desk has. The desk keys the columns itself, `c0`, `c1` and `c2`, never with the plugin's keys. A cell a row does not carry is empty. `align` is `start` or `end`. |
| `actions` | 1 | `{ actions: [{ label, button, asks }] }` | Buttons. |
| `progress` | 1 | `{ label, fraction, value? }` | A bar with its label and figure. `fraction` is 0 to 1, or `null` for work whose length is not known yet. |
| `chart` | 1 | `{ kind: 'line' \| 'bar', label, points: [{ value, label? }], value? }` | One series as a line or as bars, with its label and figure. Points are finite numbers and may be below zero: bars then stand on a zero line, losses below it, to one scale. A bar chart labels its bars when every point has a label. |
| `media` | 1 | `{ kind: 'image' \| 'video', artifact, alt?, caption? }` | A picture or a video in the phone's own viewer, its bytes read through `phone/cards/media`. |

Examples:

```json
{ "type": "markdown", "text": "Day 3 of 5. **Momentum** leads." }
{ "type": "list", "items": [{ "label": "Open the books", "done": true }, { "label": "Settle trades", "hint": "after the close" }] }
{ "type": "table", "columns": [{ "key": "c0", "label": "Entrant" }, { "key": "c1", "label": "Profit", "align": "end" }], "rows": [{ "c0": "Jane Doe", "c1": "+6.1%" }], "moreColumns": 1 }
{ "type": "progress", "label": "Settling trades", "fraction": null }
{ "type": "chart", "kind": "bar", "label": "Trades a day", "value": "38", "points": [{ "value": 9, "label": "Mon" }, { "value": 12, "label": "Tue" }] }
{ "type": "media", "kind": "video", "artifact": "artifact:7c2e…", "caption": "Launch cut" }
```

On the desk, and in the plugin API, `media` is two blocks, `image` and `video`, each naming one of the plugin's artifacts. The desk draws the same blocks in its panel. `code`, `document`, `tree` and `diff` are desk only: a panel that holds one cannot list the phone, so a phone never receives one.

## Sizes

| | Limit |
| --- | --- |
| A card, as JSON | 64 KB (`PHONE_CARD_MAX_BYTES`), weighed as the phone is sent it: buttons as names, with the card's label, name and title |
| A card's label, and its plugin's name | 80 characters; longer is cut |
| A card's title | 120 characters; longer is cut |
| Cards from one plugin | 16; its phone panels past these, in their order, stay on the desk |
| Blocks on a card | 64 |
| Rows, entries, items, buttons or points in one block | 500 |
| Table columns sent | 3 |
| A card's name | 48 characters: lower-case letters, digits, hyphens |
| A media piece | 512 KB before base64 |

The plugin hears of most of these when it shows the panel, with the reason, and the desk checks them again before it serves the card, so a phone never receives a card past them. A card whose data passes but that weighs more than 64 KB as it is sent is left off the phone and stays on the desk.

## Versions

Blocks come in numbered sets. Set 1 is the eight blocks above. A new block is a new set, added to the desk and to the plugin API at once, and the desk draws every block it can send.

The phone says the newest set it draws as `blockSet` on `phone/cards/list` and `phone/cards/read`, and leaves it out only if it draws set 1. The desk answers with the set it used (the lower of the phone's and its own) and never sends a block from a newer one: it leaves such a block out of `blocks` and counts it in `omitted`. Every answer carries `v: 1`; a change to these shapes that an older phone could not read would be a new `v`.

## Errors

| Code | When | What the phone does |
| --- | --- | --- |
| `cardGone` | The plugin stopped, was removed, or no longer shows that card. | Drop the card. |
| `buttonGone` | The card changed and no longer has that button, or its command went. | Read the card again. |
| `askGone` | The question expired, was answered, its card or button went, or the step the button performs changed. | Close the question; read the card again. |
| `mediaGone` | The card no longer shows that artifact, the desk no longer keeps it, or it is not the kind its block names. | Show the block's `alt` or caption without the file. |
| `tierNotGranted` | The phone may not do this (its tiers). | Say so; the person changes tiers at the desk. |
| `badRequest` | A param is missing, malformed, or not one of the method's. | A bug in the phone app. |

## Edges

**An older phone, or a block it does not know.** The phone draws every block it knows and puts one line where the others would go: *Part of this card needs a newer app*, with **Open on your desk**. It guesses nothing and fetches nothing to fill the gap. A card whose blocks are all unknown is that line and that button. `omitted` greater than 0 means the same.

**The plugin stops.** The `cards` topic names it; its cards leave the phone, a read is refused with `cardGone`, and a question waiting on one of them is withdrawn. Its finished jobs stay in the desk's history.

**A card is taken away while its question waits.** The question goes with its own card: it is withdrawn when the card or its button leaves, though the plugin goes on showing other cards, and a card that comes back does not bring the old question with it. The answer is refused with `askGone`.

**The plugin is uninstalled.** Nothing of it is left on any phone.

**The desk is offline.** The phone keeps the last copy of each card it read, dimmed, with “as of” and the time, and its buttons off until the desk is back.

**Mobile is turned off at the desk.** Phones disconnect and keep their pairing. Cards come back when it is on again.

**A card that changes quickly.** The desk says so at most once a second; a phone reads the card when it hears, and the newest content is always the one it reads.

## What leaves the desk

A card's words are scrubbed as the phone's other text is: a path on the desk, an address and a key-shaped string are replaced. A button reaches the phone as its label and a name for pressing it, never as the command or the argument behind it. `docs/data-boundaries.md` lists what a paired phone receives.
