# What a paired phone may do with what it is shown

A paired phone reads the work, answers what waits on the person, and starts a
saved Flow ([the phone's door](phone-team.md)). This page covers more things it may do, each to something it is already shown. The code is
`packages/server/src/phone-work.ts` (the calls), `phone-acts.ts` (the keys) and
`methods/phone-workspace.ts` (where each meets the desk's own call).

## The rules

- **A read is Read. Whatever makes an agent or a process do something is Run.**
  The link refuses a phone without the tier and does nothing of what it asked.
  The one thing it may say instead is what the same request came to before
  (**Asked again after Run went off**, below).
- **Only what the phone is shown.** A session, a Team, a check, a task and a
  finding are named by the id or name the desk listed, and the desk looks each
  one up. Nothing a phone sends is used as a path or a command.
- **The desk's own call, behind a lookup and a cut.** Each action goes through
  the call the window uses. What comes back is cut to named fields, to a
  length, and through the filter a thread's text goes through.
- **A refusal the person can act on is a result**, `{ problem, code }`, with a
  sentence that says what to do. It is never an error with no words.
- **A paired browser asks the same way**, for all of these but words for the
  Lead's worker, when Start work is on for it ([device kinds](device-kinds.md)).
- **Once means once.** An action that must not happen twice carries a key the
  phone made. The desk writes the key down before the action begins and its
  answer after, in `phone-acts.json`, for 48 hours. A later call with the key
  answers the same and does nothing. A key whose action began and recorded no
  answer reads `keyUsed`, "look before sending again", never "failed". So
  does one whose outcome is not known: the agent did not confirm it took the
  words, or went away. Only a refusal that is known to have done nothing frees
  its key. A key that is not settled is never forgotten inside its 48 hours,
  however many came after it. An answered key is kept for two hours whatever
  came after it, and past that while it is one of the device's newest 40: a
  device whose answer was lost asks again once it is back, and may have sent
  many others by then. One device holds at most 500 keys. No person reaches
  that in two hours, and a device that never stops asking is then refused
  (`failed`, "Nothing was done") until the oldest have gone. No key is
  forgotten to make room. The file never holds the words. A new session and a message carry a key
  when the device sends one: a browser always does, a phone from before does not.
  A new session's key is freed by a refusal from before the session was made;
  once one may have been made, the key stays taken and no second is. When a
  worktree was made and no session could open in it, the key keeps the reason,
  which also says that the worktree was left.
- **The file is not guessed at.** Only a file that is not there is an empty one.
  While it cannot be read, or a key cannot be written down, nothing is done
  under a key, the phone is told so (`failed`), and the next use tries again. A
  damaged file is renamed beside itself (`phone-acts.json.damaged-…`), never
  deleted, with one line in the log; the keys that can be read in it still hold.
- **Asked again after Run went off.** A device whose answer was lost asks again
  with its key, and the person may have taken Run back in between. A bare
  `tierNotGranted` would read as "never sent", and the words would go twice
  later. So before it refuses, the link asks what the desk wrote down
  (`PhoneWork.earlier`), and the device is told that. It is told only:
  - what is kept under a key this same device used, since it was let in, for the
    same call and the same session, project, check or findings. Everything else,
    another device's key included, is `tierNotGranted` in the same words as ever;
  - in the answer the call would give again: what it came to, or `keyUsed`,
    "look before sending again". One that is still under way is waited for a few
    seconds, and is `keyUsed` after that. One that was refused did nothing and is
    not kept, so it reads as not allowed;
  - while it may read, checked again as the answer leaves. The answer says that
    words went, or the id of a conversation or a Run, and Read shows both. A
    device that was removed by then is told that in its place.

  Nothing is started or sent, and no key is taken. It holds for a new session, a
  message, words for a turn, a copy, a check run again and decided findings. A
  Team's start has its receipt, which is Read. Words for the Lead or its worker
  are not looked up this way.

## Actions

| What | Call | Tier |
|---|---|---|
| Continue a held conversation in a copy | `workspace/session/continueInCopy` | Run |
| What an agent offers a new session, when it is picked | `workspace/agent/models` | Run |
| Add words to the running turn | `workspace/session/steer` | Run |
| Change a session's model or effort | `workspace/session/model` | Run |
| Send one waiting reply now | `workspace/session/queue` with `now` | Run |
| A session's background tasks | `workspace/session/tasks`, `workspace/session/task/stop` | Read, Run |
| Mark a session unread | `workspace/session/unread` | Read |
| A review's findings | `workspace/team/findings` | Read |
| Decide waiting findings | `workspace/team/findings/decide` | Run |
| Run a check again | `workspace/team/check/preview`, `workspace/team/check/retry` | Run |
| Words for the Lead's worker | `lead/steer` | Run |

- **Added words are the person's own message**, under the session's present
  permissions, and change none of them. The desk treats them as it treats a
  reply the person sent: they win over a carry-on, and start the job-notice
  count again. A phone or browser can add them to an open Team seat under the
  same device rights as any session. With no running turn, or with an agent
  that cannot take words while it works, the draft stays with the device. A
  refusal from before the words were handed to the agent, such as a project
  folder that is another one now, is said as that and frees the key.
- **A new model never lets the agent do more.** `workspace/session/model` takes
  the session's `id` and a `model`, an `effort`, or both, from the list its
  thread carries as `model`; `capabilities.changeModel` says a desk takes it.
  It goes through the desk's own option change and holds from the next message;
  a running turn goes on. Both take or neither does. What the agent loosened
  with the new model is put back before the phone hears yes. Where it will not
  go back, the earlier model is, and the phone is told why. An agent that
  loosens it later is put back then, and gets no message while it stays so; a
  yes to one command or edit changes none of this. An effort waits while the
  agent works, because some agents take one only by starting again. The same pick again is a yes, so it carries no key. A thread
  says no `model` for a Team's seat, an archived session, one the Lead holds,
  an agent with no choice of model, and a session the desk has not opened yet.
- **"Send now" refuses before it touches the queue.** The desk's own "send
  now" stops the turn for an agent that cannot take words; a phone's leaves
  the reply waiting, in its place and with its time. A reply held for a
  conversation the Lead is managing waits for its own turn, and is refused
  the same way, whatever the agent can take. So is one pressed while a message
  is still on its way and no turn has begun for it: the thread's queue says
  `delivering` then, and the answer is `notRunning`, or `cannotSteer` for an
  agent that takes no words while it works. During a review turn, which takes
  no words, the answer is `cannotSteer` with the reason.
- **A task is stopped only if it is the one that was listed.** An agent can
  use an id again, so each listed task carries a token made from what
  identifies it, and a stop with a token that no longer fits is refused. A
  task's output is never sent: it is read in the conversation.
- **Waiting findings can be decided from a phone or browser.** The ledger read
  puts them first and marks each one with `waits: true`. It includes a `stamp`
  when there are decisions to make. While a round is sealed the list is empty.
  Other findings appear by blocking status, then open state, newest first.
  Each row carries a short, stable id. Send the Team `id`, the read's `stamp`,
  a once-only `key` and the row ids in `back` and `dismiss`. The answer is
  `{ state: 'decided' }` or a `PhoneActProblem`. A stale read or an invalid
  selection leaves the Run untouched. Dismissing a security finding stays at
  the computer. The last decision lets the Run continue within its agreed rounds.
- **A check is run again only after a look.** The look is the desk's own
  preview of a check retry, bound to the Run's saved source and inputs: the
  exact command, and the commit its checkout is on. The desk keeps that look's
  token under the phone's key, and the act redeems it. A command that cannot
  be shown whole on a phone is not run from one. The phone names a Team and a
  check, and never sends a command. It runs where the check ran before, as
  the window's own retry does: for a Run started at the computer that can be
  the project's own folder.
- **Words for the Lead's worker** go where the window's go. The Lead's own
  refusal (`lead-steer-unavailable`) reaches the phone with its code: it
  says nothing was sent, and the key is free. The words are handed to the
  first seat that takes them. A seat known not to have taken them (it had no
  turn, it refused, or it could not be reached) is passed over. A failure
  that does not say whether they went (a timeout, a dropped link, an agent
  that exited) stops there: no second seat is handed them, the key stays
  taken, and the phone is told to look before sending again, now and after a
  restart. So is any failure after the words have gone.

## A press that comes too late

What a person presses is for what they saw. By the time it reaches the desk
the turn may be over and the next one running, or the agent may have stopped
waiting. The desk compares once more at the last moment before the agent is
told, and does nothing else in place of what is gone.

- **A turn has a name.** While one runs, `workspace/thread/read` has `turn`.
  Send it back with `workspace/stop` and `workspace/session/steer`. It is the
  desk's own name for that turn, not the agent's id for it.
  - A Stop for a turn that is over answers `{ "ended": true }`. The turn that
    runs now goes on, what waits is not held, and the browser and the computer
    stay with the new turn.
  - Words for a turn that is over are refused as `notRunning` and go into no
    other turn. The device keeps them, and their key is free.
  - Without `turn` both do what they did before: they act on what runs.
- **A turn can leave sub-agents at work.** Its thread then has `helpersOf`, that
  turn's name, in place of `turn`. Sent back as `turn` with a Stop, it ends
  them. `status` is `done`, and a message goes at once. Once anything newer has
  begun, that name stops nothing and the answer is `ended`.
- **A Stop answers with what it did**, and a device says no more than that.
  - `nothingStopped: true`: there was nothing for it to end.
  - `stillWorks`: what goes on and why, in sentences to show as they are. A
    background command has a Stop of its own, in the session's tasks. A
    sub-agent may not have stopped yet, and some agents give no way to stop one.
  - `queued: true`: replies wait, as before.
  - None of them: what worked was stopped, and nothing goes on.
- **A waiting reply has a version.** Each one in `queue.replies` has `rev`.
  Send it back with `workspace/session/queue`, with `now` or `discard` and the
  `reply`. It is another one after every change to the reply's words, its
  pictures or its time, also when it says again what it said before. A reply
  that was changed since is refused as `replyChanged`: it was neither sent nor
  removed, and the next thread read shows it as it is. `rev` counts the
  changes and says nothing of what they were. A reply that is gone is no
  error, as before: it was sent or taken back.
- **A request that ran out is not answered.** `workspace/approval/decide`
  answers `{ "expired": true }` when the agent had stopped waiting, before the
  answer came or while it was on its way. Nothing was allowed and nothing was
  declined, and the conversation shows no answer. With a reason,
  `unsentReason` is there too, so the words are kept. A request that somebody
  answered elsewhere is refused in words, "That request is not waiting any
  more.", and a question that ran out on the way is refused the same way.

## Continue in a copy

When an ordinary reply (`workspace/session/send`) hits another app's writer
lock, the desk sends an error with `code: "sessionBusy"` and a message to show.
The phone and paired browser can offer **Continue in a copy** for that code.
Keep the draft until the desk confirms where it went.

Send one request using the source conversation's listed id and the refused
draft. The device makes a fresh key for this action and reuses it if the
answer is lost.

```json
{"method":"workspace/session/continueInCopy","params":{"id":"agent:session","text":"Continue the earlier work","key":"continue-42a4"}}
```

`text` and optional `images` follow the reply's limits. `key` is required
and accepts 8–64 letters, digits, dots, colons, dashes or underscores. The
link supplies the device identity. The desk checks Run access, the source's
visibility and eligibility to fork, sign-in, and the settings on the copy
before sending. A browser with Start work alone can send only if the copy
leaves approvals to the person. A copy that inherited elevated permissions
needs its message sent on the desk.

A source whose project folder is another one now is refused before anything is
copied, with the same words as a reply there. The key is free: the same request
goes through once the folder has been opened again on the desk.

- `{"id":"agent:copy"}` confirms the reply and names the copy to open using
  `workspace/thread/read`. The native fork keeps the history, folder, model
  and permissions of the source. The original stays where it was.
- `{"id":"agent:copy","problem":"…"}` names a copy that exists and explains
  why the reply did not go or could not be confirmed. Open it, show the
  problem and keep the draft available for recovery.
- `{"id":"","code":"keyUsed","problem":"…"}` means the key belongs to a
  different action or the desk could not settle what happened. Show the
  problem and let the person check their conversations before trying again.
  A request refused before allocation can instead return a wire error with
  its own `code` and `message`.

Concurrent calls using the same device, key and source share the same
receipt. The persisted receipt answers retries without making another copy
or sending another reply. The same key cannot start a different action.

## What a request's card says

`command` holds the card's lines, `files` the start of each change. Allow is
offered when those lines say all that will be done. Otherwise `allowAtDesk` is
set, the last line says why, and Decline stays.

- **A write** names each file: `add`, `edit` or `delete` and its path, or
  `move a.ts to b.ts` and `edit a.ts and move it to b.ts`. A folder it also
  opens reads `and write anywhere in ~/other for this session`. More than
  twelve files, a path that cannot be shown whole, or an edit without its lines
  is decided on the desk.
- **A command** is followed by `Folder: …` when it runs in another folder than
  the session's. Outside the project it carries the mark.
- **More permission** names each place with `Read:`, `Write:`,
  `Read and write:` or `No access:`, then `Network access`, and
  `Until this turn ends` when Allow holds that long. A part the desk cannot
  read is decided there.
- **A request that leaves out its command, its files or its folder** says so.
- **A notification** has one line. A move, or a command in another folder, can
  be opened from it and not answered.

## What a phone is told beside these

- A Flow step's question in the inbox is pointed at the desk ("Continue on
  desktop") only when this phone cannot answer it: it may not answer, or the
  question does not reach it whole.
- The Lead's timetable and the Lead's window (its thread, the contract in
  force and every plan card) name the project, never its folder's path. A
  worker's request and a saved approval still say which file or folder they
  are about, because that is what the person answers.
- The work board that answers a phone's change to it is the one the workspace
  sends, in the same scrubbed words.

## Not here

A Team seat's turn or tasks, photos with added words, and deciding a finding.
