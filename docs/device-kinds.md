# Device kinds: a phone, a browser, and an assistant

Everything that paired with this computer used to be a phone: one table of
calls, and the person's default grants (read, run, answer). A paired device
now has a kind: a browser reads until the person turns on more at the computer, and an assistant connected
through the person's account to a few words and to the starts the person
ticked. This page is the rule, what each kind may do, and what the desk keeps.
The code is `packages/phone-link` (the registry and the session),
`packages/server/src/browser-desk.ts`, `browser-device.ts` and `assistant-device.ts` (each kind's
table and what it is sent) and `packages/server/src/phone-link.ts`.

## The one rule

**The kind is fixed when the person presses the button at the computer. It
travels inside the code that button made. What a device says about itself can
get it refused, and nothing else.**

- There is one button per kind: in Settings › Mobile **Show code** for a phone
  and **Show link** for a browser, and in Settings › Permissions **Connect an
  assistant**, which is there only while the account service says it makes a
  code for one. The desk keeps the kind beside the code's one-time secret
  (`DeviceRegistry.issueOffer`).
- A device that pairs with a secret becomes the kind kept with it. A device
  that claims nothing gets the code's kind.
- A device may say what it is as it pairs (`EnrollMessage.kind`). A claim that
  is not the code's kind is refused with `code-rejected`. It is compared after
  the secret matches and before the code is spent
  (`DeviceRegistry.redeemOffer`), so the code stays good for the right device.
  The person is not asked and nothing is recorded for them.
- A kind never changes after pairing. To change it, remove the device and
  pair again. A device already paired here as one kind that shows a code of
  another is refused the same way, before the code is spent, and keeps what it
  had: a paired phone handed a browser's link stays the phone it was.

## The code

- A desk that knows kinds writes `kind` on every code, a phone's included
  (`PairingOffer.kind`). A code with no kind comes from an older desk.
- One code is live at a time, across kinds. Making one of any kind retires
  the one before it, and the page that showed it says it was replaced.
- An assistant's code follows every rule of a browser's below. It also names no
  computer, since the service that holds the assistant's key reads it.
- A browser's link can be made only while this computer is signed in and
  Reachable from your phone is on. It carries the account's invite and no
  address on this network: a browser reaches the computer through the
  account's relay and no other way. The invite is asked for as a browser's, so
  the account links the device as one. Signing out, or turning Reachable off,
  ends a link that was not used yet; turning it on again does not bring it back.
- The desk holds a browser to that way in (`EndpointDeps.nearby`). On this
  network a browser's link pairs nothing and stays good, and a paired browser
  does not sign in. It is not told it is unpaired, since its key is still good
  through the relay. So ending a browser's account link ends its reading.

## What each kind may do

| | Phone | Browser | Assistant |
|---|---|---|---|
| Reading (`read`) | when allowed | when allowed | when allowed |
| Starting work (`run`) | when allowed | per browser, at the desk | when ticked: a saved Flow, never a stop |
| Answering (`answer`) | when allowed | per browser, at the desk | never |
| Use apps (`screen`) | per phone, at the desk | never | never |

- **Granted at pairing.** A phone gets the person's default grants, as before.
  A browser gets exactly `read`, whatever the defaults are; Start work and
  Answer are two switches on its row in Settings › Mobile, off until the person
  turns each on there. An assistant gets
  `read`, and `run` when the person ticked Start work.
- **A ceiling.** Each kind has the most it can ever hold (`KIND_CEILING`). It
  is applied when the person allows a device, whenever grants are changed, in
  the registry itself, and when the device file is read, so no caller and no
  restored file can widen a device.
- **A table of its own.** A grant is not enough to hold a kind to less. Each
  kind has its own list of calls and topics, chosen for every call from the
  device as the registry holds it then. A call outside it answers
  `notOnPhoneSurface` before anything of the request is read.

### What a browser may ask for

A browser asks through the phone's own calls, each at the tier a phone needs
for it (`BROWSER_DESK_SURFACE`). It has no call of its own, and none that a
phone lacks.

- **Reading**: the work and its lists, one conversation with its photos,
  changes and background tasks, marking it read or unread, a Team's run with
  its changes, findings and saved Flows, the Lead's conversation and timetable,
  what a Flow's step waits for, and plugin cards.
- **Start work** (`run`): ask what a picked agent offers, start, message, add to a running turn, queue, stop,
  rename, pin and archive a session; make its permissions more careful; change
  its model and effort; preview, start and stop a Team; run a check again; write
  to the Lead, stop it and let it go on; press a card's button.
- **Answer** (`answer`): decide an approval, a question, a Flow step, a card's
  question and what the Lead waits for.
- **Not in a browser:** the computer's screen, signing agents in, deleting,
  wrapping a Team, the Lead's rules, limits, memory and settings, and what any
  paired device may do.

It hears `workspace`, `thread`, `lead`, `cards` and `presence`. No notification
is sent to a browser. `workspace/read` is run with nothing asked
(`browserParams`): a page is sent the usage the desk last read, and does not
make it read again.

What a browser sends is held to more than its tier (`browserRefusal`), on the
desk and not only in the page:

- **Once.** An approval, a Flow step and a request of the Lead's worker are
  allowed once or declined. What would stand for longer is chosen at the computer.
- **A key.** A start, a message, words for a turn, a stop and a check run again
  carry one, a string of the key's own form (`PHONE_START_KEY`), so a page that
  lost its link and asks again does it once ([phone-actions.md](phone-actions.md)).
  An agent that refused to open the session made nothing, so that key is free
  again and the reason is said. A start whose answer was lost keeps its key, and so
  does one whose agent opened the session and then refused its effort or mode.
- **Permissions at a start.** A session starts on what it would open on by
  itself or on something more careful, by the rule a running session's
  permissions are changed by (`phonePermissionValues`). A wider choice, or one
  that has another agent approve, is refused before anything is made. The page
  is offered only the choices it may pick (`startDefaults.permissions`). It is
  the same for every agent: each is judged by what it says of its own controls.
- **A session that asks.** With Start work alone a browser sends a message, words
  for a turn or a waiting reply only to a session that still asks. One the person
  set at the computer to run without asking, or to have another agent approve,
  takes nothing from it: nobody who may approve would be asked. One that cannot
  say how it stands takes nothing either (`leavesApproving`): no permission
  setting shown, a value its agent does not list, or one its agent left out when
  it ranked them. The desk asks as the call arrives, and again at the moment the
  words would go, a new session's first message included.
- **A reply that waits** is asked about when its turn comes, where the browser
  wrote it. Where the session no longer asks, the
  queue stops with the reply in it and says why. It stops as well when the browser
  has lost Start work or was removed. The person sends it on: Send now at the
  computer or on a phone, or Continue on a phone.
  What the person wrote stays the person's: a browser may let a stopped queue go
  on only while the session asks, and what the person changes after that, the
  setting or the browser's own switches, is not asked about again for their words.
- **Words for a turn that is running** need a turn that has asked from its
  beginning: an agent may keep to what a turn began on. The browser may make the
  session more careful, and then write to its next turn. A browser that may also
  answer, and a phone, are not held to any of this.
- **Declining with a reason.** The reason goes to the agent as a message, so it
  needs Start work as well as Answer. With Answer alone a request is declined
  without one, and `capabilities.denyWithReason` and
  `capabilities.cancelWithReason` are false.
- **What it was shown.** One of the Lead's cards is decided only as the page was
  offered it: that card, at that revision. A plan that repeats by itself, a
  plan that asks for more money or rounds than the goal has now, a
  result that is published by accepting it, a change of the Lead's permissions
  or limits, and a card that cannot be read whole say `atDesk` and are decided
  at the computer.
- **A start is counted** with the phones' in one daily number, and its Run says
  `startedBy.via` is `browser`, with the browser's name. The phones' switch for
  saved Flows says nothing about a browser: its own row does.

Turning a switch off holds for the next call, and for one the desk is still
getting ready: whether the browser may start work is asked again right before a
session is made, a message is sent, a check is run again or a Run is started or
stopped, and a browser that was removed meanwhile may not. A call refused for it
says one thing more than no: a page that asks again, with the key it used, about
something the computer took before the switch went off is told what came of it
([phone-actions.md](phone-actions.md)), cut as that answer always is. Nothing is
done for it, and an assistant is not told. The open page is told at once (`may` in `workspace/read` and its
event), and draws only what is granted. Every call of a browser's that starts or
answers something is written to the desk's log, with the browser and the call
and nothing of what it said.

### The words it was let in under

The dialog that lets a browser in says what it reads. Those words have a number
(`BROWSER_AGREEMENT`), kept on the device (`agreed`). A browser let in before it
could read conversations agreed to less: it keeps the four calls and the one
topic it had (`BROWSER_SURFACE`: `workspace/read`, `workspace/team/run/read`,
`workspace/team/changes` and `phone/unpair`; `workspace`), whatever is turned on
beside it. Its row in Settings offers **Allow** for reading conversations, with
today's words, and the two switches once that is done. Agreeing gives reading
and nothing else: Start work and Answer are off after it, whatever the record
carried from before.

Both switches go off by themselves once the browser has not connected for thirty
days (`BROWSER_UNUSED_MS`), and it goes on reading when it comes back. The days
count from when it was last here, or from when the person last turned a switch
on if that is later. It is decided as the browser signs in, before it may ask for
anything, and the desk also looks as it starts and a few times a day, so the row
of one that is still away says **Turned off after 30 days unused**. That line
stays until the person moves the switch, and turning one switch on brings back
no other.

"Here" is when the browser last said something, not whether a connection looks
open, so a computer that slept for those days counts them, and a browser that
was silent for thirty on an open connection signs in again first. A time the computer's
clock has not reached yet cannot be right, and the thirty days start over from
now. A clock put forward by more than that looks the same as a long sleep: the
switches go off, and the row says so.

A browser's row changes one thing at a time (`phone/device/update` with `turn`
or `agree`), and the desk changes that against what it holds. A window that read
the row earlier cannot put back what another one took away, and a whole list of
grants for a browser is refused.

### What a browser is sent

A browser's page is served by the account's site, so it is sent less than a
phone's app. Every answer is built by naming what goes in, against a declared
type (`packages/protocol/src/browser.ts`, `browser-shape.ts`): a field added to
a phone's answer reaches no browser until it is named there, what cannot be read
is left out, and an answer that cannot be read at all is refused. So:

- an agent is told by its own name (`agent`), never by one the person typed for
  an account, and a second account of it by a number ("Codex 2");
- usage is how full each allowance window is, when it starts again, and a
  conversation's new input and output token count;
- `workspace/read.projectChoices` lists each project's name and whether it
  offers a new worktree. Starting in one uses the same Run grant as a local
  session start. The desk chooses the checkout path and starting ref;
- a request for approval is there with its command and reason whole, or not at
  all, and the same goes for a Flow's preview and for a plan of the Lead's;
- a Team that needs an answer can carry `items[].team.ask` in `workspace/read`
  and the `workspace` event. It has `member`, `title` and optional `detail`
  from the same masked request as the phone's conversation. With Answer on,
  a preview backed by a conversation card also carries its `session` and
  `request` IDs for the corresponding answer call. With Answer off, the
  browser still gets the preview words and can read the conversation.
- the Lead's memory, rules, settings and money limits are not sent; a plan says
  its rounds. What the desk writes to its Lead when a saved task's time comes
  names those limits, so a browser is sent one line of it, the task's title;
- a Team's run page (`workspace/team/run/read`) says what the phone's does of
  where the Run stands: `why` it stands still, the `round` it is in, and what
  this browser may do about it: `canStop`, and `canRunAgain` with what to start;
- each step of that page, and each request a seat makes, names its conversation
  (`session`), the id the phone has. The browser may read that conversation, so
  the page can open it. A browser under the older words may not, and is told
  neither;
- a refusal and that reason name an account by its agent, as above, whatever the
  person typed for it and whatever its sign-in is called; every sentence that says why goes
  through one place (`browserRefusalWords`), and one kept with a start is kept
  that way, since the account may be gone when it is read. A name that is one of
  the plain words those sentences are made of says nobody's, and stays;
- an answer the desk keeps under a key is cut to its named fields when it is
  answered again, as it was the first time;
- an answer about one thing the person opened, whose type is made for a phone
  field by field and names no account (a change, a finding, a background task, a
  plugin card), is passed on as the phone has it.

A sentence of the desk's that says "this phone" says "this browser" to one.

### What a browser under the older words is told of the work

Its `workspace/read` and its `workspace` event are one
projection, built by naming what goes in (`browserWorkSnapshot`):

- the desk's name;
- for each row: `id`, `kind`, `title`, `project`, `archived`, `phase`, `line`,
  `updatedAt`, a Team's `agents` and its run as `{ id, state, needs, path }`.

`agents` is what the row's marks are drawn from: `{ name, brand }` for each
different agent in the Team, in seat order and at most eight, where `brand` is
the key of a mark and is left out when there is none. `name` is the agent, not
the account it runs on, so two accounts of one agent are one entry. A Team that has no Run
has them too. `path` is the Team's progress: `{ name, state }` for each step of
its Flow, at most 40, where `state` is `done`, `working`, `waiting` (for the
person: a request, a card its seat blocked by hand with a reason, or waiting
replies that were held), `blocked` (it waits for evidence, or stands in a
stalled Run), `stopped` or `future`. It is derived on the host by the
rule the desk's own page for a Team follows.

Nothing else of the phone's snapshot reaches a browser: not usage, the Lead's
board, its autonomy table or memory, models, the agents this desk has, plugin
jobs, a cost, or anything more of a seat than its agent's name and mark. The event ring holds one payload per event, the phone's, so a browser's
event is cut from it for each connection as it is sent and again on resume,
and a repeat that changes nothing for that browser is not sent.

A Team's run page (`workspace/team/run/read`) is cut the same way
(`browserTeamRun`, type `BrowserTeamRun`): the phone's page field by field,
without the name of whoever started or stopped the Run (`startedByName`,
`stoppedByName`), without the desk's own sentence for why it stopped or
stalled (`reason`, and the `detail` of what waits at the desk), which can name
accounts, with the agent
itself where the phone reads the name of its account and its model only where
no such name can be in it (`runs`), and without
each need's `session` and `request`, the ids the answer calls take and a
browser can never make. Its `plan` is the Flow the Run follows, so that a page
can draw the steps that have not opened yet: `steps` (`{ name, kind, count }`,
`count` only above one), `links` (`{ from, to, word }`, two places in `steps`
and the answers that take that way) and `start`. Each opened step says its
place there in `at`. A plan carries no command, agent, title, input or grant,
and a Flow of more than 40 steps or 120 links has none. A field added to the
phone's page later reaches no browser unless it is named there. A desk older
than `agents`, `path`, `plan` and `at` sends none of them. The one answer a browser gets whole is the
Team's change (`workspace/team/changes`): that is the content the person
asked to read, and it carries nothing about anything else.

## An assistant

An assistant connected through the account is not end-to-end encrypted to a
person. HarnessDesk's service holds its key and passes on what it is sent, so
that service and the assistant's company can read every answer. The person
agreed to four kinds of words passing that way, and the page they allow it on
says so: **the names of their projects, the names of their Flows, a Team's
goal, and the state of a Run**. Beside those an answer carries ids, times,
counts and yes or no. The service keeps none of it.

So an assistant's calls and answers are not a phone's with parts taken out.
Each call is made anew from what its table names, before the link says who is
asking (`assistantParams`). Each answer is made field by field
(`assistantResult`). A field added to a phone's answer reaches no assistant.
This is the whole list, and `assistant-device.test.ts` fails when an answer
and this table differ:

<!-- assistant-fields -->
| Call | Needs | What is asked | What is answered |
|---|---|---|---|
| `workspace/read` | `read` | nothing | `projects[]` `items[].id` `items[].kind` `items[].title` `items[].project` `items[].phase` `items[].updatedAt` `items[].team.run.id` `items[].team.run.state` `items[].team.run.needs` `capabilities.startFlow` |
| `workspace/team/flows` | `read` | `project` | `flows[].id` `flows[].revision` `flows[].name` `code` |
| `workspace/team/preview` | `run` | `project` `flow` `revision` `goal` `key` | `key` `goal` `project` `flow.name` `expiresAt` `startsLeft` `code` |
| `workspace/team/start` | `run` | `project` `flow` `goal` `key` | `id` `run` `code` |
| `workspace/team/receipt` | `read` | `key` | `state` `id` `run` `code` |
| `workspace/team/run/read` | `read` | `id` | `team` `run` `flow.name` `state` `needs` `startedAt` `endedAt` |
| `phone/unpair` | `read` | nothing | nothing |
<!-- /assistant-fields -->

- `title` is the Team's goal. Only Teams are listed, never a conversation, and
  none the person wrapped. A phone's row does not say a Team was wrapped, so
  the desk looks at its own list of Teams for each read, and when it cannot,
  the read fails rather than list one. `needs` is a number: what a Run waits
  for is read on the desk or the phone.
- **A Flow's id is a word made for assistants**, not the name of its file: a
  file can be named after a person. The word is made with a key of the desk's
  own that is never written or sent, so nobody on the way can check a guess
  against it. It lasts until HarnessDesk quits, and then the list is asked for
  again. What tells two projects of one name apart is made the same way.
- `projects` are the ones an assistant may start work in, the same that a start
  is held to. The home folder is not one of them, whichever way it was opened,
  since its name is usually the person's, and neither is a project only a backup
  listed, until the person opens it. A Team's `project` is found by the folder
  the Team is in and told by the same name; a Team in a folder that is not one of
  them is listed without one, also when an open project has that folder's name.
- An assistant that knows a wrapped Team's id, such as one it started, can
  still read the state of its Run: that is one of the four things above, and
  how it learns that the work ended.
- **Never:** a conversation, code, a command, a check's name or output, a path,
  a branch, a commit, a review, a reason in words, an agent, a model, a seat,
  or the name of a computer, a phone or a person.
- **A refusal is a code.** The desk's sentence can name an agent or a seat, so
  it stays here. A failure is `badRequest`, `phone-link-unavailable` or
  `methodFailed`, and the link itself answers `notOnPhoneSurface`,
  `tierNotGranted`, `revoked` or `busy`: each with a fixed sentence of our own.
- **It hears nothing.** No topic is an assistant's, and no notification is sent
  to one. It is connected while it asks.
- **Starting is its own permission** (`run` on its row), not the phones' switch
  in Settings › Mobile. Listing Flows answers `off` without it. A start needs
  the key of a preview, so the phone's older start without one is not here.
- **Without Read it may do nothing.** Every kind but a phone is let in to read,
  so a row with no `read` holds no tier at all. An answer still being made, or
  waiting behind another to be sent, when Read is taken away is not sent.
- **A start is asked about to the last moment.** Whether the assistant may
  still start work, whether it is still paired as it was when it asked, and
  whether the project is still open, is looked at again right before the Team
  is made, as for an assistant on this computer. If any of them went, no Team
  is made and the start does not count.
- **One count.** Its starts come out of the one daily number of every
  assistant, the ones on this computer included (`McpStarts`, Settings ›
  Permissions). A second way in is not a second allowance. The phones' number
  is apart. What became of each request is kept in `assistant-starts.json`
  (`AssistantStarts`), as a phone's is. A request whose record is gone, by age
  or because the file could not be read, is looked for on the Runs, which carry
  the device and the request they came from. So it never makes a second Run.
- **The Run says who.** `startedBy` is stamped `assistant` with the device's id
  and the name it paired with.

## What the desk says to a device

A phone the person removed is told "this phone was removed", and a browser or
an assistant "this device was removed".

`enroll.ok` and `auth.ok` say the `kind` and the `tiers` the desk holds the
device as. A page that is told it is anything but a browser shows nothing and
removes itself.

An assistant is told those two and, as it pairs, its own device id. It is not
told the rest of what a phone or a browser is: the key its notifications would
be sealed with, what the desk runs on, and the event position (`epoch`, `seq`),
which would say how busy the computer is. It hears no event, so a `resume` from
one is a message the desk does not know, and closes the connection. The shared
contract holds these two answers as messages of their own (`AssistantAuthOk`,
`AssistantEnrollOk`), which refuse anything more; a phone's are as they were.

A key is one kind here. A second pairing of the same key as another kind, even
one the person allows while the first is still being answered, is refused as a
code that is not accepted, and what is paired stays as it is.

## What the desk keeps

- **The device file** (`phone-devices.json`). `devices` holds phones only.
  Every other device, and every entry of a kind this build does not know, is in
  a second list, `others`. A build from before kinds reads `devices` alone, so
  it can never load a browser as a phone. When such a build rewrites the file
  it drops `others`: a downgrade forgets browsers and assistants. A forgotten
  one is refused as not paired.
- **A Run a browser started** says so (`startedBy.via` is `browser`), and is
  kept in words an older build reads: the file has a phone's stamp with
  `device: browser` beside it, a field v0.8.0-beta.4 passes over. After a
  downgrade that build carries the Run on and calls it a phone's; read here
  again it is a browser's.
- **A Run an assistant started** says `assistant`. A build from before that word
  cannot read it, so after a downgrade it holds back the Team of such a Run
  instead of carrying it on. The Run itself is kept, and reads again on a build
  that knows it.
- **A kind this build does not know** is written back as the JSON it was. It
  gets no access and no row, is not counted, and is not told it is unpaired,
  which would have it delete a key that is still good on the build that made
  it.
- **Eight devices in all**, every kind together.
- A device stored with no kind is a phone, with the grants it has. Nothing of
  a device paired before kinds is rewritten.

## When a browser or an assistant goes

An assistant has no way in but its account link either, so everything here
holds for one as for a browser.

- The person removes it, a browser in Settings › Mobile and an assistant in
  Settings › Permissions, or it removes itself: as a phone.
- The account ends its link: the desk drops the browser from its list, since
  it has no other way in. The relay says so when it happens, to a desk that is
  connected then. A desk that was not (asleep, off the network, closed) learns
  it from the account's list, which names every device the account links to
  this computer, browsers beside phones. Nothing in the list says which is
  which; the desk goes by its own record of the kind. A browser is dropped
  when a read asked after it paired does not name it, and when the list named
  it before and no longer does. A read that began before the browser paired,
  a status older than its link and a read that fails drop nothing.
- A link can end while Mobile is off, or while the desk is signed out, and the
  relay says that to nobody. So when the desk is signed in and still holds a
  browser or an assistant that the account's list has not named, the link reads
  the account once more. One read that succeeds, asked after that device paired,
  settles it for that device. A device that has just paired can have the account
  read twice: at once, and about five seconds later when the first read brought
  no answer. After that the link repeats nothing on a timer of its own: it asks
  again when the account is next heard from. (The account service itself tries a
  failed read again, after 30 seconds and then twice as long each time up to 15
  minutes.)
- One that is let in just as the desk signs out, or as the account ends its
  link, is written to the list after that was heard. After a sign-out it is
  dropped as soon as it is there. After an ended link it is dropped by a read of
  the account asked once it is there, normally within a minute; a list from
  before that still names it is not believed.
- This computer signs out: every browser is dropped. That is a sign-out made
  here, one the account made from elsewhere, and one made while Mobile was
  off, which the link hears as it starts.
- A sign-in the desk still holds and cannot use at the moment is not a
  sign-out, and drops nothing: storage it could not open, or an account it
  could not read yet. The account's status says so (`held`).
- A phone keeps its pairing on this network through all of these, as before.
- Use apps counts phones only. A paired browser does not keep that switch on
  after the last phone is removed, and is not a phone whose leaving turns it
  off.

## The account's own list

The account's list of what it links to this computer (Settings › Mobile, and
the count in the account menu) names every device it links, phones and
browsers alike, and says of none which it is. This computer's device list
does. So the host joins the two by the device's id before the list reaches the
window (`accountForWindow`, `packages/server/src/linked-devices.ts`): from the
phone link's live list while Mobile is on, and from the saved list, which it
only reads, while Mobile is off.

- While every entry is a phone the list is **Linked phones**, as it always
  was. Once one is not, it is **Linked devices**, and each row says in a word
  what it is: Phone, Browser, Assistant or Device.
- A device the account links that this computer has no record of gets no kind.
  The page calls it a device, never a phone.
- Unlink is the same act for every kind.
