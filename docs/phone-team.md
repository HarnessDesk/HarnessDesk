# Starting a saved Flow from a phone

A paired phone can start a Flow saved in an open project as a Team run on this
computer, follow it, answer what it asks, and read what came of it. This page
is what that door is and the rules it keeps. The wire shapes are in
`packages/protocol/src/phone.ts`; the tiers are `PHONE_POLICY` in
`packages/server/src/phone-link.ts`.

It is a door of its own. It is not the window's start (a phone sends no Flow
text and no seat choice), and it is not the MCP door (it has its own switch
and its own count, and a Run it starts says a phone started it).

## The rules

1. **Off until the person turns it on at the desk.** Settings › Mobile › *Let
   paired phones start a saved Flow*, off by default, kept in
   `phone-starts.json` in the desk's state directory. No phone method reads or
   changes the switch. While it is off the snapshot says
   `capabilities.startFlow: false`, listing, previewing and starting answer
   `code: 'off'`, and the phone offers the plan path it always had. A key that
   was already used still gets its answer, a receipt is still read, and a Run
   can still be stopped. A desk launched with
   `HARNESSDESK_PHONE_STARTS=1` starts with it on, which is how a test rig
   opens the door with nobody at the desk. Like the launch defaults of Mobile
   and the Lead it applies only while no choice is saved: the switch in
   Settings shows it, and turning the switch off, or on, is the choice that
   stands from then on.

   A `phone-starts.json` that is there and cannot be read whole (it is not the
   file this desk wrote, a number in it is out of range, its saved choice is
   there and is neither yes nor no, or one of its keys cannot be read) is not
   a missing file. The door then reads as off, whatever the launch default
   says, and nothing is written over the file: no start is admitted and no
   stop is taken, because the desk no longer knows which keys were used. It
   stays so until the person sets the switch at the desk. That copies the
   damaged bytes aside as `phone-starts.json.damaged-<hash>`, kept for whoever
   wants to read it, flushes the folder so the copy's name in it lasts, and
   then puts the new record in the file's place in one step, so there is never a moment with no file, which a restart would read
   as a desk that never kept one. If that write fails the record is still the
   damaged one and the door stays closed. The new record's count for the day
   is the Runs phones started that day, counted from the Runs themselves, and
   the switch answers with the record as it was saved.
2. **The phone is its own origin.** The host stamps the Run
   `startedBy: { via: 'phone', client, name, request }`: the paired device's
   id and name as the link proved them, and the key of the request. No wire
   param carries or changes it; the link overwrites `device` and `phone` on
   every call that needs them.
3. **Saved Flows only.** The phone names a Flow by its catalogue id and sends
   one piece of text, the goal. The host reads the saved text itself. Flow
   source, seats, ceilings, commands and evidence are not wire params: the
   validators refuse the fields. A saved check runs as declared. When **Write
   and review** has no check, a phone or browser preview uses the project's
   declared test command when available and shows it before **Start**. The
   check runs after each committed write, and a failure sends its output back
   to the writer. Without a project command the write goes straight to review.
   Start uses the command that was previewed. The goal fills a card's title
   and cannot supply a command.
4. **Attended work, a new Team, a checkout of its own.** A phone start is
   always attended, never continues an earlier Run and never reuses a Team.
   Work started away from the desk never touches the project's own checkout,
   which the person may have open with work of their own in it. The engine
   gives a role its own checkout only where the Flow says so, and runs a check
   where the work it follows was written. So the door offers only a Flow whose
   writing roles say `isolate: true`, whose first step works in a checkout of
   its own, whose checks each follow a step that writes on every route that
   reaches them (a check with no writer before it has no checkout of its own),
   and whose checks name no folder of the project (`cwd`); or a Flow with a
   `base`, which always isolates. The host gives the built-in **Write and
   review** writer its own checkout for phone and browser starts too. A Flow
   that begins by reading is offered while its checks come after a writer.
   At the preview the door also refuses
   a Flow one of whose seats the engine would open in the project's folder,
   and it reads the writers again from the seating, with the engine's own test
   (`writes` in `packages/server/src/flow-handed.ts`): a step that may write by
   its grant and is seated with an agent that only reviews is no writer, and a
   check after it is refused. The engine keeps the same rule where work
   happens, for what no file can show (a writer's card abandoned behind a rule
   with no `when` leaves the next step nothing to be handed). In a Run started
   away from the desk, by a phone, by a browser or by an assistant connected through the
   account, a check that has no writer's checkout to run in and no `base`, and
   a seat that is neither isolated nor cut from work it is handed, are refused
   before they run or open, and the Run stalls with the reason
   (`CHECK_IN_PROJECT_FROM_AWAY`, `SEAT_IN_PROJECT_FROM_AWAY`). Reading a
   Flow's routes for these rules enters each role once, so a Flow with many
   ways through it is read as fast as one with a single way. A Flow with a step a
   plugin runs, a Flow a plugin provides, one in the old format, one with an
   error, one that asks for more than a goal, and one whose check command a
   phone is not sent whole (it names a home folder, or holds what reads as a
   key, a cookie, a secret's value or any other credential the desk's own
   screen knows)
   all start at the desk: the door answers `notStartable`. A Flow whose file
   name would not reach a phone exactly as it is (an address, something
   key-shaped, or 40 or more letters, digits and hyphens with no space, which
   the phone's text cleaning reads as a key) cannot be named for a start.
   Give such a Flow a shorter file name to start it from a phone.

   The phone gets a separate list, `atComputer`, for saved Flows these rules
   keep off the start list. Each row gives only a cleaned name and a short
   reason (up to 240 characters). Where the only name is the file name, the
   row says “A Flow”. Each list holds up to 50 entries in catalogue order.
   The desk leaves out `atComputer` when empty and never sends it to a browser
   or an assistant.
5. **Tiers.** Listing Flows, reading a Run and its change, and asking what
   became of a key are Read. Previewing, starting and stopping are Run. A
   phone without the tier is refused by the link before the host sees the
   call. Removing a phone closes its link at once and refuses a new one, and a
   start asks once more, right before it begins, whether the phone is still
   paired and may still run things: one removed while its request was being
   admitted starts nothing. It is asked a last time at the moment the Flow
   would become a Team: still paired, under the pairing the request came in
   with (a phone removed and paired again is another one), still allowed to
   run things, and starting from a phone still on. A start refused there
   makes no Team, ends as failed with a sentence that says why, and gives its
   place in the day's count back.
6. **A daily count of its own.** Ten starts a local day by default, taken when
   a start is admitted and given back when that start fails. A start that
   began and then stopped still counts. The plan path is not counted.
7. **One request, one Run.** The phone makes a key for each draft and sends it
   with the preview and the start. The host holds the preview's token under the
   device and that key; the phone never sees it. A refusal before a start is
   admitted leaves the key free. An admitted key is written to disk before the
   start begins and is used for good: its answer, a Run or a failure, is what
   every later call with it gets, across a restart too. A desk that stopped
   mid-start finds the Run by the request stamped on it. While such a start is
   not settled yet (its Run is journaled and its Team not made), the key
   answers `keyUsed` and its receipt `starting`, never `failed`: a phone told
   it failed would start the same work again. A start whose Team could not be
   made is ended there and then, with the reason, by the same steps a restart
   takes: its key answers `failed` and its place in the day goes back. A Team
   that was made before the call failed is found and kept: where its save
   failed, its file is looked at by its id before anything says there is no
   Team. Where even that cannot be told, the start is left as it is, reading
   `starting`, and the next start of the desk settles it. A Team that was
   kept and cannot be opened stalls its Run with the reason, so no Run reads
   as running with no step.

   Keys are kept 48 hours. One past that is not found, whether or not anything
   was written since, and may be used again; its answer is then looked for
   only among Runs started since it was admitted, newest first, so a Run the
   key made the first time is never the answer to the second. Inside its 48
   hours a key is never dropped to make room for another: a phone that holds
   400 start keys is refused a new start, as one that holds 200 stop keys is
   refused a new stop. A key the desk has no record of, on a Run that carries
   its stamp inside those 48 hours, still answers with that Run and starts
   nothing.

   The Flow is read again at the start, entry and text in one read of the
   catalogue. The start goes ahead only for the entry the person looked at,
   from the same layer, with the same text, and still one a phone may start: a
   plugin's Flow that takes the id once the project's copy is gone is another
   entry, whatever its text.

   A stop names the Run it stops (`run`), the one the person was looking at,
   and the door stops that Run only. It must be a Run of the Team the call
   names: one of another Team, or one the desk does not have, is refused in a
   sentence and nothing is written down for it. A Run that has already ended
   answers `not-running`, whatever the Team has gone on to since. So a stop
   sent again can reach nothing but the Run it names, also when the desk's
   record of its key was lost in between. The Run is looked at once more
   after the key is written down: one that ended by itself in that moment is
   not told to stop, and is answered `not-running`.

   A stop has a key too, and for a key the desk still has, one key does one
   thing: it never starts a Run, a start's key never stops one, whichever
   arrived first, and the same key for another Run is refused. The key is
   written down with its Run before anything is stopped. A stop's key is kept
   for its 48 hours and never dropped early to make room. A phone that holds
   200 of them is refused another until the oldest is two days old, and a
   stop whose key cannot be written down stops nothing: both are the desk's to
   do. A key the desk has lost (its record damaged and set again) is a new
   key: there is no second place where keys are kept, and what holds then is
   only that a stop reaches the Run it names.

   A Run that reads stopped is asked to stop all the same, by a new key as by
   one sent again: stopping is safe to ask twice, and what a stop still owed
   after the Run ended (a person's card it could not close) is done only when
   it returns. A stop that fails there fails again, and its key is answered
   only once it has returned.
8. **The plan path is unchanged.** `workspace/team/start` with `flow: 'plan'`
   and no key starts an isolated Goal for the person to plan at the desk, as
   before, and the snapshot's `flows` list is as it was.
9. **The result is the host's record.** See below.

## The calls

| call | tier | what it does |
|---|---|---|
| `workspace/team/flows` | Read | `flows` lists the saved Flows a phone can start in one project with id, revision, name, summary, roles, check names and person steps. When present, `atComputer` gives only `name` and `why` for the others. Weighs no seat. |
| `workspace/team/preview` | Run | What starting one would do: the seats and the agent each would get, each check's command as it will run, the Flow's loop limit, the starts left today. Spends nothing. |
| `workspace/team/start` | Run | With the previewed key: starts it once and answers the Team's id and the Run ID. With `flow: 'plan'` and no key: the plan path. |
| `workspace/team/receipt` | Read | What became of a key this phone sent, for a start whose answer never arrived. |
| `workspace/team/run/read` | Read | The Team's latest Flow run: what it needs, its steps, the Flow's plan, its checks and reviews, whether it waits for a merge. |
| `workspace/team/changes` | Read | The writing seat's change, as `workspace/session/changes` answers a session's. A line is the file's own or carries `‹hidden here›`; its file then has `hidden`. |
| `workspace/team/stop` | Run | Stops the Run it names (`run`), once per key, with a reason that names the phone. `not-running` when that Run has ended. |

A refusal the person can act on is a result, `{ problem, code }`, with a
sentence to show as it is. The codes are `PhoneStartRefusal`. A Flow edited
after the phone looked at it answers `flowChanged` at the start, counts nothing
and leaves the key free to preview the Flow as it is now.

## What a Run's result is read from

`workspace/team/run/read` is derived by the host each time it is asked
(`packages/server/src/phone-team-run.ts`), from three records and nothing an
agent wrote in a conversation:

- a **check** fact: the command the desk ran, its exit status, the commit it
  ran at, whether the checkout was clean and stayed on that commit;
- a **review** fact: the verdict a seat recorded through the desk's tool, and
  the commit the desk offered it;
- the **subject**: the commit the Run's change is on now, read from git in the
  writing seat's checkout. It is null until that seat has committed something
  (a checkout that stands where it was cut holds no change), while tracked work
  there is uncommitted, and when a Run has more than one writing checkout.

A check is `passed` only when its latest result has exit status 0, did not time
out, ran on a clean checkout the desk proved stayed on one commit, and that
commit is the subject. A result of another commit is `stale`. A seat's own
advisory run of a check is never the check's result. A review is `stale` when
the commit it read is not the subject. A verdict approves only when its word is
`approve` (or `approved`) and, where the Flow hands the reviewed work to a
person on recorded evidence, it is the word that rule requires. A request for
changes is never an approval, whatever rules the Flow routes on it.

A person's `merged` answer reads `landed`. Where the Team worked on the branch
the change belongs on, as in a project with only `main`, the answer approved
the change there and nothing was merged: `landedInPlace` is then `true` and the
step's `outcome` is `approved`, so a phone says approved and not merged. The
outcome the desk keeps, which a Flow routes on, is `merged` in both.

Three facts stay three: `checks`, `reviews` and `landing`. `landing` is
`waiting-for-you` only when every check passed, a role the Flow declares
independent of a writing role approved the subject, no review of the subject
asks for changes, the person has not already ended the Run without merging
it, and no round of agents or checks was left unanswered: a Run
stopped while a reviewer had still to speak, or while a repair it asked for
was not made, is not ready. A person's step that ended the Run with any
outcome but `merged` (the change was dropped) is a decision made: the Run is
finished and not ready, however green its checks. That is read from the cards of the Run's last
round. A round the Flow went on past was settled by the Flow when it opened the
next one, so a card the person abandoned there, with the Flow going on without
that seat, does not hold the Run at not ready. The merge itself is decided at
the desk.

Whether the commit waits for its person is the Flow's to say. Ready is not
what is left when nothing speaks against it: with the three facts in place it
is said in two cases, and in no other.

1. The Run is running and the Flow has opened a step of the person's that is
   still open: a card of it is neither done nor abandoned, and none is
   answered. And one of that step's answers lands the change: `merged`, or a
   word the Flow lists as an ending for that step (`complete`) and routes
   nowhere. A step whose only answer sends the work on is what the Run needs,
   listed as such, and not a change waiting to be merged.
2. The engine settled the Run after a round that was an agent's, a check's or
   a plugin's, and every card of it was answered. The engine read every rule
   there and fired none, so nothing is owed. Where that round was an agent's,
   its last word must say the work was finished or approved (`approve`,
   `approved`, `agreed`, `committed`, `done`, `gathered`, `merged`, `met`,
   `picked`, `published`), or be a word of the Flow's own that the Flow lists
   as an ending of that step (`complete`). A word that refuses (`refused`,
   `request-changes`, `disagree`, `neither`, `not-met`) never waits to be
   merged, listed or not, and neither does a word the reading cannot judge.
   This holds however the engine named the ending: a Flow with no rule and no
   list of endings for its last step is ended as complete whatever the word
   was, and a word a person gives at the desk for an agent's card records no
   review that would speak against it.

Everything else is not ready. A Run that was stopped or stalled did not end by
itself and waits for nobody: it says stopped or stalled, whatever its checks
and reviews say, and the facts themselves are still shown as they are. So
does a Run whose person abandoned their card, or answered it, in the round
that ended the Run, with anything but a merge; one a plugin's step ended (a
consent answered no, a job that failed or ran out of time); one still running
between two rounds; and one whose round has no card yet. An answer of the
person's in an earlier round, which the Flow went on from, declines nothing.
A reader the Flow has on only one branch is not waited for on the other.

What a check printed is not sent to a phone at all. A phone reads whether the
check passed, its exit status, the commit it ran at, and its command. The
output stays on the desk, in the desk's own evidence, where the Run's page in
the window shows it. The command is the Flow file's own text, and it is shown
as a thread's text is, without a home path, a key or a cookie. What follows a
secret's or a cookie's name in any text a phone is sent is hidden as a value
read whole (a string in quotes that closes, or a plain run, ending its line or
at a separator) or, for anything else, to the end of its line: a header's
scheme and credential, a quote that never closes, a cookie in any quoting, a
name inside JSON that is itself in a string, with a line break or a tab that
is written out (`\n`, `\t`) before the name or between it and its colon.
Losing the end of a line is nothing; sending the part of a value no pattern
foresaw is the fault. One gap is known and stays: a value on the line after
its name (a header's name at the end of one line and its value on the next)
is not hidden by its name, only by its own shape if it has one. A line of a
changed file is read by a rule of its own, with a mark in the line
(`docs/data-boundaries.md`).

The rules that could begin again at every word of a long run (an address, a
name before `=` or `:`, a link's scheme, a link's credentials) are read in
one pass, not as one pattern each, so the work grows with the length of the
text however it is written. Tests hold each reading to the pattern it
replaced, on thirty thousand made texts, and count the characters it looks
at.

`startedBy` is `phone` for a Run this door started, `desk` for one the person
started in the window, and `other` for every other origin: a trigger, the MCP
door, and the Lead, which the host reports for the Run itself.

A Run that was stopped also says who stopped it. `stoppedBy` is `person` for a
stop from the window, a command line or a phone, `assistant` for one an MCP
client asked for (with `stoppedByName`, the name the client gave), `lead` for
the Lead's and `desk` for the desk's own. The host stamps it from the
connection, as it does `startedBy`; no call can say it for itself. The field is
absent on a Run that is going or ended any other way, and a Run stopped before
the desk kept this reads `person` or `desk`.

`why` says why a Run stands still, in the window's words, on a line or a few
and cleaned as other text for a phone is. These have one:

- a stall, whatever caused it, and an answer that could not be handed to its
  seat;
- the round limit, or the limit of rounds without progress, reached;
- an answer no rule of the Flow follows, an agent's or the person's own;
- a plugin's step that ended the Run: declined, failed or out of time;
- a stop somebody else made, when they gave a reason;
- a Run that is still running and waits: for findings to be resolved, for a
  checkout or a pull request to be put right, for any other evidence, or for a
  trigger that is on hold;
- a Run that is still running while the seat an open card is with is held up,
  with the step's name in front: its card was blocked by hand, its waiting
  replies are held, its agent is at a usage limit and asks where the work goes
  next, or its agent is not added. A seat whose work is in holds nothing up.

A Run that is moving, is ready, was merged or is complete has none, nor has one
the person stopped (`stoppedBy` says so) or one that waits for something listed
in `needs`, which has its own words.

The words of it that send the person to Run again, or to wrap the Team, are
left out for a device that is not offered `again`; the rest of the sentence
stays. The window keeps them.

`canStop` is there while the Run is going or stalled and the device that asks
may run things here: `workspace/team/stop` would then stop it. The link says
which device asks, as it does for the stop itself.

`canRunAgain` comes with `again: { project, flow, task }`, the start that does
the same work again, in the words `workspace/team/flows`, `preview` and `start`
take. It is that start and no other: looked at first, counted on the day, and a
new Team. The Run on the page stays as it is, so one that stalled still wants
its stop. It is offered for a Run that stands still or ended short of its end,
to a device that may start Flows and has a start left today, when

- the project is open under one name, and its saved Flow is still the text the
  Run was made of, one a device can start;
- the Run was given a task and nothing else, and the task reaches the device
  as it is: one with a path of this computer, an address or a key in it, or
  over 2,000 characters, does not;
- the Run is not a trigger's or the Lead's, is not of a plugin's Flow or on a
  pull request, and its Team is not wrapped;
- it was started on the Flow's own seats, with a person there to answer and no
  word of theirs on which steps count as independent. A device's start makes
  none of these choices, so it could be another agent, on another account.

A Run that had any of these, or whose Flow was changed for that one start, is
run again at the computer.

`round` is the round the Run
is in and how many it may take, counted as the window's Run card counts them: a
write and its review are one.

What a seat asks comes first (`needs`), each with the conversation and the
request id the phone's existing answer calls take. A Team seat takes allow once
or deny from a phone, never a grant for the session. A Team that comes to need
its person is listed by the Inbox as that Team, which is what raises the
phone's notification; opening it opens the Team.

The Team's item in the snapshot carries the same derivation in a light form
(`team.run`: the Run ID, the state, how many things wait, and `path`, where
each step of the Flow stands), for the most recently changed Teams, so the list
never says more than the page.

`path` follows the rule the desk's own page for a Team follows: a step is read from
its latest round, and is `waiting` only while it waits for the person: a
request that is open, a card its seat blocked by hand with a reason, or waiting
replies that were held. The page carries `path` too, and each opened step says
its place in it in `at`.

`steps[].title` is the masked title of the round's first recorded card for an
agent or person step. `steps[].session` is present only for a single-seat agent
round whose conversation the phone, or the browser, can read. Pass it as the `id` to
`workspace/thread/read`.

`plan` lists the Flow's steps in order with what leads to what, so the steps
that have not opened can be drawn; it holds names, kinds, counts and answers
and nothing else, and a Flow of more than 40 steps or 120 links has none. Both
are left out by an older desk.

The page is answered from what is true when it is asked: the commit the
change is on is read from the checkout at that moment. The desk tells a phone
that the work changed when something it records changes (a card, a seat's
turn, a check, a review, a consent). A commit somebody makes by hand in a
checkout is none of these, and the desk does not watch checkouts, so an open
page reads its Run again while it is on screen. When a page read finds a
state other than the one the list's row was last sent with, the desk builds
the list again and sends it, so the two do not disagree for longer than it
takes the page to ask.

## At the desk

The run panel's origin row and the runs list say when a Run was started from a
phone, with the phone's name and the Run ID the phone shows.
