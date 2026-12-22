# Plugin cards on your phone

A plugin can mark one of its panels for the phone. The phone app draws it as a **card**, with its own views, from data the desk sends: the card is JSON, the phone runs nothing of the plugin's, and it fetches nothing for it. A button on a card names one of the plugin's commands; pressing it asks the desk to run that command, and a command that performs a step the plugin declared as needing a person asks first.

A plugin with the same grant can also ask the desk to send the person a **note**, and a job it runs is a row in the desk's one Live Activity.

This page is the contract the phone app follows. How a plugin makes a card or sends a note is in [extending.md](extending.md#on-the-phone-too). The shapes below are `packages/protocol/src/phone-cards.ts`, which the desk and the phone both build against.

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
| `phone/cards/notes` | read | `{}` | `PhoneCardNotes` |
| `phone/cards/mute` | read | `{ plugin, muted }` | `{ muted }` |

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

## Notes

A plugin sends a note with `ctx.notify({ title, card? })`. The desk sends it under the plugin's name; the plugin never reaches a phone on its own.

- Three of a plugin's notes reach the phone in any hour (`PHONE_NOTES_PER_HOUR`). The rest are counted, and when the hour that held them is up the desk sends one **summary** of them: a note whose `folded` says how many it stands for and whose `title` is the last one's. A summary is the desk's and does not count against the next hour, but a plugin gets at most one summary an hour: one that would go sooner waits until an hour after the last, still gathering what comes meanwhile.
- A note's title is one line of at most 120 characters (`PHONE_NOTE_TITLE_CHARS`), scrubbed as card text is. `card` names one of the plugin's phone cards at the time it was sent.
- Each phone can mute a plugin. A muted plugin's notes reach neither that phone's list nor its pushes. Muting is about notes only: an ask is the desk's (a session's request, a Lead's question, the question a card's button brings) and still arrives.
- Notes are kept on the desk in memory, the newest 50 across all plugins (`PHONE_NOTES_KEPT`). They do not survive a restart of the desk. Mutes are kept on disk, by phone, and a phone that is removed loses them.

### `phone/cards/notes`

The asking phone's notes, newest first, and every plugin that may send one with whether this phone muted it. The phone link names the asking phone itself; a phone cannot read another phone's mutes.

```json
{
  "v": 1,
  "notes": [
    { "id": "q3Yb0lJm2aW9lB7nWQm2Hg", "plugin": "acme-studio", "name": "Video Studio", "title": "Launch cut is ready", "card": "renders", "at": 1797004320000 },
    { "id": "Zt1x8m0QpL4uS6yR2eV5aA", "plugin": "acme-arena", "name": "Arena", "title": "Day 3 closed up", "card": null, "at": 1797000000000, "folded": 2 }
  ],
  "plugins": [
    { "plugin": "acme-arena", "name": "Arena", "muted": false, "today": 5, "folded": 2 },
    { "plugin": "acme-studio", "name": "Video Studio", "muted": false, "today": 1, "folded": 0 },
    { "plugin": "acme-release", "name": "Release", "muted": true, "today": 0, "folded": 0 }
  ]
}
```

`today` counts the notes a plugin sent since midnight on the desk, `folded` how many of them went into a summary: the phone's notification settings can show "5 today, 2 folded". A tap on a note opens its `card`, or the plugin's cards when `card` is null or the card is gone.

### `phone/cards/mute`

`{ "plugin": "acme-release", "muted": true }` mutes a plugin on the asking phone; `muted: false` unmutes it. The answer is the state now, `{ "muted": true }`. Muting a plugin the desk does not run is refused with `pluginGone`; unmuting always succeeds. A phone mutes at most 256 plugins.

### The `notes` topic

When a plugin sends a note, a note goes with its plugin, or a mute changes, the desk sends the topic `notes` (read tier) with nothing in it but `{ "v": 1 }`. A phone that hears it reads `phone/cards/notes` again. The topic is the same for every phone; what each one reads is its own.

### The push

A phone whose app is closed hears of a note by push, as it hears of an ask: sealed with the phone's own key, carried by the account service and the push service, neither of which can open it. The sealed body is the contract's `PushPlaintext`:

```json
{ "v": 1, "id": "q3Yb0lJm2aW9lB7nWQm2Hg", "ts": 1797004320, "kind": "message", "title": "Video Studio", "body": "Launch cut is ready", "deep": "card:acme-studio/renders" }
```

- `id` is the note's own id, so a phone that gets the push and then reads the list shows one note.
- `title` is the plugin's name, `body` the note's title, or for a summary `"2 more notes. The last: …"`.
- `deep` is `card:<plugin>/<card>`, or `plugin:<plugin>` for a note that names no card.
- A push goes only to phones that can get one (the same conditions as an ask's push) and have not muted the plugin. Notes are pushed at most six a minute across the desk, counted apart from asks, so a busy plugin never holds back an ask.

A phone that does not know `card:` or `plugin:` opens its home. A phone that knows them should drop a delivered notification whose plugin is no longer in `plugins` the next time it reads.

## Plugin jobs in the Live Activity

A job row can carry `flow: { run, role, card, team? }` for navigation. It
counts toward the same two-row limit. Flow consent is a host question,
independent of plugin card actions. A compatible client must fetch the
complete live view and have Answer access before offering a choice.
Older clients and incomplete views keep **Continue on desktop** visible.
The [host contract and fixtures](../packages/phone-link/lead.md#flow-questions-and-jobs)
describe this exchange. Native client support requires separate verification.
Starting arbitrary plugin Flows from a phone is outside this contract.

A plugin's job is a row in the desk's one Live Activity, never an activity of its own. The workspace snapshot (`workspace/read`, and the `workspace` topic) carries the rows as `pluginJobs`, left out when no plugin job runs or waits:

```json
"pluginJobs": {
  "rows": [
    { "plugin": "acme-studio", "name": "Video Studio", "job": "job_7Hc2", "title": "Launch cut", "state": "running", "fraction": 0.42 },
    { "plugin": "acme-arena", "name": "Arena", "job": "job_9Qd1", "title": "Arena · day 3 of 5", "state": "running", "fraction": null, "value": "+4.2%" }
  ],
  "more": 1
}
```

- At most two rows (`PHONE_JOB_ROWS`): running jobs before queued ones, the oldest first. `more` counts the rest.
- `fraction` is 0 to 1 in hundredths, or null when the job has not said how far along it is. `value` is the job's own short message, at most 40 characters.
- Only plugins allowed to show cards on the phone (`ui.phone`) have rows, and a job's row goes when it ends or its plugin stops.
- The desk's own count stays first: the compact view keeps showing how many asks wait, and the expanded view shows the desk's count, then the rows.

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
| A note's title | 120 characters, one line |
| Notes a plugin sends in an hour | 3, then one summary |
| Notes the desk keeps | 50, newest first, in memory |
| Plugins one phone mutes | 256 |
| Plugin job rows | 2, the rest counted |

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
| `pluginGone` | A mute named a plugin the desk does not run. | Read `phone/cards/notes` again. |
| `tierNotGranted` | The phone may not do this (its tiers). | Say so; the person changes tiers at the desk. |
| `badRequest` | A param is missing, malformed, or not one of the method's. | A bug in the phone app. |

## Edges

**An older phone, or a block it does not know.** The phone draws every block it knows and puts one line where the others would go: *Part of this card needs a newer app*, with **Open on your desk**. It guesses nothing and fetches nothing to fill the gap. A card whose blocks are all unknown is that line and that button. `omitted` greater than 0 means the same.

**The plugin stops.** The `cards` topic names it; its cards leave the phone, a read is refused with `cardGone`, and a question waiting on one of them is withdrawn. Its notes leave the list (the `notes` topic says so), a summary still waiting is not sent, a note it was sending as it stopped is refused, and its job rows leave the Live Activity at once (the `workspace` topic says so without waiting for a job to move). Its finished jobs stay in the desk's history.

**A card is taken away while its question waits.** The question goes with its own card: it is withdrawn when the card or its button leaves, though the plugin goes on showing other cards, and a card that comes back does not bring the old question with it. The answer is refused with `askGone`.

**The plugin is uninstalled.** Nothing of it is left on any phone.

**The desk is offline.** The phone keeps the last copy of each card it read, dimmed, with “as of” and the time, and its buttons off until the desk is back.

**Mobile is turned off at the desk.** Phones disconnect and keep their pairing. Cards come back when it is on again.

**A plugin that sends many notes.** Three reach the phone in the hour and the rest wait for one summary. Muting it on the phone stops its notes there; its asks still come.

**A muted plugin's card.** Muting touches notes only: the plugin's cards and job rows stay.

**A card that changes quickly.** The desk says so at most once a second; a phone reads the card when it hears, and the newest content is always the one it reads.

## What leaves the desk

A card's words are scrubbed as the phone's other text is: a path on the desk, an address and a key-shaped string are replaced. A button reaches the phone as its label and a name for pressing it, never as the command or the argument behind it. A note's push carries the plugin's name and the note's scrubbed title, sealed; the services that carry it read neither. `docs/data-boundaries.md` lists what a paired phone receives.
