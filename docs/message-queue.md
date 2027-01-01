# The message queue: typing while the agent works

*Designed and built 2026-08-24.*

## What it is

While a turn is running you can keep typing. Enter **queues** the message: the
host holds it and sends it when the turn ends, one message per turn, in the
order you typed them. What is waiting shows in a strip above the composer,
where you can reorder it, edit it, or throw it away before it goes.

Before this, pressing Enter mid-turn attempted to steer into the running turn.
Only Codex supports steering; every agent connected over ACP — the Agent
Client Protocol, which carries the rest of the roster, Claude Code and Cursor
among them — refuses input while working and rejects steering. Because the composer had already cleared its text
and chips by then, a message typed while the agent worked was **destroyed**
and replaced by an error toast.

## Expected behaviour

This is the contract. Every row is a thing you do and what follows; ✓ marks
what has been seen in the macOS app on both Codex and Claude Code, driven by
real keystrokes and mouse clicks.

### Sending

| You do | What happens |
| --- | --- |
| Enter, nothing running | Sent now, exactly as before ✓ |
| Enter **while a turn runs** | Queued. The strip appears, the composer clears ✓ |
| Enter while the queue is **held** | Joins the back of the queue. The composer says *"Adds to the 1 message already waiting"* (or *N messages*) — never a silent no-op ✓. With something typed, the send button says *Queue after 1 waiting*, and its hover that it waits until you press **Send now**: from the window, this press lets none of them go |
| **⌘↵** / **Ctrl+↵** where the agent can steer | Steers into the running turn: no new turn, nothing queued ✓ (Codex) |
| **⌘↵** / **Ctrl+↵** while the agent is busy and no turn is running: starting, or between two turns | Queues, like Enter. **Add to this turn** is not offered, by key or by button, until a turn is running |
| **⌘↵** / **Ctrl+↵** where it cannot | Queues, exactly like Enter. The placeholder never offers what the runtime refuses ✓ |
| Holding **⌘** / **Ctrl** for 150 ms where the agent can steer | The queue button becomes **Add to this turn**; releasing the key turns it back. ⌘-clicking it steers ✓ |
| Text typed while a turn runs, where the agent can steer | An **Add to this turn** button sits beside the queue button, so the pointer can steer without queueing first; it steps aside while the stop is pending ✓ |
| **Escape** while a turn runs | Stops the turn; the draft stays in the composer ✓ |
| Queueing beyond the cap (25 messages, or 100k characters total) | Refused out loud; your words and chips remain in the conversation's Restore list |

### Delivery

| Then | What happens |
| --- | --- |
| The turn finishes **cleanly** | The head of the queue goes out as **its own turn**, and is answered ✓ |
| Several are waiting | One per turn, in the order typed — never merged ✓ |
| The turn is **stopped** | The queue **holds**. If a reply is already with the agent and its turn has not appeared, Stop asks you to try again once it starts. |
| **Stop** comes just after its turn ended | Nothing is stopped and nothing is held: the next message is already being answered. The window says *That turn had already ended.*, and Stop is there for the turn that runs now. **Add to this turn** goes by the same rule: the words come back and join no other turn |
| The turn **fails** — a limit, a crash | The same hold, carrying the backend's own reason |
| A message sent **straight out** is refused | Replies queued behind it are held with the agent's reason until you let them go. Replies that were already waiting before it still go, each at its usual time. |
| A queued send begins but its confirmation is lost | A Lead follow-up leaves the queue. The conversation keeps its words and attachment names so you can check before sending it again. The chat waits for you, and any other queued messages stay held. Your own message goes back into the held queue. |
| The agent goes down | Held, not dropped. A queue that was held before keeps its own reason |
| The agent only wakes, in a conversation that rested | Nothing is held: a message whose time came goes once it is up, and so does one let go with **Continue** or **Send now**. If it cannot start, the queue is held with the reason |
| You **deny** a request **with a reason** | Where the agent can steer, the reason joins the running turn at once. Otherwise it goes next, even if the refusal ended the turn. It goes past a hold while the other replies stay held. A Stop you press before delivery holds the reason too. |

### While it waits

| You do | What happens |
| --- | --- |
| **Drag** on a row's grip handle | Reorders, dropping anywhere in the line ✓ |
| Hover and click **↑** / **↓** on a row | Moves one step earlier or later ✓ |
| Click **✎** (Edit) on a row | Opens that row for editing. Save replaces its text and chips in place; Cancel leaves it as it was. The composer is untouched. Remove a text-only message if you do not want any words sent. |
| Click **✕** (Remove) on a row | That one is gone; the rest keep their order and the queue keeps its status ✓ |
| Click **✕** on the last row | The strip disappears unless there is an unconfirmed send to review. The removed message is never sent. |
| **Send now** while a message is still on its way to the agent: the first one of a new or reopened chat, or the next one between two turns | Not offered: the button is off, and hovering or focusing it says *A message is still on its way to the agent.* It stays off while the agent starts, however long that takes, and is back once that message's turn has begun, or the send is refused, or after ten minutes with no answer at all. A press that was already on its way is answered with the same words |
| **Send now** during a review turn, where the agent can steer | Off, and it says *A review is running, and takes no message until it ends.* The agent is not asked. Where the agent cannot steer, **Send now** stops the turn as it does any other |
| **Send now** on a held queue | The chosen reply goes out and the queue resumes, every held reply with it. One timed for later still waits for its time. An unconfirmed delivery keeps the queue held for review. |
| **Continue** under a stopped turn, with messages held | The held messages go, in order, as **Send now** does, and nothing is added. With none held it asks the agent for the rest of its answer |
| **Send now** is refused | The reply keeps its place and scheduled time. A held queue stays held. If delivery could not be confirmed, the reply stays held for review and cannot send at its scheduled time. |
| The disk is full, or refuses for another reason, as a waiting message is to go | It does not go. It keeps its place and its time, and the queue is held with *HarnessDesk could not write to the disk.* **Send now** tries again |
| The disk refuses as a waiting message is removed, discarded or edited | Nothing changes, and it says so: *HarnessDesk could not write to the disk. Nothing was removed.* (or *The message was not changed.*). Otherwise a crash would bring the old one back, and at its time it would go |
| **Send now** or **Remove** comes just after the message was changed on another device | It is neither sent nor removed, and says so: *That message was changed meanwhile.* It waits as it now reads |
| **Edit** comes just after **Send now** was pressed for the message | It goes as it stood when Send now was pressed. The edit is refused with *This message is being delivered and can no longer be updated.* |
| **Remove** or **Discard** comes while a message is on its way into the running turn | It does not reach the agent, unless the agent already has it |
| **Discard** / **Discard all** | The whole queue is thrown away ✓ |
| **Dismiss** when an unconfirmed send has no replies due | Clears the warning above the composer. Later replies keep their scheduled times, and the transcript keeps the attempted message. |
| ⌘R, or the window reopened | The queue comes back, its hold and reason intact ✓ |
| **Quit**, **Restart to Update**, or the system ends the app | What you had waiting is held and saved. When the app opens again it is there, with *Stopped when HarnessDesk quit.*, and goes when you press **Continue** or **Send now**. A held queue comes back as it was held. A message timed for later comes back with its time ([below](#sending-later)) |
| A picture of a waiting message cannot be read when the app opens again | The message is there without it, held, and its queue with it: *A picture of this message could not be read.* **Send now** sends what is left. With nothing left it can only be edited or removed |
| The app goes down without warning | The same, with *HarnessDesk closed unexpectedly.* Only a message that was just on its way to the agent is not there again: it may have arrived |
| The computer loses its power | As good as the same, but not promised: the last change before it can be missing. A message sent early in that moment can then be there again with its time |

A held queue puts its conversation in the sidebar's **Needs you** band, because
that is exactly what it is.

### From the phone

A paired phone sees the same queue: each waiting reply's words (scrubbed and
cut like the transcript) and, when it holds, the reason. It can do what the
strip does with the whole queue, at the Run tier (`workspace/session/queue`).

| On the phone | What happens |
| --- | --- |
| **Continue** on a held queue | The head goes out; the queue resumes, as **Send now** on the desk ✓ |
| **Send now** for one reply while a message is still on its way | The thread's queue says `delivering`. A desk asked anyway changes nothing, and answers `notRunning`, or `cannotSteer` for an agent that takes no words while it works |
| **Send now** for one reply during a review turn | `cannotSteer`, with the desk's words. The reply keeps its place |
| Take back one waiting reply | That one is gone; the rest keep their order and status. One already on its way to the agent is refused ✓ |
| **Discard** | The whole queue is thrown away ✓ |
| **Continue** or **Discard** on an unconfirmed send with no waiting replies | Clears the hold. The attempted message stays in the transcript. |
| Send a reply while the queue holds | It goes behind the held replies and releases them, in the order typed ✓ |
| A message from the Lead while replies are held | The person needs to release the held replies first |

When a Lead follow-up could not be confirmed and no other reply is due, a
new reply typed on the desk or phone clears the hold. A reply typed during a
turn goes when that turn ends cleanly. The Lead can send a new follow-up once
the person has spoken to it again. The attempted message stays readable in
the conversation and only a fresh send can deliver those words again.

A phone or browser can see a Team seat's waiting messages and take back
individual replies the person wrote.

### Sending later

| You do | What happens |
| --- | --- |
| **Send later** › *In 1 hour*, *Tomorrow at 9:00* or *At a time…* | Queued with its time (`sendAt`), even on an idle conversation. The row says *Sends at 2:00 AM* (*Sends tomorrow, 9:00 AM*, *Sends Fri, 9:00 AM*, *Sends Dec 22, 9:00 AM* from six days out) and is redrawn each minute |
| A time in the past (beyond 5 s of slack), more than 7 days out, or not a number | Refused by the wire validator; the dialog says why before it is sent |
| Its time comes, nothing running | Sent at once, as its own turn |
| Its time comes mid-turn | Waits for the turn to end, like any queued message |
| Enter on an idle conversation with only timed messages waiting | Sent now. A timed message holds only itself |
| An untimed message behind a timed one while a turn runs | Goes at the turn's end, past the timed one |
| Two timed messages | Each goes at its own time; at the same moment, in queue order |
| The turn fails or is stopped | Holds what was due; a message timed for later stays timed and goes at its time |
| **Send now** on a timed row | Its time is dropped and it goes as Send now always does; the call returns once it is on its way |
| The conversation is closed | Its timed messages stay; at their time the conversation is reopened and they are sent |
| The computer sleeps through the time | Sent within a minute of waking: the alarm looks at the wall clock at least once a minute |
| A send of a timed message fails | Put back where it was, behind any timed messages it had overtaken, and the queue is held |
| Edit, move or remove a timed row | As any row; an edit keeps the time |
| The conversation is deleted | Its timed messages go with it |
| The app is closed, and opens again before the time | The message is there with its time and goes then, as it does for a closed conversation |
| The app is closed at the time | It does not go by itself afterwards. When the app opens again the queue is held with *The time to send passed while HarnessDesk was closed.*, and **Send now**, Edit and Remove are there as for any held message. The composer's menu says *Sent only while HarnessDesk is running.* |
| The message came from a paired phone or browser, or one let it go on, and the app was closed since | It is held at its time: what the device may do was settled with the desk that ran then. **Send now** sends it |
| Its queue is held as the app closes, by a Stop or because a reply beside it was waiting | It is kept with that queue and goes nowhere before you let the queue go |

**Ordering rule.** The drain sends the first message in queue order that is
*due*: an untimed message is always due, a timed one from its `sendAt` on.
Messages not yet due are passed over, never waited for. A held (paused) queue
holds every due message. A reply behind a refused message carries its own hold
and the agent's reason (`QueuedMessage.held`): it is passed over like one not
yet due, and the queue reads as held while every due reply is held that way
(`queueAt`). Removing the last due message normally releases the hold. If the Lead's send could not be confirmed, the hold is set even when no
other message is due.

**One alarm.** The host keeps a single timer (`SendLaterAlarm`) for the
earliest future `sendAt` across every conversation, set again whenever any
queue changes (every change passes through the host's queue push) and when a
conversation is deleted; it is cleared on shutdown and set again at the next
start, for what was kept. Its timer never waits more
than a minute (`SEND_LATER_CHECK_MS`): a timer's clock stands still while the
computer sleeps, so the alarm rings to compare the wall clock with the earliest
time and arms itself again. When it rings, each idle, unheld conversation with
a due timed message is drained. A message whose time has come while its
conversation is busy is sent by the turn's end, not by the alarm. A queue
change only re-arms the alarm and never starts a drain itself, so a flush or a
Send now returns once its own drain has handed the message over.

**Not yet work.** A message timed for later is not counted as work until its
time comes: it does not keep an agent's runtime or a conversation's handle from
resting, it does not count in `workInProgress()` (a quit with *Keep agents
running* does not wait days for it), and status and attention views do not
read it as queued. The drain reopens a rested conversation at its time.

## Why it is built this way

### The queue is the host's

No backend has the concept, so something above them has to. A queue in the
renderer would die on ⌘R and could not fire for a window nobody has open, and
the host already folds every event — it is the one place that knows a turn has
ended, for every agent. It also becomes the machinery inter-agent delivery
needs ([multi-agent.md](multi-agent.md): *"held and delivered at the turn's
end"*).

It sits **beside** the conversation rather than inside it — the way approvals
do — because agent adapters re-emit whole sessions on a resume or a re-read,
and one of those must never be able to erase what you have waiting.

What waits is also on disk, with its conversation (`paused_replies` in
`sessions.sqlite`), written at each change, so a crash of the app loses none of
it. The system is asked to write each change out, but on a Mac it answers before
the drive has it for good, so a power cut can take the last one. A picture of more
than 16 KB is written once, beside its queue (`paused_pictures`): a move or a
removal then writes the short row alone, about 5 ms where five pictures of 2 MB
took 90. How it comes back depends on who acts next. A reply that waits for a turn would have to
fire by itself after a restart, perhaps the next day, into a conversation that has
no live agent, so it comes back held and waits for the person. A timed one was
given its moment by the person: while that is still ahead it goes on waiting for
it, and once it has passed only the person can say that it is still wanted. An
orderly end of the host therefore holds what is due, as Stop does, before it cuts
the running turns, and a start after a crash does the same. Only a person's
own replies are kept: a message with a Team's or the Lead's admission belongs to
the process that gave it, and one already handed to the agent may have arrived.
It is taken off the disk before it is handed over, so a crash in that moment never
sends it twice; where the disk refuses that, it is not handed over at all. One picked up and not yet handed over is put back first, and from then on the
host hands nothing over.
Composer drafts and refused messages use a
separate, tab-scoped `sessionStorage` mirror for a window reload, and the host
keeps them in `unsent.json` for a closed window or a quit (what is kept and for
how long: `docs/data-boundaries.md`). Text and path-based chips are kept;
pasted images are not, so Restore explains that an image was not kept.
Restoring a refused message swaps it with the words in the box. Its reason goes
with it, under **Message not sent.**; the words that made way were never sent and
wait under **Draft kept.**, with a Restore of their own.

### One message, one turn

Merging two of your messages into a single turn would put words in your mouth.
Each was written as its own instruction and each gets its own turn and its own
answer.

### Delivery only on a clean finish

A turn that was stopped or that failed **pauses** the queue and says why in the
turn's own words. This is the one place the design refuses to guess.

Consider what the two mistakes cost. If the queue fires when it should not, a
turn runs that you did not want — spending money, possibly editing files, from
instructions you wrote before you knew what you know now. If it holds when it
could have gone, you click **Send now**. So it holds, visibly, with the reason
on screen.

Pressing Stop is the sharpest case. You might mean *"stop and do this instead"*
— but you might mean *"stop everything"*, and the two look identical from here.
The strip shows exactly what is waiting and offers both answers.

### The composer says what Enter will do

The placeholder changes with the state, and the wording comes from the
runtime's declared capability rather than its name:

| State | Placeholder |
| --- | --- |
| New session | *Describe a task to start a session — / for commands, @ for files* |
| Conversation still opening | *Opening the conversation — you can keep typing* |
| Idle existing conversation | *Type a reply — / for commands, @ for files* |
| Busy, agent can steer | *Type the next message — ↵ queues it, ⌘↵ adds it to this turn* |
| Busy, agent cannot | *Type the next message — it is sent when this turn ends* |
| Busy, Stop pressed and not yet answered | *Type the next message — it is sent once this turn has stopped* |
| A merge asked for ahead waits | *A message now calls off the merge*, at rest too |
| Messages waiting (queue held or idle) | *Adds to the 1 message already waiting* / *Adds to the N messages already waiting* |
| A wrapped Team's conversation | *This Team is wrapped* |

**Stop and Queue sit side by side** while a turn runs: Stop takes the corner
position where Send was, and the Queue button appears inboard of it as soon as
you start typing. Neither replaces the other while you type, so the control
under your pointer never shifts meaning. The queue button appears only when
there is something to queue.

### A send that fails keeps the draft

The whole feature exists so that a typed message is never lost. A refused queue
or steer keeps your text and chips in that conversation's Restore list. Restore
brings them back to the composer and keeps a newer draft available in the list.
If adding to a running turn fails, its reason stays beside the message — whether
the turn ended, the connection was lost, or the agent timed out. The words,
path-based chips and reason survive a window reload through the same draft mirror.

## The strip

Above the composer, with the goal and the running jobs — ambient state about
the conversation, always on screen, never in the way when empty. Not at the
tail of the transcript: the queue is the *draft's* future, not the
conversation's past, and a strip that scrolls away is one that gets forgotten
with three messages in it.

```
┌────────────────────────────────────────────────────────────────────────┐
│ ≡+ 3 messages waiting — sent when this turn ends           Discard all │
│ ⋮⋮  1  Reply with exactly: SECOND                1 file     next       │
│ ⋮⋮  2  Reply with exactly: THIRD                1 context   then  ^v✎✕ │
│ ⋮⋮  3  Reply with exactly: FOURTH                                      │
└────────────────────────────────────────────────────────────────────────┘
```

Each row carries a grip handle for dragging, its position number (or a spinner
while being handed to the agent), what was typed, counts for any attached
files, images or context blocks, and **held** on every row when the queue is
paused. The order is the numbers; no word repeats it.

Every waiting row has a **Send now** button, always visible: it is the one
control a person reaches for mid-turn, and a hidden one is the reason
interrupting felt like a keyboard trick. What it does depends on the turn and
the agent, and its hover says which. While a message is on its way and no turn
has begun for it, there is nothing to add to or to stop, so the button is off
(`SessionQueue.delivering`). It is off too during a review turn on an agent that
can be steered, since a review takes no words:

- **Nothing running, or the queue held:** that message goes first, and the rest
  follow it as usual.
- **A turn running, on an agent that can be steered:** the message is added to
  the running turn, and the rest still wait for the turn to end.
- **A turn running, on one that cannot:** the turn is stopped and that message
  opens the next one. This stop is the person making room, so unlike Stop it
  does not hold the queue.

Edit and remove appear on hover. A row being delivered shows a spinner and
loses its controls, so there is nothing to fight over. Held, the header turns
amber and names the reason.

Every control is a *request* to the host, and the rows redraw from the queue
event that answers it. That is what keeps two windows on the same conversation
from disagreeing.

## What travels

A queued message carries the same content that would have gone to the agent:
text, images, `@` file mentions, skills, and any resolved context blocks (from
plugin context chips or page annotations).

Two limits apply before queueing:
- **Action commands bypass the queue.** An inline slash command with arguments
  (`/open src/a.ts`) runs locally on the workbench immediately on Enter; it is
  never sent to the agent and does not queue.
- **Images require agent support.** If an agent's runtime declares no image
  capability, attaching an image is refused with a warning notice rather than
  queued.

Editing keeps the message in its row. The row editor shows its text and carried
items together; saving replaces that one message's complete content in place.
Resolved context blocks stay as **note chips** holding exactly what was queued.
The provider is not asked to resolve again — its chip was already consumed —
and editing never changes the composer or its draft.

## Where the code is

- `packages/protocol/src/session.ts` — `QueuedMessage`, `SessionQueue`,
  `QueueStatus`, `emptyQueue`.
- `packages/protocol/src/events.ts` — `session/queue`, the whole list replacing
  the previous one.
- `packages/protocol/src/wire.ts` — `turn/queue` (and its `afterDeny`),
  `turn/queue/cancel`, `turn/queue/update`, `turn/queue/move`,
  `turn/queue/flush`, `turn/queue/now`, `turn/queue/clear`, and `queues` on the
  `sync` notification; `workspace/session/queue` for the phone.
- `packages/server/src/send-later.ts` — `SendLaterAlarm`, the host's one timer
  for timed messages; `packages/protocol/src/session.ts` — `sendAt`,
  `SEND_LATER_MAX_MS`, `sendAtProblem`, `isDueQueued`.
- `packages/ui/src/components/SendLater.tsx` — the composer's Send later menu
  and time picker; `packages/ui/src/lib/queue.ts` — `sendLaterTimes`,
  `sendAtLabel`, `pickedSendAt`.
- `packages/server/src/registry.ts` — `SessionRecord.queue` and its mutators;
  `QUEUE_LIMIT` (25), `QUEUE_CHAR_LIMIT` (100,000).
- `packages/server/src/methods/turns.ts` — handlers for `turn/queue`,
  `turn/queue/cancel`, `turn/queue/update`, `turn/queue/move`,
  `turn/queue/flush`, `turn/queue/now`, `turn/queue/clear`.
- `packages/server/src/host.ts` — `#drain`, `#queueBusy`, `#sendNow`,
  `#sendQueuedNow` (and the one stop it lets through without holding, which a
  refusal's reason also takes through `queue.goesNext` once it cannot join the
  running turn, `#refusalReasonNext`, and a person's Stop
  clears through `queue.stopHolds`), holding on uncompleted turns, and holding
  on runtime detach.
- `packages/server/src/phone-thread.ts` — `phoneQueue`, the queue as a phone
  reads it; `packages/server/src/phone-work.ts` — `sessionQueue`, and the
  phone reply that releases a held queue.
- `packages/ui/src/lib/queue.ts` — `describeQueued`, `queuedLabel`.
- `packages/ui/src/components/WaitingMessages.tsx` — the strip, also on the Lead’s page through `LeadWaitingMessages.tsx` (drag-and-drop,
  arrow buttons, editing into note chips, discard, Send now per row).
- `packages/ui/src/components/Composer.tsx` — Enter and ⌘↵ / Ctrl+↵ dispatch,
  placeholder text, Stop and Queue buttons.

## Decisions recorded

- **Enter queues; it does not steer.** Steering is a real feature and it kept
  its shortcut (⌘↵ / Ctrl+↵), but it cannot be what the *default* key does
  when every runtime without `capabilities.steer` refuses it. Offered by capability, never by
  brand.
- **The composer uses one path for sending**, idle or busy. The host decides
  whether it waits — it sends at once on an idle conversation — so the
  renderer and the host cannot disagree about the state at the moment Enter was
  pressed.
- **Send now is per message, and works mid-turn.** One button on the row a
  person means, on every runtime: steering where the agent can take it, a stop
  and a send where it cannot. A stop pressed on its own still holds the queue;
  only the stop this button makes is followed by the message it made room for.
- **A refusal's reason never waits behind a hold.** It is the answer to the
  agent's own request, so it joins the turn that asked where the agent can
  steer, and otherwise goes next even when the refusal ended the turn; only a
  Stop the person presses holds it. See `docs/decisions.md`.
- **A held queue is releasable wherever the person is.** The phone shows the
  hold and its reason and can continue or discard; a reply typed there
  releases the queue behind what was waiting.
- **A full queue is an error, not a drop.** A cap that silently swallowed the
  message would be the original bug wearing a different hat.
- **An agent going down holds rather than clears.** A runtime that went down
  came back once already; your words are the part worth keeping. **Send now**
  then means it: the drain reopens the conversation itself where the agent can
  be resumed, rather than finding no handle and holding again with the same
  sentence.
- **After a host restart only a message whose time is still ahead goes by
  itself.** A stale message that fires later is worse than one that waits, so what
  waited comes back held, and so does a timed message once its time has passed,
  even by a minute: the app cannot know whether it is still wanted.
- **What waits is saved at each change, not only at the quit.** A crash lost it
  before. It costs a write as a message is queued, one as it goes, and one for each
  edit, move or removal in between. Nothing is written while the person types, and
  a message that goes straight out is never written here.
- **An older version, and back again.** 0.8.0-beta.7 and before read only a queue
  that is held and has no large picture. They show none of the others and leave
  them on the disk, unless that conversation gets a held queue of its own. The next
  newer version puts such an old row back as it lies there: held, or timed, and
  then it goes at its time.
- Refused drafts remain until restored or removed. They are kept as the words in
  the box are: in `sessionStorage` for a reload, by the host for a restart.
- **Action commands bypass the queue.** Inline workbench commands (`/open`)
  execute locally upon pressing Enter; they never wait behind an agent turn.
- **Context chips stay note chips on edit.** An edited message preserves
  resolved context blocks without re-querying consumed providers or dumping
  raw text into the composer.
