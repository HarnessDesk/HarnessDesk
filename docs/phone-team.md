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
   `capabilities.startFlow: false`, every call of the door answers `code: 'off'`,
   and the phone offers the plan path it always had. A desk launched with
   `HARNESSDESK_PHONE_STARTS=1` starts with it on, which is how a test rig
   opens the door with nobody at the desk. Like the launch defaults of Mobile
   and the Lead it applies only while no choice is saved: the switch in
   Settings shows it, and turning the switch off, or on, is the choice that
   stands from then on.
2. **The phone is its own origin.** The host stamps the Run
   `startedBy: { via: 'phone', client, name, request }`: the paired device's
   id and name as the link proved them, and the key of the request. No wire
   param carries or changes it; the link overwrites `device` and `phone` on
   every call that needs them.
3. **Saved Flows only.** The phone names a Flow by its catalogue id and sends
   one piece of text, the goal. The host reads the saved text itself. Flow
   source, seats, ceilings, commands and evidence are not wire params: the
   validators refuse the fields. A check's command is run exactly as the file
   has it; the goal fills a card's title, never a command.
4. **Attended work, a new Team, a checkout of its own.** A phone start is
   always attended, never continues an earlier Run and never reuses a Team.
   Work started away from the desk never touches the project's own checkout,
   which the person may have open with work of their own in it. The engine
   gives a role its own checkout only where the Flow says so, and runs a check
   where the work it follows was written. So the door offers only a Flow whose
   writing roles say `isolate: true`, whose first step is such a role, and
   whose checks name no folder of the project (`cwd`); or a Flow with a `base`,
   which always isolates. At the preview it also refuses a Flow one of whose
   seats the engine would open in the project's folder. A Flow with a step a
   plugin runs, a Flow a plugin provides, one in the old format, one with an
   error, one that asks for more than a goal, and one whose check command a
   phone is not sent whole (it names a home folder, or holds what reads as a
   key) all start at the desk: the door answers `notStartable`.
5. **Tiers.** Listing Flows, reading a Run and its change, and asking what
   became of a key are Read. Previewing, starting and stopping are Run. A
   phone without the tier is refused by the link before the host sees the
   call. Removing a phone closes its link at once and refuses a new one, and a
   start asks once more, right before it begins, whether the phone is still
   paired and may still run things: one removed while its request was being
   admitted starts nothing.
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
   it failed would start the same work again. Keys are kept 48 hours.
8. **The plan path is unchanged.** `workspace/team/start` with `flow: 'plan'`
   and no key starts an isolated Goal for the person to plan at the desk, as
   before, and the snapshot's `flows` list is as it was.
9. **The result is the host's record.** See below.

## The calls

| call | tier | what it does |
|---|---|---|
| `workspace/team/flows` | Read | The saved Flows a phone can start in one project: id, a revision of the saved text, name, roles, check names, person steps. Weighs no seat. |
| `workspace/team/preview` | Run | What starting one would do: the seats and the agent each would get, each check's command as it will run, the Flow's loop limit, the starts left today. Spends nothing. |
| `workspace/team/start` | Run | With the previewed key: starts it once and answers the Team's id and the Run ID. With `flow: 'plan'` and no key: the plan path. |
| `workspace/team/receipt` | Read | What became of a key this phone sent, for a start whose answer never arrived. |
| `workspace/team/run/read` | Read | The Team's latest Flow run: what it needs, its steps, its checks and reviews, whether it waits for a merge. |
| `workspace/team/changes` | Read | The writing seat's change, as `workspace/session/changes` answers a session's. |
| `workspace/team/stop` | Run | Stops the Run, once per key, with a reason that names the phone. |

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

Three facts stay three: `checks`, `reviews` and `landing`. `landing` is
`waiting-for-you` only when every check passed, a role the Flow declares
independent of a writing role approved the subject, no review of the subject
asks for changes, and no round of agents or checks was left unanswered: a Run
stopped while a reviewer had still to speak, or while a repair it asked for
was not made, is not ready. That is read from the cards of the Run's last
round. A round the Flow went on past was settled by the Flow when it opened the
next one, so a card the person abandoned there, with the Flow going on without
that seat, does not hold the Run at not ready. The merge itself is decided at
the desk. A check's
command is shown on this page as a thread's text is, without a home path or a
key.

What a seat asks comes first (`needs`), each with the conversation and the
request id the phone's existing answer calls take. A Team seat takes allow once
or deny from a phone, never a grant for the session. A Team that comes to need
its person is listed by the Inbox as that Team, which is what raises the
phone's notification; opening it opens the Team.

The Team's item in the snapshot carries the same derivation in a light form
(`team.run`: the Run ID, the state, how many things wait), for the most
recently changed Teams, so the list never says more than the page.

## At the desk

The run panel's origin row and the runs list say when a Run was started from a
phone, with the phone's name and the Run ID the phone shows.
