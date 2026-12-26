# What a paired phone may do with what it is shown

A paired phone reads the work, answers what waits on the person, and starts a
saved Flow ([the phone's door](phone-team.md)). This page is six more things it
may do, each to something it is already shown. The code is
`packages/server/src/phone-work.ts` (the calls), `phone-acts.ts` (the keys) and
`methods/phone-workspace.ts` (where each meets the desk's own call).

## The rules

- **A read is Read. Whatever makes an agent or a process do something is Run.**
  The link refuses a phone without the tier before the desk reads the request.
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
  however many came after it; of answered keys the newest 40 a phone are
  kept. The file never holds the words. A new session and a message carry a key
  when the device sends one: a browser always does, a phone from before does not.
  A new session's key is freed by a refusal from before the session was made;
  once one may have been made, the key stays taken and no second is.
- **The file is not guessed at.** Only a file that is not there is an empty one.
  While it cannot be read, or a key cannot be written down, nothing is done
  under a key, the phone is told so (`failed`), and the next use tries again. A
  damaged file is renamed beside itself (`phone-acts.json.damaged-…`), never
  deleted, with one line in the log; the keys that can be read in it still hold.

## The six

| What | Call | Tier |
|---|---|---|
| Add words to the running turn | `workspace/session/steer` | Run |
| Send one waiting reply now | `workspace/session/queue` with `now` | Run |
| A session's background tasks | `workspace/session/tasks`, `workspace/session/task/stop` | Read, Run |
| Mark a session unread | `workspace/session/unread` | Read |
| A review's findings | `workspace/team/findings` | Read |
| Run a check again | `workspace/team/check/preview`, `workspace/team/check/retry` | Run |
| Words for the Lead's worker | `lead/steer` | Run |

- **Added words are the person's own message**, under the session's present
  permissions, and change none of them. The desk treats them as it treats a
  reply the person sent: they win over a carry-on, and start the job-notice
  count again. They join the turn that is running or go nowhere: with no turn
  running, or an agent that cannot take words while it works, nothing is sent
  and the phone keeps the words. A phone never starts a turn this way, and
  never stops one to make room.
- **"Send now" refuses before it touches the queue.** The desk's own "send
  now" stops the turn for an agent that cannot take words; a phone's leaves
  the reply waiting, in its place and with its time. A reply held for a
  conversation the Lead is managing waits for its own turn, and is refused
  the same way, whatever the agent can take.
- **A task is stopped only if it is the one that was listed.** An agent can
  use an id again, so each listed task carries a token made from what
  identifies it, and a stop with a token that no longer fits is refused. A
  task's output is never sent: it is read in the conversation.
- **Findings are read, not decided.** While any review round of the Goal is
  still out its findings stay unseen, as they do for its reviewers, and the
  list is empty. A seal that cannot be read is not an open round: nothing is
  sent, and the page says so. What holds the round is read first, then what
  is open, then the rest, each by the ledger's own filter and through its
  pages, newest first, since the ledger answers oldest first. Each finding
  carries a short id the desk makes from the ledger's own, the same at every
  read: the ledger's id is long enough to be taken for a key when text is
  cleaned, and would reach the phone as nothing.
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
