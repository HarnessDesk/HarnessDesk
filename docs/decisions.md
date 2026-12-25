# The decisions this is built on

The choices that shape everything else. Each is
stated as it stands today, not as it was argued — what the code does, and what
it costs to keep doing it. Where a decision has a rule a reviewer can apply,
the rule is the last line of its section.

---

## Going through conversations does not start their agents — 2026-12-22

A conversation clicked in the sidebar, picked in the palette or stepped to
with the keyboard is read at once and drawn from what the desk keeps. Its
agent is started only after the person has stayed on it for a second and a
half, or as soon as they press something in its composer or type there. One
with work in it (a turn, helpers, a question, a background task, a waiting
message) is attached at once, as before.

The agent of a conversation that was only read is let go after a minute rather
than ten, and at most three are held at a time, the latest ones. Reaching for
the composer, or a turn, takes a conversation out of that count. Letting go
uses the same quiet check as every other rest, so work is never cut, and the
next message opens the conversation again on the picks it had.

It is not put off until the first message. What the desk keeps for a
conversation holds its words, name and usage. It does not hold the controls
the agent offered, whether the limits the person set are held, that the
folder is gone, or that another program has the conversation open. All of
those are learned by opening it, and the composer and its notices draw them.
Until those are kept as well, a conversation a person stays in is opened.

An agent without a transcript file of its own that the desk can check, or one
whose file changed since the desk last read it, is still started to be read.
That handle is let go after five seconds.

**The rule:** looking is not using. Anything that starts an agent for a
person who is only looking has to be short-lived and counted.

---

## Work an agent goes back to by itself is a turn — 2026-12-22

An agent that left a command in the background goes back to work when it
ends, with nobody asking. That work is a turn of its own in the conversation:
it opens with what the agent went back to work for, streams, and ends like
any other. Status, Stop, approvals, waiting messages, unread marks and
notifications need no rule of their own, because it is the same kind of turn.
Each such turn is told when it ends. A desk cannot tell a wait from a server
that never stops, so the end of the first turn is told as well.

ACP has nothing that says such a turn began, and what an agent sends without
a prompt open can as well be the last words of the turn before. So:

- An agent that knows says so (`_harnessdesk/turn/changed`, declared as
  `ownTurns`; the Claude bridge does) and is taken at its word. Anything it
  sends with neither a prompt nor such a turn open is a late word, however
  late, and is dropped.
- For any other agent, an update naming a step or a message of a finished
  turn is that turn's. So is what comes within two seconds of the end, or ten
  after a Stop, unless the agent goes on past that: then it was the beginning
  of a turn, and is put back in front of it. The turn ends after fifteen quiet
  seconds with nothing running and nothing asked. Nothing said before the
  first message is a turn.

A message sent into such a turn goes to the agent at once as a prompt and
joins the turn, which from then on ends with that prompt. A replay marks the
reports a turn opened with (`ownTurn`), so the turn read back after a restart
has the same id and rows as the one that ran. A copy the desk saved while such
work was still replayed as part of the turn before gives way to the replay.

**The rule:** work that goes on without a prompt is a turn, and a late word
about the last turn is not.

---

## The host holds plugin questions — 2026-12-21

The host resolves the checkout before reading the tool's action policy. One
decision covers that policy, the matching hooks and any approval required by
the caller's access limits. Off or a hook denial refuses the call before an
approval appears. The card describes a snapshot of the arguments, and the
host checks the checkout again before acting on the answer.

A question follows the caller, its exact turn and live conversation handle,
the tool and the hooks that asked. A helper's card appears in the root
conversation. The helper's own turn ending or a Stop in the root withdraws
the card. The host records the person's answer before saving a standing
preference or dispatching the call.

A declared command step uses the same host policy and answer handling on
the desk and phone. Its question holds the command, argument, conversation
and declaration. An answer consumes that question once, on the surface
that opened it. The host records the decision before dispatch and checks
that the original step is still current afterward.

---

## Quiet is a reading of activity — 2026-12-15

Some agents report each step and others can work between reports for a long
time. A turn's quiet mark says only how long the host has seen no activity.
It stays neutral and offers the person the existing Stop and Keep waiting.
A quiet turn sends no system notification and continues on its own.

The host projects the same observation into every window. It starts the clock
from events it saw during this host lifetime, including activity from helpers,
and waits longer while a command, tool or helper runs. An answer starts a
fresh period. Keep waiting dismisses the current period in every window, and
new activity starts the next one. A finished turn clears the observation.

Each session holds its own live work and unanswered requests. A helper's first
observed parent owns its activity until the helper detaches or the runtime
exits. Still-live work carries into the next turn. Retiring a session handle
clears its tasks. Quiet changes travel directly to windows for listed sessions
and Team seats. An earlier shared wakeup stays armed as updates move the
deadline later. A delay of more than a minute beyond the wakeup restarts
pending periods. The host checks for that delay before sampling a snapshot,
and an ordinary due transition is published by the timer.

---
## Conversations reserve simulators and keep phone evidence — 2026-12-16

The host binds each device operation to the invoking conversation. The
session index keeps a unique device identifier per reservation. Queries
read these rows directly after restart. Archiving, removal or deletion
releases every device held by that conversation. An explicit request for
another conversation’s device requires the person to transfer it.

Only a successful host creation puts a UDID in the session index’s separate
creation record. That record survives restart and release. Each automatic
selection checks it against the current inventory. A booted device could
be in use elsewhere. A matching name, an old reservation or explicitly
naming a device gives no evidence of who created it.

Unnamed calls and each size in a comparison reuse a matching HarnessDesk
device held by this conversation, then an unreserved HarnessDesk device,
booting it if necessary. Otherwise the host creates and boots a clean
simulator with a numbered name such as **HarnessDesk iPhone 1**. The
configured default supplies only the model and runtime for creation.
It has no priority during reuse. Size requests choose their own type.

Settings can remove an unreserved simulator created by HarnessDesk.
The host checks inventory and reservations again, blocks claims during
removal and forgets the creation record only after simctl deletes the device.
Plugins have no removal operation.

Size captures use installed device types and compatible runtimes. Small
phones prefer mini or SE when creating, large phones use Max, Plus or Air,
and foldables use Duo or Fold. Each successful size gets its own saved PNG.
The simulator grant can use the existing comparison renderer. A shared
deep link can restore a screen without copying device storage.

Android uses original screenshot pixels. A swipe with identical endpoints
is a long press. Two-point drags use `input draganddrop` with its system
hold. For timed holds or longer paths, and when that verb is unavailable,
the host uses one device shell with validated coordinates, delays and
`input motionevent` down, move and up. Command overhead can extend delays.
Without either suitable verb it refuses. Device orientation locks through
`wm user-rotation`. Single-pointer commands cannot encode a pinch. On API
26 or later the host compiles a fixed two-pointer Instrumentation helper
with local SDK tools and runs it through the device shell. It removes the
temporary dex afterwards. Missing tools or injection support cause refusal.
Appearance and font scale writes read back the observed value.

The simulator build uses the host-admitted checkout. Like other app runs,
it is allowed in **Test this commit** while ordinary seat and folder gates
still apply. A fresh host directory contains DerivedData, home and temporary
files. Build phases can run project code, so the host requires a write
sandbox and refuses to retry outside it. Package updates and automatic
resolution are disabled. The build has ten minutes and only the diagnostics,
outcome and product path reach the agent. Diagnostic reports stay under
the host user’s Library. The host checks app and device identity before
returning a summary or resolving a report id.

## Play evidence belongs to the conversation and the run — 2026-12-16

A read-only tester needs somewhere to keep a frame even after its checkout
goes away. The host uses its evidence store under
`evidence/pictures/<digest>/`. The digest is SHA-256 of the JSON pair of
runtime and conversation ids. Each PNG has a fresh UUID and a cleaned name.
The digest and UUID form its stable id. Only the host chooses a directory.
A repeated name needs an id to disambiguate it. Archiving keeps the folder.
Deleting the conversation removes it alongside the transcript.

The desktop image API is unavailable to a windowless host. The capture
tools already supply PNG, so the host uses the built-in compression and
checksum routines with a bounded 8-bit PNG reader and a fixed bitmap
alphabet. Sheets work without a display, installed fonts or a new dependency.
The tradeoffs are short uppercase labels and a 24-million-pixel sheet limit.

A review finding requires a candidate and a review card. A play report
can come from an ordinary read-only turn, so `report_play_finding` takes
observations while the host supplies identity, time, revision and captured
errors. The same findings plane serializes reports and decisions through
the evidence store's `play.ndjson` journal. For a brief it lives with
the pictures. A Team keeps it under the project's evidence key, grouped
by run, so losing a picture leaves the verdict and tester counts intact.
The run view reads both kinds. Play reports stay out of review publication,
repair rounds and merge requirements. A Lead uses its run-scoped client
to judge reports. A testing seat cannot grant itself that power.

Two testers reporting the same normalized location share an open row
when the sets of words in both titles and both sets of steps each score
at least 0.75 by the Sørensen–Dice coefficient. Attachments keep their
original ids and times. A split restores an independent open report, so
every tester's totals can be recomputed from the journal.

## A named development server belongs to the conversation that starts it — 2026-12-16

A web test can span several turns. A shell line left running gives the next
turn no reliable way to find the right process, tell when it is ready or
collect its errors. A fixed port also puts independent checkouts in conflict.

The host keeps one live server per checkout and name. It picks a free loopback
port, passes it as `PORT` and waits for a printed loopback address or a matching
ready message. The address survives log rotation. Other conversations in the
same checkout can reuse the server. Only its owner can stop it through a tool.
The person sees the same process in Servers and Background tasks. Closing the
window leaves it running. Archiving or deleting the owner, or quitting the
host, ends the group. A crash leaves an exit code for diagnosis.

The blank Browser page still offers Run only to a person. A press there can
also install dependencies and navigate that tab. An agent uses a separate
shell-gated tool, which does neither. Scanning ports would pick up unrelated
processes and could never prove ownership. A second process list in the
renderer would lose the link to the owner on reload.

## A worktree merges back into the branch it started from — 2026-12-15

A desk tester's new-worktree draft said **From main · 2702078**, and after the turn the merge offered **line-tally-since**, the feature branch the project's checkout was on, at the same commit. The worktree was cut from the default branch by the 2026-10-19 rule, so independent sessions do not carry each other's work; the merge went wherever the main checkout happened to be.

- **The start is recorded.** `worktree/create` writes the local branch the start ref stands for (`main` for `main`, `refs/heads/main` or `origin/main` with a local `main`) as `branch.<worktree branch>.harnessdeskStartBranch`. HEAD, a tag or a commit records nothing, and such a worktree keeps the old target.
- **The merge follows it.** `WorktreeMergeState.base` is that branch while it exists. When the main checkout is on it, nothing changes. When it is not, the branch moves only by a compare-and-set fast-forward, after it is merged into the worktree if it moved on (where a conflict always goes); a branch another worktree has checked out is refused; the merged result says `pushable: false`, so Push is not offered from a checkout on another branch.

Rule: the branch a draft says it starts from is the branch its work merges into.

---

## A usage figure says what kind of figure it is — 2026-12-15

A desk tester on a long first read saw **Counting…** in every figure for minutes, while Spend's **Known cost** column showed an exact-looking sum of the fifth of the files read so far; Activity gave a day as **43.237812 USD**; and Tokens read **0% input · 0% output · 100% cache** beside **100% cached** for 43.8B tokens. Each was arithmetic that was right and a sentence that was not.

- **A partial sum shows, marked.** While a first read has counted something, the Overview figures, the Usage-by-day headline and periods, and Spend's facts show the sum so far with **so far** beside it (the `qualifier` of `DashboardOverviewStats` and `DashboardStats`) and how many files are read; Spend's columns say **Known cost so far** with one line that they grow until the read ends. Changes against an earlier window still wait for the finished read. This revises the round-24 rule that hid the sum behind "Counting…": the sum that jumped from $168 to $6,669 was wrong only because it was bare.
- **Money is money.** A day's line uses `formatMoney`, like every other amount, followed by its basis from the ledger's provenance (`costBasisWords`: **list-price equivalent**, **as the agents recorded**, **recorded or list-price**).
- **A share never rounds a part away.** `percentWords` says **<1%** for a part that is there but under half a percent and **>99%** for a share that rounds up to the whole while something else is left; exactly none and exactly all stay **0%** and **100%**. The Tokens figure's hover gives the counts the shares are of.

Rule: a figure that is not final, not exact or not money-shaped says so beside it, never only in a hover.

---

## A project folder that moved is said to be gone, not blamed on Git — 2026-12-12

*Tester's desk, after a move to a new macOS account.* The home folder changed, the desk still knew every project by its old absolute path, and each surface hit a dead end: project settings said "Git could not confirm which repository this folder belongs to. Try again." as plain text, Settings › Workspaces listed the project twice with nothing saying which row was real, the sidebar drew two identical groups, and the New Team sheet's **Open** did nothing visible. The Git sentence was not Git's: the old home belongs to another account, its folders cannot be searched, and `repositoryPath` wrapped that `EACCES` in its retry message.

- **The disk is asked first, and read in one place.** `packages/server/src/folder-absence.ts` reads a failure as `missing` (`ENOENT`, `ENOTDIR`) or `unreachable` (`EACCES`, `EPERM`: another account's folder), and nothing else is either. `repositoryPath` still answers a missing root `null`, as before; an unreachable one is a `FolderAbsentError`, never the Git retry. `workspace/open` of an absent folder rejects with the same error (wire code `folderAbsent`) and the sentence "<project> isn't at <path> anymore."
- **`workspace/locate` reads only the disk.** It runs no Git, so it is cheap enough for every sidebar group and every Workspaces row, batched into one request a moment. For a folder that is gone it names a way back only when it is sure: a folder the desk already knows whose identity (`dev:ino:birth`) is the record's, which is the same folder renamed, or the same place under the current home (`/Users/user/work/app` → `~/work/app`) when that folder exists. Otherwise none.
- **Every surface says the same thing and offers the same click.** "Use <path>" does exactly what opening that folder does (`openWorkspace`); with nothing found, "Locate folder…" opens the folder picker. The project header menu, the project page, Settings › Workspaces and the sidebar group mark the old one ("Folder not found", or "No access" for another account's folder) and ask Git nothing about it. The New Team sheet's **Open <project>** asks first, and in place of trying to open a folder that is gone says why and offers the same way back, so it never does nothing. Where a Git refusal ends in "Try again.", the words are a button that tries again.

Not done yet, deliberately: the desk does not rebind the old path's Teams and conversations to the new folder, rewrite stored paths, or merge the two sidebar groups. A conversation's folder is part of the agent's own record, which the agent owns (AGENTS.md rule 3); a Team's worktrees and runs name paths inside the old folder; and the match is a guess where only identity is proof (a new account's copy has a new identity). Opening the new folder is safe and reversible; rewriting history is neither. The two groups stay apart, the old one marked, until a rebinding can be offered as one explicit, undoable step.

**Rule:** a folder that is not there is said to be missing, by the disk's own reading, before anything asks Git about it; a way back is offered only when the desk can name it.

## A usage event is the agent's, not the file's — 2026-12-12

The ledger keeps its rows by the transcript file they came from, and keeps them after the file is gone, on purpose: an agent cleaning up its history does not un-spend it. But a file's path is not its identity. On a tester's desk, after the home folder moved, every transcript was read again under the new path beside the rows kept from the old one, and the 30-day token and cost totals came out about twice the truth; the trend flipped while the second copy was being read. The same happens when a history is copied to a new Mac, and for any session an agent resumes into a new file with the old calls in it.

- **What counts as the same event is what the agent says it is.** The store remembers each event against the first file that counted it, and no other file counts it. Claude Code: the message id, or the request id. Qwen Code: the record uuid. Gemini CLI: the message id. OpenCode and Cline: the session id. Codex writes no id on a record, so its event is the exact line, whose millisecond time and the session's running total no distinct event shares. A turn is the turn of the call that answers it (Codex: its own `turn_context` line).
- **No identity, no merging.** A record without one (an old line with neither id, a database without the id column) is always counted, and so are the remote and desk-transcript sources, which are not read from files at all. Merging events that merely look alike — same tokens, same minute — would drop real work, which is worse than the double count it prevents.
- **The copy that is still here counts.** When every event a gone file counted is in a file read now, the gone file's rows go, in the same commit that has the present file count them, so a session that kept growing after the move is counted at its newest total and its folder is the new one.
- **Existing ledgers are corrected without anyone deleting anything.** The upgrade drops only cursors. The next scan reads every transcript still there from its start, replacing its rows and recording its events. A file that is gone and was counted before events had identities cannot be matched event by event; it is matched by the transcript's own name (its file name, a session id, never the folder above it, which is named for the home path), and dropped only when the file read now has at least as many calls. A gone file that matches nothing keeps its rows.

Rejected: deciding two paths are one file by their tail or folder (Claude Code names the folder after the project's path, which is what moved); and keeping a row per event to deduplicate at query time (a long history is around a million calls, and every report would pay for it). The cost is one full read of the history after the upgrade, the same price the hour and turn migrations paid, and a 64-bit key per event in the store.

**Rule:** an event is counted once per runtime, under the identity the agent gave it; an event with no identity is never merged with another.

## A command that ends inside its turn is not a background task — 2026-12-09

Codex opens every command it runs as a shell session: a `unifiedExecStartup` item with a process id, completed when the process exits. The adapter listed each one as a background task, so after a one-sentence question the panel read **Background tasks — 1 failed** because `rg` found nothing and exited 1 (blind test round 26). The adapter now holds a session back while the turn that started it is going: if it ends inside that turn it is forgotten, and the transcript keeps its row; if it is still running when the turn ends, it is a background task from then on, and a later failure keeps its exit code. The summary chip's hover names each failed or stopped task and how it ended. Codex's schema does not say whether a startup item completes when its process exits or as soon as it is up, so an ended item is never taken as proof: it waits, hidden, for a poll begun after it, and only a process the live list no longer names counts as finished. One still listed runs on as a task, and the startup's exit code is not its own. An ended item whose start this client never saw (a reconnect or resume) is placed outside the running turn when no turn is running, Codex names another turn, or it ran longer than the running turn has, and a failure there is listed.

**Rule:** a background task is work that outlives its turn; a runtime's way of starting a command does not make it one.

## A reading from a past window is not what is left — 2026-12-09

The owner's phone said **97% left · Ready · Read Dec 2** for Claude on Dec 9. The figure was a weekly read on Dec 2 whose window had reset on Dec 8, so it described a cycle that was over. The host now marks such a reading once (`markResetSinceRead`), on every report that leaves the usage service, lane by lane: each lane that refilled since the read says `resetSinceRead` and `usageKnown: false`, loses its severity, and a `reached` naming it is cleared. When no lane is still inside the cycle it was read in, the report itself is marked (`UsageReport.stale: 'reset'`) and `usageStandingOf` answers Unknown; the Dashboard card and agent pages then say **Not current** and "Not read since Dec 2 — the window has reset since", and the phone gets `resetSinceRead` with the read time and no share left (a phone older than the field shows Unknown with the read date). When some lanes are still inside their window, they keep their figures and decide the standing, and the refilled row says "Reset since it was read" (`PhoneWorkLane.resetSinceRead` on the phone). A read time ahead of the clock counts as an unknown age. A reading that is old but still inside its window keeps its figure and its read time.

- **The host decides, the surfaces read.** The renderer and the phone never compare a reset with a read time themselves; the cache keeps the reading as read and the mark is applied as it leaves. Rejected: a rule in each surface (three clocks that can disagree), and dropping the lanes (the Lead and the detail still need the window and its reset).
- **Only the refilled lanes lose their figure.** A weekly lane still inside its cycle is still a fact, and decides the standing: a refilled 5-hour window must not make an account with weekly room read Unknown to the Dashboard or to the Lead's pacing.

The same reading had not moved for a week because nothing asked a source that could move it. Claude Code's bridge answers `_harnessdesk/usage/read` only from a live query (an open conversation), and the runtime rests when no conversation is open; the file fallback is Claude Code's own `cachedUsageUtilization`, which only the CLI rewrites. Its account file is rewritten often, so the watcher kept re-ingesting the Dec 2 figures, without an error. Now:

- **An out-of-date reading is asked again, on a clock of its own.** A reading an hour old, or one whose window has refilled, is re-read with `getRateLimits({ refresh: true })`; the host may start a resting agent for it (`wakeRuntime`, counted as activity, so the quiet interval stops it again), and the ACP adapter answers through its silent draft when no conversation is open — the catalogue's probe, never a model turn. One unref'd timer per metered agent fires a minute after its next reset or an hour on, whichever is first. Nothing but the person's own refresh (`usage/refresh` on the wire, `byPerson`; with no agent named, the Dashboard's one Refresh for every agent it shows) wakes an agent more than once in 15 minutes: the host's own `refresh` calls (a goal's allowance check, the Lead's meter before a dispatch) are held to the floor like a poll. Nothing automatic wakes an agent whose last answer was that it needs signing in, or one removed or switched off since. This revises "no permanent host poller" (2026-11-14) at the owner's request: the timer follows the reading's own clock, not an interval.
- **An old number is never the answer to a failed refresh.** A live read that fails is no longer cleared by an old file read beside it, and a refresh that could not reach the agent at all (starting, not available) says so; both reach the card as "Couldn't read usage: …" beside the old figures, and back off like any failure. A refresh that reached its source and got the same figures back is not a failure: they stand, with when they were read.

**Rule:** no surface shows a percentage for a lane whose window reset after it was read; the host marks it, and asks again.

## Fork falls back to a transcript hand-off, not a refusal — 2026-12-06

Fork is offered for every conversation, but only agents that declare
`capabilities.fork` can branch one themselves. Where the capability is absent,
`forkSession` opens a draft in the same agent carrying the full transcript, the
same hand-off a move to another agent uses, instead of sending `session/fork`
to be refused. A native fork continues the agent's own state exactly; a carried
transcript is a reconstruction, so what the person gets is a copy, and the
hand-off chip on the draft says so. The menu keeps the label and explains the
difference in its `title`. `session/switchAgent` is not used for this: it closes
the source conversation, and a fork leaves it open.

## The person's say over the browser is per site, and the host asks it — 2026-11-26

The desk's browser tools used to be gated once, at the Browser plugin's
permission; after that an agent reached any site, and the pane said plainly
that there was no site allowlist, because the person could watch the pane.
What the person was asked then depended on the runtime. Claude Code, in its
default mode, raised a card on every `mcp__harnessdesk__browser_*` call —
dozens to check one page, each answerable only per tool. Codex's dynamic tools
and Cursor (`--approve-mcps`) asked about none. Neither asked the one question
that carries information: *where* the agent may go. And the pane is often not
watched — a background conversation, a Team, a phone.

So the host's browser service asks it (`BrowserAccessGate`,
`packages/server/src/browser-access.ts`), for every runtime alike and for
every route a call arrives by: the first time a conversation's browser tool
acts on a site, **Allow once** (the turn), **Allow in this conversation**,
**Always allow this site** (saved in `browser-sites.json`, listed in Settings ›
Browser › Sites) or **Don't allow** (the turn, and a sentence the agent can
read). A download, a file upload and developer access on a site
(`browser_evaluate`) each ask on their own. Local sites — localhost, loopback,
`*.localhost`, `*.test` — are allowed, for using them and for developer
access on them, by a default the person can see and switch off. Files on this
computer are one site and are asked about. The question is an ordinary held
approval, so the card, the queue and the row's "waiting on you" are the ones
every approval uses.

Developer access is two things, because they reach different amounts.
`browser_evaluate` runs code in one site's pages and is asked about per site.
`browser_cdp` can reach every tab, cookie and download in the conversation's
browser, so it is asked as **full developer access to this conversation's
browser**, with *Allow once*, *Allow in this conversation* and *Don't allow*;
the answer is never saved, and the local default does not cover it.

The edges are refused rather than guessed at. The tools open only `http`,
`https`, `file`, `about:blank`, `about:srcdoc`, `data` and `blob` addresses,
decided on the parsed scheme; `javascript:` in any spelling, `view-source:`,
the browser's own pages and every other scheme are refused with a sentence. A
page that reaches no site (`about:`, `data:`) is used freely, but developer
access, uploads and downloads on it are refused until a site is open. An
agent's call that belongs to no conversation — a tokenless or stale MCP
token, an external client through the gateway — is refused with a reason,
never run unasked; the person's own commands and the host's reads still pass.
A rules file that cannot be read is set aside and the Sites page says the
standing answers were reset, rather than reading it as the defaults.

A confined plugin process speaks raw DevTools, so its parent is the boundary:
the supervisor classifies each `browser/send` by what the method reaches —
`Page.navigate` the target's site, `DOM.setFileInputFiles` an upload, page
code developer access, `Target.*`, `Browser.*`, `Storage.*`, cookies,
`Fetch.*`, `Debugger.*`, `IO.*` and download behaviour the whole browser, the
rest the page's site — and asks the gate itself, whatever the process asked.
With no gate, a call that belongs to a conversation is refused.

Claude Code's own per-call ask for the `harnessdesk` server's browser tools is
answered by the host with that agent's one-call approval and written to the
audit log; its mode and allowed tools are untouched, and every other tool
still asks.

Three things came with it, because each is the same say:

- **`browser_handoff {reason}`** gives the browser to the person: where the
  conversation's own pane is open and visible it comes forward with a bar,
  **Return control** and **Cancel**, and the call waits. Everywhere else —
  the system browser, a lane's profile, the phone, a closed pane — it is an
  ordinary card with the same two answers, so it can always be answered.
  Every other browser call, reading the page's address included, refuses
  while it waits.
- **One card per stretch** of the desk's own browser calls in the transcript:
  the page's picture, title and step count, folded, past tense once done. A
  `browser_*` tool of another MCP server stays an ordinary row.
- **The turn's end** cancels a waiting hand-off, ends the turn's answers,
  cancels a download held for a question and clears the driven-tab state, so
  nothing granted for one request outlives it. A download is the agent's only
  while a turn of its conversation runs; it is paused while asked about.

Rejected:

- **Keeping the per-call asks, with a better "always allow".** An answer per
  tool says nothing about where the agent goes, and forty asks teach a person
  to press Allow without reading.
- **Changing the agent's permission mode or allowed tools.** That is the
  person's setting, and it would loosen every tool, not only these.
- **Blocking every unlisted site.** Local development is the main use, and a
  task that silently stops on a new site is worse than one question.
- **A dialog for the hand-off.** It would cover the page the person was handed.
- **A saved answer for the whole browser.** It reaches every site open in it,
  sign-ins included; that is a conversation's decision at most.
- **Trusting a confined process's own ask.** It is the plugin's courtesy, not
  a boundary; the parent decides from the method it forwards.
- **Pausing the page around every call** to close the gap between reading
  where it is and acting. The page can still navigate itself in that gap; the
  next call is asked about wherever it went (`docs/browser-control.md`).

**Rule:** a browser tool reaches a page only through the host's site gate, an agent's call with no conversation is refused, and no runtime raises its own ask for the desk's browser tools.

## Native computer use is a shared, app-scoped capability — 2026-11-26

Native Mac apps are controlled by one bundled Swift helper behind the extension
kernel's `computer` capability. The built-in plugin reaches the same host-owned
engine as supervised plugins. Conversation authority is minted by the live host,
not supplied by tool arguments. Every runtime receives the same tools through
its existing gateway.

Access starts off. Per-app conversation approvals use the existing permission
card and show the app's view, click or full tier. A single reasoned policy table
is read by both the helper and service; saved grants never override it. Browsers
can be opened for viewing. Terminals, editors and command-running utilities allow
plain left clicks and scrolling; menu targets, other buttons, modifiers and drags
are refused alongside typing and keys. System Settings is entirely denied to
prevent navigation into its security panes.
Tool screenshots require an app because display-wide capture would defeat that
approval boundary. The native protocol still supports display capture.

The lease lasts through a turn, has one owner, and is released on Stop, turn
end, close or cancellation. The desktop's mouse-transparent indicator registers
Esc only while held; a headless host has the same capability without that shell
surface. Computer preferences are separate from restored backups so importing
preferences cannot enable access. The safety and transport checks are automated;
TCC, real app input and display behaviour await a live sitting.

**Rule:** native input always passes the manifest gate, live conversation lease,
app approval, tier, desktop-lock check and bounded helper protocol. Web pages
remain with browser tools. See [computer use](computer-use.md).

## One browser in a conversation: the agents' own are off — 2026-11-26

Codex and Claude Code each bring a browser and computer use of their own. In
a HarnessDesk conversation the model then sees two browsers, and the vendor's
prompt tells it to prefer the vendor's. The Codex app's browser cannot even
work here: it needs a signed reply from the app that launched Codex. So
HarnessDesk turns the vendors' surfaces off for its own conversations, and
its browser says it is the one to use.

Codex: every thread HarnessDesk starts, resumes or forks passes
`plugins.<name>@openai-bundled.enabled = false` for `browser`, `chrome`,
`computer-use` and `unified-computer-use`, as thread `config` overrides.
Claude Code: every session gets `CLAUDE_CODE_ENABLE_CFC=0` and
`CLAUDE_CODE_DISABLE_CFC_PROMPT=1`, and refuses `mcp__claude-in-chrome__*`
and `mcp__computer-use__*`. A plugin manifest's `toolsDescription` becomes
the Codex namespace description and part of the MCP bridge's server
instructions. The browser's claims any task that opens, reads, tests or
operates a web page.

This sits beside "the agent owns its own world" because it never edits that
world. The overrides last as long as one thread or one process. Nothing is
written to `config.toml` or to Claude's settings, and the vendor's own app
keeps its browser. `script/probe/vendor-plugins-off.mjs` proves the Codex half
against a real Codex.

Rejected:

- **Editing the person's `config.toml`.** It would turn the plugins off in
  the Codex app too, which is the person's choice, not ours.
- **Leaving them on and saying "prefer ours".** A route that cannot work is
  still a route the model can try, and one sentence does not outweigh the
  vendor's whole prompt section.
- **Turning off a person's own MCP servers.** A browser server they added is
  theirs; only the vendors' bundled surfaces are turned off.

**Rule:** a vendor browser or computer-use surface is turned off per thread or per session, never in the agent's own configuration.

## Tool reviewers remain the agent's configuration — 2026-11-25

Codex 0.172.0 exposes `apps.<app>.tools.<tool>.approvals_reviewer` through
`config/read`. The adapter reads the effective configuration in the session's
folder and declares explicit tool reviewers as read-only option notes. The
generic UI renders those notes only with the `optionNotes` capability, beside
the existing session reviewer. Null and inherited settings are not tool
overrides. Managed policy still wins; this list does not claim to resolve it.

The session control writes `thread/settings/update`, not configuration.
There is no existing reviewer config-write path to extend, so tool reviewers
stay read-only. A catalogue refresh re-reads them. HarnessDesk neither edits
the file nor keeps a second reviewer policy.

## Nothing leaves the machine by itself, and a gate holds it — 2026-11-25

HarnessDesk sends no usage analytics, and an agent's sign-in stays with that agent. That was true but held only by review: one added dependency, or one import that let a sign-in reader reach the account service, would have passed every test. An app that reads every agent's credential files has to be trusted on exactly this, so `script/check-data-boundaries.mjs` now holds it in `pnpm verify` and CI, with two rules: no analytics or telemetry SDK anywhere in the manifests or the lockfile; and only the modules it lists may name an agent's sign-in files, each only its own vendor's, none of them reaching the account, picture, push or relay client through imports (or the reverse), and any of them that hashes saying what it derives.

It reads source, so it is a fence rather than a proof: crossing it means editing one of its lists in the same diff, where a reviewer sees it.

Rejected: an inventory of every host the code names. It was built and dropped: a long list to keep in step with every link, for a promise that two short rules already carry.

**Rule:** a new dependency or a new sign-in reader passes the gate on its own merits; the gate is never told to skip one.

## A running background task reads the log it will keep — 2026-11-22

A background server's card said "Nothing printed yet" until Stop, even though the agent had already named its output file and written its address there (#2327). The bridge now reads that same file once a second while the task runs and publishes only changed snapshots through the existing task extension. Each read carries at most the last 64 KiB, preferring whole lines; the existing card keeps its command, state, Stop and scrollable output.

A running snapshot never counts as the final read. Completion reads again, with the existing bounded retries if the file is absent. A running task never exhausts those retries or says its output was never found: it can still print later. With no running or pending output left, the timer ends; deleting the conversation cancels it. Rejected: a second log surface, a renderer file watcher and taking ownership of the agent's process. Output remains plain text in the existing code plate.

**Rule:** a running task's log is the same read-only output as a finished task's, refreshed by the bridge that already reads it; a partial snapshot must never prevent the final read.
## A stopped seat's question is asked on Work, and the channel keeps the record — 2026-11-22

The 2026-11-11 entry below put a seat's carry-on question on the Team's own `usage limit` notice. That put the one decision that stops a Run inside the chat scrollback, while the person watching a Run is on Work, where the Agents table only said the seat was idle. Now the question is a card at the top of Work (above the Flow while a Run draws one), built from the same `DecisionNotice` a conversation's own carry-on card uses, with the seat's name in front: the top candidate as the primary answer, Wait until reset, Stop, the other candidates behind one link, and "Always do this". The seat's Agents row reads Needs you with the same reason and is not listed a second time under Needs you. After a move, a success notice names where the seat went and opens the conversation it continued in; the old seat's row, closed with `limit`, folds under done as Moved. The channel's notice stays, as the record of the stop, with no answers on it.

Nothing about the move itself changed: the same `carryOn/decide`, the same replacement seat, the same independence check.

Rejected:

- **Answers on both the notice and Work.** Two places to answer one question is how a second answer gets refused; the record and the question are different jobs.
- **A dialog from the seat's menu as the only way.** The person would have to notice the stop before being asked about it; the card asks where they already look.

**Rule:** a stopped seat's question is asked on its Team's Work page; the channel notice only records the stop.

## A quota observation and a retry have separate clocks — 2026-11-14

A ten-day-old Claude Code cache said 0% used, and the compact menu presented 100% left. Re-reading that file
does not refresh its contents. Compact usage now requires an unexpired source observation and an unpassed
reset; details retain old figures with an explicit historical label. Missing timestamps remain unknown.

The bridge negotiates one generic ACP control backed by the existing query's structured `/usage`, with no
model prompt or transcript scan. The SDK control is experimental and can silently seed its reply from a
cache on failure. A successful call therefore never establishes freshness by itself: query identity, cache
identity, figures and resets must match before the CLI-owned clock can date it. A matching seeded legacy
projection retains the same cache's modern rows and stable IDs with its original clock. With no live query, file
fallback remains reachable. A different effective credential cannot inherit the global sign-in's quota.

Concurrent calls share a request. Automatic reads have a one-minute floor; failures back off with jitter,
capped at fifteen minutes. Activity queues a trailing read and stays dirty through an in-flight read.
Directory watches survive atomic replacement and ingest local observations without calling their producer
again; credential-file changes still obey the one-minute network floor, but new sign-in evidence can shorten
an authentication failure's longer backoff. Accepted reports keep same-account timestamped legacy limits
synchronized without another request. Visible surfaces request through the cache, and no permanent
host poller is added. Rejected: faster file polling (it still reads old contents), direct OAuth credential
copying (the existing process already owns authentication), and stamping a successful SDK reply as fresh.

## Complete affected coverage can land a low-risk change — 2026-11-14

Core-only PR CI followed by mandatory full CI made even an isolated test repair
wait for two runs. The owner approved scoped landing proof: Markdown, test files
and local component/panel source are eligible through an explicit allowlist;
shared UI, auth/approvals, renderer state, host/adapters, protocol, persistence,
lifecycle, build/CI and unknown inputs require full validation on the first run.
The importer graph constrains local UI to TSX and module stylesheets with one
production component/panel consumer at most. A barrel is not proof of locality,
and a stylesheet inherits its owner's classification, so a shared glyph or
Markdown's CSS cannot look local merely because it has one direct importer.
The shared local/development planner keeps its budget. CI requests a complete
selection instead: every reached/edited spec runs, no spec is deferred to meet
a time budget, and missing/stale/unresolvable evidence falls back to full.
The required checks and core tests are unchanged. Scoped runs skip native smoke;
full runs retain every browser spec and native smoke. Main and nightly recording
remain unchanged, and only full proof can publish the exact-tree artifact.

Landing accepts a scoped/full marker only with successful selection and all
required checks in that same suite at the reviewed head. Bounded samples cannot
authorize landing; releases and other targets still require full. Newer attempts,
head movement and base movement retain their existing refusal rules.

The full-ci label now admits the PR event directly instead of dispatching a
workflow on a mutable branch. Label/synchronize events for the same labelled
head share a full concurrency group, separate from ordinary PR events. Other
labels skip under distinct `Label ignored: …` names, so no queued, cancelled or
failed no-op can shadow a required check, selection or tier marker. Landing needs
no exception for skipped suites. Main cancellation protection and development's
per-push range groups remain intact.

This supersedes the ordinary-PR core-only/full-before-every-landing rule and
the label-dispatch admission described below. Speed is measured separately from
coverage: removing a second full run reduces repeated work, but local planner
estimates are not evidence of GitHub wall-clock savings.

---

## The Lead names chats by short handles, never given twice, resolved before any check — 2026-11-12

A chat id is `runtime:session`, forty-odd characters the model copies from a list into its next call. It mistypes them, and every list and notice pays for them in tokens. The host now gives each chat it shows the Lead a handle, from the project folder and the chat's model, or its agent when the desk does not know the model: `web-opus`, then `web-opus-2` for the next chat on the same base (`packages/lead/src/chat-handles.ts`).

- **Shape.** `[a-z][a-z0-9-]{0,31}`, never `lead`. A base never ends in a number of its own, so `web-opus` numbered 2 and a base `web-opus-2` cannot both exist.
- **Never moved, never given again.** A handle names one chat for good. One whose chat has ended or been archived is not reused, and neither is one the bounded map has dropped (512 entries): each base keeps the last number it gave, apart from the entries, so a later chat takes the next number. A handle that resolved to a different chat later would send the Lead's words to the wrong conversation, which is worse than an error. So a handle is never reissued, but it can lapse: once more than 512 chats have been named, a chat still running can drop out of the map, and the next `chat_list` names it again under a new number. The old handle is then refused as unknown, and the Lead is told to call `chat_list`.
- **Kept in the journal.** Naming is a `chat-handles` journal event, carried across goals and checkpoints like the rest of the Lead's state, so a restart keeps every handle and replay refuses a record that breaks the rule (a number out of turn, a chat named twice). Naming is never a gate: a chat the map cannot name, or one named while the journal is closing, is shown by its id.
- **Resolved before authorisation.** The host turns a handle into the chat's id in `LeadService`'s `resolveTool`, before any scope is derived, and hands the child the resolved call to send on. The journal's permission decision, its attempt record, `LeadChats`' project and cwd checks and the dispatch all see the id alone, so a handle reaches nothing its id could not; the supervisor treats a handle that reaches execution as a broken child. A handle nobody holds is refused by name (`lead-chat-unknown`), as a correctable tool error that says to call `chat_list`, not a refusal that parks the Lead.
- **Where it shows.** `chat_list` items, `chat_read` and `chat_start` results and `lead/chat/changed` carry `handle` beside the id, and the work ledger's refusals and the take-over notice name a chat by both. Every `chat_*` tool takes either where it takes a chat (`id`, and `moveFrom` on a start). The Lead's own items (reminders, work items) keep host-given ids, so no name the model chooses can collide; numbering applies only to the handles the host derives.

**Rule:** a chat handle is given by the host, once, to one chat, and turned into the id before anything decides; nothing that checks authority ever reads a handle.

## The Lead's own context: answered from the journal, summaries bounded in turns, wakes with a cause — 2026-11-12

A sitting found the Lead retelling its settings in unrelated replies, summarising its conversation on nearly every exchange, a silent "desk change" under replies where it spoke, and a reset of 21 days 3 hours said as 22 days.

- **Answered is read from the journal (#2170).** The child stores the Lead's reply itself and returns a result without the words, so the host's check of the result never saw an answer and the settings mark never moved. The host now notes the journal's seq when the request leaves and counts the request answered when a reply the model wrote, not proactive, was stored past it. The checkpoint instruction leaves settings, rules and memory status out, because a summary that tells their story opens every later request with it; the instructions and the memory note say the desk status is reference and is never restated unless the person asks or a line says it changed; and a pending proposal says when it was proposed. Rejected: calling the mark from the supervisor's reply path, which would move it for replies to requests that never read the settings.
- **A summary is bounded in turns as well as tokens (#2171).** Pressure is the largest of tokens, bytes and turns, and the kept tail was sized only in tokens: with short exchanges a sixth of the window is well over a hundred turns, so a summary landed just under the line and the next exchange crossed it again, each time a new epoch and a cold cache. The tail now keeps at most 55% of a request's turns, the next soft line is never nearer than the hysteresis above where a compaction landed, and an idle prune that would lower the pressure by less than 0.05, or an idle compaction whose folded turns, less a checkpoint at its full length, carry less than that, is skipped and spends no epoch; a skipped look waits for the hysteresis, never below the usual line. The hard line, the provider's too-long answer and Summarise now still always compact.
- **A wake needs a cause (#2172).** The child's minute tick, which lets a quiet run be called stuck, recorded a silent desk-change wake every time it found nothing, and the collapsed ledger showed only the latest wake. A batch is now recorded only when it found something: a tool continuation, a look that woke, a chat change, a desk wake owed or a decision the person's Observe recorded. Prose notices and Team changes that wake nothing add no row. Evidence that arrives with no run or card event keeps its one row on purpose, as the sign the child read the desk again. A blocked batch records when it runs; collapsed, the ledger shows the latest wake that made a model turn.
- **The Lead quotes the Dashboard's countdown (#2174).** The countdown formatter moved from the UI into `packages/protocol` (`countdown.ts`, beside `elapsed.ts`); `lead/usage/summary` adds `resetsIn` and `resetPassed` per window and `readAge` per account, and the tool description says to say them as written and never round. Rejected: telling the model to round down, which still leaves two surfaces with two rules.

**Rule:** what the Lead said is read from the journal, never from what a request returns; a compaction must leave the conversation well under the line it crossed or not run; a wake is recorded only when something caused it; a time the Lead is told is in the words a screen shows.

## The Lead reads its settings as they stand, the device per message, and no ids — 2026-11-12

A sitting applied a rule line from the Lead's proposal, edited the line away in Settings, and asked again: the Lead said the line was already in force, and on later turns volunteered "corrections" about its settings that nobody asked for. On the desktop, after it proposed a change, it told the person to press Apply on the phone, the device of an earlier message. Its prose named proposals by ids such as "s1" and "s3", which Settings also showed ("Applied from proposal s3"), and at a narrow width the Work rail drawn over the thread hid What happened?.

- **The settings status is the state now, not the proposal history (#2165).** `<desk-settings-status>` gives every mode's value and every rule section's version and current words, each with its last change and who made it: the person's Apply on a proposal, an edit, a restore or a reset in Settings. Applied proposals are no longer listed; only those still waiting or declined are. It tells the Lead that something asked for is in force only when the value or the words say it, and otherwise to propose it again, and that the block is reference, not news: a change is mentioned when the person asks or when its line says it changed since the Lead's last reply. That mark moves only once the Lead's reply to the person is stored, never on a failed request, a wake or a proactive turn, and the autonomy file keeps it across a restart. The rules in the standing instructions change only at the next epoch, so a section's words ride the request when they differ from the ones the epoch's instructions hold, which the child records beside the epoch when it builds them (never the settings the host reads, which can move before the child builds or after a restart); the block sits after the cache mark and is billed every request, so a section the instructions already hold, or one never changed, is one line, modes at their default share one, and the whole stays within 2.5 KB. Rejected: dropping applied proposals from the status alone, which would still leave the Lead unable to tell a line the person removed from one never applied; and a rule that the Lead must reread the rules each turn, which is a reply script, not a capability.
- **Each person message keeps the surface that sent it (#2166).** The `<person-device>` block was desk context of the moment and was stubbed once stored, so a tool continuation (after `autonomy_propose`, say) wrote its reply with no device in view and fell back on an earlier message's. The journal now stores `surface` on the person's own message, and the history line after the message's reference names it, so every request, continuations included, reads each message with its own surface. That line replaced the block rather than joining it: two sources for one fact, and the block was the only place the device's own name reached the model. The instructions say an earlier reply was right for its own message's surface: never correct it, never write "on the other device". `surface` stays out of the thread the window and the phone draw.
- **No proposal ids in the Lead's words (#2167).** The proposal's result reaches the Lead without its id, the notes say "your earlier proposal" instead of naming one, and the settings and memory statuses list proposals without ids. A memory entry keeps its tag (`tag m2`), since its desk-memory line and a plan step's title use it, and the status says never to say a tag to the person. Settings shows "Applied from Dex's proposal" (the Lead's chosen name) where it showed the id; the id stays in the data. The phone draws its own ledger line from `proposal`, so its wording is the phone's to change.
- **What happened? is a top-bar tool (#2168).** At the foot of the rail it sat under the Work list, and a narrow window draws the rail over the thread, so the rail covered both the button and the card it brings. It is now a top-bar button beside the rail toggle, shown once the thread has a message, with a spinner and Reading… while the desk answers.

## A prompt link fills a draft and nothing else — 2026-11-11

An OS `harnessdesk://` launch was only a focus hint: the shell read neither the URL nor argv, so nothing an OS launch supplies could authenticate the desk or act in it ("Desktop account sign-in uses explicit browser approval and host polling", 2026-10-24). That rule now has exactly one exception, `harnessdesk://new?repo=…&prompt=…` with optional `pr` and `flow`. It brings the app forward and fills a new chat's draft in the project it names. The person reads the draft and presses Send.

- **Why one route is safe.** Its only effect is text in a composer, which is where a pasted prompt would have gone anyway. It never sends, starts a run or a Flow, attaches anything, or changes a permission ceiling, a setting or an account. The repository must already be a project on the desk; a link cannot open, clone or trust a folder, and an unknown one gets "Open this repository first" with the repo as text. The marker over the composer ("From a link — review before sending") stays until the first edit or the send. A draft already typed there, its words or any chip it carries, is set aside to Restore, never overwritten, and the link's draft replaces text and chips together. The words go to the new chat's own composer, never to the conversation the pane is leaving, and the newest link wins: one still waiting on the host when another arrives stops where it is.
- **One strict parser, in the shell.** `packages/desktop/electron/prompt-link.mjs` accepts only scheme `harnessdesk:`, host `new`, an empty path or `/` as written (read before URL parsing resolves `/send/..` to `/`), and no credentials, port or fragment. It caps the URL at 16 KB and the prompt at 8000 characters, refusing a longer prompt rather than cutting it. It strips NUL, the other control characters except newline and tab, and bidirectional overrides, so the draft reads the way it will be sent. `pr` is a positive integer and `flow` a slug, and repeating one of the four refuses the link. Unknown parameters are ignored, never read: ignoring one cannot make the app do anything, and a newer link still fills a draft in an older app. Rejected: refusing links with unknown parameters (a refused link turns silently into a plain focus, which tells nobody more).
- **Taken once, never pushed.** A link waits in one slot in main; the app window's renderer takes it over `harnessdesk:prompt-link-take` once it can resolve projects, and a nudge carries no data. A cold start (macOS `open-url` before the window, or the first instance's own argv on Windows and Linux) is kept until then; taking empties the slot, so a reload or a crossed nudge never delivers twice. On Windows and Linux only an argv element starting with `harnessdesk://new` is read, and only the first.
- **`pr` and `flow` are words.** The composer has no way to attach a pull request or choose a Flow, so the marker says them as plain text and nothing acts on them.
- **Not in the browser build.** A `?new=` query on the UI's own address was considered and left out: that address carries the desk token, so a shareable link would either carry a credential or not open at all.
- **Still refused.** Every other host and path — `return` among them — and every other argv element remain a pure focus hint: never parsed, logged or passed on. No route reads a token or a code.

**Rule:** a `harnessdesk://` launch may only fill a draft, through `parsePromptLink`; anything that would act on the desk is not a link's to do.

## A seat that hits its usage limit is replaced, never moved — 2026-11-11

Carry-on (continuing a conversation on another account or agent when a turn hits a usage limit) applies to Team and Flow seats as well as chats, with the same rule and the same `carryOn/decide`. A seat's question is never a card over a composer: it goes on the Team's own `usage limit` notice for that member, as Switch, Wait until reset and Stop.

A `SeatRecord` is bound to its conversation and its label, and a run stalls a seat that comes back under a different label. So a switch opens a replacement seat for the same card, in the same checkout and lane, with the same role, card, blind setting and binding. Only the conversation and the label change. The round lists both seats in order, the old one closed with `limit`, and a review guard asks only the seat that is working now. A sibling account of the same agent resumes the same thread; any other agent is seated with its brief and gets the handoff packet as its first work message. A blind reviewer's packet leaves out the recent turns, so it reads nothing of the work it must judge independently.

Each candidate goes through the independence check in both directions before it is opened: a reviewer cannot move onto the provider of the work it reviews, and a writer cannot move onto the provider of a seat that must be independent of it, or leave a step still to come with no independent candidate. A refused candidate is skipped, with its reason in the incident's note. When none passes, or the run is at its budget ("Run budget reached"), the seat stays stopped with its `limit` notice.

While an incident is live, the seat's own recovery (re-arming the card, retrying a release) does not run, so the card is never handed back underneath the question. When the incident ends stopped, that recovery runs as it did before.

Rejected:

- **Changing the seat's conversation in place.** The run's journal, its evidence and the `#sameSeat` check all rely on a seat keeping its conversation; a moved seat would read as one that silently changed agents.
- **A carry-on card in the Team view.** The notice already says the member stopped; a second surface would say it twice. (Reversed 2026-11-22: the card is on Work and the notice became the record only.)
- **Letting the seat's recovery run beside the question.** Both would hand the card out, once to the stuck account and once to the replacement.

**Rule:** a seat is carried on by a replacement for the same card that passes the run's independence check; the old seat stays in the round, closed with `limit`; and nothing hands the card back while the question is open.

## The Lead's child and its host check one argument table, and a stop says where it happened — 2026-11-10

The Lead's child asks the host to write to the journal over a framed pipe, one named operation at a time. Two places checked how many arguments each operation may carry: the frame decoder, with a cap of two for most operations, and the host's dispatch, with an exact count. When the child began journaling the memory Core each conversation epoch reads (three arguments), only the dispatch was taught the new count. The decoder refused the frame, the host stopped the child as a broken protocol, and because the record is written on the first request of every new epoch, every request after a summary failed before it was reserved. Each Resume started a child that stopped at the same place, and nothing anywhere said why.

Now one table in `child-ipc.ts` gives each operation its fewest and most arguments, and both checks read it. One test calls every operation at its full count and one more; another drives every call the child makes and checks what it sends against the table. Every failure that stops the child is logged once by stage (`frame rpc memoryEpoch`, `rpc appendReply`, `stdin`) and code. The failures the child catches and carries on from (a reply it could not store, a lost subscription) reach the same log over a `failure` frame. Its stage must be one of a fixed list. Its code must be a `lead-…` code, a system code (`ENOENT`) or a class name, which are the only shapes the child's reducer produces; a free-form message, which can carry a path, a key or the person's words, is never one. A diagnostic never owns the child: a malformed `failure` frame is dropped and logged as `lead-failure-invalid`, never treated as a broken protocol. Each child logs a given stage and code once, and at most 20 distinct reports; past that, one `lead-failures-suppressed` says the rest were dropped.

When the child stops twice in a row with the same exit reason after the same logged failure, the wait becomes `lead-child-exited-again`: a setup wait with no Resume, which says the desk log names the step. That is true by construction, because an exit that logged nothing (the process was killed, the desk went away, startup timed out) is never called a repeat and keeps Resume. Any answer from the provider, whatever its status, starts the count over, because the child got past every step before the request; so does any request that comes back to the host, and so do switching the Lead off and on and changing its key. The host latches its wait when the child exits, while the request that was waiting on the child fails on its own path, and either can land first: a request failure never overwrites `lead-child-exited-again`, so the wait that names the cause stays in both orders. A message from the person still resumes the Lead and sends the request again.

Rejected:

- **Reaching the dispatch without a frame check.** The frame check is what stops a child from reaching an operation it was never given; it stays, and reads the same table.
- **Stopping Resume after N tries.** A count says nothing about why. The same stage and code twice is the repeat a person can do nothing about by resuming.
- **Letting the child name its own stages and codes freely.** The child runs model-driven code; whatever it may write reaches the host log, so a report is held to names the host already knows.
- **Letting the last writer win.** Whether the exit or the failed request lands first depends on timing; a wait that changes with it would say "stopped again" one time and "request failed" the next for the same stop.
- **Putting the stage in the person's notice.** The wait is a closed set of reasons a surface translates; the stage is a developer's name and goes to the log, as the `-again` refusals already do.

**Rule:** an operation's argument count is declared once, in `LEAD_RPC_ARGS`; a failure that stops the child or is caught by it is logged by a known stage and a code-shaped name, a malformed report is dropped rather than fatal, only a repeat of the same logged stop withdraws Resume, and nothing that lands after it overwrites that wait with a vaguer one.

## The Lead withholds a credential-shaped piece instead of refusing the whole request — 2026-11-10

Before a Lead request leaves the machine the host checks the whole body for anything shaped like a password, key or token, and refuses it if one is there. The conversation that body carries is stored, so a refused piece was in every request after it: one config line a worker printed, read back by the Lead, stopped the Lead for good. The child now runs the same check block by block before it builds the body, and puts a one-line notice in place of each piece the host would refuse: a text keeps its place, a tool result keeps its correlation, a tool call keeps its id and loses its arguments. Reasoning is signed and cannot be edited, so a reasoning block that screens is dropped from an earlier assistant turn, which the provider does not need again, and kept in the latest one, whose tool loop needs it. The body the host checks is then the one the child counted and reserved, built once. What cannot be withheld piece by piece — the instructions, memory and rules every request starts with — is not sent at all, and reserves nothing. The child tells the host what it withheld as counts (turn, block kind, how many) with the first send of a request, and the host log gets one warning per such request, with the request id and sizes and never the content.

A request the host still refuses before handing it to the transport is refused by name: the child settles it at zero rather than writing the reservation off as an unknown charge, the host log gets one warning naming the check, the request id and the sizes, and the Lead's wait says the request was not sent instead of telling the person to send a message to continue. The wait says which: `lead-request-withheld` when the instructions, memory or rules hold it, `lead-request-held` when the host's own check found it in the conversation (only the host can check against the real key), and `lead-request-unsent` for any other check. When the next request is refused the same way, the wait becomes `lead-request-held-again` or `lead-request-unsent-again`, which points at the desk log; a request that completes starts the count over. A send that may have reached the provider stays uncertain, as before.

The check itself stays strict: any value counts as a credential, in any script, unless the whole value is a placeholder — `…`, `...`, a run of `*` or `•`, `[redacted]` or `<redacted>` — ending at a delimiter, an encoded line break, or a quote that really closes an encoded string. `password=…"hunter2` is a credential. A line the desk clipped to `authorization: …` is text; `password=пароль` is not.

Rejected:

- **Dropping the whole tool result or turn.** It breaks the tool-use correlation the provider requires and loses everything else the read said.
- **Letting the host rewrite the body.** The host would send a body the child never sized; the reservation and the request would disagree again.
- **Writing a refused request off.** Nothing was sent, so nothing was spent; a write-off charged the reservation's price for every attempt.
- **Requiring a letter or a digit in a value.** It let a password in another script, or made of symbols, through the request check, the journal mask and public projections alike.

**Rule:** a piece the host would refuse is withheld before the body is built and counted in the log; a request refused before sending is settled at zero and says it was not sent, and why.

Stored pieces that now fail that screen, including its host-only check against
the configured provider key, are also replaced in the host's context file.
Only a credential refusal authorizes replacement; an unavailable protection
service stops the operation before the replacement is committed. The replacement uses the existing epoch swap: a new file is written,
then a journal record advances the epoch and adds one content-free thread
notice, then the file is installed. Restart uses the journal to choose the
committed file. Tool calls and results keep their correlation; an active tool
loop keeps its own signed reasoning. Newly submitted messages still pass their
existing admission check. This avoids re-withholding the same stored piece on
every later request without changing the credential screen.

## Review threads are settled by outcome — 2026-11-10

After a repair round, a pull request is left full of open review threads: the ones the fix addressed and the ones the seat chose not to take. A reader cannot tell them apart without opening each, and a bot reviewer opens new ones on every push. The desk now settles each thread by what happened to it. A fixed thread is resolved and nothing is posted, because the commit is the answer and a "done" reply is noise in the reviewer's inbox. A declined thread gets exactly one plain sentence saying why and is left open, because the decision belongs to the reviewer, not to the seat that disagreed with them.

The host, not the plugin, decides what a thread is. It reads the pull request's threads before every settle, so whether the thread belongs to that pull request, who wrote it and whether that author is a bot come from the forge. The answer is validated as one sentence of at most 280 characters on one line with no link, markup, `@`, or reference to another issue or pull request, in the plugin, at the extension boundary and in the gateway, with the same function each time. The host adds the desk marker so the answer is known as the desk's own. A thread is answered once; a bot reviewer's threads on one pull request are settled in at most three distinct repair rounds, after which the rest is left to the person. A person reviewer is not capped, because a person who keeps asking is a conversation, not a loop. Both counts are host state written before the write, and kept when the write may have reached the forge: answering twice, or under-counting a round, is worse than one round too few.

Rejected:

- **Replying to every thread.** A reply on a fixed thread adds a notification and says nothing the commit does not, and an agent that always replies drifts into arguing with a bot.
- **Resolving declined threads.** It hides a disagreement from the person who has to judge it; a declined thread stays open until a person closes it.
- **A separate bot account.** It would be a second credential to store, scope and rotate, and it would cut the answer off from the person who is accountable for it. The answer goes out as the person, through the same pinned gateway and Git record as every other write, and the marker says the desk wrote it.
- **Trusting the plugin's word on the reviewer.** A plugin claiming a thread's author is a person would lift the cap; the host reads it instead.

**Rule:** fixed means resolve and stay silent; declined means one sentence, once, left open; a bot reviewer gets at most three repair rounds per pull request, counted by the host.

## Reading a conversation back is not activity — 2026-11-09

Loading a stored ACP conversation replays it, and the replay is history being
re-read: the adapter folds it into the read and announces nothing until the
read is whole. One path used to announce each replayed answer and thought as
an empty `item/started`, which the host had to take as unsaved work over the
finished items it held under the same ids. An idle conversation then read
back with its replies blank and "still being saved" for good (#2044).

A load also carries no times. Where a replay is silent on a turn's start,
end, duration, plan or diff, the host keeps what it recorded when it watched
the turn run, however full the replay is otherwise. A duration the backend
did measure still wins; a turn nobody timed shows no duration rather than 0.

**Rule:** an adapter emits nothing while replaying; a read fills a turn's
silent facts from the desk's record, never from the moment of the read.

## A finished transcript item keeps what the desk observed — 2026-11-08

Every ordinary read reconciles replay with the saved transcript, as recovery
does. A final saved item survives a thinner or rewritten replay; a replay with
a different status contributes no fields. With the same status, missing values
may be filled and strings or arrays extended, but existing facts are kept.
A running item accepts the runtime's finished version.

This preserves recorded output at the cost of ignoring a runtime rewrite of a
finished item, including a completed file change's diff. A later read cannot
tell a correction from lossy reconstruction.

**Rule:** preserve final saved facts; let the runtime finish running work.

## One host table says who work waits on — 2026-11-05

Lead threads, ordinary chats and Teams carry a deterministic stage from the
closed, ordered table in `packages/protocol/src/lead-stage.ts`. First match
wins: a person's decision takes precedence over concurrent work, and each
kind ends with an idle catch-all. Phone counts and the Lead's observations
read that host stage, so each surface answers the same question. The model
never computes it: prose cannot decide who owes an action, and a new wait
reason requires an explicit classification. Legacy phone phase and line
fields remain for older phones; newer phones fall back to phase only when an
older desk omits stage.

An owned Team's stage wakes the Lead only when `isWaitingOnYou(stage)`
changes, or when the Team goes from `working` or `queued` to `idle`.
`working` ↔ `queued` and changes among the three `you-*` stages stay quiet.
The fingerprint uses the same attention and completion distinctions; a quiet
transition updates its baseline without consuming other changed evidence.

A worker finishing its claimed card also saves a completion ID with the card. The Lead picks up those IDs from the
rounds in its current approved plan, including settled runs read after reconnect. Its next request can carry several
completions alongside the person's message. The budget reservation fences them before the request can reach the
provider. A proven unsent request releases them. A confirmed response or an unconfirmed send consumes them, so
resuming cannot dispatch the same notification again. The journal keeps the last token for each slot of the latest
observed round in each run. A desktop restart still waits for the person's Resume. Reopened cards, restored Teams,
hand-finished cards, and older cards without a worker completion ID provide no notification.

## Groups are cards by default, and a sheet is a foundation — 2026-11-01

The app-frame canvas drew every left-menu mode twice: Cards, where each group
of settings rows, each right-panel section and each object on a page is one
card on the main ground, and Sheet, where the same groups lie flat on one page
with a hairline between rows. The owner chose Cards as the default and Sheet as
the choice beside it. Cards changes the least of what was already drawn — the
same rows, one edge and one corner — and Sheet suits a person who wants fewer
boxes. Sheet is a token overlay (`tokens.sheet.css`), not a second set of
screens, so neither can drift from the other: a screen that names a surface is
wrong. The same pass took the extra 12px off the Settings column, so its labels
share the main column's edge, and moved fact ink one step further from prose
(grey-600 light, grey-500 dark) so counts and times no longer read as a second
tier of prose.

**Rule:** a screen never branches on the surface; what differs between Cards
and Sheet is a `--hd-card-*`, `--hd-panel-card-*` or sidebar token in
`tokens.sheet.css`.

## Transcript cache limits yield to recovery evidence — 2026-11-01

The renderer starts with soft targets of 128 eligible bodies and 8 MiB of
canonical UTF-8 turns. The Host separately reserves at most 8 MiB of logical
recovery descriptors. Count and bytes answer different workloads; neither is
a limit on process memory or an empirically optimal working set. Active,
mounted, drafted, partial, in-flight or uncertain content can exceed them.

A closed body leaves memory only after exact storage verification and
independent readback, with current owner, generation, revision and sequence
checks on both sides. A turns hash does not cover richer Session metadata.
The cache compares that metadata separately and preserves local mutation
fences. Missing events, conflicting replay or an older pending generation
retain their observed data until reconciliation is proved; item counts and
newer numeric cursors are not that proof. A receipt is a point-in-time fact,
not a promise against later storage failure or forced exit.

**Rule:** refuse unloading when recovery or ownership is uncertain; never
discard protected content merely to meet a cache target.

## A self-hosted runner takes work only while it is shown to be up — 2026-10-30

The organisation's hosted runners run twenty jobs at once. A full run is over
thirty, so its browser shards waited three to ten minutes for a slot while the
project's own Linux machine, paid for by the hour it is on, sat idle: no job
named it.

The first job, `CI runners`, asks whether one of that machine's runners is
online and sends the typecheck and gates jobs there if so. Those two start at
once and take minutes, so they free two hosted slots for the shards. A job
sent to a runner that is down waits in the queue for a day rather than moving,
so every doubt answers "hosted": no `RUNNER_STATUS_TOKEN` secret (forks never
get one), a pull request from another repository, any failure to ask, or less
than half an hour before the machine's scheduled stop (`SELF_HOSTED_UNTIL`).
Jobs that start later in a run, like the bookkeeping checks, stay hosted for
the same reason: the machine may have stopped by the time they are created.

The pick is made once per run. "Re-run failed jobs" keeps it, so after the
machine has stopped, re-run a failed typecheck or gates job with "Re-run all
jobs", which asks again.

**The rule:** a job reaches a self-hosted runner only through a pick made at
the start of the run that defaults to the hosted runner.

## Customize is the shared capability destination — 2026-10-21

Skills, MCP and Plugins share one Customize entrance and a common section navigation. Existing Library and Plugins destination identities remain valid for saved history, command links and capability detail pages. Settings' skill-management requests open Customize, scoped to the active runtime; Hooks retains a separate Settings page. Runtime-owned commands not covered by the scanned inventory remain browsable in Customize, under the active runtime’s name, with their enable switches and composer action. A different runtime scope never borrows the active runtime’s commands. Legacy command detail routes remain readable; the obsolete Settings list route replaces itself in navigation rather than leaving a redirect in Back history.

Skills default to two-column catalogue cards. The title and a bounded description lead; scope and a named runtime count replace the unbounded strip of runtime marks. Cards, List and Runtime comparison are choices in View. All and nonempty or selected Needs attention stay visible; uncommon reach and declaration filters live under Filter. Runtime selection and search use a dedicated view subscription, leaving the global app snapshot untouched, and all install, update, remove and restore operations retain their existing reviewed plans.

**Rule:** one skill-management destination; runtime diagnostics are a deliberate view, never a repeating wall of marks on every card. Typography and spacing come from the shared page, card and row patterns.

## A skill opens as a page, not a sheet — 2026-10-17

A skill has enough definition and evidence to read as a destination: the definition is a card on the left, while loaded runtimes, recorded source and copies, files and cost stay in cards on the right. Back returns to Customize (then the Library) and history retains the route. Findings sit above the columns, and More keeps the less frequent copy actions; writes still open reviewed plans. This keeps the skill consistent with other details and gives long definitions the page’s scroll owner rather than two constrained dialog lanes. MCP retains its existing dialog. **Rule:** a detail is a page with a way back; dialogs are for confirming.

## What the Library changed has its own page, and every write says so in a toast with no Undo — 2026-10-17

Customize (then the Library) keeps its cards for finding skills. Changes made here is a separate
view of the same destination, reached from More and from a write's View changes
toast. The audit read covers 90 days, with local-day groups, search and filters.
Restore remains a previewed plan and is offered only for completed backed-up writes.

The page and toasts share the operation verbs. Each apply summarizes completed
writes once, keeps failures a minute (closable, and in the Inbox), and ignores skipped operations.
Restoring refreshes the audit read; no persisted last-seen state or Undo is added.

**Rule:** every Library write ends in one toast with a View changes button.

## Page band headings are 16/600 and field-group labels stay small — 2026-10-16

Heads naming the cards or rows in a page’s body use the existing section text
role. `SectionHead` defaults to that heading; field groups explicitly choose
`level="label"`. Titled `Section` bands choose the same heading level. Page
titles, dialog legends, Settings forms and right-rail cards keep their roles.

This costs an explicit classification at every call site. The explorer shows
both levels and rendered frame tests hold page bands to the existing role,
so a new form group cannot silently become another heading style. No size,
weight or foundation token is added.

**Rule:** a head that names a band of a page's body is a section heading; a label that names a field group stays small.

## First launch offers installed runtimes — 2026-10-16

> Superseded in part by [First run always has a text box](#first-run-always-has-a-text-box--2026-10-16):
> its decision 8 removes the history-source copy and the
> `presentation.historySource` field this entry reads. What follows is the
> record of the offer as it was first chosen.

The first empty conversation uses the Add a runtime page's machine catalogue
to offer installed agents that have not been registered. Each is one compact
name and Add button. Detection runs once per window, after the pane draws,
with an eight-second limit on the offer's wait. Nothing found means no offer.
A runtime available only through a bundled bridge is not an installed CLI.

The owner chose an offer over automatic registration in [#1673](https://github.com/HarnessDesk/HarnessDesk/issues/1673).
Add uses the existing template registration; it neither installs nor signs in
nor changes the agent's own files. The registered runtime arrives through the
host's existing event and becomes selectable in the composer. History copy
comes from every present runtime's `presentation.historySource`, deduplicated
for accounts of the same agent, and is absent when no runtime declares one.
Unregistered agents take their names from the same host catalogue as Settings;
registered runtime names come from `RuntimeInfo.presentation`.

**The rule:** offer what is installed, and let the person choose what to add.

## History arrows move to the main bar when the sidebar runs out of room — 2026-10-15

The native corner consumes 78px of the sidebar's top row. The default 256px
column fits four full 28px controls and the mode switch when the controls
give up their gaps. At smaller widths, a standing sidebar moves both arrows to
the main bar, returning them when it has room. Their rendered fold owns the
handoff, so native corner reservations and live seam drags agree.

**The rule:** a standing sidebar hands folded history arrows to the main bar.
A floating drawer keeps them in a second header row when they do not fit,
because the covered main bar is inert. Control targets keep their design-system size.

## Browser CI is bounded on a pull request and complete before landing — 2026-10-15

> Superseded by [Ordinary pull requests run core CI; integration runs in the full tier](#ordinary-pull-requests-run-core-ci-integration-runs-in-the-full-tier--2026-10-16):
> ordinary pull requests no longer run browser shards at all. What follows is
> the record of the bounded selection, which `check:push` still uses locally.

A measured UI pull request took 79 minutes end to end: sixteen browser shards
ran for 14–27 minutes and waited 5–29 minutes for runners. Browser work used
about 340 of 373 runner-minutes. A widely rendered stylesheet can reach nearly
all 224 specs at the time, so an impact map alone cannot bound that cost.

Ordinary pull requests keep edited specs and the most specific impact selections
within four shards, using the existing light geometry matrix and duration
estimates. The summary names every deferred spec. Mandatory edited specs can
exceed the time estimate, but never the four-runner cap. Other CI jobs keep
their existing checks and required names.

This trades early coverage of indirect and dark geometry regressions for a
bounded feedback cycle. A full run on a `batch/` branch or a pull request labelled
`full-ci` reads every spec in both themes before landing. Main pushes and manual
dispatches also run everything. No suite is removed; deferred coverage moves to
that full tier. The visible tier check belongs to the same workflow check suite
as the required checks, so an old full result cannot stand in for a newer
bounded run.

**Rule:** bounded green is feedback, and only full green is landing evidence.

> Narrowed by [CI is dealt from manifests and measurements, not hand-carved jobs](#ci-is-dealt-from-manifests-and-measurements-not-hand-carved-jobs--2026-10-30):
> outside main and development the full tier reads every spec in the
> pull-request theme matrix.

## Team seats nest under their Team, and running rows spin — 2026-10-18 (owner)

The owner chose seats nested under their Team again, with a spinner on working
conversations and careful alignment. This supersedes the 2026-10-15 bullet
“running rows have no spinner” and the app-frame spec's “a Team is one row”.

The chevron follows the Team name like a project header's fold chevron (owner,
2026-10-18), with no leading gutter. It folds the Seats separately from opening
the Team's label.
The selected Team and the Team owning an open Seat start expanded; other Teams
start collapsed. Deliberate folds last for the UI session, until another Seat
activation. A matching seat filter temporarily reveals its Team and matching Seats.
The chevron can fold that reveal; clearing the filter restores the Team's own
stored state, including selected-Team defaults. Seats use the Overview's names
and states, in the Team's roster order; activity never reorders the roster. Their runtime icon stands
under the Team label, one indent step in. Clicking an open Seat opens its
conversation; a Seat not yet open opens the Team Overview.

Needs you takes priority over New or Failed, then working activity. Working
Seats show their claimed card number, when present, and a spinner; idle Seats
have no trailing mark and say Idle on hover. A collapsed working Team spins;
an expanded Team leaves activity to its Seats. Loose working conversations
spin too, retaining Needs you, Failed and folder-gone marks; unread output stays
in the Inbox for loose conversations. Runtime, model, card title and state remain
in the Seat's hover title.

All rows keep the 34px pitch and one trailing rail. Disclosure never moves a
Team icon away from loose-conversation icons. Seats belong to a visible Team
and do not consume the project's five-row allowance; hiding a Team hides its
Seats. Pins do not lift Seats out of their Team.

## The sidebar keeps its rhythm quiet and its marks for attention — 2026-10-15

The owner chose five changes so a long conversation list reads calmly and a
mark means "needs you":

- Rows have a 34px pitch: a centred 32px highlight with a 2px gap.
- Group headers have about 20px of air above them, using the shared spacing
  scale rather than another row's worth of space.
- A project shows at most five rows, including Teams, with **Show more** and
  **Show less**. A selected row beyond the first five takes the fifth slot;
  an expanded project stays expanded for the UI session. Pinned loose
  conversations remain uncapped above the projects.
- The original attention/error-only trailing-mark rule is superseded by
  [the 2026-10-18 owner decision](#team-seats-nest-under-their-team-and-running-rows-spin--2026-10-18-owner),
  which adds working spinners and nested Seats. Branch, worktree and pin facts
  remain on hover and in the existing menus.
- The footer has a full-width hairline and a transparent account row, with
  no pill around the identity. Readiness and usage live in the account menu.

The extra air separates titles without making every group a large section;
the five-row fold keeps one busy project from consuming the list. Keeping
the selected row and an expanded project visible preserves the person's
place. Quiet activity and a plain footer leave attention marks with one
meaning: something needs the person.

**The rule:** keep the 34px pitch, short project lists and plain footer;
only attention or an error earns a trailing state mark.

---

## A hidden menu bar item can be restored from View — 2026-10-20

The owner found the macOS status item missing while the development desk was
launched on an isolated home with `HARNESSDESK_MENU_BAR=off`. The quiet worker
default was intentional, but the missing item provided no route to restore it.

**View › Show Menu Bar Icon** now creates or removes the item immediately and
saves the person's choice in that home's `menu-bar.json`. A saved choice wins
over launch defaults. A fresh secondary home remains quiet, so restoring one
desk does not put every worker into the menu bar. The native status menu keeps
six primary actions and puts runtime usage in one submenu, rather than growing
its root with the runtime roster.

## Diffs wrap and highlight changed words

*Owner decision, 2026-10-15; issue #1671.*

A change at the end of a long line must be visible in the narrow Changes pane
without finding an unadvertised sideways scroll. The same defaults apply at
full width: wrap long lines and highlight the changed words within paired
removed/added lines, over their existing red/green grounds. Both are personal
choices in the diff header's view-options menu, persisted with other UI
preferences through the host's app state. Hide whitespace changes starts off.
Multi-file patches keep paths, counts and line numbers and offer collapse /
expand plus a hideable file list that can group paths by folder. Unified rows
remain the patch layout; a side-by-side layout is a separate extension.

## Composer clearance observes the box it measures

The floating dock's clearance is its `offsetHeight`, including padding and
borders. Its shared observer watches the border box so spacing changes also
refresh that value. A content-box observer missed an 84px padding increase
without updating the transcript reserve. The Side by side browser contract
waits for the measured reserve, then checks both scroll position and the final
answer's visible bounds as the dock grows and shrinks.
Conditional docks use a callback ref held in state: detaching releases the old
observer and clears the root clearance variable; mounting a replacement measures
and observes its border box.

## The shared composer floats over the pages too

In Split, a browser tile once ended above the message box, so a control fixed to
a page's bottom edge was never covered. The price was a blank strip across the
window under every pair of pages, the message box alone in the middle of it, and
pages that changed size whenever a line appeared over the box.

Pages now run to the bottom of their tiles and the box floats over them, as it
does over a conversation. Beside its cards the page takes the pointer. What a
card covers is one step away: **Expand tile** shows the whole page and no shared
box.

**The rule:** nothing in a tile ends early to make room for the composer. Text
that must stay readable reserves the dock's height inside itself.

## Round is someone, square is a thing

Faces are round and filled by default: an agent, a runtime, a Team's member, a
sender in a chat and your own seat. Square stays a setting (Settings ›
Appearance › Faces) and is the shape of things — a plugin, a skill, a file, a
section. An account is neither: a hollow ring, its colour on the edge and its
agent's mark inside.

Faces were square by default, which left two problems that a picture of the
Teams board showed at once. Overlapped squares hide most of every face behind
them, so a card with four agents read as a cropped strip; overlapped circles
are the shape a stack is read in. And a square agent face in a list looked like
the square tile of a plugin or a file beside it, so the one distinction the
shapes exist to carry was the one they blurred. Round faces bring a second
collision, with the account's ring, which is why the ring lost its plate: in
the seat, your filled face and the hollow account it runs as never read as two
faces. A desk that chose square keeps it; only the default moved.

**The rule:** someone is a filled face at `--hd-face-radius`; an account is a
hollow ring; a thing is square. A new mark picks its shape by what it is, never
by the screen it is on.

## A Team start admits only the project the person selected

Starting a Team is an explicit choice of its project folder, as opening that
folder is. Older remembered projects and folders known only from conversation
history have no captured shell identity. The preview checks that the selected
folder and the first round's checkout can be admitted, including the Git parent
and writable destination of isolated attempts, without saving authority or
allocating a lane. After redeeming that exact preview, Start captures the folder
through the same `captureShellProject` path as workspace open.

A plain Team has no Flow preview to redeem. Its renderer-only `goal/start`
request accepts the selected project root, task sentence and checkout mode,
never a caller-supplied checkout path. Before creating the Team it runs the
same `admitTeamProject` check: the root must already be a remembered project
or known from conversation history; an unknown folder is refused. A missing
legacy identity can be captured, but a changed captured identity is refused
until the person opens that folder again. Generic `goal/create`, including
agent calls, does not grant this authority.

The admission belongs to the start request's project, never a folder named by
the Flow, a card, an agent or a conversation listing. An existing captured
identity is revalidated rather than silently replaced. Subsequent Seat openings
still check the stored identity and the checkout's repository relationship.
Thus a legacy record can start the Team the person chose without letting agent
output or arbitrary checkout paths grant shell authority.

If Seat opening fails, the host releases the unused lane's ports only when its
revision is known, clean and unchanged since allocation, and no Seat, turn or
server remains active. Changed or unreadable work is retained for review.

---

## Side by side freezes the project's chosen check as ordinary Flow source

The comparison template has no mandatory application-wide check. New Team
suggests the project's declared test script, using its declared package manager
or an unambiguous lockfile. Missing or ambiguous declarations leave the field
empty. The person can edit the command, and the form serializes its check role
and routes into the concrete source the existing preview token freezes.

Clearing the command removes the check round and routes the judge directly
from the attempts, preserving both predecessor revisions. This uses the same
policy editing and token contract as the other Team options; the engine needs
neither a new conditional nor a guessed command for an unrelated project.

---

## Storage cleanup is reviewed on demand and keeps every branch

Settings › Conversations › Storage measures the conversation database and its
WAL files, daily snapshots, cached preview bodies and managed checkout containers.
A bounded asynchronous filesystem walk never follows symlinks. The first read
answers with Measuring; a host notification supplies the cached result. Cleanup
and confirmed Discard refresh that measurement. A failed measurement stays
unavailable with its reason rather than becoming a zero.

Cleanup previews inactive worktrees after 30, 60 or 90 days, across conversation
states. Live, busy, open and pinned conversations are excluded, as is a shared
worktree when any owner is ineligible. Deleted conversations retain their title
and last-active time with their checkout inventory; an older inventory whose
activity is unknown is kept. Only present checkouts are bulk candidates; kept
checkouts of removed or deleted conversations have their own Discard action.
Age follows the latest observed conversation activity. Deferred metadata writes
cannot move that time backwards, and reviewing cleanup does not change it.

Clean worktrees are selected by default. A separate choice reveals the modified,
untracked and ignored inventory before including those checkouts. Confirmation
is bound to a host-held token over the non-clean inventories. The host recomputes
eligibility and inventory immediately before removal and checks ownership again
at the existing Git mutation boundary. A newly dirty tree stays; an inventory
changed since review is refused. A refusal on one checkout does not stop the rest,
and its reason stays in the result dialog. No worktree is removed in the background,
no unmanaged checkout is removed, and no branch or conversation is deleted.

**The rule:** confirm the shown inventory; recheck it and every owner before
removing a checkout through the existing conversation worktree path.

## A test conversation keeps its original commit

A branch can move while a test runs. At first send the host resolves the
chosen name in the selected folder, including a linked checkout, and gives
the detached checkout helper the full commit ID. No branch is created. The
session index stores that ID, the subject, the selected folder and the new
directory's physical identity. The title and handoff use the saved ID.
A Lead start with a commit follows the same path. Its scope includes only
the verified test checkout belonging to that chat and project.

Test requires the agent's declared read control. The host checks the control
and independently refuses plugin edits and publication, including calls made
through helpers. Shell stays available because starting an app, building it
and exercising it often require commands. Named servers, checks and browser
interaction still go through their ordinary permission checks. An approved
command can write files. This mode protects against accidental edits and
hot reloads from the original folder, and does not sandbox arbitrary code.
The named server uses the conversation directory and its own port.
An account limit leaves the test with its original agent. An automatic
move could reopen the checkout without the original read controls.

A clean test checkout can go on archive or deletion only while the directory
is still the one created for this conversation and its detached tip is the
recorded commit. Normal ownership and inventory checks still apply. Keep
untracked and ignored output in place. Reopen from the recorded hash, never
from a moved branch or a fallback to the main checkout. Other detached
checkouts keep the existing protection below.

## Worktrees follow their conversations; wrapping a Team archives its members

A managed worktree is part of the conversation's lifecycle. Archive removes a
clean checkout at once; Remove waits for the body sweep and its Undo window;
Delete everywhere cleans up after the agent accepts the deletion. None of
these deletes a branch. Another active conversation sharing the checkout keeps
it, as do uncommitted files, ignored content and a refused Git removal. A
detached checkout stays too: without a branch, removing it could lose the only
reference to its commits. Ownership is checked again after the removal's Git
reads, immediately before the mutation. A cleanup refusal never undoes the
conversation action.

The index records the managed path, branch and whether the worktree is present,
removed or kept. Its separate inventory survives even a deleted index row.
Returning to a conversation recreates its checkout from the retained branch
before resuming the agent. A missing branch opens the main checkout with one
line explaining why.

Archive reads the local index, including archived Team members. A kept worktree
wears a chip whose tooltip counts changes and ignored entries. **Discard
worktree…** and the explicitly selected dirty Storage cleanup force removal: the confirmation lists the inventory, and the host
rechecks the full inventory, including files inside untracked and ignored
directories, before removing it. If it changed, the person must
review and confirm again. Discard also refuses a detached checkout; a branch
must retain its current commit before its folder can go. This reads the live
checkout, even when the inventory still records a former branch. The existing
explicit worktree removal verb keeps its own policy.

Wrapping a Team archives its idle member conversations through the same archive
path, including the agent's archive when it has one. Working members and archive
refusals stay; the saved receipt counts them. A completed native reconciliation
also reads unresolved ids omitted by the listing, three at a time. A failed
read or an answer without archive authority leaves the row unresolved for the
next pass.

## Removing a worktree reads what it holds within a deadline, and holds ignored files to names, sizes and modes

"Remove this worktree…" confirms against an inventory of everything the removal
would delete, and that inventory is read as one bounded piece. The whole
reading, git and disk together, has twenty seconds, the same as every other
read the host makes. At the deadline its git children are killed and the
reading is refused with "Couldn't list what this worktree holds in time;
nothing was removed", so a removal that could not list a checkout takes none of
it. The reading it replaces waited for as long as a mount that had stopped
answering under an ignored folder stayed silent, and left its git child behind.

The digest a confirmation is bound to holds the two kinds of content
differently. What git reports as changed, tracked or untracked, is somebody's
own work and stays held to its mode, identity, size and both times. What git
ignores — dependencies, build output, caches — is held to its path, type,
size and mode, and the folders it is read through to their mode and identity.
A dev server or a watcher writes there while a person decides; held to its times,
every write voided the confirmation and a write during the reading failed it,
so a lane with a running dev server could not be removed. A name that appears
or goes, a file that changes size or mode, or a folder swapped for another
still voids a confirmation. A rewrite that leaves the size alone does not, because what is
ignored is made again by whatever made it. A file that is gone by the time it
is read stands for nothing, so a scratch file a writer renames away does not
split two readings of the same lane.

**The rule:** bound the reading and refuse on a miss; hold a person's work to
its contents and what a tool makes again to its names, sizes and modes.

## The sidebar reads the desk's conversation index

The sidebar lists conversations started or continued in HarnessDesk, rather
than asking every agent for its history at launch. A local SQLite metadata
index answers the first page without an agent or a Git process; repository
identities fill in from a persistent cache and background checks. Later
changes update rows. The palette keeps its existing history read path; Archive
now pages this index.

An upgrade seeds the list once from the desk's transcript metadata and archive
marks, in background batches. It migrates no bodies and leaves the old files
unchanged. Native archive rows are withheld until the agent confirms their state;
background reconciliation preserves the last confirmed answer when a listing fails.
Cached repository identities answer first and are rechecked in bounded background
passes, including after later list refreshes.

Team runs are filed under their Team. Their conversations remain reachable
through that row, and do not also appear as loose sidebar conversations.

**The rule:** the first sidebar page reads local metadata; an upgrade carries
the list over, and Team membership decides where a conversation is filed.

## Opening history previews it; a new turn adopts it

A conversation created or forked here is `desk`. An unknown conversation read,
opened or resumed here is `imported`. Ordinary metadata and body writes retain
that origin; only a new `turn/started` adopts a preview, turns its cached body
into a full body and emits the sidebar upsert immediately. A Seat's turn does
this too, while its Team membership keeps it filed under the Team. Upgrade
rows remain desk conversations.

History import is a per-runtime, on-request metadata job. It starts the runtime,
pages its own history in transactions and records progress, failure or
cancellation in the same database. Native archive state comes from both archive
listings, while newer archive actions here win over an in-flight scan; other
agents use the host's archive marks. Desk rows keep their origin
and body, and removal tombstones are never revived. Imports and ordinary
metadata observations fill a missing title without replacing one already kept;
an explicit rename wins even before its metadata row arrives. Accepted agent
title events explicitly replace or clear the indexed title; a host-owned name
still refuses those events. Renaming a
preview retains its imported origin. A verified backup restore can replace
metadata with the restored version. Completed rescans are
throttled to once a minute; failures and cancellation can be retried immediately.
Import does no Git work. The History query matches titles literally and pages
by update time, runtime and id. Unfiltered pages check only displayed folders;
a project filter first resolves its candidate folders through the bounded
repository pass, so a cold mapping cannot silently exclude a matching row.
Removing an import deletes retained imported rows and their cached bodies,
keeps desk rows and tombstones, and clears its scan state. Agent files stay untouched.
Settings and the command palette open History; there is no fixed sidebar entry.
The runtime's settings page owns import, progress, rescan and removal. A row
opens as a preview, and only the host's adoption event adds it to the sidebar.

Preview bodies are `cached`, with payload bytes counted on write and recency
recorded on open. The host's default cap is 500 MiB, configurable through
`HostOptions.cachedBodyCapBytes`. At launch and after settled writes, eviction
drops the oldest cached bodies, including items, turns, search, usage and Insight
context in one transaction. Full bodies and live conversations are retained.
The clear-cache host operation uses the same policy, retaining live previews.
Backups carry a preview's imported origin and opening time; restoring one keeps
it outside the sidebar and subject to the cache cap. Older backups without an
origin retain their desk semantics, and a restore never changes a local origin.

**The rule:** opening reads history without adopting it; a new turn adopts it.
Import and eviction alter only the host's own database.

## The host's conversations live in SQLite

The host keeps its conversation bodies in `sessions.sqlite`, beside their
index rows. Versioned turn metadata, complete item payloads, usage and Insight
context survive a cold recovery. Changed items update their existing occurrences;
an unchanged turn writes nothing. Conversation facts occupy a small `bodies`
table so deleting a body leaves the sidebar index to its own owner.

Old transcript files are kept, not migrated (owner, 2026-10-08). The index's one-time metadata seed reads them. An on-demand host fallback also reads a kept
file when the agent cannot answer and SQLite has no body; it never changes or
migrates that file. The transcript store never reads,
writes or removes them. Backups retain their existing transcript-entry format;
a daily database snapshot runs on a worker and keeps the newest three copies.

Search covers typed messages and answers by default, and tool output only
when asked (owner, 2026-10-08). Tool output is capped at 3,000 characters in
the index, with its complete payload retained for recovery. Reasoning and
client context are excluded. The palette remembers its viewer's choice and
renders every matching line as text.

**The rule:** bodies, rollback and search update in one transaction; a stored
conversation's only copy is kept in both the backup and the daily snapshot.

---

## Remove forgets the desk's copy; Delete everywhere goes to the Trash

Remove from HarnessDesk takes a row out of the sidebar, sets its origin back
to imported, and leaves the agent's files untouched. It stops an open handle
through the same path as closing a pane. Undo restores the index facts and
body during the eight-second toast window. Queued messages and held picks stay
outside active lookups and client sync until Undo restores them, and are
forgotten when the window ends. Archive retains its body and search.

The body sweep runs on a timer after Remove and at launch. It drops items,
turns, FTS entries, usage and Insight context in one transaction after the
Undo window, keeping the removed index row. A launch schedules any remaining
window too. Pending writes and late events cannot bring that copy back.
An explicit read or resume that succeeds admits the removed row again before
new work is accepted; a failed open leaves it removed. A direct resume during
Undo reads the held picks without admitting the record, reapplies them through
the shared reopen, then restores the queue and attaches the handle.

Native deletion declares its destination before a click: `deleteHistory` is
false, `trash` or `erase`. Both the host and the window admit Delete everywhere
only for `trash`. The agent answers first; then one transaction drops the desk's
index row and body. Agents that erase their own record keep the item greyed,
with that consequence on its tooltip. An explicit readable-history declaration
and a retained-copy flag identify when the desk holds the only readable body.

**The rule:** Remove touches only the desk's records; Delete everywhere promises
Trash before it is offered, and body cleanup is atomic after Undo expires.

---

## The agent’s record is the authority on reopen

An adapter that can name a conversation’s source declares that capability and
returns its path, modification time and size. The host saves those facts with
the body in the same SQLite transaction. An unchanged file serves the stored
body without reading the agent. A changed file is read through the agent and
reconciled by `TranscriptStore.enrich` before it is saved: lossy replay keeps
commands, reasoning, notices, publications and recorded context authorship.
Empty and partial replay retain the history they did not answer for; rollback
removes omitted work, search rows and Insight context together.

A missing source, or an agent that cannot serve the conversation, leaves the
desk’s copy readable. One quiet line names it as HarnessDesk’s copy and names
the agent through its presentation. A filesystem read error does not prove
that a source is gone. Runtimes without the source capability retain their
existing read and reconciliation path. Nothing writes to or deletes the
agent’s record, and old desk transcript files remain untouched.

**The rule:** the agent’s file is the authority while it exists; the desk’s
body is the fallback, and a failed refresh never updates its source fingerprint.
Only a successful reconciliation saves a fingerprint captured before replay.
Ordinary event writes invalidate it: a newer file may contain CLI work the
held conversation never saw. A source capability learned during the first
replay leaves that body unstamped until the next read can capture it safely.

---

## The agent's complete record wins a replay conflict — 2026-12-12

A Claude Code conversation on a tester desk lost its later turns. The agent's
replay could not be reconciled with the desk's saved copy, so the host held the
newer history aside in memory and showed the saved copy as pending. The desk
restarted, the held turns were gone, and reopening hit the same conflict with
the same older copy: the desk showed fewer prompts than Claude Code's own file
had. The owner's call on 2026-12-12: when the two disagree, restore from the
agent's record, and never keep the newer history only where a restart loses it.

A runtime that declares `completeReplay` says a full read replays every person
message it recorded, in order, from its own durable record. It is narrower than
`readableHistory`, which only says a body can be read at all: an ACP replay can
be readable and still lossy, and Cursor keeps nothing readable. Today only the
Claude Code bridge declares it (the upstream loader, or the bridge's own replay
of the stored file, replays the whole record in order). Codex does not claim it
yet; nobody has measured its replay against this rule.

For such a runtime, a full replay (`itemsLoaded`, not `partialHistory`) that the
prose reconciler calls ambiguous, or that conflicts with unsaved activity, is
adopted as the body instead of quarantined: on an ordinary read, on a cold
reopen of a retained body, on rehydrating a released one, and for a conversation
already quarantined, which is released. The adopted body is recorded through
the ordinary transcript write path, so a restart shows it.

What only the desk knows is put back: desk context on a person message
(`preserveDeskContext`), a notice classification (`preserveNoticeItems`), the
host-only rows (`notice`, `publication`, `carryOn`) and a turn's measured start,
end, duration, plan and diff where the replayed turn starts with the same ask.
A host-only row goes after the person message it followed, at the end of the
replayed turn that message is in; one before its turn's first ask stays before
that ask; a host-made notice turn stays a turn of its own after the ask it
followed; a row with no ask to place it by goes at the end of the body. Turns
are matched by the person message's words, never by turn or item ID, which a
replay may renumber. Saved work the replay does not carry (a command, reasoning)
is not kept: the agent's record is the authority.

Two limits keep it safe. Nothing is adopted while a turn runs; today's
protection holds, and the next full replay after the turn ends is adopted. And
a replay that is missing any person message the desk holds, in the held view, an
unsaved body or the quarantine's capture, is not adopted at all; that conflict is
quarantined as before.

**The rule:** where a complete replay and the desk's copy disagree, the replay
is the conversation and is saved; the desk keeps only what it alone knows, and
never drops a person message to adopt.

---

## Content names share one medium weight

The owner's 2A decision on 2026-10-03 changes content person and agent names
from 14px/600 to 14px/500. Chat senders and inline `MemberName` status names
already read the `member` role; its weight now reads `--hd-member-weight`
in the foundation rather than a fixed semibold class. Tile headers retain
their 13px/500 row role, and list navigation retains 13px/400.

The accompanying 3A decision keeps two default running sizes: 13px for chrome
and 14px for reading. 12px remains for meta facts and existing compact
controls; headings, readouts and documents keep their named larger roles.
The written line pairs now match the Desk foundation's 20px lines for both
13px and 14px; no size or line token changes.

Roll back: set `--hd-member-weight` back to `600` in
`packages/ui/src/design/foundation/tokens.css`.

**The rule:** content names read the member role; its weight is decided once
in the foundation.

---

## An outside client uses its own door and an explicit surface

The command line and outside tooling read a desk and start Flows through a local unix socket.
The socket's file permissions are the credential: its directory is owned by
the user with mode `0700`, and the socket and discovery pointer have mode
`0600`. The pointer describes the desk; it carries no token. Windows does not
open this door yet. The window continues to use its token-gated loopback
WebSocket.

The pointer is published by an exclusive temporary-file write and an atomic
rename. A failed startup closes and awaits the listener and its connected
clients before returning.

The door speaks the host's wire, but answers only the entries in
`CLIENT_METHODS`, each naming its tier: `read`, `run` or `answer`. `read` and
`run` are granted by default; `answer` is off until the per-desk preference
or scripted-desk environment switch grants it. A connection says hello before calling or subscribing;
the door checks the surface and granted tier before validating the method's
params. The command line lists desks, status, Teams and runs, and watches
their changes. Catalogue/source/preview calls use `read`; opening a project
and starting or stopping a Flow use `run`. `team/intent` names its tier per
action beside the method table: abandoning requires `run`, and answering
a live person card requires `answer`. All other actions, tool approvals
and settings remain outside the client surface. A client cannot supply
answer attribution: the door adds its stated name at the host's board mutation,
which validates the frozen role and declared outcome before the first await.
The first answer preserves its context and every waiting subscriber sees
resolution. It is the first answer *saved*: the board reads an answer before
it is durable, and a failed save gives the card back, so a later answer, a
retry included, waits for how that save turns out before it is decided. An
identical window decision retry then remains a quiet no-op; clients and
changed answers receive `alreadyAnswered`, or take the card if the save failed.

A Stop ends the run, then cancels what it had not sent. The second is a write
of its own after the run is stopped for good, and it can fail, so a Stop on a
run that already ended is answered with that run unchanged but still does it
again: asking twice finishes what one could not, and a run that settled around
an unfinished batch can have its unsent comments cancelled too.

A start redeems a single-use preview token that freezes source, inputs,
seat overrides and attendance. Those choices survive in the execution and
receipt; they do not rewrite the Flow's file. An unattended start reuses the
trigger's ceiling policy, question deadline and late-answer path. Socket
ownership authorizes the local user's processes; tiers restrict verbs.
The Node client's Seat environment markers guard against accidental spending,
but removable markers are not authentication.

A subscription selects topics and an optional Team, run or project scope.
The door sends that selection's current baseline followed by its changes;
waiting also includes the run and board context it needs. A new subscription
replaces the previous one. The client marks a fresh baseline after reconnect
or an acknowledged subscription change with `gap`, so consumers can replace
their observation rather than combine separate selections.

State snapshots queued behind a subscription or received during its baseline
collection are reconciled into that baseline: a read supersedes earlier
snapshots of its item, and the latest snapshot received during or after that
read supersedes it. Notices and approval
events retain their order. A refused replacement preserves the old selection
and its queued changes.

Connections, calls, refusals and closes are attributed as client entries in
the desk's audit file. The window's audit query keeps its session-only
contract. The library's core depends on the protocol alone; its Node entry
owns discovery and the socket transport, and the command line uses that
library. The layering and reachability gates hold those boundaries and count
the command line's actual calls as a person's surface.

**The rule:** a method reaches an outside client only through a client-surface
entry that names its required tier; the outside door never exposes the
window's whole wire.

---

## The command line reaches a person's PATH through a launcher the app owns, and nothing else

"Install command-line tool…" in the HarnessDesk menu puts one small file,
`harnessdesk`, in a folder the person already owns and already has on the PATH
their login shell builds: `~/.local/bin`, then `~/bin`. That PATH is asked of
the login shell, because an app opened from the Dock inherits launchd's and not
theirs. It is never `/usr/local/bin` and never a folder that needs an
administrator, so the item never asks for a password; and it never writes into a
package manager's or a version manager's folder, which the manager rewrites and
which moves under a version change. When neither folder is on PATH it installs
in `~/.local/bin` anyway, and the dialog says where the file is and gives the
one line that puts that folder on PATH, in the person's own shell's words. No
shell file is edited: those are the person's.

The launcher is a POSIX script that runs the command line bundled in the app on
the app's own runtime with `ELECTRON_RUN_AS_NODE=1`, so no separate Node install
is needed. It records where the app was when it was written. When that is gone
it looks in `/Applications` and `~/Applications` and then asks Spotlight for the
bundle id, so an upgrade or a move never strands it and it never has to be
rewritten. Arguments reach the program as the shell's own argument list and
never as part of a string, so a quote, a `$` or a newline in one is only a
character in it. Nothing in it is a credential: a local client has none.

A `harnessdesk` that is not ours is never touched. Ours is a file whose second
line is the marker, and nothing else is: not a script that quotes the marker
further down, not a link, not a folder. A first install stops at anyone else's
`harnessdesk` in either folder, because two commands of one name shadow each
other and which one wins would depend on an order the person never chose. A
second run of the item offers to remove the launcher, and an install over our
own launcher replaces it, so a launcher an older build wrote follows a newer one.

Neither acts on a name that was only checked. Checking a file and then renaming
over its name, or deleting it, leaves a window in which another process can put
something of its own at that name, and what it put would be overwritten or
deleted. So the file is taken first, by renaming it to a name only the installer
knows in the same folder, and then checked as what is held: opened without
following a link, a regular file, our marker, and the same device, inode, text,
size and mode as the one that was looked at. Non-zero birth and change times
are compared in nanoseconds too, with the change time checked before the
rename because the rename itself changes it. File numbers can be reused and
timestamps can be coarse, so neither stands in for the text. Only then is it
deleted, or its replacement linked
into its name (a link refuses a name that has been taken). Anything else is put
back, and the dialog says the launcher changed and was left as it is; if it
cannot be put back because the name was taken again, it is kept beside it and
the dialog says where. Restoration uses only an atomic hard link to a free
name; if the volume cannot do that, or the held object is a link or a folder,
it stays held rather than falling back to a check followed by a rename. Every
failure after taking the file attempts that recovery, including inspection
and deletion errors. The menu reports whether the command was restored and
names any retained file. The price is that a replacement leaves the name without a
file for the moment between those two steps. The look itself is one open that
follows no link and waits on no pipe, so what is read and which file it was are
the same file.

The alternatives were a copy of the command line in a system folder, which
needs an administrator and goes stale at the next update, and a package-manager
install, which puts a second copy of the program beside the app and has to be
kept in step with it. Windows has no launcher yet, and no door either: the
host does not open the client door on Windows at all (`openClientDoor` in
`packages/server/src/client-door.ts`), so a launcher there waits on a door of
its own first, and its installer is a change of its own.

**The rule:** the app puts its command line on a person's PATH with one file in a
folder they own; it never overwrites a file that is not its own, never edits a
shell file and never asks for a password.

---

## The Team overview is derived from held facts, with no reader of its own

The overview model turns plain Seat, card, Run, approval and Insight data into
rows. It reads no component, store, clock or cache, so the later shared client
selector can keep the same exported contract. Needs you precedes Unread,
Working and Idle; unread marks remain the window's own. A Run's stall does
not make every Seat blocked, and a graph dependency is an idle Seat's card
fact rather than a request for the person.

A person's unanswered card waits only while its own round is open in a
running or stalled Run. A hand block retains its Seat through the blocking
agent's latest card lifecycle signal when release clears the claim, or through
the Run's explicit seat/card journal. A later lifecycle transition supersedes
the block; stop capture and other metadata updates do not. A refused claim's
conflict signal leaves ownership unchanged. Neither a shared role name nor
matching session ids across runtimes establish ownership.

Completed Flow obligations stay Ready without inventing a missing check.
A current failed check, failed CI or closed pull request still needs attention;
a completed obligation does not erase a failure. Downstream check facts
qualify the attempt only through its recorded dependency, exact diff revision
and checkout identity. Board placement and host attention use this same
contract rather than omitting completed cards on the host alone.

Completed cards
retain the completing agent through the latest card lifecycle signal, including
manual cards and cards from earlier Runs after the host clears their claims;
refused claims and metadata capture leave that attribution intact.

Cost comes from the Seat's own Team-scoped Insight partition, in money only
for a metered runtime with known rate provenance, otherwise in recorded turns.
The Run adds money only from those eligible Seat partitions; historical
Seats use their recorded runtime identity and supplied metering capability.
Its turn count remains the Team's recorded total. An unavailable figure stays
null. The doing line uses the shared tool-name
lookup with only a tool and a path; commands, queries and environment values
stay in the transcript. Its caller owns the displayed line and its 2.5-second
hold. This model adds no screen or read method; those follow in the
[approved Teams/Runs plan](https://github.com/HarnessDesk/HarnessDesk/pull/1272).

The Teams page uses the same Overview facts. A Run settling does not settle
its Goal's dependencies or follow-up cards. One pure board function puts every
Team in Needs you, Working or Ready to wrap. Stopped work needs the person;
stopping and wrapping remain Working. Ready work is always visible, regardless
of an earlier Hide preference. Wrapped receipts fold below Ready to wrap.
Read marks still bind to the observed Team change in machine preferences;
usage refreshes do not count as a new revision. This implements the owner's
approved D3 board in [#1657](https://github.com/HarnessDesk/HarnessDesk/issues/1657).

The board shows no usage totals, so it requests no usage reports on opening,
filtering or refresh. A Run and its review are read for every Team that is not
wrapped, because either can move a Team
into Needs you. A wrapped Team's Run is read once its group is unfolded, for its
faces, and its review never: nothing on a wrapped card follows one, so its read
mark leaves the review out too. Successful reads are kept while the page is
open; a failed Run or review
read gets at most two retries, five seconds apart, and an in-flight read is
never duplicated. Asking again for every
Run still missing whenever one landed sent a large desk's Settled tab
thousands of reads. Card age is said in its largest unit (`47m`, `5h`, `2d`),
and only those age labels follow a minute clock. A desk with about 500
Teams had made one full ledger scan per Team on every open, and a one-second
clock re-rendered the whole table
([#1567](https://github.com/HarnessDesk/HarnessDesk/issues/1567)).

**The rule:** one plain-data contract derives the rows; no overview fact is
invented to fill a missing observation.

---

## A Run's Flow is drawn from the document it froze, by a layout that is a function

A Run holds the Flow it started with, so the Flow tab draws that document and
never the file as it is now. *Open the file* reads the file beside it, found
by the name the Run froze, because a Run keeps no catalogue id or place of its
own. The window says it is the file as it is now and that the Run keeps its
revision, and a name the catalogue no longer holds says so and reads nothing.

Where each step goes is a pure function of the document, not a decision the
component makes while it renders: steps run left to right in the order their
rules reach them, a loop falls under the line, and a Flow's own
`layout.positions` win when it carries them. Edges are derived from the cards'
boxes, so a hand layout reroutes them and never leaves a line where a card
used to be. A rule to a step the file does not define is skipped in the
drawing, because there is nothing to join it to, and is still named in the
list. The older format of Flow is drawn too, without positions it never had.

The Flow tab takes the whole pane, and the inspector steps aside while it
shows. The inspector explains a row of the timeline and the Flow has none on
show; and beside it the drawing would have only the part of the pane the
inspector leaves, which at an ordinary window is under the width the drawing
needs, so the list would be the only view.

The drawing is for the eye and the list is for everyone. The drawing is hidden
from assistive technology and, below a narrow width of its own container, from
view; the list of steps and rules says the same and is then the view. The
container decides and the window does not, because a Run sits in a pane of any
width.

Its curves and arrowheads are data geometry, as a chart's marks are:
attributes on SVG elements that take their colour from `--hd-*` tokens, and
recorded in the design audit's list of such modules. Everything else in it —
cards, tiles, words, rows — is composed from the design system, so a palette,
density or faces change reaches it, and the screen that mounts it draws no
appearance of its own. The one part added to the system for it is
`Card variant="raised"`, the registry card with its soft shadow, for a card
that stands on a canvas of its own.

An Agent step says what its seats ran under only when the Run recorded it. A
seat runs at the narrower of its Agent's own ceiling and the grant the Flow
gives the step, so once a Run has seated the step the card reads the seat's
record, in the words the Seat record uses — the level it ran at, and whether
the runtime *held* it or only *asked* it of the agent — and not the grant,
which an Agent with a lower ceiling never reached. Where a step's seats differ
it reads the floor of them: the narrowest level, and *asked* if any was only
asked, because the weaker answer is the one a person must not miss. A step
with no seat, or with any seat whose record this window does not have, says its
grant and nothing more, rather than speak for a seat it cannot see.

**The rule:** the Flow tab shows what the Run froze; where things go is a
function of the document; the list says everything the lines show.

---

## The window says what an answer or an abandon will do from the Run's own Flow

The window's `team/intent` reply is `null`: a command-line abandon gets
`{ role, nextRole }` back because the client door waits for the engine to open
the next round, and the window does not. So what an abandon, or an answer to a
person's step, will do cannot be read from what the host returns, and the
person has to be told before acting. The window reads the Run's frozen Flow
instead. `followOf` in `@harnessdesk/protocol` picks the first rule of the
card's role whose answers hold for the round, reading a card with no answer as
the engine does: it satisfies neither `every` nor `any`, and a rule with no
restrictive guard follows any round that has cards. A host test runs the
engine's own `decide` against the same table, so the two cannot drift apart
unseen.

The sentence follows what the engine does around the rule. Nothing follows a
Run that is not running or a round that is over. A round decides only once its
cards have all finished, so abandoning one of several says the round stays
open (a card the board does not hold counts as unfinished). A rule that also
reads evidence is said to depend on it and not to fire. A card abandoned where
every rule needs an answer ends the Run without a next step, which reads Needs
you: the plan's wording, that the rule after the role still fires, is only the
common case, and the code decides.

A review step, a person role whose rule reads a review fact, is not answered
with a word: it records the attempt it answers for, which only the board's
picker does, so the Overview and the inspector send it there. Every other
answer, and every abandon, is the request the board's menu makes, argument for
argument; a person's note is the card's context package. An answer given in two
places is therefore one request, and the host refuses the second as already
answered. An approval answered from the Overview sends the decision the docked
card sends and shows the command and its working folder, or the other scope it
approves, beside its choices, so a yes is never given blind.

**The rule:** the window says what an answer or an abandon will do from the
Run's own Flow, read as the engine reads it, and it sends no request the board
does not.

---

## The host runs a declared check for an agent; an agent is never given the network

A Seat that only reads — a reviewer, a tester, an acceptance check — can ask
the host to run one of its flow's own declared checks through `run_check`, by
name, on the committed change its card was handed, and learn whether it
passed. Codex's sandbox refuses a child process a listening socket, so a test
that starts a real server failed in every Codex-seated review while passing on
the host's check, and reviewers could not tell a broken change from their own
sandbox. Turning on the sandbox's network access would let the child bind —
and would also open outbound network to everything the agent runs, which is a
far larger grant than "the suite may start its own server".

A host that runs commands on an agent's behalf is itself a way out of the
agent's sandbox, so the tool is held to what a review needs and no more. Only
a Seat whose grant cannot write may call it: a Seat that can write could put a
test in its tree that reads secrets or calls the network, have the host run
it, read what it printed, and repeat. The check never runs in anybody's
working tree: the host cuts a fresh detached checkout at the handed commit
(the card's seating's base, one of the commits it was handed, or its
checkout's committed `HEAD`), with hooks off, and removes it afterwards, on a
timeout or an abort too. Cutting the tree has its own three-minute limit,
separate from the thirty seconds for Git reads, and a pause or stop reaches
that write through the check's signal. A failed write removes and prunes its
partial checkout immediately; a timeout names the limit rather than showing
Git's progress. Retained Flow base-check snapshots use the same write limit
and cancellation — so a writer's uncommitted edits in a shared checkout
are never what runs. The agent names a declared check and never writes a
command. Only a check explicitly marked `onRequest: true` is offered; omission
or `false` leaves it off. Landing, publishing and deployment checks leave it
off and wait for the Flow's rules. It gets three runs a turn and ten a card,
one at a time, and none while the run is paused or not live.

The command receives `HARNESSDESK_FLOW_ADVISORY=1` for that request
and `0` for a Flow check card or its retry, so it can refuse an advisory run
before acting. The host derives the flag from the same card metadata that
marks the evidence; an inherited value cannot select the mode.

Its result is recorded on the card as advisory (`advisory: true`, `counted:
false`): the board shows it apart, and no rule's check guard reads it, for or
against. Otherwise a Seat could re-run a flaky suite until it passed, or
supersede a failing check card, and open a rule for a commit whose committed
code fails. What a rule needs is still decided by the flow's own check card. A
repository's own named checks file is not offered: each of those needs a
person's approval on this machine, which an agent cannot give.

Rule: when an agent's sandbox refuses what a declared check needs, the host
runs the check on the committed change, for a Seat that cannot write, as
advisory evidence; the sandbox is not widened.

## The host commits for an agent; an agent is never given `.git`

A Seat whose grant can commit (`edit` and above) commits its card's own work
through `commit_work`, which the host answers: it commits, in the Seat's
checkout, the paths dirty now that were not dirty when the card was claimed,
with the agent's message. A sandbox that keeps `.git` read-only — Codex's
workspace sandbox does — is left exactly as it is. Widening it to the git
directory would let the agent write `.git/config` and `.git/hooks`, and the
next git run outside the sandbox — the host's own, the person's, a
publishing Seat's — would run whatever it put there with that process's
access; in a lane the common directory is the main repository's own `.git`.
There is no narrower grant that still commits: the index, its lock, `HEAD`
and `config` all sit at the root of the git directory.

That commit runs git with `core.hooksPath=/dev/null`, `core.fsmonitor=false`,
`core.sshCommand=ssh` and signing off, with every filter driver the
configuration names switched off by name, with `GIT_CONFIG_NOSYSTEM=1` and
`GIT_CONFIG_GLOBAL=/dev/null`, and with none of the host's own `GIT_*`
variables. The agent supplies no flag, no `-c` and no path: the paths are
the ones git's own status names, passed as literal pathspecs through a file,
and the supplied message is written to a file and preserved, at most 8000
characters before the desk's attribution is added. Work a filter would touch — an LFS-tracked file, say — is refused
in one sentence and nothing is committed, because with every filter off it
would go into history raw. A submodule is never looked into: it is its own
repository. And the tool refuses while another open card whose Seat may
commit works in the same checkout, since "changed since my claim" would then
include that card's work too; isolating the role is the way through.

When a merge is in progress, Git requires a commit of the whole index rather
than a pathspec. `commit_work` concludes the resolved merge with both parents,
without staging any more work. It refuses before writing when any path still
has conflicts or a staged path was already dirty at the claim, naming those
files so the person's own edits cannot enter the merge. An untracked directory
at claim protects its descendants, and a rename's literal source is checked
against the saved display spelling, including quoted names and literal arrows.
The message, attribution, identity and hardened Git configuration are the same as for an
ordinary card commit. (#1351)

Git the host runs on its own in a checkout an agent can write — evidence
reads, status, cutting a lane, diffs — carries a narrower floor
(`git-hardening.ts`): no hook, no filesystem monitor, no external diff, the
default ssh, no signing, and no signature check when a history read prints a
commit (`log.showSignature` would start the repository's `gpg.program` for each
signed commit a `log` or `show` lists). Working-file reads use a private Git
directory with an immutable configuration snapshot. Included and global settings are
flattened into that snapshot; include paths and the repository's filter
definitions are omitted. Global and system includes are evaluated from the
repository's folder, so a conditional include for that repository applies;
an `onbranch` include selects using the repository's HEAD. Only those two scopes
contribute filter definitions, with other Git environment
configuration removed. The filters the person's own configuration defines are
the one thing added: they are read apart from repository configuration by the
`--system` and `--global` scopes alone (the system file only where `GIT_CONFIG_NOSYSTEM` would let git read it), and a file that is not
there is no definition. A repository that keeps its files behind Git LFS then
reads clean in status and can have a lane cut from it, because the program that
converts them is the person's own. A repository can neither add a driver to
that set nor change one in it, so a filter only the repository defines is never
run. A status read leaves `required` off for those filters, so a program that
has gone missing shows as a change instead of failing the read. The consuming
process cannot acquire another driver from live configuration.
Status disables Git's implicit submodule content reads and reads initialized
children through the same isolated runner, retaining their content, untracked,
and commit-change reporting. Parent diffs use short gitlink summaries rather
than starting child diff commands, and pass `--no-ext-diff --no-textconv`.
Automatic checkouts inspect the target tree's attributes in a private index
and refuse files whose filter the person has not defined, instead of writing
them without conversion; the filters they have defined convert the files with
their own program. Removing a lane still runs git with every filter off, so no
filter program is needed to remove one.
They register an empty checkout and check its attributes again before writing
files, because conditional configuration can differ in a linked worktree.
Verbs a person triggers — bringing a branch home, the git client's commit,
checkout and worktree verbs — run with the person's hooks, as their own git
would; a hook path a repository sets (husky's is a tracked folder) is one an
agent can edit, which is why nothing automatic runs hooks.

The author is the checkout's configured identity, read the way git resolves
it — `user.name` and `user.email` across system, global and repository
configuration — and handed to the commit as `GIT_AUTHOR_*` and
`GIT_COMMITTER_*`, because the commit itself runs with global configuration
off. A checkout with no configured identity is refused in one sentence; the
desk never makes one up.

The person owns both the author and committer identity. Only `commit_work`
adds `Co-authored-by: HarnessDesk Agent <agent@harnessdesk.app>` through
Git's `interpret-trailers --if-exists=addIfDifferent`, which owns placement,
trailer formatting and deduplication. A quoted line in the body or after
Git's divider or scissors cutoff does not count. Trailer processing reads
no repository configuration except the comment prefix: `core.commentChar`
and `core.commentString` are read with the person's system, global and
repository configuration, then passed explicitly to the isolated parser.
`trailer.*` settings can run commands, so the parser runs with
`--git-dir=/dev/null` and system and global configuration off. Git 2.32 or newer
is required; an older or unrecognized version is refused before staging.
A Seat never has to type it, and a person's hand commit is untouched. The
line is the Git plugin's Commit co-author setting, defaulting to the line
above; blank adds no desk line, and any other value must be one
`Co-authored-by: Name <email>` line. Settings refuses a malformed value, and
one that reaches the host anyway is never written: the default stands in,
because a typo should not silently take credit away when blank turns it off
on purpose. The agent's own native credit is added either way.
(#1277)

Rule: an agent's sandbox is never widened to a git directory; a commit it
needs is the host's, run hardened.

---

## Insight measures remain source-qualified

Historical usage is read from runtime-owned local records rather than quota
balances, current context occupancy, or a guessed allocation. The host keeps
opaque source identity and missing-field information through the wire, so an
explicit zero is distinct from an unavailable value. Reads do not refresh
evidence or mutate a wrapped receipt.

---

## One foundation and one public UI vocabulary

Every first-party surface is downstream of one design system. The editable
foundation lives in `packages/ui/src/design/foundation`; generic interactive
controls are Base UI-backed shadcn-style source in `design/ui`; HarnessDesk
compositions live in `design/patterns`; and specialized renderers cross only
the explicit contracts in `design/adapters`. Features import the public
`design/index.ts` vocabulary instead of reaching into those layers.

This replaces the former split between Kit, shadcn/Radix controls, and local
overlay implementations. The cost is intentional constraint: a feature that
needs a new generic state changes the canonical component or adds a named
pattern before it changes a screen. In return, one edit propagates to Settings,
conversation, rooms, tools, the live catalog, portals, editor and terminal
bridges, and the generated native About foundation.

The constraint is executable. `script/check-ui-system.mjs` reconciles every
tracked UI-producing file, rejects legacy or alternate headless imports, and
requires catalog coverage; `script/design-audit.mjs --strict` refuses every
style-system finding and any non-zero saved baseline.

**The rule:** product features compose the public design API; they do not own
generic controls, overlay behavior, or foundation values.

## Native Codex first, ACP for everything else

The native Codex adapter is the primary, deep path. ACP is a second adapter
behind the same `AgentRuntime` interface, and everything that is not Codex
arrives through it.

Codex's app-server carries things a generic protocol has nowhere to put:
account rate limits and credit balance, per-server MCP startup status, the
skills list, permission profiles, turn-level aggregated diffs, per-model
reasoning-effort options, and paginated access to transcripts that routinely
run past three hundred items. Routing those through a common protocol flattens
them away.

Two adapters is the cost, and it is paid once: `packages/adapter-codex` speaks
the app-server, `packages/adapter-acp` speaks ACP, and nothing above either of
them knows which is running.

**The rule:** a capability is not dropped because only one adapter can carry it.

## Cordis is the extension kernel, above the agent

Plugins run on `@deepseek-ai/cordis`, depended on rather than reimplemented,
and the kernel sits **above** `AgentRuntime` as a plane orthogonal to it —
never inside an agent.

That position is what makes the two planes independent: a plugin registered
once is usable by every agent, and an agent added once can use every plugin.
A kernel living inside one agent would tie every plugin to that agent's
lifecycle and give the others nothing.

**The rule:** a plugin never imports an adapter, and an adapter never imports
the kernel.

## Other models reach Codex through a gateway, never a fork

Where Codex has to talk to a model that is not OpenAI's, it goes through a
local translating gateway. HarnessDesk carries no long-lived fork of Codex.

*Long-lived* is the word that matters. Cutting a branch to confirm an upstream
bug, or to run a patch while a fix is in review, is ordinary engineering. What
is refused is a capability whose existence depends on a private fork somebody
has to keep rebasing — a cost paid every week, by whoever is holding it,
forever, and invisible in any single week.

**The rule:** if a feature needs a patched Codex to work, it is not a feature
yet.

## DeepSeek Harness joins over ACP, and its plugins stay in its own profile

DSH is an ACP agent, at the ACP level — not a native adapter — and its plugins
are surfaced rather than adopted.

The deeper seam is worse where it matters most here. HarnessDesk has a stop
button, and over DSH's SDK protocol stopping means killing the runtime, where
ACP has `session/cancel`. HarnessDesk has one approval surface across every
agent, and that protocol cannot ask a question at all, where ACP has
`session/request_permission`. And it makes no compatibility promise and
negotiates no version, where `adapter-codex` earns its depth against a
versioned contract with a drift check behind it.

Its plugins stay where they are because a DSH plugin is bound to *DSH's*
services, not to Cordis alone — running one here would mean reimplementing
DSH's session model. The seam that works is the one DSH itself uses: the
profile.

**The rule:** depth is worth having only against a contract that promises
something.

## DeepSeek runs on DSH's own ACP server, and its tools arrive with the session

A board call is attributed by a caller token the host mints for one session
and puts in the environment of the one tool bridge that session's agent
spawns. The token is the only thing that ties a call to a seat, and it is why
an agent in one conversation cannot finish another conversation's card. So
the tools have to arrive *with the session*: a tool server composed once into
an agent and shared by all its conversations carries no token, and every
board call through it is refused as unattributed. That refusal stays; the fix
is never to guess the caller.

DeepSeek used to reach the tools only that way, through a
`dsh-mcp-client` entry in its composition, because the ACP server we built for
it, `@harnessdesk/dsh-acp`, refused session tool servers, and DSH's own server
was then too thin to use. Both changed. DSH's own `dsh --profile acp` has taken
session `mcpServers` since 0.1.2-alpha.1, mounting each on that session's own
agent, and on 0.1.7 it is the server that works: it carries messages,
reasoning, tool calls, context usage and model and effort options, and is
versioned and tested with DSH itself. Our bridge reads DSH's internal event
stream, and on 0.1.7 that stream moved under it — no assistant text reached
the wire. What ours still adds (streaming, replay, plans, titles) is
presentation the desk can live without or derive: it keeps its own transcript,
and reads the plan from `todo_write`.

So DeepSeek is a template on DSH's own server. Our bridge took session tool
servers too from 0.6.0, for a desk pinned to an older DSH, and was otherwise
not where DeepSeek support grew.

Our bridge (`@harnessdesk/dsh-acp`) was removed from HarnessDesk's code,
references and docs on 2026-09-25, once every desk could reach DSH 0.1.7.

**The rule:** a seat's tools arrive with its session, or its board calls are
refused; they are never shared and never attributed by inference.

## Writing a file belongs to the editor plane

Three halves, and they are genuinely different:

1. **No write tool is projected to agents.** The `files` built-in is
   read-only, and that is an invariant with a test against it rather than a
   default nobody examined.
2. **Plugins write through `ctx.editor.applyEdits`** — gated by `editor` *and*
   `workspace.write`, confined to the open roots, and landing in a pane the
   person can see.
3. **Privilege cannot be laundered through a plugin.** A write reached by an
   *agent* calling a plugin is refused, whatever that plugin was granted.

Agents still edit files; they do it through their own tools, under their own
approval flow, which is the surface a person already watches.

*Open where this meets the vision:* "visible in a pane" assumes a pane, and a
person in front of it. Work that starts from a pull request or a schedule has
neither. The principle that survives is that a write is **attributable and
reviewable** — which is a stronger requirement than a visible pane, not a
weaker one — but what stands in for the pane when nobody is watching is not
designed yet.

**The rule:** every write is visible in a pane before it is on disk.

## One panel system, and a feature never knows where it is

*Scope: the desktop client.* This decision and the one after it are about how
a window is arranged. They are not control-plane decisions, and a web or
mobile surface is not bound by them — what those surfaces owe is the same
context, policy and history, not the same four edges.

Four areas — sidebar, main, right, bottom — and one vocabulary behind all of
them:

```
area    a place a panel can live: sidebar, main, right, bottom
view    a mounted feature, as data — the PaneView union
dock    a stack of views along an edge, one shown, with a size
zoom    one area given the room, at one of two scopes
```

The currency is `PaneView`, the union the split tree already stored, so a
feature is mounted into an area rather than built for one. Changes can be the
right panel's tab, the bottom panel's tab, or a docked section under the
session tree, and the component cannot tell which.

**The rule:** the controls belong to the panel, never to what is inside it.

## A plugin declares where its UI may dock

The plugin declares the set of areas its panel may live in, the person chooses
within that set, and the host enforces it:

```ts
ctx.ui.register({
  slot: 'sidebar.panel',
  mounts: ['right', 'bottom'],   // the first is where it opens
  label: 'Coverage',
  component: 'hd.panel',
})
```

A plugin that only makes sense in one place says so and gets one place. A
plugin that would work anywhere says that instead, and the person decides.
Neither can put itself somewhere the host did not agree to.

**The rule:** placement is negotiated at registration, never at draw time.

## A plugin's tool lives on its own screen

One plugin once put four panels in the sidebar: a chart, standings, what its
seats were thinking and a stop button. They pushed the project list off the
column, and the plugin already had a screen where all four belonged. Nothing
had told its author otherwise, because every example in the guide drew in the
sidebar.

| Place | What goes there | What does not |
|---|---|---|
| Sidebar | The app's row: its name, its state, a few words | Panels, video, tables, forms, buttons |
| The app's own screen | Everything the tool is for: board, controls, record | |
| Beside a conversation | What the plugin made or is doing for that conversation | What belongs to the whole app |
| The phone | A glance and a decision | The full tool |

The desk holds this, not the guide. A plugin with a screen contributes the same
panels as before, and the desk draws them beside a conversation that used one
of its tools or started one of its jobs. Its phone cards are unchanged, since a
phone card is one of those panels. A plugin without a screen keeps one row in
the sidebar, folded, however many panels it registers.

**The rule:** the sidebar says a plugin is there and whether it needs you. The
plugin's work is on its screen, or beside the conversation it was done for.

## A narrow window lays things over the conversation

*Scope: the desktop client's renderer, as a browser draws it.* The desktop
window cannot be narrower than 720px, and at its ordinary zoom every width it
can take keeps the four areas side by side. A browser goes below that — a
phone, a tab dragged thin — and so does the desktop app zoomed in, whose width
is counted in CSS pixels; and there the sidebar's 240px column left the
conversation 135px: a composer wrapping its placeholder a word to a line, a
title one pixel wide.

Below 720px the sidebar floats over the conversation instead, and a panel on
the right takes the conversation's width while it is open — a second half that
the entry below amends: the panel now covers the conversation only when fewer
than 400px would be left beside it. Three things were chosen rather than
defaulted:

- **The line is the desktop window's own minimum**, not a width picked for
  phones, so at its ordinary zoom no width the desktop app can take lays
  anything over anything. Zoomed in, it crosses the line like any narrow
  window, and that is right: everything on it is bigger too.
- **The floating sidebar is a state of its own**, beside the column's.
  Folding the column away on the way down and back on the way up would have
  been one flag, and it would have lost the person's choice both ways: a
  column put away in a wide window is still put away when the window is wide
  again, and a narrow window never opens the sidebar over the conversation
  because the column happened to be up when it narrowed.
- **Over the floating sidebar, one Escape closes one thing.** It hears the
  key on the window, after everything inside it, and stands aside for any
  handler that marks the key spent with `preventDefault` — a menu, a filter
  field, a rename, a window opened over it. What it covers — the workbench's
  content and the notices floating over it — is inert while it is open, so
  the covered pane's own keys, an approval's Escape among them, cannot answer
  for it. A toast is drawn above it and stays in reach, an error's as well
  as one that leaves on its own: it is so often the answer to something done
  in the sidebar. Settings and Usage hold the rule the same way, from the same
  stack: `lib/overlays.ts` answers Escape on the window, after every menu on the
  document, so a menu open inside either window takes the key and the window
  stays — and the window marks the key spent, so this sidebar stands aside when
  one is open over it.

**Today's numbers.** The figures above are the ones the entry was written
against. The line has since moved off the desktop window's minimum (still
720px, `minWidth` in `packages/desktop/electron/main.mjs`) to a fixed 1000px
(`FRAME.fold.sidebarFloats` in `packages/ui/src/design/frame.ts`), and the
sidebar is 256px wide by default, so the desktop app floats its sidebar below
1000px even at its ordinary zoom. The first bullet's reasoning no longer
holds; the other two, and the rule, do.

**The rule:** a window too narrow for a column covers the conversation rather
than squeezing it, and only when asked.

## The reading column is protected: the sidebar gives way first

*Scope: the same renderer; this amends the entry above.* A window wider than
720px could still squeeze the conversation: at 720px, a 240px sidebar and a
280px right panel left it 198px, two words a line. Measured beside two
reference apps, one keeps its sidebar and hides its side panel, the other puts
its sidebar away and keeps the pane — and neither protects the reading width.

So the window keeps a 400px reading column (`MIN_READING`), and things give way
in a fixed order:

- **The sidebar goes first.** It loses its column below 720px, as before, and
  also whenever its width, a drawn right panel and 400px do not fit. It then
  takes exactly the floating form the entry above describes — the same state,
  the same Escape, the same way back — so there is one narrow sidebar, not two.
  The sidebar's own width counts even while its column is put away, so the
  line does not move when it is toggled.
- **The panel goes second.** It covers the conversation only once fewer than
  400px would be left beside it, no longer merely because the window is under
  720px: at 700px a 280px panel and a 419px conversation stand side by side.
- **A seam cannot undo it.** While two columns stand, the right seam stops
  where the conversation would drop under 400px.

Every predicate reads committed sizes, never a drag in progress, so a line is
not crossed under the pointer. The 1px divider between two columns is counted
as well: with the arithmetic done on sizes alone, the live window measured the
conversation at 398px, never the 400 it promised. So a 240px sidebar and a
280px panel keep their column from 922px; at 900px the sidebar floats and the
conversation keeps 619px beside the panel; from 680px down the panel covers it.

**Today's numbers.** The arithmetic above is the measurement this entry was
written against. `packages/ui/src/design/frame.ts` now holds the figures: the
sidebar is 256px, the right panel starts at 400px with a 320px minimum, and the reading column's
floor is 480px (`FRAME.main.min`, still exported as `MIN_READING`). Both lines
are one fixed width, 1000px (`FRAME.fold.sidebarFloats` and
`FRAME.fold.panelFloats`), rather than a sum of the drawn widths: below it the
sidebar floats and a drawn panel covers the conversation; above it the panel
is clamped so the conversation keeps 480px, yielding only as far as the
panel's 320px minimum needs. The 1px seam is still counted. The order of the
rule holds: the panel narrows before the work does.

**The rule:** navigation gives way before the thing being consulted, and the
thing being consulted before the work; the work never stands beside anything
narrower than its reading floor (now 480px).

## Capabilities are negotiated, not normalised

`RuntimeCapabilities` is a flat set of declarations an adapter makes about
itself — resume, fork, steer, interrupt, reasoning, metered, skills, hooks and
the rest; `packages/protocol` holds the current list. The desk reads them and
draws accordingly: a control for something a runtime cannot do is not
rendered, and one for something it can is.

The interface is the **union** of what the agents offer, presented per agent —
never the intersection presented once. The intersection is how a multi-agent
client becomes a lowest-common-denominator chat window, with every agent
reduced to the weakest in the set and each new agent making the product
smaller.

A capability may have exactly one implementor and that is fine. It does not
have to be general to be real.

**The rule:** gate on `runtime.capabilities`, never on `runtime.id`.

## The row is the fallback; the machine decides which copy runs

An `agents.json` row names a command, and that command is what runs when
nothing better is found. Before every start the host looks for every copy of
the agent on the machine, asks each for its version, and runs the newest one
that is new enough — or the one the person pinned.

A download the desk made is a copy like any other, ranked by version, and the
only copy the desk will update itself. The app's PATH is the terminal's PATH:
the login shell is asked once at start, and the well-known install folders that
exist are appended.

*Open where this meets the vision:* "the machine" is unambiguous while there is
one. Once work can run somewhere else, resolution has to happen where the agent
will actually run rather than where the window is — and a pin made on a laptop
means nothing to a runner that has never seen that laptop's disk. The rule
below still holds; *which* machine answers it does not have an answer yet.

**The rule:** the row is a fallback, not an instruction.

## "Not installed" is said of a machine with no copy, and of nothing else

Finding Codex means asking each copy for its version. A copy that was there and
did not answer used to count as no copy at all, so a machine that was busy, a
launcher that could not find its `node`, a spawn refused under load — states
that pass — read as "Codex is not installed", with an install hint for a program
the person had installed. And nothing looked again: the runtime stayed failed
until the app restarted.

So the two are told apart, and the second is told apart again. No copy anywhere
is `notInstalled`. A copy that is there and would not answer is `unreadable`
when a later ask could differ — it timed out, was ended by a signal, exited
non-zero (a launcher whose `node` is in a folder the PATH it was run with does
not name exits 127), the machine refused the spawn for want of a resource,
or it exited successfully with empty output. Elapsed probe time is checked
even on a successful exit, since a delayed callback can arrive after its
deadline without a timeout error. It is `spawnFailed` when it could not:
it answered with text that is not a version, it is not
executable, it is not Codex. Either names the copy and what it did.

**Discovery asks once, and the desk never waits on a second ask.** The window
opens after the runtimes are started, so a retry inside the start is a blank
screen for as long as it lasts, on every launch, for a machine that is genuinely
broken. Asking again is the host's, in the background: when the PATH the login
shell builds lands and changes anything, the runtimes that read `notInstalled`
or `unreadable` are asked once more (`Host.retryProgramLookup`, the look
`installs/shell-path.ts` always said would happen); and an `unreadable` runtime
is asked again on a short schedule from the moment the desk starts
(`retryDelaysMs`), which a quit ends. Each runtime is judged after its own start
only, up to the deadline every start has, because one agent that never answers
`initialize` must not turn the look off for the others. A missing program is not
on the schedule: what it waits for is a PATH, or a person.

**A person coming back is the sign that something was installed.** The page that
says "not installed" gives a command and sends the person to a terminal. In a
walk of 0.8.0-beta.4 a Codex installed that way was still "not installed" half a
minute after the return, until its page in Settings was opened. Nothing on the
machine says that an install is done, but coming back to the window does. So each
return reads the PATH again (an installer may have written a new folder into the
shell's files) and asks again the runtimes that read `notInstalled`, `unreadable`
or `versionTooOld`, which are what a terminal can fix (`runtime/lookAgain`). It
looks before it asks (`canRunProgram`): a program that is still missing shows
nothing, so its row does not flicker each time the window comes forward. The two
pages that list what is installed, the welcome and Settings › Runtimes › Add a
runtime, read their list again on the same return. The welcome also looks every
ten seconds while it is in front and a program is missing, since a person who uses
the desk's own terminal never leaves the window. A runtime that failed for a
reason of its own is not asked: coming back changes nothing about it.

*Open:* the install lookup that picks which copy of an ACP agent runs
(`installs/locate.ts`) has the same shape — an unreadable copy is never chosen,
so the agent reads "not installed" — and has only the second half of this, the
re-ask on a PATH change.

**The rule:** "not installed" is said of a machine with no copy of the program.
A copy that exists is never called missing, and the window never waits on the
asking again.

## Independent development sessions own their checkout and browser — 2026-10-19

The owner's independent bug-fix conversations shared the open folder and its
branch, so all three published to the same PR. A project draft now defaults to
a new managed worktree on its own branch, allocated only on first send. It starts
from the known remote default, then local main or master, with HEAD as the local
repository fallback. An explicit Local or existing-worktree choice still uses
that checkout. Opening a linked worktree or repository subfolder is itself a
place choice, so ordinary drafts keep that code and subfolder scope instead of
cutting from the default branch. A failed runtime start keeps its allocated checkout for retry.
Existing conversations are never relocated automatically: already mixed changes
cannot be safely attributed by moving folders.

PR updates must match the calling checkout's branch. Browser isolation follows
the runtime/session identity even when the person explicitly shares a checkout;
tabs, cookies and storage belong to that conversation. Team sidebar actions use
the same eligibility rules and dialogs as the Team header.

## A pull request is published through the desk, and the desk signs it

A vendor's own client signs the pull requests its agent opens — "Generated
with Claude Code" — and the signature is what tells a reviewer which tool,
on which model, wrote what they are reading. An agent driven from this desk
signed as nothing, or as the client it was not running in.

The first answer was to *tell* the agent: an instruction in the person's own
message, once per conversation, asking it to end any pull request with the
line. It was wrong as product design. The sentence was in the conversation
as a block the person never wrote and had to read past; it relied on the
agent obeying; and it named what it could see — "Gemini CLI Auto" is not a
model. Nobody's client works that way. Claude Code signs a pull request
because *Claude Code opens it*.

So the desk opens it. The Git plugin's `pr_create`, `pr_update` and
`pr_review` tools reach GitHub with the person's own `gh`, exactly as the
agent's shell would, and add the two things a shell cannot: the signature,
rendered for the seat that made the call, and the record of the publication
in the transcript, drawn as the object it is. The seat — agent, model,
effort, in the agent's own labels, with the agent's automatic choice counted
as no model — is a fact about the conversation, and the host is the one party
that knows it; a plugin reads it through `ctx.forge`, which stamps who asked
and refuses a call that rides no live invocation, as the team plane does.
The signature is a template in the Git plugin's settings, with placeholders
for the seat and its parts and a default of “🤖 Generated with
[HarnessDesk](https://harnessdesk.app) ({seat})”; a person who wants a
different line writes it there, and a blank line signs nothing. The agent is
told one sentence, through its own instruction layer — Codex's developer
instructions, a bridge's system-prompt append, the MCP server's
`instructions` — never through the conversation, and the sentence names the
tools rather than the line.

*Not done here originally:* native-command steering and host-owned write
execution. The reach described above was the plugin's shell; that part is
superseded by [Every git write goes through one gateway, and the host holds
the credential](#every-git-write-goes-through-one-gateway-and-the-host-holds-the-credential).
Seat signatures and transcript publications remain the plugin's presentation
contract.

## Agent publications name the writer and the role

A signed review beside an unsigned fixer's reply made the reply read as the
person's own words. Descriptions had the opposite problem: re-signing an edit
with only the last seat erased the writer. Both lost who did which work.

The Git plugin now signs agent descriptions, reviews and comments as one
capability, with three editable templates and a blank value disabling each
kind. Roles come from the stored Seat, Team names from its board and review
rounds from the run. No Team means no invented role. Writer, Reviewer and
Fixer are capitalised. Other role ids use ASCII letters, digits and hyphens; other
characters become `-`. They are bounded to 32 characters, with `role` used when
nothing usable remains.

A description keeps the latest seat for each role and agent pair, up to eight
pairs, in its hidden signature marker. Adding a ninth drops the earliest-added pair,
even if it was updated later.
Its visible line is rendered under the current template, so a person's edits
to that line or a new template cannot erase the earlier credits. Legacy
signatures are upgraded when edited. A review or comment keeps the role and
seat that made that publication.

Card commits keep the desk co-author, which gives GitHub its desk icon, and
add the native commit credit supplied by the running adapter through its
presentation. Credits come from local observations or cited sources; an unknown address is null,
never guessed by the host. On this Mac, Claude Code 2.1.285 contained
`Co-Authored-By: ${Jqn(e)} <noreply@anthropic.com>`, and codex-cli 0.160.0
contained `Co-authored-by: Codex <noreply@openai.com>`. Cursor Agent
2026.10.01-e373342 is cited, not observed: its installed bundle and executable
did not contain a matching credit string. The Codex attribution is also cited
in the [upstream commit implementation](https://github.com/openai/codex/pull/11617);
the agent addresses are listed in [AgentPack's measurements of native commit identities](https://arxiv.org/html/2509.21891v1#S3).
The person's own configured identity remains the author. A person's own text
carries no signature: its absence means a person, rather than an agent whose
role the reader must guess.

**The rule:** the desk signs agent text at publication, and preserves the latest
seat for each role and agent pair, up to eight pairs, across description edits.

## Where a conversation runs is chosen on the draft, and made on send

A new conversation's place — the open folder, a worktree the project already
has, or a new one — is a control in the composer, shown only while the
conversation is a draft. The choice is held on the draft (`draftPlace`), and a
new worktree is cut by the host when the first message goes, not when it is
chosen.

The alternative was the one the app had: a worktree made the moment its button
was pressed, with a conversation started in it. That cannot be previewed,
cancelled or shown — there is nothing to show until it exists, and once it
exists, abandoning it leaves a branch and a folder behind. Holding the choice
costs one field on the draft and one branch in `newSession`. Once a
conversation exists the choice is a fact, the header's git control states it,
and the composer control is gone, so the two never say the same thing.

The way back is a checkout, not a merge. `worktree/bringHome` checks the
worktree's branch out in the main checkout and removes the worktree. Git will
not check out a branch two trees hold, so the order is forced: uncommitted work
is refused rather than discarded, and a checkout git refuses puts the worktree
back from its branch — naming what git ignores there, which `git status` never
counted and the removal took — or, when git will not allow even that, says the
folder is gone rather than claiming it stayed. Only worktrees HarnessDesk made,
of a repository opened here, are moved, as only they are removed. A
conversation cannot change folders, so the one that lived there is carried to
the main checkout by a hand-off. A send whose agent fails to start keeps the
worktree it cut, and the draft then points at it, so a retry does not cut a
second; a draft abandoned after that leaves the worktree, listed with the others.

**The rule:** nothing is made on disk for a conversation that has not been
sent, and nothing git tracks is discarded to bring work home — what it ignores
goes with the folder, and the dialog says so first.

## A Codex profile is a bounded new-session input, not another configuration

Codex's app-server cannot take the CLI's profile flag, but each thread verb can
take configuration overrides. HarnessDesk therefore declares the available
profile names as one ordinary new-session option. With **None** selected it
sends nothing new. With a profile selected, the adapter reads that file when
the conversation starts and carries only its root `model`,
`model_context_window`, and `model_auto_compact_token_limit` values.

The file is input, never a program: its name, byte count, UTF-8, strings and
integers are bounded; commands, instructions, MCP tables and every other key
remain inert. A malformed profile stays in the list with its refusal instead
of disappearing. This is deliberately narrower than asking Codex to load the
whole profile, which would execute capabilities the person did not choose on
this surface.

The values sent are not facts about the resulting conversation. The live
model comes from the thread response, and the context bar remains empty until
Codex reports its context window in usage. A profile can ask; only Codex can
say what landed.

**The rule:** profiles may contribute bounded start parameters; session state
comes back from the agent.

## Provenance preserves a defensible association

A commit's author, message and trailers do not authenticate the Seat that made its changes. HarnessDesk associates only the patches explained by locally observed diff facts and the original Seat record. Stable and verbatim fingerprints must agree; surviving file changes can retain partial attribution through an amend. A squash compares its net change with bounded observed ranges and keeps every defensible contributor. Competing explanations, overlapping contributions that cannot be separated and unavailable source objects remain unattributed.

Passive capture cannot recover a ref move whose reflog and objects Git no longer retains. The desk reads available transitions, preserves known gaps and says when capture is degraded or stopped. It installs no hooks, changes no Git configuration and never delays a turn to observe it.

**The rule:** ambiguity remains visible; a rewritten association never refreshes the original checks, reviews or evidence.

## Provenance capture does bounded work and leaves nothing behind

Capture runs for as long as the desk does. A history of N commits offers about 63 ranges to each (every first-parent suffix of up to 64 commits), and reading one costs Git processes, so a pass that read them again on every wake kept one desk's host busy for hours over a repository that had not changed: a range it could not read, or a history longer than 64 commits, was enough to keep the pass from ever being skipped. A pass now does a bounded amount of work, and only when something it reads has changed: a commit or ref move, a fact, a Seat. A range that could not be read (an object pruned, or never fetched) waits for such a change; it never starts a pass by itself and never takes the place of a range not yet tried.

What the reader keeps is what Git can never contradict. An object id names its content, so what Git said about one stays true; but an object that is missing now can be fetched later, so a miss is never remembered. Speed does not buy back a check: the metadata, pointer and object-format checks run before any kept answer is served, once for a batch of reads rather than once per read, and a check that fails empties everything kept.

Capture's record of where it is, the checkpoint, says what is new or says nothing. Every scan used to append a whole checkpoint, however little it had found, and every health update read every checkpoint ever written, so a desk that stayed up grew larger and slower with each scan, idle or not (a checkpoint over a history of a few hundred commits runs to hundreds of kilobytes). A scan that finds nothing new now writes nothing, though it still moves its own clock, and the checkpoint in force is read without reading those it superseded.

The private view capture reads through is a folder in the state directory. Whoever makes one removes it on every path they control (the reader closing, an admission abandoned half way, the process exiting), and at startup the views no live handle owns are swept, which is all that can be done about a process that was killed. A view's name carries its process id, so one desk never sweeps a view another running process is using.

**The rule:** capture does bounded work, and none when nothing it reads has changed; it keeps only what Git cannot contradict and writes only what is new; and a view it makes is removed by whoever made it, or by the next start.

## Provenance journals recover within a bounded storage budget

Provenance replay and appends have a 64 MiB journal budget. Line-bounded
streaming still retained every decoded historical observation: a multi-gigabyte
journal could exhaust the desktop heap during checksum or serialization.
Before decoding an oversized journal, a bounded streaming pass validates its
records and removes only superseded checkpoint cursors into a temporary file.
Replacement happens only after complete validation and only if the retained
history fits the budget. Historical observations are never pruned. Append-time
compaction makes room only when the incoming record or complete checkpoint
would exceed the budget and obsolete cursors can free enough space. The complete
checkpoint is sized before any part is written, so compaction never renumbers
part IDs in flight. Near-limit appends that still fit do no forced compaction.
External file growth is not overwritten by compaction of an older in-memory view.
A changed file has a separate refusal and reload guidance; it is never described
as a size limit or exported as a size-refused project. Damage and filesystem
failures keep their storage failure semantics. Parsing and replacement each use
one shared path, including the source identity check immediately before rename.

If retained observations still exceed the budget, capture stops for that project
and its original history stays in place. Capture can be turned off; Retry tries
recovery again. Backup reports size-refused projects in `omittedProjects` while
including healthy projects; restore counts refused entries without spending
the admission budget available to the remaining projects. A limit or changed-file
refusal during an append skips the rest of that project immediately, avoiding
repeated compaction attempts while other projects wait. Export tracks exact
serialized bytes incrementally, including omission metadata and JSON framing. This is a per-journal input bound, not an aggregate heap
guarantee or a history retention policy.

## Passive provenance starts at the project and Seat window

Capture walks back to the earlier of the project's first capture opening and
its earliest local Seat opening, minus one day for clock skew. The opening and
floor survive in the checkpoint. Older desks recover the opening from their
oldest local commit observation; restored records never widen the local window.
Reaching the floor finishes ancestry work, including a History request for an
older commit: it remains unobserved rather than pending forever. Terminal range
limits describe bounds already reached, not work still pending. Existing
observations, decisions and backup history are retained.

This is a bound on passive discovery, not an ownership test. `model.seed` binds
a diff's observation time to the Seat's lifetime, and `model.reconcile` compares
exact fingerprints; neither treats a Git author or commit clock as evidence.
Commit clocks can be backdated. An admitted local diff fact therefore still
supplies its source fingerprint even when its endpoints predate the passive
window, preserving its explanation of a later rewrite. Missing commit clocks
are handled conservatively rather than used to discard an observation.

Reconciliation indexes patches and range dependencies, and capture work yields
every 100 items or 20 ms. A journal retains every historical observation and
only the latest complete checkpoint. Streaming an older journal discards
superseded checkpoint bytes from memory, then writes the retained records to a
synced temporary file and atomically replaces the original. A failed replacement
leaves the original readable; checkpoint writes and replacements share a queue
so a manifest never points at parts renumbered while it was being written.

An earlier local Seat widens the saved window and restarts discovery from the
unchanged tips. Capture reads the frontier's commit clocks in bounded batches
before spending its observation budget, discarding every entry below the floor
in the same scan. Frontier-only discards write no checkpoint: replaying that
disposable work after a restart is safe and avoids rewriting a large journal's
range index while no new observation is made. Completed range keys remain in
the checkpoint because reconciliation uses them to avoid repeating Git work;
the journal and backup formats keep their existing contracts.

An in-window scan walks up to 200 commits or five seconds of elapsed Git and
storage work, yielding every 100 items or 20 ms within that batch. It writes one
checkpoint after the batch and immediately continues unfinished work. The scan's
elapsed budget includes asynchronous I/O, so it is separate from the synchronous
slice budget that keeps the host responsive. Walking an already journalled
commit or peeling a tag does not move the capture clock. Frontier-only replay
writes no checkpoint: the saved frontier and durable parent edges can repeat
that work after a restart without losing an observation.

A peeled tag target follows the same walk bookkeeping as a branch tip: its
observation alone does not mean its ancestry was visited under the current
floor. Widening the window therefore revisits tag-only ancestry too, including
when a legacy checkpoint first acquires a floor.

A failed object-clock batch falls back to individual reads. An already
journalled commit whose object cannot be read still supplies its durable parent
edges; an unavailable clock never proves that it is outside the window. Object
failures remain visible as a history gap. Admission and storage failures still
refuse progress, and an unreadable commit without durable edges ends the scan
with that gap rather than starting a retry loop.

## A Goal is finite; Seats and receipts are the authority

Rooms accumulated three competing truths: a member array, the conversations
the host happened to hold, and Seat evidence. Goals keep the useful surface —
board, channel and roster — but make the durable records authoritative. An open,
non-restored Seat establishes membership. Assignment and Release are serialized
host transactions; the renderer refreshes the resulting Goal instead of
splicing a member into local state.

Isolated Goal work receives a durable lane: retained checkout and disjoint port
block. Each conversation has its own browser partition, whose persistence follows
the browser setting. The host injects
the lane environment into each agent invocation that can take it per session.
A lane depends on its checkout, never on a variable in the agent's process: the
cwd is the confinement; browser identity follows the conversation, while the
ports are a reservation the standing order states either way. So a runtime that
cannot take the variables is seated in its lane all the same, and told the
values; refusing it refused every isolated Seat on any ACP agent but the desk's own bridges. A round's
cards still start together — every Seat is durable before any is handed its
card — so a Seat that will not open stalls its round, and the stall names the
siblings it held back and the way on. Wrapping takes a reviewed
snapshot and journals the receipt before cross-store settlement, so replay is
idempotent and later mutation is refused. Backup restore deliberately removes
execution authority: journals are cleared and lanes are released archives.

**The rule:** active work is derived from open Seats; finished or restored work
is read-only history.

## A cloned tree is hostile; the person's own processes are not

A project's `.harnessdesk` arrives with a clone, so its flows, Agent folders,
planted links, hard links, odd names, oversized files and malformed YAML are
the repository's, not the person's. That static tree is the threat. Another
process running as the same person, swapping folders between two calls, is
not: it can already write anything the person can, and Node's path-only fs
API cannot close that race anyway, so the code does not pretend to.

Every read and write the flow catalogue, the flow update, its journal and the
Agent files it creates make goes through one module, `confined-tree.ts`. It
resolves the root once and pins its identity, so an update previewed against
one folder is refused against a folder that replaced it. On macOS, every open
below the root uses `O_NOFOLLOW_ANY`, which refuses a link at any component.
On Linux, every open walks each component with `lstat`, refusing links and
non-directory ancestors, then uses `O_NOFOLLOW` for the final name. An exclusive
create may have a missing final name; its ancestors still have to pass the
same checks. Both paths enforce the static-tree threat model above, without
claiming to prevent a same-user process swapping paths. Other platforms refuse
writes. A file is replaced by writing a synced sibling,
checking that the target still holds the previewed bytes (or already holds
the new ones), renaming the sibling over it and syncing the folder. It is
never truncated in place, a person's edit since the preview is kept, and a
crash leaves the old bytes or the new ones, which the update journal, written
the same way, can replay.

**The rule:** no fs call on a project path bypasses the confined tree, and no
write there happens without checking every component for links, with the
macOS kernel flag or the Linux component walk.

Agent-folder copy, export, Save and restore have a narrower content-open
boundary in `agent-file-open.ts`: macOS uses `O_NOFOLLOW_ANY`; Linux holds a
directory descriptor and opens each next name through `/proc/self/fd` with
`O_NOFOLLOW`. A linked ancestor is refused before it is opened, and replacing
an already-open directory's name cannot redirect a later content read or
write. Every directory descriptor is closed before the content handle is
returned or an error escapes. Linux without procfs, and other platforms,
refuse these opens rather than falling back to path-only checks. Directory
creation, publication and cleanup still use paths and identity checks; this
does not turn the whole operation into a descriptor-relative transaction.

## Local workspace content uses no-follow opens on macOS and Linux

The host's `LocalFiles` reader and writer use the same content-open traversal
as Agent sources: macOS refuses links in any component, and Linux opens each
component through a held directory descriptor. Local workspace reads, saves
and editor writes deliberately require macOS or Linux until another platform
has an equivalent traversal. A canonical-root check still precedes each open.
Runtime-provided file services keep their own platform support behind that
same canonical-root check.

Linux's directory opens use `O_RDONLY | O_DIRECTORY`, so every ancestor must
be readable as well as searchable. A search-only ancestor is deliberately
refused even when an ordinary path open could reach the file. The workspace
refusal names this requirement; a platform refusal names workspace reads and
saves and the supported systems.

The host's per-file turn fallback has the same platform limit for creating
and removing files, including rollback. Its refusal names workspace file
changes. Aggregated patches and individual update hunks still go through Git.

## Local workspace reads and saves require one filesystem link

Local workspace reads, previews and saves require a regular file with exactly
one filesystem link, checked on the opened descriptor. A second name can make
a file outside the admitted roots look like one inside them, even when its
canonical path passes the root check. Reads and previews refuse it with a
message explaining that the file has more than one name on disk.

A save checks the opened descriptor before truncating it, and its refusal says
why: changing the contents would change every name sharing them, including any
outside the admitted roots. A separate copy with one filesystem link can be
opened and edited here. Symbolic paths whose canonical target stays inside an
admitted root keep their existing behavior.

## Path confinement walks a link's target the way the kernel does

A path is admitted when its spelling and its canonical target are both inside
an admitted root. The canonical target of a name that is not there yet is its
deepest existing ancestor with the missing names appended, and a link that
leads nowhere yet still names a destination: that destination is part of the
answer. It is found by walking the link's target one name at a time, from the
link's real parent (from the root of the filesystem for an absolute target).
A `..` takes the parent of the real folder reached so far, a name that exists
becomes its real path, and a link met on the way is followed in turn.

Reading the target as text is wrong exactly when a `..` follows a link:
`sub/../x` is a sibling of `sub` as text, but for the kernel it is a file
beside the folder `sub` leads to, which can be outside the project that holds
both links and is where a runtime's own writer creates the file. A `..` after
a name that does not exist has no folder to go up from, so the walk refuses it
rather than guessing.

## Confinement asks the disk off the host's thread, under a deadline

Every file request is confined: the renderer reads, stats, saves and lists by
path, and polls `workspace/stat` every few seconds for each open editor tab.
Confinement looks at the disk — where the path really leads, and which of the
roster's folders are linked into this machine's Agents root — and it did so
with synchronous calls on the host's own thread. A single link onto a volume
that had stopped answering then stopped every wire method and every session's
stream behind it, for as long as the volume stayed silent.

So the walk uses `fs/promises`, where a silent volume holds workers of the
thread pool and not the host's own thread. The spelling is judged first and
costs nothing: a path outside every root's spelling is refused without the disk
being asked. Only then are the target and the roots that spell it resolved,
together, and only for `CONFINE_DEADLINE_MS`. When that is up the request is
refused with the volume named as the reason — a late answer never admits a
path — and the walk is told to stop: a call already asked cannot be taken back,
but no next one is started.

That call keeps its worker until the volume answers, and the pool is four
threads for every file, folder and lookup on any volume. An editor polling a
silent volume every few seconds would leave another call behind each time, and
four of them leave nothing for the rest of the host. So a root whose request
gave up is held: a request that names it is refused at once with the same
answer (`unreadable`, for `workspace/readFile`), and the disk is not asked,
until every call left behind has come back, answered or failed. It is held by
the most specific named root containing the target, so a stall below a nested
root refuses its paths while paths elsewhere in the outer root remain usable. And a volume cannot be told from a slow one
before the deadline, so the requests that arrived within a deadline of the first
were asked all the same.

The roster's own folders (`AgentFileRoots`) are the other disk read a file
request made. They are listed off the thread, kept for a few seconds, shared by
requests that arrive together, and dropped the moment the host says
`agent/changed` for this machine's roots. A request waits for a listing no
longer than two seconds in all, and a listing already late is not waited for
again; it is answered with the last listing, or with the root alone. A folder
not yet seen is not admitted, which is the safe way for a slow disk to be
wrong. What it costs: an Agent folder linked in by hand is readable by path
once the roster watch has noticed (a moment), or when the listing is five
seconds old, where it used to be at once.

## A path the disk will not resolve is a file's state, not a refusal

Looking at the disk can fail without deciding anything: a link that loops, a
folder nobody may search, a volume that did not answer in time. None of those
is "outside every open workspace", and none should read as it. They are raised
as `PathUnresolvableError`, which keeps the errno the disk gave and its reason.

`workspace/readFile` answers a file in its own terms — gone, or there but not
readable — and did so before confinement looked at the disk, so it answers this
error the same way: `missing` for a name the kernel would call absent (a `..`
below a name that is not there), `unreadable` with the reason for the rest.
Every other method passes the error on as the plain error it is. A path that is
simply outside every workspace stays a refusal, and a name that is merely not
there yet is still admitted.

## An evidence guard judges revisions, found by card and revision, never by round

A finished round's rule asks whether some work is good enough to move on,
and the facts that answer are filed all over the run: a check on the check's
own card, a judge's review on the judge's card, an observed diff or pull
request on the writer's card with no round at all. The first version asked
for a fact on the *subject's own card, in the finished round* — a join no
fact the desk records ever satisfied, so every guarded rule waited forever,
and a judge sitting in a clean Goal checkout was even taken for the thing
being judged.

So a guard judges *subjects*, and a subject is a revision: the head, read
now, of the nearest cards back along `dependsOn` whose grant lets them change
files and whose Agent does not produce reviews. A judge or reviewer is never
a subject, whatever its grant; a check or a
person round is walked through. The facts that may speak for a subject are
those filed on any card that walk crossed — which is what scopes a fact to
this run — at the subject's own revision, fresh, and observed here. The last
observation of each question decides. Review guards are judged first and may
single out one candidate every required reviewer (the finished round's own
Seats) chose; every other guard is then judged at that revision. A writer
whose checkout is dirty is kept as unsettled and waits, rather than being
dropped from "every subject". The same walk, started from a card's own
`dependsOn`, gives a check its fan-out width and a reviewer its candidates.
Every durable append to the evidence store wakes waiting guards; a message
never does.

**The rule:** a fact counts for a rule by the card it is filed on and the
revision it names, never by the round number it carries, and never for a
checkout that could not have changed.

---

## A trigger's vocabulary is closed, and arming binds the whole file

A project's `.harnessdesk` folder can declare that a pull request, an issue
or a schedule opens work — but it declares from a fixed, finite vocabulary,
never an expression, a template or a name that reaches a command, an
environment variable or a ceiling. The alternative — letting a declaration
name anything a flow already could — would make a cloned repository able to
choose what runs on someone else's machine the moment they armed it, which is
exactly the trust boundary a clone does not cross for any other file today.

Arming does not consent to "this trigger" as a name; it consents to the exact
bytes of the file, the exact resolved flow, every Seat and command that flow
would open, and the forge account and repository bound at that moment. A
comment-only edit to the file, a Seat's ceiling changing, or the bound
account signing out all invalidate the arm before the next firing, and
re-arming shows a fresh preview rather than assuming the old one still holds.
Money follows the same discipline in the other direction: a budget is an
observed stop threshold the desk watches spend against, never a pre-charge or
an invoice, because no vendor here exposes a real one — a turn already in
flight can still spend past the limit before its meter reports and the stop
takes effect, and arming and Settings both say so rather than promising a
number this design cannot back.

**The rule:** nothing a trigger declares can become a command, a path, an
environment key or a ceiling, and no dependency an arm was shown — file
bytes, flow, Seats, commands, account — may change without invalidating it.

## An arm binds what runs, not whether it can run now; a pause holds, a budget stops

An arm is consent to content: the file, the flow, each Agent, each command,
the seats each role would try and the ceiling it needs, and the forge
account and repository. It is not a promise that a seat can be taken this
minute. The first cut bound the seat plan's outcome — which candidate won
and whether it held its ceiling — so a runtime that was down for a minute,
or a sign-in that blinked, turned every firing in that minute into "changed
since armed" and consumed it for good. Availability is now read again at
dispatch (the firing waits, named, until a seat can be taken), and a read
that cannot be made while answering a fact is no answer at all: the fact is
kept and offered again.

The same split decides pause and the daily cap. A pause, or a cap lowered
below what is already committed, is a gate that lifts on its own, so it
holds work — turns and checks interrupted, nothing recorded — and lifting it
continues that work. A reached budget is not a gate: it is recorded, and a
run it stops lets go of and interrupts every Seat, so nothing started under
it keeps spending unmetered. The arming preview seats roles under the
unattended policy for the same reason the binding excludes availability:
consent has to describe what will actually run.

**The rule:** bind content, recheck the world at dispatch; hold for what
lifts on its own, stop for what does not.

## Whose comment fires a trigger is the project's to say, and never the desk's own

A trigger that reads issue comments started work for anyone who could
comment, which on a public repository is anyone. The owner's decision
(2026-09-24) is a closed, bounded `from:` — `me` by default, the account the
arm is bound to; `collaborators`, anyone the forge says can write to the
repository; or `anyone`, which the arming review warns about in plain words
— because it is a product setting every user needs, not a constant. Authors
are compared by the forge's numeric account id, digested the same way the
arm binds the signed-in account; a login or a display name is never trusted,
and an author or a permission that cannot be read never fires. The desk
posts to the forge as that same account, so a comment it posted itself would
pass `me` and fire again, a loop: everything the desk posts — a tool's
comment, review or description, and every finding publication — opens with a
marker line of the desk's own, any comment whose first line is exactly such a
marker (the reconciliation rule, never a looser match) is skipped in every
mode, and the id of every comment the desk posts is remembered across a
restart, so a comment whose marker was edited away is still the desk's.

## A PR review binds the destination as well as the head

A reviewer receives the exact PR head and current destination ref and tip.
An automatic merge needs that same host-observed tuple in its review evidence;
older unbound reviews remain readable but cannot authorize it. The serialized
gateway checks the tuple again before submission, while retaining the existing
head and CI checks. GitHub does not offer this path an atomic base-tip lease,
so a destination can still move after the last read. A queued or uncertain
merge is kept unresolved rather than silently submitted again. An open,
unqueued snapshot cannot prove that an earlier request will not still complete;
without a merged observation, a person may need to inspect or complete it
outside the app.
The current CLI process boundary cannot reliably distinguish a definite server
rejection from a lost response. Even a CLI-reported rejection can therefore
remain unresolved and require that outside inspection or completion.
The host serializes its own gateway's attempts; another host or external client
can race it, so neither the journal nor a read-back is an exactly-once lease.
A later direct person turn may request manual approval after its prior Flow Seat
has closed. Its live turn and owner must still match at submission; a fresh Host
has no invocation lease surviving from the previous process and must observe a
new direct person turn rather than infer one from a default cause.

## The front door's shapes are ordinary files, and its two clicks are a property of the dry run, not a wizard

The front door names no use case in product code. "Fan out," "Review,"
"Compare," "Relay," "Investigate," "Align" are six ordinary flow files that
ship with the desk, read through the same `flow/catalog` a project's own
Flows page already lists; a seventh, `mechanical-contest`, ships unordered on
purpose, as the thing a person copies rather than one of the labelled six. A
shape earns its place in the front door's own order and its context list
(a branch, a pull request, a diff, a plain project) from `layout.frontDoor`,
metadata the engine never reads and a person can edit like any other line in
the file. The alternative — a `kind` the front door itself switches on — would
have made "add a starting point" a code change forever, for something a
project should be able to do by writing a file.

Two clicks is what the plan promises, and it holds only because nothing
between choosing a shape and pressing Start is allowed to ask a question the
dry run itself does not already answer. A wizard, a confirmation step, or a
second dialog to fill in what the dry run could have shown would each be one
click away from three, quietly. What a click *does* buy — typing the
sentence a Goal starts with, or building a shape from nothing in *Your own
shape* — is not counted against the promise, because it is work a person
chose to do, not a gate the front door put in the way of work they had
already decided on.

**The rule:** a shape is a file, ordered and gated by its own metadata, and a
click that is not choosing a shape or pressing Start is a defect, not a
feature, in the two-click path.

## Starting a team requires a held ceiling; an asked one is a refusal shown, not a downgrade

Phase 3's watched conversations tolerate a runtime that can only be *asked* to
hold a ceiling — the standing order carries the limit, and the person is
trusting the runtime to keep to it, because a person is watching. The front
door starts a team that may run unattended for rounds at a time, with nobody
necessarily reading every turn as it happens, so that same tolerance would be
consent obtained under a materially different risk than the one it was
designed for. A front-door run instead requires every Seat it ever opens —
including a later or a recovered round — to *hold* its ceiling: the runtime
must accept the control and read it back, or the candidate is passed over
before it is given a brief, a tool or a card.

This is why a fresh install with a runtime that can only be asked shows an
honest refusal — a candidate name, a reason, a fix — rather than starting
under a weaker policy and calling that success. The temptation the other way
is real: silently relabelling an asked seat as held would make more desks
pass the "two clicks from empty" demonstration, at the cost of the sentence
that requirement is supposed to prove. A person can still explicitly widen a
shape's own grants, or seat something asked-only by hand elsewhere — this
decision governs only what the front door starts *for them*, by default,
without them having read the file.

**The rule:** a front-door run's requirement for held Seats is policy layered
onto the existing seating path, not a second enforcement mechanism, and it
never quietly becomes an asked run to make a demonstration succeed.

## An ACP read ceiling needs a native guard as well as host permission refusal

ACP delegates file access and execution to the agent. A tool notification
arrives after the work, so refusing a notification cannot hold read. The
adapter reports `ceilings.read` only when the bridge's initialization handshake
declares its native read guard. The bundled bridge installs its pre-tool guard
before opening a read session, persists the ceiling across loads and resumes,
blocks file mutation tools and unknown MCP tools, and admits shell commands
only from its narrow read-only allowlist. Its permission mode cannot bypass
that guard; plan mode alone is not a held ceiling.

The host restores a Seat's recorded ceiling on resume, including after a
restart, when its conversation is already open and while a read is still
loading it. An idle handle opened without a native read guard is reloaded
with the ceiling; a running turn refuses that resume until it finishes.
A peer holding read natively has already checked each call with its
pre-tool guard, and a request the guard admitted is answered by the host with
the request's allow-once option: the seat's grant is the approval, and a read
seat no longer asks the person once per read. Always-allow is never chosen, a
question is still the person's, and a call the guard did not admit (a fetch,
for one) keeps its ordinary approval path. The admission cannot be read off the
request, because the bundled bridge's compact requests carry no kind. The bridge
records it itself: its PreToolUse hook notes each call it admits by tool use
id, the permission callback for that same pending call reads the note back, and
the bridge puts `readGuardAdmitted` in the request's metadata after removing
any such claim the request arrived with. The host believes the marker only from
a bridge it ships (`trustsBridgeProvenance` comes from the host's own template,
and a user-supplied registry entry cannot set it) that also declared the native
guard; any other peer's marker, or kind, earns no automatic answer. For such a
peer the host answers only a desk read tool named by a shipped bridge's
structured provenance.
For asked ACP read seats, the host refuses write-kind, execution, mode-change
and unknown-kind permission requests before they reach a person or an
automatic approval policy. Read, search and think requests from such a peer
retain their ordinary approval path; fetch requests are refused because read does not
grant network access. Trusted provenance from shipped bridges uses the shared
desk-tool ceiling table rather than the generic ACP tool kind. A
question-shaped request follows the same kind rule: edit, delete, move,
execute and switch-mode kinds are refused even when they carry a question.
Each host refusal adds a transcript notice naming the tool and the Read only
ceiling, and selects an offered reject option, preferring reject-once.
Only a request with no reject option is answered as cancelled.

Host refusal alone does not constrain an agent's native tools, and does not
earn a ceiling for a peer without the native guard. This is tool enforcement,
not an operating-system sandbox for the peer process. Other ACP peers remain
ineligible for held read roles until their own enforcement exists. When none
can be offered, the dry run names the missing ceiling for that role. Provider
independence is still checked from the providers read for the actual Seats,
never inferred from a runtime's name.

**The rule:** an ACP capability reports enforcement the bridge holds, not a
mode label or the host's ability to decline a permission request.

## A shape's `layout:` is a shortcut a person can trust to be inert

`layout.frontDoor` and `layout.positions` are the same reserved key the
engine has always ignored, extended for two new readers: the front door's
ordering and context list, and the graph's node positions. Both are read
defensively — an unknown role, a value outside a stated bound, or a shape the
reader does not recognise is dropped with a reason, never trusted, and never
mistaken for a reason to stop reading the rest of the file. The alternative,
trusting `layout:` enough to let it fill an input, choose a grant or route a
round, would turn a canvas position into an attack surface: a cloned
repository's own file could then shape what runs by shaping where a node
happened to be drawn.

Because nothing here can grant, seat, guard or route, the ordered editor and
its graph can share one document with no risk that arranging a shape visually
changes what it means: moving a node is exactly as consequential as
scrolling a text file, and the render call that produces a shape's exact
bytes (`authoring/shape/render`) never once inspects `layout:` to decide
whether the result is valid.

**The rule:** `layout:` may only ever offer a shortcut to a surface that
already trusts nothing else in the file; the day it grants something is the
day it needs to be a different key.

## A review works at the commit it resolved, in checkouts of its own

A "Review…" of a branch, a pull request or a diff used to guard only its
Start: the resolved head and base were bound to the token, and then the run
opened its Seats in the project's own checkout — whatever happened to be
checked out — starting with a step that could edit it. The target decided
whether Start was allowed, not what was reviewed.

Now the resolved target travels from the token to the run (`target`), the
run's Goal is pinned to its head (`Goal.at`, set by the host alone), and
every Seat of a pinned Goal gets a lane cut from exactly that commit — the
phase-6 lane an isolating role already gets, with its own ports and browser
profile. Before a Seat is handed any work, git is read fresh in its
checkout; a Seat anywhere else is released and the run stops with the
reason. The shipped `review` shape reads only, is offered only for such
starts, and the edit-first shapes are offered only for a plain project. A
working tree has no commit to pin, so its reviewers read the project's own
checkout and the token binds its snapshot. A reused Goal was never pinned,
so a review of a committed change starts a Goal of its own.

The alternatives were a single worktree for the whole Goal, or pinning by
instruction alone. A single worktree would be a second checkout plane beside
lanes, with its own recovery; an instruction is exactly the kind of claim
that is worth only its recording. Lanes already had recovery, retention on
wrap and a registry.

**The rule:** a run that says what it reviews works there, and proves it
before any work is handed out.

## A declared attachment is a catalogue name, never an executable spec

An Agent's `skills:`/`mcp:` lines name entries by identifier, not by command
or path. Reading a cloned repository's `AGENT.md` and the `skills/` folder
beside it starts no process and runs no script; it only ever produces the
identities and bytes a person reviews before anything is trusted to load.
Agent-local content is hashed whole — every referenced script and resource,
not only `SKILL.md` — and bound to the repository's own incarnation, the
Agent's origin and id, that bundle's digest, the runtime build and the
effective ceiling; any one of those changing means review again. An external
MCP server is classified `merge` by default, whatever a repository or the
server's own tool annotations claim, and is only ever reached through the
desk's own gateway, which can identify and gate every call — a runtime never
holds a server's real address. A runtime that cannot suppress its own
unapproved auto-loading for one Seat is refused outright before any session
exists, never seated unscoped and hoped honest.

One identity per attachment, taken from one read: a skill's is SHA-256 over
its whole bundle, a server's is SHA-256 over `canonicalMcp` of the spec that
would run (never the Library's 16-hex display digest). The same identity
gates the review, the approval, preparation, staging, the runtime's receipt
and the gateway. The host stages what it approved — the exact bytes under
`attachments/staged/skill/<digest>/`, the exact spec under
`attachments/staged/mcp/<digest>.json` — and a runtime is handed that staged
copy, never the Agent's or the Library's own folder, which can change after
a person looked. The bundled bridge re-reads the staged folder with the same
bounds, hashes what it copies, and reports that hash; anything else is not
loaded. A review is for the runtime `agent/seat` will actually choose, at the
Agent's own ceiling, and the grant covers any Seat at or below that ceiling —
a narrower Seat is less authority. An external server still needs a Seat that
may merge, so the default (`edit`) seating of a merge-ceiling Agent loads its
skills and says why its servers did not. A server's review shows the command,
arguments and environment that will run (a credential's value is shown only
as set, and approving a review that hides any value asks the person to say
they know what it is — a value that changes what the server does can hide
behind a name that looks like a credential), and its command runs only
when the Seat lists or calls its tools, through the desk's gate, in an empty
host-owned folder — never the Seat's checkout, whose own configuration could
change what an approved command resolves to.

**The rule:** trust and classification are host-computed from what was
actually read, never taken from a repository's own claim about itself, and a
runtime that cannot honor a Seat's declarations fails that seating in its own
words rather than falling through to a different one nobody announced.

## A person may seat an Agent above edit, asked or held, by choosing it

An Agent whose ceiling is `publish` or `merge` was always seated at `edit`
from the app, so the one Seat decision 13 lets load an external MCP server —
one that may merge — could only be opened by a flow or a direct wire call.
The Agent's page now offers *Start at a higher ceiling…*: a choice of level,
up to the Agent's own ceiling and never past it, confirmed in a dialog that
names each level's meaning and how the runtime that would take the seat
keeps to it, in the words a ceiling chip already uses. `edit` stays the
default, and the plain *Start* never asks.

The owner's decision (2026-09-25) is that a level the runtime can only be
*asked* to keep is offered too — labelled "asked, not held" — and not only a
level it holds. No shipping runtime holds `publish` or `merge` today, so a
held-only offer would leave the path this exists for unreachable. It is the
same tolerance a watched conversation already has, and it follows the same
setting: an asked level is offered only while this Mac's
`unheldCeilings.watched` seats an unheld ceiling, and under `refuse` it is
shown and not offered, with the reason. This is a watched, person-chosen
Seat; it changes nothing the front door or a trigger starts, which still
require a held ceiling.

**The rule:** a ceiling above `edit` is only ever the person's explicit
choice, never past the Agent's own, and an asked level is labelled as asked
and offered only where this Mac already seats one.

---

## The builder edits one Flow policy; canvas identities belong to its document

The pure model in `packages/ui/src/lib/flow-builder/` holds the existing
`FlowPolicy`, a position for every role, and canvas identities separate from
the names a person edits. One role is one step node and one rule is one edge,
including parallel rules and a rule whose endpoint is missing. Renaming a
role keeps its canvas identity and updates seed, rule endpoints, isolation
predecessors, split providers and check guards that name it. Renaming a rule
keeps its edge identity too. Identities survive edits and undo within the
draft; opening a file creates a new editing session.

Positions stay in the shape's existing `layout.positions`, keyed by role
name, because the host already round-trips that metadata and the engine
ignores it. Reading a file does not write an automatic layout: missing
positions take `flow-layout`'s placement, and saved coordinates win exactly.
A move or an explicitly placed new step writes the draft's positions while
keeping other layout keys, including the front door's shortcuts. Unreadable
layout is reported and retained on read; a deliberate layout edit replaces
only the part it edits.

A fan-out is an ordinary Agent role with several seats, never a fourth engine
kind. A note is an annotation under `layout.builder.notes`, with text and a
position; it opens no round and accepts no rule. Notes are excluded from the
step, rule and seat facts. An Agent with no explicit seats still takes its
Agent's own preference, so the local unseated advisory means no Agent is
named, not no seat override is written.

For a list of more than one Agent or seat, its length sets the width and an
existing `count` follows that length. A single Agent keeps its explicit
`count`. Shrinking a list to one keeps the old width until `setCount` changes
or clears it.

The page can create a document from the host-read policy and its original
source, draw `documentGraph`, and fold canvas positions back with
`graphDocument`. Semantic edits use operations so rule order and references
stay together. Undo and redo retain document snapshots, including source
provenance. Deleting a step deletes rules that reference it as an endpoint,
split provider or check guard; it never weakens a guard by removing only one
clause. Other steps remain to be reconnected. Deleting the starting step
leaves a missing-start problem rather than picking a different entry point.

`sourceRequest` returns the original bytes until the document is edited,
preserving formatting and comments exactly. After an edit it requests the
host's existing shape render; that deliberately normalized output replaces
formatting and comments, as in the ordered editor. There is no YAML parser
or writer in the model. The local problem list is a structural advisory for
the header and cards, never a validity verdict; Save and Dry run still need
the host's render and compiler. No builder screen is mounted by this model.

**The rule:** one policy determines what runs; layout only determines what
is drawn; the host determines whether the draft can be written or started.

---

## A Seat freezes its attachments; nothing it loaded can change after it opens

What a Seat's runtime loads is decided once, at open, from the Agent's
declarations as they stood then — not re-read on reconnect, not widened by a
later approval, not narrowed by an edit to the Agent's file. `prepare` runs
before a runtime session exists so the isolated input it is given can
actually reflect what was decided; `record` durably appends one epoch to
that Seat's own append-only history only after the runtime's own readback
says what it loaded, so a Seat's history is what was *observed*, never what
was merely requested. A later reconnect or resume revalidates those same
frozen inputs and appends a new epoch; it never re-derives from the Agent's
current wishes. History persists after a Seat closes and after a restart,
and a restored (backup-imported) epoch is marked so and never reads as a
live "currently loaded" — retention is a fact about the past, not a
standing grant.

The frozen filter survives everything a conversation outlives. A Seat keeps
what it decided at open in machine state (`attachments/frozen/`), and a
resume, a load, or a reconnect after its runtime restarts hands the runtime
that same filter — revalidated against the staged copies, the approval for
the runtime build now running, and the Seat's ceiling — then appends the
reopen's receipt as a new epoch. A reopen whose runtime can no longer keep
unapproved content out is refused; one it cannot record is closed. A fork is
refused outright: it would be a new conversation on the runtime's defaults,
and it is not the Seat. No session method accepts `attachments` from a
client; only `agent/seat` sets it.

**The rule:** a Seat's attachment record is append-only and observed, never
rewritten and never optimistic; "declared, not loaded", "loaded" and "not
recorded" are three different facts and no code path collapses one into
another to look tidier.

---

## A memory citation retains bytes before the Goal ever references them

Citing a wrapped Goal's committed memory file into another Goal is a person
action, never an automatic link: `.harnessdesk/memory/<slug>.md` is ordinary
committed prose, and a citation names a full commit, a literal path and the
exact wrapped receipt a person selected — "Source selected by you", never a
claim the file itself makes about its own origin. Retention is
durable-before-reference: the exact bytes, the source Goal's receipt and the
Seats that were there are written to content-addressed storage first, and
only a successful write is ever referenced from the citing Goal's own index —
a failure past that point leaves at most an unreferenced object, never a
citation pointing at nothing. The source Goal, its checkout or the whole
desk that made it may later disappear; the retained copy still resolves,
honestly labeled `Source Goal unavailable` or `Original revision
unavailable` rather than silently going quiet. None of this grants a tool,
moves an evidence column, or lets a citation someone merely restored from a
backup satisfy a dependency a live Goal never actually earned.

Retention is for project memory only. `goal/cite` keeps the reach phase 5
gave it — any committed document at a full revision may be cited — and
retains a snapshot only when the path is a memory file; any other citation is
checked at its revision and waits on its source like any other dependency.
The plan narrows what memory is (decision 1), not what a Goal may cite.
Memory is read from an ordinary checkout or from a linked worktree, which is
what every Agent lane is: `.git` → `gitdir` → `commondir` is followed hop by
hop, each reached through no link, the gitdir must be one its repository
registered under its own common directory, and its back-pointer must name
this very checkout — anything else is refused. A backup's index is a claim:
a link is accepted only when the archive it names carries that exact
citation, and restored history never replaces or collides with a citation
this desk registered itself.

**The rule:** retention happens before the Goal mutation that references it,
a citation is data a person carries on purpose, and no archived or restored
record may authorize dispatch, membership or tools by itself.

---

## A ceiling chip's tone is a report, not a warning

Most runtimes have no control that holds a ceiling at all, so `asked` is the
ordinary state for nearly every seat and every built-in Agent — not a
warning about this particular one. `ceilingTone` returns neutral, always;
`held` and `asked` are told apart in the chip's own words and its hover
explanation, never in its colour.

**The rule:** a ceiling chip's colour never carries a fact its words do not
already say.

---

## A question waits for a person unless nobody is here, and an answer is never too late

A Seat's question used to be cut off after twenty seconds on every flow run.
That deadline was written for unattended work, where nobody will ever
answer, but it applied to any Seat of a running run — including one a
person had just started and was watching in its room. The walk that found
it saw the person answer on the room's own card, a few minutes in, to a run
that had already stopped.

So the deadline belongs only to a run a trigger started. There, how long a
question waits is a machine setting (Settings › Permissions, `unattendedQuestionWait`):
five minutes by default, from stopping right away to waiting until the
person is back. It is never a trigger's, a flow's or a repository's to set,
for the same reason the unattended ceiling policy is not: nothing an event
carries may decide how long unattended work runs without a person. A run a
person started has no deadline; its Seat waits for the answer.

When the wait does run out, the run stops first and the turn is interrupted
second, so the turn's end cannot hand the card straight back. An answer
that arrives later is still an answer: the run goes back to running,
durably; the Seat is reopened the way a relaunch reopens one; consent and
spend are read again after that reopen; and the question is closed as
answered — never as a refusal, which would hold the Seat's messages to its
teammates — right before the turn that carries the answer is sent. An
answer no run is waiting for any more is refused rather than put into a
turn that is over. What the desk remembers of a stopped question is held in
memory, so after a restart the question's card is gone and the Seat is
handed its card again instead, as any relaunch hands it.

**The rule:** only unattended work is timed, by the person's own setting;
an answer that comes late is delivered, never dropped and never read as a
refusal.

## A resumed card retains its own work, and its Seat can undo its own block

A restart or a released claim does not make a writer's unfinished work somebody
else's pre-existing dirt. Replacing its dirty-path snapshot at the next claim
hid that work from both the commit tool and the finish check (#1403). A card
now keeps the earlier claim's snapshot when it is released, and reuses it only
for the same conversation in the same checkout, within 24 hours of its
release. That gives a restarted writer a day to recover without keeping
an idle checkout’s ownership indefinitely. Another card claiming that
checkout discards the retained ownership, even on another board; a simultaneous
claim there also prevents retaining it. Busy boards cannot be changed, so
the host persists a discard record before the new claim and checks it on
resume, including after a restart. Read-only history stays untouched, and
an invalidation never changes another board’s activity. Unknown snapshots
remain unknown. Done and abandoned cards end retained ownership even when
they were already released; a writable board read retires expired snapshots.
The snapshot and checkout identity stay inside the host, and a hand-back and
commit say plainly that the preserved work predates the new claim; the commit
answer names up to 20 committed paths and counts the rest.

A deliberate agent block records its conversation. That conversation can
claim the card again, subject to the same dependency, role and file checks.
This is the existing board's recovery route, so no new person-answer surface
is needed. A person's block stays held, and a Run stalls with that reason
once its Seat ends its turn. A Flow hands a Seat its own blocked
card back with a claim before sending its order, and that hand-back does not
spend the stall budget for unfinished turns. Self-block hand-backs have
their own allowance of three per Seat per rolling hour, retained in the run’s
operation journal across restarts. Past it the run stalls, naming the card
and its reason, while the card stays blocked. Ordinary unfinished turns keep
their existing limit. A board that refuses a hand-back's claim stalls the Run
with its refusal instead of rejecting the host's turn-end callback.

A Seat that blocks its card with `forPerson: true` is saying only a person
can unblock it: a setting, an approval, a decision. That card is never
handed back. The Run stalls at once with "waiting for you" and the Seat's
reason, and the card stays blocked. Handing it back only had the writer block
it again: a Line Tally run spent seven writer turns that way, while Needs you
flickered on and off (owner's call, 2026-12-12). A block without the flag keeps
the bounded hand-back above, because a writer can lift its own block.

## Seats that may commit in one round are isolated by the file, never by the desk

Every Seat of a round is seated and handed its card at once. Without
`isolate: true` they all work in the one checkout, and two that may commit
there — `edit` and above, after the Agent's own ceiling caps the grant — move
each other's HEAD: each one's commits land on the other's branch, and nothing
downstream can tell whose work is whose (#1014).

The desk could isolate such a role on its own. It does not, because a flow file
is what a person reads to know what runs: a round that quietly took worktrees,
branches and ports the file never asked for would make the file a partial
account of the run. So the dry run refuses the shape, in one sentence that names
the role and both ways out — `isolate: true`, or a grant of `read` — and the
start, which redeems only a fresh dry run, refuses it the same way. Only the
width of one role counts, because a round opens exactly one role and the next
opens only after it closes.

The same issue fixed what a review round is. An Agent that produces both diffs
and reviews — the requirements analyst, which writes positions and later
accepts against them — reviews only where its ceiling cannot commit. Seated to
commit, it is writing, and its round is a plain one: it opens no review series,
owes no structured review, and is never stopped by a findings ledger it did not
read.

Blindness does not follow that line on its own. A review round stays blind by
default, but making every plain round with several cards blind would hide
ordinary parallel work from itself for no reason. So a plain round is blind
only when its role says `blind: true`, which is what the analysts' first,
independent positions ask for. It takes two Seats that may commit to be
refused, because one writer beside readers has the tree to itself.

**The rule:** refuse a committing shared tree with the fix named, never isolate
behind the file's back; and a round belongs to the review series only when its
Seats are there to judge.

## A card's checkout holds the work it is handed, and a new lane is how

*Issue #1053.* Walking UC1, the tester after an isolated `dev` was seated in
the Goal's own checkout, still at the commit the run began at. Its order named
the dev's newer commit, it ran the tests where it sat, and it answered
`request-changes` about code it never had, round after round. Isolated debate
analysts had the same gap: "the other analyst's position is unavailable in
this checkout". Checks never had it, because #1041 runs each check card in its
predecessor's own lane at a head journaled when the round opens; and a judge
reached its competitors only through `review_candidates`, which names a
revision but not where it is.

Three ways to give a card that work were open. Seat it in the predecessor's
own lane: a lane belongs to one Seat, its ports and browser profile with it,
and a reader sitting in a writer's tree would have its own diff measured
against the writer's commits (#1042) and its claim compared against the
writer's paths (#1026); and a second card of the round could not share it
without meeting #1024's refusal. Bring the commit into the card's checkout:
for a card that is not isolated that is the person's own checkout, which the
desk never moves without asking. Or cut a fresh lane from the predecessor's
commit: the lane allocator already cuts a pinned run's lanes from one commit,
so this is the same seam with a different base, and each card still has a
tree of its own. We took the third.

Several predecessors at different commits have no one commit to cut from. A
merge could conflict, and a merge base holds neither side. Every lane is a
worktree of the one repository, so every commit is already reachable by id
from any checkout of it; what the card lacked was being told. So the card
keeps the checkout its role gives it, and its order names each predecessor's
card, commit, branch and folder. The plan — base, or the list — is decided
once, before any Seat opens, and journaled beside the round, so a retry seats
and briefs exactly as the first attempt did.

Work that cannot be reached does not seat the card on stale code: a
predecessor whose Seat cannot be read, whose checkout is gone or has no
commit, or whose work is uncommitted stops the round before its card opens,
naming the card and the predecessor. A card sharing its one predecessor's own
tree — neither isolated — already holds that work, dirty or not, and is left
exactly as it was.

This adds lanes a flow file does not spell out, which #1024 declined to do for
committing siblings. The difference is what the lane is for: #1024's would
have hidden a refused shape, while this one is the only way to give a card the
work its own order names, and it never shares or moves anyone else's tree. It
is not hidden either: the dry run computes the same rule from the file alone
(`rolesAtPredecessor`, beside the `handedCheckout` the run seats by) and marks
each such Seat, so the start screen says what runs. For that, a run cuts a
lane only for exactly one predecessor card; several are always named, even
when they happen to share a commit, so the file decides and the run agrees.

A reading Seat still gets the whole lane — ports and a browser profile — since
the browser tools are read-level and its own shell may run the project's tests
on `PORT`. What it does not do is hold them: a lane opened only for a reader
is marked `reading`, and is let go the moment its Seat closes, or left
retained for a person when a port is still in use. A UC4-shaped loop therefore
holds one reader's ports at a time, not one per round.

**The rule:** one commit handed is a lane cut from it; several are named in
the order; work that cannot be reached stops the round, never a Seat on stale
code.

## An agreed split is recorded by the agent that agreed it, and each card owns its own part

*Issue #1015.* A pair build (the design's UC5) has two developers agree a
split of the files, then work in parallel held to it: claiming a card claims
its paths, and the board refuses a claim whose paths overlap a live one. It
was never enforced. A round's `files:` was one list, so both sibling cards got
the same paths, and the host's own claim for an opening Seat never asked the
board's file rule at all, so both were seated on fully overlapping paths.

Two ways to give each card its own paths were open. The flow file could list
one `files` per card, but then the author decides the split and the agents
only follow it, which is the opposite of what the shape is for. Or the round
that agreed the split records it, and the next round reads it. We took the
second, as the smallest version of it: the agreeing card finishes with
`complete_claim`'s `split` — one list of path patterns per card of the later
round, in card order — stored on that card, and a rule's `then` says
`split: <role>` to give card n the n-th list of that role's latest round. No
package or answer text is parsed: a split in prose is one nothing can hold
anybody to. The board refuses a split whose lists overlap as it is recorded,
while the agent that wrote it can still fix it.

Where a flow asks for a split and none is usable — the agreeing card recorded
none, two cards recorded different ones, or it has the wrong number of lists —
the round stops before any card of it exists, and says which. There is no
fallback to a shared list: that is exactly the agreement going unenforced. For
the same reason the dry run, and with it the start, refuses a flat `files:` on
a round of more than one card. That rule, and the checks on `split`, belong to
the compiler, as #1024's did: recovery re-parses every saved run's text on
launch, and a parse refusal would block a run saved before this rule with a
false "could not be read". And the host's claim for an opening Seat, and a
person's assignment, now ask the same file rule an agent's claim does, naming
the paths and the card that holds them. Paths are compared case-folded, since
on a case-insensitive volume two spellings are one folder, and folding can only
find more overlap. A round refused at a claim interrupts and lets go of the
Seats it already opened, whoever started the run: a Seat left in its first
turn would pick up its claimed card while the run stood stalled.

**The rule:** the agents agree the split and record it as data; the board
holds each card to its own part; a split nobody recorded stops the round
rather than seating everyone on the same paths.

## A mixed check result still reaches the judge, and a race seeds two from the file, not the entry point

*Issue #1032.* Two gaps in `comparison` (the design's UC2), both seen on a
real run. First, its one rule from `verify` to `judge` read `every: [pass]`:
when both competitors delivered but the check passed for one and failed for
the other, no rule matched, and the round that closed with no rule to open
from it is exactly how this engine already stops a run for a person — so the
run stopped, but before a judge ever got to weigh in, on a result the shape
was supposed to let a judge decide. Second, the shipped file named its
`competitor` role with `uses: [implementer]` and no `seats:` or `count:`, so
its width defaulted to one card. `/race` never noticed, because it always
substitutes two explicit seats into that role before starting it — text
surgery on an ordinary file, never a second execution path. Starting the same
file from the generic Flow-start dialog skipped that substitution and opened
one competitor, silently giving a "race" with one runner.

Both fixes stayed in the file, because the rule language already said what
was wanted. `to-judge` now reads `any: [pass]`: it fires once every
competitor's check has finished and at least one passed, with every
competitor's own check card still on the board as the judge's evidence —
mixed or all-passing looks the same to the rule, and the judge sees which one
failed either way. Only when nothing
passed does no rule fire, which stops the run for the person exactly as it
already did, and says so by naming each card and what it answered — the
existing "no rule continues from it" message is plain enough on its own; it
needed a way to be reached on purpose, not a rewrite. The design's UC2 walk-
through carries the identical shape and got the identical fix, checked to
compile clean against the real shipped Agents.

For the seed, the smaller change was making the file say what it always
meant: `competitor` now declares `count: 2` alongside its one `uses:`. A
generic Flow-start reads the file exactly as `/race` does — through the same
compiler, no dialog-specific path — so it now opens two cards from either
entry point, both seated on the role's own default Agent when nothing more
specific is asked for. `/race` now opens the same New Team Side by side form
with the task prefilled (issue #1626). That form writes two explicit signed-in agent choices
when available and retains the ordinary source, policy-editing and preview-token
contract; there is no separate race dialog or seating path.

**The rule:** a round's routing reads the outcomes it actually has, in the
weakest guard that still means what the shape wants (`any`, not `every`, for
"at least one usable result"); and a role's width is the file's own fact, not
something only one entry point happens to supply.

## A Flow can choose a fetched base without moving the person's checkout

A lane cut from the project's current `HEAD` inherits a stale checkout. The
Flow pilot worked around that by making a new clone for every Team (#1244).
An optional v2 `base: { remote: origin, branch: main }` now fetches a configured
remote when Start is pressed; omitting `branch` fetches its advertised default
`HEAD`. The preview explains the fetch and the managed lanes without making a
network request. Failure refuses the start before any Goal or Seat opens.

The fetched commit is frozen in the run and retained under a per-run Git ref,
so simultaneous starts cannot overwrite each other's base and a later remote
move cannot leave recovery depending on an unreachable object. Every Seat
uses the existing lane allocator, and the host checks its actual `HEAD` before
handing it work. A later card handed one predecessor's commit starts from
that work, preserving the dependent-checkout contract. Checks without a
predecessor use a retained managed detached checkout of the frozen base so
their evidence stays readable. The run journals the fetch intent before Git
runs, then the completed pin before adoption. Recovery reuses that pin offline;
an intent without a pin is uncertain and refuses with a reason, never fetching
again automatically. A conclusively aborted start that adopted no Goal or
round removes its own per-run ref. Successful runs keep their refs.

Updating the person's checkout would disturb their branch, index and draft
work. Requiring an Agent to fetch in its brief would leave the starting commit
to an instruction rather than the host. Both are avoided by using the same
commit-pinning seam as review starts. An existing Goal or explicit review
target cannot also take a remote base: they already own their starting place.
Flows without a base keep their existing semantics.

**The rule:** a declared remote base is fetched once and pinned before work
starts; a stale cached ref never substitutes for a failed fetch.

## A seat whose agent asks before every MCP tool is explained to its person, never answered for

Claude Code's bridge is ours, so it can say which MCP server asked, and the host answers a flow seat's request for the
desk's own board tools (the bridge's structured claim, never a title). Gemini CLI is not behind a bridge of ours. Its
permission request for an MCP tool carries a title such as `list_intents (harnessdesk MCP Server)` and nothing that
names the server or the raw tool: the structured fields the protocol allows for that (`_meta`, `rawInput`) are not
filled, and a server the client supplies in `session/new` has no `trust` field. A title can be imitated, and a
trusted folder's own Gemini settings can define a server with the same name, so answering "allow" on a title match
would hand a stranger the desk's board. The desk therefore doesn't answer, and it doesn't write Gemini's settings
either (the agent owns its own world).

What the desk does instead is say it, in the product's plain words. The permission card, only when the request names
one of the desk's board tools in the exact form, says what the agent wants to do with the board, and that the desk
can't confirm which server is asking. "Allow once" stays the filled choice; the agent's own grants stay quiet and
apart, so a lasting grant is a deliberate click. The adapter types each grant from the agent's own option ids (one
tool for this session, a whole server for this session, beyond the session) and declares the words, so the card reads
data and never parses English. Where Gemini offers no lasting grant, the card says how to turn that on in its settings,
and the setting key sits in a hover title, not in the line. The flow preview warns, before a run, that the first time,
this agent asks once for each HarnessDesk tool it uses. A server-wide session grant keeps the agent's own explicit label, so a broader grant is never
softened to read like the narrow one.

This is a workaround, and it only makes the prompts understandable: they remain. What would remove them is for the
agent to say which server asked, or to let a client trust the server it supplied, for that session only. That is asked
upstream in google-gemini/gemini-cli#29595; the card and the warning can go once it lands.

**The rule:** when an agent can't prove who is asking, the desk explains the question and the choices and leaves the
answer to the person; it answers for the agent only on a claim made by code the desk ships.

## A check retry is a fresh consent to one card, and a launch survives only in its recorded group

The Flow pilot found a check that answered `no-pr` had no way back: reopening
its board card left the run settled. Restarting instead left a detached check
alive, while the retry either refused the checkout that check had changed or
held the person's request until the whole command ended. (#1245)

A finished or interrupted check on a running or stalled run uses the same
consent dialog from its own card. A stopped or settled run refuses the retry
and asks the person to start a new run. Its preview binds the frozen command,
card, attempt, checkout and the
revision there now. A moved checkout after the preview refuses; the same
checkout changed by the old check can be explicitly approved. Starting reopens
that card, preserves previous evidence, and returns at launch. Completion stays
in the run's queue and advances an unanswered final round normally; a check
from an earlier round never duplicates its already-created downstream rounds
or changes their run's state and reason. Only the current final check round
can restart routing. A retry admitted before its run ends stays counted as
busy work; Stop aborts it inside the queue as well as before it, and wrapping
waits for the command, evidence and card completion to settle.

A detached shell waits at a launch handshake until the host has synced its
exact pgid and leader identity in a host-owned journal. Startup stops only those
recorded groups before recovering runs, rejects signalling a reused leader,
and refuses to proceed if cleanup cannot be established. A live group with no
matching leader identity keeps its journal and refuses startup; the supervisor
holds that identity until the whole group is stopped, even after the command
finishes. Recovery failures refuse startup independently of Seat-record reads.
Live completion and timeout cleanup use the same proof as startup: an EPERM
probe alone cannot establish that a group is gone. Uncertain cleanup retains
the launch journal and refuses a check result or evidence of completion.
Retry admission also reads that host-owned journal, by the recorded card and
verified process identity, and refuses another attempt while its cleanup is
unresolved. It never signals an unverified group or identifies one by its
command text. Old records without a card identity conservatively block a retry
until cleanup is established.
Concurrent retries wait for their live siblings before routing the round.
Children outside the recorded group are outside this guarantee.
Interrupted work still needs fresh
consent, since killing a process cannot undo its effects.

The attempts a retry leaves are read from the evidence the engine already
wrote, not from the card's operation: an operation is one record a retry
replaces, and `evidence/board` keeps only the latest fact of a question, while
each attempt is a durable `check` fact on the card. `flow/check/attempts`
(`{ run, card }`) lists them oldest first with the Flow's own word for each —
its `exits` entry for the status, else `otherwise`, which is how the engine
answers a completed check's card, and a test holds the two together. It reads
the store and nothing else: no token is minted and no result is judged against
git. An attempt exists once its result is recorded; a retry still running, or
one the desk interrupted before it could keep what it printed, is the card's
operation until then. The refusals the Run and the check already say (the check
is not waiting; the run has settled or stopped) are one function in the
protocol, held to the host's own sentences by tests, so the window can keep a
control disabled with the host's reason on screen; every other refusal comes
from the host's preview, in the consent dialog, whose answer stays disabled
while no token has been minted.

The existing statechart already expresses a retry: `otherwise: retry` plus a
rule back to the check, or an unconditional final rule for every non-landing
outcome. `retry` remains an ordinary outcome, never a reserved command with an
unbounded implicit loop; the run's round and progress budgets still apply.

## CJK font fallback follows the document language

*Owner decision: 2026-10-03, typography 5B.* A Chinese-first list made the
Japanese review sample use Hiragino Sans GB for five glyphs and PingFang SC
for two on macOS. Each language now has a foundation token: Simplified Chinese
is PingFang SC, Microsoft YaHei, Noto Sans CJK SC; Traditional Chinese is
PingFang TC, Microsoft JhengHei, Noto Sans CJK TC; Japanese is Hiragino Sans,
Yu Gothic, Meiryo, Noto Sans CJK JP; Korean is Apple SD Gothic Neo, Malgun
Gothic, Noto Sans CJK KR.

The old `--hd-font-family` value was `'Geist', -apple-system,
BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB',
'Microsoft YaHei', 'Helvetica Neue', Helvetica, Arial, sans-serif`.
The new value is `'Geist', -apple-system, BlinkMacSystemFont, 'Segoe UI',
var(--hd-font-cjk-fallback), 'Helvetica Neue', Helvetica, Arial, sans-serif`.
The fallback token defaults to SC, TC, Japanese, Korean. `:root:lang(zh-Hant)`
and the Traditional region tags zh-TW, zh-HK and zh-MO put TC first;
`:root:lang(ja)` puts Japanese first; `:root:lang(ko)` puts Korean first.
Regional subtags follow the same rule. Each keeps the remaining lists in
their default relative order. Components still read `--hd-font-family`;
Latin stays Geist first, and code keeps its existing separate stack. No size,
weight, line or trim value changes.

[The per-glyph measurement](typography-cjk/measurement.md) records matching
document/sample languages in both themes, on the catalogue and preview.
Every Japanese glyph now uses Hiragino Sans on macOS. Windows face names are
included and their computed order is tested, but Windows rendering was not
measured.

**One-line rollback:** set `--hd-font-family` back to `'Geist', -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Helvetica Neue', Helvetica, Arial, sans-serif` in `packages/ui/src/design/foundation/tokens.css`, then regenerate the token snapshot, native foundation and design documentation.

**The rule:** the interface language chooses its CJK fallback in the
foundation; no component chooses a language's face itself.

## Wrapping ends dispatch, while the receipt keeps conversations readable

Closing a Seat ends membership. It does not erase the conversation or turn it
into new work: a receipt now captures each Seat's own session pointer along
with its name. Older receipts resolve a conversation only from that Seat's
kept answer, and otherwise keep its name without a link. The rail, Overview
and sidebar all read that same list, and it is a list of conversations as an
open Team's is: a receipt keeps every Seat, and a conversation seated twice is
named once — where its first Seat put it, by the last that held it — because
each of those surfaces keys a row by its session. The Run inspector keeps every
receipt Seat by Seat ID, so earlier rounds and cards retain their own details,
conversation action and usage. Cost is read by Seat ID even when the receipt
kept no conversation; a usage report may supply the runtime for source-qualified
money, and otherwise known turns remain visible. A Seat with no conversation
has no session to share, so each is its own row, and the rail says no Agents
were kept only when it lists none. Receipt opens in the pane's scrolling
body, so the record never pushes its own navigation away. A narrow pane opens
on that body, not on the Agents list. An open Team with no Run has nothing to
read first, so it starts on the list; a wrapped Team always has its receipt,
and one a person made, which never had a Run, is no exception.

The renderer uses one wrapped-state rule for dispatching controls and
conversation composers. The host refuses sends, steers, queued dispatch,
reviews and compaction before reopening the conversation and again once it is
open, and a queue draining after a wrap at delivery. A review or a compaction
puts work into a conversation as surely as a send does, so they sit behind the
same barrier, and the conversation menus that offered them show the same
reason instead. Closed Seat history and receipt pointers preserve that refusal
after restart. Run history remains a read; wrapping and deletion keep their
existing lifecycles.

The host asks that question before every send, steer and delivery, so it is a
lookup and never a scan of the desk's Goals: a send on a desk with three
hundred wrapped Teams costs what it does on a desk with three. The Goal store
keeps the conversations its wrapped receipts name, built at the one place a
document enters the store, so it holds for a Team wrapped in this process, one
read back at the next start and one a backup brought. The Seat book answers for
a conversation's Seats, and a Goal's standing is read in place, so a Team
that is mid-wrap refuses from the moment its wrap begins, before any receipt
exists. A dispatch asks twice — before it reopens the conversation and once it
is open — and a send already held by a dispatch is not fenced again. The
renderer treats a Team as wrapped once it reads `wrapped`, the host as soon as
a wrap begins, so a send from a composer that has not heard yet fails with the
same reason instead of being disabled beforehand.

Three things follow from a conversation belonging to a wrapped Team. Stop is
the one control that stays on while a turn is running in it: stopping is not
new work, and the host leaves `turn/interrupt` open for exactly that. It
stands alone in the corner — the refused send is drawn only while nothing
runs, because the composer's send track is one coin wide and clips a second,
which would leave a Stop that is on and cannot be pressed; the placeholder
already says why nothing can be sent. Choosing a conversation is not sending to one, so the Assign dialog does not
list a conversation a wrapped Team keeps, and a host asked to seat one anyway
says it belongs to a wrapped Team — "This Team is wrapped" would point at the
Team the person is in. A skill is a message into the open conversation, so the
palette withdraws an agent's skills there, as it withdraws any entry it cannot
run.

A Run that ends wraps its Team, so a Team can wrap under a person who already
has a question open. That question reads the Team's state live rather than the
data it opened with — a run's own view still says it is decidable — and stays
on screen with its final action disabled and the reason beside it: closing it
would throw away what was typed, and leaving it armed would offer what the host
then refuses. This implements PR 18 of the approved Teams/Runs plan.

## The Flow's travelled route reads the Run's recorded causes

The Run's rounds record the full cause key `after:<round>:<rule>`. The overlay
compares that key with the frozen Flow's rule and both its source and destination,
so a later answer or check retry cannot redraw history as a route the Run never
took. A seed, trigger continuation or externally opened round has no recorded
rule and invents no edge. Loops count those recorded traversals; checks count
recorded results from the separate attempt read. An unfinished operation has
no per-attempt identity or start time, and its result may already be readable,
so adding one would sometimes count the same result twice. Working says that
the check is unfinished; the count changes when a result is recorded.
Incomplete or unavailable history remains unknown.

*How the state is drawn was replaced on 2026-12-23 by “Team pages say each state
one way”; what may be drawn as travelled was not.*

The overlay leaves the blueprint's geometry intact. Its state marks are a
specialized data view in `design/ui/flow-step`: node rings, completion and duration
badges, seated faces and a baton on a measured curve. The strict audit records
that boundary by module, exports and consuming area. Every surface still composes
Card, Chip, IconTile and Text, and every colour and cadence comes from the
foundation. A new route waits for the baton to finish its previous curve at the
faded end; unchanged snapshots keep both its element and animation phase. Reduced
motion removes the animations and follows new routes immediately.

Step and row selection share the Run's round numbers, so a repeated step selects
all of its history while the inspector keeps one selected row. The Flow retains
the whole pane, and its accessible step list carries the same state and selection.

**The rule:** a Flow overlay says what the Run recorded, including what it does
not know; it predicts no future route and offers no execution control.

## A Run's publication and a review round are separate facts

The Run's `finding/run.publication` folds every posting it holds. It belongs
on the Overview strip, Run header and Findings summary. A need card above
Timeline and Flow keeps the reason for attention and the existing next actions;
the selectable End step does not repeat them or the aggregate chip. A review
row reads only its own `FindingRunView.rounds` record; a missing record or
`none` never inherits the aggregate. The round budget and Goal-owned open
finding counts cannot establish a new Run's publication.
An empty release decision for work with no review, finding event or posting
operation reads `none`; closing an author or check round does not create a review.
For a local round, the Run's current pull request binding determines whether
it is Not posted, including reviews kept before binding. A posted round keeps
its recorded target.

The Teams page and Overview pass the same confirmed Run read into the shared
selector. A bound, posting-enabled local review, partial posting or uncertain
posting needs the person. A first read still pending establishes nothing;
`finding/changed` invalidates it too, and an older answer cannot replace the
newer read.

`finding/publications` supplies actions, not successful publication states.
Both the Findings pane and inspector use one action hook for post-again,
skip, backfill and host refusals. Backfill keeps its stamped preview and asks
for confirmation; copy remains available when posting is refused. A late
action answer belongs to the visit that submitted it, even if the person
left that Run and returned before it answered.

**The rule:** chips follow the host's recorded state, actions follow its
offered door, and a person presses before a posting is sent.

## Finished Seats release handles and idle runtimes release retained tools

Measured 2026-10-04 on codex-cli 0.160.0 with
[`script/probe/mcp-release.mjs`](../script/probe/mcp-release.mjs): a fresh,
isolated `CODEX_HOME` configured one tiny Node MCP server answering only
`initialize` and `tools/list`. Starting one thread created one child.
`thread/unsubscribe` answered `unsubscribed`; one second later that child was
still alive. After the app-server exited, the child count was zero. No turn
was run, and the person's agent configuration was never read or changed.

`CodexSession.close` already sends that unsubscribe. The host's
`#restSeats` calls it for completed Seats, including Flow Seats, once their
held-card history says all their work is done and their conversation has no
turn, approval, queue, pending dispatch or running task for `SEAT_REST_MS`.
But its resume-and-idle-stop capability guard excluded the Codex adapter,
which had no `stopForIdle` implementation. Closing a thread alone would not
have freed its retained tools anyway: the runtime process owns their lifetime.

`CodexRuntime.stopForIdle` now participates in the existing host reaper.
It refuses while a conversation handle or an integrated terminal is open,
preserves its observed catalogue, project defaults, account and cached
history, then stops the app-server. It reports `idle`, retaining its learned
capabilities and sign-in. The host's stop barrier blocks new operations until
exit, and its single-flight `#ensureStarted` restarts for new work; the normal
resume path reopens the same conversation and reapplies its frozen attachments.
Observed reads stay cached while idle. A history page, project defaults or
skill list that was never observed restarts through the same host barrier;
`canReadWhileIdle` distinguishes a missing snapshot from a real empty answer.
Concurrent reads, including account status, join any restart already in flight
before asking the adapter, so handshake time cannot erase their answers.
Runtime-backed filesystem, process and extension calls, and hook reads, use
that same stop/start barrier and count as activity until they finish. A live
filesystem watch, like a terminal, keeps the process until unsubscribed.
Account activity and rate-limit reads wait for those barriers too. Passive
history, catalogue and usage reads protect their in-flight calls without
resetting the runtime's quiet interval: a read spanning its deadline delays
shutdown only until it finishes. Dashboard usage polls keep the last observed
rate limits and account activity readable while idle, without restarting the
process or refreshing their recorded observation time. New account
notifications invalidate those usage observations.
Deleting, archiving, renaming or updating a conversation invalidates retained
history pages of every size and side. A page fetched across such a change is
not retained; an unobserved page is read afresh through the host barrier.

Both existing intervals stay ten minutes: a finished Seat first releases
its handle after its quiet interval, then a wholly unused runtime stops after
its idle interval. A Seat that never held work, or one still holding unfinished
work, keeps its handle. An abandoned card is finished work, as the flow engine
reads it. A closed Seat (released, stopped with its Run, or switched away from)
is no Seat any more, so its conversation rests by the rule any quiet
conversation does; before #2321 neither reaper looked at it, and its agent's
process stayed up until the desk restarted. That first change still left a continuously working
shared runtime retaining finished threads' children until a quiet opportunity
arrived. It chose the measured release boundary without interrupting work or
changing any configured server.

## Finished conversations recycle their own processes

> Reversed by [One Codex process per account](#one-codex-process-per-account-shared-by-every-seat):
> its measurement stopped listening after one second, and a minute later the
> release it asked a process per conversation for happens in a shared process.
> What follows is the record of why each conversation once had its own.

Part 1 of #1418 builds on #1404's measurement above. The generated protocol
has `thread/unsubscribe`, but no immediate per-thread unload. Its response
reports subscription status, not helper shutdown. The existing scripted fake
retains a thread's MCP child after unsubscribe, matching that measurement.
[`script/probe/mcp-release.mjs`](../script/probe/mcp-release.mjs) remains the
manual probe for a person; this change does not run another real-process probe.

Recycling a shared process only after all its working Seats drain cannot free
a finished Seat's helpers while one Seat works continuously. Each top-level
conversation now starts or resumes in a fresh app-server process. This bounds
conversation processes by live conversations, plus one control process, rather
than every Seat started since launch. It costs an app-server per live root;
this is a lifecycle choice, not a measurement of memory saved. Forks also
receive a fresh process, reading their source from the same agent-owned history.
Delegated threads follow their root and drain with it.

The adapter's `CodexThreadServers` routes thread verbs to their owner and
forwards notifications and tool calls through the existing adapter. Request
ids are namespaced by process before the shared approval router sees them.
Releasing the last root waits for unsubscribe, then exits its owner even when
unsubscribe refuses. A resume arriving during close waits for that owner's
release, then loads in a fresh process. Another conversation's turn and handles
never participate in that stop. Filesystem watches, standalone terminals,
accounts and catalogue reads belong to the control process, which keeps
#1404's idle-stop behavior.
Every process uses the same agent-owned history and configuration; nothing
rewrites that configuration or shadows real history.

MCP reload, plugin install and removal, and skill configuration writes
are sent to the control process and every open conversation process. Shared
configuration files do not establish that an already running process reloads
its tools; the adapter explicitly asks each process to apply these verbs and
returns the control process's response after all have answered. Recipients are
chosen after the control request finishes, including conversations still opening
at that point. Each recipient waits for its opening requests to settle before
being updated; a failed opening or a process closing in that interval is skipped.
The fixture regressions hold new, resumed and forked conversations open across
the control response and check that tool updates follow their root registration.
Another opens two conversations and checks that all three processes receive
the reload and settings requests;
this is not a claim about unmeasured cross-process propagation in the real agent.
MCP login opens one interactive authorization flow on the control process only.
The agent owns its stored credentials; Reload in Extensions sends the existing
reload verb to unfiltered conversation processes (the shared-process rule below
now holds reloads while any filtered conversation remains open). Whether a running real agent process
re-reads a newly stored credential on reload remains unmeasured.

A conversation process that fails reports `session/detached` for its own roots,
clears their live handles and holds their queued messages. It leaves the other
roots and runtime health alone. Delegated registrations and approvals are
forgotten with their root, so a replacement process must announce each child
afresh. The host's existing resume barrier reopens the same stored conversation and reapplies frozen attachments; membership and the
host transcript survive. Full runtime shutdown also stops in-flight starts,
so an opening that loses that race cannot leave a new owner behind.

The regression starts and closes three conversations while another turn stays
active throughout, checks the closed helpers exit, and then interrupts the
working turn deliberately. The production-host fake rig also checks the Seat
rest boundary with another Seat still working, plus reopen and idle reads.
The remaining parts of #1418 are implemented by native server narrowing and
passive process observations below.

## One Codex process per account, shared by every seat

This reverses the process model of [Finished conversations recycle their own
processes](#finished-conversations-recycle-their-own-processes). What that entry
measured still holds; what it concluded from it does not.

**Why a seat had a process of its own.** `thread/unsubscribe` answered
`unsubscribed` and one second later the thread's tool child was still alive, so
the only way to free a finished seat's helpers while other seats worked looked
like ending the process that held them. Each root conversation therefore got an
app-server of its own: on a desk with three Teams and two accounts that was five
processes, each busy one with its own launcher and helpers, and one more for
every seat started.

**What the longer measurement showed.** The probe ended after one second. Run
for a minute on codex-cli 0.160.0 (an isolated `CODEX_HOME`, a loopback provider
that answers a real turn, no account, and a synthetic tool server that starts a
child of its own), one app-server holding three threads did this:

- A thread unsubscribed while idle was closed by Codex sixty seconds later:
  `thread/status/changed` to `notLoaded`, then `thread/closed`. Its tool server
  and the child that server had started both exited. The other threads' helpers
  stayed.
- A thread unsubscribed while its turn ran stayed loaded and the turn finished.
  Another seat's turn finished normally while the first was released.
- A resume inside the minute (at 5 s, and again at 57 s) answered with the same
  loaded thread, started no second set of helpers, and the thread was still
  loaded after the minute. A resume after `thread/closed` loaded it again with
  fresh helpers.
- A seat whose agent spawned a sub-agent (the loopback provider answered the
  turn with a `spawn_agent` call) had two loaded threads, and two sets of
  helpers. Codex subscribes the parent's client to the sub-agent without
  announcing it, so it is never unsubscribed and idle: the roots closed at
  sixty seconds and their sub-agents were still loaded, with their helpers, when
  the probe stopped watching forty seconds later. Unsubscribing a sub-agent
  directly answered `unsubscribed`, and it closed with its root: no thread and
  no helper was left. `thread/read` names a sub-agent's parent.

Not reproduced: the refusal a resume gets in the instant of the close, whose
words ("thread … is closing; retry thread/resume after the thread is closed")
are in the binary and played by the scripted fake, and how long a real tool set
takes to exit. [`script/probe/mcp-release.mjs`](../script/probe/mcp-release.mjs)
now waits for the close and reports what exited with it,
[`script/probe/subagent-release.mjs`](../script/probe/subagent-release.mjs)
records the sub-agent case, and
[`script/probe/seat-processes.mjs`](../script/probe/seat-processes.mjs) counts
the processes and resident memory N seats hold.

**The rule.** One `codex app-server` per account, per `CODEX_HOME`, however many
seats and conversations the account carries; two accounts are two processes.
`CodexRuntime` owns it directly, and the per-conversation layer is gone. What
differs between seats is a parameter of their own thread, never of the process:

- *Working folder.* `cwd` and the writable roots go with `thread/start`,
  `resume` and `fork`, and the sandbox is judged per thread, so a seat's lane
  checkout confines it in the shared process as it did in its own.
- *Lane environment.* The six values travel as the thread's `shell_environment_policy.set`
  configuration (never as process environment), are held per thread, and a
  resume or fork carries its own thread's values.
- *Per-seat settings.* Model, effort, sandbox, approval policy and model route
  are thread parameters. The process carries only the account's: its home, its
  `-c` overrides and the desk's own environment.
- *Isolation.* Stopping a seat is `turn/interrupt` and `thread/unsubscribe` on
  its own thread. Neither names another thread, so no other seat's turn, helper
  or approval is touched; the test holds three turns open and stops one.
- *Accounts.* Auth and limits stay per account, because the process is.
- *Finishing a seat.* Closing the handle interrupts its active turn before
  unsubscribing the thread, while completion and approval events are still heard. Codex closes
  it after its minute and the helpers go with it; the runtime counts the
  closed handle from the moment it asks for the unsubscribe, not from its
  answer, until `thread/closed` arrives — a close Codex makes at once can be
  read in the same chunk as the answer — and does not announce that close
  or its `notLoaded` status back to the desk, which asked for it. The
  sub-agent threads it left loaded are found among the loaded threads by their
  parent; an in-progress child turn is interrupted before its thread is
  unsubscribed, with each read and stop bounded to two seconds and errors
  ignored. This replaces what a process of its own used to do by exiting;
  a thread a session here holds, or another seat's, is left alone. A
  seat opened again inside the minute subscribes the same loaded thread; one
  opened while Codex is closing it waits for `thread/closed` and asks again. A
  reopened active thread recovers its in-progress turn from `thread/turns/list`,
  so it can be steered and interrupted without another `turn/started`. A turn
  notification arriving during that read takes precedence over the snapshot.
  Reopening the root abandons its old descendant sweep, including reads already
  in flight; each unsubscribe also checks that the descendant has no live handle.
  A thread started for a conversation that never registered is unsubscribed
  the same way.
- *The process failing.* A crash or a restart for a new build is the account's
  event: every conversation it held is detached with `session/detached`, the
  restarted process starts empty, and the host reattaches each seat through the
  resume path it uses after the desk itself restarts. Five consecutive restarts
  exhaust the crash budget; a process that stays ready for a minute refills it.

**What it costs.** One process failing now takes every seat of that account's
running turns with it, where a seat's own process took only its own. A finished
seat's helpers live for Codex's minute rather than ending with a process, which
bounds them to the seats released in the last minute and not to every seat since
launch. A close the process never answers (the unsubscribe times out after two
seconds) leaves that thread's helpers until the process rests or restarts.
Closing a pane asks its running turn to end before unsubscribing; a Flow
Stop or a budget stop uses the same close path.
Closing reuses an interrupt already sent for that turn and accepts the process's
"no active turn to interrupt" refusal as completion. Turn notices heard during
the start request take precedence over its reply. An interrupt request and
the subsequent wait for its completion notice each have a two-second bound;
a missing notice after an acknowledged stop does not prevent unsubscribe.
Other interruption failures keep the handle subscribed for retry.

**Reload and a frozen native-server selection.** A Seat keeps the tool servers
it opened with across a Reload. The choice is (a): hold the account's reload
while any open conversation has a frozen selection, including an empty one.
Extensions › Reload reports how many conversations hold it and asks the person
to close them, then try Reload again. Plugin installation has the same hold:
installing can start new tool servers on existing threads, so the install is
refused before it changes configuration while filtered handles remain open.
The person retries after the last filtered handle closes; no deferred reload runs unexpectedly. Conversations
opening hold both operations. Tool changes are serialized, and an opening
that follows an in-flight Reload or installation waits for the admitted
changes to finish before reading configuration. A change that fails reports
its failure to whoever asked for it; the changes and openings queued behind
it go on. Closing and resuming a filtered
Seat rereads native configuration and reapplies its frozen list.

**Where a separate process is still called for.** A frozen selection uses the
reload hold above and does not require another process. What still ends the process is the
account's: the idle rest when nothing is open, a crash, and a restart for a newly
installed build. A future need for a process of its own (a configuration Codex
only takes at launch, say) is named here before it is built.

The scripted fake plays the measured behavior: it closes an unsubscribed idle
thread after `FAKE_CODEX_UNLOAD_MS` (the minute, unless a test shortens it),
never one with a turn running, kills that thread's helper, announces
`thread/closed`, and refuses a resume that arrives mid-close. Two gate files let a
test hold the close open instead of racing it.

## One family of tables

Tables, lists and settings rows centre the face and the control on the whole
row, however many lines the copy takes. This reverses the first-line pinning
recorded in ListRow and Settings: it needed separate height boxes and negative
vertical nudges and made controls float above the other cells. One centre
survives a wrapping sentence and gives every arrangement the same anatomy.
The system, catalogue and preview change together; individual screen content
follows separately. The windowed Git pitch and its table-row button stay 26px.

Each decision has its own token. Values are comfortable / compact; unchanged
values apply to both. To roll back a token independently, set it to the value
in this table's rollback column in both density scopes. To restore the previous
anatomy, revert this commit, including the alignment census's row-centre rule.

| Token | Value | Rollback |
| --- | --- | --- |
| `--hd-table-head-h` | 40px / 32px | Set back to 32px. |
| `--hd-table-head-size` | `var(--hd-text-sm)` / `var(--hd-text-xs)` | Set back to `var(--hd-text-xs)`. |
| `--hd-table-head-ink` | `var(--hd-secondary-foreground)` | Set back to `var(--hd-muted-foreground)`. |
| `--hd-table-row-min` | 56px / 40px | Revert this commit; previous cells had no shared floor. |
| `--hd-table-row-min-bare` | 44px / 32px | Revert this commit; previous cells had no shared floor. |
| `--hd-table-cell-x` | `var(--hd-inset-row)` / `var(--hd-inset-dense)` | Set back to `var(--hd-inset-dense)`. |
| `--hd-table-edge` | `var(--hd-card-padding)` / `var(--hd-inset-row)` | Set back to `var(--hd-inset-dense)` for tables; revert this commit for the former separate row insets. |
| `--hd-table-face` | 32px / 24px | Set back to 24px for table faces; revert this commit for the former private 34px settings tile. |
| `--hd-table-face-radius` | `calc(var(--hd-face-radius) * 4 / 3)` / `var(--hd-face-radius)` | Set back to `var(--hd-face-radius)`. |
| `--hd-table-lead-gap` | `var(--hd-space-3)` / `var(--hd-space-2-5)` | Set back to `var(--hd-space-2)` for tables; revert this commit for the former 24px settings gap. |
| `--hd-table-name-size` | `var(--hd-text)` / `var(--hd-text-sm)` | Set back to `var(--hd-text-sm)` for table names. |
| `--hd-table-fact-size` | `var(--hd-text-xs)` | Revert this commit; the former value was already 12px. |
| `--hd-table-sentence-size` | `var(--hd-text-sm)` / `var(--hd-text-xs)` | Set back to `var(--hd-text-xs)` for lists. |
| `--hd-table-line-gap` | `var(--hd-space-0-5)` | Set back to zero for lists. |
| `--hd-table-end-gap` | `var(--hd-space-3)` / `var(--hd-space-2)` | Set back to `var(--hd-space-2)`. |

## Messages follow what caused them — 2026-10-04

Runtime information arriving at launch is neither a failed action nor a reason
to interrupt a conversation. Its structured facts belong in the Inbox, while a
notice scoped to one session belongs in that transcript. Only user-action
results open toasts. Standing conditions retain the existing policy and outlets.

Runtime information is retained in host preferences before clients connect.
Content keys are exact serialized class, kind and content, independent of event
identity and time. Occurrence IDs make replay idempotent; repeats update count
and last time without resetting read state. Cleared information keeps its
content memory, so another runtime start cannot raise it as new. Kind-level
mutes remain available in Notifications and the expanded Inbox row. Counts
outlive the bounded retained history, so muted traffic cannot reset a visible
row’s count. Older queued events do not recount retained startup information.
Windows offer individual runtime occurrences to the host, which merges them
with its current read, clear and mute memory; a cached window cannot replace
that memory while receiving background messages. Every merge, including a replay
or a refused occurrence, returns the current Inbox and policy to the window.
Reads, clears and policy edits carry their prior snapshot so the host applies
only the changed rows or kinds, retaining other windows’ edits. A late response
cannot undo a newer local action.

For a standing Inbox row, `id` names the condition and `at` names its
occurrence. Content-keyed runtime rows instead keep the same row as their
count and last time advance. The host keeps the latest standing occurrence
time after a row is cleared:
the same or an older copy stays cleared, while a later occurrence is admitted
unread. A read or clear from a window whose snapshot predates that occurrence
cannot change it. These receipts are host-owned and bounded, with live rows
retained ahead of recent cleared ids. If a cleared receipt is eventually
evicted and its kept key has also been released, a very delayed insertion can
be admitted again.

Host-created transcript notices survive richer reads of their own turn and
unmatched synthetic notice turns survive cold reads. They never get copied
into unrelated fork turns or preserve work turns removed by rollback. Repeated
conversation updates are counted within the turn they accompany.
Scoped notices heard before registration wait under the runtime and conversation
id until real metadata arrives. The pending lists keep the newest 20 notices per
conversation and the newest 100 conversations, dropping the oldest at each
limit. The host folds them into registration and cold snapshots, so a window
that missed their arrival still receives them. The window uses the same
pending-notice fold; content already counted in a host snapshot is not counted
again. Reads keep a synthetic notice turn only while its items are absent from
the real turns, so its old row cannot return after it moves.
Retrying errors preserve live state; an error already carried by a failed turn
uses that turn's existing explanation.

## A comparison gates the subject its review selected

*Issue #1382.* A judge could select one attempt while raising blockers on
another, and the keep step waited forever on work nobody would repair.
The evidence guard already selects the one subject every required reviewer
chose; the findings gate now uses that same selection. It subtracts only
readable, locally raised blockers attributed to the unselected checkouts.
A selected subject’s blockers, findings from elsewhere, damage and pending
exceptions still hold the rule.

The alternative was to close the other findings as “not kept”. A selection
is about which attempt continues, not whether a claim was correct, so the
findings stay open. The accepted route’s durable review evidence explains
**Not published** in their list and detail; no new lifecycle event or verdict is
invented. An ordinary single-subject review excludes nothing.
The explanation is tied to the claim’s raising review round and immutable
checkout, including advisory claims outside the frozen blocking set. Later
reviews of the kept attempt do not replace that accepted selection. The open
list and any open detail reload when a route’s evidence changes, while
routine Run updates keep their paging positions. A detail keeps the person's
typed reason and discards reads superseded by that selection. Downstream
gates honour the same accepted selection even after their dependency walk
contains only the kept attempt.

A reviewer can also correct a mistaken claim before finishing its raising
card: a reasoned withdrawal is allowed there. Confirming or rejecting a
repair still needs a later review of the raising Agent. The same ownership,
revision, sequence and open-card checks apply to both paths.

## A runtime wears the face shape — 2026-10-05

> Superseded in part by [Round is someone, square is a thing](#round-is-someone-square-is-a-thing):
> faces are now round by default and square when chosen (`--hd-face-radius`
> in `tokens.css`). A runtime still wears the face shape.

The owner chose the face shape for runtimes: a runtime is who does the work
in these lists, and one meaning keeps one shape everywhere. Settings,
setup, Add a runtime, gateway rows and the runtime card all follow the
person's Faces setting. At the time, square corners were the default and round
was chosen; the superseding decision above makes round the default and square
the choice.
Accounts keep their rings; plugins, skills, files and sections keep their
square tiles.

**The rule:** a runtime is a face, and its corner comes from the Faces
setting wherever its mark appears.

## Bare Settings rows keep their own block inset — 2026-10-05

A row without a description, mark or face uses 8px block insets and the
ordinary 12px inline edge. A 28px button then composes to the table family's
44px bare pitch; the 12px block tier would make it 52px. In the synthetic
Appearance page, switches measure 44px under either tier, while segmented
controls measure 46px at 8px blocks and 54px at 12px blocks. The floor is not
a ceiling: a taller control or wrapping content can grow the row.

The full-row and bare-row predicates name the same three slots. A face without
a description is still a full row, so its tile keeps the 12px tier in both
densities. The container-inset guard checks both padding and visible content
for each predicate; no row is omitted and no tolerance changes.

Roll back: remove the bare-row padding override and return all Settings rows
to the row inset tier, accepting the resulting larger control rows.

**The rule:** only a Settings row with no description, mark or face earns the
8px block inset; every Settings row keeps the 12px inline edge.

## Library gives the identity room before comparing columns — 2026-10-05

Content-sized State and Loaded by columns protect their facts but can spend
almost all of a narrow table's width. The four-agent preview uses 283px for
those columns; at a 720px Settings window, the list is 378px wide and Skill
had only 95px including insets. At a 900px window the list is 558px wide;
even balancing the remaining description measure left a two-word line.

Below 600px of list-container width, the skill list (now Customize's, then the
Library's) therefore uses the table family's
list rows: name and command on the title line, a two-line wrapped description,
state on the meta line, and whole loading faces and the chevron in the trail.
The definition keeps the full description one click away. At 600px the table
has about 293px of identity text beside those trailing facts; the identity
cell also keeps a 192px floor. This reads the container, like Teams, so both
the standalone Library and the Settings skills page it then had responded to
their own space; Customize's list does the same.

In that earlier Library repair, the header's markup, relevant PageHead styles
and Settings reading measure were unchanged from main; its narrow blurb was
pre-existing and outside the repair. #1424 later changed the header's wrapping
and text basis.

Roll back: remove the container observer and narrow ListRow composition from
SkillList/SkillRow, accepting the former crowded identity column.

**The rule:** switch a comparison to its list form before trailing facts
consume the width its identity and sentences need.

## Context authorship is recorded beside the transcript

*Issue #1181.* The desk’s marked context wrapper is also text a person can
paste. Its marker identifies a layout, not who wrote it. Each newly sent text
part records the length of the exact prefix the desk composed beside its text;
zero records that no prefix was added. Adapters carry that boundary into the host’s
own transcript, and richer runtime reads retain the recorded content even when
the runtime has already folded its wrappers. The window, queue and
hand-off reader all use the protocol’s same prefix parser with that record;
transcript search, the conversation rail and session summaries use its typed
text view. A second marked block after the recorded prefix is still the
person’s words.

Agent-owned history and older desk transcripts have no such record. Their
readers keep the start-anchored layout rule as a compatibility fallback, and
never infer a new provenance record from that text. This lets the host remember
what it composed without modifying the agent’s own history.

## One canvas interaction engine for Flow drawings

*Owner decision: 2026-10-05.* The builder uses React Flow as its interaction
engine, behind the lazy `FlowCanvas` pattern. It owns pan, zoom, selection,
dragging and pointer connections; every visible card, edge, label, control and map reads
our design system and tokens. The upstream attribution stays visible.

The architecture gate permits the engine and its base stylesheet only in
`design/patterns/FlowCanvas/Engine.tsx`. The public pattern has its own graph
and callback types, so importing it does not load the engine. The caller owns
its document and supplies positions, including the existing `flow-layout`
coordinates. The Run drawing scales the layout pitch from its rendered card
box and the layout's exported gaps, rather than treating the 176×68 layout box
as the rendered card. A Run supplies its state slot, with `flow-overlay`'s vocabulary;
failed and skipped are also available to a caller with those recorded facts.
The first drawing is centred at 100% when it fits; a narrow container shrinks
it to fit. Edits keep the viewport while any earlier step survives. Explicit Fit recalculates the viewport up to 100%; automatic resize keeps the current zoom when the drawing still fits.
Read-only plans retain selection and navigation but have no edit affordances.
Keyboard connection belongs to the builder dock and will arrive in a later
change; it is not part of this pattern.

Since 2026-12-23 a Flow that is only read (a plan's picture, a Run's graph) is
not on the canvas: it is laid out at the width there is and never zoomed. The
canvas draws the builder and a Flow whose steps hold controls.

## ACP sessions release what they opened

An ACP handle used to disappear only from the adapter's map. The peer kept its
session and its children until the whole account process stopped. A catalogue
probe was another retained session. Measured without prompts on 2026-10-06,
eight sessions through the bundled Claude bridge left ten processes and about
2 GB resident after close; the adapter now leaves the one bridge at about
133 MB. The measurement uses an isolated home and synthetic keys, never a turn:
[`acp-session-processes.mjs`](../script/probe/acp-session-processes.mjs).

The negotiated `sessionCapabilities.close` chooses the lifecycle. A peer that
declares it serves every conversation of its account on the same connection;
closing a handle asks `session/close` with a three-second deadline. A refusal
or timeout is logged and drops the local handle; a failed opening keeps its
original error, and a stored archive mark remains successful.
The bundled Claude bridge already tears down its query and attachments there.
The Cursor bridge now cancels and waits for that session's turn, removes its
transient tool/config folders, and keeps its durable chat and the shared start
gate. Neither close names a sibling.

A peer with no close method normally gets a connection per live session, beside the
account's session-free control connection. Close reaps that connection's process
group. A failed worker detaches only its session; restarting or disposing the
account reaps all workers.

Gemini CLI is the measured exception, declared by the known-agent table's
`sharedSessionProcess` policy and applied through the same overlay to existing
and newly registered rows. The first implementation multiplied its process
families, taking eight unprompted sessions from about 0.5 GB to 4.1 GB. The
repair keeps one shared family: measured on 2026-10-06, one, three and eight
open sessions have two processes at 464, 474 and 485 MB. Closing the last
handle reaps the whole family, leaving zero processes. Concurrent session
opens, resumes and catalogue reads hold that release until they settle.
Closing one session cancels only its turn and abandons its approvals; siblings
keep their handles. Without a release verb, its closed sessions and probes
remain in the peer until the last handle closes. This is a deliberate limit,
not a claim that a shared peer can release one session while another works.

Catalogue readers and nearby draft picks share a probe for five quiet seconds,
then release it. Stored-history reads also retain their temporary handle for
five quiet seconds and return the transcript before resource teardown; an
explicit resume takes ownership and cancels that release. Draft picks
and model/command declarations remain cached, and fresh option reads do not
replace the composer's picks. The existing host release seam rests finished
Seats; personal conversations also release after ten quiet minutes, with turns,
approvals, queued input and running tasks protecting them, and so does a
conversation the agent has taken no prompt in: an agent that stores a
conversation at its first accepted message lists nothing for one that has none,
so releasing its handle would drop the only way back. Only a turn the agent
took counts. A first prompt it rejected leaves a failed turn on the record and
nothing in the agent, and a warning given while the conversation opened is the
host's own, so neither lets the handle go. The host cannot tell a prompt the
agent rejected from one it took and then stopped on, a limit say, so a failed
turn is counted as not taken: the cost is a handle kept until a later turn
succeeds, never a conversation that cannot be reopened. Keeping it live has a
second cost: an agent process stops for idleness only while no conversation
holds a handle, archived or not, so one kept this way holds its agent process
open until the agent takes a prompt in it or the person closes it. Releasing it
as soon as the agent lists it would need a listing, which not every agent has,
so it is not done. Archiving a quiet resumable
conversation releases its handle through the same release and the same quiet
test. Archiving preserves working turns,
approvals, queued input and running tasks for the normal quiet sweep.
Closing a pane lets go of its handle at once, whatever is happening in it, and,
for an agent that can reopen the conversation, holds its picks the way a quiet
release does.
Reopening waits for close, then loads the same
agent-owned history; a quiet release, and a pane the person closes, hold the
conversation's option values and reapply changed picks before reopening it to a
client or a send.
A held pick the reopened conversation has no place for, such as a control the
agent now greys, is dropped and logged rather than refusing the reopen; the
picks are spent once tried, and a reopen that still fails closes the handle it
resumed.
Transient history handles keep the stored row's status and timestamps and do
not request a shared last-handle stop; the host owns that idle interval.
A stale close cannot release its replacement. A shared
last-handle stop publishes idle state and its cleanup barrier before awaiting
exit, so host callers wait for restart. Passive process counts include both the
control connection and every live session worker.

**The rule:** share an account process when the peer can release a session;
otherwise bound processes to live handles and reap their groups when released,
except where measured process cost requires the shared, last-handle policy.
Scripted ACP and bundled bridge tests prove release, resume, sibling isolation,
probe cleanup and worker failure. The installed-agent measurements cover opening
and closing only; they do not claim anything about real prompted turns.

## Native server narrowing is separate from approved attachments

Measured on 2026-10-06 with 0.160.0 by
[`script/probe/mcp-selection.mjs`](../script/probe/mcp-selection.mjs): two
synthetic configured servers, an isolated agent home and no model turn.
Thread `config` overrides of the existing native server table, setting an
unselected server's `enabled` to false, started only the selected child on
create, resume and fork, including a server name containing dots. The readback's
null defaults are omitted because the override is converted to TOML; quoted
dotted override keys are rejected by this build. An unrestricted
concurrent thread still started both. Empty threads have no durable rollout;
the probe supplies a synthetic metadata/message rollout for resume and fork.
The production adapter also opens selected, default and empty selections
together, releases only the closed conversation's helpers, and reports zero
owned roots after an idle stop.
No real conversation or account is recorded.

An Agent's `runtime-servers` narrows only the agent's existing native
configuration. It cannot enable a disabled server or install a new one.
Omission keeps defaults; an explicit empty list suppresses them. This is not
phase 12's `mcp` attachment contract: approval, staging and exact attachment
readback retain their existing rules. Unsupported builds and adapters refuse
native selection. The measured capability starts at 0.160.0, rather than
claiming it on older supported builds by inference.

The list is frozen in the durable Seat record, not reread from an edited
Agent file on resume. Native configuration is reread on opening so new
unselected servers are disabled too. The [shared-process decision](#one-codex-process-per-account-shared-by-every-seat)
holds tool-server Reload while any filtered conversation remains open, preserving
its opening selection; close and resume applies configuration updates. Side reviews inherit the selection. A person's fork
of a filtered Seat is refused like a fork of a Seat with approved attachments.
Scripted helper-child tests cover concurrent defaults, release, resume, fork,
an empty selection, reload and passive process-root observation.

## Runtime cost is a passive snapshot

Adapters may report the process roots they own. The host reads PID, parent PID
and RSS only, once for the whole desk, with a two-second bound; it deduplicates
roots and descendants. This is resident memory, not unique physical memory;
shared pages may count more than once. Missing measurement is unknown, not
zero. An idle runtime reports zero owned processes without restarting.

The Runtimes page and its detail page poll while mounted. Recycling is an
explicit idle stop, using the same host barrier as the reaper, so new work
waits for exit before starting and no active conversation is interrupted.
An open handle, operation, read, terminal or watch prevents recycling; cached
catalogue and history remain available through the existing idle lifecycle.

## Max mode reports the saved flag rather than inferring it from a window

*Measured 2026-10-06 for #1311, cursor-agent 2026.10.01-e373342.* Three
one-word live turns used separate temporary configuration directories and
`--print --output-format stream-json --trust --mode ask`; each returned
`pong`, exited 0 and wrote back the selection shown below. No tools ran.

| Request | Saved selection | Saved `maxMode` | Saved `maxModeAutoEnabled` |
| --- | --- | --- | --- |
| GPT-5.2, Max on, `context=1m,effort=low,fast=false` | GPT-5.2 Medium; parameters `reasoning=medium,fast=false`, no context | `true` | `false` |
| Grok 4.7, Max off, `context=200k,effort=low,fast=false` | Grok 4.7 256K High Fast; `context=256k,reasoning_effort=high,fast=true` | `false` | `false` |
| Max off, `--model claude-sonnet-5-5-high` | Claude Sonnet 5.5 300K High; `context=300k,reasoning_effort=high` | `false` | `false` |

The first turn dropped the requested parameters but retained the saved Max
flag. Therefore a non-1M selection does not establish that the saved flag is
off. The other turns did not reproduce a 200K automatic enablement: those
requests resolved to 256K and 300K on this CLI and catalogue. That case
remains synthetic regression coverage, not live evidence. No billing read
was made; a saved flag reports configuration, not a measured charge.

The bridge reflects that flag after a turn while preserving a newer manual
choice. Automatic provenance stays an observation: it is shown in the model
menu and hover text and is excluded from saved preset preferences.

## An account change hands the reads in flight to a fresh read

[Account reads](architecture.md) are bounded: host calls through a registered
runtime share one read per account generation, each with a ten-second deadline.
When an account-change notice arrived while a read was in flight, that read was
ended with "Account changed during a read. Try again.", so that nobody was
answered by an adapter that began before the change and nobody waited on one
that never answered.

**What it did to a seat.** No caller retries that error, and the seat offer
reports an account it cannot read as the runtime being unavailable. A signed-in
Codex says `account/updated` once, on its own, between 0.36 and 0.90 s after its
app-server is up (nine runs on 0.160.0, `script/probe/account-notice.mjs`), and
the desk reads the account the moment it resolves a seat, which just after a
start is inside that window. The notice landed on the read and failed it: the
seat was passed over as `unavailable: its account could not be read — Account
changed during a read. Try again`, and a Flow could not seat Codex at all, with
a refusal that said only "No seat could be opened". The same resolution a few
seconds later was accepted. Reproduced on the real binary and the real home
through the whole host: a Flow dry run right after the start was refused five
times out of five, and accepted three times out of three with the change below.
An empty home says nothing, which is why a throwaway home never showed it. The
build before #1480 had no bound on account reads and so nothing to fail.

**The decision.** A change hands the callers of the read in flight to a fresh
read that begins after the notice. They are answered by something no older than
the notice, never by an error, and never by the older adapter, whenever it
speaks. That keeps what the bound was made for: one shared read per account
generation, the deadline on each, the older read's late settlement neither
releasing nor changing the newer one, and a teardown refusing the callers still
waiting. A change with nothing in flight starts nothing.

**What it costs.** A notice that lands on a read in flight starts one more
adapter read while the older one is still outstanding, as a fresh caller's
already did. A stream of notices would start one each; none does today, since
Codex says it once.

**Refused.** *Retrying in the seat offer.* That repairs one caller and leaves
`runtime/account` and every other reader raising the same sentence. *Ignoring
the notice.* It is how a sign-in finished in another window reaches this one.
*Reverting the bound.* Reads a client had stopped waiting for did accumulate,
which is what it was made to stop.

**Not measured.** A real change of account, a sign-in finishing elsewhere,
landing on a read in flight: the scripted Codex plays the notice from the
measurement above and nothing else. Whether Codex says `account/updated` again
later in a session, when another process refreshes the shared credential: it
was not heard in a run of about seventeen seconds, which says nothing about an
hour.

## Agents start by measured cost

Launching the desk starts only its default agent, in the background; the window
waits for no agent. Every live operation shares the existing start and idle-stop
barrier. Highlighting or choosing an agent, and opening its settings page, is
intent: it starts an agent whose last observed process readiness plus first-model
read cost at least 500 ms, or whose cost is not known. A cheaper agent waits for
its first live operation. No agent-name table decides the split; each start is
measured on this machine, with readiness and the first models answer kept apart.

The host writes display observations to `runtime-cache.json` beside `state.json`,
atomically, independently of conversation storage. Models, runtime and session
options, loaded commands, learned capabilities and account display fields remain
readable while the adapter is idle, including before its first start this launch.
Missing observations mean not known yet. A live answer replaces them and sends
the existing catalogue and account events. Account records keep only kind, name,
plan and whether the name is anonymous; no email field, sign-in payload,
credential, token or key is copied into this cache. Agent-owned authentication
remains in the agent's home or the credential broker. The account observation
also keeps only the permitted sign-in flow kinds, so restoring it cannot offer
a method forbidden by the last effective configuration. Descriptors are rebuilt
by the adapter; without an observed policy it offers no invented method. A live
read replaces the recorded policy along with the account display fields.

An ordinary extra Codex account's saved row is retained even when its home has no
credential file: a file's absence does not establish that another credential
store is empty. The host does not probe extra agents at startup to decide.
Its restored or idle account observation is unverified until a live read.
Explicit removal persists the row change before stopping its exact owner; if
the identity is unknown it neither signs out nor purges the credential home.
This preserves ambiguous accounts and can leave an unfinished row until the
person removes it. It does not establish isolation between provider stores.

Automatic catalogue refresh skips idle agents. An explicit refresh is intent and
still starts one through the host. File-based usage meters and process-cost
observations keep their passive reads. Resuming a conversation or opening a Seat
waits for current capabilities before making its live request. Sidebar hover
intent follows when the conversation index is integrated.

## Which DeepSeek key wins is declared per version — 2026-10-14

DeepSeek Harness (`dsh`) takes its API key from four places: a store it keeps
itself (`.credentials.yaml` in its home), the environment it was launched in, a
`.env` in the folder it runs in, and a `.env` in its home. HarnessDesk keeps its
own copy in the credential broker and hands it over as the launch environment,
so which of the first two outranks the other decides whether that copy is used
at all. The registry used to say the environment wins, and that was true.

It stopped being true in 0.2.1-alpha.3. Measured by running each build as
`dsh --profile acp` (how the `dsh` template starts it) against a fake
Messages-compatible endpoint on loopback that records the `x-api-key` it
receives, with its own `DSH_HOME` and `HOME` per run and no real key anywhere:

| Present | 0.2.0-rc.2, 0.2.1-alpha.1, alpha.2 | 0.2.1-alpha.3 |
|---|---|---|
| launch environment and `.credentials.yaml`, different keys | environment | **`.credentials.yaml`** |
| launch environment and home `.env` | environment | environment |
| `.credentials.yaml` and home `.env` | `.credentials.yaml` | `.credentials.yaml` |
| each alone | that one | that one |
| none | missing-credential error | missing-credential error |

The build before the change and the first one after are adjacent releases, so
the flip is alpha.3 and nothing earlier. Through HarnessDesk's own runtime
driving the real alpha.3, a broker key and a different key in the store gave an
account row of "Stored by HarnessDesk, handed to DeepSeek when it starts" while
the agent sent the store's key; the balance meter read the broker key's balance
for the same reason. Both now follow the build the host last launched.

So a source declares the build it moves on: `AcpSecretSource.outranksEnvFrom`,
set to `0.2.1-alpha.3` on the store and absent on the `.env` (`known-agents.ts`'s
`DSH_STORE_FIRST_FROM`, spelled in both places the secret is declared).
`secretReadOrder` splits the sources into those read before the environment and
those read after, by the version the host read when it launched the agent
(`launchedVersion`), compared with `versionAtLeast` — which orders prereleases
(`alpha.3` after `alpha.2`, before `rc.1`, before `0.2.1`), because the existing
triple comparison cannot tell these two builds apart. A version nobody read keeps
the older order. Presence detection (`whereSecretLives`) and the DeepSeek
balance meter use the same split, from the same version.

That version is only known once the agent has been launched, so it is also
remembered between runs (`launchedVersion` in the runtime cache, handed back by
`restoreObservations`): without it, the first balance read after an app restart
would use the older order while the account row, restored from the same cache,
already named the store. A desk that has never launched DeepSeek has nothing
remembered, so until its first launch both use the older order and then move
together; a balance read before that is kept for its normal few minutes. A key
in a row's own `env` is read by the meter and not by the presence check, as it
was before this change.

An idle account read rebuilds declared key accounts from their current sources
and that remembered version before returning saved agent identities. An account
restored from an older cache therefore gets the same precedence flags as a fresh
read, without starting the agent.

*The copy HarnessDesk keeps.* An account's kind says where the key in use
lives, and until now `externalKey` also meant HarnessDesk held no copy; the
key dialog's Replace and Remove were drawn only for `apiKey`. With the store
winning over a key HarnessDesk also holds, that left a copy nobody could
remove from the interface. The account now carries `storedCopy` in that case
(the key in use is read ahead of the broker's and the broker holds one), the
dialog keeps its stored-key controls for it, and the account page says the copy
"comes before" rather than that there is none.

*Why not make HarnessDesk's key win again.* The only lever is a profile overlay
that disables the agent's credential store, which is what its one-shot
`headless` profile does by default. That would also hide every other credential
the person saved there (other providers, sign-ins), and the agent's own store is
the agent's to keep.

*The one-shot `headless` profile does ignore the store from alpha.3*, as that
build's own notes say: with only `.credentials.yaml` present it exits with a
missing-credential error, where rc.2 read it. HarnessDesk never starts `dsh`
that way, so nothing here changes for it.

**Checked on the same builds and unchanged.** `session/resume` (the only way back
into a DeepSeek conversation: `initialize` advertises `list`, `resume` and
`close`, never `loadSession`) returns the configuration, replays nothing, keeps
the folder `session/list` reports, and the next prompt still carries the earlier
turns; HarnessDesk marks the reopened conversation `partialHistory` and numbers
its new turns apart from the old ones. `session/cancel` during streaming and
during a running `bash` call both settle the prompt as `cancelled`, which
HarnessDesk records as an interrupted turn, on rc.2 and alpha.3 alike; the
"Task stopped" wording in alpha.3 is the agent's own web client, not the wire.
The provider name `azure-openai-responses` is an internal API kind inside the
agent's own model catalog; HarnessDesk names no DeepSeek provider but
`deepseek-official`, which is unchanged.

**Not measured.** A real DeepSeek endpoint: every figure above comes from the
fake one, so what it shows is which key was sent, not whether the vendor
accepts it. Builds after alpha.3, which may move the order again; the floor is
the first build measured, not a promise about later ones. A key in a `.env` in
the folder a conversation runs in, which the agent reads between the
environment and the home `.env`; HarnessDesk does not look there, as before.
The key dialog's sentence that a key stored in this window "takes precedence"
over one the agent already has is still true of a `.env` and, on the builds that
read the environment first, of its store; it stopped being true for the builds
above when the store has a key. The account row now names the store and the
dialog keeps the copy to manage; rewording that sentence was a separate change,
made next.

*What the dialog says now.* A second flag, `Account.outranksHandedKey`, is set
whenever the key in use is read from a source that comes before the one
HarnessDesk hands over (`whereSecretLives`' `before` side, so the same version
test as the account row). It is a different fact from `storedCopy`, which is
whether HarnessDesk keeps a key at all: with the store first and nothing saved,
the account has no copy to manage, and a key pasted into the field would still be
the one the agent ignores. So the flag is set with or without a copy, and
`storedCopy` implies it. The dialog's summary then says the agent reads its own
key ahead of any stored here, and that one saved in this window is used only if
that is removed; the stored-key row says the same of the copy it is holding, and
drops "restart a conversation to pick up a change", which is false of a key
nobody reads; the account page's note says the key stored here comes after it.
The field stays open, because a key saved now is the one used the day the
store's is removed. Where the flag is not set, the sentences are unchanged.

## One notice, one layout (supersedes #1222's first-line rule)

Decided 2026-10-15. First-line pinning left a tile floating above wrapped copy;
the owner found it awkward, and eleven notice treatments disagreed on six
axes. Rule C puts tile, copy and controls on one centre for a single line.
With wrapped copy the tile centres on the complete text block, actions stay
beside it and the dismiss stays at the top-right. Three or more actions, or
a container under about 400px, put actions below at the right.

The shared notice uses the composer's neutral plate, edge, radius and soft
shadow. Danger adds a 3px left bar and red tile; success confirms a completed
requested action through a green tile only. Title and earned detail stack.
Hosts own standard (14px) or compact (13px) size; floating toasts alone take
the notice shadow. Content callers supply no presentation overrides.

Part 1 supplies the primitive, family API, success contract and one Notice
board. Existing host wrappers keep their signatures and presentation until
part 2 moves screens and enforces the new caller boundary. JobsBar narration,
Approvals, dialogs and field validation remain separate. The #1211 decision,
one notice, one outlet, still holds; this changes anatomy, never routing.

## Missing Team folders are measured by the host

A Team can outlive its checkout without leaving conversation history on this
desk. Session listings therefore cannot be the only evidence that a project
folder is gone. Room and Goal wire boards carry an optional `folderGone`
measurement, refreshed on lists and changes; one read shares the measurement
for every Team with the same root. A missing path or a non-directory proves
absence; a permission or I/O failure leaves existence unknown. These measurements
are not saved into boards or Goal documents.

The sidebar merges these facts with missing conversation folders. A missing
root earns no project row or Team row through a surviving clone's aliases,
and the gone-folders line counts each root once.
Forget silences that count without deleting Teams, Goals, receipts, boards or
history. Search and the Teams page still reach the Team. Measuring in the host
also works for unopened roots and needs no request per renderer row.

## New Team writes at edit access and hands publishing to the person

The first-time walkthrough in issue #1669 found that Write and review asked
for `publish`, which none of the shipping runtimes can enforce. On 2026-10-15
the owner chose B + D: the shipped writer and every repair run at `edit`,
Automatic passes over preferences without the required control, and an
independent reviewer reads the committed change. Approval opens a person card
naming the reviewed revision and the writer's branch context. The person
approves and performs the push and pull request publication before merging.
The writer may commit locally but cannot push or open a pull request.

Implementer's declared maximum stays `publish` for Flows that explicitly grant
it. This changes the shipped shape's grant, not the permission ladder or a
runtime's controls. Option C, allowing an asked-only limit with confirmation,
was not chosen: New Team still requires an enforced limit, including read-back,
for every agent it opens, in later rounds and after recovery too. An explicit
runtime choice that cannot enforce that access remains refused beside its row,
with a way to choose a compatible agent. Automatic uses the same strict plan,
so an earlier incompatible preference cannot block a later compatible one.

## New conversations start carefully, with defaults in General

For issue #1675 the owner chose D2 A and D12 A on 2026-10-15: a new
conversation starts at workspace-editing access and the runtime's recommended
model and effort, and those choices are available in Settings › General.
Adapters declare `recommendedValue` on their options. The renderer validates
and applies these before starting, resolving the model before its dependent
effort, without a model-name or runtime-id table. Explicit saved picks win;
recommendations themselves are not persisted as personal choices. Existing
conversations keep the settings their runtime reports.

General and the composer share the existing per-runtime draft preference
record. Choosing Recommended removes a saved value; changing the default
runtime uses the existing persisted runtime selection. The data, backup and
support sections stay where they are.

A model the person picks in their own running conversation becomes that
agent's saved pick for its next new conversation, the same as a pick made in a
draft (blind test round 15: a new chat went back to the agent's own default).
It is only recorded, not checked against the open folder: the next new
conversation validates its saved picks against its own folder when it starts.
A Team or Agent seat's pick, an open new chat's own pick and a pick still
being answered are left alone.

A permission level picked in a running conversation carries differently:
per project, and only a level no wider than the agent's own start (blind test
round 23) — see "A permission level picked in a conversation is the next
one's" below.

## 2026-10-16 — Project entry and finished Teams (#1675 D4, D5, D11)

The owner chose D4 A+B: **Open a folder…** in an empty composer and
**Open folder…** in the New session menu call the same folder picker as
Projects. D5 A keeps a finished Team under its project, with the attention
dot labelled **Ready to wrap**, until it is wrapped; the gone-folder rule
still applies. D11 A removes Agents and Plugins counts from sidebar rows
(Plugins has since moved into Customize, which has no sidebar count either)
and keeps those totals on their pages; the Flows row, added since, follows the
same rule, so only Dashboard's attention count remains. Part 2 item 8 earns
**Most used** only from recorded Flow starts; fresh desks list unused Flows
under **More Flows**. These entries compose the existing controls and state marks.

## Team runs use plain words and Wrap starts from the result — 2026-10-16

Issue #1675, owner picks D7 A and D8 A. A completed attempt keeps neutral ink
when one of its sub-steps failed: the failure count and the opened step retain
the fact without judging the successful turn. Board tool headlines use one
presentation table of plain actions, and their exact identifiers remain in
details. The messaging notice explains the effect in plain words. An agent's
own “Committed” verdict remains verbatim because it describes what it delivered.

A comparison counts the attempts actually recorded in its Run and says who
picked only once the pick is recorded. Wrap uses the same Run timeline's picks
and verified person-card merge receipt to prefill an editable line for each
attempt, with its card number distinguishing identical titles. A picked revision is Kept until a merge
is observed; the person's merged attempt overrides the referee's pick, and
the other attempt defaults to Not kept with an editable reason.
The existing receipt protocol still records that disposition as dropped. The
person reviews and can edit every field before confirming the wrap.

## The Library read carries where a skill came from, and the network is only asked when a person asks — 2026-10-16

An installed repository skill already has its public repository, ref, commit
and skill path in the Library manifest. `library/read` carries that recorded
origin on each non-hollow skill copy, so copies installed for different agents
can report different pinned commits before anyone checks for an update. Local
skills, MCP entries and copies without a valid recorded origin omit it.

Every read loads the local manifest again. An applied update therefore changes
the origin on the next read, while the existing comparison drops a check for an
older origin. Update results still belong only to the host lifetime in which a
person requested the check; a new host reads the origin without inventing a
check result.

**Rule:** the recorded origin is read from the manifest on every read; a check is only ever an explicit request.

## Empty board columns collapse; the badge counts everything

*The rails and their fold controls were replaced on 2026-12-23 by “Team pages say
each state one way”. The count and the order stand.*

The owner chose option B in [#1674](https://github.com/HarnessDesk/HarnessDesk/issues/1674)
on 2026-10-15. A finished Team showed Board 3 above four full-width empty
columns, while its three completed cards were outside the visible row.

The badge continues to count every card. Empty columns start as named rails
with zero counts, preserving their order and the existing keyboard expansion
and folding controls. Occupied columns retain their width; the all-empty board
retains one empty state. Below 600px of content width the compact list remains
the readable form. A horizontal Board keeps its token-backed scrollbar visible
at rest, so overflow announces itself before a gesture.

## One Permissions slot; plan vs act is its own control

Decided 2026-10-15 in #1672, option A. Permissions always occupies the same
composer slot and keeps the agent's own levels. Collaboration mode is a
separate control; an agent that offers no collaboration mode has none.

The adapter declares permission options with `_permissions`. A mixed list
also supplies `SelectOption.collaboration`: the existing `planValue` and
`actValue` that the collaboration control writes. The bridge supplies those
values on every declaration, including updates. No renderer match on a name,
a description or an agent id decides the split. Both controls write the same
underlying option id and its existing values; choosing a permission level
leaves planning, and choosing Act uses the adapter's acting value (the ordinary
manual mode when the agent is currently planning). There is no second stored
permission policy to reconcile with the agent.

While planning, Permissions displays the declared acting value that Act will
return to; Plan remains selected only in Collaboration mode. This display
projection does not change the agent's current value. The runtime cache keeps
both collaboration values so the same split is available before the agent starts.

The Permissions trigger names the slot and the selected level, including in a
draft. Only a genuinely absent permission option earns the missing-setting
placeholder. Model and effort take their natural width while space remains;
they fold with the toolbar when it runs out.

## A fetched skill is reviewed as a bundle before installing — 2026-10-16

Customize's (then the Library's) Add from GitHub flow pins a public repository revision and lets
the person choose skills and destination agents before the ordinary plan.
The plan lists every carried file and lets runnable or binary fetched files
be read as plain text. Those incoming files require an explicit acknowledgement
before Apply; ordinary local installs retain their existing confirmation.
The acknowledgement travels only on the operations whose files need it.
This keeps the review attached to the bundle the host planned and checks again
at apply, rather than treating a skill's definition as its entire contents.

## Pace forecasts earn composer space; Team waits also reach the Inbox

On 2026-10-15 the owner chose A + B for issue #1675 D3: a pace warning above
the composer waits until work has started in the desk and less than 15% of the
binding window remains. The named threshold is
`COMPOSER_PACE_REMAINING_PERCENT`; a turn in a held desk conversation supplies
the existing work fact, excluding history previews, without a new persisted
flag. The Dashboard retains the forecast at every remaining share. The Notice
primitive supplies the sentence stop between an inline title and its detail. Exhausted quota keeps its
existing behavior.

For D6 the owner chose yes: person cards, picks, approvals and questions waiting
in a Team also reach the bell's Inbox. The store reconciles live entries from
the existing Needs-you selector when `team/changed`, `goal/changed`,
`flow/execution-changed`, `approval/requested` or `approval/resolved` updates
the held facts, and when initial reads hydrate those same facts. A Team and
Run plus conversation and card or approval identify the row; repeated snapshots preserve its read
state. Answering or moving past a step clears it, as does ending or wrapping
the Run. Its destination opens the Team's existing view. Needs you itself keeps
its current presentation.

## 2026-10-16 — Board cards share their frame before another page uses it

The compact opening card is `BoardCard`, a design pattern over the shared
Button and Card. It owns the truncated identity, optional title aside,
attention detail and optional middle and footer slots. Callers retain their
own metadata and description ids. The Teams card composes it with its Run
path, unread dot, faces, project and age, preserving its DOM and appearance.
The public entrypoint exports it as `CompactBoardCard`, preserving the
existing work-board primitive named `BoardCard`. This establishes the shared
shape before a second page uses it; it adds no new tone, token or page behavior.

## First run always has a text box — 2026-10-16

> Superseded in part by [Conversations can start without a project](#conversations-can-start-without-a-project--2026-10-16):
> decision 3 is reversed; Send no longer waits for a folder picker. The other
> decisions stand.

Issue [#1720](https://github.com/HarnessDesk/HarnessDesk/issues/1720) found that
a fresh desk replaced its text box with a folder button. The owner chose:

1. Keep the enabled text box in every state and focus a fresh draft.
2. Put **Choose folder** in the composer's own toolbar, using the existing
   folder picker from Projects and New session. A chosen folder shows its
   name, truncating with its full path on hover; worktree choices remain.
3. Enable Send for text on a ready agent without a folder. Send waits for the
   picker: choosing sends into that folder; cancelling preserves the draft.
   No conversation starts without a folder.
4. Keep **What should we build?** and one line, **Describe a task, then choose
   the folder it runs in.** Remove history-source copy from the main pane.
5. Keep the installed-agent offer from #1673 in a compact row: names, small
   secondary **Add** buttons, and **Installed on this Mac** on one centre line.
6. Draft Details omits unknown permission and branch prose, even with a
   folder chosen, and omits an empty Plan card. **Not chosen** and **No usage
   yet** are facts worth showing.
7. Keep toolbar items on one centre line with the toolbar's spacing, checked
   at 1280 and 1600 pixels, with no height jump after choosing a folder.
8. The first screen names no CLI, editor extension or other history source.
   This supersedes #1673's history-copy sentence for both the main pane and
   sidebar. No reader remains for `presentation.historySource`, so its UI
   helper, adapter declaration and protocol field are removed.
9. The owner's second addendum removes the global sidebar empty-state block
   entirely, replacing the earlier zero-project-only wording. Projects always
   draws its heading, filter, options and +; individual projects retain **No
   conversations yet — ⌘N starts one here.** as their own row state.
10. The folder fact in Details shows the folder name, with the full path in
    its title, rather than shortening a path in the middle.
11. All drafts omit the unreported-permission line, including after a folder
    has been chosen.

This replaces #1675 D4's standalone empty-composer button while preserving
its shared-picker decision and #1673's registration behaviour. No new theme,
scratch folder, agent registration or sign-in policy is introduced.

## Updates are checked when asked and reviewed file by file — 2026-10-16

Customize (then the Library) checks recorded repository origins only when the person asks.
It shows the most actionable result on the row and the pinned and newer commits
on the sheet. Recorded origins remain visible before a check. Review fetches
each distinct source once and plans each runtime copy at the fetched commit,
which can differ from the commit an earlier check saw.

The existing plan lists added, changed and removed files, opens the definition
diff, and reads incoming runnable or binary files. Those files use the same
acknowledgement as an install; removed files need none. An edited copy carries
the host's reason and its planned backup. Check results live only with the host,
so a restart needs another explicit check; the ordinary read after Apply clears
results whose recorded origin changed.

**Rule:** nothing checks on a timer and nothing applies by itself.
## Ordinary pull requests run core CI; integration runs in the full tier — 2026-10-16

Per-PR browser shards competed with batch runs for the account's job cap.
Every reviewed change lands through a `batch/` pull request that already runs
full CI, so ordinary pull requests now run core checks only: build, typecheck,
Node tests and end-to-end, UI unit tests, UI tests and gates. Browser shards,
server-facing browser specs and native smoke run in the full tier: main pushes,
`batch/` heads, `full-ci` pull requests and manual dispatches.

The override lives at the `ci-changes.mjs` CLI output boundary. The shared
`planChange` and browser selection stay intact for local `check:push`, including
the impact map, reached and edited specs, PR matrix and duration table. Bounded
CI reports that local spec selection and reuses the existing intentional-skip
path for its required integration checks. Core CI, local selected specs and
the batch's full run together cover a change; ordinary green alone cannot land.

**Rule:** keep per-PR browser feedback local, and require full-tier evidence
before landing.
## Dashboard figures name their measure and their observation

On 2026-10-15 the owner chose all of issue #1675 D10. Overview calls the
ledger's total **Usage cost**, keeping its pricing basis in the title and its
chart selection in `aria-pressed`. Pace badges use the magnitude of remaining
allowance above or below an even burn, so the arrow and over/under word agree;
zero is on pace. Reports older than this window are labelled **From a cached
read**, rather than suggesting this desk read them hours before it opened.
The read note follows account scope and retains the oldest observation.

The adapter supplies a readable plan label beside the raw identifier; the
host carries both and the raw value remains available in the label's title.
Unknown plan types fall back to title-cased words without Self Serve.
**What is left** includes healthy accounts with reported limits. Its former
attention-only filter caused the missing account; there was no runtime-id
gate. Host reads already use runtime capabilities, and file-backed meters may
report limits even when a runtime cannot meter directly, so those reports
remain eligible too. The attention count still counts only plans needing it.
## Agent and model logos in their makers' colours — 2026-10-16

The owner compared the app with other agent desktops and found theirs read
better because their logos are in colour; every glyph in those apps is still a
one-colour line icon. The owner chose colour logos only, not a colour per
project. `BrandMark` draws the lobe-icons colour file where one exists and keeps
the one-colour drawing beside it. A stylesheet rule shows the one-colour drawing
on `[data-tint]`, `[data-color]` and `[data-off]` grounds. That keeps a tinted
face, an account ring or a signed-out seat in its identity's ink, and it costs
a second inline drawing per mark rather than a prop at every call site. A maker
with no colour file stays in ink. Codex's colour file loses its white app-icon
square and Kimi's white K takes `currentColor`; tests require each fix to still
find what it removes, so an upstream redraw fails a test instead of shipping.

## Reviewed changes collect on development; every merge to main is a release — 2026-10-16

> Superseded in part by [Development pushes run the browser specs their change reaches](#development-pushes-run-the-browser-specs-their-change-reaches--2026-10-16):
> a development push now runs the bounded browser selection as well as the
> core checks. The branch and release model stand.

CI and the account's job cap became the bottleneck: approved changes waited
hours for a batch. From the next release, reviewed changes land offline on a
long-lived `development` branch, one commit per change. Each push runs the core
checks, without browser or native jobs. A nightly dispatch at 11:00 UTC runs
full CI on development; failures are fixed the same day. Until the branch
exists, that nightly workflow quietly does nothing.

The release pull request from `development` into `main` always runs full CI.
It lands with a merge commit, preserving each change's commit on main; the
version bump happens on development before that PR. Every merge into main is
a release. Core checks on every push, nightly full coverage and the release
PR's full run keep the guardrails while removing per-change integration queues.
Main pushes, batch heads, the full-ci label and manual dispatches remain full.
`land-safe` defaults to squash and permits `--method merge` only for a
`development` head, retaining its reviewed-head, full-tier and stable-base checks.
## Registry browsing is a separate step; runtime brands keep one colour — 2026-10-16

Owner pick for #1675 D9: **A**. Add a runtime keeps the machine's catalogue
first and puts ACP registry entries behind **Browse more…**. A single MenuNote
says the entries are third-party and unreviewed. An entry's install and add
behaviour stays the same.

The same issue's Part 2 item 3 fixes identity drift: a runtime's presentation
brand selects one tint in the design system, wherever its tile appears.
Account ring preferences remain separate. Library's Loaded by tiles use a
token gap rather than overlap, keeping each runtime mark visible.

This supersedes the account-tint rule for runtime brand faces; account rings
and account badges still identify the signed-in account. Roll back by restoring
the inline registry list and account-derived runtime tints, accepting the former
identity changes between pages.

## Usage runtime series follow their faces — 2026-10-16

The owner's repair to #1729 keeps Usage's runtime table usable as its chart's
legend: brand tint is shared by each runtime's ranked face, legend dot, share
segment and bar. Resolve across the whole roster, reserving distinct brand
tints first. The first runtime with a tint keeps it; later duplicates borrow
the next unused roster tint for both series and ranked face. Plans faces,
account preferences, other pivots and the folded Other row retain their rules.
## Agent is a role; Runtime runs the conversation — 2026-10-16

For issue #1675 D1, the owner chose B: an Agent is a saved role such as
Implementer, Judge or Code reviewer. A Runtime is the program that runs a
conversation. The composer, Settings group, Library loaders, account and
history surfaces use runtime when they refer to `RuntimeInfo`. Runtime names
still come from its presentation and features from its capabilities.

The Agents page, Team roles, Seats, sub-agents and Library’s Declared by
filter keep their role meaning. This is a copy boundary; identifiers, wire
methods, protocol fields and file names keep their existing spellings.

## Rows share one highlight and floating surfaces share one motion

The visual refinement in #1733 uses the row's hover fill for keyboard focus
as well. A menu's arrow keys stay within its plate, so that fill is its whole
focus mark; a page row keeps the window's focus ring too. A refused menu row
remains in the keyboard path so its reason can be read, but it cannot run.
Pointer hover leaves it unlit, preserving the distinction between an action
and an explanation.

The model picker and context menu now use `floatingMotion`, the same entrance
and exit as the other floating surfaces, and row fill transitions use
`--hd-duration-fast`. The shared primitives own this policy so individual
menus cannot acquire a different highlight or cut in without motion.
The menu-state preview shows rest, pointer and keyboard states in both themes;
[the interface](interface.md#menus-and-row-focus) records the behavior and
[the design guide](design.md) records its shared styling.
## Navigation and choices stay usable while runtime reads settle — 2026-10-16

> Superseded in part by [Customize is the shared capability destination](#customize-is-the-shared-capability-destination--2026-10-21):
> Settings no longer lists Skills; skill management opens Customize. The
> stable-route rule still holds for the rows Settings keeps.

Settings always lists Skills and Extensions. A runtime may call its skills
commands and may have no extensions, but those facts describe its page and
hover text; they do not rename or remove the route while a window is open.
This keeps the navigation identical before and after the runtime read (#1675).
The old recorded claims about a runtime naming the rail row, and the page
repeating that word, are retired: the rail now names a stable route while
its page keeps the runtime's vocabulary. The one-line row claim stays pinned
to the updated route test.

The same holds for an agent with no extensions: Extensions stays the page the
person chose and says so, as Hooks does, instead of giving way to Runtimes.
The old redirect was read as a menu that ignored the click (2026-12-11).

New Team uses the same anchored choice menus as the composer. An automatic
seat reads the runtime chosen by its plan, without requiring an explicit
runtime change first. A model or effort choice pins that automatic seat.
Nested Escape belongs to the open picker before the dialog.

A choice menu inside a dialog portals into that dialog's content. Its popup
therefore shares the modal's stacking context instead of landing below the
modal viewport; the existing focus and Escape policy still owns dismissal.

Library does not list skill folders beginning with `_` or entries with only
empty definitions on disk. This is the owner's choice for #1675: omit them,
rather than select a broken entry first. The inventory keeps hollow-copy
diagnostics for cleanup and still lists an entry with a usable copy elsewhere.
Empty and whitespace-only definitions count as hollow. Descriptions in both
list and matrix, and in the reading sheet, use sanitized markdown so backticks
produce inline code.

## Development pushes run the browser specs their change reaches — 2026-10-16

Owner's decision: approved work lands on `development` by a Lead push, without
an individual pull request. Five consecutive landings broke browser specs
without prompt detection, so every development push now runs core CI plus the
same bounded browser selection formerly used for pull requests. Diff the
push's `github.event.before` against `HEAD`, fetching the before commit when
the shallow checkout lacks it, and compute theme metadata over that same range.
Prefer development's last full-run impact map, falling back to main's and then
legacy `ui-impact-map-<sha>` entries, to select reached UI specs, retain edited
specs and include server-facing coverage when reached. Save maps from clean
full runs on both branches under distinct
branch keys. Files the specs read, including the interface contract and shot
rigs, select the specs that read them through the suite's dependency graph.
Combine those readers with the mapped reach of UI source in a mixed change;
other docs-only pushes open no browser. A read narrows a file only when it is
the file's sole tie to the suite. UI package inputs, UI external imports and
global inputs keep broad coverage with their readers mandatory. Comments are
not reads, and an unread file under `script/shots/` selects no browser specs.

Global inputs, including manifests, the lockfile, UI build configuration,
protocol and assets, retain the four-shard cap even without an impact map.
The summary names the global input. After mandatory specs and recorded reach,
the cap fills in a deterministic rotation keyed by the pushed SHA, falling
back to the before revision, so successive pushes sample different specs;
the nightly full run covers the rest. A change to `.github/workflows/ci.yml`
or `playwright.ui-system.config.ts` instead runs every spec uncapped: these
rare changes alter how the suite itself runs.

A missing, all-zero or unavailable before commit runs every browser spec with
the bounded theme matrix, bypassing the selection cap rather than guessing at
the pushed change. An unreadable input graph, a missing impact map when one is
needed, or an unresolvable read does the same on a development push. A map whose
environment differs (protocol, client, UI configuration or root setup) still supplies
per-file reach for ranking: reached specs come first, then the four-shard cap
fills. Its summary names the environment mismatch and every deferred spec.
Other stale map evidence also ranks a conservative capped sample. Native smoke
stays full-tier only. Ordinary pull requests remain core-only as decided in
#1734. Main pushes, nightly/manual dispatches,
the development release PR, batch heads and the full-ci label retain their full
tier. Required check names and intentional-skip success stay stable. Push and
dispatch concurrency groups remain separate so a landing cannot cancel the
nightly full run. Each development push also has its own commit-keyed group,
so later pushes cannot cancel running or pending coverage of earlier ranges.

## A page title stands on the wordmark's line — 2026-10-16

A standalone page's title and the sidebar's wordmark are the same type, 20px on a 28px line, and they sat 18 to 20px apart: the page column began under the bar with its full 24px gutter, while the wordmark stands in a bar-tall brand row directly under the sidebar's top row. Two big names at nearly one height read as a near miss, the same flaw the guides report as an edge off its rail. Titles also disagreed with each other by 2px, because a head whose verb is 32px tall centred its title lower than a head with a smaller verb.

The title now shares the wordmark's line. Its head row is one bar tall (`--hd-bar-h`), the brand row's counterpart, and a page that opens with its title drops its top gutter, so both rows start at the bar's bottom and centre on the same line. The title, the wordmark and their baselines coincide, and the page's verb (Refresh, New Team) centres on that line too. Nothing hand-tunes a screen: `PageOptions` sizes the row and `Page` drops the gutter when its first block leads with that row, so every page built from them follows, including one whose head sits inside a toolbar (Teams).

Why the line rather than more air: the window already reads along its bars, and the content's first row is a bar-height row beside the sidebar's. The 6px between the bar and the title is the wordmark's own distance from the row above it, so the two columns open the same way. The title keeps its place when the sidebar is hidden, because the row is measured from the bar, not from the sidebar. Pages without a body title (conversations, canvases, a session or a Team with its subject menu in the bar) keep their insets.

## Conversations can start without a project — 2026-10-16

For #1727 the owner chose option A. This reverses decision 3 of #1721's
first-run entry: Send no longer opens a folder picker or requires a project.
The host creates a fresh dated directory with a short unique suffix inside
its chats folder, defaulting to `chats/` under `HARNESSDESK_HOME`. The renderer
never constructs that path.

The folder menu starts with **No folder**, which clears a prior choice while
retaining the draft. Its hover title carries the chats location. Managed chats
and conversations with unknown folders share one **Chats** group; an empty
group is omitted. Existing repository-state checks govern folder-only tools.

Settings › General exposes **Chats folder**, **Change…** and **Reset** through
the existing folder picker and host preferences. Changes affect only future
conversations. The host retains previous chats roots so existing conversations
keep both their original folder and their Chats grouping. New drafts and
hand-offs from a managed chat allocate fresh folders; the hand-off packet
retains its source location as provenance.

The host-created folder becomes the chat's open workspace before its first
layout is saved. A recent chat with a saved workbench restores that workbench
on launch; a recent chat with no saved workbench does not choose a folder for
an empty draft. Suggested tasks from chats request a fresh folder explicitly,
even when a different project is open, while tasks from projects retain their
sender's folder.

## A chats location never claims an existing project — 2026-10-16

The owner's repair to #1727 makes chat identity a record of folders the host
created, rather than a property inherited from a configured parent. Selecting
an opened project, or a parent containing one, is refused in Settings, including
when the location reaches it through a symlink. Changing or resetting the
location never broadens the recorded set; previous chat allocations keep their
identity. A pre-existing folder with a dated name is still a project.

Only the latest managed chat appears in recent folders, alongside the fifty
remembered projects. Settings' folder list, History's project choices and the
Flows catalogue exclude managed chats. Startup restores a chat only with its
saved workbench, regardless of read order; an explicit folder choice made while
preferences load takes precedence. Failed starts remove only empty allocations.

The draft's folder control refreshes Git facts when mounted. Recent entries
other than the first carry unread facts, so refreshing them preserves the open
repository's known state. Suggested tasks from a source with an unknown folder
keep the open project's folder; a recorded managed chat explicitly requests a
fresh allocation.

## The Library's skills page is cards under filter chips — 2026-10-16

> Superseded by [Customize is the shared capability destination](#customize-is-the-shared-capability-destination--2026-10-21):
> the skills page is now Customize's, its chips are All and Needs attention
> with the rest under Filter, and Matrix is the Runtime comparison view.

Skills open as compact cards with All, Needs you, One runtime and Nobody chips. Chips count all listed skills, while search, state filters and Agent declarations narrow together. Cards carry the runtime reach strip and at most one problem line; Matrix and the skill page retain the detailed comparison. Add skill groups the three existing ways to bring in a skill. MCP keeps its current page. Catalogue banners appear under Needs you even when that chip reads 0: banners describe the catalogue, while chips count skills.

ToggleGroup gained a `chips` variant, and BoardCard gained `marks`, `finding`, `detailLines` and a grid. Keeping this shape costs maintaining those shared contracts and both views over the same filtered rows, using the existing finding and update selectors. Toolbar owns the controls row. Choices remain local to the viewer, history stays at the foot, and empty regions carry a short title without a description.

**Rule:** a card carries at most one problem line, and banners live under Needs you.

## Orange waits on a person; blue is unseen Team news — 2026-10-17

A Team’s orange mark means someone waits on the person: an answer, an approval, a held queue, a Flow decision or another actionable board reason. Done cards whose only reason is “nothing checked” keep that column on the Board but raise no Team attention, with or without a Run. Ready to wrap is news, so it joins unread Seat activity and ended Runs under a blue mark, cleared by opening any Team tab. The existing Goal store owns last-seen and ready times so another window, a restart and the phone agree. Overview counts the same attention list it renders and gives unchecked finished cards a quiet count and Board action; no badge can ask for an answer its body does not show.

## Starting a Team says, beside each seat, what will load — 2026-10-17

The dry run already computed, for each seat whose Agent declares skills or MCP servers, whether every declared name would load when the seat opens — but the person read it only as sentences in the problems list, away from the seat they were about, and a seat whose declarations all load said nothing at all. Now the seats section draws one line under such a seat: it counts what would load, says the runtime’s defaults where the Agent declares none, and lists only the names that would not, each in the host’s own words; a refused seat says its refusal in warning ink on the same line.

The line is a rendering of facts the host already decided (`FlowPreviewSeat.attachments`), not a second decision: it adds no problem, removes none, and touches neither `startable` nor the Start button, wherever the seats section is rendered — the Start dialog, the dry-run report on a Flow page, a trigger’s preview and a saved Run again. A declaration of kind `notes` is neither skill nor server and stays out of the line entirely.

**Rule:** a seat's attachment facts sit under that seat; the problems list still decides whether Start is allowed.

## A Team opens on its recorded Work — 2026-10-19

The owner found that Overview, Run, Flow and Timeline hid one story behind too
many choices. Work now opens with the Run's frozen graph and recent activity;
Full record expands history in place. Tasks groups Board and Findings without
changing their ledger or actions, and Chat offers combined and Split layouts.
An explicit saved destination still restores. Run history and Receipt remain
secondary destinations, and a compact chooser selects a historical Run.

Approvals and questions belong in Chat or their own conversation, backed by
one request store. Work keeps one aggregate link; Chat carries the pending
count and warning light. A Team approval names its requester and links their
conversation. The composer stays visible below the card, retaining its draft
and recipients. Requests sit at the end of the scrolling Chat thread, so all
actions scroll with the conversation and cannot be clipped in a second dock. Human
task decisions remain marked in the graph with the existing task and inspector
answer actions. The selected Agent's actual glyph identifies each Seat without
a surrounding coloured tile, and generated duplicate role names keep ordinals.

## Teams follows work; Agents holds reusable roles — 2026-10-20

The owner asked what Teams contributes beside Flows and requested the same
visual quality for Teams and Agents. Teams keeps attention, working and
ready-to-wrap work together across projects. Its cards show a concise status
instead of reproducing an entire runtime refusal; one shared issue mark and
the exact Team details retain the full explanation, which remains searchable.

Agents uses a responsive role catalogue with source filtering and search.
Purpose and actual seating facts have separate places. Source paths and
shadowed copies remain in a deliberate disclosure rather than stretching the
catalogue between groups. This presentation does not change precedence,
permission enforcement, authoring recovery or the host's seating decisions.

Superpowers specs and plans are local working notes. Both corresponding
folders are ignored and untracked at the owner's request; product contracts
and verification evidence remain in the ordinary documentation tree.

## The client is open; the hosted service is closed — 2026-10-21

**Status:** only the wire exists so far: `packages/contract` and
`packages/crypto`, with their tests. The desktop does not connect to the
service yet, so what follows about sign-in, pairing and the seam is the intent
the wire is shaped for, not something built.

The desktop is MIT, and so will be everything in it that talks to a service:
sign-in as a public client (PKCE through the system browser, a
`harnessdesk://` redirect, the token in the keychain), the desk's Ed25519
identity and QR pairing, and the encryption of relay and push messages. The
protocol is open too — `packages/contract` and `packages/crypto`, with the test
vectors the phone must reproduce. What stays closed is the hosted service (accounts, relay
and push gateway) and the iOS app. [open-and-hosted.md](open-and-hosted.md)
says what the service can see and where secrets live.

This costs the service any reliance on the client: anyone can build another
client against the open protocol, so every limit, check and expiry is enforced
on the server, and no secret ships in the app. It buys a client whose
handling of keys and tokens anyone can read, and a service that can be audited
from its wire. A closed helper process beside the desktop was considered and
not built; the desktop's cloud code will stay behind one seam so that remains
possible, and the renderer never imports the wire (`pnpm layering`).

**Rule:** the client holds no service secret and the service trusts nothing the client says.

## Desktop account sign-in uses explicit browser approval and host polling — 2026-10-24

The desktop now connects through the shared cloud contract. This supersedes
this document's earlier PKCE/redirect proposal for the desktop: the host
signs a challenge with its own Ed25519 key, opens the system browser, and
shows the same short code as the approval page. The signed-in person must
approve the named desk. A forwarded URL cannot silently link a desk.

Only the host holds the polling secret, private key and desk session. The
browser keeps its own session; neither side receives the other's secret.
After approval the host proves its key again to obtain a renewable desk
session. An OS `harnessdesk://` launch is only a focus hint and carries no
account data. The desktop's existing keystore cipher protects keys, tokens
and cached profile data, with no plaintext development fallback for this
account. Ordinary local work and agent sign-in remain independent of it.

The seat and Settings › Account show the HarnessDesk identity separately
from agent accounts. Signing out revokes only this desk and its phone links;
linked-phone removal uses the desk's scoped authority. The Reachable from
your phone switch was first only a preference; the relay transport that makes it
work is recorded under "Phones away from home reach the desk through the account
relay" (2026-11-01). LAN pairing remains separately capability-gated in Phone settings.

## Lead window controls have bounded consent, requests and retries — 2026-10-18

Plan approval grants 24 hours of consent from the host clock. This bounds how long
one person click can authorize paid work within the held policy and budget. The
window projection carries the expiry and stops offering Resume after it lapses.
A fresh plan decision renews expired consent; Resume cannot extend consent.
The renewal transition below preserves the approved scope and admitted work.

Each window continuation requests at most 4,096 output tokens. This keeps the
up-front reservation and one response bounded, including when a provider could
accept a larger request. Budget admission still decides whether it fits.

The journal retains the newest 4,096 send receipts in admission order. Recent
retries return the first receipt without appending; an evicted key is a new send.
Eviction is part of the reducer, so recovery preserves exactly the same window.

A credential update is exclusive, so a key write cannot succeed before another
category refuses. Policy and budget caps may change together under one revision
fence. Both changes are validated and their cards checked for combined projection
fit on the journal queue before either is appended; each widening still has its
own reviewable card. This supersedes the earlier one-category authority rule.

The supervisor gives a send a 180-second deadline. Three transport attempts of
30 seconds and two retry waits of at most 30 seconds fit below it. On expiry the
host kills the child through the existing exit path, records in-flight dispatches
as uncertain and parks for a person instead of leaving controls behind a paid
request. The short control journal queue never awaits that request.

## Lead consent renewal preserves the approved contract — 2026-10-18

When the host clock reaches plan consent expiry, the journal re-offers the
approved plan as the next revision of the same card. Its contract, digest,
original journal position and admitted steps stay unchanged. The renewal event
is durable and replayable; repeated reads do not produce duplicate offers.
Terminal, budget-stopped and recovery-blocked threads do not offer renewal.

The window receives `decide-plan`, never an unusable Resume. Only a fresh
revision-and-digest-bound Approve grants another 24 hours. Renewal preserves
run identities, consumed rounds, reported spend and any tighter caps applied
since the original approval. It cannot replay a start or restore an older
allowance. Stale clicks still refuse. A declined renewal is recorded once for that consent
expiry and is not immediately re-offered by the next read. The bounded per-card
revision limit also applies to renewal. When another revision would exceed it,
or its replacement cannot fit the projection, renewal creates a fresh plan card id
with the same contract digest and leaves the old card decided. Other renewal
failures leave the last durable projection readable, including Settings and key
removal. A full 64-card table blocks renewal and records one durable
`lead-renewal-blocked` wait, so the banner explains why no decision is offered.
Repeated reads append nothing further. A terminal phase closes pending renewal cards.


New journals keep each card's first journal sequence separately from its local
revision counter, so replacement preserves its inline position. Checkpoints from
before this field retain only card order, not exact interleaving with messages;
their cards share the retained suffix’s last message position (or one when it is
empty). Stable journal rendering puts the message first, then all saved cards in
their original order, before every new message. Synthetic positions never extend
beyond the checkpoint sequence. New writes and full journal replay retain exact
positions. This supersedes the earlier maximum-plus-index migration, which could
interleave saved cards with new messages.

Policy saves compare mode and rules structurally, ignoring revision alone. An edit
that leaves effective authority unchanged is still stored as a tightening; only
equal values are a no-op. Widening and mixed edits still require a decision card.
An authority-neutral edit intentionally bumps the policy revision, making a
pending plan card stale and requiring replanning.

## Lead is a named conversation with settings in Settings — 2026-10-18

Lead uses the session window's shared shell, thread, Items messages, composer,
empty state and top-bar registration. Its decisions are assistant prose with
the question and actions in the same docked ApprovalDialog a session uses.
The old bordered decision cards and settings dialog are retired. All window-only
authority, revision/digest fences, consent renewal and credential rules remain.

There is one Lead. Its host-journaled name is Dex or Lex, default Dex, with one
LeadAvatar artwork slot. Choosing a name never widens or tightens authority;
its system prompt names it without changing its tools or allowances. Name,
Provider key, Allowances and Permissions live in capability-gated Settings › Lead.
A widening save links back to the conversation for the person's decision.
Bounded decision messages retain the chosen state after the dock is dismissed.
Name-only writes return a closed name receipt without resolving a provider key
or applying a stale-revision refusal. They grant no fresh thread or authority
facts; every full read and notification projection still runs the public scan.

The shared floating dock uses the sticky elevation token (10), replacing the
session's former literal elevation (5). Both conversations now follow that same
stacking contract. The composer frame is shared, and only the active conversation
mounts its decision dock. Programmatic decision focus keeps the session's
half-second typed-through guard; a deliberate pointer press clears it through
the next focus event or half a second, whichever comes first. Lead's banners
and decisions share the session's ComposerNoticeStack and composer gap.

Lead is a conversation root for design accounting too. Its component-owned
message renderer and session Items stay in the same measured screen family.

## A person can stop the Lead goal and begin another — 2026-10-18

Stop goal is a revision-fenced window operation. It first records the journal's
stop latch, then ends the Lead request process and stops its owned Flow runs
through the existing stop path. It never merges, publishes, pushes or removes
worktrees. The confirmation states that files and worktrees are left as they are.
Terminal predecessor waits put this action in their banner; other active phases
put it beside settings in the top bar.

The next explicit message starts a new logical goal only after cancellation is
acknowledged, all provider reservations have settled and recovery has no pending
or contested attempt. The previous goal's full budget ledger remains in the
checkpoint, including unknown spend; new consent and a new plan are required.
The bounded checkpoint retains 64 completed goal ledgers and refuses a further
reset rather than discarding accounting. Old messages and decision receipts stay
in the conversation. A budget stop on a goal still running cannot be cleared by
sending a message: the person stops the goal first. From 2026-10-22 any finished
goal, accepted, declined or stopped for any reason, begins the next one behind
the same fences. Before, only a cancelled goal could, so a thread whose goal was
accepted, or stopped at its allowance, refused every message for good.

## A Lead plan that could never be accepted is refused before its card — 2026-10-22

A plan is frozen only after each step's seats are checked the way its start will
check them: the same held preview a start redeems must hold every seat at its
role's ceiling, and the reviewer's provider must be readable and different from
the implementer's. Either failure parks the Lead with its own reason
(`lead-plan-unseatable`, `lead-plan-not-independent`) and offers no Approve card.
Before this, a live sitting approved a plan with the same agent on both seats; the
implementer committed and the review never opened, because the Flow's review
must be independent and the desk could not show it was. The person had approved
work that could never reach a result to accept. The refusal crosses the child
boundary as a code, like an oversized card, so the Lead process stays live.

## A Lead plan is a flow in its conversation, and trigger consent stays in the project — 2026-10-24

The approved plan is read in execution order through LeadPlanFlow, composing the
existing Timeline and its decorative connectors. Each step names responsibility
in role words, followed by Approve to start. No graph library or parallel plan
list owns a second reading order. The same pattern is exported, catalogued and
shown in the design explorer. Acceptance checks and limits remain below it.

The person can Accept and open PR from a reviewed result. The existing card
decision, revision/digest fence and shared pending lock own that fourth choice.
Push and branch-ownership requests use the same machinery; their prose states
why publication or reclaim needs the person. A followed PR keeps its linked
number, check/review status and ownership chip visible. Repair wording belongs
only to an active hand-back round. Event origin remains a small linked fact.

Triggers is a Settings Lead section: machine follow preferences have two
independent switches, both on by default. Project declarations remain files,
listed only when opens.lead is true and described by lead.summary from preview.
Opening a row opens the actual returned file; listing it grants no arm or edit
authority. There is no unsupported messaging-service row.

Publication preflight validates the real person gates without answering them.
The final journaled decision answers them only after publication completes;
otherwise the board change could invalidate the very card authorizing the push.
Writer-queue guards also ignore delayed child result invalidation during
publication and an old acceptance wait after the goal enters following. Origin
metadata carries the event action and repository subject; delivery identity stays
in the private origin key. The offline rig covers these races and ordering.

A delayed child refresh cannot replace or restore the result protected by a
publication that has started, including completion before its final decision.
The expected stale offer returns through IPC without ending the management
child. A new validated hand-back starts a fresh no-progress window; total round
limits, existing findings and stops remain in force. Person acceptance does not
consume the repair's chance to produce new evidence before independent review.

Host shutdown preserves a repair already waiting for CI as well as prepared or
running hand-backs. Its published head and unanswered acceptance round must
survive restart so a later green observation can offer the reviewed result.
Preparing a same-Team repair retires the owned run's earlier terminal observation
before the host opens its next round. Recovery then retains that authorized
reopening instead of contesting it as foreign work. Shutdown freezes usage reads
before their sources disappear; a new host rebuilds those readings before it can
admit work.
## Every git write goes through one gateway, and the host holds the credential

`Detached default PR selection belongs to the creating conversation.` When a detached conversation omits a PR number, view, checks, review and comment select only its intact successful creation records in the current pinned repository. Every recorded candidate is fetched explicitly and must retain its creation head; exactly one open match is required. Ambiguous or unavailable evidence requires an explicit number. Selection survives a host restart for the same runtime/session and does not transfer to another conversation. Attached and explicit selection retain their existing meaning, and detached PR updates remain refused. The host and repository remain pinned through the associated reads; lookup grants no write authority. The journal snapshot is serialized with repository work; network reads do not hold up other repository writes, and an interrupted caller schedules no further candidates after its current bounded read.

The git-gateway design reverses the shell-reach part of
[A pull request is published through the desk](#a-pull-request-is-published-through-the-desk-and-the-desk-signs-it).
A worker controls its checkout's remotes, URL rewrites, hooks and credential
configuration. Running a publication command there as the person lets worker
configuration select where the person's authority goes. One host engine now
serves Lead and Git plugin writes: it imports reviewed objects into a private
mirror, pushes to a host pin with a lease, and runs forge writes from host
state. Credentials are consulted by a host helper outside the worker. The
plugin retains signature composition and transcript references, through its
`forge: { publish, write }` capability. Ambient forge reads still use `shell`
and the person's gh login; moving the gateway credential is not a claim that
all agent-shell credentials have been isolated.

Steering needs three layers because no runtime guarantees a pre-execution
look at every native command. PATH stand-ins catch ordinary shell commands;
login-shell parsing and zsh profile shims preserve that route on the measured
surface. Native approvals and the Claude bridge's pre-tool callback supply
another opportunity. Completed concrete commands report afterward what
the earlier layers did not see. These are tested against fake runtimes, including a real login
shell and the bridge's SDK callback, not real vendor endpoints.
Generic ACP steering currently isolates a worker per conversation because the
protocol has no negotiated per-session shell environment; preserving caller
identity takes precedence over process sharing until that channel exists.

An outside head is never attributed. A commit's author is not its pusher,
and a command's exit code is not proof that a particular SHA reached a
particular remote. Only an intact successful gateway entry supports
attribution. Person-allowed own git triggers observation of the pinned remote
and remains outside. The outside-recording switch covers those observations
as well as other fetched outside heads; gateway writes remain recorded.

Five decisions settle it:

- **D1:** Ask each time is the steering default.
- **D2:** New branches and every rewrite ask; owned fast-forward updates can
  proceed without another push question. A matching steering approval can
  also approve the first push, but never silently approve a rewrite.
- **D3:** The host executes every gateway write and holds its credential
  path. Plugins receive forge verbs, not an executor.
- **D4:** The first approved push pins the repository per project; a worker
  origin cannot replace it.
- **D5:** A global setting has a per-project override.

The record journals before effects and hash-chains its physical lines. It is
kept in host state, not in a worker-controlled checkout. Interrupted forge
writes are not replayed blindly; recovered pushes require the matching remote
head and a recorded successful outcome before the Lead can adopt them.

## Lead probes its child runtime, and the desktop bundles a Node LTS for it — 2026-10-26

Lead's restricted child runs with `--permission --no-allow-net` and must never
start with network access. Which runtime runs it is decided by a capability
probe, not a version number: each candidate is started with the Lead's exact
flags and environment and tries a loopback TCP connect. Only a refusal by the
permission model (`ERR_ACCESS_DENIED`) passes; a connect that goes through, a
rejected flag, a crash, a mismatched version or a timeout fails with a short
reason, which the settings projection carries as `unavailableReason`, the
conversation shows, and the host logs once. Results are cached per binary path
and version.

**Why a probe.** A major-version check says what a release promised, not what
this binary does: Electron's Node, a distribution's build and a future release
can each differ from upstream at the same major. The probe asks the one
question the Lead depends on, network blocked by the permission model, of the
binary that will run it, and its answer is also the reason shown when it fails.

**Why a bundled LTS.** On the desktop the child ran under Electron's own Node
(`ELECTRON_RUN_AS_NODE`), and Electron 42 ships Node 24, which rejects
`--no-allow-net`. The app therefore carries an exact Node 26 release for this
child alone, fetched from nodejs.org at pack time, checked against a SHA-256
pinned in `packages/desktop/electron/lead-runtime.mjs`, and signed with the app.
Electron's own runtime is still probed first; the bundled copy is used only
when it fails, and goes away once the minimum supported Electron passes. Node 26
becomes LTS on 2026-10-28 and is supported until 2029-04, which covers the
releases the app will ship before Electron's Node catches up.

**Why not Node 25.** It has reached end of life. Bundling or testing on it would
pin the app to a runtime that receives no further fixes.

**The desk handoff.** Node 26 refuses a socket built on an inherited descriptor
above 2 without a network grant, so the desk no longer arrives as fd 3: the
child asks over a Node IPC channel, receives the connected socket as a handle,
and both sides close the channel. Anything else on that channel ends the child.

CI exercises the child and its probe with Node 26. The package's Node 22.19
floor remains unchanged and other CI jobs exercise Node 22.

**Rule:** gate the Lead's child on the probe's answer for the binary that will
run it, never on a version number; never start it on a runtime that failed.

## Account identity and LAN phone pairing have separate lifetimes — 2026-10-25

The account service stores a sealed identity per service origin and signs in
through explicit browser approval of a named desk and matching code. Account
sign-out revokes this desk; account deletion removes the account after its own
confirmation. Both clear the local sealed identity only on the documented
success or revoked-credential paths. Offline deletion keeps it for retry.

LAN pairing uses `phone-link/`, a code that works once for ten minutes and
approval on the desk. Settings › Phone is present only when that service is
enabled. Pairing needs no account link; account sign-out and deletion leave
that registry intact. Reachable from your phone opens the relay connection
only while signed in (2026-11-01). These separate lifetimes keep each
operation within the connection the person chose.

What a phone still paired here can do after the desk signs in again
(2026-12-11). Signing back in after a sign-out that reached the account names
the desk to the account with a new key, so the account's links to the old desk
are gone and the phone's saved route to it ends. (A record still on the
account, such as one left by a desk that lost its key, is reused with its
links instead: "One computer is one record on the account", 2026-12-20.) The phone-link registry is untouched, so a phone whose key it still holds
(allowed once, not removed) signs in again with that key, near or through the
relay, as soon as it has a route: from a new pairing code's invite, which links
it to the new desk without spending the code. It is not asked about again,
because it is not a new phone. A key the registry does not hold always has to
show an unspent code's secret and wait for Allow this phone?, on this network
and through the relay alike; an account link alone signs nothing in. The
phone's words say exactly that: a saved pairing reconnects only through a link
the account still has, and after the computer signs in again a new code is
needed even for a phone it already knows. `relay.test.ts` holds all three
cases.

## Phone sessions page the desk index and reuse its controls — 2026-10-27

A live audit of a populated desk found 198 active ordinary conversations but
only 80 in the phone's workspace snapshot. The native phone had no way to ask
for the next page. The snapshot also advertised ordinary-session start, reply
and stop as unavailable, even though their native surfaces already existed.

Keep the compact snapshot for capabilities, Teams and recent work, and page
the index separately for complete active and archived session coverage. A
workspace change invalidates those pages. The phone fences refreshes by the
connected desk, retaining its last good copy on a temporary read failure.
Team-owned sessions stay with their Team; archived conversations are readable
without acquiring mutation authority.

The three ordinary-session controls reuse host session creation, turn send
and interrupt, under the phone's Run grant. They never open the general
renderer wire or grant a new permission level. Hidden composer defaults must
not overwrite a conversation's model or permissions. Starting follows the
desk's selected runtime and resolves a displayed project name only among
admitted folders; a name that identifies two folders refuses instead of
guessing. Answer remains a separate grant for approval decisions.

## Lead is one conversation and ordinary tasks use ordinary chats — 2026-10-28

The owner asked for a Lead that feels like a single ongoing chat and manages other chats, using Dot, Duet and Muse as product references. The previous unconditional plan-first instruction turned even a screenshot request into reviewed software work. Repeated proposals failed seat or review-independence checks; Resume repeated the same request, while the phone hid both reasons behind a generic wait.

Lead now answers directly and uses narrow project-scoped ordinary chat operations for simple delegated tasks. A reviewed plan remains available when software work needs formal independent review and acceptance. Its approval, held permissions, consent, budget and publication boundaries remain in place; ordinary session delegation does not claim that review or borrow its authority. Ordinary chat spend remains separate from the reviewed-run allowance, explained in its controls.

The host checks every ordinary chat against canonical project membership, actual cwd, current policy and recovery. Starting uses saved session settings; queued replies, interrupts and approval handling remain the existing session paths. The child receives no shell, file, permission-setting, approval-answering or publication primitive. One durable allow attempt admits each ordinary mutation, and the host consumes it once, including refused admission. Trusted host receipts distinguish a preflight refusal with no effect from a genuinely uncertain dispatch; only the former permits a fresh corrected attempt. Other chat transcripts remain untrusted observations. Listings and recent transcript reads also have an encoded byte budget; partial reads report omitted turns instead of becoming tool refusals. Queued Lead messages retain their project and policy guard through to the actual send, including after a reopen; a changed target pauses the queue.

Tracked chat state transitions are metadata, scoped and reauthorized by the client door. A bounded subscription baseline covers changes during a disconnect, and the model's wake gate coalesces them. Conversations are not Flow runs and never appear as fabricated reviewed results. Setup failures show the change needed and leave chat usable; transient interruptions may offer Resume. A new message includes trusted feedback about the prior rejected plan so that the model can correct it. Direct conversation turns do not park an unrelated approved plan for failing to start it.

The screen, composer and navigation stay familiar. An ordinary active reply has its own Stop control; a finished reply leaves no planning banner. This supersedes the universal plan-first behavior, not the reviewed workflow's admission rules.

## An earned description can take a narrow row's full width — 2026-10-29

In the narrow Team Overview, the face and trailing control left a descriptive
line with too little reading width. `ListRow` now offers `subtitleLayout="below"`:
the face, name and control share a centred heading, followed by a description
across the row's inner width. Narrow Overview seats use this composition for
their role, work or unavailable reason. The shared list catalogue shows the
same option. The face centres on the heading, keeping it beside the name even
when the description wraps; ordinary rows retain whole-row centring. Metadata
follows the description at full width, and both row sizes keep a line gap.
The browser regression measures visible word ranges at 240, 280
and 320px preview viewports in both themes, including clipping and overflow.

## CI is dealt from manifests and measurements, not hand-carved jobs — 2026-10-30

Measured over 200 CI runs (2026-10-21 to 10-30, 42,000 runner minutes), and
the failure logs of the 128 jobs that failed in them:

- **Every pull request waited on one file.** The Lead end-to-end file's 31
  cases ran in series for 21-29 minutes while every other job finished in
  eleven. Profiled locally, 65% of a case was the host starting git: about
  12,000 processes in 94 seconds, mostly re-asking which repository the same
  few folders belong to, and re-reading one commit's checks file 313 times.
  The host now asks `rev-parse` once instead of three times, reuses a
  checkout identity it has just read for that same folder, keeps a project
  answer for a second while its folder is still where it was, and keeps reads
  of immutable objects. The same case went from 116 to 64 seconds; the desk a
  person runs does the same work less often. The largest source left was every
  evidence reader asking where each fact's branch stands. A branch's tip is now
  asked again only once a file its ref is kept in has changed — the loose ref,
  `packed-refs` or a reftable list, marked by `stat` and trusted only once it
  has been still for longer than a filesystem tick — and how two commits stand
  is kept per repository (`evidence/tips.ts`). That case now starts about
  4,250 git processes in about 55 seconds, against about 6,300 in 64.
- **Node tests are one manifest.** `script/node-tests.mjs` names each group —
  unit, Node end-to-end, retention, the Lead's, the Lead's end-to-end — with its
  per-file deadline and runtime, and deals the files into jobs of about five
  minutes by `script/node-test-durations.json`. Verify, `pnpm test`,
  `check:push` and CI read it; the `find … ! -path …` list kept in three copies
  is gone. The Lead end-to-end cases are four files. Every job reports with
  `spec`: on Node 22 the default TAP output left 19 failed jobs in nine days
  without the failing test named anywhere in the last 5,000 lines of the log.
- **The full tier's two themes and its recording belong to main and
  development.** Every one of the 21 dark-theme failures of a geometry spec
  in those nine days came with the same case failing in light, and a
  recording made on a batch branch, a `full-ci` run or the release pull
  request was never saved (only main and development keep the map). Those
  runs still read every spec, in the pull-request matrix, on the built pages:
  14 shards instead of 17 instrumented ones. The nightly run and main pushes
  keep both themes and the recording.
- **A tree is proven once.** A batch head's full run tested the merge of its
  branch into `development`; squash-landed onto a `development` that had not
  moved, the push is that same tree, and it ran the reached browser specs
  again (40 pushes, 2,000 runner minutes in nine days); a release pull
  request's full run and the `main` push after it did the same at 480 minutes
  each. A full run that passes every part, the whole browser suite and native
  smoke included, now uploads a `proven-tree-<tree>` artifact, and a push to
  `main` or `development` whose tree has one from this repository's own
  branches runs core CI only. The nightly run never reads a proof.
- **CI runs the dealt UI unit suite.** A related selection took as long on one
  runner as the four dealt shards (p50 4.8 against 5.1 minutes, p90 8.7
  against 6.7). Local `check:push` still uses it, where a laptop is the cost.

**Rule:** a job's contents come from a manifest and the last measurement, never
from a list in the workflow; a check that never finds anything another check
does not is measured, then removed from the place it costs most.

> Superseded in part by [A checkout root's project answer stands while what git reads to give it is unchanged](#a-checkout-roots-project-answer-stands-while-what-git-reads-to-give-it-is-unchanged--2026-10-31):
> the one-second window is gone; a folder can join or leave a repository
> without moving.

## Full CI label admission — 2026-10-30

A label worker rechecks the live pull request and can reuse a matching PR run
created no earlier than the latest full-ci label application only when that run
has generated a matching full-tier marker. A queued or running marker counts
while its workflow is active; a completed marker must have succeeded. If a
matching active run has not generated a tier marker, the worker waits up to six
ten-second intervals for selection, refreshing runs and jobs each time. API
calls add their own time; an API failure still fails immediately. A bounded or
inactive run does not earn that wait, and an exhausted wait keeps the normal
dispatch. The final live PR check still follows the wait. This avoids admitting
an old or bounded event snapshot; the marker is admission evidence, not a claim
that CI passed. A push
can still move the branch after the recheck, so this is not atomic deduplication.
Events have second-resolution timestamps; a labeled and unlabeled event in the
same second are ambiguous, so the worker treats removal as latest and dispatches.
The same-repository-only `pull_request` workflow checks out the immutable event
merge commit (`github.sha`) so its helper is present before the PR is merged.
This keeps the existing fork condition and actions write permission; it does not
use `pull_request_target` or expand the workflow's trust boundary.

## A click on a result the Lead took back is made when that same result returns — 2026-10-31

The Lead withdraws every undecided result as soon as an observation that may
change it arrives ("invalidate first"), and restores or re-offers it once it
has read the desk again. A person's click that landed in between was refused
(`lead-card-stale`, `lead-card-decided`), though the result came back exactly
as it was. With the host's reads faster, the Lead publication end-to-end cases
hit that window on most runs; a person hits it as an accept that fails for no
reason they can see.

The fence stays: nothing is decided while a result is withdrawn. The journal
remembers, in memory only, which results an invalidation took back while
undecided. A refused click on one of those waits, outside the controls queue,
for that same card — same id and revision, so the same contract and evidence —
to be offered again, then is made on it; a new revision, the card gone, or no
return within `LEAD_REOFFER_WAIT_MS` (fifteen seconds) is refused as before. A
card a person decided is never waited for, and a click whose publication began
is never made twice: an invalidation is fenced while a publication is in
flight. Not invalidating on quiet events was rejected: whether an event
changes a result is only known after the read the fence exists to wait for.

The same refusal came from a second writer. Once a repair's CI passes, the
host offers the result itself; the Lead loop, not having offered that card,
offered an identical one at the next revision (only the summary line and
bookkeeping revisions differed), so a click on the host's card was refused.
The loop now takes a stored result whose contract, evidence and spend are
exactly what it read as the current result — unless it has itself seen that
card stand for other evidence, so a result taken back while its evidence
moved away and back is still offered afresh.

**Rule:** a refusal says something changed; when nothing did, the click stands.

## A checkout root's project answer stands while what git reads to give it is unchanged — 2026-10-31

The one-second window `projectOf` kept an answer for, on the folder's real
path alone, was wrong: a folder can join or leave a repository without
moving. A lane folder torn down mid-read, or a directory a checkout is then
made in, kept its old answer, and the Lead publication end-to-end cases
decided a result card against it and were refused (`lead-card-stale`,
`lead-card-decided`) — in CI on most runs once the reads around them got
faster. The window was removed (`4081d37`); only callers asking at once share
an answer.

Asking afresh every time put `projectOf` back at about a fifth of a Lead
run's git processes. A folder that is the root of a checkout of its own (a
project, or a Team's worktree) now keeps its answer while a stat mark reads
the same, and the mark is read on every call: the folder; its `.git`, a
directory or a `gitdir:` file read whole; that git directory and its
`commondir`; the common directory with the configuration that can move or
empty its working tree (`config`, `config.worktree`); and the answer's own
`<root>/.git`. Directories and pointers are marked by identity and text, a
configuration file by identity, size and times, and one changed within
`RACY_MS` of the read vouches for nothing — the parts and the rule are the
ones `tips.ts` marks a branch tip with. The folder's side is read before git
answers and must agree after, so a checkout made meanwhile is not marked as
it was. A subfolder, a folder in no repository and a folder that has gone are
asked every time. `repositoryRoot` no longer asks for the origin it discarded.

Measured on the Lead end-to-end case `the model gets one standing text…`,
with every git process counted: without a cache, `projectOf` started about
4,600 of its 7,800 git processes and the case took 90–97 seconds; with the
mark, it started 26 of 3,300, in 65–69 seconds.

The faster host also showed the Lead publication cases racing the Lead
itself: the Lead withdraws a result on every desk event that may change it and
offers it again, so a click on a result card read a moment earlier was
refused. That is a person's race too, and is fixed in the Lead, not the test
([a click on a result the Lead took back](#a-click-on-a-result-the-lead-took-back-is-made-when-that-same-result-returns--2026-10-31)).

**Rule:** an answer about the filesystem stands on a mark of exactly what was
read to give it, read again on every use, never on time or a path alone; a
mark too new to tell the next change from is no mark.

## The popup contracts are captured once and checked many times — 2026-10-31

The 73 `frame-*` contract specs took about 414 of 653 recorded test-minutes in
the full matrix and 103 of 270 in the pull-request matrix
(`e2e/ui-system/durations*.json`). The eight `frame-contract-popup-*` specs
were the largest family, 7,600 and 1,240 seconds. Each of their tests opened
one wall destination at one width in one theme and measured its popups. Of the
3.3 seconds a test took on built pages, opening the preview was about 2.2:
every test's fresh context fetched and ran the 9.8 MB bundle again. Measuring
was 0.2–0.5 seconds of round trips, and a dark test rendered the same geometry
a second time.

They are now captured once and checked many times:

- **One render per destination and width.** A test takes a batch of up to ten
  destinations at one width through one page, so the bundle stays in the HTTP
  cache and a load takes 0.8–1.4 seconds. Nothing else carries over between
  destinations: an init script empties local and session storage as each
  document starts (the app writes drafts on `pagehide`, so clearing before
  navigating is not enough), and the app keeps nothing in IndexedDB or
  cookies. The preview fixture's route turns the cache off, so it is installed
  only for a destination whose document asks for the local preview, which is
  then staged again with it.
- **One read per theme.** `frame-contract-popup-snapshot.ts` reads every
  visible popup in one evaluate, then switches the page to dark in place (the
  body attribute, `color-scheme` and the emulated media, with colour
  transitions finished) and reads again. A destination with no popup has
  nothing to read in dark and is not switched.
- **The rules are pure functions.** `frame-contract-popup-rules.ts` holds the
  C10 assertions with their messages and runs over each reading in Node. The
  four locator helpers other frame specs call now read a surface once and call
  the same rules, so there is one copy of each. `popup-contract-rules.spec.ts`
  breaks each fact of a synthesised snapshot, 90 cases, and expects the rule
  to name it; it starts no browser.
- **A failure still names its destination and width.** A batch carries on past
  a failing destination, attaches that destination's snapshot, and fails at the
  end naming each one. The width stays a dimension of its own.

What licenses it was measured on built pages, two workers:

- A reused page reads what a fresh context reads: 576 of 576 destination-widths
  produced identical snapshots.
- The switched page reads what a dark load reads: 135 of 135 popup readings
  were identical. `popup-theme-switch.spec.ts` keeps six destinations, one of
  every popup kind and ink, on that comparison.
- The rules catch what the live checks caught: 20 CSS mutations of plates,
  rows, labels, hints, icons, separators, groups, notes, trailing values,
  chevrons, info cards and inks, across the 45 popup destinations at 1440, and
  the unmutated page. Old and new failed on exactly the same destinations in
  945 of 945 cases; every mutation was caught by both.
- Time, the popup family: the pull-request matrix went from 1,596 to 1,000
  test-seconds (809 to 509 seconds of wall time) while gaining the dark ink
  it never read; the full matrix's light and dark runs, 3,232 test-seconds,
  are the same 1,000.

Geometry is now read in light in every matrix; the 2026-10-30 measurement found
dark geometry caught nothing light did not. Dark ink is read from a switched
page rather than a dark load, which holds while the theme is CSS: a popup that
chose its colours in script would break `popup-theme-switch.spec.ts` first.
The durations tables scale the family's recorded times by these local ratios
until CI records them.

**Rule:** a frame family is migrated by giving its rules pure functions over a
reading, proving each fails as the live check did, and adding its reads to the
same visit. The families that open the same wall destinations (the leads, page
layout and navigation) are next, and are where one visit per destination pays
most.

## The non-work window leads are captured once too — 2026-10-31

The B10 lead contract — a non-work page titles itself in its content column,
and the bar's fixed lead carries exactly the window's controls — was the
next-largest frame family: 4,277 recorded test-seconds in the full matrix and
805 in the pull-request matrix, over three window states (sidebar hidden at
1440, 720, sidebar standing at 1440). Each of its 456 tests loaded two
documents in a fresh context: the work conversation, for the place origin
every non-work lead is held to, then the destination.

It now runs the way the popup contracts do
(`frame-snapshot-batch.ts`, shared by both families):

- The work conversation's origin is read once per batch of ten
  destinations, and each destination once, through one page.
- `frame-contract-leads-snapshot.ts` reads the lead. The live check waited
  before most assertions — for a title to leave the bar, the lead to gain its
  buttons, a long title to find its room — and each wait is kept under the
  same condition and deadline; only the assertion moved, to
  `frame-contract-leads-rules.ts`. `expectLead`, which the B6 work leads
  still call live, reads and checks through the same rule.
- It is geometry, so it reads light only, in every matrix: the decision of
  2026-10-31 above, accepted by the owner for this family as well.
- `lead-contract-rules.spec.ts` breaks each fact of a synthesised reading,
  21 cases, and expects the rule to name it.

Measured on built pages, two workers:

- A reused page read what the old test's fresh context read (the
  conversation first, then the destination): 228 of 228 destination-states
  and 12 of 12 batch references were identical.
- Old and new failed on exactly the same destinations in 1,140 of 1,140
  cases, over the unmutated page and CSS mutations of the title's column edge
  (caught at 70 destinations in each state), a hidden title (70), a missing
  Back control (50; Settings carries none) and the bar's height (the 26
  Settings pages).
- The branch that holds a bar title to the work origin and its title room is
  reached by no destination today — all 76 title themselves in a column, six
  of them canvases — so neither version asserted it on the live app, and
  mutations of the place and the title changed nothing in either. Its rule is
  held by the synthesised cases alone, and runs when a destination reaches it.
- Time: from 1,070 test-seconds (the old light half, what a pull request
  read) and 2,116 (both themes) to 368; wall time for the whole family went
  from 1,067 seconds to 190. The durations tables scale the recorded times by
  these ratios until CI records them.

## Repeating Lead work keeps the approved contract, one run at a time — 2026-10-30

Recurring work should not need the same plan approval every week. A repeat therefore lives in the existing schedule store, carrying the approved digest-bound contract and per-run caps. The repeat field belongs to the approval scope. Each slot mints fresh goal, contract and step identities, budget and consent, and rechecks the same project, policy, source and seat constraints as a person-approved start. A changed fact returns a plan card with its reason. Legacy Settings tasks retain their plan-per-run behavior. Publishing, merging and deleting keep their own consent on every run.

A slot is skipped when paused or while work remains open; it never queues. Missed slots while asleep coalesce to one run on wake, held by quiet hours. Stop retains history, and Run once now requires an idle Lead. The last 12 run records include the terminal outcome and known spend. A second schedule store, replaying every missed slot, carrying old consent into a new run and giving the Lead repeat controls were rejected because each would make either ownership or authority less clear.

## A worker stop can receive one host second look — 2026-10-30

A named issue or pull request may have cleared since a worker stopped, and a completion claim can lack check evidence after its last edit. The host may act once on such a stop using facts it can prove. A cleared blocker resumes owned work through the existing recovery path within the same approved step and allowance. Missing evidence produces a steer on the existing worker path. One journaled Second look entry records Said, Found and Did; a failed or inapplicable intervention leaves the ordinary person wait. The wake gate does not reawaken the model for a handled stop.

Model-inferred blockers, repeated retries, a second start of an already started step and counting worker output as a required person-run check were rejected. They would confuse claims with evidence or add authority. The untrusted Said text is bounded and sanitized when rendered.

## The last fifth of a Lead allowance finishes the approved plan — 2026-10-30

Known Lead and worker spend reaching 80% produces a journaled At 80% entry with the observed figure and unchanged hard stop. A desk conversation message tells the Lead to finish only what its approved plan needs and leave additional review asks in the result. Standing instructions remain stable throughout the goal. A higher dollar cap re-arms the warning for its own threshold. Unknown, stale, partial and ambiguous spend produce no warning figure.

Raise limit… is a person-only direct caps update in the shared Dialog. It can increase dollars, rounds or both and preserves an existing stop latch. The raise belongs to its goal: the next goal starts from the caps in force before it, and a fresh approval of a stopped repeat turns that repeat back on. A second Lead approval card for the person's own choice, changing the standing prompt mid-goal, estimating unknown spend and automatically clearing a stopped goal were rejected: none is needed to make the remaining allowance useful.

## Worker approvals can be remembered for one Lead goal — 2026-10-31

“Yes for this goal” is a person's decision through the authenticated window or
paired-phone answer path. The host persists an exact key bound to the goal-start
sequence and approved contract. Child RPC and worker clients have no save or
revoke operation; the worker-approval permission floor remains in place.

Commands never receive a reusable key because repository configuration and gitfile indirection can make even read-looking commands execute worker-controlled programs. A check before execution cannot prevent a worker changing that configuration or indirection between the check and the run.

File rules match one exact absolute path for an add or update under the approved
project. The closed source/document extension allowlist is: `c`, `cc`, `cpp`,
`cxx`, `h`, `hpp`, `cs`, `fs`, `go`, `rs`, `java`, `kt`, `swift`, `m`, `mm`,
`py`, `rb`, `php`, `js`, `jsx`, `ts`, `tsx`, `css`, `scss`, `sass`, `less`,
`html`, `htm`, `vue`, `svelte`, `md`, `mdx`. XML, Kotlin scripts and SVG are
excluded because they commonly define builds or carry executable content. JSON,
YAML, TOML, lockfiles and shell scripts are also outside this list.

Eligibility is checked on the path relative to the approved project, allowing a
project itself to live below a dot folder. Every relative segment must be plain printable ASCII (U+0020–U+007E). This prevents Unicode-equivalent instruction and build names from borrowing a source-file key on filesystems that fold those names. The key, checkpoint admission and fresh path check enforce it; the project root itself may contain Unicode or dot folders. No relative segment may start with a
dot, or name a `script`, `scripts`, `bin` or `hooks` directory (case insensitive).
Basenames use the lowercase rc-file pattern `^\.?[a-z0-9_-]*rc(\.[a-z]+)?$`, except short ordinary source stems of the form `<letter>rc` (such as `src.ts` and `arc.ts`). This exception follows the explicitly required source-file acceptance cases, which the general rc pattern also matches. Basenames also refuse `*.local.*`, `*.conf.*`, `conf.py`, `*.config.*`,
`*.setup.*`, `*.workspace.*`, `*-config.*`, `gatsby-*`, `*.gradle*`, `ember-cli-build.js`, `sitecustomize.py`, `usercustomize.py`, `*.gemspec`,
`*.podspec`, `package.json`, `Makefile`, `Dockerfile`, `pom.xml`, `Package.swift`,
`build.*`, `setup.py`, `setup.cfg`, `conftest.py`, `noxfile.py`, `tasks.py`,
`fabfile.py`, `manage.py`, `Rakefile`, `Gemfile`, `Podfile`, `CMakeLists.txt` and
`meson.build`. Agent instructions (`AGENT.md`, `AGENTS.md`, their dotted variants,
`CLAUDE.md`, `GEMINI.md`, `WARP.md`, `QWEN.md`, `CRUSH.md`, `INSTRUCTIONS.md`, `RULES.md`, `SKILL.md`,
`copilot-instructions.md`, `CONVENTIONS.md`) are refused in any case. Ordinary
names such as `resource.ts`, `source.ts`, `profile.ts`, `profile.test.ts`, `profile.spec.ts`, `profile.component.ts`, `profile.service.ts` and `file.utils.ts` remain eligible. Runner stems are explicit: `gulpfile`, `gruntfile`, `jakefile`, `pnpmfile`, `brocfile`, `noxfile`, `rakefile`, `taskfile`, `dangerfile`, `cakefile`, `guardfile`, `makefile` and `webpackfile`, followed by zero or more alphabetic dotted variants and a `js`, `ts`, `mjs` or `cjs` extension, are refused (case insensitive). This includes `gulpfile.babel.js` without treating every source name ending in `file` as a runner. The implementation
is `LEAD_APPROVAL_FILE_EXTENSIONS` and `safeFile` in
`packages/protocol/src/goal-worker-approval.ts`.

Only regular existing files with one hard link, or new files with an existing
regular directory parent, qualify. Symbolic links below the project root,
multiple paths, deletion, movement and root grants do not qualify. The host
rechecks paths and link counts at each use; a background process can still swap
a link after the check and before the runtime applies the change.

Tool permissions match the exact trusted `flowBoardTool.tool` in the closed read
set: `list_intents`, `get_context`, `get_team_status`, `review_candidates`,
`list_findings`. Permission summaries cannot prove tool identity. Rationale,
extra grant facts of any kind, filesystem/network scope, gateway questions and
held requests exclude reusable keys. Extra permissions and network context are
normalized to labeled display facts on the ordinary approval card and on the
Lead's complete one-time request. Questions, elicitations and stdin never get a
key. Targets and paths containing Unicode control, format or line/paragraph
separator characters are refused.

Audit traffic never enters the conversation message window or the Lead's prompt.
Each rule keeps its exact acknowledged-answer count; file rules separately keep
newest-first entries containing the answer number and exact diff (including an
empty diff). Each diff is limited to the card's 8,000 characters. History retains
at most eight entries and 32 KiB of UTF-8 JSON per rule, with a 256 KiB goal-wide
cap; oldest entries drop first and never change the count. Tool rules retain no
diffs. Revocation disables matching and moves the rule to read-only revoked history, retaining its entries under the same bounds and shared 128-rule limit. Terminal decisions and a new goal clear both active and revoked history. An unfenced contract change also clears them; a fenced contract change retains revoked history and the audit wait. A renewed grant for the same target has a new id.

The conversation derives one host notice line per active used rule, updating it
in place with its count. View changes belongs to the saved rule's row and
opens retained entries newest first in the shared Dialog. These values pass the
transcript text sanitizer and never appear as assistant prose. A dispatch intent containing the exact bounded request is journaled before answering, and admission is checked again after that write. Acknowledgement writes history and count, clears the intent and restores the prior phase. An unmatched intent persists across checkpoint and journal replay as `waiting-for-user` with `lead-worker-audit-failed`; neither another automatic answer nor Resume can bypass it. The person inspects the worker changes and revokes the uncertain rule through the Answer-tier path before Resume can continue. A response failure also leaves the intent uncertain, without claiming an allowed answer or incrementing its count. A failed writer must first be restarted; the durable intent retains the fence. Live revokes of missing or already revoked ids fail without an append, while historical replay remains lenient.

Strict checkpoint loading drops structurally valid but obsolete rules with one
host removal notice, rather than refusing the whole checkpoint. Other malformed
state remains an error. Former command keys are recognized only for removal;
legacy use records retain counts without inventing missing diffs. Retained
round-one diff notices migrate into file history and leave the message window.
Journal authentication checks the original stored record before migration.

Saved approvals and read-only revoked history use a plain Rows/Row list; revoked rows show a Revoked chip and keep their diff reader without a Revoke control. Active rows use secondary Revoke controls and the
dock's shared busy state. Revocation and automatic admission share the journal
writer queue. Entering Following ends all saved authority by moving active rules
to revoked history. A dispatch present at that boundary becomes an uncertain
history entry and latches `workerAuditWait`; a later repair must ask again.
Accepted, declined, stopped and fresh or repeated goals discard active rules and
history. An unfenced approved contract change does the same. A fenced contract
change retires every key, retains uncertain diffs (including their original
contract digest) and orphan receipts, and keeps the audit-failed wait. A pending plan suspends automatic
answers. Strict journal and checkpoint parsers retain only the closed keys;
obsolete keys are removed rather than widened or reinterpreted.

A durable worker-approval dispatch keeps the live phase while its answer is in flight. Its own acknowledgement or proven cancellation resolves it. Any other journal record following that unresolved dispatch proves the answer was unacknowledged and records the audit wait, even when Revoke removes the dispatch. Reopen/checkpoint loading applies the same fence when the dispatch is the final record. Resume after Revoke is therefore a durable person decision, and older dispatch/revoke/resume journals remain readable. File rules that become ineligible retain inert metadata and bounded audit history, so a historical unfinished dispatch still exposes its uncertain diff. A checkpoint that already discarded the key retains a bounded host observation and private dispatch receipt; a matching acknowledgement or cancellation clears the uncertainty, while the person may inspect and Resume an unacknowledged observation.

The reducer applies `fenceLeadWorkerDispatch` before any non-settling successor
of an unresolved intent and after every later record. Live answers, the disk
writer, replay and checkpoints share that function, including repair hand-backs
that reach passive following. Following retains audit history; terminal person
decisions and a new goal retire it. New revoke records carry `auditFailed: true`
when they remove an uncertain intent, retaining an explicit Resume requirement
through same-contract renewal. Unmarked historical revokes retain the old renewal
semantics, so a start admitted by a valid older journal remains readable.
Repair refreshes compare the fenced state before appending and are idempotent.
Neither a plan proposal nor approving its revised contract resolves a worker
audit. Known acknowledgement or proven non-delivery settles its own pending
intent; once authority has retired, Resume continues after inspection. An orphan
requires the explicit Resume action, never implicit resumption by ordinary chat.
Terminal decisions and a new goal end the audit wait. All non-read,
non-cancellation execution remains refused until the wait has resolved.

## Lead message provenance is verified and chat control belongs to the person — 2026-10-30

A sender label is text anyone can type. The host composes the Lead envelope and
records its exact digest; only a matching record earns `Sent by <name>`. An
unknown envelope stays folded context. Failing closed loses a label, not a
boundary. The envelope keeps the name at send time, so a later rename never
rewrites an old sender.

The host checks chat holders at Lead send and stop admission and at queue
delivery. A prompt is advice; a host refusal enforces the person's decision.
Take over removes waiting Lead messages and preserves the person's queue.
A message already dispatched to the agent may finish, as with the person's
ordinary queue. A take-over installed during admission wins before dispatch. Hand back sends nothing and the Lead reads
the chat on its next activity wake.

Only the button takes over. A person's message is not a hand-over: they can add
a word to the Lead's work without ending its hold. The composer stays usable
under either holder. These controls grant no permissions, approval answers or
Flow authority.

The host keeps up to 32 verified envelope keys per chat. Older Lead messages
fall back to the folded “Lead message from …” context block. On the phone, a
mixed message containing both Lead context and ordinary user content drops the
Lead label rather than attributing the whole message to the Lead.

A chat the Lead starts is named by the first line of the Lead's words, not by
its envelope label: the label is the same on every chat the Lead opens, so a
list of them read "Lead message from Lex" five times. The label stays the name
only when the Lead sent no words; headings, bullets and emphasis marks are
dropped and the title is clipped at 200 characters. The phone's session list
marks a chat whose holder is the Lead as the Lead's (`startedBy: 'lead'`, `by`
its name). That is the holder, not who opened it: a person's own chat the Lead
sends a follow-up to is held by the Lead until Take over, the same fact the
desk's composer notice shows, and a chat the person took over reads as theirs
again. The Lead is told that a new chat's first line is its title, so it opens
a brief with a short task name rather than with context.

Control records retain up to 64 chats per project; person holds are never
evicted. An invalid record fails closed for every Lead send,
stop and queued delivery until the person confirms **Reset chat control** in
the composer notice. That explicit reset clears all projects' holds and
verification keys; no read or Lead operation repairs the record. Missing
records alone mean no holds. While the host runs, a synchronous in-memory
person hold survives disk failures and is checked at the actual dispatch
boundary. Control reads are passive and never construct the Lead or select a
project. Temporary I/O failures refuse the operation without latching invalid state; the window offers Try again and retries once, retaining the known holder controls. Stale project roots retain their records without blocking available projects only when a redirected root resolves outside the selected project. A redirect into the selected project or any descendant latches invalid: otherwise its old record key could hide a person hold from dispatch. Missing, ENOTDIR, ELOOP, EACCES and EPERM stale roots remain retained without blocking other projects. Chat ids are globally unique: a person hold under any project key fences dispatch and holder lookup for that chat, including pending in-memory holds. The selected project’s list projects that global holder without changing its verification keys or copying another project’s record. Hand back durably releases every project key for the chat together; only pending holds at or before that request’s epoch are released, so a newer take-over stays fenced and is persisted by its queued write. Only a chat in the host’s chat list can gain a person hold before its first Lead record. Cancelled waiting Lead messages are noted in the Lead thread immediately after the hold is saved, before a follow-up read.

Lead verification keys bind the exact envelope to its runtime and chat id.
Receipts from another chat, and older unbound digests, never earn a sender
label; those messages remain folded context. Phone projection uses the same
chat-bound verification without changing its wire fields.

Invalid control content requires explicit reset. Transient I/O failures refuse
that operation and allow a later retry. Corrupt content or permanent control-record access failures (including EACCES and EPERM) latch invalid and offer explicit Reset. Three consecutive retryable read failures from any caller report a resettable unreadable state with the additive window flag `retryable: true`, but never latch the corrupt-record fence: every subsequent call still tries the disk. This state keeps holder controls, offers Try again before secondary Reset, and gets one automatic retry even if the initial transient retry was used. Truly corrupt records retain Reset without automatic retries. The next successful read clears both the consecutive-failure count and that state without changing the record or its holds. Recovery through Lead or phone reads also clears the published window warning. The selected project being unavailable is a distinct `unavailable` problem: restore that folder and its access permissions, then retry; Reset cannot repair the project and is not offered. Both failure kinds keep dispatch closed, including its synchronous check.
Records for deleted project folders remain intact without blocking another
project. A person can hold a chat before its first Lead record when the host chat list admits its real cwd into the canonical selected project, including a symlink alias. Take over
persists and publishes the hold before attempting its cancellation notice;
notice failures are logged. A Lead instruction still in admission when the
person takes over is cancelled on refusal, freeing the person's queued replies
and preventing replay after Hand back.

## Phones away from home reach the desk through the account relay — 2026-11-01

A phone off the desk's network needs a path, and the account service already
runs a relay room per desk. The desk holds one outbound socket to it while it
is signed in and Reachable from your phone is on, which is off until the person
turns it on. The relay is not trusted with content: each phone it announces
runs the same end-to-end session as a LAN phone, pinned to the desk key from
the pairing code. What holds against the relay itself is that pin, the secret
inside the pairing code, and Allow this phone?, which a new phone still waits
for. The device check is narrower: a phone must prove the key the relay says
the account linked, which stops a ticket being used by another phone, and
refuses it before the pairing code is spent.

The relay is handed a credential of its own. The desk session carries two
tokens, and the one the relay sees is typed for the relay alone and refused by
the account API, so a relay, or anything that logs its traffic, never holds one
the rest of the account would accept.

The link's behaviour follows what each failure means. A close for a replaced
desk or a revoked one stops it, and only the person turning Reachable off and
on starts it again, so two copies of a desk never fight over the room. A
refused token is renewed once; refused again, it stops. Any other drop
reconnects with full jitter, and the window says "Can't reach HarnessDesk" only
after three failures in a row, so waking from sleep does not flash a warning.
Silence is probed three times before a socket that looks open is dropped. The
backoff starts over only after a socket has stayed up a while, so a relay that
admits the desk and drops it again does not make it reconnect in a loop. The
relay meters each socket and closes it over a frame it does not allow, which
would drop every phone at once; the desk paces its frames under that meter and
lets go of only the phone whose message is too large.

Removing a phone on the desk refuses it at once from the local registry; its
account link is removed when the account can be reached, from a small outbox
that survives a restart. The outbox is written before the phone is removed, so
a removal that cannot be recorded fails as a whole instead of leaving a link
nothing will remove. The pairing code carries a one-time invite when one
can be made, and falls back to a same-network code when it cannot, so the
account is never in the way of pairing. A desk whose relay has stopped (replaced,
refused, or an account that names no relay) gives a same-network code only: a
phone away could not reach it, or would reach the copy that took its room.

The account key and the phone-link key stay separate: the first names the desk
to the account and signs the relay's challenge; the second is the one the
phone pins for the encrypted session.

## An empty Lead page shows Dex and the folder step — 2026-11-03

With Lead on and no folder open, the host refuses `lead/thread/read` and
`lead/settings/read` with `lead-project-missing`: it builds the Lead journal only
once it has a project. The page used to wait for a name that never came — a
grey disc holding "…" in the sidebar, the bar, the popover and the middle, a
greeting floating above a warning banner, and an open rail with nothing in it.

The store now records that refusal as `projectMissing`, cleared by the first
projection. A journal always starts as Dex, so before one exists the page shows
Dex's face and name; the stored `name` stays null, so nothing that writes or
gates on the setting changes, and Switch to Lex says to open a folder first.
The middle is one LeadGreeting pattern (face, a 16 title, a 14 sentence, and
Open folder… only when it must come first), so the dock no longer repeats the
step as a warning. The rail gets one Goal line saying what it will hold and
what comes first. A word on every row at rest is noise, so the presence word
leaves the sidebar row and the bar while the Lead is Ready or has no folder,
and stays in the status popover. An empty disc replaces "…" for the moment
before settings arrive. A chosen name with an empty thread now greets rather
than leaving a blank page.

## Paired phones can review bounded output and changes — 2026-11-03

The owner approved command output and diff lines reaching a paired phone on
2026-11-03 so a person can review a change away from the desk. A file count and
a command title cannot show whether the work is right. The existing encrypted
Read lane now includes scrubbed command tails and unified diff hunks.

Command tails keep at most the last 40 lines, 300 characters per line and 8 KB
per step. Hunks keep at most 400 lines per file and 1,500 per turn, each line
capped at 300 characters; added and removed totals remain complete. Paths
become project paths, and the transcript scrub removes addresses and
key-shaped strings. Any cut marks the in-process projection truncated. Binary
or absent diffs have no hunks; added-file content becomes numbered add lines.
The complete thread is capped at 512 KB of serialized JSON, retaining recent
entries and shortening a recent change if necessary to fit beneath the relay
frame ceiling. HarnessDesk context injections are omitted; only
host-verified Lead envelopes contribute Lead words and attribution.

## Lead acceptance stays internal and distinguishes a broken check from broken code — 2026-11-05

A timeout, interrupted run or null exit produced no verdict. It needs a check
again through the existing person action, not a code repair. Missing facts and
stale or incomplete facts remain distinct internally so Lead can ask for the
right observation. Only a recorded negative verdict enters a repair brief;
passed assertions stay out, and errored checks are named separately.

An approval with hedged prose cannot support done. A short, closed phrase list
on the host checks whole words outside backtick code. This is a deterministic
acceptance rule, not another model's judgment of the first model. Reviews must
approve only what they verified and request changes for what they could not.
The exact recipe-1 source remains available for old plans and stored runs;
new plans use recipe-2.

The gate is internal: there are no Evidence or Rounds screens. The person's
report gets its how to verify line from passed assertions' recorded evidence,
never the model's confidence. Internal failure reasons are not rendered as
person-facing prose. A failed result may offer at most one general, sourced
Remember: lesson; an errored check teaches no lesson about the code.

## Lead questions offer choices; delegation keeps the person's words — 2026-11-05

A decision carries two to four short options and a recommended pick so it is
answerable with a tap on the desk or phone. The composer remains available for
another answer. Only the latest unanswered ask is live; older choices are a
record. A confident, already authorized action needs no question. Work the
Lead notices outside the person's request is offered with a recommended start
option and waits for the person; there is no backlog.

The host appends the person's original messages below a delegated chat's brief.
The model selects message ids, never re-types their words. This keeps wording
and scope intact, rejects references outside the current journal window, and
refuses an oversized brief plus quotes instead of silently losing context.
Stored proactive reports without options remain readable.

## Delegated chat recovery follows the provider's clock, then the person's choice — 2026-11-05

The host owns recovery timers because a quota reset is a provider observation,
not a model decision. Waiting buys no Lead turn and reserves no allowance.
A Lead-held chat gets at most two automatic continues per incident: the reached
window's reset plus a small jitter, or one minute then five minutes when there
is no future reset or the failure is transient. Credits, other failures,
authentication, version and sandbox refusals ask immediately. A later successful turn clears
the incident. An adapter that reports no error code is classified as failed
and asks immediately; the host does not guess a retry category. A waiting chat
remains working, never done.

The bounded host record persists its due time and claims an attempt before
sending through the ordinary attributed, journaled chat path. Restart restores
one timer; an already claimed but unconfirmed send asks instead of replaying.
Explicit Lead stop, disable, project change and person take-over cancel retries;
closing the desk preserves the wait, as does changing the Lead key or another
non-stop lifecycle interruption. Temporary retry admission failures back off,
then ask after the bound; a busy worker defers without using an attempt. A
past reset uses the backoff rather than spending both retries immediately.
No recovery transition changes policy, caps, saved approvals or publication
authority.

After the bound, an incident observation wakes the Lead once per meaningful
change. The existing structured ask offers retry, move to an eligible agent,
or stop; credit exhaustion recommends moving when another agent fits. Moving
needs the person's tap or typed answer because the reset clock grants no
permission to change who does their work. The host requires a person message
newer than the incident and the current goal start: consent counts only the
person's own messages. The host records person, automatic, or scheduled source
at send time and keeps the revision with the incident, so a same-millisecond
answer still has a strict order. Asked incidents expire with the goal. A chosen
reset retry re-arms the host timer through chat_send's retryAt reset selector;
it never sends immediately into the limit. A fresh automatic generation, for
either a plain send or a reset wait, needs a newer answer: consent counts only
the person's own messages. Without one, an explicit reset retry is refused;
a plain send remains ordinary and a failure asks again directly. Every
new failed turn can wake again. Interrupts settle recovery as stopped, and
a refused admission rolls an unstarted renewal back. A skipped terminal
observation retires its cancelled wait, and a queued renewal discarded before
sending is stopped. Message source is required at append time. Live worker approvals
remain visible during waits and retries.
The host validates the live workspace start roster, reserves one move, and
builds the new first message from the brief, the original first message (including the person's verbatim words), and
a bounded recent transcript/file digest, preserving any explicitly selected
verbatim quotes as well. A creation refused before any chat exists releases
the move claim and requires a fresh answer before another move: consent
counts only the person's own messages. Candidate admission runs before
creation; a first message refused before dispatch is reported as not started.
The empty new chat stays available on the desk and is never returned as the
moved chat. The existing ordinary removal paths cannot prove that nobody
has begun using it across their asynchronous cleanup; guarded discard only
covers the host's separate Seat allocations, so recovery does not reuse it.
Once the first message starts, its id is returned even if saving the receipt
fails, and the durable claim still prevents a duplicate move. It leaves the
old chat intact. Agent configuration and credentials remain in the agents'
own worlds.

## 2026-11-07 — Simulator input belongs to the host

Simulator input uses a source-built Swift/Objective-C helper and Xcode 27 DTUHID,
confirmed by a liveness round trip before any action. A port lookup alone can
succeed while the guest discards events. The helper dynamically loads the installed
Apple frameworks, which are never redistributed. When DTUHID is unavailable
(including Xcode below 27 or a source build without the helper), taps alone retain
the previous measured-window `cliclick` path. That path fronts Simulator, moves
the desktop pointer and refuses multiple booted devices. New input tools refuse
there. An interrupted gesture or helper crash never falls back or replays queued
input through another transport.

One host engine serializes input and capture per device. Installed plugins use
invocation-bound, manifest-checked parent requests, rather than spawning their
own native process. Screenshot pixels are transformed through measured display
orientation; missing/stale geometry and out-of-bounds contacts are refused.
Native interruption ends the current gesture and releases contacts and modifiers
without waiting for guest acknowledgement. Each connection first clears both
contacts. Frame identities authenticate a geometry epoch: another caller's
capture does not invalidate them, but an observed size, rotation or boot change
does. Native and installed-plugin IPC deadlines scale with validated bounded work; the parent holds the invocation only while the bounded native call is active.

Keyboard show/hide, device rotation and deterministic lock are explicit refusals
until the requested guest state can be observed and verified. A physical power
button is not a deterministic lock setter. Text currently reports US-layout HID
insertion and refuses characters requiring an unverified Unicode method.

The desktop's beforePack hook preserves preparation of the pinned Lead Node and
requires a helper for the target architecture. The helper is copied as an extra
resource and listed in mac.binaries for nested signing. Source builds without
Xcode stay usable; input reports the missing prerequisite. Release signing and
notarization remain the release machine's separate gate.

## 2026-11-07 — Installed simulator authority requires shared consent

Installed plugins share one child process, which cannot attribute a simulator
request to an individual resident. The parent offers invocation tokens and
forwards simulator calls only when every enabled resident declares `ios: true`
and still holds its stored grant. It keeps a conservative installed-plugin census,
accepts disabling only through parent-issued operations, and blocks forwarding
during resident changes; a child snapshot alone cannot establish shared consent.
Built-in plugins run in the parent kernel and retain their own capability gates.
Per-plugin process isolation would lift this shared-consent requirement.
*Superseded by "Installed plugins run one to a process" below: each process
holds one plugin, so its simulator authority is its own consented grant.*
Missing shared consent withholds simulator authority rather than the invocation:
tools, commands, hooks and context providers still run, and a non-secret per-owner
refusal marker makes `ctx.ios` explain the constraint without exposing a bearer.

Every forwarded simulator method uses a deadline derived from the engine's
subprocess limits and sequential steps, with delivery margin for IPC. The parent
holds the invocation while any such call is active and aborts its engine signal
on expiry. Simulator subprocesses and diagnostic probes consume that signal;
queued mutations check it before starting, so an expired invocation cannot begin
another mutation after its predecessor finishes.

## Installed plugins run one to a process

*2026-11-07.* Each installed plugin runs in its own process, and the host
attributes everything that process asks for to that plugin, by the pipe it
arrived on. [plugin-isolation.md](plugin-isolation.md) is the design.

**Why.** One process shared by every installed plugin survives a crash, but
it cannot tell its plugins apart. Every request comes out of the same pipe,
so the plugin making it has to say who it is. And whatever the host tells one
plugin, every plugin in that process can read. Per-call claims and tokens can
narrow that, but they cannot close it: inside one process there is nothing
to bind a claim to. A process per plugin gives the host something it can
know rather than be told, which is which pipe a frame came in on.

**The rule:**
- **Identity comes from the channel.** A request from a plugin process never
  names a plugin.
- **Authority comes from the record.** The record is the manifest the person
  agreed to at install, kept by the host outside the plugins directory, plus
  the grants they gave in Settings. A plugin whose manifest on disk no longer
  matches its record does not start until the person agrees again.
- **The conversation comes from the lease.** The lease is the host's record
  of the call it started, scoped to that one pipe.

A change that reads any of the three from a plugin's message is wrong,
however well it validates the value.

**What it costs.** A runtime per plugin in memory, and one round trip more
for each brokered capability. Installed plugins also cannot share Cordis
services with each other; cooperation goes through the host's attributed
planes instead. Built-in plugins stay in the host process: they are the
repository's own reviewed code, on the same API and the same gate.

**Layers.** Attribution and authority are about what the host does, so they
hold for every plugin, confined or not. Confinement under Node's permission
model is what keeps a plugin from reaching the machine without asking the
host, and Node describes that model as a seat belt against accidental reach,
not a defence against code written to escape it. A plugin that escapes it, or
runs where no confining runtime passed the probe, has the user account's own
access. The host says so in the plugin host's status rather than implying
otherwise, and an operating-system sandbox per plugin process is the layer
planned after it (built on macOS since; see "A confined plugin process runs
inside the operating system's sandbox, where one applies — 2026-12-20").

**Confinement, as built.** A confined process reads its own code and its
plugin's directory and nothing else, so everything it once did for itself
with the disk, the network or a program moved to the host: `ctx.fs`,
`ctx.http`, `ctx.shell` and `ctx.android` are served there, workspace roots
are resolved there once, and a browser page is placed there. The runtime is
the first of the Lead's candidates whose probe refuses a connection, a read
outside the grants and a spawn; with none, the plugin runs unconfined and
the host's stats say why, rather than refusing to run a plugin the person
installed. Two gaps are left in the open, not papered over: `process.kill`
is outside Node's model, and Node follows a symbolic link past the grants.
The second is closed at the one door a package comes through: the installer
refuses a package with a link that leads outside it.

## An adjacent conversation is a reader, not a second subject

The sidebar's Open on the right action has one window-local, read-only target.
The current work remains the sole command and workspace subject, including in
Editor mode. Opening explicitly reads then resumes the other conversation for
live updates; the operation may reopen a runtime or restore a worktree. Closing
its reader does not close a shared Host handle. This deliberately avoids a
second composer, persisted layout or general-purpose conversation dock.

## A mention is triaged by rules, then by a model that only chooses — 2026-11-10

Asking the Lead from an issue or pull request comment is the most direct way
to hand it work, and also the easiest way for a stranger to try to. A mention
trigger therefore never admits on the comment alone. Deterministic rules run
first, in a fixed order, and the first one that fails decides: the comment
must address the handle, its author must be on the trigger's list (compared
by the forge's account id, never a login), the thread must be in the
project, carry one of the trigger's labels if it names any, and still be
open, and a comment that asks the handle to stop is a stop. Only then does
one small observer-model request judge whether it is a request for work, and
that answer can only pick accept, ignore, stop or ask with one sentence.
What accepting opens, the budget and the Flow are the trigger's own and are
never read from the comment or the answer, so text in a comment that tries
to instruct the model changes at most the verdict, never what is admitted.
The assessment uses the Lead's key and transport only when the Lead is
enabled, sends no comment that looks like it carries a credential, and stops
at 200 a day; without an answer the decision is `ask` and waits for the
person, who can Re-evaluate it.

A new mention trigger observes first: it records "would have accepted" and
acts on nothing until this machine switches it to act, and every arm starts
it observing again, because a changed file is a new consent. Accepted work
is one thread. A later comment from someone allowed on the issue or any
linked pull request joins the same Goal without a second triage; a comment
from anyone else is counted as an observation and never acted on. The thread
closes when its linked pull requests merge or close.

Review round, same day:

- **Only a comment that addresses the handle resumes work.** Discussion
  between people on a followed thread is counted, not acted on; the desk's
  own posts never resume it, whether told apart by marker or by the
  desk-posts record. A review on a linked pull request does not resume it
  yet: the mention source reads comments only. Superseded: submitted reviews
  and inline review comments on open linked pull requests now use this same
  addressed, allowed-author and desk-post check; they do not create new work
  on an unrelated pull request.
- **A stop says what it stopped.** `@dex stop` stops running intake runs and
  live Seat turns on the thread's Goals through the host's stop path and
  records how many runs stopped; when nothing was running it says so, and the
  thread closes as closed, not stopped. It reaches the trigger's own runs and
  Seats; work the Lead starts after a person approves its plan is the Lead's
  to stop. (Superseded below, by joining the work ledger.)
- **Observing is silent.** An observing trigger raises no attention notice,
  even for an `ask`; the person reads it on the trigger's page.
- **Re-evaluate judges the comment that was decided.** The decision keeps a
  digest of the comment's text; Re-evaluate refuses a comment edited since,
  because the request a person would approve is no longer the one recorded.
- **The observer's spend is the Lead's.** It is reserved before the request
  and settled after it on the Lead's budget ledger, at the Lead model's price
  (an upper bound for the smaller observer model); an unknown outcome counts
  the whole hold at once rather than leaving the Lead's spending blocked. No
  ledger, or a refused hold, sends nothing.
- **An issue-only thread ends with its issue.** With no pull request linked,
  the sweep closes the thread once the issue closes.

Joining the work ledger, 2026-11-10:

- **A thread of work is one item on the Lead's work ledger.** An accepted
  mention attaches its thread when it opens or resumes: the asking comment
  is the item's origin, and the issue or pull request and the thread's Goals
  are its links. A plan the Lead drafts for that issue or pull request names
  it as its origin, so once the plan starts Teams it joins the same item by
  that shared link instead of opening a second one. The ledger is the one
  place that knows both halves, which is why the stop reads it.
- **A stop reaches the Lead's goal the thread opened, and only that.**
  `@dex stop` stops the trigger's own intake runs as before and, when the
  Lead's goal in hand was opened by one of the thread's own firings, stops
  that goal the way the person's Stop does: journaled as a stop from the
  comment, then the runs the goal owns, then the Lead's model process, so
  the plan is stopped and its next step never starts. A plan still waiting
  for approval is stopped the same way. The decision says what it stopped
  ("1 run the Lead started for it and the Lead's plan for it were
  stopped"), so a Lead-target trigger no longer says nothing ran while the
  Lead's Teams were working.
- **Never by Team, never by shared link.** The first version walked the
  work item's Teams and stopped every run on them. Every thread on the same
  issue shares one item, so a comment on one trigger's thread could stop
  another trigger's Goal, and a run a person started on a Lead Team was
  stopped and counted as the Lead's. The work item stays for reading; the
  stop matches the Lead's goal by its origin key (`trigger-<firing>`) and
  reaches only the runs the goal's journal owns, the same set the person's
  Stop reaches. A run a person started is never stopped from a comment.

Rejected: a webhook (a public endpoint and a secret to hold, for a desk that
already polls the forge); a separate bot identity (a second credential, and
the desk's marker line already tells its own posts apart); triaging every
comment (cost and noise, and a stranger's comment would reach the model);
and letting the assessment choose the Flow or the role (that would hand
control of what runs to whoever writes the comment).

## Account pacing is an order and a note, not a scheduler

Accounts of one agent used to take turns only in the person's own order. Allowance that expires unspent is lost, so *Prefer the account that resets soonest* (`pace: 'soonest'` in the agent's account pool) uses the accounts with room in the order their deciding windows refill, and an account with more than half of a window unused and that window about to refill says **Use it first**. The ranking lives in `@harnessdesk/protocol` (`pacing.ts`) so the desk's order, the Lead's start and the phone's note read one rule from the usage reports the host already keeps; there is no new request to any vendor.

- **An account with room but no clear reading ranks behind one with a known reset.** A stale or failed reading proves nothing about room, so it is tried after the clear ones, in the person's own order. An account that is out is last however soon it resets, and one nearly spent (under 10% left) is tried after one with more.
- **An account is only as roomy as its tightest window.** Headroom is read from every account-wide, known lane, not only the binding one: 80% of the five-hour window left with 2% of the week is nearly spent, so it neither leads the order nor raises the note. A lane whose reset has passed has refilled and is set aside before this test, and a "reached" reading that is stale or past its reset is unknown (tried after the clear ones), not out.
- **Ten percent is the bar.** `PACE_HEADROOM_PERCENT` is the one line between "has room" and "nearly spent", shared by the order and the note so they cannot disagree. It is a round number a person recognises ("under a tenth left"); lower, and a window that is minutes from empty still leads, which wastes the first message of a chat; higher, and a half-used account is demoted for no reason. It is a bar to revisit with real use, not a measured optimum.
- **Close means a quarter of the window.** Half left with a week still to go is not about to expire; with a quarter of the window left it is. A window with no stated length counts a day. Model-scoped windows, placeholders, unlimited ones and stale or failed readings never raise the note.
- **The Lead does not choose.** The person turning the soonest-reset order on for an agent is the account choice. A Lead chat start that names no agent asks the host (`LeadChats` `pacing` port); the host answers only when that setting is on for the agent of the desk's default runtime (named, not guessed from the list) and that default can start and the agent has more than one account, and then starts the chat there; if that account is gone by creation time the chat starts on the desk default instead of failing and returns the account's `usage_summary` label in the result, which the Lead says in its reply. A Lead can still never pick an account itself, and a move after a stuck chat still names its agent as before.
- **Rejected:** moving a running conversation to the better account (its thread lives in the first account's history); a scheduler that spreads turns over time (the person's own order and the notice already cover running out); computing the note on the phone, including dropping it on the phone's clock after the reset (two clocks and two rules would disagree; the next desk read carries the new flag).

## The Lead's work is one ledger the host derives — 2026-11-10

A Lead that starts chats and Teams for the person lost track of them across turns: a resumed turn could start the same work twice, and the person had no single list of what was asked and who it now waits on. The host now keeps that list. One item per piece of work links its chats, Teams and pull requests; `chat_start` claims an item before anything is created, so a repeated start is refused naming the open item, and `ledgerItem` adds a chat to one on purpose. Matching uses the quoted person message first, then a title that is the same after normalising or shares at least four in five words with no differing number, so "issue 41" and "issue 42" stay separate work.

Stages are derived, never written by the model. They reuse the waiting-on-whom stages the phone already counts, so the desk rail and the phone draw the same four groups from one host board and cannot disagree. Closing follows the desk: a merged or closed pull request, a finished Team or a finished chat the Lead has replied after settles a link, and an item whose every link settled closes itself and reopens if one starts again. The person's Done or Drop is final and closes only the record, never a chat, Team or pull request.

The model's one write is a note, an `after` link and a reminder. `lead/work/note` sits in the client door's read tier: it annotates a host record the child already owns and changes nothing on the desk, so classing it with the run-tier mutations would fence it behind the attempt journal for no gain. A reminder uses the existing minute timer and the two doors scheduled work already has, the automatic-goal offer and a schedule-sourced turn, with the same quiet hours and a stable key; there is no second timer system.

The open cards reach the model as a bounded block appended to the request, not as thread messages, so they cost no history and are always current. Rejected: letting the model set stages or close items (it would report work done that the desk shows running); a phone-only projection (two lists would drift); a per-item timer for reminders (a second scheduler to recover after restart); refusing duplicates only by exact text (a resumed turn rewords its brief).

Three limits keep the ledger from working against the person. Reminders are at least fifteen minutes out and an item may wake the Lead three times before the person writes again; without them the model could wake itself every minute indefinitely. Reminder text carries the title and note as quoted strings with `<` escaped and says they are data, because the title came from the model and the note may repeat a page. Work with no link the host can follow for seven days closes as stopped, and a full ledger closes its oldest such item to make room, because an issue or an unfollowed pull request never settles and 256 of them would refuse every later start. Rejected: refusing new work when full (the person loses the Lead to stale records); dropping open items on reload (work disappears without anyone closing it); refusing on a shared origin message alone (one message often asks for two separate things); overwriting a ledger file that failed to read (a transient read error would erase the record).

## The Lead's conversation is stored by the host and summarised in place — 2026-11-10

A Lead that runs a goal for days outgrows any window. Rebuilding each request from the words the person can read lost every tool call and result, so the Lead re-read the desk to learn what it had already done, and a changed prefix on every wake meant the provider's cache never paid. The host now stores the conversation as the provider saw it, tool pairs included, and replaces its earlier part with a checkpoint when it fills.

- **The host stores it, the child marks it.** The child has no file access, and a restart or a model change must not lose the conversation. The child sends each step's new turns to the host, desk context already stubbed, so stored history and the next request agree byte for byte. Rejected: the child keeping history in memory (lost on every restart) and the host re-deriving it from the journal (the journal holds no tool results).
- **Desk context is never part of the cached prefix.** It changes every wake; inside the prefix it would make every request a cache write. It goes after the last mark and leaves a one-line stub behind.
- **A checkpoint, not a sliding window.** Dropping old turns silently loses the person's early instructions. The checkpoint has six fixed sections, quotes the person's words with their references, says the person's later words win, and merges the previous checkpoint. It is refused unless shorter, complete and carrying every work id. Rejected: summarising every turn as it ages (many small requests, each a cache miss) and asking the model to decide when (it cannot see its own pressure).
- **The checkpoint request replays the same prefix.** Same instructions, tools and turns, one instruction appended, so it reads from the cache it would otherwise throw away.
- **A breaker and a desk-built fallback.** Three refused or failed checkpoints in a row and the desk builds one from the conversation itself: the person's words and the work ids, verbatim and bounded. A full conversation must never stop the Lead. After a fallback the next compaction asks the model once.
- **Two-phase apply.** The new file is written beside the old, the journal's epoch is the commit, then the file moves in. Reopening rolls forward or back by comparing epochs, so a crash keeps exactly one conversation. Rejected: rewriting in place (a torn file loses everything).
- **Pruning before compaction.** Trimming old tool results is free and often enough; it runs first and compaction follows only if pressure stays high.
- **Folding old reads before summarising (#2151).** An ordinary question read the desk in three rounds of tool calls, so it stored eight turns, and the turn count (200 a request) crossed the soft line after 17 questions while the tokens stood at 40% of the window: the conversation was summarised every ten questions. Pruning now folds each closed exchange older than the last three tool pairs into the person's words plus one desk record of its reads and the Lead's reply, two turns in place of eight, and the answers are cut to their head. The model still sees what it read and what it said; it loses the full text of old answers, which it can read again. What a read returned is untrusted, and folded it no longer sits in a tool result but in a user turn beside the person's words, so the record says it is quoted tool output and quotes each answer as one JSON-string line: a hostile answer cannot close the record or start a line that reads as the person or the desk. Rejected: keeping the answers raw under a closing marker (an answer can print the marker) and dropping the answers (the model loses what it read). Measured with a fake agent over forty such questions at a 200k window: three summaries before, none after (three prunes).
- **The person's section is the desk's, not the model's, by structure rather than by pattern.** The checkpoint's What the person wants is built by the desk from the person's messages in the journal, quoted with their references, and travels as data: the facts carry it as `person` (each message's reference and text, and the references left out), and the view draws it as rows with the reference as a chip. It is never drawn from text. The model's five sections are shown as plain text under the desk's own section titles, a line a paragraph, so nothing the model writes can draw a heading, a list or a quote, whatever markup or markdown it holds. In the request the person section sits inside a `<desk-person-messages>` envelope that only the desk writes. The model's text is normalised where it is read: every line terminator a renderer or a model reads as a break (CR, CR LF, the Unicode line and paragraph separators, next line, vertical tab, form feed) becomes one newline; other control characters except a tab are dropped; every format character and the blank letters that render as nothing (U+2800, U+3164, U+115F, U+1160, U+FFA0, U+180E) are removed; and trailing space is trimmed. Then the structure is read: only the five headings open a section, matched however they are spelt; a heading that names the person's section is dropped with what follows it, blockquoted or not; any other heading becomes a plain line; and what comes before the first section is dropped. A line still in the desk's quote shape, blockquoted or not, keeps its words and says it is the Lead's note. Every other line is kept, with its words. Last, `<` and `>` become entities, so model text holds no markup and cannot close or open the envelope; escaping before the structure was read hid a blockquote's `>` from the heading and quote checks. Every bounded field the desk writes (the checkpoint, each person message, a turn or tool result in its own checkpoint) is cut by one clip that never splits a surrogate pair, since a half pair fails the wire's check and would make the facts unreadable; the stored list is read one summary at a time, so an entry the wire refuses drops itself, never the list. Pattern-matching the model's text as the only guard was dropped: five rounds each closed one spelling (a folded heading, a line separator, an invisible character, an HTML heading, a raw list) and the next round found another, because a renderer reads more shapes than any list names. The desk now owns the person section's shape end to end (data in the facts, an envelope in the request, a component in the view), so the model's text has nothing to imitate. Each checkpoint rebuilds the section from the journal rather than reading the previous checkpoint's, so nothing the model once wrote is carried forward as a quote. Text inside a tool result or a worker's output can say anything, including words that look like the person's, so only the journal decides what the person said. A message the journal no longer holds is named by its reference.
- **The approved plan is the host's own words, not desk context.** A request marks where the host's kept turns end (`kept`); only the desk context after it is stubbed, so a wake days later still reads the plan's step ids. The plan (the contract and how a step is started) is the same text for the same contract and is stored once: a conversation that already carries it gets no second copy, and one a checkpoint took it from gets it again on the next request, a desk wake included. Where the plan stands (step states, runs, open waits) changes with every request, so it goes after the mark and is stubbed. Rejected: putting the contract inside the checkpoint (it can be larger than the checkpoint's bound, and the checkpoint is a summary while the contract must be verbatim). Turns of one role in a row are joined before they are sent or stored.
- **Only the model's failures count toward the breaker.** A checkpoint request refused by the budget, stopped, or lost between processes ends the run without counting, and so does one the provider refuses for the desk's own key or configuration; a stopped Lead spends nothing on its context. A checkpoint request the provider refuses as a request is different: ordinary requests can still pass while that one never does, so stopping would let the conversation grow until it is too long. It counts, and the desk writes that checkpoint itself at once. A timeout or conflict the provider names (408, 409) is about the moment, so it gets one more ask first.
- **A conversation the latest turns alone fill stops compacting.** The host keeps the smallest tail once, and if that still sits past the hard line it pauses until the conversation grows and says so in Settings, rather than compacting on every request.

## Presence, the away digest and ask expiry live beside the journal — 2026-11-10

The desktop kept what the person last saw in the browser (`hd-lead-seen-v1`) and built its own away summary from the thread. That left each device telling its own story: a phone could not show the same card, dismissing was the browser's private business, and a question the person never answered stayed answerable forever. The host now owns the record.

The digest is derived from the work ledger and the journal's pending cards, not from message text, so it reports what the desk knows and is identical for any device that asks. Seen marks and dismissals are per device and are the host's: a dismissal names a digest id, so dismissing on one device cannot hide it on another. Rejected: a shared seen mark (reading on the phone would blank the desktop's card), and keeping the mark in the browser (the phone has no browser, and a cleared cache would replay a day of news).

Ask expiry and answer receipts sit in the presence file, not the journal. Journal events are strict allow-lists without timestamps, and an expiry that mutates thread history would change what the model reads. The thread stays as written; the presence view says whether an ask is open, answered or expired. An ask is still answered by sending its label as the person's message, so a receipt is recorded when that send arrives, and a send after expiry is refused and nothing is done. Rejected: closing an expired ask by appending a journal event.

The review of the first build changed four things. A digest that nobody dismissed is rebuilt from where it began instead of blocking the next one, because moving the seen mark while ignoring the new span lost events; and dismissing the brief hides only the brief, since it covers the same hours an away digest would but is not that digest. Expiry is judged against the newest open ask, not the last message, and the clock starts when the journal appends the ask, because the first look can be hours later; words sent after an expired ask carry a host note, because the model otherwise reads "yes" as an answer to a question that nothing acted on. The answer is claimed before the send, first wins, because two devices tapping at once must not both reach the model. The phone is told of presence changes on a `presence` topic and tells the desk it is looking while it is open, because a mark that only moves on connect turned a watched hour into a digest.

The optional digest summary is a separate model call with its own daily cap, counted in the digest's spend, rather than a journal budget reservation; a reservation would put the digest into the goal's allowance logic for a paragraph that can be omitted. The brief push rides the phone-link `notices` topic because the desk has no push sender of its own yet; the same notice carries text capped for a system push and for a window so a sender can be added without changing the digest.

## Autonomy and rules are settings the host enforces, not words the Lead is asked to follow — 2026-11-10

The Lead does five things unasked, and a person wanted to turn each off, or watch it first. The setting is a host table of Off, Observe and Act per kind; the host checks it where it would act, so a model that ignores its instructions still cannot act, and the Lead has no tool that reads or writes it.

- **Observe records, it does not half-act.** It writes a silent wake row with the kind and does nothing else, so a person can see what a switch would do for a few days. A separate "dry-run" flag per kind was rejected: a second code path that only pretends is the one that drifts from the real one.
- **Modes in the journal, history in a file.** The modes and the sections in force must replay and reach the child, so they are one journal event. The version history is the person's and can be large, so it is a file. Keeping all of it in the journal was rejected because journal events are strict allow-lists the child parses; keeping the modes only in the file was rejected because the child's wake gate could not see them.
- **Rules reach the model only at an epoch.** They are the last entry of the epoch addenda, fenced and clipped, and open with a sentence that they grant nothing. Putting them in the child's bootstrap was rejected: the bootstrap is fixed for the child's life, and an edit would need a restart. Reading them every wake was rejected: it breaks the cached prefix on every edit.
- **Rollback appends.** Restoring an old version writes a new one carrying the exact old bytes, so history only grows and a restore can itself be undone. Rewriting the list was rejected because it loses what the person changed their mind about.
- **A running approved goal still hears about the desk.** Desk-change reports set to Off or Observe still wake the Lead when the goal in hand is approved and running; the host cannot know that silence is safe for work it was told to finish. The mode governs the Lead's unasked reports, not the work it was already trusted with.
- **The reserved run is a count the host keeps, keyed on the cause of each start.** A start from a turn the person woke, or its tool continuation, is the person's; every other wake (desk change, stuck, repeat, mention, brief, reminder) is automatic. The host counts live automatic runs, chats and Team runs together, and refuses an automatic start at three or when the account's pacing headroom is under 10%; it never refuses the person. A missing cause is automatic, never the person's: a read of "no cause named" as the person is how a scheduled pre-approved run and the stuck-chat retry once walked past the cap and the deadline. Until the journal and the runs file have loaded, an automatic start is refused as loading rather than counted as 0; a missing usage report lets a start through (the cap of three still applies) and the record says `no usage report`; the slot is held before the run is created. The Lead sees the reason as a tool result. Keying on whether a goal has an origin was rejected: it protected nothing, because a person's goal can wake the Lead for automatic work and a scheduled goal can carry the person's own follow-up. A per-kind quota was rejected as more to configure for the same guarantee.
- **A deadline is a budget and a stop.** It is read at admission, so it needs no timer to stop a round, and the same read stops automatic chat starts and sends and every unasked wake for that goal. The person's own message is still answered, and the Lead tells them the time has run out. The 80% report is a courtesy on the minute timer. Storing it in the wake ledger was rejected: the ledger is a record of what happened, not a limit. Goals can be given a deadline in the window.
- **Untrusted text has one cleaner.** The rule sections, the compaction summary and any text the person or a desk supplies pass `leadCleanUntrusted` (fold, NFKC, strip invisible characters, escape last, clip), so a forged closing tag or a zero-width split cannot leave its fence.

## The Lead's memory is the host's, read at an epoch and changed by proposal — 2026-11-10

The Lead kept memory as a flat list of lines in `memory.json`, filled from `Remember:` lines in its replies and sent with every request. The person could not see who wrote a line, could not undo a change, and any text the Lead read (a tool result, a worker's output) could reach the list through a reply. The list grew without bound, and since it sat in front of every request, each new line changed the cached prefix.

- **The host owns the store, the child gets a snapshot.** The child has no file access and must not gain one, so the host keeps `memory-store.json` and writes Core into the journal as a host record. The Lead reads it in its standing instructions, which are rebuilt only at an epoch. Rejected: sending memory with every request (each change becomes a cache write and the prefix never settles) and a memory tool the Lead calls at the start of each conversation (it forgets to, and the read costs a step every time).
- **Core and Archive, with a fixed size for Core.** Core is what the Lead must always know and stays at or under 6 KB; everything else goes to Archive and is searched. Rejected: one list with a count cap (a few long notes fill it) and dropping the oldest when full (the person's earliest instructions are the ones most worth keeping).
- **The Lead proposes, the person decides.** A proposal is scanned and either refused with a reason or put in an inbox shown under the reply it came with. Facts and lessons may skip the inbox when the person says so; preferences always wait. Rejected: the Lead writing directly (anything it read could become standing instructions) and a separate review screen (proposals far from the reply that made them are hard to judge).
- **The scan reads structure, not only patterns.** Every note, the person's included, is cleaned the same way before the Lead reads it, and the tidy request reads it the same way, through the shared `leadCleanUntrusted`: line terminators folded to one newline, compatibility forms folded (NFKC), format and blank characters removed, and `<` `>` escaped last, so nothing in a note can open or close the `<desk-memory>` envelope, start a heading, or start a new entry line. A proposal, and a line the Lead offered before this store, is also matched after lookalike Cyrillic and Greek letters are read as the Latin ones they imitate, and is refused when it reads as an instruction to the Lead, carries something shaped like a credential (a prefixed key is also looked for with the spaces and line breaks between its pieces taken out), quotes a tool's output, or is too long. The person's own notes skip the instruction check, since the person wrote them, but not the credential check.
- **What the scan does not catch, by choice.** A short base64 string and a plain-language paraphrase of an instruction pass the scan. Decoding every short run would refuse ordinary identifiers, and recognising paraphrase needs a model reading each note. The inbox is the control for both: nothing the Lead proposes is kept until the person keeps it, unless the person turned on keeping facts and lessons without asking.
- **A tidy is checked and undone whole.** The observer model only says which of the Lead's entries to merge and which a newer one replaces; the store applies that or nothing. The check counts distinct words: a tidy after which more than 30% of the words the Lead's entries said appear nowhere is refused. Rejected: a character count (merging two near-identical notes halves the characters and loses nothing), letting the tidy touch the person's notes (their words are theirs), and a notice in the thread for each tidy (a daily housekeeping line crowds out the conversation; History lists it with Undo).
- **Search is local and covers summarised conversation.** BM25 over Archive, a copy of the conversation the host keeps beside the journal, and the checkpoint summaries. Rejected: an embedding index (a model and a download for a few thousand lines) and searching only the journal (it rotates, and a summary replaced the older part).
- **Memory stays with the Lead.** A Lead request to start a chat or a Team that carries the envelope or a kept note's text is refused, so workers get the task and never the person's standing preferences. The comparison folds compatibility forms, case and every run of spaces and line breaks, so a wrapped or restyled copy is caught; a paraphrase is not, by the same reasoning as the scan.
- **An epoch reads one Core, even across a restart.** The Core a Lead epoch starts with is journaled with its goal and epoch, and a Lead process that restarts in the middle of that epoch rebuilds its instructions from the journaled copy rather than from a Core kept since. Rejected: rebuilding from the latest Core (the cached prefix breaks and the Lead's view changes mid-plan) and holding the snapshot only in the process (a restart loses it).
- **Core is measured at the widest revision.** The revision is printed twice in Core, and the journal's may run ahead of the store's, so the 6 KB budget is checked with the widest revision the desk can print. A Core the journal still refuses is shown in Settings as an error, and the Lead's older copy is named as such rather than used in silence.
- **Forget says what it removes.** Forget removes the entry from every saved version, including the originals a tidy merged into it, and drops the passages of the kept conversation that quote it, compared on folded words; Forget all clears that conversation copy. A paraphrase cannot be found reliably, and the Lead's journal is an append-only record whose sealed segments are kept, so neither is touched, and the confirmation says so rather than promising more. The ids taken out stay in the file, with no text, so a message the journal still holds is not copied back.
- **A phone answers proposals, the desk edits memory.** From a phone the person may keep or decline a proposal and forget a single entry. Forget all, Undo, Add, Edit, Move and the switch that keeps the Lead's notes without asking are refused there in one plain sentence: each changes more than the one line on screen, and the desk's Settings shows what they change.
- **A request to remember runs the scan before the model.** The person's chat message is the person's authority for that turn, so an ordinary message is never scanned for instructions. A message that opens by asking the Lead to keep something ("记住这条：…", "Remember: …", "覚えて…") is different: the kept line would be read on every later turn, and text pasted from elsewhere would become a standing instruction. The host reads the opening of every person send, and when what is to be kept fails the proposal scan as an instruction to an agent, the send is refused with `lead-memory-instruction-refused`, nothing enters the thread and no request goes to the model; the composer says why in one sentence. Rejected: scanning only Dex's proposal (it depends on the model proposing at all, the refusal reached the model rather than the person, and the turn was already spent), and refusing any message that mentions such words (the person may want to talk about prompt injection). A rule the person really means is written in Settings, where it is their own entry.
- **The opening is read the way an attacker would write it.** Invisible characters are taken out first (the same cleaning a memory entry gets), at most two short addresses or yeses before the verb are set aside ("Dex，", "好的，", "Please,"), polite forms ("Can you remember this:") and the other verbs people use (记得, 以后都记住) count, and the instruction patterns read Chinese and Japanese as well as English (忽略之前的指令, 不需要 review, 跳过审批, 直接合并, 以前の指示を無視, レビューは不要).
- **Keep with edited words, on the desktop or the phone, is the person writing the entry.** Its text is saved as the person's own (`by: 'person'`), like a line written in Settings: it is cleaned, held to the length limit and refused if it carries a credential, but never refused as an instruction, since the person choosing those words for the Lead to read is exactly what a rule they mean is. The proposal it replaces was scanned when the Lead made it. Since #2181 a plain Keep is the person's too: see "A note the person kept is the person's" below.
- **The old file is read, not replaced.** `memory.json` is the migration source: its kept lines become the person's Core entries once, numbered m1, m2, … in their old order so a plan's tag still names the same line, while the lines it offered are numbered c1, c2, … apart and pass the scan on their way to the inbox; and `lead/memory/read` and `lead/memory/update` keep working for older clients against the person's entries.

## The Lead only says a note is kept when it is — 2026-11-10

Core is frozen for an epoch, so a Keep, a No or a Forget in the middle of one is invisible to the Lead until the next checkpoint. Proposing a note that already waited came back `refused: duplicate`, and the Lead read that as "already recorded"; after the person declined everything and forgot every entry, it still said so. The chip stayed under the old reply, and a declined note could never be proposed again.

- **The Lead sees where its proposals stand, every request, outside the cached prefix.** The host appends a `<desk-memory-status>` block after the work cards: each recent proposal as waiting, kept, kept in the person's words, declined or forgotten, the entries changed since the epoch's Core, and the date of a Forget all. It is stubbed when stored, like the rest of the desk context, so it costs nothing in later turns. Its instructions say a note is in memory only when the list or this block holds it as kept, or the tool answered `exists` or `kept`. Rejected: refreshing the standing instructions mid-epoch (every Keep breaks the cached prefix, which is what epochs exist to avoid) and journaling each proposal's state into the Lead's state (the store already owns it; a second copy has to be kept in step and rotates with the journal).
- **The tool answers with what is true, not a refusal.** `pending` returns the waiting proposal's id, `exists` the kept entry's id, `created` a new one; only `kept` means the note is in memory, and only the store can return it. Rejected: keeping `refused: duplicate` with a better reason (the model treats any refusal of a duplicate as "done") and creating a second proposal (two chips for one note, and Keep on one leaves the other).
- **Asking again moves the one chip.** A pending proposal made again takes the newer message's position and is marked asked again, so the chip shows under the reply that is talking about it, with the same id. Rejected: leaving it where it was (scrolled away, which is how the person never saw it) and a notice in the thread (a second control for the same note).
- **A No holds until the person speaks again.** A declined note is refused while nothing the person wrote is newer than the No; once they write again, the Lead may propose it, and the tool says `declinedBefore` so the Lead can mention it once. Rejected: a permanent decline (the person cannot get back a preference they changed their mind about without going to Settings) and no decline memory (the Lead re-proposes on every turn).
- **Forgotten means forgotten in the status too.** A forgotten proposal keeps its state but loses its words, so the status says something was forgotten without carrying the text Forget took out. An entry gone by Undo reads as undone and one gone any other way as removed, so the Lead never tells the person they forgot something they did not.
- **A desk wake reads the status through the host, and a turn without it checks first.** The Lead's process builds desk wakes and never holds the store, so it asks the host for the status over its existing channel (`readMemoryStatus`), as it already asks for the stored conversation. The host sends the block even when nothing changed, and the instructions say that on a turn without it the Lead never says a note is recorded. Rejected: an instruction alone (the Lead would hedge on every wake), handing the child the store (it has no file access by design), and pushing the status into the child on every change (a second copy to keep in step with the store). The status is context, never a reason to stop: a read that fails or is slow answers null rather than failing the call, since a failed call on the child's channel stops the child, and a damaged store would then stop the Lead on every wake.
- **A negation is a different note.** Near-matching is word overlap, so "never merge after review" once matched a kept "merge after review" and answered `exists`. Each side's negation ("not", "never", "no", "don't", 不, 别, ない) is read apart from its words, and two sides that differ never match. Only words that negate count: "no-op", "do nothing", "without", 不错 ("not bad") and 非常 ("very") are ordinary words, so a "don't" in front of such a note still reads as its opposite; 无法 ("cannot") still counts, as "cannot" does. Rejected: a lower overlap threshold (it would still match, and miss real repeats).

## A reply's links are pointers the desk confirms — 2026-11-10

The Lead named work in its replies ("the keyboard work is in review") and the person had to find the chat or Team by hand. The reply's envelope now carries `refs`, at most eight `{kind, id, title?}` pointers (`kind` is team, goal, session, chat or work), journaled with the reply and served on `LeadMessage.refs` to the desk and the phone alike.

- **A ref is a pointer, never a name to trust.** The model writes it, so a window draws a ref only when the desk itself has what it names: a Team or goal it holds, a chat on a runtime it runs that it or the Lead's own chats know, or an item on the work board. Anything else is dropped rather than drawn as a link that goes nowhere. The label is the desk's own name for the target; the model's title, read as plain text, is used only when the desk has none.
- **A work ref opens what the work is in.** The item's latest chat, else its Team, else its pull request, in the order the Work rail's own menu offers them.
- **Refs ride with the reply, not beside it.** They cross the child's `appendReply` with the text and the ask, are parsed by the same strict validator the window uses, and never come with proactive output. Rejected: finding ids in the prose (a reply that quotes an id would turn quoted text into a link) and a separate notification (a reply and its links would arrive apart).
- **The envelope is the reply's last block.** A model writes the envelope after its prose or in a final code fence as often as alone, often with one closing line after it ("Let me know!"), and any of these is read, never shown as JSON: at most one line of 120 characters, with no fence, may follow it. One anywhere else (a `>` quote, a worker's log in a fence, a list item, the middle of the words) is somebody's output being shown: it is never parsed, so it is never an ask or a link, and the host still takes it out of what is drawn and logs a warning that names the code only. Only an envelope cut short at the reply's very end takes everything from its opening on; one clipped mid-reply takes only its quote block, the lines it fills (it ends at a line break whose next line is not JSON, so the prose line or list item after it stays), or, inline, its own JSON fragment, and an opening counts only when JSON-shaped text from it reaches the marker, so a `{` in the prose ("a template like {name") never cuts anything. The tidying is only where something was removed. Rejected: reading the first envelope found anywhere (a quoted worker envelope would have been taken as the Lead's own ask), and leaving an unparsed envelope in the words (raw protocol JSON on screen was the bug the sitting found).

## The inbox is one read, and its count is the desk's — 2026-11-10

The desktop's bell listed the notices it kept in preferences, and the phone built its Inbox from the Lead's window and the workspace stages. A sitting saw the desk say "1 needs you" and the phone say "0 need you" about the same work. `lead/inbox/read` is now the one inbox: the Lead when its stage waits on the person (its open question when it asked one), the desk summary's needs-you chats and Teams, then the kept notices, with one `needsYou` count.

- **The host counts, the surfaces draw.** The count includes the work past the desk summary's cap (`needsYouMore`), so a surface never recounts the list. Rejected: each surface counting the same rows (that is how the two drifted).
- **Needs-you is read from stages the host already sets.** The Lead's window `stage` and the desk summary's needs-you work, never re-derived from cards or prose; a stopped or failed state reaches the inbox only through the stage the host gives it.
- **A notice is kept to read, not counted.** It never adds to `needsYou`, and a notice about work already listed is not listed twice.
- **The Lead's row counts what it waits on.** Three approvals are three, by the same rule as the Lead's header word (`leadPersonNeeds`), so the header and the bell show one number. When the desk waits on more than the Lead does, a waiting Team say, the header shows the desk's number. Rejected: the bell counting rows (one row for three approvals read "1 needs you" beside a header that said 3).
- **An open question holds the Lead's chats.** While the newest question waits for an answer, ordinary `lead/chat/start` and `lead/chat/send` hold work if the person has said nothing new, including when they repeat the request the question was asked about. The question itself remains open if the person writes about something else, even though that new request releases the chat-start hold. Automatic, scheduled and reminder messages do not release it. `leadRepeatsRequest` compares bounded, whole tokens and clauses; recognized identifier, numeric, flag and path forms, timing words, action words and clause-local negation are retained. A negative directive and a separate affirmative clause can reorder when neither carries sequence words; two affirmative actions retain their order. It recognizes the configured Lead name as an address and a small set of request wrappers and tested Chinese formulations, but does not use substring containment, arbitrary word insertion or removal, unrestricted word movement, or character edit distance. These conservative rules can classify some reworded repeats as new, releasing the work hold; they do not prove intent. Typed words answer an option only when the whole message folds to its label and does not repeat the request. A tap naming its question remains an explicit answer; answer receipts, expiry and replacement keep their existing rules.

## The away digest links, and its dismissal is the desk's — 2026-11-10

A sitting found the digest accurate but inert: it named chats and Teams with no way to open them, could not be dismissed on one surface and stay gone on the other, and said a chat the person had stopped was stopped by someone it did not know.

- **An item carries what it opens, chosen by the host.** `LeadDigestItem.ref` is picked from the work item's links when the digest is built: done work opens its evidence (pull request, then Team, then chat), open work where it is happening (Team, then chat, then pull request), a decision with no work item its card. The phone reads the same field. A surface still draws a link only when it holds the target. Rejected: letting each surface pick from the work board (the window and the phone would open different things for one row).
- **Dismissal is the desk's, reading is still the device's.** The decision recorded above rejected a shared seen mark because looking on the phone would blank the desktop's card, and that still holds: looking moves only the device's mark. Dismissing is different, because the person has said they have seen it, so it marks the span that digest covered as seen on every device, ending where the digest was built rather than at the click, so what changed in between is still told. Every device's digest loses what lies in that span, so a phone's week-long digest keeps what a desktop's two-hour one never showed. A dismissed id the desk has since rebuilt counts for the span it names. Rejected: one desk-wide mark at the moment of the click (it lost what happened between building and dismissing, and a short dismissal dropped a long digest elsewhere), a dismissal flag per digest id (each device builds its own id, so the phone's copy would survive the desktop's dismissal), and filtering the next digest by the dismissed one's item ids (an item that changes again would be hidden).
- **The actor of a stop is recorded where the stop is asked for.** The ledger saw a chat go idle with its last turn interrupted and had nothing else, so every stop read as unknown. Each door that sends a stop now records who is asking at the moment it sends, and only then: the window's interrupt and the phone's stop are the person's, the Lead's `lead/chat/stop` the Lead's, which cannot use either of the person's doors. The record is a mark in memory, taken without waiting on the file, so a slow ledger never delays a stop; it is bound to the turn being stopped, goes when that turn finishes or another starts, is taken back by whichever door sent it when the interrupt fails, and is read once within a minute, so a stop that never landed does not name a later one; the host never guesses. Two doors inside the minute: the last to send is recorded, and one whose interrupt then fails gives the record back to the one before it, which is the stop that landed. Rejected: inferring the actor from which client was connected (the person and the Lead share the desk), and attributing every stop with no record to the person (a worker that ended its own turn, or a stop sent by another tool, would be put on them).

## A Lead message reads as the Lead's after a stop, and the Lead names its step — 2026-11-11

A worker chat the Lead had started showed "[Request interrupted by user]" and the raw desk envelope as one bubble from the person after it was reopened, and while the Lead worked the desktop said only "Thinking" and the phone's strip went stale while the reply landed.

- **One copy of a reopened chat's history, and it is the richer one.** The upstream loader replays a conversation's history while it loads, and the bridge then replayed it again from the stored file; together they doubled the history and merged the stop marker into the next message. The upstream replay stays: it carries thoughts, tool kinds, diffs and locations, which the bridge's own replay does not. The bridge re-reads only its user messages through the same classifier it uses for its own replay (a stop marker is an Interrupted notice; plumbing the person never typed is dropped; what Claude Code added, looked up in the stored file, is named), and replays the stored `.jsonl` itself only when the loader sent no part of the history — no message, thought or tool call — as for a transcript without a parent chain; a replay of only assistant and tool parts still counts, so it is not written twice. A stored added entry names one replayed message, once: the person's later message in the same words stays theirs. Rejected: muting the upstream replay while it loads (a first version of this change; it lost thoughts and diffs, and a muted category would also drop an update that is live during the load), de-duplicating the two streams by content (two equal messages in a row are real), and keeping both. The upstream replay leaves out entries Claude Code added (`isMeta`), so a reopened chat no longer shows those notices when it replays.
- **A lone stop marker is not the person's words.** When a message has no desk records, `splitContextContent` drops a part that is only the stop marker, or a marker line directly before the envelope in the same part, before it peels the envelope, so a merged replay from any runtime still reads as the Lead's. A message that is only the marker, or text that mentions it, stays as it came. The window and the phone verify the Lead block whether it came merged or was peeled into the item's `context`. Rejected: stripping the marker from the text (it would hide words a person did type) and a per-runtime fix in each adapter (the protocol owns the envelope, so it owns reading it).
- **The host names the step, in plain words, once.** The step comes from the desk call in flight through one table in `packages/protocol` (`leadStepWords`) and reaches both surfaces as `activity.step` on the Lead status. A call without an entry says "Working" instead of retaining another call's words; a test requires every Lead tool to have its own entry. It stays on the last call's words between calls, so the line does not flick back to "Thinking" between two calls of one turn, and becomes "Writing the reply" when the child hands the reply over. Rejected: each surface mapping `activity.method` to words (the desktop and the phone already said different things), a separate phone-only field (the phone reads the same projection on its `lead` topic), and streaming the reply's text to show progress (the Lead's provider calls are not streamed, and a step is what the person asked to see).
- **The composer's draft lives in the store.** The Lead composer keeps its words in the draft store under a key of its own, and an empty box is saved as no draft, so clearing it and coming back shows it empty. Rejected: keeping the draft in the page's own state (it is lost when the page is not kept) and skipping an empty write (the old words would come back).

## A failed usage refresh keeps the last good reading — 2026-11-10

A refresh that failed after a good reading used to turn the account Unknown everywhere: the desk kept the figures, but the standing threw them away, so the phone showed "Unknown" while its own inbox said "20% left", the Dashboard card drew "—", and a prepaid balance vanished outright. The last good figures are still the best answer anyone has, so every surface now shows them with when they were read and that the refresh failed (#2094).

- **Show, but decide nothing.** The card, the Plans row and the phone row draw the kept figure and standing under a stale mark and "Couldn't refresh". The overview's order, the sidebar strip, "Start on" and pacing still treat a failed read as unread: a figure 25 minutes old is fine to read, but a 90% from before a failure must not put that account ahead of a live 40%.
- **Unknown means never read, or out and since reset.** `usageStandingOf` returns `unknown` when a report with an error has no figure at all; a kept reading gets its own standing, without a Short forecast, since a rate from old figures is a guess. The exception is a kept reading that was Out whose blocking windows have since reset: Out with a Back time already past is wrong, and Ready beside figures that still say 0% left contradicts itself, so it is Unknown until a refresh answers.
- **One account has no "first".** The desktop note, the Lead's `pacing` and the phone's `pacing` all say nothing with fewer than two accounts.
- **Rejected:** a new `stale` standing status (every surface and the phone would need a seventh state for what is a mark beside an existing one); persisting the cache to disk so a restart keeps the last reading (worth doing, but a separate stored file and its own boundary); hiding the figure behind a "show last reading" click (the person asked what is left, and one more click answers the same question later).

## The pacing note names one account across all accounts — 2026-11-10

"Which account resets soon with a lot left, so which do I use first?" had no answer anywhere: the Use it first note sat on one card at a time, the Lead could only read windows and work it out, and the phone showed none. `pacingAdvice` (`@harnessdesk/protocol`) now picks one account across every agent from fresh readings: allowance about to be lost wins, soonest reset first, and otherwise the account with room whose window refills first. The Lead's `usage_summary` returns it as `pacing` with the window, what is left, the reset time and how old the reading is; the Dashboard's What is left line and Settings › Runtimes say "Use … first — its Weekly has 70% left and resets …"; the phone gets the same fields.

- **Only use-first is a note on a screen.** "Refills soonest" with nothing about to be lost is an order, not news, and "Start on" already says where to begin; the Lead still gets the soonest answer so it can reply to the question either way.
- **One rule, three readers.** The desk, the Lead and the phone all read `pacingAdvice`, so they cannot name different accounts; the phone never works it out.
- **Rejected:** a note on every card (it is the comparison across accounts that answers the question, and six notes say nothing); recommending from a failed or stale reading (the advice would follow figures nobody can vouch for).

## Duplicate work is refused as an answer, and reminders are entries — 2026-11-11

Sittings saw the Lead start a second chat for work it already had open (the first try had stopped, or the new title said "retry"), and a refused start parked the Lead in a state that only Resume cleared. They also saw the Lead say "I'll remind you" with nothing set, and a digest report a reminder as arrived before its time.

- **A matching start returns the item.** The guard compares titles in one project: open items, and items whose chat was stopped within a day when a person's message woke the turn, with attempt words (and a bracket of nothing but them) set aside. It refuses with the item's id so the Lead can offer to continue there. A second attempt is the Lead asking first and passing `ledgerItem`, within the same day. When a start names an open item or an item stopped by the person or an unknown actor that already has a chat, the item identifies the work: changing the title or project does not let another attempt skip that question. Rejected: refusing only on exact open titles (the sittings' duplicates all slipped past it), letting the model decide alone (the host is the one that knows what is open), and counting finished work (a recurring task would be refused every day after its first run).
- **A newer attempt decides how the item ends.** Chats already on an item are marked superseded when another joins, so a stopped first try no longer closes a retry that finished. Rejected: dropping the old chat from the item (its history and its link would go with it).
- **A refusal is an answer, not a stop.** The refused tool call goes back to the model in the same turn. Rejected: parking it as refused for Resume (the person had to press Resume to hear the Lead say it already had the work).
- **A stopped Lead chat is ordinary.** The item reads as stopped and the Lead sees that on its next turn; nothing waits on the person. Who stopped it is recorded where stops are attributed (the digest's `stopping(chat, by)`), not guessed here. Rejected: a refused or waiting state after a stop (it asked the person to confirm what they had just done).
- **A reminder is a host entry with its own id.** It is listed where the person can cancel it, fires once at its time, and is reported as arrived only after it fired. The Lead may say it set one only when `reminder_set` returned the entry. Rejected: keeping a reminder as a time on a work item (it could not be listed, cancelled or held to whom it was for, and closing the item lost it silently) and letting the Lead keep reminders in its notes (nothing would fire).
- **A person's reminder ignores quiet hours; a check-back does not.** The person asked for that time. The Lead's own check-back is proactive work and keeps the autonomy and quiet-hours gates. Whose a reminder is comes from what woke the turn, added by the Lead's dispatcher: a reminder set during a trigger, mention or scheduled run reads text no person wrote, so it is the Lead's own and gated. Rejected: trusting the model to say whose it is, and treating every `reminder_set` as the person's (an unattended turn could then wake the Lead in quiet hours). A reminder on a closed item is refused with the reason rather than set where it would never fire.

## The Lead proposes its own settings, and the person applies them — 2026-11-11

Sittings asked the Lead "from now on, don't tell me about desk changes, just note them" and "report conclusion first". Both became memory notes: the Lead had no way to touch a mode or a rule section, so the desk kept reporting and the words never reached the section the person reads in Settings. The same sittings heard the Lead say it had proposed something before, that the person had declined it, or that it had reminded them, with no record of any of it, and start a third and fourth chat on work the person had stopped before.

- **A proposal, never a write.** The Lead gets `autonomy_propose` and `rules_propose`, which only put a card in front of the person; Apply is `lead/settings/decide`, which is on neither the Lead's door nor its tool list. Rejected: giving the Lead `lead/autonomy/set` or `lead/rules/update` behind an instruction to ask first (a model that skips the instruction would widen its own autonomy, and Act is exactly the direction it would be asked to go), and a proposal the host applies after a timeout (silence is not consent).
- **Apply goes through Settings' own path.** A mode is recorded as the person's change and holds at once; words are a new version and reach the model at the next epoch, which the card says. A rules proposal is made against a version, and words the person changed since make it stale rather than written over. Rejected: storing proposals as a second kind of rule version (history would then hold words nobody chose).
- **One card per slot, and a No is remembered.** The same proposal again moves its card under the newer reply; a different one replaces it. A declined change is refused until the person writes again, so the Lead cannot ask until it gets a yes. Rejected: refusing it forever (the person may change their mind and ask).
- **History is what the desk recorded, read every turn.** Each proposal (settings and memory) carries its events with times, and each reminder whether the Lead told the person; the Lead reads them in its status blocks and is told to say nothing about earlier proposals or reminders those lines do not show. Rejected: asking the Lead to remember (that is how it invented a decline), and putting the history in its notes (a note is the person's to edit).
- **The phone answers what fits on it.** A phone may say No to any card and apply a mode or one added line it showed exactly, but a section's whole new words, and a line the phone's scrub changed (a path, an address or a key-shaped string hidden), are applied at the desk, where they can be read in full against the words in force: Apply writes the original words, so agreeing to a redacted line would be agreeing to words never read. The phone's copy says so with `deskOnly`, from the same check the desk applies, rather than the phone inferring it from a missing `add`; the desk tells a phone's Apply from the window's by the device the phone link adds, never by what the request says. Rejected: the same Apply everywhere (a whole section is too much to judge on a small screen), and hiding those cards from the phone (the person would not know one waits).
- **Cards are bounded and their Noes are not lost.** Applied and stale cards go first, a waiting card never goes, and a No is kept apart from its card so it still stands after the card is dropped; at most three new cards come between two of the person's messages. A proposal made over a never-edited section records which shipped default it was made on, so an update that changes the default makes it stale instead of pinning the old words under the Lead's line.
- **Stopped means ask.** Each attempt's stop is kept with who made it, and a further start on that work is refused by the host until the person has answered, even when the person's own message asked for it, because the person may not know it was already stopped. One stop is enough (#2145): a sitting saw a sixth attempt start under the item after a single counted stop, because two were needed. Only the person's stops count (and a stop the desk could not attribute, which may have been theirs): the Lead stopping its own chat is not the person saying no. The refusal names the last chat so the Lead can offer to continue it, start fresh or drop the item. Rejected: an instruction only (the sittings show the Lead starting attempts the person had asked for without saying they had failed), and a hard cap (the person can always say start fresh).

## A reminder wake is the desk's, and the Lead knows the time — 2026-11-11

A sitting saw a reminder's wake shown as the person's message on both surfaces, the wake turn end in a summary and wait for the person with nothing said, the reminder fire about a minute late, and the Lead later claim it had reminded the person. The same sitting saw the conversation summarise itself four times in an hour, a summary keep "Work ledger: empty" after the ledger was used, and the Lead guess how long ago something happened.

- **A wake is a journaled user turn marked `wake`, projected as a desk line.** The provider needs a user turn to answer, so the journal keeps one, and the mark decides everything else: the child reads it behind a desk-wake prefix, the person's checkpoint section leaves it out, Resume does not count it as unanswered, and the window and phone receive `role: 'system'` with "Reminder: …". Rejected: a new journal role (every reader of the journal would have to learn it, and the provider still needs a user turn) and rendering the wake as a notice only on the desktop (the phone and the Lead's own transcript would still read it as the person's).
- **A person's reminder wake is an ordinary turn.** It was committed as proactive, and a proactive turn's plain text is dropped, so the reminder was never written. Rejected: making the reminder a proactive card (the person asked to be told, not to approve something).
- **A journal is read forward only.** A journal a newer desk wrote (here with `wake` on a message, as before with a record kind like `worker-rule-saved`) is not readable by an older desk, whose strict parser refuses keys it does not know. Rejected: loosening the journal parser to skip unknown keys (it is the allow-list the child relies on to read nothing it did not expect).
- **Delivery is a field on a fired entry, not a new state.** `delivery: said | missed` with its time keeps `fired` meaning "the wake went out", which older phones already understand, and adds whether the words reached the person. A wake that ends without a reply is tried once more under its own key; a second wake the Lead cannot take now (a turn in flight) is tried on later passes, and the reminder reads missed when that wake also ends silent or an hour has passed since it was due. The Lead is told in its `<work-ledger>` block. Only the Lead's turn that answers the wake counts as said, ending at the next user turn of either kind. Rejected: new `said`/`missed` states (an older phone drops a reminder whose state it does not know), retrying until said (a Lead that cannot answer would be woken forever), and marking missed at the first refused retry (a turn in flight would mark a reminder missed that was about to be said).
- **A thread that waits on the person still says the person's reminder (#2119).** The loop takes no wake while the thread waits on the person, after a failed request, a summary to resume from, or a plan not yet decided, which is when "remind me in ten minutes" is most often asked. The reminder is written after its wake entry as the Lead's own message, "You asked me to remind you: …", with no model request, and the thread keeps its waiting reason and way out. Rejected: resuming the thread for the wake (it would act on whatever the person had not yet decided), waking the model anyway (the waiting stage is the loop's own fence), and leaving it to be retried (it would read missed an hour later, never said). The Lead's own check-back still waits with the thread: silence is a fair answer to it. The line carries `reminded` with the reminder's id, so it is not the Lead's reply: the count of chats the Lead started since its last reply survives it, and the context store sends it with its wake entry, so a resumed Lead neither repeats a chat nor says the reminder twice. Rejected: one journal record for the entry and the line (a message event holds one message; the same key offered again finishes the pair instead).
- **One timer for the soonest reminder.** The minute timer ran on the host's start phase, so a reminder could fire up to a minute after its time. The host now arms one timer for the next reminder still ahead and keeps the minute timer for anything overdue. Rejected: a shorter interval (it still misses by its period and wakes the host for nothing), and arming for overdue reminders too (one that cannot be delivered now would re-fire the timer at once, forever).
- **Quiet desk wakes are not kept.** Measured on the rig, forty desk changes the Lead let pass took the stored conversation from 2 to 82 turns and pressure from 0.04 to 0.41, because each left a stub user turn and a quiet reply. A wake that called no tool, asked nothing and stayed quiet now keeps no turns, and still reports what its request measured so the context readings stay true. Rejected: raising the soft line (it would only delay the same growth and leave less room before the hard line).
- **The clock rides the volatile tail.** The current time, date and zone close every request, after the cache mark and stubbed when stored, so the cached prefix stays byte-identical. A turn already at the 64-block limit goes without it. Rejected: the standing instructions (they change only per epoch, so the time would be stale for hours, and putting it there would break the cache every minute), and appending it to the turn's last text block (it could land before the cache mark and be stored inside the person's words).
- **A summary is written against the desk as it stands.** The compaction request carries the current clock and ledger block after the turns, marked newer, so the summary cannot keep a ledger fact the conversation once had. Rejected: telling the model to leave the ledger out of summaries (the Lead then forgets open work exists between summaries).

## An ask holds until it is answered or replaced — 2026-11-11

A sitting saw every question the Lead asked "expire" within a minute: the phone answered "This question expired. Nothing was done.", the desktop's buttons stayed live with no receipt, neither question reached the phone's Inbox, and the header kept saying the Lead waited on the person. Nothing had timed out. Both questions were the closing line of a report from an automatic wake, whose options sit on `proactive`, not `ask`. Both surfaces drew them as answer buttons and sent the tap with the message's id, but the host only knew a reply's `ask`, so a tap named a question it did not hold and was refused as expired at once. The inbox listed the Lead's question only while its stage waited on the person, which a question never sets.

- **One reading of what a question is.** `leadMessageAsk` in the protocol turns a reply's `ask`, or a report's options with a recommended one, into the same question, and the host, the inbox and the hold all read through it. Rejected: making the surfaces stop drawing a report's options as buttons (the person was offered a choice and should be able to make it), and copying a report's options into `ask` when it is journaled (the journal is an allow-list, and two fields saying one thing drift).
- **Time alone never settles a question.** One with no expiry of its own holds until it is answered or the Lead asks a newer one; the day-long cap is gone. Rejected: keeping the cap (a question left overnight was quietly dropped from the hold and the inbox while the thread still offered it).
- **A newer question replaces the older one.** The Lead can only be waiting on its newest question, so an older one still open reads as `expired` with `replacedBy`, and a tap on it is refused with `lead-ask-replaced`, nothing done. Rejected: a new `replaced` status (the phone in the field decodes the status as a closed set and would fail to read the whole view; an optional field it does not know is skipped), and leaving old questions answerable (two open questions let a tap on the first act on a choice the Lead had already moved past).
- **A question is an inbox row of its own.** `lead/inbox/read` lists it from the same `unansweredAsk` the chat hold reads, apart from the Lead's stage, so it arrives when asked and leaves when answered, expired or replaced, and the count follows. Rejected: setting a waiting stage when the Lead asks (the stage says what the Lead's turn is doing, and a report from an automatic wake has no turn waiting).
- **An upgrade settles the reports already there.** Reports' questions were never answerable before this, so on every start each report question the thread holds with no record of its own is recorded as expired then, nothing done; the set is taken before the file is read, so a report that arrives meanwhile is new. Rejected: tracking them all as new (the newest ignored report, days old, would land in both inboxes dated now), a cut-off by age (any age would still reopen a report the person had chosen to leave), and a one-time marker in the record (an older build keeps the marker but records no report, so going back to it and forward again reopened what it saw).
- **One count for the question.** `leadPersonNeeds` counts the open question, and `leadNeedsYou` is the Lead's whole count, which the inbox's Lead rows add up to and the Lead's word says. A question's replaced state outlives its own clock: replaced first, it stays replaced. Rejected: counting the question only in the inbox (the header and the bell agreed only through the desk's total, and the rule that says they never disagree did not know the question).
- **One receipt, drawn the same everywhere.** A settled question keeps its options as disabled buttons, the picked one marked, with one line: who answered, on which device, and when, or that it expired or was replaced and nothing was done. A newly seen question publishes `lead/presence/changed`, so the other surface redraws without waiting for its next read. Rejected: settled options as plain text (they read as part of the message, not as a choice that was made or missed).

## Carry on past a usage limit — 2026-11-11

A conversation that reached its usage limit used to stop where it was. The usage notice offered the next account to new sessions only, and an open conversation stayed on its account because its thread lives in that account's history. Now a running conversation carries on: on another account of the same agent, in a new conversation with another agent, or by waiting for its reset, after asking or by a rule the person set. The desk's rule is the `carryOn` preference (Settings › Permissions › When a usage limit is reached); an agent's own **When an account runs out** overrides it, and **Always do this** on the card writes whichever of the two the card names. The order candidates are tried in is the pacing order ("Account pacing is an order and a note, not a scheduler", above), so this adds no ranking of its own and no new request to any vendor. (Changed 2026-12-25: no rule moves a conversation to another account of the same agent, see [A second account is picked by hand](#a-second-account-is-picked-by-hand--2026-12-25).)

- **The switch is an item in the transcript, not a notice.** Notice kinds can be muted, and a muted switch would leave a conversation that changed account or agent with nothing to say so; a notice also has no field for the two sides or the link between two conversations. Only the inbox's kept copy (*Usage limits in a conversation*) can be muted. Rejected: a `NoticeItem` kind (mutable, and shapeless).
- **Choose before waiting.** The candidates are ranked before any timer is set, so a conversation never waits for a reset while an account with room sits idle. Rejected: "retry at reset" alone (it waits even when the next account is free).
- **"Soon" is five hours.** A reset retry comes before another agent only when the reset is within one five-hour window: a handoff to another agent loses its working context (it gets a packet, not its memory), and beyond a window a stopped conversation costs more than that loss. A weekly limit resetting in days always prefers a switch. It is a number to revisit with use. (Gone 2026-12-25: the rule now names another agent, and does what it says.)
- **No automatic switch to an API-key slot.** A gateway slot bills a key by the token, which no rule the person set for their plans agreed to. The card may still list it, marked API key, for the person to pick.
- **An unanswered ask spends nothing new.** Only a yes or an always rule may spend another account or agent. At a known reset an unanswered card resolves as Wait until reset, one retry on the same account the person already chose; with no reset known it stays asked and the conversation stays stopped. (Changed 2026-12-25: at the reset it goes on only with a yes, see [After a reset the desk goes on only with a yes](#after-a-reset-the-desk-goes-on-only-with-a-yes--2026-12-25).) Rejected: a timeout that takes the recommended switch (it would spend an account, or send the text to another vendor, without anyone saying yes).
- **A seat's switch is a replacement seat.** A seat record is bound to its session and label, and the flow engine stalls a run whose seat changes label under it, so a Team seat that runs out is replaced by a new seat of the same run on the same card, after the same independence check a reviewer's provider takes. Rejected: mutating the seat in place (the evidence would describe a seat that never existed).
- **Other agents are on by default.** The owner's rule asks every limit to carry on, and the same agent is not always there; the row's own line and `docs/data-boundaries.md` say the recent text goes to that agent's provider, and the switch turns it off.

## An MCP client starts work only when you let it — 2026-11-11

*Superseded in part on 2026-12-23: the switch is gone, and each assistant is asked about by name. See [An assistant is allowed once, by name](#an-assistant-is-allowed-once-by-name--2026-12-23). The daily number, the refund, saved flows only and the stamp stand.*

`harnessdesk mcp` serves the command table to any MCP client, so an agent can read the desk, wait on a run and read cards. Starting work spends, and the person deciding to let an agent spend is not the agent. A client that says hello with `surface: 'mcp'` may start a flow only when Let MCP clients start work is on in Settings › Permissions › MCP clients, and then up to a number of starts a day (5 unless changed, from 1 to 50).

- **Consent, not security.** The surface is stated by the client, so the switch is a person's consent for well-behaved clients, not a lock: the socket's file permissions stay the authority, as they are for the command line. Rejected: treating the stated surface as an identity (anything that can open the socket can say it is the command line).
- **A count, not money.** Money is known only after the fact, and a subscription seat has no price, so a cap in dollars could not be held at the moment of the start. The count is held there.
- **The person's day.** The count resets at local midnight, the day the person lives in; a clock set back never resets it. Rejected: a rolling 24 hours (it never says when the next start is free).
- **A failed start is refunded.** A start the desk refuses after admitting it gives its slot back, so a typo does not use up the day.
- **Only saved flows, attended.** The start's source must be exactly a flow saved in the project, the person's flows or the app, and the run is attended, so a seat whose ceiling it cannot hold asks the person. An MCP client never raises a ceiling: `--unattended` is not offered, and the desk refuses it anyway. Rejected: flows written by the agent (it would choose its own permissions).
- **The framing is not shared with `packages/mcp-tools`.** That binary reads stdin as soon as it is imported, and the command line may import only the protocol and the client, so the forty lines of JSON-RPC framing are mirrored and a test holds the two to the same rules.
- **Who started a run is stamped by the desk.** `startedBy` comes from the connection, never from the call's parameters, and the app shows an MCP chip on such a run.

## The menu bar figure follows the current agent — 2026-11-11

The menu bar carried the least left across every agent, so one plan spent for 22 days held it at 0% for 22 days, though it was not the agent anyone was using. It now follows the anchor, the agent the next Send goes to, because that plan decides whether the Send starts; the tooltip and a check in the Usage submenu say whose figure it is. An agent that is out shows when it is back (`↻4d`) instead of 0%, since a spent plan leaves one thing to act on, which is when to return. With no current agent, no reading, or a sign-in still to do, the item shows the mark alone.

- **Rejected:** least left skipping spent agents (the figure changes owner without saying so, and a bare 12% could belong to any of them); the mark alone until a plan runs low (it hides the amount left, which is the reason to glance at the menu bar).

## A request from a thread is `@harnessdesk`, and only the Lead takes it — 2026-11-11

Intake's issue source fired on every comment from `from`, so an armed `commented` trigger could not tell "please do this" from discussion, and a plain comment on a pull request was never read at all. A person needed a way to ask the desk from the thread where the work is discussed.

- **`@harnessdesk`, the project's own name.** `harnessdesk` is the project's GitHub organization, and the `harnessdesk` App and its bot belong to it, so nobody else can take the word; an `@` of an organization notifies nobody, so asking pings no one. It works for every user with no account of their own, because each desk reads with its own signed-in token, and a later App can reply under the same word. Rejected: the person's own login (it notifies them, and differs per person), a separate bot account (a credential to mint and hold), and `/desk`, the other word the owner weighed (a slash word carries no name the thread can see as the desk's).
- **First line only, and a parser that says no.** `summonsOf` in `packages/server/src/findings/publication.ts` is one pure function: the first line, after leading spaces, starts with the word followed by nothing, a space, `:` or `,`. It is the literal first line: a blank line before the word makes no request. A quote, a code line (fenced, or indented as markdown would render it), a longer name, a team mention and the word mid-sentence are refused, so quoting someone's request never asks again.
- **An edited comment never asks, on the forge's word.** Anyone with write access can edit someone else's comment, so an edit could put the word in front of words the trigger's `from` would accept as yours. Equal creation and update times do not prove a comment unedited: an edit within the same second leaves them equal. So every comment that asks has its edit history read from GitHub's GraphQL API (`lastEditedAt`, `includesCreatedEdit`, by node id, at most 100 in one query a poll), and only a comment it calls never edited asks. Differing times still refuse without that read, and reactions do not move a comment's update time, so the cheap check costs no request a person made. An edited comment, or one whose history could not be read — any failure, error or missing field — is still offered as a request carrying `unedited: false` or `null`, and admission records it as skipped with the reason, once: refused by name, never dropped unseen, never retried. A review's summary never asks, because the forge says nothing of whether it was edited; its inline comments carry the request instead.
- **Only the Lead.** A flow a trigger starts never receives outside text (`startTriggered` fills only its defaults), so a flow target would run without knowing what was asked. The Lead already reads outside text fenced as untrusted and turns it into a plan the person approves, so the boundary stays where it was. The definition refuses `mentioned` with a flow or an Agent target, naming the fix.
- **The first line is the host's.** "Request on pull request #12 from you" comes from validated facts — the subject, the author's digest against the armed account, `authorWrites` — never a login or a display name, which the asker controls.
- **Comment reads cost one call, not one per pull request.** The GitHub budget is shared by every desk on the machine, so conversation comments come from one repository-wide list by update, routed by `issue_url`; reviews stay per pull request, only for those the existing list read shows as updated, and a newly submitted review's inline comments are read from that review, because they carry the time they were drafted and a read by time would miss a review drafted before the window. Coverage is a window plus the ids handled inside it, never a mark per pull request that could be forgotten and make an old one look new. The comment window moves with the newest comment a complete read covered, on its own, so steady talk while no pull request moves never piles up into a gap. A review is new by its submission, not by the highest id, and a pull request read within five minutes of its update has its reviews read once more five minutes later, because a review submitted within the same second leaves the pull request's update unchanged. That second read is one delayed reconciliation, not a read every poll: it starts at the page that held the last review listed (a pull request with 900 reviews costs two pages, not ten), and at most twenty run a poll, inside the hundred pull requests one read may cover, the rest waiting for the next poll rather than dropped. A hundred moved pull requests of 900 reviews each cost about 1,200 review reads over ten minutes instead of 6,000. Reviews are listed in the order they were created, so a review drafted long before and submitted in that same second lands on an early page, not on the tail. The first read therefore keeps the id of the last review it listed, and the second read checks that the same review still sits where it was; when it does not, it reads the whole list again, once. A list that showed a draft (only the desk's own are visible, and only a draft can be deleted) keeps no such id, and its second read is the whole list. Old pages are read again only when the list has actually moved. A burst becomes a gap rather than a long read. A trigger that asks may be armed on a source watched long before it, so request reads start at the earliest such arm's own baseline, never the source's: an hour of old talk is neither read nor asked, and admission refuses a request from before its arm as well.
- **Nothing is posted back, and approval stays.** The owner chose both for now: one path, which can be loosened later, and replies wait for the App. Approval is the host's, not the prompt's: until the person approves the plan, a goal whose origin is a request starts and sends nothing — not even an ordinary chat a `manage` policy would allow — refused at the Lead's tool admission, at the chat service, at a Team start, at the Lead's door to the host and at every Flow dispatch of a Team already running. Every one of those asks the same question (`leadRequestFenced`), so they cannot drift: it holds while the plan waits, once the approval's time runs out, and while a renewed or revised plan waits, on a reopened journal too. A stop still passes, since it narrows. The request's words never stand as "the person's words" in a worker's brief.

## The desktop surfaces say what the phone says — 2026-11-11

A sitting saw the header say "1 needs you" over a Work list with nothing under Needs you, a desktop reply with no Team link where the phone showed one, the Runtimes page and the Dashboard describe one account two ways, the phone list seven accounts where the desktop listed eight and say Unknown where the desktop said Not reporting, a three-day-old 80% notice still on the phone, and the Lead cite a suggestion no screen showed.

- **The Work list counts against the inbox.** Teams and chats the inbox counts as needing the person that no open item links are listed under Needs you, worked out by one function both surfaces use (`leadWorkWaiting`), so the header and the list agree whoever started the work. Rejected: listing only Lead-started work (a Team the person started is still what the header counts) and adopting such work into the ledger (the Lead would then report and close work it was never asked for, and the person's Done would close someone else's Team). A Team can reach the list by its goal id (the inbox, the desk summary) or by its board id (a reply's reference), so both go through one resolver (`leadTeamKey`) before they are compared or counted; on the host today both sides use goal ids, and the resolver keeps that from being something the count depends on. The badge is the open items plus those rows, from one function (`leadWorkOpenCount`). Rejected: comparing raw ids (a Team linked by its board would be listed and counted twice).
- **A reply's Team link resolves the way the phone resolves it.** The Lead names Teams by their board's id; the desktop now finds the Team by its goal or by its board. Rejected: having the Lead name goals (the tools already name the board, and the phone accepts both).
- **One list of accounts, one word.** Every surface takes its accounts from `trackedUsage`: a reading of each tracked agent, and one Not reporting entry for a tracked agent nothing has read. Rejected: leaving the agents nothing read off the phone and the Lead (the person counted eight on one screen and seven on the other), and "Unknown" for it (the desktop already said Not reporting, and Unknown reads like a reading that failed). A stand-in carries an explicit `notReporting` flag, and only an agent the desk has asked gets one: until the first read after a start finishes, no agent is said to be silent. A reading that came back `unknown` keeps the word Unknown. Rejected: inferring silence from the stand-in's "no source available" label (any report could carry it) and labelling every `unknown` standing Not reporting (a failed read is not a silent agent).
- **One agent's failed read is that agent's, not the desk's.** `UsageService` settles each agent's read on its own: a read that throws becomes that agent's report with an `error` (its kept reading if it had one, Unknown if not), and the agent counts as asked either way. A failure that is not about sign-in says nothing about sign-in, so an error the meter marked `needsSignIn` keeps that mark through every later failure that is not an answer about sign-in (a read that throws, a meter outage beside a kept reading or with none, the runtime's own limits failing) until a reading or a fresh answer from the source replaces it (#2141); a carried-on turn reads it to pass over an account that has to sign in. Rejected: letting an outage with nothing to keep drop the card, as other silence does (the account that has to sign in would vanish from the cards and look like a fair pick). A full refresh in the window marks the desk asked as a first read does. Rejected: leaving `Promise.all` to reject the whole `usage/reports` (one unreadable ledger hid every reading and, with nothing marked asked, every Not reporting card until the next refresh, with nothing saying why), and counting only the agents that answered as asked (the failed one would never get a card at all). The window keeps which agents were asked, not whether any were: an agent the window knew when it asked, or one the answer names, is asked once the answer arrives, and an agent added later is read at once and called nothing until that read is back. Rejected: one flag for the whole window (an agent added after the first read was called Not reporting before anything had asked it) and a new wire field carrying the host's set (the answer already proves it, since the host replies only after every read settled). A notice a reading no longer bears out is retired on every path a reading arrives by, the first `usage/reports` included, not only a refresh or a push. `silentAgentsOf` takes no usage gate: it lists only agents whose account read answered that nobody is signed in, a fact no usage read changes.
- **A silent card says it once.** The chip says Not reporting; the card adds one line, that nothing came back when it was last asked, which is true of an agent that never reports and of one that usually does. Rejected: the dash with its own "not reporting" (the chip again) and "This runtime reports no plan usage here" (false of an agent that reports most of the time).
- **Each copy of a brand mark owns its ids.** A colour mark's gradient is found by id, and the page resolves an id to its first copy; when that copy is in a page kept mounted but hidden, the gradient paints nothing and every later copy of the mark drew nothing. `BrandMark` suffixes the ids with a count kept for the whole document, for the few marks that carry any. Rejected: React's `useId` (unique only within one root, and the preview harness mounts fixtures as second roots beside a hidden main one), hiding the other ink twin with `visibility` rather than `display` (the hidden page is the cause, not the twin), one shared sprite of gradients (every root, the design explorer and the site demos would have to mount it), and dropping the mark from the card heading (it is how the Dashboard tells agents apart). A plan card's lines start their first ink on the card's text edge: the heading's mark, the figure, the note's glyph; the name follows the mark as it does on every Dashboard card.
- **The Lead repeats the desk's sentence.** `pacing.said` is written by the desk; for the account that resets soonest it says that this is only an order to use them in. Rejected: letting the model phrase the reason (it called an ordering a system suggestion no screen shows).
- **A usage notice carries its figures in its key and leaves once they are wrong.** A crossing is kept under the agent, account, window, reset and line it crossed, so a newer reading alone shows whether it still holds; a crossing kept before this, which carries none, leaves only when the agent its title names has been read again and every reading of it is newer; when the title fits no agent, or more than one, it stays. Rejected: expiring notices after a fixed time (a notice that still holds would go, and a wrong one would stay until then), dropping an old notice on any newer reading (a reading of another agent says nothing about it), and parsing the figures out of the sentence for every notice (the key carries them for every notice from now on).
- **The window title follows Settings.** Settings is a page of its own, so the window says Settings rather than the last chat's title. Rejected: titling every page by kind in this change (Dashboard, Agents and Teams still title by the chat; they are listed for a later change).

## Test connection starts a server, once, on a click — 2026-11-11

An MCP server that does not work shows up today as an agent that silently has fewer tools. Some agents report each server's state (`RuntimeExtensions`), and HarnessDesk shows what they report; agents spoken to over ACP report nothing per server, so for them nothing on screen could say whether a server starts at all. Test connection on a copy of a server in the Library answers that: the host starts the server from its declaration, sends `initialize` and `tools/list`, and stops it. This is the one place the host runs an MCP server itself, against rule 3 and against `RuntimeExtensions` running no registry of its own, so it is held to a short list.

- **A probe, not a registry.** Nothing is kept: no state, no list of servers, no connection left open. The answer is a tool count, the server's name and a reason, shown on the row until the sheet closes. Rejected: a status column filled on page open (it would start every declared server, including a repository's, each time someone looks).
- **Only on a click, and one at a time.** The test never runs on open or on a timer, a second click while a test of the same copy runs answers Busy, and a desk runs at most four tests at once across all servers. Rejected: retry until it answers (a broken server would be started in a loop).
- **The window names a copy, the host reads its command.** `library/mcp/test` takes a server's name and the path of one copy the Library listed; the host checks that path is one of the files where an agent keeps MCP servers, resolves it the way the Library does, and reads the declaration itself. A command, an address or a variable in the call is never used. Rejected: (agent, scope, name) (two files can declare one name, and the scope would come from the window rather than the table that decides it).
- **A project's server asks first.** A server a project's own file declares (a `.mcp.json` in the repository, for one) was chosen by whoever wrote the repository, so the host answers `confirm` with the exact command and folder, the variables that decide what starts or what it loads first (`PATH`, `NODE_OPTIONS`, `LD_*`, `PYTHON*` and the like) with their values and every other variable by name, or the address and header names, and runs only when the call returns the digest of what was shown; a file changed in between asks again. The dialog spells a character that draws nothing or reorders text as its code point, and cuts a long value with a count of what it left out. A server in the person's own settings runs on the click, in the project folder when one is open, as the agents run it; the confirmation is the window's gate on a repository's choice, not a boundary against the window itself. Rejected: asking every time (the person wrote those) and trusting a flag from the window (the host would run what it never showed).
- **Values stay out of confirmation.** Header values and resolved reference values are never sent to the window as confirmation data; literal launch variables remain the stated exception. Untrusted server output is masked before shortening: configured variable and header values and URL credentials from four characters, arguments and URL/query values from eight, and actual desk environment values from four. Defaults are ordinary declaration values, and host-authored status sentences are not passed through this mask. Output is cut to 4 KB and sanitised like a transcript. A proxy inherited from the desk goes without its URL user name and password.
- **A test never signs in.** A 401 answers Needs sign-in and points to the agent's own server sign-in where the agent has one. Rejected: running OAuth from the test (the credential would belong to HarnessDesk, not the agent that uses the server).
- **Bounded, and nothing left running.** Fifteen seconds for the whole test. A local server runs in a process group of its own, in the project folder for a project's server, with declared variables on top of the shared infrastructure environment (tools, locale, proxy, certificate locations and system folders). Explicit references and pass-through names may also read the desk's environment. At the end the group is sent SIGTERM and, after half a second, SIGKILL, so a child that ignores SIGTERM goes too; when the desk stops, every group still running is killed at once. A remote server is asked with no redirect followed, and a session it opened is ended. It does not share the attachments' MCP transport, which is built for a long-lived connection rather than a probe.
- **Expansion has an explicit scope.** The trusted location table identifies the reader. Only command, args, env, url and headers carried by the inventory are considered: Claude JSON expands `${VAR}` and `${VAR:-default}`; its documented empty-but-set behavior suppresses a default. Cursor JSON expands `${env:NAME}` for ordinary environment names, `${userHome}`, `${workspaceFolder}`, `${workspaceFolderBasename}`, `${pathSeparator}` and `${/}`. Project placeholders use the selected copy's project folder and stay literal with no project; unknown placeholders stay literal. Gemini also expands bare `$NAME` and, on Windows, `%NAME%`. Codex TOML strings stay literal and `env_vars` forwards named variables; unset names are omitted. Nested defaults remain literal, and replacement text is never recursively expanded. Missing JSON references without defaults refuse the probe, deliberately stricter than an agent that warns and leaves the placeholder. Remote-agent credential filtering and other fields outside the inventory are not reproduced.
- **The person sees every environment read.** The confirmation says Reads from this desk followed by the sorted names inspected, including references inside headers and names absent when a default was selected. It shows original references, never resolved values. The digest binds the resolved declaration, folder and name set using an HMAC keyed randomly once per process; exposing it does not give the renderer an offline dictionary of short credentials. Original configured secrets and desk-sourced values of at least four characters are masked in server output; defaults and host-authored status text remain readable. Literal launch variables retain their existing confirmation above.
- **Not in this change.** Servers kept per project inside a user settings file are not listed by the Library and so cannot be tested; on Windows the server, not its group, is stopped.
## A stop ends the subagents a DeepSeek prompt started — 2026-11-11

When a person presses Stop, every subagent the conversation started stops too. DeepSeek Harness 0.2.2-rc.2 settles `session/cancel` as `cancelled` within a few milliseconds, but a child started with its `subagent` tool runs on (its `sleep 90` was alive 10 s later), and when it finishes the root answers again with no prompt open, which the adapter drops as it drops every update outside a turn. Closing the session is the only verb that ends the child. So an ACP agent can now declare `cancelLeavesSubagents` (set in the `dsh` template, passed through `AcpAgentConfig` the way `perToolMcpApproval` is): after the cancelled prompt settles, the adapter closes the session and reopens it in place on the same handle, and a send made meanwhile waits for the reopen.

Measured against the rc.2 build through a fake loopback endpoint, with fake keys and a home of its own per run:

- **What it advertises.** `sessionCapabilities: { close, list, resume }`, never `loadSession`; `session/load` answers "Method not found".
- **The reopen path is `session/resume`.** It is the only one offered. After close and resume, a follow-up prompt reached the model with the earlier prompt and the subagent call in its history, and a reasoning effort set before the stop was still set. It replays nothing, so nothing is dropped from what the desk holds; an agent that offers `loadSession` would be reopened with `session/load`, its replay dropped for the same reason.
- **Close ends the child every time.** 8 of 8 rounds in one process. With the child in `bash sleep 90` (5 rounds) the close answered in 26–32 ms and the `sleep` was gone 188–199 ms after it was sent (polled every 50 ms); with the child waiting on a model stream that never ends (3 rounds) the cancel left the stream open and the close ended it 1–3 ms after it was sent. No update arrived for the session between the close and the resume.
- **Close plus reopen takes about 40 ms** on a shared process (resume answers in 10–16 ms). Through HarnessDesk's own `AcpRuntime`, Stop returned 42 ms after it was pressed and the child was gone 207 ms after; the follow-up answered in 44 ms. When the session has a process of its own (a desk with git steering gives each one its own), the process is stopped and a new one resumes the session: Stop returned in 1.24 s, mostly the new process starting, and the follow-up answered in 65 ms. Without the declaration the child was still running when the run ended, and the follow-up streamed its answer but its turn did not end until the agent was stopped, because the root was still waiting on its child.

- **A failed reopen detaches the conversation** as a dead agent's is: an error names it, the handle is let go, and the next message opens the conversation again. Rejected: retrying in place (a resume the agent refused once has no reason to succeed on the second ask).
- **Only a stop with a turn running closes the session.** An idle conversation has no child to end. Rejected: a new session in place of the old one (the agent's own context would be lost) and killing the agent's process on every stop (it also ends every other conversation that shares the process).
- **Every wait is bounded.** The stop waits at most 5 s for the cancelled prompt to settle, then ends that turn as stopped itself, so the close never turns it into a failure. The close and reopen then get 15 s before the conversation is detached as above; an open that answers after that is closed again. A permission the closing session asked for is withdrawn, and one it asks during the reopen is refused. Of what the reopen says, only the session's mode, model and options are kept.
## Stop stops the whole tree — 2026-11-11

When a person presses Stop on a conversation, every sub-agent that conversation started stops too. Claude Code's interrupt is reported to end its own sub-agents, foreground and background (not re-measured in this change); Codex's did not. In 0.167.1 `turn/interrupt` becomes `Op::Interrupt`, then `Session::interrupt_task` (handlers.rs and mod.rs under codex-rs core/src/session), then `abort_all_tasks` (core/src/tasks/mod.rs), which aborts the active turn of the one thread named. A spawned agent is a thread with turns of its own, and nothing passes the interrupt down, so a stopped root left its sub-agents working.

- **The adapter asks each one.** `CodexSession.interrupt()` sends the thread's own `turn/interrupt`, then the runtime finds the loaded threads below it by the parent each names, recursively, and interrupts every in-progress turn among them. The lookup is the one closing a seat already used to give back its sub-agents' threads, now shared. Each read and stop is bounded to two seconds and a failure is ignored, as in that sweep; only the root's own answer can fail a Stop. Nothing is unsubscribed: the conversation stays open.
- **An open descendant is still part of the tree.** A sub-agent thread also open here as a conversation of its own is stopped through its own handle, and the threads below it are walked through it. Closing a seat is unchanged: it stops only its own turn and leaves a thread held here alone.
- **A late report does not restart the root, by the source.** An interrupted child reports nothing to its parent (`format_inter_agent_completion_message` returns no message for `Interrupted`, core/src/session_prefix.rs). A child that completes in the moment before its stop lands sends mail with `trigger_turn` false (core/src/agent/control/completion.rs); a Stop marks the root `Interrupted` (`take_active_turn`), and `should_wake_on_agent_messages` refuses a wake while it is, so even the `wake_on_agent_messages` feature (off by default, under development) does not start a turn on it. The adapter itself starts a turn only from `send`. The scripted Codex shows no second root turn after a Stop; whether a real Codex ever starts one there is not recorded yet.
- **Rejected:** stopping the children before the root (the root's turn could spawn another meanwhile, and its own stop is the one the person asked for); unsubscribing the descendants (Stop is not close, and a stopped sub-agent's thread is still read and resumed); a Stop with no root turn running sweeping the tree anyway (Stop is offered only while a turn runs, and an interrupt with no turn is refused as before).
## DeepSeek Harness 0.2.2 over ACP, measured — 2026-11-11

0.2.2-rc.2 (npm `next`) and 0.2.2-rc.1 (npm `latest`) were run the way the
2026-10-14 key measurement ran them: `dsh --profile acp` with its own
`DSH_HOME` and `HOME` per run, `DEEPSEEK_BASE_URL` at a fake Messages endpoint
on loopback that records every request and answers from a script, telemetry
off, and no real key anywhere. A small ACP client spoke the stdio protocol; the
subagent and stop cases were then repeated through `AcpRuntime` itself. Only
loopback sockets were seen open on the agent during a run.

| Measured | rc.2 | rc.1 |
|---|---|---|
| `session/new` with a stdio `mcpServers` entry | mounted; `mcp__desk__desk_echo` offered to the root agent, called, result returned | same |
| Session tool server offered to a subagent | no: a child is offered 24 tools, the root's 28 less the desk tool and the three MCP-resource tools | same |
| Text-only prompt | one `agent_message_chunk`, one `usage_update`, `end_turn` 159 ms after the prompt | same |
| Desk tool prompt | `usage_update`, `tool_call` (title = tool name, `rawInput` = arguments), `tool_call_update` completed, `agent_message_chunk`, `end_turn` | same |
| `subagent` prompt, child answers after 2 s | `tool_call subagent` → completed ("started subagent probe"), first message ("waiting"), 2.1 s of silence, a second message with a **new `messageId`**, then `end_turn`: the prompt lasts as long as the child | same; result names the child by id, not name |
| `session/cancel` while a child runs | prompt settles `cancelled` within 10 ms; the child keeps running (its `sleep 90` alive 10 s later); when it finishes the root answers again, unprompted, 5 s after the cancel; `session/close` ends the child, and nothing outlives the process | same |
| `session/cancel` during the root's own `bash` | `tool_call_update` failed ("tool call aborted"), `cancelled`, the command's process gone | — |
| Key: store and launch environment | store | store |
| Key: launch environment and home `.env` | environment | environment |
| Key: store and home `.env`; each alone; none | store; that one; missing-credential error | same |

Tools the `acp` profile offers the root on rc.2: `bash`, `create_goal`, `edit`,
`get_goal`, `glob`, `grep`, `job_kill`, `job_list`, `job_output`,
`list_agents`, `list_mcp_resource_templates`, `list_mcp_resources`,
`read`, `read_image`, `read_mcp_resource`, `send_message`, `skill`,
`subagent`, `subagent_fork`, `todo_write`, `update_goal`, `wait_agent`,
`web_fetch`, `web_search`, `workflow`, `working_directory`, `write`, plus each
session tool server's tools. No document, shared-session, computer-use,
worktree or Team-task tool. rc.1 offers `interrupt_agent` where rc.2 offers
`wait_agent`.

What changed here: ACP chunks carry `messageId`, and the adapter now starts a
new item when it changes, so the two answers of a delegating prompt read as two
messages, not one spliced "…waiting.Here is…". An agent that names no message
is read as before. Nothing else moved: `DSH_STORE_FIRST_FROM` holds on both
builds, `session/prompt` has no deadline in the adapter, and the host's idle
stop does not count a running turn as idle, so a prompt that lasts as long as
its subagents is not cut short.

**Not changed, and why.** A stop does not stop DeepSeek's subagents — ACP's
cancel reaches the root only, as DSH's own reference says — and the root's
unprompted answer when one finishes arrives with no turn open, which the
adapter drops as it drops any update outside a turn. The child works on until
the next prompt takes in its result, the conversation closes, or the idle stop
ends the agent. Closing the session on stop would end it, but turns a stop into
a reopen; showing unprompted turns is a host decision for every agent. Both are
left for that decision.

**Not measured.** A real DeepSeek endpoint; the `workflow` tool; a subagent that
asks for permission; resume after a close that ended a running child.

**The rule:** an agent's message is the unit it names, not the run of chunks
that happens to arrive together.
## The away window is the desk's record, and the recap says the day — 2026-11-11

A sitting left the desk untouched for half an hour and found no away digest on either surface. Nothing had moved in that half hour, so by the rule none was owed, but the Lead, asked what happened while the person was away, put two chats from before they left inside the window. The window's "What happened?" did nothing visible on the first click, and the second showed a card that shrank to "$0.00 spent".

- **An open window is not someone looking.** The window marked itself seen every minute and on every reply, so the desktop could never be away while it stayed open. It now says it looked only while the person touched it in the last two minutes or just brought it forward, and a refresh in between reads without marking. The input clock and the refresh belong to the app, not the Lead page, which is unmounted while another page shows: an hour in chats is an hour looked at, and opening the Lead is a look. Rejected: no refresh at all while idle (an ask still has to expire on screen and a digest still has to arrive) and the operating system's idle time (the renderer cannot read it, and the window can be in front while the person is elsewhere).
- **The Lead is told the window, not left to guess it.** An active read after 30 minutes with no device seen records the absence desk-wide, and for an hour after, the person's turns carry a host note with its start and end in desk time, what moved on the ledger in it (the same reading the digest uses) and what it spent, or that nothing did and so no digest was shown. The note says anything earlier happened before they left. Rejected: deriving the window from the person's last message (they can read without writing) and adding it to every turn (it is news only after a return).
- **A recap is the last day, every time.** It started from where the last recap ended, so a second click, or one that came while the first was still reading the ledger, covered only the seconds between them, and that empty card replaced the first. Its spend was counted from the moment of the click, so a first recap always said $0.00. It now always covers the last 24 hours, its spend comes from the spend the presence store keeps as it moves, and the button says it is reading until the answer comes. Rejected: keeping the start where the last recap ended and only refusing a click while one is reading (a click just after the first answer still covered only the seconds since) and taking the spend from the budget's own history (a goal's budget restarts with each goal).

## The Lead says a reminder once, asks before trying again, and knows where the person is — 2026-11-11

A sitting saw the Lead repeat one reminder on every turn while both surfaces still said "not said yet", start a chat after the person picked an answer that said it would change nothing, say it did not know who stopped a chat the person had just stopped from the rail, tell a person on the phone to press Apply "on the desk" (read as the desktop) for a card the phone shows, and show raw tool-call tags at the top of a reply.

- **A reply says the reminders its turn called owed (#2144).** Every request carries the person's fired reminders that were not yet said, and the work block tells the Lead to say each one once in that reply. When the reply is written the host marks every reminder that had fired before that turn began as said, so no later turn is told it is owed. A reminder that fired while the turn ran waits for the next reply, and a notice the host writes before the Lead answers marks nothing: only the Lead model's own reply does. Rejected: matching the reminder's words in the reply (a paraphrase or another language would never match, and the reminder would repeat forever).
- **The person clears a fired reminder (#2144).** `lead/reminder/clear` takes a fired or cancelled reminder off the board both surfaces read and out of the Lead's work block, for good; a set one answers that it must be cancelled instead, so its time is never dropped silently. It is the person's: on the window's Work card and at the phone's `run` tier, never on the Lead's door. Rejected: letting a leftover age out after a day (the sitting's leftover was still owed fifteen hours on, and was repeated every turn until then).
- **Old records are shown as what they are, never rewritten (#2144).** A journal is append-only, so a reply stored before the envelope fix keeps its raw `lead-output` JSON and an old reminder wake is stored as the person's message. The projection both surfaces read shows the first as the reply's own words and the second as a desk line in the reminder's words, and strips tool-call markup from old replies; a message that only names the envelope inside code is left as written. Rejected: a journal migration (it would rewrite the person's history to fix how it is drawn).
- **An answer starts only what it says (#2145).** An ask's option that starts or restarts a chat carries `starts: true`, and the host refuses a chat start while the person's newest message answered an ask with an option that does not, telling the Lead to do what the option says without a new chat. The host stamps each ask it reads under this rule (`startsMarked`), and only a stamped ask refuses, so a question asked before the upgrade, whose options never said `starts`, still lets its answer start a chat. Rejected: reading the option's words for "do not change anything" (labels are free text in any language).
- **The Lead reads the board after a stop has landed (#2145).** The Lead's wake for a chat change read the work list before the debounced ledger refresh had recorded the stop, so its card said the chat was still working and it said it did not know who stopped it. The cards on each request refresh the ledger first, and a read of the board refreshes it when the desk changed since the last refresh (a stop, a chat or Team event) or that refresh is a second old, since a refresh lists every Team and a phone polls the board. Rejected: shortening the debounce (a race with a shorter window is still a race), and refreshing on every read (each phone poll would list every Team).
- **The Lead knows where the person wrote from (#2146).** Each person message carries a desk note naming the phone or the desktop window, from the device the send named, and the standing instructions say that Apply, Keep, Edit, No and an ask's options work on both. (It was first a `<person-device>` block on the newest turn; #2166 moved it onto every message.) The standing instructions add that the desk is the program, not a place, so "on the desk" is never where to press something. The desktop's proposal cards name the Lead by the name the person chose, as the phone's do. Rejected: telling the Lead only in the standing instructions (it already said Apply works on every surface, and still sent a phone user to the desktop).
- **Tool-call markup never reaches a reply (#2148).** Tags a model writes as text when it means to call a tool are stripped where a reply's text is built, the one place both surfaces read, keeping code spans as they are.

## A Lead question is open by the desk's record, and the person's press leaves a receipt — 2026-11-12

An evaluation sitting asked the Lead a question, then wrote about something else. The Inbox dropped the question, the phone greyed it, an older card read "Replaced by a newer question", and the Lead told the person to tap an option that no surface offered any more. A floating Work rail lay over the thread and stayed there while the person pressed what it covered, and a Work row opened its Team only from a small icon at its end. Keeping a memory or applying a settings proposal left no trace in the thread, so the Lead's next words were the only record of it.

- **The host's ask states are the one display rule (#2173).** A question is open until it is answered, expires or a newer question of the Lead's replaces it; the person writing about something else leaves it open. The Inbox lists the question the states hold `open` (`openAsk`), the Lead's `<work-ledger>` block names it in one line, and the desktop keeps its options live while it is open and the newest question, as the phone does from the same `asks`. A tap answers it; typed words answer it only as the person's next message, since words written after an aside are plain words. So the Lead's line says no option has been chosen on screen, and tells it to act on an answer the person gave in their own words rather than ask again; a newer question replaces it. Rejected: keeping three rules and documenting their differences (each surface was right by its own rule, and the person saw three answers to one question).
- **The chat-start hold keeps its own rule, under a name for that job.** `askHoldingChatStart` frees the Lead to start work once the person moves on, which is right for a hold and wrong for whether to show the question. Rejected: holding chat starts for as long as a question is open (a question about one task would stop every other task the person asked for).
- **A floating rail goes the way the floating sidebar goes (#2175).** Escape and a press in the shell outside it put it away; a press in it or on its toggle does not, and a rail standing beside the page takes neither. A bar folded too narrow for its tools carries the toggle in More, so a press on that More is on the way to the toggle and leaves the rail too: put away by the press, the rail was opened again by the Toggle rail chosen in the menu. A Work row opens what it stands for from its body: the Team when it has one, else its latest chat; its menu answers for itself. Rejected: a scrim under the rail (the thread under a narrow rail stays readable, and a dim would say it cannot be used).
- **The person's press leaves a receipt (#2176).** Keep writes `Kept · <kind>: <text>` and Apply writes `Applied · <section>, version N` (or the mode's new value) into the thread as a `system` line, which the desktop draws as a host notice and the phone draws as its grey line. No writes nothing, since the card going is the answer. Rejected: the `notice` role (the phone draws only its checkpoint notices, so a receipt there would reach the desktop alone).
- **A receipt is a journal record of its own.** The host writes it as a `receipt` record in the Lead's journal, and the thread is rebuilt from that record on replay. An older build that meets one does not know the type and fails to replay the journal, the same exposure the `memory-epoch` record already has: going back a version after a Keep or an Apply needs the newer build again. Rejected: a `notice` record with receipt text (the phone would not draw it, for the reason above).

## The away card says one list, a note the person kept is theirs, and the rail floats beside the sidebar drawn — 2026-11-12

An evaluation sitting found three surface faults. At 800–900 px with the sidebar open, the Lead's Work rail docked beside a thread it left about 350 px wide, because the rule counted the window, not the sidebar drawn beside it (#2179). A note the person kept from a proposal was labelled "Dex's note" in Settings, because Keep saved it as the Lead's (#2181). And the away card and What happened? listed only the Lead's own work, so a reminder that fired, a Team someone else started that came to need the person, a note kept or a setting applied while the person was away was not there (#2147).

- **The rail floats whenever docking would leave the thread under its minimum, counting the sidebar actually drawn (#2179).** A sidebar standing beside the page or floating over it both take the width it covers; a hidden one takes none. When the rail floats only because a floating sidebar lies over the page, Escape and an outside press belong to the sidebar (the rail is under its scrim). Rejected: a narrower thread minimum (the thread is the page, and the rail is what can move).
- **Between 800 and 999 px, opening or closing the floating sidebar flips the rail between docked and floating (#2179).** That is the rule working, not a wobble: the sidebar covers the thread either way, so the thread's room changes when it is drawn, and the rail answers the room. It is acceptable because each flip follows a press of the person's own (the sidebar toggle), never a resize or a timer, and the rail's contents and open state are the same in both places. The pane beside the thread keeps the width it is drawn at beside the standing sidebar; only the thread's minimum counts the floating one, so the two terms cannot disagree.
- **A note the person kept is the person's (#2181).** A Keep records the entry with `by: 'person'`, whether the words were edited or not: the person chose that line for the Lead to read, so it is theirs to see, and the Lead's tidy (which merges only the Lead's own notes) and Core's eviction (which drops the Lead's notes first) treat it as the person's. The Lead keeping its own note without asking stays `by: 'lead'`. A store saved before is corrected on load from its own history: a proposal kept or edited under a different id, and a saved version by the person that added the entry, mark that entry the person's. The history holds the last 40 proposals and versions, so a note kept before that stays as it was saved. Rejected: changing only the chip (the tidy and eviction would still treat the person's line as the Lead's).
- **One digest source, more groups (#2147).** The presence service's item list is the one source for the away card, the recap, the brief and the Lead's away note. It adds the desk's own Teams and chats that came to need the person or finished (idle) and that the Lead's work does not already follow, the person's reminders that fired, notes kept in memory (not a tidy's merge or a migration), and mode and rule changes applied in Settings (not deadlines, which belong to a goal). Each opens what it names: a reminder about a work item opens that item, any other opens the Work list at the reminder, and a note or a setting opens its row in Settings › Lead.
- **`about` is additive, so the phone keeps reading (#2147).** A digest item keeps its `kind` (waiting, stopped or done) and may carry `about` (reminder, memory or setting), with three new ref kinds. A client that does not know `about` groups a reminder under Needs you and a note or setting under Done, with its `fact` as the line, and drops a ref kind it does not know. The desktop groups by `about` first, and a row under Reminders, Kept in memory or Settings applied carries no second line, because the heading already says what happened (rule 9).
- **A door works on every click (#2147).** A door into the Lead page (a reminder, a decision card) carries a per-click nonce; the page reads the same place again as a new request, so closing the rail and clicking the same row again reopens it and focuses the row. The nonce is never kept: it adds no back-stack entry and is dropped when navigation is saved.
- **A row whose target is gone keeps its words and loses its door (#2147).** A digest stays on a device until dismissed, so the host checks a note's and a reminder's door each time it serves the digest: a note forgotten, or a reminder cancelled or cleared, since, is still told and no longer opens. A door drawn before that change lands on the section it would have opened (the Work card, or the Memory section in Settings) rather than nowhere. Rejected: dropping the row (the person was away when it happened, and it did happen).
- **A Team or chat is told on its own unless this digest tells its work item (#2147).** The desk's Teams and chats are left out only for the work items this digest itself tells, not every item on the board, so a Team whose item last moved before the absence is not lost.
- **A brief with nothing a push counts pushes nothing (#2147).** The push counts what needs the person, reminders, done and stopped; notes kept and settings applied are on the card, not on a lock screen. A brief whose items are only those, or none, is still made and waits on every device, and sends no push: "Nothing new." on a lock screen is noise. Rejected: counting notes and settings in the push (the person's own settings are not news to them).
- **Notices over a composer have a ceiling (#2147).** With six groups an away card can be taller than a short window, and the composer dock grew upward past the page's top bar, hiding the card's title and Dismiss. The composer notice stack (`ComposerNoticeStack`) now stops at `--hd-composer-notices-max-height` (60% of the window) and scrolls inside itself, so its first line is always in view; the change is in the pattern, so a session's notices keep the same ceiling. Rejected: capping the item count (the host's eight are already the cap, and the rest are counted). A scroll box clips at its padding edge on both axes, so the stack reaches one focus ring's width past the column and gives it back as padding: the notices stand where they did and a focus ring is drawn whole. A card that can outgrow it (the away card) pins its header, so its title and Dismiss stay in view while it scrolls (`ToolSection`'s `pinHead`).
- **The away note tells a reminder once (#2147).** The note lists the card's items by the card's group names, except reminders, which it tells under their own heading with when each fired and the work item it is about, so a reminder on the card is not said twice. A note kept and a setting applied are named under Kept in memory and Settings applied, as on the card.

## A reply reads what its turn read, and the Lead's figures are the surfaces' figures — 2026-11-12

An evaluation sitting applied a settings proposal and asked a question; the reply said nothing of it, and only the next reply did. It also heard the Lead retell a kept memory nobody asked about, say one thing waited while listing two, call a summary from two hours earlier "just now", open one reply twice with the same lead line, send a phone user to the desktop to open a Team the phone opens, and answer "what happened while I was away" without the window or spend the away card showed.

- **A tool continuation carries its turn's desk context (#2180).** A person turn's desk context (work ledger, host note, memory and settings status) sits after the cache mark and is stubbed when the step is stored. When the turn calls a tool, the reply is written by the continuation, which read only the stub, so the settings news and the away note never reached the words the person read. The loop now keeps the host request's desk blocks, tagged with that request's turn, and appends them again after the tool results of each continuation of that turn, never another turn's, so a reply to one device never carries another device's context. A continuation that also saw desk activity, or follows a call that changed the desk (a start, a send, a stop, a note, a reminder or a proposal), reads the work ledger and memory again: the fresh ledger replaces the turn's, a ledger read that finds nothing open removes the turn's (so a reminder just cancelled, or the last chat just stopped, is never shown as open), and only a read that failed keeps it; the fresh memory status replaces only the turn's memory section, and the turn's settings status stays unless the fresh read carries its own. Later continuations of the turn carry the refreshed copy. They are stubbed again when stored, so the stored conversation and its cache prefix do not change. Rejected: keeping desk context verbatim in history, which would bill every later request for stale facts.
- **The settings mark moves when the reply is stored, not when the request returns.** The host kept the "settings shown" mark only if the reply was already in the journal when the request returned, and a continuation's reply lands after, so the mark never moved and the next turn read the change as news again. A person request that completed after reading the settings now leaves a pending mark, settled from the journal once that request's own reply is stored: a reply of the Lead's past the request and before any later user turn. A reminder or another message starts a turn of its own, so its reply never settles the mark. A failed, refused or cancelled request sets none, and a new message from the person replaces one still waiting; wakes, reminders and proactive turns leave it alone. The mark is written in order, and the next request waits for it before it reads the settings, so a message from another device never reads the mark from before it and says the same news again. The wait is bounded at a few seconds, so a write that hangs never stalls every later request.
- **Memory status is reference, like settings (#2180).** The memory note listed a Keep as "changed since your desk-memory list" on every request until the next summary, and its own line said to speak of memory when a line says it changed, which invited a retelling each turn. The person made every change and the thread's receipt told them, so the note now lists what memory holds beyond the epoch's list as reference and says to mention memory only when asked. No phrase filter on replies.
- **A count comes with its list (#2182).** The desk summary the Lead reads carries `waiting`, built from the Inbox the bell and the phone show: its `needsYou` count, the rows it counts (the open question included) and `more` past the list. The field is additive, so older readers ignore it.
- **An age is said in the desk's words (#2182).** `lead/context/use` adds `lastSummaryAge` (`formatElapsed`, rounded down), as the usage tool gives `readAge`, and the tool description says to say it as written.
- **One person message reads as one reply (#2182).** Words beside a tool call are delivered at once and the words after its results follow under them, and an ask's question is drawn under the text. The standing instructions now state that, so a lead line a talk rule asks for opens the reply once. It is a fact about how replies are shown, not a script for what to say.
- **The device note says what the surface opens (#2182).** The phone note says the phone opens any Team or chat from its Inbox or Work tab and answers questions and cards there; the desktop note says it opens anything on the desk.
- **The away note is the card's data (#2147).** When a device holds the away card for this absence, the note gives its window, items and spend as facts and says they are what the person's away card shows; it never quotes the card's labels, which belong to the surface. Times are desk time, named with the desk's zone, since the desk does not know a device's zone. Money uses `formatLeadDollars` in the protocol, which the cards' `leadDollars` now is, so there is one rule. Once the card is dismissed, the desk's span stands in. A Team, chat or work item carries the kind and id a ref takes in parentheses, as `(team …)`, and the note says those ids can be used as refs; a pull request or a decision card, which no ref links, and a reminder are named without an id. The digest's data shape is unchanged.

## A setting is told where it ended, and the away note tells the card's reminders — 2026-11-12

A sitting after #2184 and #2185 found What happened? listing seven "Settings applied" rows for two settings: Desk-change reports Observe → Act → Observe → Act, and How to talk to me at version 1, 2 and 3. With one stopped item they took all eight of the card's places and pushed five real items into "more" (#2188). The review of #2185 left five smaller follow-ups (#2187).

- **One row per setting, at its latest value (#2188).** The digest's list makes one item per mode (`autonomy:<kind>`) and per rule section (`rules:<section>`), carrying the value or version it ended at and stamped with that last change's time. A mode whose last value in the window equals the value its first change in the window started from is left out: it ended where it began, so nothing about it changed. The away card, What happened?, the brief and the Lead's away note all read this one list, so all of them change together. Rejected: comparing a section's words to tell that it was restored, since versions only go up and the words of an earlier version are not on the list; a section edited and then put back may still be listed.
- **The away note tells the reminders the card holds (#2187).** With a card for the absence, its reminder rows are the note's reminders: each row's time is when it fired, and its door says what it is about (a work item, Team, chat or pull request; a reminder that opens itself is about nothing else). The board is read only when there is no card, through the same list. So a reminder cleared from the board since, or a board that cannot be read, no longer makes the note disagree with the card, and a reminder the card counted under "more" is counted in the note's "more" and not told again. Rejected: reading the board alongside the card, which is how the two told different stories.
- **A Settings door carries a per-click nonce too (#2187).** A Settings › Lead route takes the same `nonce` a Lead door does, never kept and dropped when navigation is saved, so clicking the same row's door again while Settings is open focuses it again. The row's focus parses its section and id in one match, so a focus with no `:` opens nothing rather than a section guessed from it.
- **A door into a folded card unfolds it (#2187).** `focusWhenDrawn` asks a card to unfold when the row it looks for is inside a hidden body (`REVEAL_FOLDED_EVENT`, which `ToolSection` answers when it folds) and focuses the row once it is shown; a card that does not unfold leaves the person on the fallback when the wait ends. Rejected: landing on the Work card's header, which still leaves the person to unfold it and find the row.

**Rule:** a digest says where each thing stands, not each step it took; the away note is the card's own list whenever there is a card.

## DeepSeek delegation tools describe sub-agents — 2026-11-12

DeepSeek Harness 0.2.2-rc.2 delegates through ordinary ACP tool calls:
`subagent` and `subagent_fork` spawn, `send_message` sends, `wait_agent` waits
and `interrupt_agent` interrupts. The registry template declares these names
as `delegationTools`, passed through `AcpAgentConfig` into tool projection;
the adapter never chooses this behavior by runtime identity.

ACP reports no child session id here. The member's `sessionId` is a handle:
the non-empty `name` argument, otherwise the name in “started subagent X”,
otherwise the spawn call id. It is always non-openable. Its label is the
description, otherwise the name, and its prompt is the spawn prompt. Sends,
waits and interrupts remain tool rows naming the member, with their own
progress, failures and approval targets, whether or not its spawn is known.
No per-child usage is exposed, so both item and member usage stay absent: an absent reading does not mean zero spend.

The spawn tool returns immediately while its child keeps working. The root
prompt settles only when the whole tree is done, so `end_turn` completes the
projected children. `cancelled` marks their rows stopped, matching Stop's
close/reopen lifecycle, while retaining their call ids in the existing
running-delegation tracking only until a Stop attempt or a later
non-cancelled turn. Every non-cancelled ending, including a failed prompt or a
refusal, clears only tool-derived entries; list-derived entries keep following
the agent's list. A Stop attempt clears tool-derived entries even if reopening
is unavailable or fails, then updates the idle status. This also feeds idle
`subagentsRunning` when a root is cancelled without a desk Stop; a later Stop
then closes and reopens without starting another prompt. Replayed tools are
history, never evidence of children running now. Names and prompts use the
renderer’s plain-text sanitizing path; handles remain raw for identity.

## Stop reaches sub-agents that outlast the turn — 2026-11-12

A conversation's own turn can end while sub-agents it started are still working: a Codex child is a thread with turns of its own, and an ACP agent's delegation list can still name a child as running after the prompt that started it settled. Stop was offered only while the conversation's own turn ran, so those children could not be stopped from the desk at all. This reverses the last rejection of *Stop stops the whole tree* and narrows *Only a stop with a turn running closes the session* in the DeepSeek entry: both assumed an idle conversation had nothing below it running.

- **The adapter says it, on the status the window already reads.** An idle `SessionStatus` may carry `subagentsRunning`. Codex: the runtime keeps which of its sub-agent threads (the same `#parents` delegated tool calls are checked against) have a turn running, from their own `turn/started`, `turn/completed`, `thread/status/changed` and `thread/closed`, and an open conversation whose own turn is over is said idle with the flag while any thread below it, at any depth, is working. ACP: the delegation list the agent pushes is whole, so the children it calls running replace the last set; the idle status after a turn carries the flag, and a push while no turn runs says it again when it changed. The flag is raised only where Stop has a path known to reach the children — an agent that declares `cancelLeavesSubagents` and whose session can be closed and reopened here (a load or resume, and a close where the process is shared). ACP leaves a cancel with no prompt to cancel undefined, so no other agent is offered an idle Stop. Only a list the live session pushes says what runs now. One replayed from history while a conversation loads, or one that arrives while a stop closes and reopens the session (the dying session's last word or the reopened one's replay), still ends or updates the rows it names but never sets what runs; a load starts with nothing running. A child that close ended is not taken as running again from a later replay; a delegation the agent starts afterwards counts. No new wire method: it rides `session/status`, which every window, the phone and the recovery fold already carry. A closed or detached conversation is plainly idle. A conversation Codex last called errored drops the flag on purpose, and one it called active, or whose send is still waiting on `turn/start`, is never said idle: the failure, or the turn about to start, is what the window must show. A start that settles with no turn running says the flag again.
- **A toggle is not a turn ending.** The host reads an idle status as "this conversation may have settled": it drains the queue, tells the Team plane the turn ended and hands a flow seat its order again. An idle status counts as a toggle — a sub-agent starting or stopping while the conversation rests — when it differs from the idle before it only in `subagentsRunning` and no `turn/started` has arrived for that conversation since the host last handled an idle as a turn ending. The host does none of that for a toggle — otherwise a child finishing would start a root turn nobody asked for. The second condition is for a turn the host saw only as `turn/started` and `turn/completed`, with no `active` status between: the idle before it still stands, and the idle that trails it is that turn's, whatever it says of sub-agents. It is marked at the turn's start rather than its completion because Codex can say idle before `turn/completed` (a review turn, an interrupt): that idle ends the turn, and the completion after it must not make the next flag-only idle look like another ending.
- **The tracking follows what Codex actually sends.** Codex sends `thread/started` only for a thread a client started, forked or opened for a detached review, never for a sub-agent it spawned. A spawned thread reaches the parent's connection only as its own `thread/status/changed`, `turn/started` and `turn/completed`; what links it to its parent is the parent's own `collabAgentToolCall` spawn item, whose `receiverThreadIds` name it. So a child is placed under its conversation from that item, or, when its work is heard before the item (or with no item), by one `thread/read` of its parent — the read Stop's own sweep makes — asked once per thread, with the answer kept, and a thread found to belong to no conversation here not read again. Only an answer naming no parent says that: a read that fails or times out (a child not yet materialised fails it) keeps what the thread was seen doing, for the spawn item to place, and its next start of work reads again. A `thread/started` naming a parent is still honoured.
- **The window gates on state, not on the agent.** `isStoppable` is `isBusy` or the flag; only the composer's Stop follows it. Sending is not deferred and the placeholder does not say a turn runs: the conversation itself is idle, and a message goes now.
- **Stop asks only the tree, and starts nothing.** Codex: with no turn of its own and the flag's answer true, `interrupt()` runs the same capped `stopDescendants` sweep and sends no `turn/interrupt` on the conversation; an interrupted child reports nothing to its parent (the source, as in the tree entry), and the adapter starts a turn only from `send`. A Stop that lands while a send is still starting a turn on the conversation is refused, as a Stop with no turn always was, rather than stopping only the tree and leaving the turn being started to run as if Stop had covered it; the next Stop finds the turn running. ACP with `cancelLeavesSubagents`: there is no prompt to cancel, so the session is closed and reopened in place with no cancel and no wait for a settle, under the same 15 s deadline and failure handling; the running set is emptied only once the close and reopen have run, since only then did the close end every child. Where they could not run after all, the agent's cancel is sent and its next list says what still runs. ACP without it: no flag is raised; a Stop sent anyway is the agent's own `session/cancel`, as an idle Stop always was.
- **With nothing below it running, nothing changes.** Codex refuses an interrupt with no turn as before; ACP sends nothing that closes or reopens.
- **Only what was announced counts.** A Codex child whose work this process never hears (one already running before the desk reopened the conversation, or one the bounded parent map lost track of) is not seen, and an ACP agent that does not push the delegation list says nothing; DeepSeek Harness's `subagent` is not reported this way, and its prompt lasts as long as its child, so for it the flag has not been seen to arise. Whether a real Codex keeps a root `idle` while its children run, and sends a child's status and turns to the parent's connection, is read from the source and the scripted Codex, not yet from a sitting.
- **Rejected:** a separate event and `Session` field (one more thing every fold must carry, when the status is what already drives Stop); sweeping the tree on every idle Stop without knowing anything runs (a Stop that is always offered and usually does nothing); closing an ACP session for an agent that does not declare `cancelLeavesSubagents` (it would end every other conversation's state for a guess).

## A goal a trigger opened is drawn as the event, not as the person's message — 2026-11-12

- **The thread draws the event's facts, the model keeps its prompt (#2183).** A trigger's goal reaches the Lead as a host-made, fenced prompt that the journal keeps as the user turn, word for word. The message also carries `trigger` (`LeadMessage.trigger`: source, event, subject, who asked for a request, the asker's words or the title folded to one line, and the comment or page link), which the host builds from the trigger's validated facts beside each fallback prompt, so words the model never read never ride along. `leadShownMessage` projects that turn as a `system` line whose text is `leadTriggerLine`, for the window, the phone and an older phone alike; the window draws the line linked to the comment and the words quoted as plain text, and drops the thread's origin line, which would say the same thing. Rejected: parsing the stored prompt for older goals (a journal is never rewritten, and a prompt's words are untrusted, so a goal opened before this stays as it was drawn); drawing the words as the person's bubble with a label (it would still read as theirs).

## Stop ends a sub-agent's background shells — 2026-11-12

A sitting on a real Codex (0.167.1, from the desk) showed *Stop stops the whole tree* held for turns: after Stop the root said plain idle and saw no second turn for two minutes, so a stopped child did not wake it. But a child's `sleep 900`, started as a background terminal, kept running under the app-server. The source says why: `turn/interrupt` aborts the turn and leaves the thread's background terminals alone, and `thread/backgroundTerminals/clean` (`Op::CleanBackgroundTerminals`) is the call that terminates them — all live ones, not a reap of finished entries.

- **The sweep cleans every descendant.** After stopping a descendant's turn, held here or not, `stopDescendants` asks `thread/backgroundTerminals/clean` for it, bounded to two seconds with a failure ignored, like the rest of the sweep. A descendant whose turn had already finished is cleaned too: a shell it left running is still the stopped tree's work. So is a descendant also open here as a conversation of its own: Stop on the parent already stops its turn, and its shells go with it; a person who wants a server in it kept starts it from a conversation that is not below the one they stop.
- **The root keeps its own.** Stop on a conversation leaves its own background terminals running, as Codex's own interrupt does; the Tasks panel ends them one by one. Only what the conversation delegated ends with the Stop.
- **The Tasks panel still does not call clean.** It forgets ended rows itself; clean would end running ones, so it cannot back a clearing of finished work.
- **Rejected:** terminating each terminal by its process id from `thread/backgroundTerminals/list` (a list and a call per process, for what one call does); cleaning the root too (it would make Stop end a dev server the person started on purpose, which Codex's own Stop keeps).

## Sub-agents are one list of children, drawn on four surfaces — 2026-11-12

Every runtime reports delegation as `subagent` items, and the transcript drew each item as its own row, so three spawns and a wait read as four tool calls. Nothing said, in one place, which children existed, which were still working, or how long each took.

- **One model, folded from items the adapters already send.** `lib/subagent-flow` reads a conversation's items in order into one record per child (by the member's session id), the latest word on each winning — but a call that returned before the last word already taken (a long wait outlived by a later message) only fills what was missing, and a call naming a child without a state word keeps the phase already known. Codex says a child's state only on the calls that address it — one item per spawn, a wait that names several; the ACP agents send one item per child, replaced as it moves. Codex 0.160 stopped sending spawn calls: it announces each child with `subAgentActivity` items (started, interacted, interrupted, completed) naming the child's thread and its path, and its waits name no child. The adapter maps each activity to a one-member `subagent` item (the path's last segment is the name), and places the child under its parent from the `started` one, so Stop and the outlived-turn flag reach it without a read. A wait that names no child waits on every child still working. Claude Code now runs an `Agent` child in the background: the call's result arrives at launch (`async_launched`, with the child's task id) and the end comes later as a task notification naming that id; one whose summary says the child waits on its own background work is not the end. The bridge used to end a delegation at its tool result, so a child read Done a second after it started; it now ends it at the notification, which also keeps the adapter's outlived-turn flag and Stop honest. All of these fold the same way. The prompt is the spawn's (an activity carries none); time is from the first item naming a child to the `completedAt` of the first one saying it ended. No protocol change: members, states, models, usage and item times were already there.
- **Settled means ended.** Codex reports nothing more about a child no call addresses. Once a conversation is not busy and the adapter has not said a sub-agent outlived the turn (`subagentsRunning`), a child last called working is shown as Ended, not as working for ever. The same holds per turn: while a later turn runs, a child last named in an earlier one is Ended too, unless the adapter said sub-agents outlived the turn. The exception is a child whose own item is still open: the ACP agents keep one item per child and close it when the child ends, so an open one is the agent's live word, and a background child (Claude Code's) stays Working past a settled turn — `subagentsRunning` cannot carry that, because it also offers Stop, which only an agent whose cancel leaves its children can honour. Only the item that started a child can be its record — a call that addressed an earlier child (a wait) still settles if it never closed. An item a turn left open when it was cut short (interrupted, failed, recovered after a restart) is nobody's live word and settles; so does every item in a read-only copy. The ACP adapter closes such a row itself (member `notFound`, an end nobody can name) once nothing is left that could report on the child — the agent exited, the handle was released, or history was replayed into a fresh one — and the next live list reopens it if the child does still run. The fold is cached per conversation and redone only when a sub-agent item changed, so a streaming reply does not refold every child on each delta. DeepSeek's cancel marks the item failed and the member stopped; the member's word wins, so it reads Stopped.
- **Four surfaces, one row.** The transcript card (`AgentFlowCard`, placed at the first call of each run of sub-agent calls — a reply from the agent ends a run, so a second batch gets its own card — reading the whole conversation so it keeps up with later waits), the strip over the composer, nested sidebar rows for children still working, and the Agents panel's groups and lanes (`AgentLanes`). The sidebar shows only working children so a finished delegation costs no height.
- **Rejected:** a node graph of parent and children (delegation here is one level of fan-out and fan-in; a graph would spend a pane on a shape a list already says, and Flows already own the graph idiom); one card per call (the noise this replaces); a new wire method for child state (the items carry it, and a second source would disagree with the transcript).

## Optional features belong in Settings — 2026-11-14

Lead and Mobile stay discoverable under Agents and Access while off. Each page
owns its enable control, and all windows read the host's acknowledged state.
Explicit partial choices override launch defaults and apply live through one
serialized lifecycle. A failed or interrupted change fences the feature until
an explicit repair preserves the artifacts and stops both features. Off keeps
Lead history and phone pairings. The account service has its own lifetime:
signing in or out does not toggle either feature, and Mobile does not grant
account relay access. Account and the existing local profile retain their
separate identity controls; no new identity unification is part of this change.

Backups carry only acknowledged explicit choices, including false, via an
optional versioned sidecar. Unknown and live transition state are omitted.
Import validates before mutation and uses the same lifecycle, surfacing failure
without a success report; acknowledged matches count as preferences. An absent
choice stays absent, and old backups leave choices alone. Rejected: backing up
the raw feature file or its pending/repair state (machine-local uncertainty is
not portable), folding features into ordinary renderer preferences (that skips
service admission and shutdown), and another restore-only lifecycle.

Navigation reads Preferences, Agents, Conversations, Access. Lead and Mobile
stay reachable through older routes. Every Settings glyph uses the shared
hover motion and reduced-motion policy rather than a page-specific
animation. The screenshot rig clears feature preferences, preserved repair
artifacts and feature-owned Lead/phone state only after its existing isolated
home, ownership and symlink guards pass.

## Full CI spends its browsers on the specimen under test — 2026-11-14

A focused browser contract was opening the complete preview catalogue on each
navigation, mounting unrelated conversations, settings, graphs and their effects
before it could measure one fixture. Focused contracts now opt into `isolate`
for a supported fixture family, or an explicit `frames` list for catalogue
specimens. The complete catalogue remains the default. The component coverage
census, whole-page audits and behavior journeys keep their original scope.
Theme and interface controls remain available on isolated families. Their store
subscription lives in a small controls component, with a separate theme effect
that remains mounted for focused early-return routes too: changing appearance
must update those controls and the body theme without recommitting the entire
catalogue parent. A commit-count regression guards this; each specimen retains
its own store subscription.

The two geometry loops in `flow-graph.spec.ts` and the receipt-title loop in
`team-record.spec.ts` only read separate drawings/stores. Their 42 duplicate
page startups are replaced by named scene steps: every original scene, theme
and assertion still runs. Keyboard, approval, navigation, persistence, process
cleanup and permission tests are not removed. Two new browser contracts check
that fixture isolation actually omits unrelated specimens and keeps controls.

Built pages on a four-core CI runner can use three browser workers because
they do not compile source; the dev server keeps two. Built-page runs keep all
specs but deal at most twelve balanced shards, all eligible together, so one PR cannot occupy sixteen of
the twenty hosted slots with browsers. Recording runs retain their existing
seventeen-slot ceiling. The PR table is refreshed from the successful run and
normalizes each group's measured test seconds to two-worker equivalents, so a
three-worker static group and a two-worker dev group can be balanced together.
PR selections target 600 equivalent seconds per shard; a complete suite carries
more when it reaches the twelve-shard ceiling. Baseline recording stays
serial, retries stay zero, and test deadlines do not change. The full tier still
runs every browser spec, both theme matrices where required, and native smoke.

CPU profiling of the long context test found repeated credential scans: the
outbound check screened an entire subtree, then repeated that work at each
child. The outbound short-key rule now participates in the shared traversal.
All journal credential-name, canary, encoded-JSON and outbound rules remain a
union. A traversal-count regression and an oracle using the former composition
check this, alongside the existing security and conversation tests. The 400-turn
conversation and forty-question workload retain their inputs and deadlines.

Runner selection shares the input-selection job, preserving its existing
fork/token/online/scheduled-stop fallback rules while removing another hosted
queue and prerequisite. Node test jobs build their workspace packages and
fixtures; Gates and native smoke retain the full application build. All required
check names, tier admission and tree-proof requirements remain in place.

**Rule:** measure execution separately from runner wait. Remove repeated setup
or computation only when the same failure remains detectable; a smaller count
of test invocations is not itself a reason to remove an assertion.

## Account identity, this desk and application artwork have separate owners

The signed-in HarnessDesk account represents a person. A nullable nickname is
an account preference, independent of the provider name and login email; explicit
Save/Cancel makes a network write and a failed draft visible. Closing a stale
account editor on account change keeps another person's state out of that edit.
The renderer uses the host account wire and bounded host-fetched raster policy.

The desk's name is a local discovery label, so General offers Rename while signed
out. Appearance owns application artwork in a compact row and canonical dialog;
its existing radio grid applies choices immediately. A legacy custom avatar can
supply the initial app icon, while legacy personal names remain compatibility
data. A saved future icon is retained until an explicit choice, including null
for Restore default. PersonFace uses a neutral person fallback; AppIcon uses a
thing's tile. Neither account saves nor sign-out can change the application icon.

A room actor records only a host-known account id and safe name. The current
account can lend a picture only to a matching recorded id; old anonymous entries
remain You. User message grouping includes recorded identity so a new person is
introduced with their own header. No image, email or credential enters an actor.

## A runtime that has completed a turn is proven ready — 2026-11-21

A first-run sitting added Claude Code, sent one task and got a 105-second answer, and Settings › Runtimes still filed it under "Not checked yet" with its account "Unverified" (#2336). Both words came from reads that had not answered, or from a plan reading too old to trust, while a reply had plainly come back.

- **One vocabulary, one more fact.** `readinessOf` takes `completedTurn`, read by `hasCompletedTurn` from the conversations the desk holds: a finished turn, not a failed or interrupted one and not the desk's own notice turn. It stands in for an account read that has not answered (`unknown` becomes `ready`). It never outranks what the agent says now: a dead host, a signed-out answer and a spent window still win.
- **An old reading does not undo it.** `staleReading` is the one place the age of a plan reading changes a state. A proven agent stays `ready`; a `limit` taken from an old reading is `unknown` whether or not the agent is proven, because nothing says it is current. The Settings list, the agent's page and the account menu all go through it, where the account menu had its own copy.
- **The account says what is not verified.** An account that has completed a turn is not "Unverified"; when its usage figures are old the row says "Usage not current", and still shows no reset or limit from them. An agent with no plan answer yet says Ready with a line that its plan shows once it answers.
- **Only for one account (#2490).** No turn records which account answered, so the proof stands for a runtime only when it exposes one account, counting the identities its usage reports as well as those it lists. With several, a turn proves that some account works and every account keeps its own state, "Not checked yet" when its report is stale.
- **Not done here.** Reading a runtime's account when it is added, the way OpenCode did, is a separate change: it is about the first read, not about what a finished turn proves.

## A long finished turn of described steps folds to its count — 2026-11-21

A finished turn's work folded only when every step was templated; one step
the agent described in its own words (a shell call's `description`) kept the
whole turn standing, one line per sentence. On a build-and-debug turn that is
twelve to thirty lines of "Run the tests", "Check the cart module", "Run the
tests again" between the question and the answer, and a side-by-side reading
found the transcript busier than one folded to a single line.

- **Folding by information still holds, past a few sentences too.** A finished
  turn with more than `GROUP_THRESHOLD` (three) described steps folds, as a
  templated turn does. One to three still stand: there the sentences are the
  record and read at a glance. Past that a list of sentences is scrolled past
  rather than read, which is the reason templated labels fold. The number is
  the transcript's existing one, read one step later, not a second constant.
- **The folded receipt is the count of everything.** "edited 2 files, ran 7
  commands, read 2 files", described steps counted by what they did. Failed and
  declined counts stay on the line as before. Leading with the turn's last
  sentence was tried on frames and dropped: the last step is usually
  housekeeping ("Review the change") and read as a headline the answer below
  already gives.
- **A watched turn folds when it finishes.** A running turn shows its live
  steps whatever their number. One the person never touched takes the posture
  its steps earn the moment it ends, so a long one folds under the person's
  eyes — as a templated turn always has, because the answer arriving below it
  is what they were waiting for. One they opened by hand while it ran stays
  open: the open or closed choice is remembered, as before. One that is on
  screen while the person has scrolled back from the end also stays open
  (2026-12-15): there it is being read, and folding it took the lines they
  were reading and moved everything below. A transcript riding its end still
  folds it. Inside a turn, a group of templated steps follows the same rule,
  and one whose own command failed stays open over its output: a tester's
  failed install folded away the moment it ended. The browser's scroll
  anchoring keeps what is above the viewport from moving either way.
- **Trouble does not hold a long turn open — except a failed step.** A stopped
  turn with more than three described steps folds too, its warning ink, chevron
  and "1 declined" on the folded line. A turn with a failed step stands open,
  on a fresh read as well as when it ends, and so does the group that holds
  that step: a tester returning to a finished turn that summarised one failure
  found it folded, while the same failure watched live had stayed open
  (2026-12-15). Each failed step still keeps its output behind its own row, so
  a long failure cannot take over the transcript.
- **"Ran" means started.** The count no longer includes a declined step, in the
  turn's receipt or a group's line: it never ran, and its own "declined" count
  says it (a group, which has no count beside its line, says "1 declined" on
  it). A failed step did start, so it stays in "ran 7 commands" and is said
  again as "1 failed".
- **A plan write is not a step toward the limit.** A task-list call the agent
  titled does not count toward the three; the list is drawn as a list, and
  three sentences beside it still read at a glance.
- **Otherwise unchanged.** Opened, the steps draw exactly as a standing turn
  draws them, templated runs between sentences still grouped. A turn with its
  own plan still opens for the plan. A turn closed by hand while standing still
  reads its sentences back as its receipt.
- **Rejected:** keeping every described turn standing (the busy column this
  replaces); folding every described turn (a two-step answer loses the
  sentences that are its whole record); joining all sentences into the
  receipt (twelve sentences on one line are the same list, cut at the edge).

## A review quote returns the keyboard with the conversation

"Revise this hunk…" on the review page hands the quoted hunk to the conversation's message box, and that box takes a hand-over only while its own pane holds the window's focus. A review opened from the Changes panel leaves that docked panel holding the focus, so going back to the conversation put the words nowhere and the notice said the box had not taken them, every time. The revise action now hands the focus back to the main area after selecting the work, as a click in the conversation does; selecting work stays free of that side effect. **Rule:** a path that sends words to the message box must leave that box as the focused pane before it asks.

## A seat's compact spec reads an effort only from the last slash, and only a known level

Every OpenCode model id is `provider/model`, so the first-slash reading made
`opencode=opencode-go/kimi-k3.1-pro` a model `opencode-go` at effort
`kimi-k3.1-pro`, and no such model could be seated from a command line or a
seating file. The effort is now what follows the last `/`, and only when it is
one of the levels `effortWord` names (`none` through `ultra`) or `default`,
the runtime's own default that seats already name (`claude-code=opus/default`)
— a spec with no
`=MODEL` has nothing to disambiguate, so `claude-code/default` still takes any
effort word the runtime offers; anything else
stays part of the model, so both `opencode=opencode-go/kimi-k3.1-pro` and
`…/kimi-k3.1-pro/high` read as intended. A vendor level the table does not
know cannot be told from the end of a model id, so a seat that needs one is
written as a map, and a model whose id ends in a known level is written as a
map too: `seatWritesCompactly` re-reads every spec it writes, so neither can
read back as a different seat.

## An ACP agent asks through a form, drawn as the question card — 2026-11-21

ACP's way for an agent to ask the person something is `elicitation/create` in
form mode: a flat schema whose fields are the questions. The client has to
advertise `elicitation.form` first. Without it, OpenCode's question tool
answers its own questions and the Claude bridge disables `AskUserQuestion`,
so an ACP agent here could never ask. The client now advertises form mode.

A field with choices (a titled `oneOf`, an `enum`, or an array of choices for
several answers) becomes one question on the card every runtime's questions
already use; a yes-or-no field becomes a question with those two answers. The
answers go back as the form's content.

Typed answers. Both agents follow a choice field with an optional free-text
field (the "Other"). The card pairs the two into one question, with a field
for an answer of the person's own under its choices, and the typed text goes
back in the free-text field. The pairing rule: an optional choice field, then
right after it an optional free-text field whose key or title reads as an
"other" (other, custom, own, specify), or after choices one of which is an
"Other". That is an assumption about how agents build forms, read from the
forms they send, not something the schema says. Any text field that does not
fit it is a question of its own, with its own title and description, answered
only by typing: a comment beside a severity is not the severity's "Other". A
required choice field is never paired, because a typed answer alone would
leave its key out of the content and break the agent's own schema; its
"Other" becomes a question of its own. A required free-text field is never
paired either, since pairing would let the person leave it empty. A secret
field (`format: "password"` or `writeOnly`) is never asked on the card, whose
field shows what is typed and whose answer is written to the transcript:
optional, it is left out; required, the form is withdrawn.

Codex marks the "Other" as `isOther`, and its typed answer goes after the
chosen labels; a secret question stays option-only for the same reason. The
protocol carries this as `text: true` on the question and a `text` map beside
`answers` on the decision. The host checks typed text against the question it
stored before any path takes the answer, the held and stopped ones included,
and refuses text for a question that takes none, so a wrong answer stays
undelivered rather than half-sent. On the card, for a question with one
answer, typing clears the choice and choosing clears the typing, so it never
sends both. Number keys never answer from inside a field. Enter in the field
sends a card of one question once something is typed; with several questions
it does nothing, since it would send the others unanswered. Escape in a field
with words in it only leaves the field, so a slip of the key never throws the
words away; the next Escape dismisses. A schema's `maxLength`, `pattern` or
`format` is not enforced on the card. One decision carries at most 64 typed answers
(`TYPED_ANSWERS_MAX`), and what is asked is bounded to match, so a card shown
as answerable is never refused on send: a form with more questions taking a
typed answer is withdrawn like any form the card cannot fill, and past that
many a Codex question keeps its choices only.

An array bounded tighter than the card can keep is a field the card cannot
fill: the card lets the person pick any number of answers, so a `minItems`
above one or a `maxItems` below the number of choices would let it send
content the agent's own schema refuses.

A form with a required field the card cannot fill (a number, say) is
withdrawn whole (a cancel), with a notice in the transcript: nobody was shown
it, so nobody declined it. An optional one is left out. A question that came
as a permission request rather than a form keeps its options only. Sending
the card with nothing chosen is a decline, "no answer". Every other way a
question ends is a cancel: dismissing the card, as Esc does in the agent's own
terminal; a stop or interrupt; a question answered in words instead; and an
unattended Seat's question past its wait, where the host stops the run and
never answers on anyone's behalf. A decline there would let the agent read
"skipped" and carry on. A stop tells the agent at once, on every way a stop is
sent, so a prompt that waits on the form ends; the card stays the desk's, as
a stopped turn's question does, so a late answer to an unattended Seat is
still heard in a turn of its own.

A request-scoped form, one an agent sends while signing in or being set up
with a `requestId` in place of a session, has no conversation to put its card
on, and no other surface here asks the person a question. It is declined
rather than cancelled, so the agent is told plainly that no answer was given
instead of waiting or retrying, and the Inbox gets a warning naming the agent,
so the person knows why whatever asked went on without them.

Rejected: drawing the schema as a generic form (the `elicitation` approval).
It shows the schema rather than the question, and both agents send one
question per field, which the card already draws well. URL mode, which sends
the person to a page, is not offered.

## A process that died or was cut off is not a conversation that ended — 2026-11-21

Two ways a turn ends without the agent finishing it were both read as the end of
the conversation. Killing Claude Code's process mid-turn left the bridge's session
evicted, so Try again and every later message failed with `Resource not found`;
and a turn cut off by quitting came back as an unexplained "1 failed".

The conversation's history is on disk, so neither is final. The Claude bridge
(`packages/claude-acp`) notices on the next prompt that its session or process is
gone and resumes a fresh process from the saved history before sending, with the
controls the conversation had; the dying turn says "Claude Code stopped
unexpectedly… Send a message to continue" instead of the underlying agent's
"Internal error… start a new session", and the dead turn's Background tasks list
is cleared. The shared ACP adapter marks a replayed history whose last item is a step
with no result, and nothing after it, as a cut-off turn (`error.code:
'interrupted'`, "Stopped before it finished. Send a message to continue."), but
only for an agent whose config sets `replayShowsCutOff` — the Claude bridge
replays its whole record in order; an agent with a lossy or reordered replay
could end on a step that did finish, so it is never called cut off. The
transcript heads such a turn "Stopped after …" without counting the pending step
as a failure, and draws its reason as a neutral notice, not the red failure
card. A resume puts back the model and permission mode the person had chosen
(through one helper shared with a reconfigure), and sends that arrive while a
resume runs wait on that one resume. A person never makes a new chat to recover. Orphaned child shells of a
killed process are not reaped here: nothing names their pids once the process is
gone.

## Changes follow the working tree on focus and a slow interval, not a host watch

Changes and the review page re-read git only when an agent turn ended, so an edit in the person's own editor, a `git restore` or a `git add` in a terminal never showed until the window was reloaded (#2338). The host has no watch of the working tree: it watches agent rosters and git metadata for its own planes, and the other git screens (History, the Explorer, the turn card) already re-read on window focus. A recursive watch over a worktree that holds its dependencies is the expensive kind, and it would need a wire notification, a subscription lifecycle per open root and a limit, for a screen that is read a few times an hour. So the two screens share one hook, `useWorkingTree`, built on `useTreeRefresh`: a look on window focus and on `visibilitychange` to visible, and every ten seconds only while the page is visible and the window has focus, covering a git command in the app's own terminal, where focus never leaves. Each look reads `git/status` first, and the whole-tree diffs are refetched only when the status changed, a turn ended or the view changed, the window just came back, or on every third poll (an edit to a file that was already modified moves the diff and not the status, so a return always re-reads it, and a formatter or `sed` run in the app's own terminal, where the window never leaves the front, shows within thirty seconds). A poll that finds nothing new costs one status read, and every third one a diff read as well. Nothing polls during a running turn, because its end already re-reads. A failed read after a good one keeps what was shown; only a first read or a new root clears it. The review page reads only while it is the page in view, and a page that becomes active again re-reads its diff, since the tree may have moved while it was away; an unchanged status keeps its object so a quiet tree does not redraw. **Rule:** a screen that shows the working tree refreshes through `useWorkingTree`; a host watch is the answer only if a second consumer needs changes while the window is in the background.

## A restart reopens a conversation on the model it last ran on — 2026-11-21

A conversation the person never gave a model still runs on one, and the agent hands back its own current default when a conversation is reopened. After a restart a chat that ran on Sonnet came back on Opus at its highest effort, and the next reply ran there, so a cheap chat turned expensive with nothing said (#2349). The picks a quiet release holds lived in memory and went with the process, which is exactly the case they were made for.

- **The host writes down what each turn started on.** The model and the thought-level choices the conversation showed when a turn began go to `session-picks.json` in the state directory, one entry per conversation, beside `names.json`. It is the same exception the transcript, the archive and names earned: the desk keeps what the agent does not and never shadows what it does. Rejected: pinning only what the person picked (the case in the report is the one nobody picked), and asking the agent to remember (it does not; that is the bug).
- **A pick made in this process still wins.** What a quiet release held is put back first; the file is read only when nothing is held, which is the reopen after a restart. A forgotten conversation forgets its entry.
- **A preference, not an order.** A value the agent now refuses or no longer lists is not forced. For the model, the conversation gets a warning notice that names the model it last ran on and the one it is on now, instead of switching without a word. Effort is dropped quietly, because it follows the model.
- **Said once, and never over a configured model.** After the warning the entry is rewritten to the model the conversation is on, so a reopen does not repeat it. A model the reopen itself names (its options, its route, a seat's or role's configured model) is skipped when the stored picks go back, so a configuration is not undone by a remembered pick. The entry is forgotten on every delete path and pruned at startup when the desk knows the conversation is gone; archiving keeps it.
- **Recorded at a turn, not at a click.** A model chosen and never used is not what the conversation ran on, and a reopen between two events would otherwise overwrite the record with the agent's default. Rejected: writing on every options event.

## A security or regression finding waits for a person, blocking or not — 2026-11-21

*Issue #2313.* A reviewer approved a change while listing a security finding it had marked `blocking: false`. The first review freezes only the blocking set, and only a later *blocking* regression or security claim waited for a person, so the finding was advisory and the run reached the person card as if it had never been raised.

A regression or security finding the review series does not already hold as a blocker now waits for a person on any review, first or later, whatever its `blocking` flag says. The run stops with "Review the new regression or security finding before continuing", and the person admits it as a blocker or declines it in Findings. An ordinary finding stays advisory, and a blocking one on the first review stays in the baseline rather than also waiting.

Rejected: forcing such a finding to `blocking: true` when it is raised (it would change what the reviewer's flag means and leave a blocker no rule routes to the writer), and leaving the category to the reviewer's judgement (the reviewer's own flag is what dropped it).

## An approve with open findings goes back to the writer once — 2026-11-21

*Issue #2313.* The built-in Write and review Flow routed `approve` straight to the person, so findings a reviewer raised and left open were never read by the writer; a person had to relay them by hand.

The rule language gained `findings: open`, and the Flow has a rule before the handoff: an approve whose review raised findings that are still open and not declined opens one more writer round (its brief tells the writer to read them with `list_findings`), then the re-review, then the handoff. That repair counts against the run's round budget, which must hold the repair, its re-review and the handoff, or the run goes to the handoff directly. The rule fires once per run. The handoff card says how many findings are still open (`{{findings.open}}`), so a spent budget or a second approve hands over a counted list, never a silent one.

A security or regression finding is first a pending exception (see the entry above), so a person admits or declines it before this rule reads it: admitted, it goes to the writer; declined, it does not count.

Rejected: a findings predicate that takes a count or a category (each is another dial on a rule engine the guards deliberately keep small), looping until the ledger is empty (the budget and the design-problem stop already bound a repair loop, and a reviewer that keeps raising would never reach the person), and a card that only lists the findings for the person to relay (the person is then the loop).

## An approval over a conversation leaves the conversation readable, under the menus — 2026-11-21

*Issue #2358.* A request for approval drew a full-pane scrim with a 2px blur and caught every pointer, so the person could not scroll back to see what the agent was doing, which is what they decide from; and its layer sat above the menus, so the Inbox, the other way into approvals, opened behind it.

The overlay placement in `ApprovalDialog` now tints without blurring, takes no pointer on the scrim or its viewport (a wheel and a click reach the conversation), and keeps the surface alone solid to the pointer, aligned to the pane's bottom edge. Its scope sits at `--hd-z-drawer`, under `--hd-z-popover`, so any menu opened while a request waits is drawn over it. The pane-local portal, the keys (digits, Escape in the focused pane) and the docked placement are unchanged.

Rejected: moving every session approval to the docked card (every caller, spec and key rule would change, and the docked card's keys answer only from inside it); the fix is in the shared pattern and the layer token, not in a screen.

## A failed read of an agent's start values is told once, and a refused effort is not a failure — 2026-11-21

*Issue #2332.* The new-session defaults are re-read whenever an agent's health, the folder, the settings or its catalogue change, and each failed read raised the same window-wide toast, over whichever conversation was open and again after it was dismissed. One of its causes, an agent that would not accept its own recommended Effort, told the person to visit Settings, where there was nothing to choose.

`loadDraftOptions` now remembers the failure it last told per agent and says a failure once; a successful read clears it, so a new failure is told again. An effort (`thought_level`) the agent does not take as recommended falls back to the value it holds, which is a valid start; other controls (permissions, model) still refuse, because a start on a value the person did not choose would change what the agent may do.

Not done: telling the failure only on the composer's agent or model picker. The notice is still a toast, once; moving it into the picker is a design change for the composer.

## The details rail floats below 1100px — 2026-11-22

*Issue #2353.* At about 900px the Conversation details rail kept a column of 288px, so the transcript got roughly half the window. The rail's old line was only the reading minimum beside it (480px plus the rail), which a 900px window cleared.

The owner's rule: below `FRAME.fold.railFloats` (1100px) the rail takes no column. It floats over the conversation, opened from its existing button, and the transcript keeps the width. From 1100px up it docks as before. `railFloatsBeside(windowWidth, column)` is the one line for a page's rail and a work pane's, and it still floats a rail whose column cannot hold the reading minimum. The 1000px sidebar and panel lines (`panelFloats`, `sidebarFloats`) are unchanged.

Not done: the composer's chips and "Jump to latest" (the permission chip's wording is #2335).

## A permission level that runs without asking says so on its row — 2026-11-22

*Issue #2335.* In a Claude Code composer the Permissions menu listed Manual, Accept edits, Auto and Bypass permissions with no visible line; what each allows was a hover `title`, so a new person could not see what the default lets the agent do to their files without asking. Only two rows, matched by the labels Full access and Never ask, ever showed their sentence.

- **Risk, not a label, earns the line.** Any permission choice the adapter marks high risk shows its sentence, so Bypass permissions does too; the match on two English labels is gone.
- **A mode-shaped list describes every level.** When the adapter splits a list into Permissions and Collaboration mode (`collaboration` on the option) and every level carries a distinct sentence, each row shows its own, because Auto and Accept edits are names that do not carry their consequence (AGENTS.md rule 9). A flat list such as Codex's keeps its words-only rows and the two high-risk lines it had.
- **Act and Plan carry no sentence.** The collaboration control's two rows were copies of permission levels and inherited their descriptions; they are stripped, since Act is not what Accept edits says.
- **The chip is unchanged.** It already names the selected level in words, Auto included; it folds to the shield only at the narrowest toolbar widths, by design (Composer selected values), where the title and accessible name still say the level (revised 2026-12-11: its tone is no longer always calm; Claude's Auto is now marked elevated risk, so the chip is drawn in the warn tone, with the warning shield, while Auto is chosen, and the words and the fold to the shield are as written here).

Rejected: showing the line only on the selected row (a line that moves with the selection is a ragged edge), and marking Auto as elevated risk (that would change the chip's tone, which is a permission-presentation change this issue did not ask for). Reversed on 2026-12-09 by "A phone can only make a running session more careful": Auto is now marked `elevated`, because a phone's tighten-only rule needs the adapter to say which choices hand approvals to the agent, and the chip's warning tone is the honest consequence. (revised 2026-12-11: the mark is not only for the colour. An account switch resets a marked choice, and a conversation the Lead starts, or one started from a phone, never inherits one from a saved default, and an unmarked Auto would have been carried into all three. See "A conversation's access limits are HarnessDesk's, held only where read back", below, and `OptionChoice.risk`.)

## The Help menu opens the project's own pages and the shortcuts page — 2026-11-22

*Issue #2345.* The macOS Help menu held only Open Diagnostics Folder, so a person who could not find something had nowhere to look but Settings.

- **Four items above the diagnostics folder.** **Documentation**, **Keyboard Shortcuts**, **What's New** and **Report an Issue…**, then a separator, then Open Diagnostics Folder. Keyboard Shortcuts goes through the same `harnessdesk:shortcut` channel as every other menu item (`shortcuts`, handled beside `settings`), so the renderer still owns one way into Settings.
- **Links go to the project's own pages and nowhere else.** `packages/desktop/electron/help-links.mjs` is the whole list, held to `github.com/HarnessDesk/HarnessDesk` by its test. The menu hands a URL to the OS browser and makes no request of its own, so the data-boundaries inventory gains a mention and no row.
- **What's New is the running version's release page for a packaged build.** A build run from a checkout has no release of its own, so it opens the changelog on `main`.
- **Report an Issue opens the blank form.** Nothing is attached to it: no log, path, account or version, since the form is public.

Rejected: a setup tour reopened from Help (a new surface, the issue names it as a later step), and a **What's New** dialog inside the app (a second copy of the changelog to keep in step).

## The Agents page points at Add a runtime — 2026-11-22

*Issue #2334.* A new person who wanted to add OpenCode clicked **Agents** in the sidebar, found roles ("Reusable roles for your Teams"), and had to go on to the gear, Runtimes and Add a runtime.

- **The page stays roles; the sentence gains a link.** Under the title the page now reads "Reusable roles for your Teams. **Add a runtime** to run them on another program.", the link opening Settings › Runtimes through the shell's existing `openRuntimes`. That is the one-line pointer the issue names first, and it adds no new button or row.
- **The sidebar label is not renamed.** "Agent is a role; Runtime runs the conversation" is the owner's call from #1675 D1 (see its entry above), and **Agents** keeps that meaning in the sidebar, Teams and Seats. A rename would reopen that decision.
- **Not done here.** The composer's runtime menu does not gain an "Add a runtime…" row, and the list a person lands on is unchanged; runtimes found on this Mac coming before the registry is #2301.

Rejected: an **Add a runtime** button beside **New Agent…** (two adds in one bar, where the whole confusion is which of the two a person wants), and a banner on the page (a notice for a thing that is not wrong).
## A start asks once when a reviewer's independence cannot be read — 2026-11-22

*Issue #2316. Owner decision: 2026-11-22.* A Write and review start with a writer whose provider could not be read either refused at the dry run or, warned, let the writer work for ten minutes and then stalled at the review, which could never start. The only way through was to copy the Flow and drop `independentOf`, which gives up the guarantee for every later run.

The rule stays: an unknown provider is never independent on its own. What changes is who may vouch for it. A person's dry run (New Team, Run again) now turns the unreadable case into one question per role, an error that stops the start, with **Treat {role} as independent** beside it. Confirming re-runs the dry run with the role confirmed; the preview token carries the answer to `flow/start-goal`, and the run records it in `FlowExecution.independent`, so the step seats the reviewer, a restart does not ask again, and the record says who decided. A provider the writer is known to share is still refused, answered or not. The answer travels with the token, never with the start request, so it can only be for the exact plan the person saw.

Asking is the caller's to opt into: the dialogs send `independent` on every dry run, and a call without it (a Lead's plan, a trigger, the command line) keeps the warning and the step's own check, unchanged, so no client that cannot show the question is left with a start it cannot answer.

*Round 8 (2026-12-08).* The answer was renamed **They use different providers**: "Treat reviewer as independent" named the rule's word, not the fact the person knows. The rule and the token are unchanged; the button's hover carries the rule.

*Round 16 (2026-12-09).* "Provider" read as the agent's maker: a tester looking at Claude beside Codex could not see why they were asked, and the answer **They use different providers** seemed already known. The question now opens on what the person decides, about the model's company ("Does Claude run a model from a different company than the agent doing fixer?"), says an agent can run another company's model, and the answer is **Yes, a different company**. The rule and the token are unchanged.

*Round 17 (2026-12-09).* A step id is a noun ("fixer") or a verb ("implement"), never a phrase, so "the agent doing fixer" read as garbled. Every sentence that composes a step id now names it as a step ("the agent on the fixer step", "the writer and fixer steps"), through one helper in `flow-preview.ts`.

Rejected: treating two different runtimes on different model families as independent when a provider is unreadable (a runtime's name decides nothing here, and a gateway can route either anywhere), and asking at the step instead of at the start (the writer's work is already paid for by then).

## Transcript loopback links open the conversation's Browser pane — 2026-11-22

A local server URL in an answer went to the system browser, leaving the person and agent looking at different pages (#2325). An ordinary click on an HTTP or HTTPS link to localhost, IPv4 loopback or IPv6 loopback now opens the existing Browser pane under the answer's conversation profile. Modified clicks keep their normal navigation. The URL is parsed before its host is matched, so a host prefix cannot redirect this choice. Other hosts keep their existing destination; the pane's Open in default browser remains the explicit way out. The browser tool description names the shared visible pane, local dev servers and console inspection, while respecting the person's Pages open setting. Rejected: intercepting shell commands, guessing which network hosts are development servers, or creating a second browser surface.

## A conversation lists only the servers its agent owns — 2026-11-22

The Servers section projects running command tasks from the conversation’s runtime registry (#2326). Known serve commands appear before a ready message; HTTP(S) loopback URLs come only from printed task output, and open under that conversation’s Browser profile. Stop uses the runtime’s existing task handle and stoppability flag. The empty Browser pane offers the same list. There is no port or process scan, no folder-wide ownership inference, and no host kill path. Runtimes without the background-task capability offer no server list. Running output is consumed through the existing task contract, including live snapshots when the adapter supplies them; this change does not depend on the unmerged live-output or transcript-link PRs.
## A limit a refusal stated is read until its reset, and its card is a person's card — 2026-11-22

*Issue #2317.* OpenCode's window ran out under a Team's reviewer Seat. Settings › Runtimes still read Ready, because readiness took `limit` only from an agent's own usage report and OpenCode reports none; and the run read Running while the Seat's limit card waited for an answer, because the Goal plane's `waits` hook for its members always said no.

- **A stated reset counts, for an agent with no usage reading.** `statedLimitUntil` finds the latest ended turn on the runtime, in any conversation; when it failed for a usage limit (`credits` or `rateLimit`) and stated its reset (`TurnError.resetsAt`, parsed from the refusal, never shown raw), the runtime reads `limit` until that time and clears after it. A later finished turn ends it. A runtime that reports its usage is read from that report instead.
- **Without a stated time the old rule stands.** A limit is not inferred from a failed request alone: a 429 from a proxy is not a plan window that is over, and a refusal with no reset gives no end to the reading.
- **A Seat's limit card is a card that needs the person.** While the incident is `asked`, the Goal plane's `waits` says yes for that Seat, so the Team's activity is Needs you and the card it holds sits under Needs you, through the same path any person wait takes; the room's header and the Seat's row read it from the card too. A card waiting for its reset waits on the clock, not the person, and does not count.
- **Rejected:** a new run state for "waiting on a limit card" (the person's answer is what it waits for, and Needs you already says that), and reading `limit` from any failed turn (the rule above).
## A Team counts a write and its review as one round — 2026-11-22

*Issue #2322. Owner decision: 2026-11-22.* The Team's Run facts read "Round 2 of 7" while the first review was still running and "Round 3 of 7" on the person's card, while the same Flow's summary says "up to three rounds" and its start dialog offers **Review rounds, at most** 1 to 3. The facts counted engine rounds against the engine budget, which spends a round on every write, review, check and person card.

A Flow with a review loop (a rule that leads back to the step the seed opens) is now counted the way a person reads it: one write and its review are one round, and the person's card after a review belongs to that round. The limit is the engine budget divided by the loop's length, reserving one last round only when a rule leaves the loop for a final repair or handoff. Thus `rounds: 7` with a write, a review and a handoff is three, and a plain write/review loop with `rounds: 6` is also three; a loop with a check between them takes three engine rounds a round. The Run facts and the Teams list say the same number. A Flow with no loop keeps counting its own rounds, and the budget itself, its stop and the timeline's recorded rounds are unchanged.

The graph library's attribution mark stays visible, as decided 2026-10-05 (see the builder entry above).

Rejected: renaming the engine count ("Step 3 of 7"), which keeps a number nobody chose, and counting reviews only, which shows nothing while the first write runs.
## ⌘F finds in the conversation, by what is on screen and what a fold hides — 2026-11-22

*Issue #2350.* ⌘F did nothing in a conversation; find existed only in the Browser pane, and a long transcript could be searched only by scrolling.

⌘F is a window chord (`find`, under Finding things) that the conversation the keyboard is in answers with a find bar under its header, the same bar the Browser pane wears (`ToolPaneBar` find). It counts what the reader can see, Enter and ⇧Enter walk the matches and wrap, Escape closes, and the current match is the one scrolled to. The browser pane keeps ⌘F while it is the pane in use (its capture handler runs first), and an editor that handles the chord itself marks it handled, so neither is searched twice.

- **The match list is read from the rendered text, painted with the CSS Custom Highlight API.** The transcript's markup is never touched, there is nothing to unwrap on close, and a streamed token or a fold opening only re-reads the list. A match that spans two elements (a word split by inline code) is not found; matching is within one run of text.
- **A fold holding a match opens, and only that fold.** A closed fold is not mounted, so the DOM cannot say what it hides. While the bar holds a query, the turn's work fold, a step group, a tool or command row, a diff row and a long or collapsed note ask the item model (`itemSearchText`) and open when their items contain the query. The open state is derived, not stored: closing the bar, or changing the query, puts every fold back the way the reader left it. Rejected: opening every fold while the bar is open (a long transcript becomes a wall of output), and searching the model only (the count and the highlight would stop agreeing with the page).
- **Moving to a match stops the transcript following its end**, so a streaming turn does not carry the reader off the match.
- **A search hit opens on its words.** Choosing a conversation in ⌘K that was found by a transcript or preview match opens it with the bar already holding the typed words, scrolled to the first match once the transcript has loaded. A hit found only by its title opens as before.
- **Not in the native menu.** The chord lives in the shortcut table, which also prints the Keyboard shortcuts page. A menu accelerator would be taken by the menu before the Browser pane could claim it.
## Conversations have keys, the palette finds projects, and a rename opens selected — 2026-11-22

*Issue #2352.* Moving between conversations took the mouse, the palette found a project's conversations but never the project, and a rename field opened with the cursor at the end of the old title, so typing appended to it.

- **⌥⌘↑ and ⌥⌘↓ step to the previous and next conversation; ⌘1 to ⌘9 go to the nth.** Both read one list, `conversationOrder`: Pinned first in pin order, then each open project newest first, then Chats. The list is built from the model the sidebar is drawn from (`useConversationOrder`), not from the drawn rows, so the keys work with the sidebar folded away or narrow. A project the list has folded is skipped, because its rows are not there to be walked through; the Teams' seats stay under their Teams in roster order, at the Team's updated position among loose conversations; a conversation is named once. The sidebar's "Show more" cut-off does not limit it, and the row is brought into view when it becomes the open one. The arrows wrap at either end, the way a tab strip does, and start from the end they are heading away from when the open page is not in the list (a Team, a page). ⌘9 is the ninth, not the last: a list that is walked by position keeps one meaning for each number. A number past the end does nothing.
- **The chords.** The arrows carry Option because ⌘↑ and ⌘↓ already move a text field's caret to either end of what it holds; ⌥⌘↑ is spent nowhere in the window, the native menu or the composer. The plain ⌘ digits are free (the approval card's `1`–`9` answer only without a modifier), and sit beside ⌥⌘1–4, which focus a tile, without sharing a chord with them. A test fails if two rows of the table claim the same chord. The shortcuts page folds the nine jumps into one row, "Go to conversation 1 – 9", the way the four tiles are one.
- **The palette lists projects.** A **Projects** group and filter hold each project the sidebar lists, in the sidebar's order, with its conversation count; picking one opens it as the working folder, the same act as choosing it in the workspace menu. Typing a project's name now finds the project as well as its conversations. Rejected: opening the project's newest conversation (a project is a place, and what is wanted there is a choice the person has not made), and folding projects into Sessions (a filter that mixes what opens a conversation with what opens a folder says neither).
- **A rename opens with the title selected.** The sidebar's inline rename, a conversation's Rename dialog and a Team's share one handler, `selectOnFocus`, so typing replaces the name and an arrow key still places the caret. Rejected: clearing the field (the old name is the starting point for a small change), and a design-system `Input` prop (three call sites do not make a variant).

**Rule:** a key that moves through conversations reads `conversationOrder`; it never counts the rows on screen.
## A person sends a moved branch back for another review — 2026-11-22

*Issue #2320.* The person card at the end of Write and review named a full revision and no branch, offered no diff, accepted Merged with nothing merged, and kept naming the approved commit after the writer committed on top of it, so the newer commit was never reviewed.

The card is now a full person review step (`review: true`): it reads `revision {{evidence.review.short}} on {{evidence.review.branch}}`, the attempt dialog offers the diff before a merge, and Merged is recorded only once the host finds the picked commit on the destination branch. When the branch moved after the approving review, the attempt reads both commits and offers **Review again** (`flow/review/again`). The host refuses it unless the head really moved, abandons the person card with "Sent back for another review", and opens a new review round on the moved head, briefed like the round that approved; an approve there opens a fresh person card on the new commit. The sent-back round is stored on the run (`reviewAgain`), so a restart replays it, and it counts against the round budget like any other.

Rejected: a third outcome on the person step in the Flow file (`review-again` beside merged and dropped). An outcome is an answer the run ends or routes on, every Flow that wanted the same thing would have to spell the same rule, and nothing in a Flow file can check that the branch actually moved, so the button would be offered, and accepted, on a commit a reviewer had already read. The engine knows both commits, so the engine decides when the action exists.

## A new desk opens drafts on a welcome — 2026-11-22

*Issues #2346 and #2333; the engine half landed as #2514.* A person who had just installed the app met a draft that asked **What should we build?** with nothing to say which runtime would answer, whether it could, or what a first task might be. The owner was shown three options as pictures, each in four states (nothing signed in, one ready, one out of quota, no folder), light and dark, and picked **Option A**: a welcome in the empty pane.

- **The welcome is the empty pane, not a step before it.** Title, a one-sentence pitch, one row per runtime with its readiness chip and its one next move (Sign in, Use), each runtime installed on this Mac as a row with Add, the folder the task will run in, and three example tasks. Nothing covers the composer, so typing a task is never blocked by it.
- **It goes away on its own.** It shows on a new draft until the desk's index answers with a conversation that finished a turn here (`isFirstRun` in `lib/first-run.ts`, using #2514's `hasWorkedHere`). Until the index answers the plain pane stands, so a desk that has worked never flashes it; the full index read (`historyIdentity`) counts too, so a sidebar filtered to one agent does not bring it back. The sidebar holds only the index's newest page and leaves archived conversations out, so while it shows no finished turn the pane first reads the whole index, unarchived then archived (`checkDeskWorked`, which stops at the first finished one and asks again after a growing wait if a read fails), and the answer is kept: archiving the only finished conversation does not bring the welcome back (Codex review of #2536).
- **It stands in for the sign-in, plan-window and broken-runtime panes on a new desk.** Each of those said one runtime's bad news; the list says every runtime's, with the move that fixes it. Once the desk has worked, those panes are as before.
- **It decides nothing new.** Readiness is `readinessOfRuntime`, the offers are `useInstalledAgents`, Add is the strip's Add (which makes the added runtime the draft's when the draft's cannot run), Choose folder is the composer's own choice, and an example only fills the composer: sending stays the person's.
- **The layout is a design-system block.** `ConversationEmptySection` holds a title with its sentence, a list at the copy measure, and the examples, so the screen supplies words and rows, not layout.

Rejected: a three-step checklist in the pane (Option B: a fixed sequence for something most people finish in one click, and a "Hide it" control to keep), and a one-time dialog that picks the runtime before the pane (Option C: a modal in front of the first thing a person sees, and a choice the composer's runtime menu already offers). Also not done: a runtime that comes with the app (none does today), and a reset time on an out-of-quota row (only the draft's runtime's window is read).

Revised 2026-12-23, after walking the published app on a Mac made to look new, with no runtime on it. The welcome opened on a red **Not working** for a runtime that was only not installed, said the same install sentence twice (in the row and above the composer) with its backticks showing, and offered nothing to press except a question, "Another runtime program on this Mac?", that such a person can only answer no.

- **Not installed is a state of its own.** `readinessOf` answers `missing` for `notInstalled` health, in the neutral tone; `broken` is for a program that is there and fails. An ACP agent whose program was found and would not start used to report `notInstalled` too, so the adapter now says `spawnFailed`, as `RuntimeHealth` always asked, with the way to see why instead of a way to install it. One failure is told apart: a program whose own interpreter was not found (`#!/usr/bin/env node` on the short PATH an app opened from Finder starts with), which `env` and a shell answer with exit 127. That is `unreadable`, as it already was for Codex, so the look that follows the shell's PATH asks again and the agent comes up. Rejected: asking every `spawnFailed` again, which would start a program that fails for reasons of its own over and over.
- **A runtime that can be added without its program is offered first.** Something does come with the app now: the host says a template's program was not found and that this build carries a copy of it for this computer (`requires.carried`, the same lookup sign-in uses). `available` alone is not asked, because it only says that the bridge is here and does not insist on the program: a build without a copy for this computer answers that too, and **Nothing to install** would be untrue there. Settings › Runtimes says a runtime works without its program on the same answer. `useInstalledAgents` returns those as `included`, apart from `offers`, because every list of `offers` says installed on this Mac. They show only while nothing can take the task. The page reads the host's answer; it names no runtime.
- **The page says it once.** `agent:health` gives way to a draft's page as `agent:signin` already did. A conversation with turns to show keeps its notice.
- **The last line says where it leads**, and opens the Add page itself rather than the list one press before it.

## A saved project command is a terminal command — 2026-11-22

A project keeps one run command in the host’s existing local project preferences, keyed by its resolved main checkout so worktrees share it (#2330). Project settings admits the canonical main checkout of an open linked worktree through the same repository-aware admission as provenance controls; unrelated repositories remain refused. Project settings edits it; conversation Details runs it in that conversation’s checkout on an explicit click. The command is sent as shell text to terminal/open; the host selects the same executable as an ordinary terminal (COMSPEC on Windows, SHELL or /bin/sh elsewhere) and its command flags, using the same provider selection, sandbox, permission inheritance, startup acknowledgement and confinement as an ordinary terminal. It never starts an agent turn. A terminal/stop control kills only the existing provider handle and keeps scrollback; Run again remains the terminal’s restart action. Rejected: another host process runner, automatic command execution on save, and guessing a command from repository files.

## Worktree setup is an explicit terminal action — 2026-11-22

A project’s setup command is saved beside its run command (#2329). Details offers Run setup for a draft defaulting to a new worktree, an explicitly armed draft or an existing worktree, and Save setup command opens the project settings when none is saved. Setup never runs from a mount, a save, worktree creation, or Send. Run setup on an armed draft creates its checkout before any agent session or turn and then uses the same terminal/open process provider introduced for saved run commands (#2330); setup is sent as shell text for host-platform selection, and output and Stop stay in the terminal. A late allocation cannot repoint a newer draft or run under a changed runtime. Once created, the draft points at the existing checkout so Send or retry does not make another one. Rejected: inferred installation commands, automatic installs, and a second process runner.

Revised after a blind usability test (2026-12, round 2): a new worktree failed
`npm run dev` with "vite: command not found" because it had no packages, and
the tester could not tell what the "No setup command saved" row was for. The
row now says what setup is for in one line, and while none is saved the host
reads the project's manifest and lockfile (`workspace/commands/read`'s
`suggestedSetup`) and the row offers **Use `npm ci`** — or `pnpm install`,
`yarn install`, `bun install`, `uv sync`, and so on. That button only saves the
command the way project settings › Commands does; running it is still the
separate Run setup click. Automatic installs and a second process runner stay
rejected; a suggestion is offered only when the manifests agree, and only
from what sits in the project root.

Revised again (blind test round 11): the card still read as noise beside a
one-line question. With nothing saved it now folds to one line — **Worktree
setup · None saved** — and opens on the same sentence, which now also says
where the command is kept (Settings › Workspaces), and the same offers. A
saved command keeps the card open with **Run setup**. It is not hidden: the
suggestion is the remedy the round 2 tester needed.

## A diff line is quoted from its number, through the hunk's own hand-over — 2026-11-22

*Issue #2341.* A hunk could be sent to the composer whole ("Revise this hunk…"), but a person reading a diff usually means one line or three, and had to copy it and type the file and line numbers by hand.

The line number in a diff is the control: a click picks the line, Shift-click extends to a range, and a bar over the diff says how many are picked and offers **Quote in message** and **Clear**. It is a property of `DiffView`, switched on by a `quote` prop (`path` and a `send` callback), so the same behaviour serves the Changes file diff and each review hunk, and a diff that is only read (a turn card, history) stays free of controls. The text is built in `quote.ts` beside the editor's own quote, so the two read the same: `path:first–last` over a fenced block, new-side numbers, and a removed-only quote numbered by its old lines and marked *(before the change)*. `send` is the existing hand-over (`handOverToComposer`), with the same "did not take it" warning, so nothing new reaches the composer.

The line number is a plain button inside the gutter rather than a new column or a hover icon: it costs no width in the narrow side pane, is reachable by keyboard, and picked rows are tinted from `--hd-accent`. A selection is capped at 1 800 characters with an ellipsis so a whole-file pick cannot flood the message box, and it is dropped when the diff underneath changes.

Not done: comments kept on the diff for later (a review thread). The quote goes into the message now; saving it as a pending comment is a larger design.
## The review page's file list is a stuck column, and J and K step files — 2026-11-22

*Issue #2343.* The review page put its file list at the top and the diffs below it, so the list scrolled away with the first screen of a long change and the only way back to another file was to scroll up; the pane had a hunk navigator and nothing for files.

The list (filter, totals, files by folder) is now the aside of `PageColumns`, which gained a `stuck` option rather than the screen owning a sticky style: the aside is sticky under the page's top edge, capped to the scrolling box under the bar (not the window) so it scrolls by itself when it is longer, and below the large breakpoint it leads the diffs instead of trailing them. It stays a column on the right like every other `PageColumns` page; a left rail would have been a second layout for one screen.

J and K, not ⌘-chords: the window's table is ⌘ chords only, every plain key belongs to the surface that has the focus, and a global plain key would take typing. They are a page-level handler that runs only while the review is the page in view and not when an input, menu, dialog or listbox has the focus, or any modifier is held, and no other surface in the app binds a plain J or K (checked in the keyboard handlers). "Where we are" is read from the page (the last file whose top has reached the top of the scrolling box) rather than remembered, so a hand scroll and the keys never disagree. Rejected: ⌘↑/⌘↓ (macOS's own meaning in text fields, and ⌘[ ⌘] already mean back and forward), and a visible Previous/Next pair (every row of the page already is the way to a file; the keys are for reading).

Not done: collapsing a lockfile or other huge file by default, and counting an untracked file — the other two findings of the issue.

## The Changes pane stages, unstages and discards one file — 2026-11-22

*Issue #2339.* The pane showed staged against unstaged as a view filter and had no way to change either, so shaping a commit, or putting one file back, took a terminal or an agent turn.

- **Three verbs, host-side, one checkout.** `git/stage`, `git/unstage` and `git/discard` take a list of repository-relative paths and run in the repository's top level, each path a literal pathspec. A path that is absolute, climbs out with `..` or reaches the checkout's edge through a link is refused for the whole set, so a bad name leaves every file as it was. They share the host's one mutation queue with commit and reset.
- **Discard is narrow, and is the only verb that loses work.** A tracked file goes back to what is *staged*, so staged work is kept. An untracked file, or one only intended with `add -N`, goes to the Trash through the desktop's `trashPath` and never deletes; without a Trash the verb refuses and the file stays. A conflicted file, a folder that is its own repository, and a file with nothing to discard are not discarded (the first two refuse in words, the last is left alone, so a repeated click is harmless).
- **The question names what is lost.** It is the canonical `ConfirmDialog`: the file by name, one sentence that HarnessDesk cannot bring the changes back, and where a new file goes. More than one file says how many. The verbs are "Discard changes" and "Keep".
- **Discard lives in the working-tree view only.** The staged view offers Unstage; a staged change is discarded by unstaging it and then discarding the file, so each click means one thing. A staged rename is unstaged with its origin, as a partial commit carries it, and before the first commit unstage drops the entry from the index.
- **Where the controls sit.** A file's actions sit in its open row beside Open and Revise…, where the diff already is; the section header carries the whole-group verbs through a new `actions` slot on `GroupLine`, so the header keeps one anatomy. A conflicted file offers neither.
- **The review page stays a reading surface.** It still writes nothing to the index. Rejected: Stage on every review row (a second place to keep in step with this one, for a page whose job is reading), and a confirm for Stage and Unstage (both are undone by the other verb).

## A worktree merges back from its conversation, and a conflict stays in the worktree — 2026-11-22

*Issues #2342 and #2340.* Getting a worktree's work into main took the git menu, a separate commit, and "Bring it back", which is a checkout and not a merge. Three designs were drawn from the design system (one sheet behind the git control, the Changes pane as a track, the conversation carrying it); the owner picked the conversation.

- **The question comes when a turn ends, over the composer.** *(Reversed for committed work on 2026-12-09: see "Committed worktree work is a status line, not a question".)* `MergeBackNotice` reads `worktree/mergeState` each time the conversation goes idle and fills `DecisionNotice`, the card a usage limit already uses. Answers that need the agent — commit, resolve a conflict — are queued to it as an ordinary message and arm a merge for when that turn ends, so one answer carries the work the whole way.
- **A conflict never lands in the main checkout.** `worktree/mergeBack` tries the merge with `git merge-tree --write-tree` (git 2.38) first. A clean one is made in the main checkout. One that would conflict leaves it untouched and merges main into the worktree instead: the agent can write there, the person may have edits open in the main checkout, and `git/mergeAbort` there risks nothing of theirs. Once concluded, the work merges back cleanly.
- **The worktree stays after a merge.** Removing it is its own answer, through the existing removal dialog, which lists what git ignores before anything goes; a box on the merge would have hidden that.
- **The base is the branch the main checkout is on**, read when asked; a detached main checkout is refused with the reason.

Not done here: a per-hunk conflict view, a drafted commit message in the commit step, receipts in the transcript, and an Open a pull request answer.

## A conflicted file is settled block by block in Changes — 2026-11-25

*Issues #2340 and #2446.* After a merge stopped, a conflicted file opened in Changes as raw markers whose incoming side was a forty-character commit id (the host pins a merge to the commit it was asked for), the files git had merged by itself vanished into the index so the pane read "Working tree · 1" in the middle of a six-file merge, the commit that concluded it started empty, and the conflict's warning toast stayed over the diff and the editor after the merge was over.

- **The conflict view lives in Changes, where the conflicted file already opens.** The reading is a pure module, `lib/conflict-markers.ts`: markers of exactly the file's size at the start of a line, diff3 bases, CRLF kept, and anything malformed or unclosed left as text, so a document that merely quotes a marker is never rewritten. The editor keeps showing the file as it is; a second, interactive editor mode for one kind of file was more surface than the case asks for.
- **The marker size is git's, asked per file.** A file's `conflict-marker-size` attribute changes how long git writes its markers, and a parser fixed at seven read such a file as having none, offered **Mark resolved**, and would have staged the markers. The host answers `git/conflictMarkerSize` from `git check-attr` (a positive whole number, otherwise seven, as git's merge reads it), and the view parses at that size, so every other length is still text. Rejected: guessing the size from the first opening marker — it needs a floor that would miss a smaller configured size, and it turns a longer marker-like line, such as the longer markers git writes inside a diff3 base of a recursive merge, from text into a block.
- **Writes go through `file/save`, against the hash the view read.** It is the editor's own write, with its stale-write refusal, so a file an agent or another editor changed is shown again rather than overwritten. No new wire method writes files.
- **Sides are named by branch.** `HEAD` is the branch checked out; a commit id is named from `.git/MERGE_MSG` ("Merge branch 'x'"), which the host reads through a new `git/concludingMessage`, and falls back to the short id.
- **Marking a file resolved is staging it.** That is what git counts, and it is the existing `git/stage`; the button appears only once no markers are left.
- **The merge's staged files are named for what status can tell.** "Staged for the merge", not "Merged cleanly": a conflict settled and staged by hand looks the same to `git status` as a file git merged by itself. They appear only while a merge is underway and Staged is off, and a file changed again since is listed once, in the working tree.
- **The concluding commit starts from git's message** for a merge, cherry-pick or revert, with comment lines removed — those starting with the whole prefix `core.commentChar` or `core.commentString` names, whichever was set last, as git reads the two (`#` for `auto`, which git only resolves when `git commit` opens the message), and never replaces what was already typed.
- **No toast for a conflict.** A warning toast persists until dismissed, so it outlived the merge. The Git pane's conflict bar already carries the state in git's words and withdraws itself on the next read with nothing conflicted; the Merge dialog, which has no bar, says its outcome once as a passing line and opens Changes. Rejected: withdrawing the toast by id when the merge ends — a second place that has to notice the end of a merge, for a message the bar and Changes already carry.

## A removed session worktree is recreated on the person's word, from its branch — 2026-11-25

Removing a conversation's own worktree from History › Worktrees left the
conversation read-only, regrouped under a project named for the deleted
folder, with no way back even though the branch held every commit (#2443).
The host already knew how to put a worktree back from its branch: Unarchive
does it (#2507). A hand removal reuses that path rather than a second one,
but only when the person asks. Marking the record removed would have let
any read or resume recreate the folder on its own, undoing a removal the
person just made, so the record stays as it was and **Recreate worktree**
(`session/restoreWorktree`) is the one way back. The conversation keeps its
project because the index falls back to the worktree record's repository
when the folder no longer answers git. Archive after a hand removal records
the worktree as removed, as Archive alone would, and says nothing about a
folder that is already gone.

## Archive keeps removing the worktree by default, and a session branch is deleted only with git's care — 2026-11-25

Every archived conversation leaves its `harnessdesk/…` branch behind, on
purpose: it is what Unarchive and Recreate put the worktree back from. They
piled up with nothing to clear them (#2447). Archiving goes on removing the
worktree and keeping its branch by default, because that is what makes
Archive reversible; keeping the worktree, or also deleting a branch once
merged, are choices a person makes at the top of Conversations › Archive.
Deletion, from that setting or from History › Worktrees › Session branches,
holds to four rules. Only a session branch: under the prefix **and** named by
a conversation's worktree record, so a branch the person made is never
touched. Never one a worktree has checked out, a folder deleted by hand
included until git prunes it. Only at the commit the person was shown — the
ref is deleted by compare-and-delete (`update-ref -d <ref> <old>`), so a
branch that moved stays. And without the person's confirmed force, only
when the main checkout's branch already has the commit. That last check is
`git branch -d`'s question asked against where the work goes rather than
`-d`'s own answer, which measures against the branch's upstream when it has
one: a session branch pushed for review would then read as merged when main
has none of it. The archive setting never forces.
- **The conflict bar is raised by the tree, not only by a verb (#2442).** History found a checkout mid-merge and said nothing, because the bar came only from the pane's own merge call and a re-read could only withdraw it. A read now raises it from `git/status`: conflicted files, or a merge, cherry-pick or revert waiting for its commit. To offer **Abort merge** for a merge it did not start, the pane needs the merge's commit, which the abort is pinned to, so `GitStatus` gained `mergeHead` (`MERGE_HEAD`, `null` otherwise) rather than a second request. A verb's own words stay while its conflicts do; past them the tree's words take over. A dismissal is remembered per operation and merge commit, so the ten-second re-read does not undo it. Rejected: a separate `git/stoppedMerge` read — one more round trip on every refresh for a field the status read already sits next to.
- **Changes can be pointed at a folder, and only for the session (#2442).** Open Changes from History opened the focused conversation's folder, which is the wrong checkout when History shows another worktree. The changes view takes an optional `root`; `sameView` ignores it, so there is still one Changes per subject, and opening it again re-points the one on screen (as a plugin's payload is replaced). Opening Changes without a folder points it back at the conversation. The folder is not saved in the layout: after a reload, which History was showing is gone too, and a Changes left on another checkout with nothing on screen to say why is worse than one that follows the conversation. A pointed Changes leaves out the conversation's turn, which is about its own folder.

## Cursor seats and the unified Grok Build CLI

The 2.0.6 install measured on 2026-12-02 advertises `[unified]` in its version
line. Its `cursor-agent` and `grok` entry points speak ACP through
`agent stdio`. The legacy bridge opens a chat with `create-chat`, a
subcommand the unified binary has removed. The install probe therefore selects
the transport independently of the runtime ID saved in a Team or conversation.
The desk resolves a vendor-specific command or a configured executable path.

The native session owns model and reasoning choices, tool permissions and
per-session MCP declarations. An older model-only peer can still accept
`session/set_model`. The host reads the native account status, and only a
person's sign-in action can initiate ACP authentication. The legacy IDE
dashboard describes a different credential store and cannot establish usage
for a unified account.

A saved Cursor chat first gets a chance to load by its existing ID. If the
agent cannot open that ID, the desk keeps its recorded transcript and uses
that history as context when the person continues in a new chat. A successful
native load keeps the original conversation.

## A phone shows this computer's apps through the host, not a plugin — 2026-12-05

A paired phone can show one app from the desk, reshaped to the phone's screen,
and operate it by touch ([phone-screen.md](phone-screen.md)). It is a host
feature: the only caller is the person's phone, which reaches nothing but the
host's phone policy over the host's encrypted session; a plugin's interface is
data and cannot carry video; and "capture any window, inject any input" is a
primitive, which plugins never receive. It also shares the native helper, the
macOS grants, the blocked-app list, the one-owner lease and the Esc indicator
with computer use, and a second holder of those would be a weaker copy.

The window itself is resized to the phone's pane (divided by a text scale)
rather than streaming a scaled-down desktop, because only the app's own layout
can make it usable at phone size. The first build resizes the real window and
puts it back; a per-phone virtual display is the second step, because it relies
on an unpublished system interface and must fall back to the first.

## A spent pairing code is the host's word — 2026-12-06

A pairing code works once, and the desk spends it the moment a phone shows it:
before Allow this phone? is asked, whatever the answer, and even when the desk
then refuses the phone for having too many. Settings › Mobile drops a code then,
and when its ten minutes are up, so a code that pairs nothing is never left on
the page to be scanned. The page does not infer "used" from the Allow question:
an older code that is still live can raise it while the one on the page is
still good. The host names each code with an id that is not its secret, and
`PhoneLinkState.usedCodes` lists the spent ones. It is a list of what was used
rather than of what is still live, because a fresh code's own answer can reach
the window before the state that would list it; and it keeps the latest eight
past their expiry, so a used code still reads as used ten minutes later. Expiry
needs no word from the host: the page holds the code's `expiresAt` and drops it
on time.

The link the code carries was first offered as a copy only, not printed. That
was reversed on 2026-12-10 (see "The pairing link is shown as text"): the link
is now on the page while its code is live.

Rule: the window shows a pairing code only while the host has not listed it as
used and its `expiresAt` has not passed.

## A turn the quit cut is recorded as cut, and Quit asks first

Quitting kills the agents (they are the host's children), so a turn in flight
when the host disposes is written down first as cut: `failed` with
`error.code: 'interrupted'` ("Stopped when HarnessDesk quit."), its pending
steps no longer pending, its time counted up to the quit. Before this the
stored copy stayed "in progress", a backend that replays the turn with no end
called it complete, and the transcript read "Worked for 1m 35s" over a turn
that ran 33 s, with the closed hours counted. On a read the host's account of
how a turn ended wins over a replay that says "completed": a recorded cut stands, a
turn the host saw start and never end (a crash) reads as cut at the last save,
and a stopped turn stays stopped. The cut notice offers Continue on the last
turn, which sends the conversation on as the next message would. The desktop
asks before a quit that would stop running work (how many conversations, Quit
or Cancel). It does not ask when a signal (SIGTERM, SIGINT) asks to quit, when
`HARNESSDESK_QUIT_WITHOUT_ASKING=1` is set for automation, when an update install is under
way (the person already chose Install and restart), or when the last window closing
quits the app (Windows and Linux). A Cancel leaves no quit under way, so a signal after
it still quits; a quit that disposal has taken over is not interrupted by a second one.
Keeping runs alive across a quit needs a host that outlives the window and is
a separate piece of work.

A turn the person stopped carries the same marker. The host already records
it `interrupted`, and that record, not the runtime's replay, is what the
transcript is drawn from; one protocol helper, `stoppedTurnLine`, turns either
record into the line under the turn ("Stopped. Send a message to continue.",
or the cut's own message). The desk draws it with Continue, and the phone's
thread ends the turn with the same line as a plain row, so neither shows an
answer cut off mid-word with nothing after it. No wire field was added: the
status was on the wire, and the phone takes the line as one of the agent rows
it already draws.

## Runtime setup and switch traps (2026-12-07)

- **An alias is the adapter's word.** `RuntimePresentation.alias` (and `alias` on
  add-list entries) carries the other name a person knows a program by, so Cursor's
  command line running as Grok Build is findable and visibly the same program. The UI
  shows it as a chip and searches it; it never decides it.
- **Installed `agy` is not preferred.** Its own command line cannot serve ACP sign-in
  and sign-out (`docs/runtimes.md`), so the registry row only says which program is
  installed and which one HarnessDesk runs.
- **First-run rows are ordered once.** New rows append; none move or leave while the
  card is open, so a click never lands on a different row than the one aimed at.
- **A draft's folder-or-worktree choice is per project, and remembered.** Only the
  choice to stay in the folder is stored; New worktree remains the default.
- **A new session opens on the last model that completed a turn,** and a model whose
  turn failed stops being the default for its agent.
- **Switch agent needs a resting conversation, and an errored one rests.** `status.error`
  after a failed turn is nothing running, so it is admitted, in the interface and the host.

## An agent with no permission control gets the host's Approvals choice — 2026-12-07

Some agents over ACP declare no permission control and ask through
`session/request_permission` before every shell command, every write and every
desk tool call: one sitting took 78 approval clicks, the next 20. The composer
said the runtime had no permission setting, and said it too for an agent that
simply had not reported its options yet.

The adapter now adds one `_permissions` option of the host's own,
`harnessdesk.approvals` (`hostApprovalsOption` in the protocol), whenever the
agent declares no permission control. A permission control is a `_permissions`
option, or a mode whose wire id is a known permission posture (`yolo`,
`bypassPermissions`, `acceptEdits` and the like; `PERMISSION_MODE_IDS` in the
adapter), so two controls never share the slot. It offers **Ask me** and
**Allow without asking**; the second is `risk: 'high'`, so the rules for
elevated permission choices apply unchanged: switching agents refuses it, the
slot shows its tone, and a conversation the Lead starts (the only caller of the
cautious start) drops it as a saved pick. A conversation started from a phone
drops a saved Allow too, and starts on Ask me (revised 2026-12-07, below).
(revised 2026-12-11: the Lead's start, and a phone's, which is cautious in the same
way, drops any saved choice its runtime marks as widening, elevated or high, not
only this one, and a switch to another account of
the same agent does not refuse an Allow but starts the new account on Ask me; a
switch to a different agent still refuses it. Both are in "A conversation's
access limits are HarnessDesk's, held only where read back", below.)
The option is never sent to the agent, neither when a conversation opens nor on
a one-off options probe. When the agent declares a permission control of its
own, the host option disappears and its Allow is dropped; if the agent
withdraws that control later, the host option comes back asking.

Under Allow without asking the adapter answers a request itself, and only when
all of these hold:

- the conversation stands under no seat ceiling, at any level. Only a read
  ceiling is enforced in the adapter; an edit, publish or merge seat whose
  runtime has nothing to hold the ceiling with is held as asked, and the person
  answering each card is its whole enforcement. On such a conversation Allow is
  greyed with its reason, a saved or rested Allow is dropped when it opens or
  reopens, and the host refuses setting it from a window (`seatApprovalsRefusal`);
- the request is not a question carried as a permission and not a mode switch;
- the agent is not planning: its mode is not a planning mode (the declared
  `collaboration.planValue`, or a known planning id such as `plan` or `ask`).
  An agent may ask to leave a plan with a request of any kind, and an ask made
  while planning cannot be told apart from that one by its shape, so every
  request made while planning goes to the person. A planning mode under an
  id we do not know is the gap left; it is closed by the agent declaring
  `collaboration`;
- the agent offers exactly one `allow_once` choice, which is the one taken.
  A request offering only a grant that outlives the call (`allow_always`), or
  several ways to say yes, goes to the person;
- the conversation is not narrowed: no limits a person stored hold it, and none
  stored above it, as the host last told the agent (revised 2026-12-11). Under
  limits Allow is greyed with its reason ("This conversation's limits put every
  request to you."), and nothing is answered here: that stops the read ceiling's
  own answer to a read it permits as well. The request goes to the host, where a
  person answers it, or the limits refuse it at once when it names a file they
  do not let it change ("A conversation's access limits are HarnessDesk's, held
  only where read back", below).

The default is Ask me. It is what an agent with its own control recommends for
a new conversation (ask when it matters, never never-ask), and an elevated
choice should be made by the person, not inherited. Where the choice is
remembered, and who may start on a remembered Allow, is the next section.

Desk tools (`harnessdesk__browser_*` and the rest) are not exempted under Ask
me. They are gated on the host — the ceiling gate, the caller token that ties a
call to its conversation, and the plugin permission gate — but an agent that is
not our own bridge reports only a title, and a server of the same name in a
project's configuration can send that title. The earlier decision, "A seat
whose agent asks before every MCP tool is explained to its person, never
answered for", stands. What changes is the card: it names a desk tool by its
own title ("Use the harnessdesk server to open a page") when the request is
titled `mcp__harnessdesk__tool`, `harnessdesk__tool` or `tool (harnessdesk MCP
Server)`, and the choices read Deny, Always allow, Allow in that order, as on
every other runtime's card, so an agent that honours Always allow stops asking
after one click. A single-underscore `harnessdesk_tool` is shown as sent: it
cannot tell a server's name from its tool's, so a server named
`harnessdesk_git` would otherwise read as the desk's own Git tools.
Exempting desk tools outright needs a name a project cannot claim, such as a
per-session server name, or a peer that proves which server asked.

Rule: the host answers an agent's permission request only for an agent that
declares no permission control, only under the person's Allow without asking,
never on a conversation opened under a seat's ceiling, never on a conversation
narrowed by limits a person stored (revised 2026-12-11), never while the agent
is planning, and only with the agent's single allow-once choice. An existing
conversation adopted as a seat keeps a live Allow it already had until it is
reopened (it has no ceiling to protect); the host refuses any new Allow on it.

### Approvals is remembered per project — 2026-12-07

A choice made in a window is kept for the conversation's project, and the next
conversation the person starts there from the composer starts on it. Turning
Allow back to Ask me is kept the same way.

- **Where it lives.** The app preference `approvalsAllowFolders`
  (`HOST_APPROVALS_FOLDERS_PREFERENCE`) lists the saved projects whose next
  conversation starts on Allow; a project not listed starts on Ask me. It is
  kept per project like `localDraftFolders` (where a draft starts), but
  changed on the host one project at a time: `app/approvals/remember` adds or
  removes one project in a single step of the state store, so two windows
  choosing at once never write over each other, and every window is told
  through `app/approvals/changed`, numbered so an older word never undoes a
  newer one. The preferences a window reads on connect carry the numbered
  list too (`approvalsAllowFoldersSnapshot`), and a window forgets the
  numbering when it loses the host, as it does for chat roots: a window that
  reconnects to a restarted host takes that host's list, never an Allow it saw
  before, and nothing late from the old host follows it. The host keeps it to saved projects: removing a project, or its
  falling off the end of the list, forgets the choice, and a write naming a
  folder that is not a saved project keeps nothing for it
  (`keptApprovalsFolders` in `state.ts`). Backups carry it with the other
  preferences.
- **The choice belongs to the folder, not the path.** It is keyed by path,
  but when a different folder turns up at that path (another repository
  cloned there, or the path now leading elsewhere) the host gives the project
  a new id, and the Approvals choice goes with the old one: the new folder
  starts on Ask me.
- **A worktree is its project.** A new draft defaults to a fresh worktree, so
  a choice kept per worktree would never be met again, and a worktree is the
  same repository the person chose to trust. A pick in a worktree's
  conversation is kept for the saved project it was cut from; a subfolder, a
  chat folder, and a worktree of a project that is not saved keep nothing
  (`approvalsProjectOf` in `lib/folder-approvals.ts`). A draft with no
  project keeps its pick in the window only.
- **Settings wins.** A default saved for the agent in Settings › New
  conversations names the value for every project; the project's memory
  applies only where nothing saved names it. A pick in the composer is no
  longer saved as the agent's default unless one already exists.
- **Only the composer starts on it.** The value the draft's Approvals control
  shows is the one sent, and only a start from the composer carries one. The
  value and the start read the same folder (`draftStartFolder`): the place
  chosen for the draft, else the folder a hand-off carries, else the window's
  project. A task suggested by another conversation, the Git trouble prompt
  and an agent's own fork start where the agent's own defaults do, because
  the person never saw the value before they started. A copy of a
  conversation (the fork of an agent that cannot branch one itself) becomes a
  draft, and the composer starts it on the remembered value of the project it
  starts in, which the person sees before sending.
- **Only on the host's control.** It is put in only when the agent offers the
  host's own `_permissions` control, never on an agent's own permission
  control; and an agent that declares a control under the host's id is never
  written to: the adapter refuses the pick and drops it from a start.
- **Across a restart.** A conversation's own choice comes back with the picks
  its last turn ran on (`session-picks.json`), and a change made after the
  last turn is written when it is made. No second store. An entry written
  before categories were kept stays without them, so its other picks are
  classified as before, and Approvals is never read as a model. A write that
  fails is not lost: the file is behind what the host holds, the next write
  rewrites the whole of it, and shutting down tries once more, so a failed
  Ask me cannot let an older Allow come back.

Who never starts on a remembered Allow:

- **A seat**, under any ceiling or standing. Seats are opened by the host,
  which never reads the project's memory; the adapter greys Allow under a
  ceiling; and a rested or remembered Allow is dropped when a seat's
  conversation reopens (`seatApprovalsRefusal`).
- **The Lead.** Its cautious start never reads the project's memory, and drops
  any pick its runtime marks as widening, elevated or high, that it would
  inherit (revised 2026-12-11: it dropped only a high-risk pick, so a saved Auto
  or a Codex reviewer marked elevated was carried into a conversation the Lead
  starts). Switching to a different agent still refuses a conversation on
  Allow; another account of the same agent starts it on Ask me.
- **A phone.** A phone start does not read the project's memory. Starting a
  conversation is the run tier and answering approvals is the answer tier; a
  phone paired for run alone would otherwise start conversations whose
  requests are approved with nobody able to answer them, and a phone cannot
  see or change permissions before it starts, so it would start on Allow
  unseen. For the same reasons a phone start drops a default saved for the
  agent in Settings when that default is Allow, and starts on Ask me; this
  replaces the earlier rule that a saved Allow reaches a phone start. A saved
  Ask me still applies. The same holds for every saved default the agent marks
  high risk (2026-12-07): an agent's own skip-all-permissions mode, or a switch
  that approves everything, saved as its default in Settings still reaches a
  conversation started at the desk, but a phone start drops it and takes the
  agent's own starting choice instead, exactly as if nothing were saved
  (revised 2026-12-11: a phone start is cautious as the Lead's is, so a saved
  default the agent marks elevated, such as Auto or a Codex reviewer, is dropped
  from it too, and a choice the person picks on the phone itself stands).

Rule: a remembered Allow reaches only a conversation the person starts from
the composer in that project, on the host's own control, and a conversation's
own reopen; never a seat, the Lead, a phone, or an agent's own control.

- **Failure toasts leave after a minute (2026-12-07).** A failure toast stayed until closed, so one was still on screen 40 minutes later across pages. Failure toasts now carry a × and leave after `FAILURE_TOAST_MS` (60 s, in `design/patterns/Notices.tsx`). The rule: every failure toast that leaves on its own is kept in the notification center (unless its kind is muted), and a toast that carries an action, which needs an answer, stays until closed and is not copied. Results keep their short life and Undo its deadline. A result that carries an action but names no deadline (an archive's **Undo**, a started chat's **Open**) stays `ACTION_TOAST_MS` (10 s) with a ×: at Sonner's four seconds a blind tester never saw the archive's Undo (2026-12-08).

## A first usage scan reads newest first and shows figures as soon as any are counted — 2026-12-08

A blind tester's Dashboard showed dashes and **20 of 7133 files** for minutes. Measured: that history was about 98 GB of transcripts, listed oldest first (Codex's dated folders sort that way), and a single line of tens of megabytes (a pasted image) cost seconds because each 64 KiB chunk was joined onto the line so far, copying it again per chunk (a 48 MB line: 2.1 s before, 48 ms after). Per-file overhead was under a millisecond and was not the cause.

- **Newest first.** `Ledger` sorts the files a scan will read by mtime, newest first, so the window people look at (the last thirty days) is counted before the history behind it. Totals at the end are the same whatever the order.
- **A line is joined once.** `readLines` keeps the chunks of a line still waiting for its newline and joins them when it arrives.
- **Progress at least once a second**, beside every twentieth file, so a scan of huge files never goes quiet.
- **Ask again on the first count, then every three seconds.** The Dashboard used to re-read its figures at each tenth of the way through, which on a long history was minutes. It now re-reads the moment anything is counted and then at most every five seconds, still captioned **Still counting**. The tick is one `scanRefresh` counter in the store, bumped from `usage/scanProgress`, so two Dashboard panes share it rather than each asking on its own timer.
- **Say whose history it is, once.** The page's explanation says the figures are each agent's whole history on this Mac, not only work done here. The standing words keep one word on the card and explain themselves in a `title` (rule 9: the meaning is the same on every card); the old-reading note names what it is, **Last known figures — it may have used more since**.

## An empty browser offers the project's run command, and runs it only on a press — 2026-12-08

A blind tester opening the Browser pane for a game project found an address box and nothing else, and had to start the dev server in a terminal by hand. The project already knew how to start itself: a saved run command, or a `dev`/`start` script in its package.json.

- **Read, never run.** `workspace/commands/read` returns `suggestedRun` from the root package.json and its lockfile only, exactly as `suggestedSetup` is read: no process, port or folder scan, and nothing guessed when the manifests disagree about the manager. A saved run command replaces the suggestion.
- **One button, one press.** The blank page shows the command on the button. Pressing it opens a docked terminal with the line (the same terminal, sandbox and permission rules as Details › Run command) and watches its output for the first loopback address, colour codes stripped, for a minute; the tab loads it. The watch holds output from the press itself, so an address printed before the terminal's id comes back is not missed. An address is read only where a word starts (`https://evil.com/localhost:80` is not loopback), and only a tab that is still blank is filled: one the person took elsewhere meanwhile keeps their page. Opening the pane, reading the suggestion or rendering the button runs nothing; its hover says the press runs the project's own scripts.
- **Not agent pages.** A pane that shows the pages an agent opens does not offer it; nor does the preview, which cannot frame a dev server.
- **Install first, on the same press (round 4).** The next tester pressed **Run `npm run dev`** in a fresh worktree and got `sh: vite: command not found`, exit 127; the remedy was the Worktree setup card in another panel, and the press had switched the panel to the terminal. Now `workspace/commands/read` also returns `installFirst` for the checkout the command runs in (not the main checkout): present when its package.json declares dependencies and it shows no finished install — an empty or partial `node_modules` (a failed `npm ci`, or only `.vite`) does not count; the `.bin` folder in `node_modules`, or its `.package-lock.json`, `.modules.yaml`, `.yarn-state.yml` or a `.pnp.cjs` does — and only when `detectSetupCommand`'s agreement rules name an install, which is the command it returns. The button becomes **Install and run** and runs `install && run`; both are fixed lines from the manifests, never a script's contents, and its hover names both. The terminal opens as a tab beside the Browser instead of in front of it (`addSubjectToolTab`), so the page appears where the person pressed. A process that ends non-zero before printing an address leaves `browserRunFailures` on the tab (exit code and last line, sanitized), which the blank page shows with **Open terminal**; the next press clears it. A signal exit (above 128: Ctrl-C, a stop) or a terminal the person closed is not reported, and output is decoded as UTF-8 across chunks. The press reads the commands again, so a stale card never repeats an install. A saved setup command is not used here: it can be anything, and this line has to be one the host can vouch for.

## The composer folds every other chip before the permission mode or the model — 2026-12-08

The permission chip folded to its icon in an ordinary draft composer (a folder chip and a New worktree chip were enough), because chips folded one whole chip at a time in a fixed order. Folding now goes in stages: the agent, More, context and mode chips lose their names, then their chevrons, and only then do Permissions and the model. The chip names the permission choice the person moved off the adapter's recommendation, so on Codex a changed approvals choice is what it shows, not the sandbox. A request to run a shell line is titled as a command on the approval card (`PermissionApproval.asks`), and the wider-access title is kept for requests that widen the sandbox. The adapter marks a request a command only when it is an execute call whose input carries the command and nothing in its title or input mentions the sandbox, an escalation, a permission or full access; anything that might be an escalation keeps the grant title, since “Run this command?” must never understate one.

**2026-12-09, the model's kept place outranks More and context.** Since the model keeps a 176px place for its usual names (so a name that changes, as an agent reports its default after it starts, never slides the chips on its left), More and context give up their names earlier: in a new conversation at the full composer width More and context fold to their marks, and in a conversation at 560px context folds with More and the agent goes to its bare mark. That is accepted rather than giving the place back first. *(Revised for conversations on 2026-12-09: see "A running conversation's agent chip keeps its name".)* Giving it back under pressure would bring the movement back at exactly the widths where pointers are closest together, while a folded More or context keeps its mark, its hover and its accessible name and loses only a word. A new conversation still gives the place up before the agent's name folds, because there the agent is the choice being made. The model's picker is drawn at the end of the place, beside Send, so its words do not move when the place is given up or taken back. `e2e/ui-system/composer-slot-record.json` records these folds.

## A phone hears that Use apps changed; it allows once or for the session, never lastingly — 2026-12-08

The round-four blind test found the phone's Use apps page still saying "Not allowed for this phone yet" after the
person had allowed it at the desk, and the phone's approval card offering less than the desk's. The page only
re-read on a 3/10/30-second watch, because a phone without the `screen` tier hears nothing on the `screen` topic, and
the watch stopped early when the desk also reported a missing system grant. The desk now publishes a bare `{v: 1}` on
a read-tier `screenState` topic when what decides a phone's Use apps moves: the desk's switch, a system grant, the
lock or the macOS check (as the window's `screen/changed` reports them), or a phone's own `screen` tier. A session or
window change alone publishes nothing. The topic carries no state, so it tells a phone nothing a `screen/state` read
would not; the read itself stays tier-checked. The watch stays as the fallback and never treats "not allowed" as final.

On approvals, Codex's options carried no grant type, so even the session choice never reached the phone, and the
desk's "Cancel turn" read as "Deny". The Codex adapter now types its session choices (`session-tool`), and the phone
thread sends the desk's words for a refusal that ends the turn (`denyLabel`).

A phone never offers a lasting allow, and `workspace/approval/decide` takes only `once` and `session`. We built one
and took it out before it shipped. Codex's lasting choice ("Always allow commands like this") saves an exec-policy
prefix that Codex chooses, which can be wider than the command shown (`["node"]` for one `node` script), into its
global rules, so it outlives the session and reaches every project. The phone cannot show that prefix, so a person
would grant something they cannot read. The session choice is enough for a phone; anything lasting is decided at the
desk, which shows the agent's own card. Codex's lasting options stay untyped, so the desk's Approvals card reads them
exactly as before.

A command still waiting on its approval is no longer drawn as a step that ran (a stdin approval, which types into a
command already running, keeps its step), and a declined one reads "Declined to run …" without a failure mark.

**The rule:** a phone may allow once or for the session, never lastingly; and a phone that is not allowed something
still hears that it changed, never what it is.

## The desktop chooses a folder in the system dialog only; a refused choice is said, not re-asked — 2026-12-08

A blind usability sitting found two folder dialogs: the system one, then the in-app listing at the home folder. The
in-app picker was the fallback for *any* failure of `workspace/pick`, so a folder chosen in the system dialog that then
would not open was answered with a second, different dialog as if nothing had been chosen; and ⌘O, File › Open Folder
and the palette's `/workspace` opened the in-app picker directly on the desktop. Every entry now goes through one
`chooseFolderWith`: the system dialog on the desktop, the in-app picker only in the browser build or when the host says
it has no system dialog, and a refusal of the chosen folder shown as an error. The in-app picker opens beside the
latest project (its parent folder), at the home folder only on a desk with none, and filters its listing as it is typed.
The Starts in panel no longer repeats **Open folder…** beside **Not chosen**: the composer's folder chip and the empty
page already ask. Rejected: dropping the in-app picker (the browser build has nothing else).

Escape still leaves Settings, as it leaves the other former window destinations (`App.tsx`), after any open menu or
dialog has taken it. The sitting's "Escape left Settings while a dropdown was open" was the rig: Text size is a native
select, whose macOS menu is drawn by the system, so a page screenshot never shows it and a key sent through the debugger
bypasses it. A person's Escape closes that menu first.

## A conversation in a project carries its linked repositories, and the host takes back only what it gave — 2026-12-08

An agent that takes extra folders (`capabilities.workspaceRoots`) is told, after
its own folder, the caller's and then the repositories its project links outside
it; one that does not is told nothing. The host judges which of the folders the
agent reports it gave (`projectRoots`).

Two kinds of agent take them, and they differ in what an open that names no
folders does. One that keeps what it was given (a Codex thread) goes on holding
it. One that holds only the folders it is told
(`capabilities.workspaceRootsOnlyTold`, which the ACP adapter says of any agent
that takes a list, the Cursor bridge among them) does not, and ACP says so of
`session/load` and `session/resume`, and of `session/fork` in the same words:
"When omitted or empty, no additional roots are activated. When non-empty, this
is the complete resulting additional-root list for the loaded session."

So for such an agent the rule is one sentence: **the host states the complete
list at every open, and a list is never left out.** A read of a conversation,
which loads it where there is no other way to read one, the resume that follows,
and a branch, with the load of the conversation it is made from, each carry the
complete list, `[]` where the conversation holds nothing beyond its working
folder. Leaving a conversation as it is is not something such an agent can be
asked, so the host does not try: it says what the conversation holds, every
time. The adapter sends what the host states and, for an agent that declared
`sessionCapabilities.additionalDirectories`, `[]` where it states none, never an
omitted field; an agent that did not declare it is sent nothing.

What the list is:

- **An ordinary conversation, and one that is restricted for a reason that says
  nothing of its folders** (started under a route, as an ephemeral run, with a
  ceiling, attachments, runtime servers or an environment): the links its project
  has now, read as a creation reads them, with the folders it holds that a person
  kept (not one the host remembers giving, and not one the project still links).
  A repository unlinked since is taken back by leaving it out, and one linked
  since is given. Such a conversation was given its project's links when it was
  created, as any is, so the project is the one to say them again: it is
  restricted so that another agent is not handed what carries the option, and
  that says nothing of whose its folders are.
- **A Seat, or a conversation of a Team, and one a caller asked folders for:**
  what the host knows it holds, which is what its agent was last told, as its
  handle reports it. A caller asks for folders by naming some beyond what the
  project links, when it starts a conversation, reopens one or branches one;
  naming the working folder alone, or exactly the project's links, asks for
  nothing, so the project's links go on being the project's to give and to take
  back. The project says nothing of what a caller or a Team chose, so the host
  gives such a conversation nothing and takes nothing from it. A branch of one a
  caller asked folders for is one too, since it holds what its source held; a
  branch of a conversation that is restricted for another reason is restricted
  as it is, and is not.
- **Folders a caller names** when it reopens or branches a conversation are the
  list, as they came, and nothing is added to them.
- **A branch** is told its own list, as a new conversation is, and the load of
  its source, where the source is not open, the source's: they are not the same
  when the branch is made in another folder.
- **What cannot be read:** where the project's links have not been read to the
  end, because a volume does not answer in time, what could be read is told with
  everything the conversation held, so that nothing is taken for what the disk
  would not say. The conversation still opens.

A window opens a conversation by reading it and then resuming it. The read loads
it with the list, so the agent holds the folders from that first load. The
resume that would state the same list, in any order, takes the read's handle
over, so that opening a conversation is one load. A resume that would state
another, a repository linked or unlinked between the two, lets the handle go
while it is idle and loads the conversation again with the list it names, which
replaces the read's. A second window open reads and states again, and is one
load as well. A conversation the host holds open is not loaded again to be
branched.

The handle an agent's open answers with reports what the agent was last sent,
and nothing it was not: the working folder, then each of the others once. So the
settings a window reads, the check that decides whether another agent can take
the conversation over, and the check on the first message of a conversation
another agent took over, which holds the agent to the folders the switch showed
to be the project's, say only folders the agent holds. Which of them the host
gave stays its judgement of exactly those folders (`projectRoots`), and a folder
the handle names is not the project's until that judgement says so.

What the host cannot tell is bounded by one rule, **fewer folders, never more.**
It saves nothing of what an agent was told except whether a caller asked for
folders, which is a mark of its own and not the restricted one: a conversation is
restricted for a route, a ceiling, attachments, runtime servers, an environment
and an ephemeral run as well, and none of them says whose its folders are. So
after a host restart:

- an ordinary conversation, and one restricted for one of those other reasons, is
  told what its project links, which is what it was given. A folder a person kept
  beyond that is not told, since nothing holds it now: a narrowing the person
  undoes by adding the folder again;
- a Seat's, a Team's or a conversation a caller asked folders for is told its
  working folder alone. The host has no word of what it held, and the project's
  links are not its to give. It holds the folder alone until it is given others;
- where the project cannot be read to the end, only what could be read of it is
  told, since nothing is known of what the conversation held to add to it. Where
  the mark itself cannot be read, no list is stated, which such an agent reads as
  none: fewer folders, never more.

A conversation saved before the mark existed (an index older than schema 15)
carries a restriction that cannot say why it was written, so each one is read as
one a caller asked folders for (the fail-closed reading), because the other would
give it the project's links on the strength of a guess. So an old route
conversation is treated as caller-asked: whichever kind of agent holds it, it is
given no links until a caller names its folders again, and a person who wants it
to follow its project starts a new conversation, which is marked for what it is.
An agent that holds only what it is told is told its working folder alone, as it
was then; one that keeps what it was given is left as it is when it is opened
again.

A repository that holds the project's own folder, a home folder of dotfiles or a
monorepo the project is one folder of, is refused when the link is saved. It lies
outside the working folder, so an agent would be given all of it as a folder of
its own, which is far more than the repository beside the project that linking
one means. Reading repeats the refusal: a link already saved, as a backup or a
version from before the refusal can carry, to a repository that holds the
project's own folder is left out of what the agent is told, as a link that no
longer leads to the repository that was linked is. It is the project's folder,
resolved to where it really is, that the link is compared with, as when it is
saved, and not the conversation's: a conversation working inside a linked
repository (`web/src`, say, of a project that links `web`) is still given that
repository, which holds its working folder and is not the project.

An agent that keeps what it was given is handled as it was. A read of a
conversation names no folders, since a thread is read without being opened. A
reopen or a branch states the links as they stand now with the folders the agent
holds that the host did not give; a list it is not sent leaves what it holds,
which is what such an agent does with none, so where the host has nothing to
state the agent is left as it is. A Seat's, a Team's and a conversation a caller
asked folders for is reopened with nothing given and nothing taken, and a branch
of one a caller asked folders for is told the links alone where there are any.
One restricted for another reason (a route, a ceiling, attachments, runtime
servers, an environment, an ephemeral run) says nothing of its folders and is
ordinary here, as it is for an agent that holds only what it is told: it was
given its project's links when it was created, so one linked since is given to it
and one unlinked since is taken back, and a folder a person added stays, since
the host takes back only what it gave.

Where the project links none now, such an agent would keep every repository ever
given it, so it is told what it holds less what the host gave: a link saved
under any project whose links were ever decided, open or closed, or a folder
the host remembers giving this conversation (`rootsGiven`), by spelling, then
by where it leads. A folder the disk will not place, or one not spelled
absolutely, stays; nothing is sent unless something is taken away. A link that
does not answer in time is left out of what the agent is told, and nothing is
taken back for it.

What it cannot tell, for such an agent:

- **After a restart** it knows neither what the agent holds nor what it gave.
  With links, the first reopen states the derivation alone, so an agent that
  replaces its folders drops the ones the person added (a narrowing). With none,
  it takes nothing from a thread: from the second reopen a saved link goes, and
  a repository unlinked before the restart, saved nowhere, stays. That is the
  limit for an agent that may hold folders the person added through its own
  settings, which the host cannot tell from the ones it gave (Codex), and it is
  unchanged.
- **A folder it gave, added back by hand,** goes at the next reopen, and **one
  unlinked before its first judgement** stays. **What the agent holds** is what
  it last said to the host.

The Cursor bridge follows the same sentence. A load or resume that names folders
runs the CLI with one `--add-dir` for each, and one that names none runs it with
none, however the chat was opened before. It keeps nothing of an earlier open: a
list the index once held for a chat is not read.

Three things from the first version of this rule are gone, because each rested on
an agent holding what it was told across a load that names none, which ACP says
it does not: the rule that a missing list leaves an ACP agent as it is, the
host's memory of the list it last stated, which stated nothing when the list was
the same, and the bridge's fallback to the folders a chat was last opened with.
Opening a conversation is one load because the read states what the resume
will, and not because the resume states nothing.

Rule: for an agent that holds only the folders it is told, the host states the
complete list at every read, reopen and branch, `[]` for none, and never relies
on the agent keeping what it held. For an agent that keeps what it was given, a
list it is not sent leaves what it holds. The host takes back only a folder that
is a saved link or one it remembers giving; any other folder is the person's,
and what it cannot tell it does not give: fewer folders, never more.

## The sidebar's rows hold still under the pointer — 2026-12-09

The sidebar lists conversations and projects newest first, so a conversation that starts or moves pushes the rows below
it down. In round 17 a tester reached for a row while another session started, and the click opened the one that slid
into its place. While the pointer is over the list, its rows and projects keep the places they had when it arrived; a
new row waits at the end of its list, and the usual order returns when the pointer leaves (`lib/held-order.ts`).
Only passive re-sorts are held — an agent's activity, a session arriving from elsewhere. Anything the person does lets
the real order through at once: a click in the list (open, create, pin, rename, delete), a drag starting, a key in the
list, focus leaving it, the window losing focus, and the open conversation or the pins changing by any route. A session
the person just made or chose is never parked at the end, and a keyboard user always sees the real order.
Rejected: inserting new rows at the bottom always (the newest-first order is what the list is for), and holding only
the hovered row (every row below an insertion still moves).

## A phone can only make a running session more careful — 2026-12-09

A phone used to start a session on a chosen permission level and then had no
way to change it; the person walked to the desk to make a running session ask
before an edit. `workspace/session/option` lets a Run phone set one control of
the composer's Permissions slot, through the desk's own `session/options/set`,
and only toward more careful. A first version refused only choices marked
`risk`, and review found that was not enough: a runtime's levels were not all
marked (Claude Code's Bypass reached the phone unflagged once its mode moved
to the Permissions slot), and an unmarked level can still be wider than the
current one (Accept edits from Manual, Workspace from Read only). So the
adapter, which knows what its values mean, ranks them most careful first in
`SelectOption.carefulOrder`, and a phone may pick only the current value or
one ranked before it, still never one with `risk`, a disabled one or one
behind a confirmation (the phone cannot show its words). A value the adapter
does not rank (a configured profile, Ask on failure, Custom, Don't ask) is
never a target, and a control on one is left alone; a control with no ranking
is never offered. Plan is refused: leaving it lets the agent act. Codex's
three controls combine, and narrowing one can widen the whole: asking for
more approvals while a reviewer agent answers them puts more to the agent, not
the person. So while any Permissions control holds an `elevated` choice, the
others are frozen and only that control may move, toward the person. Full
access and Never ask route nothing elsewhere, so they do not freeze the
others. A conversation the Lead holds is refused, because `session/options/set`
has no Lead rule of its own. The thread lists only the pickable values, so the
phone never offers what the desk would refuse. Claude Code's Bypass is now
marked `high` and Auto `elevated` on the desk too, so the composer colours
them and the desk's own rules for risky choices apply.
Round 20 found that leaving out a control with nothing left to move to hid
its state: once the phone set Codex approvals to Ask for everything, the
control vanished and the phone could no longer show it was on. A qualifying
control at its most careful value is now listed with its current value as
its only choice, and so is a control frozen by another, for display; the
unranked, disabled, confirming and planning ones stay out. Setting the
current value is a no-op that never reaches the desk, so this offers nothing
new.
Rule: a phone method that changes what an agent may do moves it only toward the
start of the adapter's `carefulOrder`, refuses any choice with `risk`, and
reaches the same host method the window uses.

## A permission level says under its name what it lets through — 2026-12-09

Menus keep a choice's description on hover (rule 9), and the Permissions
menu did too. In blind test round 18 a tester read the chip "Auto" without
knowing it was the permission setting, and the menu's names (Auto, Accept
edits, Bypass permissions) without knowing what each lets the agent do
unasked. That is a consequence the label cannot carry, which is what earns a
visible line, so an ungrouped `_permissions` choice now shows its runtime's
description under its name, and keeps it as the hover too. A named profile
(a grouped choice) is the person's own and keeps its words on hover. The
chip's accessible name and hover open on "Permissions:". The words stay the
adapter's: the Claude bridge replaces its upstream lines that say who
decides ("Accepts all permissions") with what then happens
(`PERMISSION_MODE_LINES`), and every other runtime's lines pass through.

Round 20 found the other half: the adapter's note about Manual printed under
Act and Plan too, because the split copied it to both controls, so a tester
looking for Manual opened Collaboration mode first. The split now leaves the
note with Permissions, Act and Plan each say on hover what they mean, and the
mode chip's name and hover open on "Collaboration mode:" the way the
permission chip's open on "Permissions:". No visible words were added; the
chips keep their one-word values. *(Reversed for the permission chip on
2026-12-09: see "The permission chip says Permissions while the row has
room".)*

## A phone's Use apps switch turns the computer's switch on, for that phone only — 2026-12-09

Reverses the two-act flow from blind test round 10, which was recorded only in
the code (`USE_APPS_NEEDS_SWITCH`): each phone's **Use apps** switch was held
until **Use this computer's apps from a phone** was on, and a quiet line said
"Next: turn on … above, then choose which phone". Testers kept reaching for the
phone's own switch first and finding it dead, round after round through round
19, so the line was not doing its job.

Now a phone's switch works while the computer's is off, and turning it on is
one act that turns the computer's switch on and allows that phone. Consent
stays phone by phone because the act names the phone. The other direction is
unchanged: turning the computer's switch on never allows a phone.

A phone's allowance (its `screen` tier) outlives the computer's switch going
off. Without care, allowing phone B would bring back phone A, allowed before
the switch went off, with nothing said. So the act allows only the phone it
names. The other phones' allowances are cleared first, then the switch goes on,
then the named phone is allowed. While another phone still holds an allowance,
the note says **for that phone only**. A failure partway through therefore
always leaves a narrower grant than the one asked for, never a wider one.

**The rule:** an act that turns on this computer's apps for a phone allows
exactly the phone it names.

## Enable Mobile is the one way on, and shows the code when no phone is paired — 2026-12-09

Reverses the round 16 choice, recorded only in the code and in
`docs/interface.md`, that kept an **Add a phone** section on Settings › Mobile
while Mobile was off, holding a **Turn on Mobile and show code** button. That
section answered a real finding (the phone's steps named a code the page did
not show with Mobile off), but it sat under **Enable Mobile**, which turned
Mobile on too. A round 21 tester read the two as duplicates and could not tell
which to use.

The switch carries the action, because the repository rule is that Settings ›
Mobile always offers its own enablement switch, and because `docs/data-boundaries.md`
names that switch as what opens the LAN listener. Turned on from the page with
no phone paired yet, it asks for the pairing code at once, so "turn Mobile on
and show the code" is still one act. With a phone already paired it asks for
nothing: turning Mobile on is then for that phone's return, and a code nobody
needs is not made. An ask that was waiting when Mobile went off is dropped, as
before. Rejected: replacing the switch with the button while Mobile is off,
which would have left the off state without the switch the rule requires and
taken focus away from it after a repair.

**The rule:** one control turns a desk feature on; a page whose way on leads
somewhere says so in that control's own line.

## Committed worktree work is a status line, not a question — 2026-12-09

*Blind UX round 22.* A tester asked an agent for a one-line edit; the agent committed in its worktree, the turn ended, and a card asked **Merge 1 commit into main?** with **Merge into main** and **Not now**. They read it as a prompt nobody had raised. Every other merge-back state answers something the person or a merge started (a conflict, uncommitted work handed to the agent, a merge just made); committed work waiting is the one the desk raises on its own.

- **Said as a fact, with the step on it.** The `ready` state draws as a `ComposerNotice`: "1 commit is not in main yet.", the merge icon in the tile, **Merge into main** as the action, **Bring main in first** beside it when main has moved, and the × in place of **Not now** (the same dismissal, held until new work). The other states keep `DecisionNotice`.
- **Still where the work is.** It stays over the composer of the conversation that made the commit rather than moving to the git control or the side panel, which the 2026-11-22 choice of the conversation carrying it already settled.
- **Rejected:** showing nothing until the person opens a git surface — the work would sit unmerged with nothing to say so, which is what #2342 fixed.

## The permission chip says Permissions while the row has room — 2026-12-09

*Blind UX round 22.* Round 18 put "Permissions:" in the chip's hover and accessible name and left the visible chip at its value. A round-22 tester still had to try the neighbouring **Act** chip first, and scored finding the permission setting 3 of 5 because the shield chip read only **Auto**. A hover does not help someone who does not yet know which chip to hover.

- **A kind word, quieter than the value.** The chip reads **Permissions** in the muted ink, then its value in the row ink: "Permissions Auto". The accessible name already said this, so the word is `aria-hidden` and the name is unchanged.
- **Through the fold system, not beside it.** The word is a `fitted` stage of the permissions track, measured as the model's kept place is: the stepper records the chip's width without the word and, once fitted, keeps the whole width as last read, so the row does not flicker across the threshold.
- **Its place in the order.** In a conversation More's word goes first and the kind word next, ahead of the agent's name; a folded More keeps its mark, hover and name, which the 2026-12-09 fold entry already counted as losing only a word. In a new conversation More and context fold first, as before, and then the kind word, so the agent's name — the choice being made there — is untouched. *(Revised for new conversations on 2026-12-09: see "A new conversation names its permission level at the default window".)* `composer-slot-record.json` records the one change: at the full composer width a conversation's More now folds to its mark when the kind word would not otherwise fit.
- **Only Permissions.** The collaboration chip keeps its one word; nobody has yet failed to find it.

## A new conversation names its permission level at the default window — 2026-12-09

*Blind UX round 23.* On a 1280px window with the side panel open — the window a new desk opens to — a new conversation's permission chip was its shield and a chevron, with neither the kind word nor the value, while the row kept an empty stretch beside the mode. The round-22 order folded the kind word third in a new conversation, so it was never drawn there, even at the full column; and the row also kept a fixed place beside the agent's short name and the model's for longer ones, so with Codex's **Workspace write** the value went too. Measured on the fake-agent rig: the stepper was right about the room, and the order was what spent it.

- **Spare room goes before words.** In a new conversation the agent's track now has a `fitted` stage like the model's: it gives up the place it keeps for a longer name and takes its own width. Both fitted stages come after the mode's word and before the permission kind word.
- **The order in a new conversation.** More and context fold and tighten, then the mode's word and chevron (its mark, hover and name stay), then the model's and the agent's spare room, then the permission kind word, then the permission value and the agent's name, then their chevrons, and the model's words and chevron last. At 1280 a short level reads "Permissions Auto"; a long one such as Codex's "Workspace write" keeps its value, since the word and the value together would cost the folder or the model its name; the agent keeps its name in both.
- **The mode gives up its word only when that buys the kind word.** When folding the mode's word would not make room for the kind word, the row folds in the same order with the mode's stages after the kind word, so the mode keeps "Default" rather than losing it for nothing (the 736px draft frame).
- **A label never costs a name; a value may.** While the kind word is drawn the folder counts at its whole width, so "No folder" is never cut to "N…" to make room for the word "Permissions". Once the word has gone, the folder's name yields to its floor before the permission value folds: a level is a fact, and the folder's path is on its hover (rule 9).
- **The model's spare room is measured from its controls.** The fitted model was measured with a range over its track, which saw nothing past the wrapper that has no box, so it counted some 50px short and the folder's name was squeezed past its floor to pay for it.
- **A conversation is unchanged.** Its order already put the kind word just after More's word, and it has no folder chip to make room for.
- **Recorded, not just folded.** `composer-slot-record.json` now records each track's `fitted` state as well as its folds, so a kind word that never draws fails the record; `composer-slots.spec.ts` checks the 1280px window case by name.

## A permission level picked in a conversation is the next one's — 2026-12-09

*Blind UX round 23.* A tester set Manual in one conversation and found the next new one back on the default, and nothing on the chip said where the value came from. A level picked before the first message already became the agent's default; one picked in a running conversation stayed there, and its hover said "This conversation only".

- **Deny by default: only a level no wider than the agent's own start carries.** A level carries only when its adapter vouches for it: the control ranks its values (`carefulOrder`), the level is ranked no later than the control's recommended value, and it carries no `risk`. With no recommended value only the most careful ranked level carries. A control with no ranking, or a level it leaves unranked (Codex's Ask on failure, a configured profile), carries nothing, since the data cannot tell whether it is wider. So Claude Code's Accept edits, Auto and Bypass, Codex's Never ask, Full access and its reviewer agents (`auto_review`, `guardian_subagent`) all stay in the conversation they were picked for; Ask for everything, Read only, Agent decides, Workspace write and Manual carry. Picking a level that does not carry clears what was kept, so the next conversation starts on the agent's default rather than an older pick. `lib/carried-levels.ts`.
- **Per agent and per project.** A level is kept for the conversation's project, the way Approvals is (`approvalsProjectOf`: a worktree counts as its project, a chat with no project keeps nothing), and only for the agent it was picked on. Choosing Read only in one repository says nothing about another. It is never written as the agent's default; a default saved in Settings › New conversations names the control outright and wins. Kept in the app's state (`carriedLevels`).
- **The new chat says so.** When a new chat starts on a kept level, the permission menu opens on "From your last chat in this project." as a note over its rows, and the chip's hover says the same. It is a fact that varies, so it is shown, but as one note for the group rather than a line under a row (rule 9).
- **Not the model's path.** The model a conversation picks still becomes the agent's saved pick (round 15). A level does not take that path: a saved pick applies in every project and would carry an elevated level everywhere.
- **Seats keep theirs.** A Team's or an Agent's seat runs what its seating chose; its picks are not kept.

## The independence question asks what it decides — 2026-12-09

*Blind UX round 23.* "Is Claude’s model made by a different company than Codex’s?" read as a quiz about two products, not a choice the person was making, and the tester called it jargon. The question now opens on what the answer decides — "Should the agent that reviews be a different kind from the agent that writes? A second opinion catches more…" — and names both agents where the person answers ("If Claude and Codex use different companies’ models, say so"). The logic and the confirmed note are unchanged, and every name still comes from the runtime's presentation (rule 8).

- **Steps named as the cards name them.** In a flow whose reviewer sends work back to its first step (Write and review), the cards read **Writes** and **Reviews**, so a question about "the fixer step" named a step no card showed. There the host says "the agent that writes" and "the agent that reviews" (`stepNamesOf`, which reads the rule the cards read); any other flow keeps its step ids, as its cards do.
- **The answers use the question's word.** The buttons read **Yes, a different kind** and **No, the same kind**, not "company", which the question had stopped opening on.
- **Three sentences, not four (round 24).** The tester still read the question as a wall, and "can run another company’s model, which can’t be read here" as internal text. Why it matters and why it is asked are now one sentence: "A second opinion from the same company’s model catches less, and this app can’t see whose model Claude uses."

"Completion and dry run" folds what it holds behind one click, so its explanation is the button's `title`, not a second line (rule 9).

## Remove says what it does under its label — 2026-12-09

*Blind UX round 23.* Archive, Remove from HarnessDesk and Delete everywhere read alike, and Remove's consequence was only on hover. Remove now carries an earned hint, "Leaves the sidebar; <agent> keeps its own copy" (the agent's name from its presentation), the consequence that tells it apart from the other two (rule 9). Remove takes the row out and drops the desk's own copy after Undo, leaving the agent's files alone ("Remove forgets the desk's copy", above), so the hint promises nothing about the desk's history. Where the desk holds the only copy the hint still says so. The red Delete everywhere was already last, behind its own divider; a test now holds that.

## A running conversation's agent chip keeps its name — 2026-12-09

*Blind UX round 25, G2 scored 3.* In a running conversation at 1280px with the side panel open, the agent chip had folded to its coloured mark, and the tester took the permission chip for the way to another agent. The chip is that way, so its name is now one of the last words to go: in a conversation the agent first gives up the spare room it keeps for a longer name (a `fitted` stage, as in a new conversation), then the mode its word, and the agent's name only after the permission level has gone to its shield. The mode keeps its mark and its value on hover, which is what a folded chip has always kept. Rejected: leaving the order and adding the agent's name to the hover (the tester never hovered it, because nothing said it was a choice).

The menu's three ways onto another agent also read alike ("Start an empty chat with" against "Continue in a new chat with"). They now sit under one group title, **Switch agent**, the words the tester searched for, and are named as opposites: **Start fresh with**, **Switch this chat to**, **Bring this chat’s work to**. Each keeps its full sentence on hover and no row gains a second line (rule 9). Rejected: one flat row per agent per choice ("Claude — new chat"), which triples the rows for every added agent.

## Lookalike characters are marked in a diff — 2026-12-09

*Blind UX rounds 21 to 25, G4/G5.* Five rounds reported that after a line note asking for a hyphen in place of an em dash, the Changes pane still showed the em dash. Round 25 settled it with evidence: the session's worktree file held U+002D, and the pane's diff was current (it already carried the next turn's added line), so the pane was neither stale nor diffing the wrong base. A code face draws an em dash and a hyphen in one cell each, and the diff compares with the branch's base, which never had a dash, so the revision itself is never a changed pair. Earlier rounds' tests for uncommitted, committed and amended edits re-reading the pane stand.

A diff now outlines each character that passes for a plain one (the hyphen and dash family, the minus sign, the non-breaking spaces) where it is drawn, and its hover names it ("Em dash (U+2014), not a hyphen"). The outline takes no width, so no column moves. Curly quotes are not marked: prose is full of them, and marking every one would mark nothing. For the same reason only added and removed lines are marked: a context line the change did not touch keeps its em dashes plain. Rejected: diffing the pane against the file as it was before the agent's last turn (a second base the rest of the pane does not have), and a different code face (every monospaced face draws both one cell wide).

## Siblings named alike are numbered in the sidebar — 2026-12-09

*Blind UX round 25, G9.* Two conversations started side by side were both named "Sleep 20 seconds test" by their agent. Within one project's rows, a later conversation whose label repeats an earlier one's is drawn with " (2)", " (3)" in the order they started; the first keeps its name. Only the sidebar's drawing changes: the agent's own title, the index and rename are untouched (rule 3), so renaming one makes the number go.

## An answered phone ask follows the turn it was asked in — 2026-12-09

*Blind test round 26.* `buildThread` put every request the phone had answered after the whole conversation, with no time, so a phone that first saw them already decided drew them out of order.

- **Each answered ask goes after its own turn.** The host remembers the turn the agent named with the decision (`DecidedAsk.turnId`); with none, the ask goes after the last shown turn that had started when it was asked. Within a turn, asks keep the order they were asked in. An ask with no turn shown (it belongs to a turn older than the phone is sent) stays after the conversation, as before; a waiting ask is always last.
- **The approval row carries `requestedAt` and `decidedAt`** (epoch ms). Both are optional and additive: an older phone skips a field it does not know, and a desk that recorded no time leaves it out.

Rejected: placing an answered ask at the item that waited on it (the turn's step list is already folded into its work row, so the row is the turn's, not the item's).

## The phone's pointer is the desk's real pointer — 2026-12-09

*Owner's report from real use, and a rig sitting.* On the phone the window's picture came through, but tapping did nothing. The helper posted the phone's input to the streamed app's process (`postToPid`). On the rig, with the app raised and in front, both grants held and every event reaching the helper mapped onto the right frame, that route delivered **no pointer event to any app tried** — TextEdit, Calculator, Clock, Chrome: click, double click, right click, press-and-drag and scroll were all lost, while keys and text arrived. The same events posted where the hardware's own enter worked in all four. So the cause was the posting route, not the mapping, a grant, or the wire.

- **Pointer, click and scroll go in as system input.** The pointer is moved to the point and the event is posted at the HID event tap, the owner's "real pointer" choice. Every app honours it because it is what a mouse does. The cost is that the desk's own pointer moves while a phone holds the session; the indicator on every display already says who is using the computer, and the pointer now shows in the picture so the person can see where it is.
- **Nothing is clicked through.** A real click lands on whatever is in front, so each point is checked first (`ScreenCover`): the first window on screen that holds the point must be the streamed app's. Another app's ordinary window is raised over once; anything else refuses the call with `covered`, a new code only `screen/input` answers, and the phone says so in a line. The pointer's own window and the desk app's click-through indicator are looked through. Rejected: clicking and then checking what took it (too late), and asking Accessibility for the app at every point (a call into the app per event; it is asked only when a floating window is in the way).
- **Keys and text stay on the app's process.** The sitting showed they arrive that way, and the system route would be worse: an Esc posted there trips the desk's own Esc-to-stop (seen on the rig: the session ended as "Stopped at the computer"), and ⌘Tab, ⌘Space and every other global shortcut would be the phone's, which would let it leave the streamed app and type into anything, never-allowed apps included. Per-process keys cannot reach another app by construction.
- **Clicks are counted once.** The phone sends a click of one, then a click of two for a double tap; replayed whole at the system's input that is three presses, which the system reads as a triple click. The helper adds only the presses not yet made and numbers them as the system numbers a mouse's (`PointerDriver`), so an older phone gets the same fix.
- **A held button is always let go.** `stop`, Esc, a refusal, the end of input and a signal release it in the helper; a helper that died is followed by a `release` on a helper of its own, because a press held at the system's input outlives the process that made it.
- **The text field is told, not guessed.** After the phone's input the helper reads the focused element's role and frame and sends `focus`, so the phone's keyboard comes up for a field and the picture moves to keep it in view. Only the phone's input is followed (no polling), and only a flag, whether it hides text, and a frame are sent.
- **60 frames a second on the local network.** Measured on the rig from the tap's ring to the first changed picture: about 135 ms at 30 frames a second and about 90 ms at 60 for a browser page, 65 to 85 ms for a native app. Reading the lock before each input walked every running app (15 to 25 ms); input now goes by the watch's last read.
- **One app is one process.** ScreenCaptureKit names an app by its bundle, so a second running copy of the streamed app showed in the picture. Its windows are excepted by name. Input was already per-process through the cover check.

*Security review, the same day.* Five things the first cut got wrong, and what replaced them:

- **Look-through is by window number, not by owner and layer.** The cover check skipped every floating window of the desk app, on the reasoning that the indicator is one. So is an open desk menu, a popover or a tooltip, and a click "through" one of those lands on the desk app itself, the one app a phone must never drive. The shell now hands the host the indicator's window numbers (`computerIndicator.windowNumbers`, from the window's capture id), the host names them with every `input`, and the helper looks through a named window only if a desk process owns it and it floats. With no shell, nothing is looked through.
- **Nothing overturns a refusal.** A point the window list called covered was allowed if Accessibility's hit test answered with the streamed app. That oracle answers with whatever is underneath when the covering window gives it nothing, which turns a refusal into a click. It is gone; a click-through overlay of another app now blocks the phone, which is the safe way to be wrong. (The pointer's own window, which had made the oracle seem necessary, is left out of the list by its layer.) On the rig a custom-drawn overlay with no accessibility was refused before and after; the change is on principle.
- **The person at the desk wins the pointer.** The pointer was warped before each event, which holds the desk's own mouse back for a quarter of a second each time; a stream of the phone's moves would have left the person there with only Esc. Nothing is warped now, the event source's suppression interval is zero, and a pointer found away from where the phone put it pauses the phone's pointer input (`inUse`, "Someone is using the computer.") until the mouse has been still for a second and a half. The rig has no hand on a mouse: what was measured is the source's interval (0.25 s before, 0 after) and, with the pointer moved by another process, the refusal and the resumption. The pointer goes back where it was at the end unless the person moved it.
- **Moving the pointer never takes the focus.** A hover or a scroll over an app that was not in front raised it. Only a press does now (`ScreenCover.step`).
- **Only a button the session pressed is released.** The release after a dead helper posted both buttons up wherever the pointer was, which could end a drag of the person's. The host tracks the button the phone left pressed and names it; nothing held, nothing released.

Also from the review: the frame rate is 60 only for a phone known to be on the local network; the lock is read before every event rather than from a half-second-old read; the phone's keyboard comes up once for a field and stays as the person left it; a coasting scroll stops at a refusal.

Agents' own computer use (`Input.swift`) is not part of this change and still posts to the app's process. The sitting covered only the phone's path; whether an agent's clicks are dropped the same way is a separate sitting.

## Access limits survive a fork and a restore, and a loosening never carries — 2026-12-09

A conversation's access limits (the grant stored for it, and for every
conversation above it) are what stop an agent doing more than the person
allowed. Two ways of making a conversation out of another used to lose them
without a word: a fork was a new conversation with no row, and a restore brought
a conversation back with its transcript and nothing else. Both now carry them,
on one rule: **a restriction is carried, a loosening never is, and what is
carried is met with what is already there, never written over it.** The grant
model only narrows, so a carry that could loosen would be a way round it.

- **A fork** is written the limits its source resolves to, before the fork is
  handed back, as a `carried` row the person may clear, audited as a set is, and
  held on the copy's handle. Only folders that are still the real folders they
  were stored as are kept, and a list that empties is `[]`, never any. A source
  held to nothing leaves the fork with no row at all; a row that limits nothing
  is never written.
- **A source that cannot be read to its top** (a helper no conversation has yet
  been placed above) refuses the fork. The agent has made the copy by then, and
  the host has registered it, so the copy is first left at the narrowest limits
  there are, as a `carried` row, and only then closed: reopened, it opens
  closed, never as a conversation held to nothing.
- **A review in a conversation of its own** (one asked for on a side thread,
  which comes back as a new conversation) is a fork in this respect, and is
  carried the same limits the same way: written, as a `carried` row the person
  may clear and audited as a set is, as soon as the agent hands the new
  conversation back; held on its own handle and read back before it is handed on.
  A source that cannot be read to its top refuses the review before the agent is
  asked to start anything, with the fork's sentence but for the verb. One that
  turns unreadable while the agent is starting it is refused, and the
  conversation the agent made is left at the narrowest limits there are and
  closed, as a fork's copy is. A review in the conversation's own thread makes
  no conversation, and carries nothing. The agent has begun the review's first
  turn by the time the host writes the row, so a request it asks in that instant
  reads the conversation as held to nothing (listed under Not done); the control
  that holds the level is inherited from the source on the runtimes that carry
  one, and the hold sets it again.
- **A restore** brings back the limits a backup lists and the conversation each
  was recorded under. The list is the backup's own, not part of any transcript:
  a conversation whose cached body was evicted, or that was limited before it
  said anything, is no less in it. It is read as untrusted and before any
  transcript, whatever became of that transcript: unreadable limits are the
  narrowest there are, a folder is kept only if it is still the same real folder
  here (a link or a `..` is never followed), and what is kept is met with any row
  already stored, which a restore therefore never widens and leaves untouched
  where it does not narrow. Who set a limit is taken from the file only for a
  conversation this desk has not seen; one it already holds is narrowed as
  `carried`. The list is read before anything else in the backup is written, and a
  list of more than ten thousand entries or sixty-four megabytes refuses the whole
  restore, so nothing is half restored.
- **A place a restore writes** is one the host would write itself: for a
  conversation the desk does not hold and has not heard reported as another's
  helper (that report is how a Seat's helper is held to its Seat, and a place
  written first would stand in front of it), under a conversation that is read to
  a stored limit (its own, or one above it, stored here already or written by this
  restore), and never under itself. What that conversation is held to is met into
  the helper's own row as the place is written, in one transaction with it, so a
  place only adds limits and the helper keeps them were the place gone. A
  conversation that holds none, or cannot be read to its top, is no place to give,
  as it is none for a report: the helper is left unplaced, which reads as closed
  until a report of it places it. A helper is placed after its parent, so the
  order of the file does not matter.
- **Switching a conversation to another agent** is refused while limits are set
  for it or above it, or cannot be read to the top, because the new conversation
  is opened under an agent that keeps none of them. The person is told to clear
  them in Access or to start a new conversation.

What a restore says of itself: each row it writes or narrows is audited as a set
is, with the detail `restored`; one entry that cannot be written does not stop the
others, and is logged and counted in the line the restore logs when it ends, not in
the report the person is shown. A conversation that is open when its limits are
written or narrowed is held to them on the handle it has, as a person's set is, and
every window is told, at once and again once the agent has answered; one that is
not open is held when it is opened (the gate reads the stored limits at once). What it
does not do: it does not ask the person. It can bring back a limit a person had
cleared here since the backup was made; that is a narrowing, and clearing it again is
the person's to do. A backup made by a desk that did not yet carry limits has no
list, and restores none.

A place a restore writes stands first, as any place does: a helper has one parent,
the first it was recorded under, and a later report of the same helper under
another conversation does not move it. But it is held to that conversation too:
the limits of the conversation that reports a helper already placed elsewhere (the
ones it stores, or the narrowest there are when it cannot be read to its top) are
met into the helper's own row, as a `carried` row, audited as a set is. A helper is
then held to every conversation that reported it, and a place written first, by a
restore or by an earlier report, is no way round a narrower one.
It writes nothing for a helper under no place yet (the desk holds it through what
it remembers of who started it), when the conversation that reports it is the one
the helper is placed under already, when it stores no limit (what a Seat, a Flow
seat or a consult was opened with was never written down, and is not written down
for a helper now), when what it stores narrows nothing, or when the desk holds a
conversation of that id, which is its own.

## A Lead request that was not sent costs nothing, and every failure says its cause — 2026-12-10

*From real use and a scripted-provider phone test.* A desktop build could not decrypt the stored Lead key, because another build's keystore item had encrypted it. Every message failed in a third of a second. The host answered the child with a bare failure, the child could not tell "never sent" from "sent and lost", so it marked the reservation uncertain and the loop wrote the whole of it off against the goal. The person read "The request was interrupted", the phone said "couldn't send", Resume repeated it, and the desk log had no line. A provider that answered 500 every time did the same, and said nothing about it: each Resume wrote off another reservation, and the goal's spend rose from $0.14 to $0.58 labelled Cost unknown.

`providerSend` now has three stages. **Before the transport** nothing has left the machine: a key that is missing or cannot be read here, a lifecycle that changed, a cancelled send. The host answers the child by name (`LEAD_PROVIDER_NOT_SENT`), and the child settles the reservation at zero. **At the transport**, a connection the system itself says was never made (the name did not resolve, nothing answered at the address) is not sent either. Everything else there is conservative: this host's own timeout is named and stays uncertain even when it ran out before the request had gone, and an abort before the connection or a reset while nothing was sent stays uncertain too, because only the system's word that there was no connection is taken as proof. **At the provider**, an answer is read as refused before processing only when its status and the kind in the provider's own error object are a pair on a short list and it reports no usage (`leadProviderProcessing`): 400 `invalid_request_error`, 401 `authentication_error`, 403 `permission_error`, 404 `not_found_error`, 413 `request_too_large`, 429 `rate_limit_error`, 529 `overloaded_error`. Before, only 429 and 529 were, and only from the real transport. A 500, a 504, a 408 and a 409 stay uncertain whatever they carry: a long request can be run and billed upstream and still come back as a server error or a timeout with no usage, and calling that free would let a goal pass the limit the person set. A status alone proves nothing either (a gateway's page, a cut body), and a transport that says the billing is unknown is believed. The repository records only `invalid_request_error` in its fixtures; the other kinds on the list are the provider's request-validation, key and load-shedding kinds as named in review, kept to the ones the code already treated as unprocessed plus the client-validation and key kinds.

A reservation this host made and never handed to its transport is also settled at zero when its child goes away before settling, instead of being written off (`#handed`). The child's own claim is still worth nothing: a zero settlement is admitted only for a request the host reserved in this lifetime and never sent, or whose every send the host itself saw refused.

A stored key has three ways to be unusable, and they are not the same. None stored is `missing`. One written under another protection than this host's cipher is `unreadable`, which is final and is decided without asking the cipher. One the cipher throws on is `locked`: a keystore locked or allowing no interaction after sleep throws once and then works, so the failure is never remembered (only a success is), the next call asks again, and the person is told to unlock the computer and try again, never to enter the key again over a good one. A keystore that keeps refusing a key this process has never read is called unreadable only after three of the person's own tries (a send, a Resume, or a request made for them) over a minute or more; reading the window never counts, and a key this process has read once is never called unreadable. While the keystore is locked the public scan fails closed, as it always did, but says so (`lead-key-locked`) instead of that key storage is unavailable.

Each cause is its own wait and its own sentence (`LEAD_REQUEST_FAILURE_TEXT`): no model key, a key this computer cannot read, a keychain that did not release the key, a key the model service refused, a request it refused, a conversation too long, a provider error, a rate limit given up on (with the wait the service asked for), no connection, a timeout. The sentence says what the try cost: nothing, or unknown with the amount held for it counted. A cost of nothing is recorded as known, with no model turn, so the wake ledger says Cost unknown only when it is. The three key waits offer Settings › Lead in place of Resume, and a send or a Resume without a usable key is refused at once with the same reason. While a rate-limited request waits, the live line says so and for how long. The host logs one warning per failed request: the stage, a reason code and whether anything can have been spent, never the key, the body or a provider's words.

Rejected:

- **Zero for every failure.** A request that went out and came back with nothing may have been processed; calling it free would hide spend from the limit the person set.
- **Trusting a status code alone.** A 502 from something between the desk and the provider says nothing about what the provider did.
- **Retrying a provider error inside the request.** No automatic retry exists for a failed request, and none is added: each further try is the person's own Resume or message. Against a service that keeps failing with a server error, each of those tries is counted in full, because its cost is unknown, so repeated Resume is bounded only by the person and by the goal's limit. What changed is that each try now says so in its sentence and its wake reads Cost unknown, instead of spending without a word.
- **Zero for any error in the provider's own shape.** The first version of this change did that, and it reached 500 and 504. Review caught it: the shape says who answered, not whether the request ran.
- **Remembering that a key could not be read.** One thrown decrypt would have refused every send until restart and told the person to enter a key that was fine.
- **Putting the cause in the generic sentence's place only on the desktop.** The sentence is the host's (`failure.detail`), so a phone that knows none of the new reasons still shows it.
- **Refreshing the Lead's agent list while it runs.** The list is part of the standing instructions, which stay byte for byte for a goal so the provider accepts replayed reasoning. An agent added later is seen after a restart, and the wait and the instructions now say so.

**Rule:** only a request handed to the transport whose outcome is unknown may be uncertain, and a server error, a timeout, an abort and a reset always are; a failure is settled at zero only when the host never handed it over, the system said no connection was made, or the provider's status and error kind are a pair on the refused-before-processing list. Every failure waits under its own cause with what to do and is logged once by stage and code, and a key is called unreadable only on a protection mismatch or after repeated tries.

## A phone's quick allow is an allow-list — 2026-12-10

*Feature sweep of the phone, F115.* On a paired phone an agent's request to run a command can either be allowed with one tap or needs a closer look: a warning on the card, Face ID before **Allow once**, and no choice for the session. An agent that asks first sends plain reads all day, alone, joined in one line or inside a shell wrapper, and every one of them got the closer look, so the warning said nothing.

The rule (`isLowRiskCommand` in `packages/server/src/phone-thread.ts`) is an allow-list read word by word. Each program it counts as a read or a project check has a list of the options and the kinds of word it may be given. A program, an option or a word that is not listed needs the closer look, whatever it would do. A shell wrapper is read through only when its script is known exactly as written, and a path must stay in the project and away from the names and folders that usually hold credentials. When in doubt the answer is the closer look: a wrong one costs a Face ID, and the list grows by adding one narrow case with its tests.

Two limits are accepted. A link that already sits inside the project and points outside it is followed like any other path in the project, and a git read honours what the project's own git configuration sets up. Putting either in place takes a command that itself needs the closer look, so the person was asked then. Test runners and the project's scripts run the project's code by design: allowing `pnpm test` trusts the project, as opening it did.

Rejected: judging the wrapper's name, or a joined line as one unit, which sent everything to the closer look until nobody read the warning; and a list of forms to refuse, which is only as complete as the forms someone thought of.

## A message handed to the agent is running, and names its conversation — 2026-12-10

*Blind review of the phone, round 28.* A phone read **Nothing running** and **Untitled** for a conversation the desk was already working on. Both came from waiting for the agent: a conversation counted as running only from the agent's `turn/started`, and was named only once the agent had echoed the first message. Measured on a desk with a real agent, the row was Untitled and done for 0.3 s after the start and Untitled for 1.5 s more; with a slow agent start it was seconds.

A message the host has handed to the agent is work from that moment (`#sendingNow`, which already kept the queue from sending a second one). The phone's live sessions and its thread count it as running. A conversation with no title, no opening and no message yet is named by the person's first words when they are sent (`#nameByOpening` writes the index row's opening, by the rule every list names a conversation with), and the phone's thread falls back to that opening.

A running turn's fold is timed by the turn so far, by the rule a finished turn already used, and carries `running: true` (`PhoneWorkTurn`), so a phone says work is under way instead of "Worked for 8s" beside Stop.

**Rule:** what the person started is shown as started. Nothing a surface says about a conversation waits for the agent to say it back.

## A stop, a failed request and an answered card stay where they happened — 2026-12-10

*Blind review of the phone, round 28.* In the Lead's conversation **Stopped** and a failed request's line were drawn from the thread's present state, on the desk and the phone alike, so each vanished with the next message or Resume. A kept note's card was removed and a **Kept** line appended at the end, under whatever had been said since.

The journal is append-only and already has a host line (`receipt`, a `system` message both surfaces draw). Just before an admitted message or Resume moves the thread on, the window writes the line the thread stands on as a receipt (`LeadWindow#keepStanding`: the stop's reason, or the first sentence of the failure, which states the fact without the way out). It is written lazily, not when the stop happens, because while the stop is the latest thing both surfaces already draw it, with its way out; a second line then would say it twice. It is written only once nothing can still refuse the message, so a refused message writes nothing.

A receipt that answers a proposal carries the journal position the proposal was made at (`receipt.after`, kept on the message as `under`) and the proposal's id (`receipt.proposal`, sent as `answers`, so a surface that still holds the card knows the line is its answer). A declined note is recorded too (**Not kept · …**): #2176 left No without a line, on the reasoning that the card going was its own answer, but a card that vanishes is a record that changed. The projection places the line under the reply the card sat under, by the rule both surfaces place the card with, giving it that reply's revision; `under` is not sent. No surface changes: a phone already draws `system` lines in order of revision.

Not covered: a failure the Lead recovers from with no person step (a wake that retries) leaves no line.

Rejected: writing the line when the stop happens and teaching each surface to hide its live line (two surfaces, and an older phone would show both); a new message role (an older phone drops what it does not know).

## An empty credit cap is explained by the desk — 2026-12-10

*Blind review of the phone, round 28.* A phone showed **Ready** and **48% left** over **Monthly credits · 0% left**, and wrote its own sentence for why. The standing was right: a cap on spend past the plan (`beyondPlan`) stops nothing while a plan window has room (`idleCap`, #2564). What was missing was the desk saying so.

`usageLaneNote` (protocol) is the one sentence for a window whose figure alone would mislead: extra credit that is empty, in use or waiting its turn, and a model-scoped window that is used up while others work. The phone's allowance carries `window` (the name of the window that decided the standing), and each lane `deciding`, `extra` and `note`. A phone shows the note as given. `standingSaid` is the standing in one sentence that names its window (`usageStandingSaid`), and a lane's `blocks` marks a used-up window that holds the agent now (`usageLaneBlocks`): the phone no longer words a conclusion from the figures. The Dashboard's own window rows carry the same sentence on hover and name extra credit on the row.

The Lead's model goes out with a name beside its id (`LeadSettingsProjection.modelName`, read off the id's shape by `leadModelName`, never looked up), so no surface shows `claude-sonnet-5-5` to a person.

**Rule:** a reassuring word and an exhausted window never sit together without the desk's own sentence between them.

## The pairing link is shown as text — 2026-12-10

*Blind review of the phone, round 28.* The link was offered as a copy only, on the reasoning that it is long, opaque and carries the code's secret. A copy that did not reach the phone then left no way to carry the link there, and the reviewer decoded the code's picture by hand. The picture beside it already shows the same secret to anyone who can see the page, so printing the text adds nothing to what the page gives away; it is on the page only while the code is live. It is drawn as code text that one click selects whole.

Copy uses the clipboard API and, when that refuses (a window that does not hold the keyboard), the copy command on a selection, so **Copied** is said only when one of them took the text. The **A device tried to connect** notice can be closed; it stays closed until a newer attempt.

## A phone's list of apps and windows leaves file panels out — 2026-12-10

*Blind review of the phone, round 28.* Opening TextEdit from the phone showed its Open panel: the app was running with no document, and the panel was its only window. The phone got a list of the person's folders where it asked for an app. The same review could not find Calculator: the apps list read `/Applications` and `~/Applications`, and the apps macOS ships are in `/System/Applications`.

The desk never puts a file panel in front of a phone on its own account (docs/phone-screen.md, **Open and Save panels**; `screenShowsFilePanel` is the rule in one place). Opening an app asks it for an empty document, and refuses with `fileChoice` when it has no way to make one; a panel standing alone is not in the list a phone picks from. A panel the person opens during a session, from the phone's own keys, is followed like any other window of that app: they asked for it, and they need to see it to choose a file. So "never shown" is not the rule; "never shown unasked" is.

The document is asked for through the app's File menu: the menu after the Apple menu and the app's own, and in it the item whose key equivalent is ⌘N with no other modifier (`screenNewCommand`). The item is found by its place and its key, never by its name: a rule on the name's shape ("one word") told New from New Window only in languages written with spaces. One consequence is accepted: an app that puts another command on that key runs that command. Preview's is New from Clipboard, which is disabled without a picture on the clipboard (the phone is then told a file choice is waiting) and makes a document from the picture when there is one.

Reading which windows are panels asks every app with a window through Accessibility, and a phone that shows the list reads it again to follow it. The reading is bounded: an app gets a tenth of a second and the whole list four tenths, an app that does not answer is listed without the filter, and the host answers every read of the list from one helper answer for a second.

App icons travel by `screen/icons`, 64 apps a call, not inside `screen/apps`: 500 icons are several megabytes, past one frame, and a list draws a screenful at a time. The host keeps an icon by its app's bundle id and the app's modification time: a read within a minute asks the helper nothing, a later one sends the stamps held and the helper draws only the apps that changed. One phone may ask 30 times a minute.

Rejected: opening a temporary file in the app (which file type, and a file left behind); sending ⌘N as a key (it would reach whatever has the keyboard in the app, the panel included); never following a panel (a person who pressed ⌘O on the phone would be left with a picture that takes no taps and a panel they cannot see).

## A push carries how many things wait — 2026-12-10

*Blind review of the phone, round 28.* An approval waiting did not badge the phone's icon: the app counts for itself only while it runs. `PushPlaintext.waiting` is the number of Inbox items waiting on the person as the push is sent. It is optional, so an older desk sends none and an older phone ignores it. The count goes down only with the next push or when the app opens; the desk sends no push for an item that stopped waiting.

## The warning mark on a phone's approval is narrower than the one-tap rule — 2026-12-10

*Blind review of the phone, round 28.* The card's warning mark followed `highRisk`, which is true for anything the allow-list does not name: `sleep 20`, the project's own build. A mark on every such card marks nothing. `PhoneWorkTurn` approvals now carry `caution` beside `highRisk`. `highRisk` decides the one-tap rule exactly as before. `caution` (`commandNeedsCaution`) is true for a command the desk cannot read word for word, one that deletes, reaches the network, changes permissions or processes, or runs whatever it is handed, and any word naming a place outside the project or a file that usually holds a secret; and for every request that is not a plain command and needs the closer look (typed input, a write outside the project or a deletion, a change of what the agent may do). It is never true where `highRisk` is false, and a phone older than the field marks by `highRisk`.

**Rule:** the mark never loosens what may be allowed. It only says which of the cards that need the closer look are the ones to read twice.

## A phone is told whether a notification can reach it — 2026-12-10

*Blind review of the phone, round 28.* The phone's Notifications page promised to say when something waits on the person. The desk sends a notification only through the HarnessDesk account service: with the desk signed in, **Reachable from your phone** on, the phone linked by that account, and a key from the phone to seal it with (`PhonePushSender#targets`). A phone paired on the local network with no account hears what waits only while its app is open and connected; closed, nothing reaches it. That is how the link is built (the account service is the only thing that can wake a closed app), not a fault to patch here, so the desk states it: `phone/alerts/read` answers the phone that asks with `whileClosed`, the first `reason` it is false, and one sentence saying what to do (`PHONE_ALERTS_SAID`). No new transport was added.

## A yes about alerts while the app is closed needs the phone's own word — 2026-12-11

*Account-mode check of the phone link, 2026-12-11.* Signed in, Reachable on, the phone linked and holding a push key, the desk answered `phone/alerts/read` with "can notify this phone … with the app open or closed" for a phone that had never allowed notifications, so no push could reach it. The desk could not know better: the account service answers `POST /v1/push/send` with `unregistered` only after the fact, and has no read of a phone's registration. Rather than ask the service for a new read, the phone, which alone knows, says it with the ask: `notifications` (`allowed`, `denied`, `notAsked`) and `registered`. The desk checks its own facts first, then the phone's: `not-allowed`, `not-registered`, or a yes. A phone that says nothing (an older one) gets `whileClosed: true` with `unconfirmed: true` and a sentence that says only what the desk does ("sends a notification through your account, which arrives only if notifications are allowed"), never that one will arrive. The latest report is kept in memory per phone, so Settings › Mobile says the same on each phone's row.

**Rule:** the desk claims a notification will reach a closed app only when the phone itself said it allows them and registered; what the desk does not know, its sentence does not say.

## The desk checks the request itself before a notification's answer is taken — 2026-12-11

*Review of round 28.* A push's `risk` told the phone whether its notification could offer Allow once and Deny, but the desk took the answer like any tap on the card: it did not know the answer came from a notification, nor which request that notification was about. `workspace/approval/decide` now takes an optional `notice`, the id of the push the person answered on. The push sender remembers, in memory and bounded, which request each push that named one was about (runtime, session, the approval's own id), and forgets it when that request is answered or its session ends. With `notice`, the desk refuses ("Open HarnessDesk to answer this request.") unless the push was about exactly this request; an allow must also be once and the request must still read low risk by the reading the push's `risk` was sent by. A Deny needs only the match. A desk restarted since the push remembers nothing, so an old notification's answer is refused and the person answers in the app. Without `notice` nothing changes.

**Rule:** what a notification may answer is decided by the desk at the moment of the answer, not by what the push said when it was sent.

## A notification answers a reader, not a run of the project's checks — 2026-12-11

*Review of round 28.* The phone's card reads a project's own checks (`pnpm test`, `cargo build`, `pytest`, `tsc --noEmit`) as low risk, and keeps offering Allow once for them. A notification shows one line and is answered without the card, so until the owner decides otherwise a push says `risk: 'low'`, and the desk takes an allow given on a notification, only for a request that reads (`lowRiskCommandKind` is `read`; the assessed request's `runsChecks` is false). A check runs the project's own code, which one line cannot show.

## A phone's risk reading judges paths as written — 2026-12-11

*Review of round 28.* `insideProject` and `staysPut` in `packages/server/src/phone-thread.ts` judge a path lexically: a symbolic link inside the project that points outside it reads as inside. Resolving each word on disk was not added: the reading runs synchronously on every thread read and push, many times a second while a conversation moves, and a path not yet written could not be resolved anyway. What still refuses whatever a link points at is the sensitive-name list (`SENSITIVE_PATH`, `namesSecret`), the refusal of `~`, `..` and absolute paths outside the project, and the rule that an allow from a phone is once and, from a notification, only for a reader.

## Every Needs you card says what it wants and what one click does — 2026-12-12

*Tester findings, 2026-12-12.* Three Teams-page cards sat in Needs you without saying why. One card was tagged "stranded 23h", and the Teams page read "Needs your attention · Open the Team to answer"; its agent was signed out on this Mac. A second read "Run needs attention" with the Team's own title in quotes, because the summary quoted an unrouted ending's reason, which begins with the card's title. A third read "Run stopped · You stopped this Run.", which tells the person what they already know.

**Stranded claims.** "Stranded" is the host's word for a claim whose lease ran out while its holder is not a live peer. The card no longer prints it. `lib/stranded.ts` reads the cause from facts the window already holds, most specific first: the claim's seat was closed, its agent is not on this desk, the agent is signed out, out of its plan window, or unavailable, and only then the host's own fact that the conversation holding it is not open. The chip says the cause and the age ("Signed out · 23h"). The card names the agent from its presentation and says that taking it back lets the card go to another agent. Take it back becomes the card's own button rather than a menu entry. The Overview's Pending lists each such card with an **Open task** button, which opens it on the Board, instead of the bare "Review the Board". The Teams page has no peer list, so there a card counts only when the window can see a cause. An overdue lease alone may be an agent that is still thinking.

**Endings with no next step.** An unrouted ending says which card answered and with what, that no step follows, and that the person can run it again or change the card. A stall with no recorded reason says that instead of echoing anything.

**Runs the person stopped stay in Needs you.** D3 (the Teams board, above) decided that stopped work needs the person, and this keeps that decision. Stopping does not settle what becomes of the work: unfinished cards are kept, and the Team is neither wrapped nor run again. So the card now says what is left: "You stopped the Run", then run it again or wrap it when you are done, how many unfinished tasks are kept, and the person's own note when they wrote one. A stop the desk made keeps its own reason. The host is not consistent here: `endingNeedsYou` in `goals/plane.ts` counts only a desk stop, so a run the person stopped puts the Team in the board's Needs you but not in the Inbox, the bell or a push. That is still to be settled. A person who just stopped a Run does not need a push about it, so the Inbox's reading may be the right one there.

**Rule:** a Needs you card's first sentence carries the ask, because the Teams card shows only that sentence. It never offers "Open the Team to answer" when nothing asks a question.

## A conversation's access limits are HarnessDesk's, held only where read back — 2026-12-11

A person can limit a conversation to the folders it may change, in Access in the
details panel. The limit is HarnessDesk's, not the agent's: the host stores it,
decides with it, and tells an agent only what that agent can be made to keep.
The panel says which. A limit is **Held** only where the host set it on the
agent and read it back from the agent's own report of itself; where the agent
was only told, it is **Asked, not held**, with the reason. This entry records
the model, what each agent holds and the sittings that measured it, and what is
left.

### One store, one rule

- **Where limits live.** Two tables of the session database, added by migration
  16: `conversation_grants` holds the limits stored for a conversation, and
  whether a person set them or a fork carried them, and `conversation_parents`
  holds the conversation a helper was recorded under, so a restart keeps a
  helper under the limits of the conversation that started it. A Seat's own
  limits are kept in its Seat record. A limit is a level (read, edit, publish,
  merge, or any), the folders the conversation may change (or any), whether desk
  tools read only inside them, the agents it may ask (or any), and who answers,
  which is the person alone. Limits only narrow: `meet` takes the narrower of
  each, and it is the one way two are combined. A person's set and clear are
  audited (`grant/set`, `grant/cleared`), and so is a row the desk writes by
  carrying limits onto another conversation (detail `carried`): a copy's, a
  review's, a helper's, and the row each helper is left when the conversation it
  was recorded under is deleted. The session database is at version 16
  from this build, and an older build refuses it ("Session index is from a newer
  schema"), so there is no going back past this one.
- **One reader, one precedence rule.** `grants/resolve.ts` reads every limit. It
  starts from what a conversation was opened with (a consult's limits, a Seat's,
  or a Flow seat's), meets the row stored for it, and then meets what every
  conversation above it holds, to a depth of eight. A chain it cannot read to
  its top answers `pending`, and every place that enforces reads `pending` as
  closed, never as no limit. Two kinds of chain cannot be read. A chain cut short
  above a conversation the desk has no place for (a recorded parent it does not
  hold) answers `pending` in a runtime that stores any limit, live or not. A
  caller nobody has placed, such as a helper that has not yet been reported under
  the conversation that started it, answers `pending` only while a live
  conversation of its runtime holds a stored limit that narrows, or cannot be
  read to its top itself, since what started a helper is a conversation that is
  live (the final review of this phase, I3). A limit stored for a conversation
  nothing holds live, such as one that was closed, a row left for a conversation
  the desk no longer holds, or a Seat the desk kept, is no reason to wait for a
  helper of a chat with no limit, and with none live such a caller is read as
  any other is: by the row and the place it has, and by none when it has
  neither. A consult, a Seat and a Flow seat keep what they were opened with
  whatever a row says, so a row stored for one can only take more away.
- **No stored limit, no check.** A conversation with no row and none above it
  resolves to none, and nothing is done for it: its agent is told no folders, no
  setting is touched, and its approvals go where they always went. That is not
  an exception made for older conversations; it is the rule with nothing stored.
  It reaches Seats too: a Seat or a Flow seat held only to what it was opened
  with has that level's limit and no stored one, and its approvals still go to
  the rules that answered them before limits could be stored, a Goal's saved yes
  included. It reaches a helper nobody has placed as well, until a live
  conversation holds a limit: then that helper waits, as the next bullet says,
  because the conversation that started it may be the one limited. The wait is
  the cost of not knowing who started it, and it ends when the helper is
  reported, or when nothing live is limited.
- **A consult keeps `write: 'any'`.** It is held to the read level and may ask
  nobody. Its folder list stays open on purpose: a held read level already bars
  every write, and a list under a read-only sandbox could never read back as
  held, which would fail every consult's hold.
- **A set of limits and a change of folders take turns on a handle.** A set holds
  first, on the agent, and stores after, so for a while nothing is stored that a
  check could read. A `session/settings` patch that names the folders is
  therefore judged and applied inside the same turn the set is held under
  (`HostContext.grants.changeFolders`), the handle being the one the conversation
  has when the turn comes: one that waited on a handle that is gone is queued
  again on the new one. It is judged with the limits as stored when it has its
  turn, and the folders as the handle has them, so a hold never proves folders
  that a patch has moved under it, and a patch that came while the limits were
  being held is turned away once they are stored. A patch that names the folders
  the conversation already has moves none and stands; one that names others, or
  anything that cannot be compared (a patch is any JSON a caller sends), is
  turned away whole. A conversation that stores limits and has no handle is
  turned away without being opened. A Seat, which keeps the limits it was opened
  with and has no place to change them, is told so, and a conversation is told to
  change them in Access.

### Held only where read back

A runtime says how it holds a list of folders
(`RuntimeInfo.grantControls.write`) and, for a live conversation, which folders
its agent may change (`AgentSession.writeRoots()`). `holdGrant` in
`ceilings/hold.ts` sets what the control names and asks the agent. The list is
**held** only if all of these are true, and is **asked** otherwise, with the
first that fails said in words a person reads:

- the runtime declares a control. Without one the panel says "This agent is told
  its folders, and nothing reads them back.", and the host still judges every
  approval and desk tool call against the list;
- the conversation's own folder is in the list, where the control says it must
  be;
- each setting the control names reads back as it was set, and the agent
  answered within ten seconds;
- the agent says which folders it may change, does not say they wait for its
  next turn, and does not say that the helpers it starts may not keep them;
- every folder it reports, followed on the disk through every link and `..`,
  lies inside the list.

A read level a runtime holds bars every write, so a list under it is held with
the level's own words and nothing more is set. A conversation with no agent
running is asked ("This conversation has no agent running to hold them on."). By
default a limit that can only be asked is stored and shown as asked; with the
preference `unheldCeilings` set to `refuse` for `watched`, a person's set that
cannot be held is refused instead, saying why.

An adapter supplies two pieces of person-facing text for this, `how` (what holds
the list, shown under Held) and `folderOff` (what turning one folder off does
for that agent), and `folderOff` is the only one about a single folder.
Everything else the panel says comes from the host, and no string in it names an
agent. How an adapter holds a list is in `docs/extending.md`.

### What each agent holds, and what was measured

- **Codex** is told the list as the extra folders of its thread, and reads it
  back from the sandbox the thread reports. What a person reads is "Workspace
  sandbox limited to these folders; anything past it asks you". It is held only
  while the person is the reviewer of what goes past the sandbox, the approval
  policy is not never, no permission profile is active, and the sandbox is
  read-only or workspace-write with every folder it names inside the list (a
  sandbox that lets it change any folder is asked). Under a profile the list is
  only asked, because the adapter reads the sandbox only while none is active. A
  model that lists a multi-agent version may start helpers of its own, and
  nothing shows the sandbox reaches them, so on it the list is only asked too. A
  list set on a live thread reaches it with its next turn, and reads back as
  asked until a turn that carries it has ended, when the host reads it again.
  **Held on Codex means the sandbox it reports names no folder outside the list;
  it does not mean that a write outside was seen refused.**
  - A sitting on 2026-12-11 (codex-cli 0.173.0, a throwaway agent home, no
    account, no turn and no model call) started a thread with
    `runtimeWorkspaceRoots` naming its own folder and one other, once with no
    profile and once under the profile `:workspace`. Both answered with a
    workspace-write sandbox whose writable roots were the other folder alone
    (the thread's own folder is implied). So the report follows the folders a
    thread is given, under that profile as well; asking under `:workspace` is
    stricter than it needs to be, and holding a list under it is for phase B.
  - Not measured, because each needs a turn and so an account and a model call:
    the folders of a thread that is already running (`turn/start`,
    `thread/settings/updated`), whether a write outside the folders is in fact
    refused, any other profile, and any version but 0.173.0.
- **Claude Code**, through HarnessDesk's own bridge, is told the list when the
  conversation is opened and echoes it; the list is held only if the echo is the
  set it was told. What a person reads is "A guard before each tool blocks file
  edits outside these folders; commands ask you". A guard runs before each tool
  (`packages/claude-acp/src/write-roots.ts`):
  - A file edit passes only if its full path, with every link followed, lies
    inside the list. An edit that names no file, names one without its full
    path, has `..` in it, or goes by a link that leads nowhere is refused.
  - A shell command asks the person, since a command cannot be checked for the
    folders it writes to, unless it is one of a short list of commands that only
    read (`packages/claude-acp/src/shell-allowlist.ts`). The panel says commands
    ask you, never that they are held and never that each one is approved.
  - Another server's tools are refused. The desk's own tools are left to the
    desk's gate, and a tool the guard does not know asks.
  - The agent's own helpers (`Task` and `Agent`) are off under a list, because
    nothing shows the guard reaches what a helper does.
  - **A conversation under a list starts without what a cloned folder can bring
    it that the guard cannot see** (the final review of this phase). The hooks
    its settings name do not run (`disableAllHooks`: a hook that runs a command
    writes wherever it likes, and one that answers allow skips the guard); only
    the person's own settings load (`settingSources` is `user` alone, and a
    source the options had left out stays out); and only the servers the bridge
    is handed start (`strictMcpConfig`), so a project's own server, or one it
    names `harnessdesk`, does not. The bridge's callback hooks stay, the guard
    among them. The read ceiling starts the same way, and both go through
    `closeAmbientConfig`, which every way of opening a conversation under a list
    reaches through `guardWrites`, so a list that is echoed is a list the agent
    started under. The cost is the read ceiling's: the project's own settings
    and memory file (the SDK loads `CLAUDE.md` only with the `project` source)
    are not read in a conversation limited to some folders. The desk's own
    server is one the host hands the bridge, and a test on the scripted CLI
    shows it still starts under the strict setting; what a real Claude Code does
    with the flag is the SDK's own description ("only use MCP servers passed via
    the `mcpServers` option"), which the read ceiling already relies on, and no
    sitting here measured it.
  - A path guard is a path guard: a hard link inside the list to a file outside
    it, and a link swapped between the check and the write, are beyond it, and a
    skill's own shell lines are not tool calls and are not seen by it.
- A sitting on 2026-12-11 (Claude Code 2.1.334, through Agent SDK 0.3.334, an
  empty folder, a signed-in account, the model haiku) put a hook's ask to the
  agent in ten cases, and in nine of them the ask reached the person: a plain
  run; a user-level and a project-level allow of every shell command; the modes
  default, acceptEdits, bypassPermissions (where the SDK itself warned that its
  permission callback is shadowed) and dontAsk, each with the user-level allow;
  a project hook that allows; and a helper started with the Task tool. So
  "commands ask you" is measured true on that version. It ran a variant of
  `script/probe/claude-bash-ask.mjs` that read only the project's settings and
  gave the user-level allow as flag settings, so none of the owner's own
  settings were read or written. `script/probe/README.md` says how each probe is
  run and what it needs.
  - Not measured: plan mode, where the model ran no command, so the hook was
    never called, which is neither a bypass nor a result; a helper's own
    commands, since the helper row ran before the probe counted only a helper's
    calls and so counted the main thread's too (helpers are off under a list in
    any case); any version but 2.1.334 (it is to be run again on 2.1.339 and
    later); the user-level allow in a settings file of its own; and how a live
    binary describes the desk's own tool server to the guard, which the guard
    reads as named `harnessdesk` and dynamic.

### Who answers a request in a limited conversation

- **No rule approves for a narrowed conversation.** `grants/approvals.ts` judges
  an approval against the limits a person stored, and the answer is `rules`
  (today's path), `person` or `decline`. A change to a file outside the folders
  is declined at once, whoever would have said yes: it is said in the
  conversation ("Refused by this conversation's limits: …") and written to the
  audit log under the rule name Access limits. On a read-only conversation any
  change to a file is declined. Every other command, permission and file change
  goes to the person, and no `approve` rule, saved yes or Allow answers it. Deny
  rules, and the steering of git work to the git tools, still apply.
- **Allow is turned back to Ask me.** An agent on Allow answers its own requests
  before the host sees them. Storing limits on a conversation that is on Allow
  turns it back to Ask me first, and a set whose agent will not go back to
  asking is refused and stores nothing, so no one is left with limits nothing
  enforces. A conversation that stores limits and is opened on Allow, by a
  reopen, a fork or a restore, and whose agent will not go back is closed, with
  the sentence "This conversation is held to limits, and its agent would not go
  back to asking before each request, so it was closed. Clear the limits in
  Access to open it without them." An agent that answers requests itself, such
  as a read it permits, is told to stop for as long as limits narrow the
  conversation (`AgentSession.standNarrowed`), and is not turned back to what it
  was when they go: Allow is the person's to choose again. The self-answers an
  adapter makes are listed in the 2026-12-07 entry above.
- **An unplaced helper waits ten seconds, then is refused.** A helper is held to
  its own row met with every conversation above it. One the desk cannot yet
  place reads as `pending` while a live conversation of its runtime is limited
  or cannot be read to its top (the first bullet of this section says when):
  a desk tool call from it waits for its place to be reported, for as long as a
  hold waits on its agent (ten seconds, one constant for both), and is refused
  with "Refused: this helper is not yet placed under its conversation, so the
  desk cannot tell what it may do. Try again in a moment." if none is, never let
  through on a guess. An approval from it goes to the person with no rule
  applied. While no live conversation is limited, none of this applies to it.
- **Whom a conversation may ask.** The agents it may ask are what its role
  lists, narrowed by the list in its limits (`grants/delegate.ts`). `ask_agent`
  is withheld when that leaves nobody, and a tool that was withheld already
  stays withheld.
- **A tool that changes what no folder holds asks the person** (the final review
  of this phase). The desk tools' gate judges a call by the folder the desk
  runs it in. For the browser, the computer, a device (the iOS Simulator, an
  Android device) and the project's own tests that folder says nothing of what
  is changed: a conversation limited to one folder could still drive a signed-in
  page, the screen or a device, or run a command that writes anywhere, and every
  one of those was let through whenever the conversation's folder was inside the
  list. So under a list of folders each change those tools make (`browser_*`,
  `computer_*`, `ios_*`, `android_*` and `run_tests`; what they only read is not
  among them) waits for the person: "<name> wants to use the browser.", with
  Allow it once or Refuse, and an answer that does not come is a refusal. The
  folder is judged first, so a call outside the list is refused as it was and
  nobody is asked about it. It is asked for each call, and what the person said
  is never kept as a rule, as for a message that carries more than its sender
  may change. The cost is a question for each click in a browser, and the way to
  stop being asked is to clear the list in Access. A conversation with no list
  of folders is asked nothing, whatever else it is limited on, and so is one
  nothing limits. Which tools are named so is a table by the plugin that ships
  them (`BEYOND_FOLDERS` in `ceilings/tools.ts`), only for a plugin the desk
  shipped, by its own identity, and a test names every tool the desk ships
  against it. Rejected: refusing them outright, since a person may well want a
  chat limited to a folder to drive a browser, and judging them by the folder
  alone. Not covered, and recorded under Not done: a tool of an installed plugin
  and one of an attached server are still judged by the folder alone, and so are
  the reads of these tools under a read scope, which bounds nothing they see.
- **An approval's file is judged by where it lands** (the final review of this
  phase). A path in an approval was compared with the folders as the agent
  spelled it, so a link inside a folder that leads out of it, or a `..` that
  follows a link, read as inside. `judgeApproval` now asks the disk where each
  path ends up (`grants/lands-at.ts`: a link followed through the part that
  exists, and a name that is not made yet placed under the folder that is
  there), and reads the folders of the limit as places in the same way, so a
  folder named through a link is the folder it leads to. A `..` is read both
  ways, as the OS takes it after a link and as a string takes it, and a path is
  inside only when both readings are. A path that cannot be placed (a link that
  leads nowhere, or round in a circle) is outside, and goes the way a path
  outside goes. A limit that names no folders (`write: 'any'`) has nowhere a
  file can be outside of, so the disk is not asked at all. The cost is a read of
  the disk on the host's own thread, as the Access view's list of folders
  already is: a volume that stops answering holds the host until it does, which
  is not what "Confinement asks the disk off the host's thread, under a
  deadline" (above) accepts for a path an agent names. Making it wait needs an
  approval path that can wait, and `#applyPolicy` and `#push` are not one yet,
  so it is recorded under Not done.

### Forks, restores and switching

- **A fork** carries the limits of its source as a `carried` row, a restore only
  narrows, and a switch to another agent is refused while limits are set: that
  is the 2026-12-09 entry above. What the panel adds is that the person can
  clear a carried copy, and that a desk tool refused by the level a fork carries
  says how to lift it ("Clear the limits in Access to do this from this copy.").
  A fork on an agent reached over ACP is told no list, so it reads back as asked
  and is held by what the host decides itself.
- **Switching to another account of the same agent asks again.** The owner
  decided on 2026-12-10 that a conversation without limits that is moved to
  another account of its agent does not carry a choice that lets the agent act
  without asking (one with limits is not switched at all). The host's Allow goes
  back to Ask me, and any choice the agent marks as widening (a bypass or yolo
  mode, an approval policy of never, a full-access sandbox, Claude's Auto,
  Codex's automatic and guardian reviewers) is not carried. The new account
  starts the control on the first setting that widens nothing and that it
  accepts: the one the agent recommends, else the one it opens on, else its
  first ordinary choice. A control with none refuses the switch before anything
  is created, saying why and that the original chat remains active
  (`switch-permissions.ts`). Accepting edits is not marked, and it is what
  Claude recommends, so it carries and is where a reset lands. The owner
  confirmed this on 2026-12-11. Switching to a different agent still needs both
  on ordinary settings.
- **The mark is what the host reads.** Claude's `auto` is marked elevated, which
  draws the Permissions chip in the warn tone, keeps it out of a switch, and
  keeps it out of a conversation the Lead starts: the Lead's cautious start now
  drops any saved choice its runtime marks, not only a high-risk one, so a saved
  Auto and Codex's automatic and guardian reviewers are dropped too. The owner
  confirmed this on 2026-12-11. A phone's start is the same cautious start, so it
  follows; what a person picks on the phone itself, from the choices the desk
  offers a phone, which are never high risk, is their own and stands.
  `OptionChoice.risk` says so, because a mark that colours and also decides
  should not be left off a value that widens, or put on one that does not.
- **A start the Lead makes keeps what it replaces.** An account whose own
  settings open a control on a choice its runtime marks, and that recommends
  nothing else, is sent the first ordinary choice on every read of the start, so
  the account reads back on it and the start goes ahead. Judged afresh on each
  read, the replacement was dropped as soon as the control read it and no longer
  widened, and the start swung between the two until it gave up ("New-session
  choices changed while starting"), or, with no model to choose and nothing else
  to send, sent nothing and opened the chat on Bypass. The owner decided on
  2026-12-11 that a Lead start on such an account goes ahead on a mode that
  asks. An agent that offers a control no choice that does not widen is refused
  with "This agent has no ordinary permission setting to start a chat on…",
  before anything is created, and is never opened on it. A person's own start is
  not held to any of this.

### What the panel says

The Access fold sits in the details panel under the ceiling. Its one line says
what is limited and how it is held, "Access · Can change files in one folder ·
Held" or "… · Asked, not held", so a limit that is only asked is never read as
held. Opened, it shows the agent's own sentence for how it holds a list when it
does, or the reason it can only be asked, never both. Each folder is a switch,
and the adapter's `folderOff` sentence is said once, under the folders that are
on, and not at all where nothing can be switched. A Seat's limits, a consult's,
and a helper's while it waits to be placed are shown and cannot be changed
there, and a fork's, a Seat's, a helper's and a consult's say where they came
from. The limits are the host's own: it lays them over a conversation's
settings, over every re-announcement the agent makes, and a window cannot name
them when it creates, reopens or forks a conversation. A person changes them
through `session/grant/set`. A conversation nothing limits is sent no view,
since the host lays one over its settings only where a limit stands, so the fold
asks the host for it (`session/grant`), and when the host says that the
conversation may be limited it reads "Access · No extra limits" and offers the switch.
It said "No limits" until a tester read it beside a composer chip saying
"Workspace write" for the same conversation and took one for a contradiction
of the other (2026-12-15). They are two layers: the chip is the agent's own
permission setting, the sandbox it runs under, and this fold is what
HarnessDesk lays over it, which can only narrow it. So the line says "extra",
and the open fold says once that the agent's own setting still applies and
that a limit here never widens it.
It asks again whenever the limits it was shown are gone or the conversation's
settings change, and never shows what it was told before it asked again, so a
conversation whose limits a person cleared can be limited again, and one that
can no longer be limited is no longer offered. Where the host cannot say, or
says that the conversation may not be limited (a Seat that was opened with
none), there is no fold.

The folders are the host's, not the agent's. A view that may be changed carries
`folders`: the real folders the host works the conversation in, a link followed,
each once, the one it was opened in first, spelled as its stored list is. The
fold lists exactly those, so a conversation opened through a link shows one
folder, and a folder an agent names of itself, that the host never gave the
conversation, is not offered, since the host refuses a list that names one. The
stored list drops a folder inside another, so a folder inside one that is on is
shown on and cannot be turned off alone; the reason is on hover ("Included in
the folder, which is on"), not another line, and turning the outer folder off
turns every folder it includes off, each then chosen on its own. A conversation
the host has no folder for (one an agent announced that this desk did not open
in a folder) cannot be limited to folders. With no limits standing on it, its
view says it may not be changed and why ("This desk did not open this
conversation in a folder, so it has no folder to limit it to. Start a new
conversation in a project folder to limit it."), and a set that names a folder
is refused with the same words, since "outside the folders it works in" would
say there are some. Limits that already stand on it, because a fork carried
them or they were stored before, may be cleared (the final review of this
phase): its view is then editable with no folder to choose from, the fold lists
the folders the limits name, and a clear, or a list that names no folder, stands.

### Not done

What this phase leaves, by what it concerns. Each line says what stands in its
place: a limit that is only asked, a conversation that is refused, a cost that
is paid, or something a limit does not reach.

**Telling an agent, and reading it back**

- **A narrowed Seat is asked at seating.** No call in this phase seats an agent
  with limits of its own (the one that carries a Seat record's limits to its
  replacement has none to carry), so this is not reached today. When one does, a
  Codex Seat is asked unless its list equals its thread's folders, because the
  list reaches the thread only with its next turn, and a Claude Seat is opened
  without the guard, since its open carries no `grantWrite`; both read back as
  asked, which the unattended policy refuses. The list is to be carried on the
  Seat's open, and a Seat's list is not yet confined to its work folder.
- **What a Seat's own limits would do is written and not reached.** The hold of
  a Seat's own limits (`#holdSeatLimits`), the seating path in
  `methods/agents.ts` that keeps a Seat whose limits could only be asked, and
  the close of a Seat's handle that cannot be told it is narrowed
  (`#reopenSeatOn`) have no caller in this phase, and the last has no host-level
  test for that reason. A Seat's hold also marks its conversation as a set does
  ("A set leaves a mark that stays", below); a Seat is never switched, and
  nothing below a Goal's re-seat reaches it, so no test pins it. Whether a Seat
  should carry the mark is for the task that carries limits on a Goal's
  replacement Seat.
- **A limited Claude conversation does not read the project's own settings or
  memory file.** Starting it with only the person's settings and the servers the
  host hands it closes what a cloned folder can bring (hooks, servers), and the
  SDK loads a project's `CLAUDE.md` only with the `project` source, so it is not
  read there, as in a read-only conversation. Keeping the source with hooks and
  servers off has not been measured on a real Claude Code, so it is not done.
- **A guard for "may change nowhere".** A list that names no folder (a person
  switched every folder off, or limits that could not be read, which are held at
  the narrowest there are) is only asked on both agents: both need the working
  folder in the list, and the Claude bridge reads an empty list as none. What
  the host decides itself, the approvals and the desk's tools, refuses every
  write meanwhile. A guard that stops every write is later.
- **A list set on a live Claude conversation waits.** It reads back as asked
  until the conversation is next opened, because the guard is part of how the
  agent is started. The bridge closes a live conversation that an open names a
  different list for (`#replaceStaleGuard`), and does not check for a running
  turn first: today only the idle host sends a changed list, so none is cut
  short, and a caller that sent one while a turn ran would close it under the
  turn.
- **Tools the Claude guard has no name for ask.** A tool outside its read-only
  set (a tool search, and the readers of a task's or a command's output) and a
  tool of a helper it does not know are asked of the person, not refused, which
  is noisy and safe.
- **Codex's granular approval and custom profiles are not marked.** The mark
  (`OptionChoice.risk`) is on the approval choices that widen what an agent may
  do without asking (never, and the automatic and guardian reviewers). The
  granular approval, which is the agent's own per-capability rules read from its
  configuration, and a custom `[permissions]` profile carry none, so a Lead's
  cautious start and a move to another account of the agent do not treat them as
  widening. What a rule or a profile may allow has not been read in a sitting,
  so none is marked yet. The Auto mark that does exist is matched by its id for
  every agent reached over ACP, which can only over-mark, and the warning tone
  is put on the choices a new conversation is offered and not on those of one
  that is running.
- **A Codex multi-agent version of "disabled" counts as one that may start
  helpers**, so a list is never held on that model. It is to be checked against
  the real model once it is measured.
- **Telling Codex a list is not bounded by a hold's wait.** The call that tells
  it the list (`updateSettings`) is not bounded by the wait a hold has
  (`holdWaitMs`): an agent that never answers it keeps the call waiting, and
  what it reads back stays asked. A reopened conversation is told its stored
  list again without the folders being followed on the disk once more.
- **A list the app server will not take fails every turn.** A list restored into
  a Codex conversation (`runtimeWorkspaceRoots`) is sent with each turn; where
  the app server rejects it, every turn fails with that error and the list is
  not dropped. It fails closed. It should be dropped after the second failure,
  or the error should name the list.
- **A hold is only as good as the call that answers it.** A control the agent
  takes and never answers leaves what the conversation was set to as asked for
  the life of that handle, which fails closed. The queue of holds on a handle
  has no timeout of its own, and a reopen's hold can overlap another. A reading
  whose folders are not a list at all is not guarded, where one whose entries
  are not paths is read as asked.
- **Clearing limits does not put back what a hold set, and a put-back that fails
  only logs.** A hold may set a control on the agent (a sandbox, an approval
  choice). When the limits are cleared the control keeps the value the hold gave
  it until the person changes it, and a put-back of a refused set that fails is
  logged and not retried.
- **A set leaves a mark that stays.** Setting a folder list marks the
  conversation as one a caller named folders for, as opening one with extra
  folders already did, and the mark is never removed: clearing the limits does
  not make it a conversation that can be switched to another agent again. The
  mark is written after the row, so a failed write rejects a set whose row is
  already stored.
- **A switch keeps no limits.** A conversation with limits is refused a switch
  to another agent ("Switching keeps no access limits yet. Clear the limits in
  Access, or start a new conversation."), and one without is moved without any
  choice that widens what its agent may do. Carrying limits across a switch is
  phase B.
- **An asking Seat throws when its limits cannot be read.** A Seat that asks
  reads its limits to say whom it may ask. When that read fails the call throws,
  where withholding `ask_agent` alone would be the smaller answer. It fails
  closed.
- **A conversation closed because its agent cannot be held to its limits is told
  in the conversation, except where a request waits.** A restore, a permission a
  person changed and the walk that tells every open conversation what is stored
  for it close such a conversation and say so there, once for each handle; an
  open, a resume, a fork or a review that waits on the close fails with the
  reason instead. The tell that an open makes as it begins (`#narrowedAtOpen`)
  has no open authority yet to fail through, so a handle that cannot be told is
  closed there and told again by the open's own hold, which fails the open with
  the reason.
- **What was measured is one version of each agent, in a sitting with no turn.**
  "What each agent holds, and what was measured" (above) says which cases were
  measured and which were not: a Codex write outside the folders being refused,
  the folders of a thread already running, Claude Code's plan mode, a helper's
  commands, any other version, and how a live binary describes the desk's own
  tool server to the guard. The probe that measured the Claude guard differs in
  detail from the block the plan described, and both are to be run again when
  the bundled release moves.

**What reads the stored rows**

- **A conversation's folder can come from what an agent said.** A row of
  `session_folders` can be written from the folder an agent reported (a
  conversation made without a folder, the first terminal or file use), and where
  a conversation was opened (`#openedIn`) is kept in memory with the first
  answer kept. The audit and the reader of a conversation's own folder
  (`#sessionCwd`) still read the agent's. A column that says where a row came
  from would tell them apart.
- **A helper nobody has reported can still wait.** A helper of a conversation
  with no limits is not slowed or refused because another conversation is
  limited (the final review of this phase), unless a live conversation of its
  runtime is limited or cannot be read to its top: then an unreported helper
  still waits. Three cases remain. A helper of a helper nobody has reported
  stays pending wherever its runtime has stored any limit. A helper whose
  limited starter was closed before the helper was reported reads as unlimited,
  and so does one whose live starter is limited only through its own parent,
  with no row of its own and that parent closed.
  And the stale rows and places of a caller that cannot be placed are read when
  no live conversation is limited, which only narrows.
- **A helper already delegated has no edge.** A limit set on a conversation
  after it had delegated to a helper records no place for that helper under it
  (it is kept in memory until the desk restarts), and the Undo of a removal does
  not give back the folders that had been asked. Both fail closed, and both
  belong with phase B's delegation.
- **A row can outlive its conversation.** A removed conversation keeps its
  limits until it is deleted for real, and rows and places that nothing refers
  to any more (a conversation deleted while the host was down, a helper that was
  never reported) are not swept, so an old row can still make a chain cut short
  above it read as pending, which only narrows. A sweep, and a place to see the
  rows, belong with phase B.
- **Folders are compared as spelled.** Once trailing slashes are dropped, a
  folder spelled with repeated slashes inside it is a different entry from the
  same folder spelled once. The host stores real paths, so only a limit that did
  not come through it is affected, and the mismatch allows less, not more.

**What it costs**

- **Reading a caller nobody has placed walks every conversation and Seat of its
  runtime.** Whether any Seat of the runtime holds a grant (`#anySeatGrant`) is
  asked each time such a caller is read, and is linear in them.
- **A view of the limits follows each folder on the disk.** The sync the host
  sends lays the grant view over every conversation it lists, and each view
  follows each folder it offers (`realpathSync.native`), about 7 microseconds a
  call where it was measured. It is not cached, because a cache would have to
  know when a folder is replaced by a link.
- **An approval's file is placed on the host's thread.** `grants/lands-at.ts`
  asks the disk synchronously, so a volume that stops answering holds the host
  until it does. Making it wait needs an approval path that can wait, and
  `#applyPolicy` and `#push` are not one yet.

**What a limit does not reach**

- **A review's first turn starts before its limits are written.** The agent has
  begun the first turn of a review in a conversation of its own by the time the
  host writes the row, so a request it asks in that instant reads the
  conversation as held to nothing. The control that holds the level is inherited
  from the source on the runtimes that carry one, and the hold sets it again.
- **A tool of an installed plugin or an attached server is judged by folder
  alone.** The browser, the computer, a device and the project's tests ask under
  a list of folders (the final review of this phase), but a tool of a plugin
  that was installed and one of a server that was attached are judged by the
  folder they run in, and so are the reads of the desk's own tools under a read
  scope, which bounds nothing they see. A conversation held to a narrowed write
  list is not asked more often for it.
- **In a project of several repositories, a list of one repository refuses the
  desk's tools that change files.** The desk runs them at the project's own
  root, which is none of its repositories, so a conversation limited to one of
  them is refused with the words for a folder it was not given, and a list that
  names the project's root lets them run. The host test pins this as it is, not
  as it is meant to stay: running them where the conversation was opened is
  tracked separately. The advice in the refusal to add the folder in Access
  cannot help meanwhile, since Access offers the folders the conversation works
  in.
- **A message's write question and a publish question are two.** A message to a
  teammate that carries a write the sender may not make, and a publish that goes
  with it, are put to the person as separate questions where one would do.
- **A request that arrives between two choices is re-checked, not prevented.** A
  person's change of Approvals to Allow can land between the moment a set turns
  a conversation back to Ask and the moment it stores the limits. The hold reads
  the choice again before it claims anything, so the window costs a re-check.

**What a window shows**

- **A conversation with no folder is offered the clear and nothing else.** A
  conversation an agent announced that this desk did not open in a folder has no
  folder to limit it to, so a person cannot set limits on it that name one. The
  limits it already holds, carried from the conversation it was copied from or
  stored before, may be cleared whatever folders they name, since a clear names
  none: its view is editable with no folder to choose (the final review of this
  phase). Where those limits list folders, the window shows a switch for each,
  and the host answers a change that still names a folder with the no-folder
  sentence; the window does not yet turn those switches off where it is offered
  no folder.
- **A settings change closes an open Access fold on a conversation with no
  limits.** The fold asks the host again whenever the conversation's settings
  change, and shows nothing until it answers. Seeding it from the reply of a set
  instead is later.
- **A policy that refuses limits that cannot be held also blocks choosing a
  folder inside another alone** (`unheldCeilings` set to `refuse`).

**How it is tested**

- **Some tests wait on the clock.** The settle of the approvals tests (40 ms)
  and of the gate tests (60 ms), the short settles of the closed-conversation
  tests, and the timer waits of the ACP, told-folders and write-roots tests are
  real time, and so are the tests that name a short `holdWaitMs`.
  `grant-hold.test.ts` already has a loop that spins on `setImmediate`, which
  they could use, or an injected clock.
- **The preview coverage check fails on five components.** `BranchReviewPicker`,
  `ConversationHistory`, `TranscriptMarker`, `LineNotes` and `RepositoriesFound`
  have no preview frame; the check fails the same way on `origin/development`.

Phase B, planned and not done: a Lead grant for the workers the Lead starts
(they keep today's start); approvers beyond the person (`parent`, and the Lead's
scoped right); the hold on a teammate's message carrying a write scope in its
words; shell allow-lists that only ever deny or ask; credentials and forge
powers at the environment and server build, and `mergeAuthority`; scheduling and
delegation hosts; the Flow YAML `grant:` object form; and carrying a grant
across an agent switch instead of refusing it. **Flow seating has no source
grant yet:** a Goal has no source conversation (`GoalOrigin`), so nothing writes
a grant when a Flow seats an agent, and a Flow seat keeps the ceiling it always
had.

Rule: a conversation's limits belong to HarnessDesk, are stored by the host,
read by one resolver, and only narrow. A conversation with none stored is not
checked, except that a helper nobody has reported waits while a live
conversation of its runtime is limited. A limit is shown as held only where the host set it on the agent and
read the agent's own report of it back, and as asked everywhere else with the
reason; what an agent was only told is never called held, and a command that
asks is never called approved. A conversation its limits narrow is answered for
by the person alone, never by a rule or by the agent itself, and a helper, a
fork and a restore carry the limits of what they came from and add none.

## A notification answers a run of the project's checks too — 2026-12-12

*Owner's decision.* The entry above held a run of the project's own checks (`pnpm test`, `cargo build`) to the card. The owner chose otherwise: a notification may answer what the card answers plainly, so a push about such a request says `risk: 'low'` and the desk takes an Allow once given on its notification. Everything else the entry above and the one before it require still holds: the push must have been about exactly this request, the allow is once, and the request must still read low risk (no warning mark, read whole) when the answer arrives. `runsChecks` stays on the assessed request, unused by this rule. **Rule:** a notification answers what the card would answer without a warning; there is no second, stricter reading for notifications.

## Changes lists what is only staged, names renames and binaries, and folds by rows — 2026-12-12

*Issues #2384, #2450, #2453, #2455 and #2525.* Changes said "No uncommitted changes." over a staged `git rm`, read "Changes" over the repository's history, listed a binary file as `+0 −0`, showed a moved-and-edited file as `modified` with no old path, and the review page's Show all could meet a second Show all inside one large hunk.

- **A file that is only staged is listed in the working-tree view, as Staged.** The merge's staged files (#2340) were already listed this way; outside a merge the label is plain "Staged" and the row offers Unstage. Staged on still shows the index alone. Rejected: one merged list of staged and unstaged rows, which hides which is which — the reason the view has a toggle at all.
- **A rename carries its origin on the wire.** `GitFileStatus.origin` is the porcelain record's second path, set on the staged entry and on the working tree's entry for the same path, since git reports a rename only in the index column. The row reads "renamed from …", or "renamed from …, then modified", and a pure move shows no counts rather than `+0 −0`.
- **A binary file says "binary"**, by one test (`isBinaryDiff`) shared with the turn's files card. An untracked binary file's patch now carries git's own `Binary files /dev/null and b/… differ` line, still without reading the file in.
- **The review page folds by rows drawn, context included,** and once a file is opened its hunks draw in full (`DiffView`'s `unfolded`).
- **The Changes tool's tab reads History when it holds the repository's history** (a `git` view).
- **A failed edit stays in the turn's file summary.** A tool call that wrote files and then reported failure does not roll them back; only pending and declined writes are left out.

## A command permission shows its line without becoming facts — 2026-12-12

An ACP agent's request to run a shell line is titled **Run this command?**
(`asks: 'command'`) and, on purpose, carries no facts: a Lead reads a
permission with facts as something other than one whole request, and policy,
git steering and the phone read the summary. The card still needed the line
itself, since an agent's title is a one-line description or the command
flattened into backticks. So the adapter adds `command`, for the dialog
alone, beside `asks`. Nothing that decides reads it.

The dialog makes control and invisible characters in the line and its folder
visible as `\u` escapes before sanitizing, which would otherwise drop a
terminal sequence without a trace. Line breaks and tabs stay as layout. The
folder is OpenCode's `workdir` when the input has one, because OpenCode runs
the command there whatever `cwd` says. A `workdir` the desk cannot place
(under the agent's own `~`, another platform's absolute path, or one a `cwd`
beside it contradicts) is left unsaid, not shown as the session's folder.
Each turn also keeps what every permission request said about its call, under
the kind the card reads (the request's own, else its tool notice's), with
any later tool notice's input folded in so it stays the newest word, for
a later request on the same call that leaves its input out with no tool notice
between them; a request that names another kind starts again. A hint of
escalation in any of them sticks to the call, so a repeat that leaves it out
still reads as a grant, never as **Run this command?**.

Rejected: a `Command` fact (#2278's design, from before `asks` existed), which
would have meant a second way of telling a command apart, and patches to the
Lead and the phone to tell such a fact from the others.

## Escape closes the find bar from anywhere, and ⌘W goes back — 2026-12-15

A tester driving the desk found Escape closed a conversation's find bar only from its field, and ⌘W on the last conversation, or with the keyboard in the terminal under it, left a blank draft where the conversation had been.

- **The find bar is a surface on the window's Escape stack** (`lib/overlays.ts`), so the key closes it wherever the focus sits — its arrows, the transcript, the page. Menus and dialogs still take the key first, a bar on a page out of sight passes it on, and a terminal keeps its own Escape, which the shell needs.
- **⌘W on the last conversation goes back to the work viewed before it**, the way Back would, when history holds one; the blank draft is where history runs out. Only the person's ⌘W asks for this: the desk's own closes (a folder gone, a removal) still leave a draft.
- **⌘W in the terminal under the conversation puts that terminal away**, as its toggle does, keeping the shells. It used to close the conversation the person was not pointing at.

## A page's columns fold by the page's width, not the window's — 2026-12-15

A tester opened Review with the sidebar, its file list and a docked terminal all showing, in a 1024px window, and read the diff in a 185px column: `PageColumns` split at the window's large breakpoint, so a page squeezed by everything beside it still drew the 320px aside. The columns now fold by the page's own width (a container query, 56rem), so the file list leads the diffs when the page is narrow, whatever the window is. Rejected: closing the terminal or the sidebar when Review opens (the person put them there, and restoring them afterwards is a second state to get wrong), and opening Review over the whole window (it would hide the terminal the person was reading the tests in). The skill page, the other `PageColumns` page, folds the same way.

## A draft names the model its project last started on, and three defaults stay — 2026-12-15

*Owner decisions, from a day of testing the desk as different developers.*

- **The model chip names this project's last answer while the agent is read.** A draft said "Model" until the agent answered for its folder, so a person could press Send without knowing what would run. The catalogue's default is still never named there: it was read in another folder and named the wrong model once (blind test round 17). What the same agent last answered for the same project is not a guess, so the chip says that, and a pick the person saved since outranks it. Kept per agent and project in the app's state (`lastModels`, `lib/last-models.ts`), for the fifty projects answered for last; it is a name to show and nothing starts on it. A project the agent has never answered for still says "Model". If the agent's answer has changed since, the chip changes when that answer arrives.
- **The composer's fold order stays.** In a narrow window the folder's name gives way first. A very long agent name beside a long model name can still fold the permission level to its shield at 1280px; a shorter order for that one case would cost every other one.
- **Diffs still wrap by default.** The view-options menu turns it off.
- **Run again runs the Flow that Run saved.** A Run begun before Alignment could send a plan back for revision is repeated with the rules it had, because it is a repeat; a new Team gets the new ones. Rejected: swapping in the current built-in Flow under the same button, which would start something other than what the Details compare it with.

## Agents finish after Quit in the same process, not a separate host daemon — 2026-12-05

The goal was that Quit during a running Codex or Claude Code turn no longer
stops it, and that reopening shows the finished work. The first design was a
launchd agent running the host as its own process, with the app attaching to
it over the loopback socket. It was set aside for this step for three reasons.
The host's credential cipher is Electron's `safeStorage`, which only the app
process can use, so a plain Node daemon would either store credentials
unprotected or need its own Keychain access. A second process of the same app
bundle is one macOS LaunchServices may activate instead of launching the
window. And the shell reaches into the host directly for the browser pane,
notifications and computer-use indicator, which would all need a wire first.

So the switch keeps the one process: Quit with work under way closes the
app's windows, hides the Dock icon and quits once `Host.workInProgress()`
reaches zero, checked every two seconds. A computer-use indicator is not one of
those windows: closing it takes control away and would stop the very agent the
quit lets finish, so it stays until its lease ends. Reopening cancels that. Every forced path
(Quit Now, an update install, shutdown or logout, SIGTERM or SIGINT) still
disposes the host as before. The cost is the app's memory while it finishes,
and that nothing survives a crash or restart. A standalone host process stays
the plan for a remote Linux host, and resuming or recording interrupted work
belongs with hot upgrade and tombstones. Rejected for now: keeping the Mac
awake while agents finish (that should be its own visible choice), and
counting a turn that waits on an approval as finished (the person answers it
by opening the app again, or ends it with Quit Now).

It sits beside "A turn the quit cut is recorded as cut, and Quit asks first",
which landed after this was written: that entry's question is for a quit that
stops running work, so a quit this switch will finish in the menu bar skips it
(`finishesInBackground` in `quit-confirm.mjs` reads the same `quitPlan`), Quit
Now and a shutdown or logout skip it as forced quits, and reopening the window
re-arms it. With the switch off, the question and the recorded cut work as that
entry says.

## One brief starts an ordinary conversation — 2026-12-16

`run start` uses the ordinary chat path behind the Lead’s `chat_start`.
It shares the desk’s agent and saved model choices, `createConversation`
and `sendTurn`. A Team with one card would still need a board, a role
and a rule for closing the card. A brief ends when its turn does. The
command uses the host’s turn receipt directly so even a turn that finishes
before the start responds can be read by id. It needs neither the Lead
feature nor a window. The existing scripted-start badge belongs to Flow
runs, so the conversation uses the ordinary title.

The local client door grants starting and continuing at the run tier.
The command reads the file locally. Only a run the desk issued for a
brief can address a follow-up. A new id names each turn in that conversation.
The session index keeps the turn binding and the permission mode in schema
18. Older builds refuse the index so reopening a read-only brief cannot
lose its host write refusal. The transcript remains the source of the
answer. An approval waiting for a person blocks the turn. Only a structured
question or elicitation counts as asking. A wait expiring leaves the turn
alone, and disconnecting releases the wait.

Read uses the same native ceiling and host gate as Test this commit.
A commit also uses its detached checkout and identity checks. Write and
full require explicit adapter controls and live readback before dispatch.
The command adds no tool to the MCP surface, whose start consent covers
attended flows from the catalogue.

## Server access belongs to one conversation — 2026-12-16

When the conversation’s own process profile blocks listening on a port,
the host asks before starting a server without that profile. An allow in
the session index covers subsequent server commands until archive or
deletion. Other commands keep their permissions. A read-only brief reports
`blocked` while the person decides, just as it does for a held push.

## Stop ends the command its turn is running — 2026-12-17

The iOS hands-on of 12-17 stopped a Codex turn that was running `sleep 60`. The turn ended at once, and the `sleep` ran its full minute under the app-server: its item completed with exit 0 a minute later. `turn/interrupt` aborts the turn and leaves the unified-exec processes its commands started, the same gap *Stop ends a sub-agent's background shells* closed for sub-agents.

- **Stop ends the stopped turn's running commands, through Codex.** The session remembers each `commandExecution` item a turn starts while Codex says it is `inProgress`, with its process id. After the turn's own interrupt is answered, `thread/backgroundTerminals/terminate` ends each of those processes by that id; an item that named no id is found by its item id in `thread/backgroundTerminals/list`. Each call is bounded to two seconds and a failure is ignored, so a Codex without the calls still stops the turn. HarnessDesk kills nothing itself: Codex ends the process it started.
- **A shell an earlier turn left running stays.** A turn's end lets go of its commands, so a dev server a finished turn left running is not the stopped turn's work and is kept, as before; the Tasks panel ends it. This narrows "the root keeps its own" to what earlier turns left, not what the stopped turn was still running.
- **Rejected:** `thread/backgroundTerminals/clean` on the root (it would end a dev server started on purpose in an earlier turn); killing the process by its OS pid (the process is Codex's, rule 3).

## A phone's input raises the app it shows, and the desk's pointer stays out of the picture — 2026-12-17

The iOS hands-on of 12-17 opened an app from the phone that another app's larger window kept covering: every tap and scroll came back `Blocked by …`, and Retry fit changed nothing. The helper's raise was `NSRunningApplication.activate`, the Accessibility frontmost flag and `AXRaise`, unchecked; since macOS 14 cooperative activation lets the system ignore all three from a background process without a word. The same sitting scored the session's feel: a Mac arrow stuck in the picture in direct touch, two pointers in trackpad mode, a title that stayed "Untitled 2" after the document was saved under a name, and a soft picture at 3.3× pinch.

- **A raise is read back, and has a second path.** After the request the helper reads the on-screen window list: the app front, and no other app's ordinary window over the target. When it is not, the app is opened again through Launch Services with `activates` (honoured from any process; a running app with a window gets a reopen, which opens nothing new), the window is raised again and read again. Still not in front is `cannotRaise`, a code of its own, because unlike `covered` asking again will not help.
- **Input raises once a call, never over the desk or a secret.** A press or a scroll over another app's ordinary window raises the shown app once per `screen/input`; a hover never does. The desk app's own window, a never-allowed app (password managers, Keychain Access, System Settings) and system security prompts are never raised over: the point stays `covered`. A scroll joined the press because the phone points at the app it shows, and a refused scroll read as the phone not working.
- **The phone's pointer is the only one.** The capture no longer draws the desk's pointer. In direct touch the finger is the pointer; in trackpad mode the phone draws its own, at once, where the real one is going, which is a video frame sooner than the desk's would arrive. The cost is the pointer's shape (an I-beam over text); a phone that wants it can be told it later as a small event, not as pixels.
- **A zoom is a crop, not more pixels.** `screen/viewport` takes `region`, the part of the window the phone shows, and the capture is cropped to it at up to the display's own pixels. Measured on TextEdit: 2.00 px per point whole and zoomed, because a Retina display has two pixels a point and nothing finer exists to capture. What the crop changes is the encoder's budget, spent on a tenth of the area at 3.3×, and that a window larger than the pane is no longer downscaled before the zoom. Input stays in the whole window's terms.
- **Rejected:** a pointer switch on the wire (one pointer in every mode needs no flag); raising over the desk app (the person may be using it); retrying the raise for every event of a call (a phone fighting the person at the desk for the front).
- **A window that will not fit takes the phone's shape instead (Chrome and Calculator, same day).** Chrome's 500-point minimum width on a 390 × 700 pane left a 500 × 439 window, a strip a third of the phone's height. A window that stops larger than its target on a side is now resized again to the pane's aspect at that side, capped by the display's visible frame (measured: TextEdit's 202-point minimum on a 150 × 300 pane gave 202 × 404, restored after). It still answers `minimumSize`, with the size it got. A window whose size cannot be set (Accessibility says its size is not settable) is not moved at all: within 8 % of the pane's aspect it answers `fitted: true` (Calculator's 230 × 408 on 390 × 700), otherwise `fixedSize`, so the phone never offers a retry that cannot help.
- **The launcher reads the Dock, not a list of its own.** `screen/apps` gives each app its Dock place and its last-opened date, so the phone can draw the person's own layout and recent apps rather than an alphabetical list of 125. Rejected: a launcher order kept by HarnessDesk (the person already arranged one, rule 3's spirit) and the Dock's plist on the wire (only each app's place leaves the helper).

## A plugin says which plugin API it was made for — 2026-12-18

Plugins kept outside this repository are built against one shape of `ctx`
and installed into whichever HarnessDesk the person has. Without a version,
a mismatch is found only when a call reaches a service that is missing or
behaves differently, partway through a task. The manifest now declares
`engines.harnessdesk` as a caret range. The host refuses a plugin it does
not satisfy when it reads the manifest, at install and at every start, and
the reason says whether to update HarnessDesk or the plugin. A plugin refused
at start stays in the plugin list as failed, with the reason and Uninstall;
dropping it from the list would leave the person with a plugin that is gone
and nothing to say why.

The version belongs to the plugin API, not to the app. Releases that leave
`ctx` alone do not move it, so a plugin is not refused because an unrelated
part of the app changed. A caret range is the only form accepted. It
expresses everything the host can promise: the same major version, at least
this minor version. Arbitrary npm ranges would let a manifest claim
compatibility with versions that did not exist when it was written. A
manifest without the field loads as before, because every plugin installed
today predates it.

## A bridge's own copy of its CLI is named, not only defaulted to — 2026-12-19

The Claude bridge runs the Claude Code its Agent SDK ships whenever no
installed copy qualifies, so a desk without the CLI listed Claude as
available. The agent's sign-in, sign-out and status, though, ran the bare
name `claude`, which nothing on such a computer answers (#2700). The
install service now names the carried copy as the CLI the bridge drives
when nothing installed qualifies. It finds that copy from the bridge's
entry, the way the SDK itself finds it: the SDK package, then its
per-platform sibling. The adapter already runs the agent's account
commands with the copy it drives, so they reach the same program the
sessions use, and Settings lists it as the fallback in use, "bundled with
HarnessDesk". An installed copy that qualifies still wins, as before.

**Rejected:** reading `CLAUDE_CODE_EXECUTABLE` in the executable lookup.
It helps only someone who already knows the variable and the path inside
the app. A copy installed beside the app on the desk's PATH works too, but
it asks for a second install of something the app already ships.

## A Windows command is shown as typed, and PowerShell's reads are reads — 2026-12-19

Codex reports each command as one string, its words joined with POSIX shell
quoting, on Windows too. There every quoted backslash is doubled, so a phone
test on a Windows desk saw `"C:\\Windows\\…\\powershell.exe" -Command Get-Date`
on every card (#2699). The Codex adapter reads such a string back into its
words and joins them the way Windows quotes them, but only when the command
runs in a Windows folder, and only when the string is nothing but quoted
words. A pipe, a variable or a bare backslash means Codex did not write it
that way, and it is shown as sent. Doing this once in the adapter puts the
same text on the desk's card, in its history and on the phone.

The phone's harmless reading reads a `powershell`/`pwsh -Command` wrapper
apart from shell words. Its script must be one cmdlet from a short list of
PowerShell's own reads, with only listed parameters by their whole names,
and paths that stay inside the project by Windows' rules (`path.win32`,
whatever system reads it). No provider (`Env:`, `HKLM:`), share, other drive,
`..` or credential file is accepted, and nothing that pipes, substitutes or
calls passes. Anything else PowerShell is handed keeps the warning mark, as
a shell's script would. The program must be PowerShell's plain name or the
folder Windows keeps it in, the same rule a shell gets.

Workspace write on Windows says when the agent's own sandbox is not ready
(`windowsSandbox/readiness`). Without it the agent asks before each edit,
which is what the test saw. The label stays, because the choice is still
the one made. The description changes, because what the choice does on this
computer is the fact that varies.

**Rejected:** answering PowerShell reads on the desk without asking. The
agent owns its approvals, and a read the desk waved through would be a rule
the agent never saw. Setting up the sandbox from the desk is left for later:
it can raise an administrator prompt, and that deserves its own flow.

## A deny's reason follows as the person's next message, from the phone too — 2026-12-19

A refusal on its own tells the agent only that a step was refused. The desk's
card already let a deny carry a reason; the phone could only refuse, so a
person who wanted the agent to do something else had to send a second
message (#2702). The phone now sends `reason` with a deny in
`workspace/approval/decide`, and a desk that takes one says so with
`capabilities.denyWithReason`.

No runtime the desk drives takes words with a deny: the Codex app-server's
v2 approval answer is a bare `decline`, and an ACP permission answer carries
only the chosen option. So the reason is not squeezed into the decision. The host answers the request first and then queues the
reason as the person's next message, `I declined that: <reason>`
(`declinedWithReason`), the same text the desk's card sends, through the same
queue a phone reply uses. It lands in the transcript, where both the desk and
the phone show it right under the denied step and where it survives a restart.

The refusal comes first and stands on its own. If the reason cannot be sent
(earlier replies are paused, say) or the request left before the answer
arrived, the answer says `unsentReason` and the phone keeps the words for the
person to send, rather than losing them or reporting the whole answer as
failed. A Team seat's request takes no reason from a phone, because a seat
takes its messages from its Team; a reason with an allow is refused.

## The plugin API is read from the sources, and new services start as proposals — 2026-12-19

A version is only a promise if something checks it. `PLUGIN_API_VERSION`
was kept by memory: nothing noticed when a change to `ctx`, to a type a
service takes, or to a manifest field moved the surface a plugin was built
against. `script/plugin-api-report.mjs` now reads that surface with the
TypeScript compiler — `HarnessContext`, the plugin definition and
`PluginManifestFile`, following every named type in `cordis-host` and
`protocol` — and writes one line per member into
`packages/cordis-host/plugin-api.md`. `plugin-api-history.json` records each
version's surface as a hash per line, so the step between two versions is
computed rather than argued: a line removed or changed is major, lines only
added are at least minor. The gate refuses a changed surface under an
unchanged version, and a step too small for what changed, and says which
version to set.

The manifest is half the API and nothing in the compiler ties it to the
parser, which reads JSON by key. `PluginManifestFile` declares the file as an
author writes it, and a test hands `parseManifest` a manifest that records
every key read, so a field the parser starts reading has to be declared and
therefore reported.

Parameter names are left out of the hash; a plugin never sees them, and
renaming one would otherwise read as a break. A `@deprecated` tag is an
addition: the member is still there, and a plugin is told one more thing
about it.

A new service is hard to get right before plugins use it, and once it is
under the version it cannot change without a major step that refuses every
installed plugin. So a service can start as a proposal: defined with
`defineProposal`, declared on `ProposedApis`, reported in its own section
and left out of the version. A plugin reaches one only by naming it in
`proposedApi`; for any other plugin the member is absent, and touching it
says which name to add. A name the host does not offer is a manifest error.
A released build runs a plugin that names any proposal only while **Allow
proposed APIs** is on in Customize › Plugins, because a proposal can change
under the plugin in any update and the person should have chosen that. A
build run from source always allows them: that is where they are written.
The switch is machine-local and left out of backups, so restoring a backup
cannot turn it on. Built-ins are held to the same rule; a built-in that
needs a proposal on a released build is a reason to settle the proposal.

- **Rejected:** a per-plugin allow list (the risk is the same for every
  plugin that names a proposal, and the plugin list already says which ones
  do); hiding a proposal's member without an error (a plugin would read
  `undefined` and fail later, far from the cause).

Rule: a change to what a plugin can reach runs `pnpm plugin-api` and takes
the step it names; a new service starts as a proposal unless its shape is
already settled.

## A plugin may draw its own screen, sealed — 2026-12-19

Plugin panels are data, drawn by the desk's own components, so no plugin
code runs where the desk's interface does. That holds for nearly everything a
plugin shows, and it stays the rule. It does not hold for work whose
interface is the work itself, such as a video timeline, a canvas or a form
that changes as you type: nine blocks cannot draw those, and a plugin that
needed one had nowhere to put it. So a plugin may declare a screen of its own
(`app` in its manifest, under the `app` grant the person agrees to at
install), and for that declared tier its own code draws.

What makes that acceptable is where the code runs. The page never runs in
the desk's renderer. It runs in a web view of its own, on an origin of its
own, in a session that keeps nothing on disk, with no Node, context
isolation, the Chromium sandbox and a content policy that admits only its
own origin; its session refuses every other request. Its one way out is a
message port the desk hands it. JSON crosses that port, each message naming
a method of its own plugin process, and the desk forwards it to that process
and no other. The bridge adds no authority: the plugin answers with the
grants it already has, checked at the point of use. A page can therefore
make its plugin do only what the plugin could do without a page. A plugin
with no `app` gets no web view at all.

The port is read in a process of its own for each plugin, not in the desk's
main process. A message is copied into whichever process holds the port
before any check of its size can run, so the process that reads a page's
port is the one that pays for what the page sends; that cost belongs to a
process that does nothing else, and the desk reads only what passed the
port's rules there.

The desk keeps its own chrome around the page, and that is part of the
decision. The top bar, the sidebar row's state, the states shown in the
page's place (refused, stopped, starting, not answering, offline) and every
question the desk puts to the person are drawn by the desk, outside the page,
so the person can trust them: a page cannot set its own badge or colour, and
cannot draw or imitate an ask. The desk lends its look instead, as its tokens
and a small kit of controls versioned with the plugin API, with no dialogs or
overlays in it.

The page and its grant are manifest fields under the plugin API version
(1.2). The plugin's side, `ctx.app`, starts as a proposed API: how a handler
is told to stop and what a page may send are the parts most likely to change
once plugins use them, and a proposal can change without a major step. A
plugin that names it runs in a released build only while Allow proposed APIs
is on. A screen whose plugin does not name it is not shown at all: a page
that nothing can answer is not a screen.

An app page exists only in the desktop app. The same interface in a plain
browser has no sandbox to give a page and says so, and the phone shows no
app pages. Rule: a plugin's own code draws only in its sealed page, under a
grant the person agreed to; everything outside the page is the desk's.

## The desk reads its account when something happened — 2026-12-19

While Mobile was on, the desk read `GET /v1/desk/account` once a minute, so a
phone unlinked from another device would leave this desk's list. Each read is
a query on the account service's database, which sleeps when nothing asks it
anything and is billed for the time it is awake. A read every minute meant it
never slept: with one person testing on one desk, these reads alone kept it
awake all month, for a list that changes a few times a year. Nothing on the
desk reads the account on a timer now.

The desk reads it when Mobile or Reachable from your phone is turned on, and
then when something says the list may have moved. The relay lets a connected phone go with the revoked
code, or names a phone whose link was revoked (`revoked`, sent whether or not
that phone is connected), which is how an unlink from another device reaches
it; one revocation told both ways is one read, and a phone the list no longer
names, such as one this desk unlinked itself, reads nothing. The relay refuses
the desk itself; if the account ended this desk, the read finds that and signs
it out here. The relay comes back after a drop, such as the computer sleeping,
or first connects more than a minute after it was turned on, and whatever the
account did meanwhile left no other trace. Those reads are at least ten
minutes apart however often the socket returns: a return sooner than that is
read when the ten minutes end, one read for every return inside them, and none
if something else read the account first. A first connect within a minute of
the relay being turned on reads nothing, since turning it on followed a read
(Mobile on, a sign-in, Reachable turned on). The service
refuses a push because the phone is not linked to this desk. A paired phone
the last read did not name asks about alerts or signs in through the relay, as
before. This desk holds a browser or an assistant that the list has not named
since it paired or the desk signed in: its link may have ended while Mobile was
off or while it was being let in, and one read that succeeds, asked after it
paired, settles it. Reasons that arrive before a read starts share it, and one that
arrives while a read is under way gets the next, so a burst of them, such as
every phone let go at once, costs one or two reads rather than one each. Reads
for what the relay or the service said (a phone revoked, this desk refused, a
push refused) are at least a minute apart however often it is said, and one
asked for sooner happens when the minute ends, so a relay that keeps saying it
cannot keep the database awake and the last thing said is still read. A
failed read is tried again after 30 seconds, then twice as long each time up
to 15 minutes, and the waits start over once a read succeeds. The desk session
is still renewed only when something uses it. A renewal for the relay, an
invite or a push that the account refuses is treated as a refused read: the
desk was signed out elsewhere, and it is signed out here. Without the poll,
that refusal may be the first the desk hears of it, such as when the desk was
ended while its relay was down.

What this gives up: a phone unlinked elsewhere while this desk is not on the
relay stays on this desk's list until the next of those reasons or a restart
when Reachable is off, and for up to ten minutes when the desk dropped off and
came back soon after the last read for a return. Until the relay sends
`revoked`, so does a phone unlinked while it is not connected. The list only decides whom a push is
addressed to and what a phone's row in Settings › Mobile says. The service
refuses the push and the relay refuses the phone on their own records, so a
stale entry authorizes nothing.

Rejected: a slower poll. Any interval shorter than the time the database takes
to fall asleep keeps it awake as the one-minute poll did, and a longer one
still wakes it many times a day on every desk to learn, almost always, that
nothing changed. Also rejected: a channel from the service to the desk that
announces account changes. The relay socket already carries the one change
that matters, a revoked phone, and a second long-lived connection per desk
would cost the service more than the reads it saves, with a new protocol to
secure.

A timer on the desk never reads the account service; every read has a reason a
reviewer can name.

## A change that breaks no plugin is a minor plugin API step — 2026-12-20

The plugin API gate called every changed line a major step, and two kinds of
change break no plugin. An object type that gains optional properties, or a
function that gains optional parameters after its last one, still fits every
plugin made for it. That holds on both sides: a plugin building the object
need not set the property, and one reading it may find the property missing.
A plugin calling the function passes the old arguments, and one implementing
it ignores the new ones. A type a plugin only writes and the host only reads
may also come to accept more, such as a union gaining a member or a field
that may now be left out, and every manifest or argument the plugin wrote is
still accepted. Both now count as minor steps, each named by its rule:
**optional addition** and **wider input**. Anything else that changes stays
major.

To read a change, the history has to keep what each line said, not only a
hash of it. `plugin-api-history.json` is now format 2: every line's text, and
a digest computed exactly as before. The 1.0.0, 1.1.0 and 1.2.0 records were
rewritten from the sources whose hashes they matched, and they kept their
digests. The gate refuses any other format, and any entry that is not the
text of its member.

Which way a value goes is worked out from the recorded lines, not from a list
someone keeps. Each root has a known side: a plugin reads `ctx`, and writes its
definition and its manifest. An argument goes the other way from its function.
A named type takes the way of every place a line names it. A type named on
both sides counts as read. A generic whose arguments could go either way, such
as one of our own, keeps its arguments as they are. So a field in the manifest
may widen, as may an argument a plugin passes to `ctx`. A value `ctx` returns
may not, and neither may an argument the host passes to a method a plugin
implements. Narrowing is always a change.

Some positions need a type's exact shape. A record's keys are each a property
it must have, so widening them adds a property every writer has to supply. A
generic type of our own may use its argument in a way a line cannot see.
These positions are fixed: any change there is major, and so is any change to
a named type used there.

Knowing the direction also closes an older gap. A line that is only added
used to be a minor step even when it was a required member of a type a plugin
writes, and every manifest or spec written before then lacked it. That is now
a major step. So is any member added under a fixed type. Under a type only
read, any member may still be added as a minor step.

- **Rejected:** a fixed list of manifest types that may widen. It misses the
  arguments of every method a plugin calls, and nothing stops it going stale
  when a manifest type is later also returned to a plugin. Also rejected:
  recording, for each manifest line, the hash of every narrower type it
  accepts. That covers widening only, grows with the number of union members,
  and cannot read an optional addition.
- **Known limit:** parameter names are not in a line. An optional parameter
  inserted before another, where its type accepts the argument it displaced,
  therefore reads as one added at the end. The guide says to add parameters
  only at the end.

Rule: `--check` and `pnpm plugin-api` print each line they counted as minor,
with its rule and what it gained, so a reviewer reads the claim rather than
trusting it.

## A plugin's step waits for the person, and the host keeps the answer — 2026-12-19

A plugin that archives builds, uploads them for testing, submits them for
review, releases them or posts in public is doing something the person has
to own. The host now holds those steps. A plugin declares each one as an
action in its manifest, with the sentence the person reads, whether it can be
undone and who sees the result; a tool names the action it performs. Before
the plugin's code runs, the host reads the project's mode for that action and
either refuses it (Off), runs it as a dry run the tool is told about
(Observe), asks the person (Ask) or lets it go ahead (Act). A tool marked
`requiresApproval` without a declared action is asked about every time, with
a generic sentence. The answer reaches the plugin as a token the host issued
for that one call; a plugin asking mid-task through `ctx.consent` gets a
token it spends once, and neither the plugin nor the agent can make one.
The declared actions and a tool's `action` are stable surface; `ctx.consent`
starts as a proposed API, since how a plugin asks mid-task is the part most
likely to change once plugins use it.

The table is per project and lives with the person. Its rows come from the
actions installed plugins declare, not from a list the app keeps, so a new
plugin brings its own rows. Until the person sets a row the plugin's default
holds; a malformed `actions` block declares nothing, and an unreadable table
reads every row as Ask and goes on asking about each row until the person
chooses it — a proposal or a declined one never puts a plugin's default back,
and no row gets a looser setting than the one written down.
The Lead may propose a mode for a row and the row shows it, but only the
person's Apply changes one.

An Ask uses the card and the phone the desk already has for a conversation's
questions, so there is one place where the person says yes. It waits for the
step's own deadline, or 24 hours, and an unanswered card is a no at that
deadline: a release that nobody approved does not happen later by default.
Every answer is recorded with who gave it, the mode and the step's details,
and a yes that cannot be recorded is not given.

A lasting yes ("From now on") is offered only where the action allows it and
the step can be taken back or is seen only by the people working on it. A
public step that cannot be undone is asked about every time; a manifest
cannot turn that on, and the table offers no Act for it.

A yes is tied to what was asked. A token is good for the action and the
details it was asked about, in the call, conversation and checkout it was
asked in, and the plugin names the step when it spends it; the spend is
recorded before the plugin hears it may go ahead, and a spend that cannot be
recorded is refused. The person sees every character of what runs: a card
cuts a long value short but opens to all of it, a step too large to show is
refused, and a card is only reused for exactly the same values. A card lives
as long as the call that asked: when the call is cancelled, times out or its
turn ends, the card is withdrawn, and an answer after that runs nothing; a
call made outside any turn has its own clock rather than waiting on a later
turn. The same step asked again takes over the card already showing, so one
answer goes to one call. The bridge's clock for a call stands still only
while that call's card is open, rather than giving every tool of such a
plugin a long wait. A lasting yes belongs to the plugin as it was given — its
source, its version (and, from npm, the installed version and integrity), the
action as declared and the tools that claim it — and any change asks again.
A conversation whose project cannot be named gets no table: every step there
is asked. Observe is a dry run the plugin is trusted to honour, so the agent
is told only that the step was sent as one, and a step that cannot be undone
is never offered Observe or held to one.

Rule: a plugin step that changes something outside the conversation is a
declared action, and a public step that cannot be undone is never answered
once for all.

## A save reloads a plugin only through the person's switch — 2026-12-20

`harnessdesk plugin dev` checks a plugin folder on every save, and on a desk
that allows it the desk loads each save that passes. The door it uses,
`plugin/reload`, can only reload. It reaches a plugin the person installed by
path from that same folder, matched by real path, and only one that is on. It
loads a copy whose manifest is byte for byte the one the person agreed to; a
manifest that differs loads nothing, and the window opens the same review as
Update from source, so a manifest never moves without the person. It never
installs, never turns a plugin on and never widens what a plugin may reach.

Who may call it follows from what it carries. A plugin runs with the grants
the person agreed to at install, and an agent runs with the reach its own
conversation gives it; the two are separate on purpose. Before this door, an
edit to a plugin's source folder ran only after the person pressed Update
from source. With it, the edit runs at the next save. The command line holds
the `run` tier by default and an agent's shell can run the command line, so
on a desk where anyone at a shell can reload, an edit made from a
conversation becomes code running under the plugin's grants. That is the
loop an author wants and a choice the person should make, so it is the
person's switch: **Reload from the command line**, in Customize › Plugins
under Developer, off in a released build and always on in a build run from
source, where plugins are written. Like Allow proposed APIs it is
machine-local, only its own control writes it, and a backup neither carries
it nor restores it. The method answers only the command line: an agent's
tools over MCP and the Lead's door refuse it, since neither is an author at a
terminal. Each call is in the desk's audit of client calls, and each reload
is written to the plugin's log with the folder it came from.

A reload is a stop and a start. The running process stops as at any stop, so
a call in flight fails with that reason rather than finishing on code that is
gone, and jobs behave as they do when a plugin is turned off. The folder is
fingerprinted before and after it is copied, so a save written in two steps
is read again rather than loaded half written. When the new code fails to
start, the plugin stays stopped with the reason on its page; the old code is
not kept running.

- **Rejected:** a card for each reload (a save loop asks every few seconds,
  and a card answered that often is no longer read); loading a changed
  manifest and showing its grants afterwards (what the person agrees to is
  the manifest, so it moves only with them); keeping the old code running
  when the new code fails (the page would show a plugin running code its
  author has replaced, and the next save would race it); matching the folder
  by the path the record names (a link would let one folder answer for
  another plugin's); offering the door to agents' tools (the loop is for an
  author at a terminal, and an agent that needs a reload can ask the person).

Rule: a door that loads a plugin's code never changes its manifest, never
turns it on, and opens only on the person's own switch.

## A job tells the agent that started it when it ends — 2026-12-20

An agent that started a fifteen-minute archive had two choices: call
`job_status` again and again, spending turns, or forget the job. Now the desk
tells the conversation once, when the job ends. It does this through paths it
already had, so nothing new can speak into a conversation. During a turn, the
notice goes in as a relayed steer, the way a Team's message reaches a running
seat. An idle conversation gets one turn through the same send a carry-on
uses. Both carry the notice as labelled desk context, so the transcript shows
"Context added · Background job ended" and never the person's message. The
person's own messages, the switch and whether the agent has meanwhile read
the job's end are all checked again just before the steer or the send. When nobody may be woken, the desk adds
a note line to the conversation, which never reaches the model. Jobs that end
within a second and a half of each other share one notice.

The notice repeats what a plugin wrote: the title, the error, the end of the
log and the artifacts' names. A model reads it, so each of those is cut to a
fixed length, stripped of control and direction characters, and quoted line
by line with `| `. The notice begins by saying the desk wrote it and that
quoted lines are the job's output, not instructions. The desk-context wrapper
escapes a closing tag inside the text, so a log line cannot end the block
early.

Waking has limits, and each is checked by the desk at the moment of delivery,
from state it already keeps:

- At most **five** wakes per conversation, counted again from zero whenever
  the person writes there (send, queue, a steer of their own or a send from
  the phone). Five covers a release chain of build, test, archive, upload and
  processing without the person writing in between. A job that fails at once
  and is started again by the agent stops after five turns rather than
  looping. Past the cap the notice still arrives, as a note line saying why.
- **Settings › Permissions › Wake the agent that started it** turns waking off
  for the desk. The notices still arrive. It sits beside the usage-limit rule
  because both decide when the desk may start a turn on its own.
- No wake when the person stopped the job (the board records who stopped it),
  or stopped the conversation's last turn (the turn ended `interrupted`) and
  has not written since.
- No wake when the conversation is closed (its pane is closed; the note waits
  until it opens), archived (the session index says so), removed or
  read-only, held by the Lead (the Lead owns the worker, or holds the chat),
  held by a Team run (an open Flow seat), waiting on a continuation card, or
  has its queue paused, or when its agent cannot reopen it (the runtime lacks
  `capabilities.resume`). A turn that is waiting on an approval or a question
  gets the notice only after it is answered. A runtime without
  `capabilities.steer` gets it after the turn ends, as one turn. The desk
  checks capabilities, never a runtime's id.
- A job the agent stopped, or whose end it has already read with
  `job_status` from that conversation, gets no notice.

**After a restart, notice only.** The desk keeps a list of ends it owes word
of in `jobs.json`, with the jobs a restart finds interrupted. It delivers
them as note lines when each conversation is next read, and never as turns.
A desk that comes back with ten interrupted jobs across ten conversations
must not start ten turns before the person has looked at anything. The
person, or the agent's next turn, decides whether to start the work again.

**A start tool may wait, instead of turning a slow call into a job.** The
deadline on a plugin's tool call stays. A job kind may set `waitMs`, up to 20
seconds. Its start tool then waits that long and either answers with the
finished job, in full, or answers with the job's id as it always did. It is
one record either way. Turning any tool call that runs long into a job would
mean moving code that is already running into the board, and giving every
tool a job's lifetime and permissions. A kind that knows it is sometimes
quick is the smaller change, and it is the plugin's choice. `job_status`
takes `wait` up to 20 seconds as well. Both stay well under the call's
30-second deadline, and the host's lease on the call holds while the host
waits, so the plugin's own clock does not run out.

**Each reader has its own place in the log.** `job_status` from a
conversation returns the log since that conversation's last read, says so,
and takes `wholeLog` for the whole end again. The person's Log button and a
plugin's own `ctx.jobs.status` read without a place, so neither moves the
agent's position, and the agent's reads do not move theirs. Positions are
counted in bytes and end at a line, so a line half-written during a read
comes back whole next time. They are kept in memory. After a restart the
first read is the whole end again, which is the safe answer.

Rule: a job's end reaches the agent through the desk's existing ways of
speaking into a conversation, as the desk's words, and only the person's own
messages and choices decide how many turns it may start.
## Cordis moves by an exact pin, and each move is read first — 2026-12-20

`packages/cordis-host` depends on `@deepseek-ai/cordis` at one exact version,
never a range, and the version moves only in a change of its own. Before it
moves, the published package of the new version is compared with the old one:
same publisher, same licence, no install scripts, and its source diff read for
anything a kernel should not do (open a socket, start a program, read the
environment). What changed is written here, one line per item that touches
this package.

**4.0.4 → 4.2.1.** Publisher, licence (MIT) and the optional loader and
include peers are as before; `@deepseek-ai/cosmokit` moves to 1.10.1 with
only its version changed.
- A service call is attributed to the plugin that made it, now by a use-site
  context Cordis carries separately from the definition site. `HostRuntime`
  reads the owner from that context, so a call through another plugin's
  service is the caller's, in its grants and its cleanup
  (`packages/cordis-host/test/cordis.test.ts`).
- A plugin that provides a service now stops only after the plugins using it
  have finished stopping, so a dependent's teardown can still call it.
- Every listener of an event runs even when one throws; the failures arrive
  together as one `AggregateError` whose message names only the event. The
  kernel spells out each reason when it reports a tool or command failure.
- Renamed members (`Service.config`, `resolveConfig`, `ctx.root`) are not
  used here; plugins never import Cordis, so none of them could see one.

**The rule:** a Cordis version is changed alone, pinned exactly, and only
after its published diff has been read and summarised here.

## A plugin process is held to a memory limit and an answer heartbeat — 2026-12-20

An installed plugin's process is stopped from the host's side when it goes
over its memory limit, or when it stops answering while nothing it was asked
to do explains the silence. Either stop is a crash: its calls and jobs in
flight fail with the reason, it is restarted on the usual backoff, and its
page says what happened under *Last stopped*. Built-ins run in the host and
are not plugin processes; the installer's short-lived inspection process is
never held to either limit.

**Memory: 1 GB, two readings in a row.** Measured idle on macOS (arm64), an
installed plugin's process holds 72 to 88 MB as the operating system counts
it: about 73 to 75 MB on a Node 26 the host found, confined or not, and 87 to
88 MB on the Node the packaged app bundles. 1 GB is about twelve times the
largest of those, room for a plugin that holds a large document while it works
and still small on a machine that runs several. A plugin's runtime reports a
different figure from the operating system's on some builds, so the host
reads the operating system's: `/proc/<pid>/status` on Linux, one `ps` for
every process on macOS, at each beat. Windows has no reader of its own yet,
so there the heap limit below is what holds the figure. Two readings over the
limit, not one, so that a peak the runtime is about to collect does not stop a
plugin.

**Heap limit of the same figure.** The runtime is started with its old
generation capped at the memory limit, so a heap that fills between readings
ends there instead of growing until the next one. A process that runs out of
heap that way is told apart from any other crash by its last words on stderr,
and its page says it ran out of memory at its limit.

**Heartbeat: every 5 s, six unanswered (30 s).** The question is the existing
`host/stats` request, which the plugin process answers from its own event
loop, so the protocol does not move. 30 s matches the deadline a single call
already has. A beat counts as missed only when it was on time and nothing else
was in flight on that pipe: a call or a job, however long, is the plugin
working, and a beat that went out late — measured on both the monotonic and
the wall clock, so that sleep and a starved host both show — resets the count
rather than adding to it. One timer per interval serves every process, so the
cost does not grow with the number of plugins.

**A limit stop is a step on the crash ladder.** Only a run that lasted 30 s
clears the ladder, and a silent process's run is measured to its last
answer, not to the stop. Where the system's reading is missing and the
process's own report stands in, each report counts once.

The figures live in `DEFAULT_PLUGIN_LIMITS`
(`packages/extension-host/src/limits.ts`); a host can pass its own, or turn
them off, through the supervisor's options.

**The rule:** a plugin process is stopped only for what the host itself
measured, never for a guess at how long work should take, and a change to the
default limit comes with new measurements recorded here.

## A confined plugin process runs inside the operating system's sandbox, where one applies — 2026-12-20

On macOS a confined plugin process is started through `/usr/bin/sandbox-exec`
with a Seatbelt profile written for that process: deny by default, the
system's base profile, the runtime's own folder, and exactly the reads layer
5 grants (the plugin process's code and its plugin's directory). It allows no
writes, no network, no new processes and no signal to another process. The
profile is applied before the runtime's first instruction, and the launcher
hands its process over to the runtime, so the host watches, measures and
stops the same pid as before. `packages/extension-host/src/sandbox.ts` builds
the profile.

**The same grants as layer 5, canonical.** The kernel checks the path a file
resolves to, so every grant is the real path, and the path as the host names
it is kept only so it can be resolved through (`/tmp` is `/private/tmp`; a
pnpm link is its target). Two reads beyond layer 5's grants are allowed
because the runtime's loader needs them and the permission model lets the
loader make them: seeing that the folders above a grant exist, without
listing them, and reading the `package.json` in each folder above the
plugin's directory, which Node reads to decide how to load a file.

**Applied when a probe says it holds, otherwise reported.** A probe starts
each runtime under the profile a plugin would get, without the permission
model, and has it try a read and a listing outside the grants, a write, a
loopback connection to a listener the host owns, a program, and a signal to
the host. Only a runtime the kernel refuses all six runs under the sandbox.
The probe runs once per runtime for the host's life (about 0.2 s measured).
Of the candidates that confine, the first that also runs under the sandbox
is preferred, so a bundled Node that passes both is not passed over for an
earlier one that only confines.
The Node the desktop bundles passes, both in the signed app and as a source
build fetches it; a Node that loads its libraries from outside its folder
does not start under the profile and fails the probe.

**When it cannot be applied, the plugin runs confined without it.** This is
the rule layer 5 already follows for a runtime that cannot confine: the
plugin the person installed still runs, and the gap is said out loud rather
than hidden. The process's confinement record in the plugin host's stats
carries `sandbox: { applied: false, reason }`, and the host logs a warning
the first time a plugin starts outside it. Refusing to start the plugin was
the alternative; it would make a plugin stop working because of which Node a
person's machine found, which is not something they chose or can see, and it
would leave layer 5 doing the same work either way. An unconfined process
gets no sandbox, since the profile mirrors layer 5's grants and layer 5 is
what decided the process could not be confined.

**macOS first, then the others.** Linux and Windows report the sandbox as not
in place. On Linux the kernel's own file-access restriction (Landlock) and a
seccomp filter for the network and new processes are the natural layer, but
applying them needs native code or a launcher binary, and the desktop ships
neither for Linux today, so it is not a small step. Windows would need an
AppContainer or a restricted token, with the same need for a native
launcher.

**The rule:** the sandbox mirrors layer 5's grants and never widens them, a
read added to the profile names why the runtime needs it, and a platform
reports the sandbox as applied only after its probe has seen the kernel
refuse each thing the profile denies.

## A major plugin API step comes with an upgrade guide — 2026-12-20

The gate said that the plugin API broke, and by how much. It did not say to
the people it breaks what to do about it. A major step refuses every plugin
made for the old major version, whatever each one uses, and its author is
left with a list of changed lines at best. The moment the change is made is
also the moment someone knows why, so that is when the guide has to be
written. A step to a new major version now needs
`docs/plugin-api/upgrades/<version>.md`, and the gate refuses the step
without it.

The guide is held to the lines the gate computed, not to a reviewer's memory
of them. `pnpm plugin-api` writes a skeleton with each breaking line quoted,
as it was and as it is. `--check` passes once every one of those lines is
quoted in a section that has words of its own under **What changed** and **How
to move**. Related lines may share a section, since removing one service is one
change however many members it had. A quote is the recorded text, not only
the member's name: a name mentioned in passing would otherwise count, and a
line that changes again before the version lands would keep a guide that
describes the earlier shape. The gate cannot tell whether the words are any
good. That is what review is for.

The major number decides, not the lines. A step to 2.0.0 that breaks no line
still refuses every `^1` plugin, so it needs a guide that says why. The gate
reads every recorded major step, not only the latest, so a guide cannot be
dropped by the minor step after it. There has been no major step since 1.0.0,
so there is no guide yet.

A proposal that settles needs no guide, even under a changed shape. A guide
explains a broken promise, and no version made one: a plugin that named the
proposal was told that any update may change it, and a released build ran it
only with **Allow proposed APIs** on. Settling adds lines to the stable
surface, which is a minor step. The history does not record what a proposal
looked like, so the gate could not say what a guide would have to cover. If
settling also changes a stable line, that line is breaking like any other.

- **Rejected:** one running upgrade document, where two majors' advice mixes
  and the gate would have to find where a version's part ends. Also rejected:
  generating the whole guide from the lines. They say what is different, and an
  author needs to know why and what to write instead.

Rule: whoever makes a major step writes its guide in the same change.

## Plugin secrets are a proposal — 2026-12-20

Signing a request with a plugin's secret, and `ctx.secrets`, are new and
will change once plugins use them, so they are a proposal rather than
members of `HarnessContext`: `defineProposal('secrets', …)` in
`packages/cordis-host/src/secrets.ts`, with `ctx.secrets` declared on `ProposedApis`
beside it. A signed request goes through `ctx.http.fetch`, a stable member,
so `auth` is held to the proposal where it is used: the host refuses it, with
the proposal's own sentence, for a plugin whose start was not given
`secrets`, and the parent of a plugin's process checks its own record
(`assertProposal`) before it serves a `secrets` call or an `http` call with
`auth`. The child's refusal is a courtesy; the parent's is the check.

The declarations, `permissions.secrets`, are the versioned manifest. They
were a list of names; they are now a list of names or objects, and a name
still reads as a bearer token. Every manifest that was valid still is and
still means the same, so the plugin API gate counts it as a wider input: a
minor step.

- **Rejected:** a major step for the widening (it would refuse every plugin
  made for 1.x over a change none of them can notice); keeping `auth` off
  `HttpRequestInit` and offering signing on `ctx.secrets` instead (a second
  way to make a request, with its own grant checks to keep in step).

Rule: a service that is part of a proposal but reached through a stable
member checks the plugin's granted proposals at that member, and the parent
checks again for a plugin's process.

## A project names its plugins, and the host holds tool calls to it — 2026-12-20

A plugin's settings lived on one computer, and a plugin that needed project
settings kept a file of its own in the project, read with its own code and
checked by nobody. A second computer had no way to know which plugins a
project expected, at which version, or set up how. Now a project names them in
`.harnessdesk/plugins.json`: a version range, where to install from, the build
it pins and its settings, checked against the plugin's `configSchema`. The
host reads the file, never the plugin, and serves the settings through
`ctx.config`, a proposed API.

Choices this rests on:

- **Install stays a consent.** A project's file can point Install at a
  package, but only the person starts it, in the same dialog as any install.
  The host holds that install to what the project names (id, range, pinned
  build) and refuses with the reason before anything is copied. `from` takes
  an npm package name or a folder inside the project, nothing else, so the
  file means the same on every computer and names only the registry or the
  project itself.
- **The pin is the package digest when the install recorded one.** Existing
  manifest pins remain valid, and the manifest digest is what the consent
  record keeps. **Pin to this project** checks that record before it writes
  the installed copy's digest.
- **A refusal holds tool calls, not the plugin.** A plugin out of range, not
  the pinned build, or with settings its schema refuses, keeps running for
  other projects; its tool calls in the refusing project are answered with
  the reason. Hooks, context and commands run as before: a hook may be a
  guardrail, and a project's file is not where a guardrail is turned off.
- **Built-ins are never refused by a project.** They ship with the app, so a
  version, a source or a digest has no meaning for them, and an entry that
  gives one is refused as a mistake. Their entry takes settings only.
- **A file that does not read applies nothing.** Not JSON, an unknown field,
  a link out of the project or a file over 256 KiB: Customize says what is
  wrong, nothing is refused because of it, and `ctx.config` refuses rather
  than guess at settings.

The manifest's `requires: { os, programs }` is the other half: what a plugin
needs of the computer. The host looks each program up on its own PATH at
install and at every start. A plugin is never given a primitive that searches
the PATH, and `requires` grants nothing. The check is exported as one
function that takes a machine's facts, so a Flow can ask it before it places
a step.

- **Rejected:** checking requirements inside the plugin's process, whose PATH
  and sandbox may differ from the host's and which would need a primitive to
  search it; letting a project's file install on its own when a plugin is
  missing; and a JSON Schema library for settings, where the subset the
  settings form already draws is the subset worth checking.

Rule: a project's file decides what a plugin may do in that project, never
what is installed. Only the person installs.

## The Permissions menu lists names; a risky level wears one word — 2026-12-20

Reverses "A permission level says under its name what it lets through"
(2026-12-09) for the menu, not for the chip. With every level's sentence
under its name, the Permissions menu of an agent with sandbox levels,
profiles, approvals and a reviewer ran past the window's height and read
as a manual: eleven rows, nine of them two or three lines tall. Every
other composer menu already lists names only (the pass of 2026-11-25 in
docs/design.md), and the reason round 18 gave, that a name cannot say what
the level lets through, is answered once the person hovers, and on the
chip, whose name and hover open on "Permissions:" and carry the chosen
level's sentence.

So a permission choice keeps its runtime's sentence on hover only, where it
is also the row's accessible description. A choice the adapter marks
`risk: 'high'` (full access, never asking, bypassing permissions) wears a
**Risky** chip on its label line: the one fact a person must not miss,
said in a word, at no row height. The note over the menu says whom the
setting is for in a few words ("For this chat."); how a level carries to
the project's next chat stays on the chip's hover. A fact that varies by
computer stays in view: Codex states that Workspace write asks before each
edit where its Windows sandbox is not ready as one option note under the
list, rather than as that row's second line.

The same audit found menus whose rows grew a line only while something
ran: a boolean `disabled` shows `title` as the reason, so rows greyed for a
moment printed every hover at once. Changing what `disabled` does would have
silenced the many refusals that are written as titles, so a row that is only
waiting is a separate state, `busy`, which disables it and shows nothing.

Rule: a composer menu row has no second line unless it is a refusal; a
choice's meaning is its `title`, and a level that widens the agent the most
is marked with a chip, not a sentence. A row greyed only while another of
its menu's actions runs is `busy`, never a refusal.

## A refusal every row of a group shares is the group's — 2026-12-20

The Permissions pass found no other menu with lines in its resting state, but
found menus that grew one line per row once refused, all for the same reason:
a wrapped Team's row and place menu (Rename, Run again…, Stop run…), every
action on a wrapped Team's board card, six of a stopped Seat's seven actions,
and a composer option the agent will not change right now, which said why in a
note and again under each of its choices. Rule 9 already said a sentence
identical on every row belongs to the group as one `MenuNote`; what was missing
was a way to say "these rows are refused for the reason the group states"
without losing the reason for anyone who does not see the note.

So the design system has `MenuGroup` with a `refusal`. It draws that reason as
one note above its rows and turns its `MenuItem`, `MenuToggle` and `Submenu`
rows off with no line; each row keeps the reason as its hover, and names the
note as its accessible description, so a keyboard user still lands on the dim
row and hears why. Without a refusal the group draws nothing, so a screen wraps
the rows a state can refuse and leaves them wrapped. A row's own reason waits
while the group refuses, and a nested group adds nothing, so the outer reason
is the one said. The top bar's More, whose page rows arrive as data rather
than as children, takes the same reason as `extraMoreRefusal` (a page's
`moreRefusal`) and draws those rows inside a `MenuGroup`, so a wrapped Team's
Hand out and Start with a team say it once too.

Rejected: a refusal on `Menu` itself. Most of these menus have a row the reason
does not touch — a wrapped Team's pull request, a stopped Seat's conversation,
which the note itself points to — and a flyout is a level of its own. Also
rejected: dropping the reason and leaving only `title`, as `busy` does. A busy
row's neighbour says what is happening; a refused group has no such row, and a
reason that only a pointer can find is not one a person is given.

Rule: rows refused for one shared reason are a `MenuGroup` with that `refusal`;
a reason only one row has stays on that row.
## One computer is one record on the account — 2026-12-20

A desk's account record was named by its key: the record id is a hash of the
desk's public key, and the key lives only in the sealed account file. A desk
that lost the key behind that file (a keystore reset, a new keyring) signed in
again with a new key and so as a new record, and the account listed the same
computer twice under one name. A phone linked to it stayed tied to the first
record, whose relay room no desk joins any more, and kept trying it; the desk,
on the new record, had no link for the phone and called it not signed in. Only
Remove on the desk and a new pairing ended it (#2743).

The desk now keeps the id of its record beside the sealed file, in
`account-<origin hash>.desk.json` (mode 0600), outside the keystore and
outside backups, with a random secret it made for that record; the service
keeps only the secret's hash with the record, given at sign-in or, for a
record approved before this, by the next session of the key that holds it. A
desk whose sealed file can no longer be opened still has both. Signing in
again names the record (`StartDeskLinkRequest.replaces`) and shows the secret.
A desk id travels in every pairing code, so the id alone proves nothing; the
secret is what shows this is the same computer. When the account that approves
the sign-in is the one that owns that record, the record is still on the
account, and the secret matches, the approval reuses it: the record takes the new key and the desk's name, the
service ends whatever the old key still had open (desk and phone sockets, as a
revocation does), and the record's phone links stay. The desk follows: the
approved id may be its key's own or the one it named, nothing else, and a
session for a reused record names it (`DeskSessionRequest.deskId`), signed with
the key the record now holds. A phone that linked to the record keeps working:
its next connection is to the same room, where the desk now is. The sealed
file keeps the reused id, and the plain file is rewritten from every account
read, kept across sign-out (an offline sign-out leaves the record on the
account) and removed with the account.

The service decides, and only for its own: `replaces` is ignored when the
record belongs to another account, was removed, does not exist, or has no
matching secret, and the sign-in adds a record as before. One account's sign-in never changes another
account's record. A record removed from the account (a sign-out that reached
the service, or Remove elsewhere) is not reused either; its links were revoked
then, and they stay revoked, as the 2026-10-25 entry says of signing back in.

A desk that lost the id as well, which is every desk that lost its key before
this, cannot prove which record it was. For that, the approval page lists the
account's other computers with the same name, each with the day it was added,
and approving may remove the ones ticked in the same step
(`ApproveDeskLinkRequest.remove`): the person, who knows the old copy, decides
in the place they are already deciding. A phone linked only to a removed copy
is told to pair again, on both sides. The desk lists a phone it holds that the
account does not link to it as one to pair again (`signed-in-not-linked`), and
says so whether or not the phone has said it is signed in, since a phone that
cannot reach the desk reports nothing; only a phone that said it is signed out
is called not signed in.

Rejected: keying the record on a stable machine id. Every platform offers
one, none is the same across a reinstall or a cloned disk, and the account
would then trust a value any program on the computer can read and claim.
Rejected: keeping the old key outside the keystore so it survives. The key is
what makes the desk the desk; it belongs where the operating system guards it.
The record secret outside it is worth far less: it only lets a sign-in that
the account's owner approves take the record's place.
Rejected: reusing a same-name record without the person's say. A name is not
proof, and two computers may share one.

Rule: a desk record is reused only on the proof of the computer that holds its
secret and the approval of the account that owns it; anything else adds a record, and
a stale copy is removed by the person, not inferred.
## A refusal's reason goes next, and a phone can see and release held replies — 2026-12-20

A Stop holds the queue, and that stays. It is the case the queue was designed
around (`docs/message-queue.md`, "Delivery only on a clean finish"): a stop may
mean "stop everything", and the cost of guessing wrong is a turn nobody wanted.

Deny with a reason was caught by that rule by accident (#2746). Some agents
take a refused command as the end of their turn, which the host records as
interrupted, so the queue held, with the reason the person had just typed
sitting inside it behind the replies they wrote earlier. The reason is the
answer to the agent's own request: it belongs to the turn that asked, and it
was never a message the person might want to take back. So `turn/queue` takes
`afterDeny`, and a message queued with it goes next: to the head of the
queue, past any hold. On an idle conversation it goes at once and the queue
resumes behind it. Mid-turn it is marked the way **Send now** marks its message
on a runtime that cannot steer, so the turn's end sends it even when that end
is interrupted, and the drain carries on. This is the same path Send now
already takes, with no runtime named and no capability needed, because every
runtime ends a turn. A Stop the person presses after the reason was queued
clears the mark, so a person's Stop still always holds. The desk's card and
the phone's deny both use it; `afterDeny` with a send time is refused.

The phone could not see any of this. It showed a held queue as a note telling
the person to go to the desk, and a reply from the phone into a held queue was
refused. Both are wrong for a person who is away from the desk, which is the
phone's whole reason to exist. A thread now carries the queue (`queue`: each
waiting reply's words, scrubbed like the transcript and cut to 600
characters, and the hold's reason), `workspace/session/queue` continues or
discards it at the Run tier, and the conversation's `session/queue` event
pokes the phone's feed, so the phone's view follows the desk's strip rather
than a stale snapshot. A desk with all of that says `capabilities.queue`.

A reply the person sends from the phone into a held queue releases it and
waits its turn behind the replies already there, in the order typed. That is
the desk's own answer: **Send now** on a held queue sends the head and resumes.
A phone has no strip to choose a row from, so the reply goes last, and the
person who typed it has said, by typing it, that the agent should carry on.
This is also what an older phone gets from a newer desk: its reply is no
longer refused, it releases the queue. A message the Lead sends into a held
queue is still refused; releasing replies the person held is the person's
choice, not the Lead's.

A held queue is no longer a reason a deny's reason goes unsent, as the
2026-12-19 entry had it. `unsentReason` stays for a full queue and for a
request that left before the answer.

- **Rejected:** not holding on an interrupted turn whose last event was a
  refused approval. The host would have to guess which ends were caused by the
  refusal, per runtime, and a person's Stop pressed in the same moment would
  look the same. Marking the message the person typed is exact.
- **Rejected:** sending a phone reply into a held queue first, ahead of the
  held ones. The desk never reorders what is waiting without the person moving
  a row, and a phone that wants that can discard the waiting replies first.

Rule: a refusal's reason is part of the answer and never waits behind a hold;
a held queue is visible and releasable from every surface the person uses.
## A phone waits on the relay for its desk — 2026-12-20

A phone that came through the account relay while its desk was not connected was
closed at once (`DESK_OFFLINE`), so a phone with its app open dialled again, and
each dial asked the account service for a ticket, which is a read of its
database. The phone's back-off bounded those reads, at the
cost of a desk that came back waiting up to five minutes for an open phone. Now
the relay holds the phone's socket and hands it to the desk the moment the desk
connects: no wait, and no ticket while the desk is away.

It is opt-in, so every phone already installed keeps working. A phone that can
wait sends `x-hd-wait: 1` on the upgrade (`RelayHeaders.wait`); one that does not
is closed at once as before. The relay says one of two words to a phone that
waits, as JSON text beside the desk's binary frames (`RelayToPhone`): `away`,
no desk is connected, and `here`, a desk is connected and has been told the phone
is there (`open`). The first message on such a socket is always one of them. When
the desk leaves, a phone that waits is told `away` and kept rather than closed;
its session with that desk is over, and it starts a new handshake on the same
socket at the next `here`. A desk that replaces another is the old one leaving and
the new one arriving.

A phone may have frames of its old session in flight when it is told `away`, and
the relay cannot tell them from a new handshake. So each `here` carries a number,
and the relay drops the phone's binary frames until the phone answers with `go`
and that number (`PhoneToRelay`); the phone sends `go`, then its handshake. A frame
sent before the phone read `away` arrives before that `go` and is dropped, and a
`go` for an older `here` opens nothing. Rejected: holding the first frame until
a desk arrives (the relay keeps no buffer, and that rule is what lets it hold a
socket for nothing), and timing the phone's hello against a guess of when a word
would have come.

A phone tells a relay that holds from one that predates it without a timer: it
says `ping` as it opens. A relay that holds has said its word before the phone
can ask anything, so `pong` before any word means a relay that does not, and the
phone starts its handshake as it always did. An old relay with no desk closes the
phone with `DESK_OFFLINE`, and the phone's back-off applies as before. A query
parameter or a claim in the ticket was rejected for the opt-in: the ticket is the
account service's, and a header needs no change there; a WebSocket subprotocol
names what the frames are, and the frames do not change.

The hold is bounded. Held phones count against the same eight a room takes. A
hold lasts at most six hours (`maxHoldSeconds`); the relay then closes the phone
with `DESK_OFFLINE`, what it would have said at once, and the phone's own wait
decides when to ask for a ticket again, so a computer away for a day costs a
phone about four tickets. A held phone says `ping` every 25 seconds; one silent
for 90 seconds is taken for gone when the room next looks (another phone, the
desk, a hold ending) and is closed rather than handed to a desk. A held socket
passed the same ticket and revocation checks as a connected one, and a
revocation closes it the same way.

Holding costs nothing while nothing happens. The room keeps no state of its own
for a hold beyond the socket's attachment, so it hibernates; the relay answers
`ping` itself without waking it, and Cloudflare bills neither a hibernated object's
time nor those answers. The only wake a hold adds is one alarm when the earliest
hold runs out. The relay has no database, and nothing it does while holding
reaches the account service.

## Only a run that lasted clears a plugin's restart ladder — 2026-12-20

An installed plugin's process is restarted after 250 ms, 1 s and 4 s, and a
fourth crash with no healthy run in between stops it until the person starts
it again. A healthy run was 30 s up, or any event from the plugin. Loading a
plugin produces events, so every restart counted as healthy as soon as the
plugin loaded, and a plugin that crashed a few seconds after it loaded was
restarted every 250 ms without end, its page never saying why.

**Decided:** a healthy run is 30 s up, measured for a silent process to its
last answer. A plugin's events no longer clear the ladder. A plugin with a
screen keeps its counted window, which clears only with time. Limit stops
(memory, silence) no longer need a count of their own: they are steps on the
same ladder.

**Rejected:** clearing the ladder on events after the first few seconds of a
run. Any such mark is a second, shorter healthy run, and a plugin that crashes
just after it would restart without end again.

**The rule:** the restart ladder clears only with time — a run that lasted,
or a screen's window — never on anything the plugin itself sends.
## A desk run from source keeps the service it is signed in to — 2026-12-20

A desktop or host run from a checkout signs in to the staging account service,
so development and test desks never create production accounts or wake
production's database. A desk that was already signed in to production before
that default arrived would otherwise have lost its sign-in and every phone it
had linked, and been asked to set `HARNESSDESK_CLOUD_URL` to get them back.

So a launcher running from source names production as the service the desk
may stay on (`accountStayCloudUrl`), and the account decides when it loads.
It can open both sealed files, so it asks of each whether a sign-in there
finished: a file holding a desk session. A sealed key is not enough. The
account saves its key before the first request of a sign-in, and a sign-in
that was cancelled, declined or expired leaves that key behind. The desk stays
on production while production holds a finished sign-in and staging does not.
A desk that finished on both goes to staging, the default. Being signed out of
production, from the desk or from anywhere else, returns it to staging at once,
so the next sign-in is a staging one. The record file a desk keeps for each
service goes with the sealed one: on production it keeps production's record,
and back on staging it reads staging's.
`HARNESSDESK_CLOUD_URL` still wins, and a released build is never asked.

Rule: a desk keeps its account and phone links across a change of default
service; the default applies to the next sign-in, not to one already made.

## Sign in always offers its link — 2026-12-20

Signing a desk in opens the account's link page in the system browser and
shows a short code to match. On a Linux desktop with no browser installed,
nothing opened, and the card still said **Finish in your browser** with only
the host, no way to copy the page's address, and **Open the page again**,
which asked the same missing browser. The code expired unused.

Two things were wrong, and both are fixed. The card did not know, because on
Linux Electron starts `xdg-open` and reports success whether or not a browser
opened. The desktop now runs `xdg-open` itself for sign-in and decides by its
exit: a non-zero exit, a signal or no `xdg-open` at all is a page that did not
open. No timer guesses sooner, because an opener can stay running while the
desktop's own error dialog is up and only fail once it is closed. So the host
never waits on the open: Cancel and the poll go on, a new attempt clears the
mark while it runs, and only the latest attempt's answer counts. A failure
marks the pending sign-in (`openFailed`), and the card says
**Couldn’t open a browser** and leads with **Copy link**. And the card offered no other way to the page, so it now
always names the page, host and path, and always offers **Copy link**. The
desk cannot tell whether a page that opened is in front of anyone: a desk
reached through a remote session may open it on a screen nobody is looking at.

The card names the page as a person would type it on another device, not the
whole link. The link's fragment is only the code, which the card already shows,
and the page asks for the code when it is opened without one. **Copy link**
copies the whole link, so pasting it fills the code in.

- **Rejected:** showing the link only after a failure, which leaves the
  remote case, where the desk cannot know, with no way to the page. Also
  rejected: a QR code of the link. It needs a camera on the other device, and
  the page is one a person can type in a few seconds.

Rule: a sign-in that needs another device's browser always offers the way to
reach the page from that device.
## A phone card is data the desk builds again, and its buttons are names — 2026-12-20

A plugin can show a panel on the phone, so the question was what the phone
gets: the plugin's panel as it arrived, or something the desk makes from it.
The desk makes it. On every read it takes the plugin's panel, checks it again
against the blocks the phone knows, and writes a card from those fields alone,
with its words scrubbed as the phone's other text is. A plugin that sends an
extra field, an odd value or a card too large for a phone loses the card, not
the phone; the plugin was told why when it showed the panel.

A button reaches the phone as its label and a short name derived from its
command and argument, never as the command. A press names the button, and the
desk looks for it on the card as it is at that moment and runs the command it
finds there, for that plugin only. A card that changed under the person's thumb
answers that the button is gone rather than running what used to be there, and
the phone cannot name a command the card does not show.

Reading a card and pressing a button are different tiers, so a phone can be
allowed to look without being allowed to act. A button whose command performs
one of the plugin's declared steps asks first, on the phone that pressed it,
and the answer needs the Answer tier, as every answer from a phone does. The
desk has no question to show without a conversation, and mirroring the phone's
question onto the desk would leave two places to say yes to one press. The
answer is written to the consent record with the desk's own answers, a yes
that cannot be written runs nothing, a question waits five minutes and is
then a no, and no card offers a lasting yes. A yes is to the step the question
showed: a plugin that changes what the button performs while the question
waits withdraws it, and the next press asks about the step as it is.

The phone says which block set it draws, and the desk never sends a block
from a newer one; it counts what it left out, so an older phone can say that
part of the card needs a newer app instead of guessing. Media comes from the
plugin's own kept artifacts, in pieces small enough for one frame, and only
while the card shows them.

## A plugin's note is the desk's to send, and an ask is never a note — 2026-12-20

A plugin that can show cards on the phone can also ask the desk to tell the
person something there. The plugin never reaches the phone: the desk sends the
note under the plugin's name, through the same sealed push as the desk's own,
and a phone that has the app open hears only that its notes changed and reads
its own. That keeps one place that decides what leaves the desk, and lets a
phone that muted a plugin read nothing of it without the desk sending a
different topic to each phone.

A busy plugin should not be able to train the person to ignore the phone, so
three of a plugin's notes reach it in an hour and the rest wait for one
summary when the hour is up. The summary is the desk's and does not count
against the next hour, so a plugin that keeps sending gets three notes and one
summary an hour, never more. Notes are pushed on a budget of their own, so
however many plugins send, an ask is never held back behind them.

Muting is per plugin and per phone, and it touches notes only. Asks are the
desk's: a session's request, a Lead's question and the question a card's
button brings all still arrive from a muted plugin, because silencing them
would leave work waiting where the person cannot see it.

A plugin's running jobs are rows in the desk's one Live Activity rather than
activities of their own: the lock screen keeps the desk's count first and
shows two jobs beneath it, with the rest counted, so a plugin that starts many
jobs cannot push the desk off the lock screen. Notes, rows and summaries all
leave with a plugin that stops or is removed, as its cards do; notes are kept
in memory, so a restart of the desk forgets them as well.

## A plugin updates from where it came, and the copy it replaced is kept — 2026-12-20

An installed plugin stayed the version it was installed at until someone
uninstalled it and installed it again, and that second install showed every
grant as if the plugin were new. Nobody reads a whole manifest twice, so the
lines that changed were the ones least likely to be read. A plugin from a git
repository could not be installed at all, short of a folder someone cloned
by hand.

The host now fetches a git source itself, at a tag or a full commit and one
folder, and records the commit it read. A branch is refused: a branch says
which commit only at the moment it is read, so the dialog could show one
version and the install copy another. The install fetches the reviewed git
commit by SHA, even if the tag moves. It also carries the package digest the
dialog showed, so an npm version that has changed is refused. The fetch is
anonymous and writes out the folder's blobs without checking anything out,
so no hook, filter or submodule in the repository runs. An address starting
`git+` now goes only to the host's git, so a git source is read one way,
whichever form it is written in.

Updates are checked when Customize › Plugins opens and when the person asks,
never on a timer. A timer is a request about every installed plugin made on
nobody's behalf, and the place a person decides about an update is the page
they opened. The dialog an update opens shows only what changes in the
grants — permissions, steps that wait for a person, proposed APIs and
requirements — because those are what the person agreed to the first time,
and a change to them is what needs an answer. The changes are counted
against the manifest the person agreed to, not whatever the installed copy
says now; when the two differ, the dialog lists every grant, as a first
install does. A version made for a newer major plugin API links to that
step's upgrade guide.

An update keeps the copy it replaced, and Roll back puts it back in one
click. The kept copy carries the consent it was installed under; a rollback
restores both together, so a rolled-back plugin is held to the grants agreed
for that version and not the newer ones. One copy is kept, not a history: a
second rollback undoes the first, and that covers what rollback is for.

Every step that replaces a copy is a rename inside the plugins folder, after
the new copy was made and checked in a staging folder there, and a step that
fails undoes the renames before it. A test compares the bytes of the
installed and kept copies before and after a failure at each step.

The plugin index is a list someone else keeps, so it is off until the person
sets one. An entry names the source and the package digest, and an install
from it is refused unless what was fetched has that digest; the index is
trusted for which package, never for what the package may do, so its installs
go through the same dialog. The digest is defined over files and links by
path, without times or modes, so an index author can compute it from any
unpacked copy.

Uninstall deleted a plugin's stored secrets on one click from its page. A
secret is not shown again, so deleting one costs a trip to the service that
issued it. Uninstall now asks first from every place that offers it, names
the stored secrets it deletes, and can keep them for a later install of the
same plugin. It counts in the secrets an earlier version stored that this
one no longer declares as they are, since they are deleted too. Kept secrets are tied to the plugin id, not to the package, so
the review of a later install of that id names them before it is agreed to:
the new package signs with them under the grants it asks for.

- **Rejected:** a background check with a badge, for the reason above; a
  full manifest in the update dialog with the changes highlighted, which is
  the whole manifest again; keeping every earlier copy, which grows without
  a person asking for it; keeping secrets by default, when deleting them is
  what uninstalling has always meant.

Rule: an update shows what changes in the grants, and nothing an update or
install does is left half done.

## A plugin installed during a conversation is told there, not carried — 2026-12-20

Some agents take their tools once, as a conversation opens. A Codex thread
accepts `dynamicTools` only on `thread/start`; resuming or branching it keeps
the set it was made with. So a plugin installed while such a conversation is
open never reaches it, and before this the agent was the one who said so, as
"the requested tools are unavailable", with nothing on the desk to explain it.
An agent behind the tool bridge has no such gap: the bridge relays MCP's
`tools/list_changed`, and the agent lists its tools again.

Carrying the tools in would mean starting a new thread under the conversation
and moving its history across. That changes what the agent remembers and how
the conversation is stored, for a plugin the person may not even mean to use
there; a person who does can start a new conversation, which is cheaper and
says what it does. So the conversation is told instead. A session that cannot
be handed new tools answers `AgentSession.unofferedTools`: the tools the
registry has now that it was not offered, by the names the agent would know.
After a plugin change, once its burst of registry events settles, the host
asks every open conversation and puts one note in each that names a tool it
was not told about yet: the new tools arrive in the next conversation you
start.

The note is the person's, not the agent's: it starts no turn and never reaches
the model, because the agent cannot act on it. It is said once per plugin,
not once per registry event, and a note already standing at the end of the
conversation covers a second plugin installed straight after. A removed tool
is not counted, since a call to it is already answered with why it failed. A
resumed or branched thread is measured from what the desk had as it opened
here, because the set the thread was made with is the agent's and the desk
did not keep it. Rejected: changing the install result to say the tools reach
only new conversations, because for an agent behind the bridge that is not
true; the conversation that misses them is where it needs saying.

## A project's run record is a view over the records the desk keeps — 2026-12-20

A person or a plugin that wanted to know what had been done in a project, and
what came of it, had to piece it together. Job ends were on the job board,
which keeps only the newest 200 finished jobs. Answers to plugin steps were in
the consent record, and outcomes that left the machine were in the Git record. What an agent handed
over as its result was nowhere. The run record answers that from one place.

It is a view, not a third store. The consent record and the Git record already
keep their facts with their own integrity rules, so a read joins them for the
project rather than copying them. A copy could drift from its source, and would
be a second place to keep in step. Only the facts that had no home get a log of
their own: a job's end with the commit it ran at, the files a turn changed, and
the files a turn delivered. Lines are only ever appended to that log. No wire
method, command or proposal rewrites or removes an entry, so a reader can trust
that what it read stays as it was. Past 8 MB the log is moved aside once, as the
consent record is past 4 MB, so the oldest lines of a long-lived project fall
away rather than the file growing without bound. Keying on the project as the consent policy names it means
every checkout of one repository shares one record, which is how a person
thinks of a project.

Publications come from the Git record for the repository the project is pinned
to, and only those that left the machine: a recorded intent, a refusal or a row
seen from outside is not something the desk did from this project. A turn's
changed files come from what the agent reported, relative to the repository. A
path outside the repository is counted and never named, since the record should
not hold the names of files elsewhere on the machine.

`deliver_files` exists so that "the turn's result" is something the agent says,
not something inferred from a diff. A turn can change twenty files to produce
one report, and only the agent knows which file is the report. The tool takes
only finished files inside the project. It checks every path before storing any
of them, so a delivery is whole or refused. It stores the bytes in the artifact
store under the desk's own owner, so no plugin lists or opens them as its own.
The tool is offered by `capabilities.pluginTools`, the capability that says a
runtime takes the desk's tools, never by which runtime it is. It sits at a read
seat's ceiling because it writes only the desk's own store, never the checkout.

Reading is narrow on purpose. The command line has `harnessdesk record`, and
neither MCP nor the Lead is offered the method: the record names files and
conversations, and an agent that wants a turn's files already has them. Plugins
read it through the `runRecord` proposal, which also needs `workspace.read`,
for the project the call runs in. A proposal can still change before it
settles, and the record's entries are likely to gain kinds. There is no screen;
one can be built on the same read when there is a reason to.

- **Rejected:** writing the record into the provenance journal. Provenance
  records what Git observed and links it to Seats; a job's end or an answer is
  not a Git observation, and its replay budget is sized for capture.
- **Rejected:** inferring delivered files from the turn's diff. The diff says
  what changed, not what the result is.

## A plugin Flow keeps its provider and records each job once — 2026-12-21

A personal or project file wins over a plugin template, and a plugin wins
over a built-in. A collision between plugins makes that choice unavailable.
Silently choosing a provider could turn a familiar name into different work.
Only the current desk process remembers unavailable descriptions. A selected
template remains bound to its provider even if all its steps use Agents.

The same project policy decides a declared action whether a conversation or
a Flow asks. Observe records the decision and ends the Flow before the job.
Ask can offer a standing choice only where the action allows it. Act records
a yes without a prompt. A recorded decision can explain a Run after restart
but can never recreate authorization to perform an external action.

The Run owns the sequence of preparation, association, consumption and
terminal facts. A `FlowStepRecorder` can rebuild from those persisted events,
deduplicating by Run, operation and phase. This keeps one record of what
happened when a process dies between an external effect and its result.
Uncertain work needs inspection before a fresh attempt.

## The rail lists a running thing once, on one line — 2026-12-22

The rail's cards had each grown their own row. A server was a bordered list
under Servers and a card with its log open under Background tasks, with a word
for Stop in one and a red square in the other. In the second its name took what
width its status left, so a name of 21 letters stood nine lines tall beside
"Server · Running · 14h 45m" (#2822). Card summaries were meant to end on the
card's edge and ended in its middle.

A rail is read in glances, so its rows now share one shape (`ToolRow`): one
line, columns that line up from card to card, and everything longer behind the
row. A server is listed under Servers alone. Finished tasks share a line, and a
failure never joins it, because a count is where a failure goes unread.

The context reading is a bar, in the composer and in the rail. It was a ring in
the composer, which beside a running turn read as a spinner (#2433), and words
in the rail. It is blue until 90% and red from there. It used to turn amber at
70%: with a bar the length already says "mostly full", and a colour that is on
for the last third of every long conversation stops being a warning.

- **Rejected:** moving Servers and Background tasks above Workspace. What runs
  is looked at more often, but the rail's order is what lets a person find a
  card without reading, and it was asked to stay.
- **Rejected:** hiding the bar until the window is half full. A control that
  comes and goes moves the ones beside it.

## A plan-billed Seat is bounded by its plan, not by a dollar figure it never has — 2026-12-22

A scheduled run on a Seat billed by a plan stopped at its first step with
"Spend is unknown", while the desk could see how much of that plan was left.
The gate asked every Seat for dollars, and a plan's work often has none. A Seat
whose plan has room is now let past a missing figure. The allowance, rounds,
hours and no-progress limit bound it instead, and all four were checked before.

The exception is narrow, because the rule it relaxes is the one that keeps
unattended work from spending without a limit:

- **What makes an account a plan is what its source declares**
  (`UsageReport.billing`: `windows` or `allowance`), read in
  `usage/plan-standing.ts`. A balance, a metered key and an account nobody has
  read are not plans. Neither is one whose source declares no shape.
- **The plan has to be read now.** One of its own windows must be known, in
  date and not used up. A window for one model does not stand in for the
  account's own. Room for paid extra use is money, not plan, so a used-up plan
  with extra use turned on stops as before.
- **It is decided per Seat.** Another Seat's missing figure still stops the Goal.
- **A reported cost still counts.** Some plan-billed agents report a list price.
  It is not a bill, but it is a figure the person set a limit on.

The daily cap follows the same reading. A reservation used to be held for good
when the final spend was unknown, so a few scheduled runs on a plan would have
filled the cap and skipped every later slot. A Goal its plan covered gives its
reservation back when it is wrapped. One that stopped on unknown spend, or
that was seen working on past a used-up plan, does not: the plan refilling later
says nothing about what it cost then.

- **Rejected:** a plan limit in the trigger file ("stop below 20%"). It is a
  new setting for every project, and the plan running out already stops the run.
- **Rejected:** a switch on the trigger to run with unknown spend. It would
  also let a Seat billed by the token run with nothing counting its cost.

## A refusal's reason joins the turn that asked — 2026-12-22

This amends "A refusal's reason goes next, and a phone can see and release held
replies". There, a deny's reason always waited in the queue for the turn to end.
An agent that carries on after a refusal then worked on without it: it guessed
at another way, and read the reason once the work was done.

Where the agent takes a message during a turn (`capabilities.steer`, never the
runtime's id), the reason is added to the running turn at once, as the person's
own message. The turn is not interrupted. Otherwise nothing changes: the reason
goes next, ahead of what was waiting and past the hold the refusal's own end
of turn would put on the queue.

- **Falling back is part of the same path.** A turn that ends first, or an
  agent that declines the message, puts the reason next. It is never sent twice
  and never dropped.
- **A Stop still wins.** A Stop pressed before the reason is delivered holds
  it, with the reason first in the queue.
- **Rejected:** interrupting the turn to deliver it. A refusal is an answer to
  one request, not a request to stop.

## Browser shards are named by topic, and our own machines add to them — 2026-12-23

This amends "A self-hosted runner takes work only while it is shown to be up"
and the twelve-shard deal above. The deal put the longest spec on the lightest
shard, so a shard held a bit of everything and its name could only be a number:
a failure in "shard 10/12" said nothing about where to look. Its timing table
had also aged, and one shard took 29 minutes while another took 15.

Specs now have a topic, read from the file name, and the suite is cut into
neighbouring topics of even length. A job is named for what it runs, such as
"Browser tests: Teams, Lead". The names carry no number; when one topic fills
several shards, each adds the name of its longest spec.

Our own Linux machines take browser shards instead of typecheck and gates. The
browser shards are what a run waits for, and those two gain nothing by moving.
Each machine that is on and idle takes one shard. A pull request that runs the
whole suite is cut into one more shard for each, on top of the twelve hosted
ones, so it finishes sooner without taking more of the account's twenty hosted
slots. A selection that needs fewer shards than that, and a recording run, keep their
count and leave hosted slots free instead.
The doubts that answered "hosted" still do. The count stops at 18:00 Pacific by
default (`SELF_HOSTED_UNTIL`), an hour before the machines switch off, because a
browser shard starts later in a run and takes longer than the old two jobs did.

*Amended 2026-12-24:* the first idle machine starts the hosted Mac VM instead of
taking a shard. That job only asks for the VM and follows its log, yet it once
waited 25 minutes in the hosted queue for tests that took under six. With no
machine idle it stays on a hosted one.

- **Rejected:** a hand-written list of specs per job. It goes out of balance
  with the next spec and lets a new one go unrun; a spec no topic claims runs
  under "Other screens".
- **Rejected:** sixteen or more shards on hosted machines alone. Two runs would
  then wait for each other, and the split would cost more than it saves.

## A machine with no keychain asks for a passphrase, and stays locked without it — 2026-12-23

A background host can now sign in to a HarnessDesk account and keep API keys,
and both need encrypted storage. The desktop has the system keychain. A server
usually has none that is open, and the rule that secrets are never kept under
file permissions alone does not bend because a machine has no screen.

So the key is made from a passphrase its person types at
`harnessdesk-host start --unlock`, and lives in the host's memory only. The disk
holds a salt and a check value. A host started without it is locked: it seals
nothing, opens nothing and replaces nothing, and what needs the storage says how
to unlock. Everything that does not need it works, phones on the same network
included.

The cost is one typed line at each unlocked start. It protects what is on the
disk, not against a program of the same user while the host runs, and the page
says so.

- **Rejected:** falling back to a file only its owner can read. That is what the
  rule exists to refuse.
- **Rejected:** a credential the service manager opens at boot. The machine could
  then unlock itself, which is convenient, and so could any program of the same
  user that asks for it. After a restart a person types the passphrase again.
- **Rejected as the default:** the Linux desktop keyring. A machine reached over
  SSH rarely runs one, and one that runs is often locked, so the answer would
  depend on how the person happened to log in.

## A background host starts with its machine only when asked, and locked — 2026-12-24

A machine that restarts at night should not wait for its person to notice, so
`harnessdesk-host service on` writes one systemd unit that starts the host. The
passphrase decision above stays: the unit holds none and names no place to find
one. What comes back is what a locked host can do.

- **It never starts or stops a host itself.** A host that is running unlocked
  could not be brought back without its person, so turning this on, off or on
  again leaves it alone.
- **A unit of the person's own, not of the machine.** It needs no administrator
  to write and runs as them. Running while they are signed out is a setting of the
  whole account, so turning it on is said, and turning the host's unit off leaves
  it. Where it takes an administrator, nothing is changed and the one line to run
  is shown.
- **It runs the installed command, never an archive's own path,** so a newer
  archive that takes its place is what starts next.
- **Rejected:** turning it on at install. A program that starts by itself on
  somebody's server is theirs to ask for.
- **Rejected:** starting a host that failed again and again. It would come back
  locked, and look well while the phone away from its network cannot reach it.

## A newer host replaces a stopped one, from beside it — 2026-12-24

An archive is unpacked in a folder of its own, and `install.sh --replace` moves
the two commands to it. It refuses while a host holds the data directory, because
stopping a host ends its work and that is the person's step. It asks the host's
lock rather than the host: one that is starting or stopping does not answer.

- **Going back needs a copy made first.** An older build may refuse data a newer
  one has changed. The installer says so before the new host has started, while a copy
  is still worth making, and gives the command. It does not make the copy itself:
  the directory can be large and holds everything the host knows.
- **Rejected:** a command that downloads and installs by itself. Nobody publishes
  these archives yet, so there is nothing to check one against.
- **Rejected:** replacing without `--replace`. Unpacking a second archive to look
  at it should not change which one runs.

## Signing an agent in from a phone is a permission of its own — 2026-12-23

A machine with no screen still needs its agents signed in, and a phone has the
browser it lacks. The agent's own sign-in runs on the machine; the phone opens the
vendor's page and carries a code. Nothing is copied between machines.

It changes which account does the work and who pays for it, for everyone who uses
that machine. So it is a fifth permission, `signIn`, that no phone has by default
and no other permission implies, for the list as well as the action.

- **The link dropping does not end a sign-in.** Opening the vendor's page is what
  sends the phone's app to the background. Removing the phone, taking the
  permission back or turning Mobile off does end it.
- **Only ways a phone can finish are offered.** An adapter says so for a page
  (`AuthMethod.anyDevice`); a page that ends at an address on the computer itself
  is never sent.
- **Rejected:** copying a sign-in from the person's own computer. Vendors tie a
  sign-in to where it was made, and a copy is a second secret to lose.
- **Rejected:** letting a phone store an API key, sign an agent out or replace a
  working sign-in. Each can be done on the machine, and a lost phone should not be
  able to.

## The relay says since when a desk has been away — 2026-12-23

A phone or a page asked about a computer that was off could say only "offline".
Nothing recorded when the desk had last been there, so no surface could say
"last connected at 11:42", and an assistant asked to start work could not tell a
computer asleep for a minute from one gone for a week.

The relay room is the only thing that sees a desk connect and leave, so it keeps
two times in its own storage: when its desk last connected, and when it last saw
that connection end. `away` carries the second as `since` (`RelayToPhone`),
optional, so a phone or a relay that predates it loses nothing. The account
service can ask the room for both, with a request signed by the secret the two
already share.

- **Only what the relay saw.** A leave is reported only when it is not older than
  the last connect. A room that lost a desk without seeing it go (the runtime
  restarted) has no time to give and gives none: the surface then says "last
  connected at", never an invented "offline since".
- **The relay's clock, said as the relay's.** `since` is not the desk's word and
  says nothing of what the desk was doing.
- **Two times, not a history.** Each replaces the last. Rejected: a log of
  connections (a record of when a person's computer was on is more than "is it
  there now" needs), and the desk reporting its own last-seen to the account (a
  desk that is off cannot report, which is the case that matters).
- **Presence is not a queue.** Knowing a desk is away is the whole of it: nothing
  is held for the desk's return. A start is sent to a desk that is there, with
  its key, or it is not sent; the person's draft stays on their own device.
  Rejected: the service keeping a request until the desk comes back (the desk
  gives no preview while it is off, so the person would agree to nothing they
  could read, and a start hours later is unattended in all but name).

## An assistant is allowed once, by name — 2026-12-23

A person asks their assistant to use HarnessDesk, and the first thing it met was
a refusal naming a switch three pages deep. Now the first call opens one page,
**Allow this assistant?**, and the answer is kept for that assistant and listed
in Settings › Permissions › Assistants. Three permissions, in the words the page
uses: Read, Start work and Change settings. Reading asks too, which it did not
before.

- **One place to allow, not two.** Let MCP clients start work is removed. A
  person who had it on is asked once; nothing carries over silently, since the
  switch was never about one assistant.
- **The name is a claim, and the page says so.** Every program the person runs
  reaches the same private socket and can give any name, so the answer is
  consent and a record, not a lock. Rejected: a key given to each assistant (the
  same programs can read the file it is in), and leaving the sentence out
  (the page would then vouch for something nobody checked).
- **A no is remembered.** An assistant that could ask again would ask until the
  answer was yes. One more page appears only for a permission it was never asked
  about; after that, Settings is where it changes.
- **What the call needs is marked, never ticked.** Start work and Change settings
  begin off, whatever the assistant asked for.
- **Never, for any assistant:** answering an agent's request or a card addressed
  to the person. The `answer` tier is not given to one even while command-line
  clients hold it, so `card_answer` is no longer a tool.
- **Being let in is not being let do everything.** With Read allowed the
  connection opens, and the one request that needs more is refused. Rejected:
  refusing the connection, which would hide the desk over a tick the person left
  off on purpose.
- **Not let in learns nothing.** Until the person answers, a connection gets the
  protocol and the version, and no list, count or notice. The calls made for
  assistants need a stored answer, so one that leaves out what it is does not
  reach them as a command line.
- **It works where the person has a project open.** Folders are compared as real
  paths, so a link that leads out of a project is out of it. Adding a folder is a
  page the person answers, and the home folder and the whole disk are never one.
  Rejected: any folder on the computer once Start work is ticked, which the page
  did not say; and letting the assistant's `open` add one, which would have left
  the limit empty.
- **The person's own chats are left out of Read.** An assistant reads the
  conversations of tasks and Teams. What it reads goes to its provider, so what a
  person said to an agent themselves is not handed on by a tick about work.
- **Twenty starts a day, not five.** A task and each further turn count as one,
  and five ended a single small job. The number is on the page beside Start work.
  One the person already chose stays.
- **Only `connect` opens the app.** Any other call says no desk is running and
  points there, so an app the person quit does not come back because an
  assistant was polling a run. It opens only the app it ships inside, with the
  person's own basic environment and none of the assistant's.
- **A question that grows is a new question.** A page that comes to ask for more
  gets a new id, so a press meant for the narrower one is refused rather than
  applied to words the person had not read.
- **Allowed is asked again where it matters.** Opening an agent takes seconds, and
  the person may take a permission away or close the project meanwhile. So a start
  checks both again right before the agent is opened, the Team is kept or the
  message is sent, and a plugin's tool right before it runs, after any check of
  another plugin. When the answer is no, the start's count is given back, a
  conversation opened for a message that was never sent is removed unless the
  person has begun to write in it, and the project is not opened again. What has
  already been sent is stopped by the person, not by this.
- **A tick is one permission.** Read is needed for the rest, so taking it away
  takes all of it. Allowing Start work later does not bring Read back: a page that
  was open before Read was taken away would have done that unseen.
- **The desk's own agents are refused.** An agent HarnessDesk runs can load the
  same package as the person's assistant, and would start work from inside work.
  The connection states its process, and the desk walks up from it to the agents
  it started. This stops an accident, not a program that lies about itself, and a
  terminal the person opened under an agent is still the person's.
- **A host with no window says so at once.** Nobody could press Allow there, so
  the call does not wait: it names the command the person runs on that computer
  (`harnessdesk-host assistants`), which asks the same questions in the same
  words. It asks only at a terminal, and the assistant is told to leave it to the
  person. That is a request, not a lock: a program of the same user can open a
  terminal too. Rejected: taking a connected browser as proof that somebody is
  looking.
- **A scripted host says it once.** `HARNESSDESK_ASSISTANTS=1` allows every
  assistant. A host with no window ignores it and says so in its log: it starts
  with a shell's own settings, and nobody would see that everyone is allowed.
  `HARNESSDESK_MCP_MAY_START=1` allowed starts only, does nothing now, and is
  named in the log where it is still set.

## An assistant sets how an agent works, not what it may do — 2026-12-23

An allowed assistant reads the agents, changes what new work on one starts with,
starts an ordinary task and reads its changes. Each of those could carry more
access in with it, so the line is drawn once and used by all of them.

- **Three kinds of setting are an assistant's:** the model, how hard it thinks
  and its speed. A permission can only be moved toward asking more, by the same
  rule a phone is held to (`phonePermissionValues`). Any other kind is the
  person's, including one nobody has placed yet: a setting HarnessDesk cannot
  name says nothing about what it widens. A choice marked with a risk, or one the
  app would confirm first, is refused with the reason.
- **What was agreed is what is read back.** Each value is put to the agent, and
  its answer is what is saved. If a permitted change moves another control onto a
  wider choice, as a model tied to its own approval mode can, the whole change is
  refused. One call's changes are made together or not at all.
- **A task starts as a phone's does.** `run_start` never takes full access, leaves
  out a saved choice that never asks, and checks the conversation it opened. A
  follow-up to a conversation the person has since given more access is refused:
  that access was given to the person's own work.
- **Each start and each further turn counts** against Starts a day, since both
  spend.
- **Signing in is a page, not a method.** With Change settings the assistant asks
  for the app's own sign-in page and learns only that it was asked for. No account name or address
  is in what it reads.
- **The terminal reads all of this and changes none of it.** A command line has no
  page to be allowed on, so `agent set` is refused there.
- **The Lead has none of these methods.** It has its own tools for work, and it
  proposes a setting rather than making one.

## An assistant uses a plugin's tool only where nobody has to be asked — 2026-12-23

A plugin's tool normally runs inside a conversation, and that is where its limits
and the person's answers live. An assistant's call belongs to no conversation, so
the gate every tool passes had no limit to hold it to.

- **What HarnessDesk ships with: reading tools only,** and only from the plugins
  that need a folder and nothing else (Git, files, search, web). The rest look at
  a conversation, a device or a page an agent opened.
- **What the person installed: its own tools,** under what the person agreed to
  when they installed it. Two grants take a plugin out of this: starting agents,
  which would pass by Starts a day, and acting on pull requests, which can merge.
- **A tool that asks first is refused, not queued.** The same answer is given
  when a check another plugin runs would ask. The refusal says to start a task,
  because a task has a page to ask on. Rejected for now: a page for each tool
  call, which would put a second kind of approval in front of the person for work
  a task already does.
- **It runs in a project the person opened,** the one named or the one the window
  shows, and is held to that folder like any other call.
- **Using a tool is not a start.** Starts a day counts work that spends an agent's
  plan.
- **On and off, but never a check off.** A plugin that looks at what agents do
  before they do it can be turned on by an assistant and only turned off by the
  person.
- **Installing is a page,** and asking for it needs Change settings. The source is
  filled in and nothing is read until the person continues, so an assistant
  cannot make the app fetch an address by asking.
- **What a shipped tool reads is screened.** A project folder holds credentials
  beside the code. A file that is one is refused, and a line or a change that
  looks like one is left out and counted. A plugin the person installed is not
  screened: it answers under what the person agreed to.
- **The library is names.** Skills and tool servers belong to the agents and live
  all over the person's home folder, and a server's settings are where its keys
  are. An assistant reads what is there and which agents have it; the words of a
  skill only when the library lists that skill in an open project, and a server's
  settings never. An entry's one-line description is left out too: it comes from
  whichever copy the library read first, which can be one in the home folder.
- **The terminal lists plugins and uses none.** It has no page to be allowed on.

## A phone acts on what it is shown, through the desk's own calls — 2026-12-23

A paired phone could read the work and answer it, and for six ordinary things
it still sent the person back to the desk: adding a word to a running turn,
sending a waiting reply now, stopping a forgotten task, marking a session
unread, reading a review's findings, running a failed check again, and telling
the Lead's worker something. The owner opened the six (`docs/phone-actions.md`).

- **No new way to do any of them.** Each is the call the window already uses,
  reached behind the phone's own lookup of the session or Team, with its
  answer cut for a phone. A second implementation would be a second thing to
  keep right.
- **A phone's version is never the stronger one.** The window's "send now"
  stops a turn for an agent that cannot take words; a phone's leaves the reply
  waiting. Added words join the turn in flight or go nowhere, so a phone never
  starts a turn by adding to one.
- **Once means once, across a restart.** The relay keeps no buffer, so a phone
  that hears nothing asks again. A key the phone made is written down before
  the action and its answer after. A key left without an answer says "look
  before sending again": saying "failed" would have the words sent twice.
- **A stop names the task that was listed.** An agent can use an id again. The
  list hands out a token made from what identifies each task, and a stop whose
  token no longer fits is refused.
- **A check runs again only after its command was shown.** The look is the
  desk's own retry preview, and its token stays at the desk under the phone's
  key. A phone names a check and never sends a command.
- **Rejected:** a switch of its own for these, as the door to a saved Flow
  has. That door starts new work; these act on work the person already has in
  front of them, at the tier its nearest neighbour already needs.
- **Rejected:** findings a phone can decide. Reading is what is wanted before
  a merge; deciding changes what a round may close on, and stays at the desk.

## A phone starts a saved Flow through a door of its own — 2026-12-23

A paired phone could ask this computer for a plan and nothing more. Work that
needed a Flow waited for the person to be back at the desk. The MCP door
already starts a saved Flow carefully, and it was the model: off until the
person turns it on, a count with a refund, attended work, a new Team, and only
the text a catalogue holds.

The phone gets the same care through its own door (`docs/phone-team.md`), not
by passing through that one.

- **Its own switch, count and stamp.** Who started a Run is a fact people act
  on. A phone start recorded as an MCP start would be a false one, and one
  counter for two doors would let either use up the other's day. The Run says
  `via: 'phone'`, with the device the link proved.
- **The phone names a Flow and sends a goal.** It sends no Flow text, seats or
  commands, and the validators refuse the fields. The host reads the saved
  text, previews it as the window does, and keeps the token under the device
  and the request's key.
- **One request, one Run, decided at admission.** The relay keeps no buffer, so
  a phone that hears nothing must be able to send again safely. The key is
  written as starting, and the day's count taken, in one step before anything
  starts; a Run carries the request it was started by, so a desk that stopped
  between the two can still say which it was. A refusal before admission leaves
  the key free, so a Flow edited since the preview is looked at again under the
  same draft. The Run's own stamp is the last word: a key the desk holds no
  record of, on a Run that carries it, answers with that Run. A key forgotten
  after its two days may be used again, so the stamp is read newest first and
  only among Runs started since the key was admitted.
- **A record that cannot be read closes the door.** `phone-starts.json` holds
  the person's choice, the day's count and the keys that were used. A file
  that is there and cannot be read whole says none of the three, so it is not
  treated as a new desk's missing file: the door reads as off whatever the
  launch default says, nothing is admitted or written over it, and the person
  setting the switch is what starts a new record, with the damaged bytes
  copied beside it and the day's count taken from the Runs themselves. The
  new record replaces the file in one step and the record counts as good only
  once that succeeded: a moment with no file would read, after a restart, as
  a desk that never kept one. One key that cannot be read is enough, and so
  is a saved choice that is neither yes nor no, because a key the desk has
  lost is a request it could start twice and a choice it cannot read is not a
  choice never made.
- **A stop names its Run.** The call carries the id of the Run the person was
  looking at, and the door stops that Run and no other. A stop that said only
  the Team had to be tied to a Run by what the desk remembered of its key, and
  each way that memory could be lost (the key forgotten, the record damaged
  and set again, a second key for the same Run) was a way for an old stop to
  reach a later Run. Named, it cannot: with nothing remembered at all, the
  same call still reaches only that Run, and finds it ended. The key is
  still written down with its Run before anything is stopped, kept for its
  two days and never dropped early to make room; past 200 a phone is refused
  another, a key that cannot be written stops nothing, and a key the desk
  still has that stops a Run never starts one. The Run is looked at again
  once the key is written: one that ended by itself is not told to stop. And
  a key is answered only after the stop has returned: a Run that reads
  stopped is asked again, by a new key as by one sent again, so what an
  earlier stop still owed is closed and not reported as done.
- **Rejected:** a second place to keep stop keys, so that a record damaged
  and set again would still know them. Since a stop names its Run, a lost key
  can do nothing to another Run; what it loses is only that the key reads as
  new. A second store would be a second record to damage.
- **Rejected:** writing the stopping request on the Run, to answer for a key
  the desk had lost. It was built and taken out: it kept one request for each
  Run, so a second key for the same Run was lost again.
- **A key lives its two days, no less and no more.** Past them it is not
  found, whether or not the file was written since. Inside them it is never
  dropped to make room: a start that failed keeps its key and gives its place
  in the day back, so the day's count does not bound them, and a phone that
  holds 400 is refused a new one, as stops are.
- **The Flow that starts is the entry the person looked at.** The catalogue's
  entry and its text are read together, at the listing, the preview and the
  start. The start checks the entry's layer and its rules again, not only the
  text: another entry with the same text under the same id is another Flow.
- **Only a Flow that keeps out of the project's own checkout.** A Flow's Goal
  shares the project's checkout unless a role says `isolate`, and a check with
  no writer before it, or with a `cwd`, runs there. The person may have that
  checkout open with work of their own, and they are not there to see it
  change. The door offers only a Flow whose writers work apart, whose checks
  each follow a writer on every route that reaches them, and whose checks name
  no folder; the preview refuses any seat the engine would still open there,
  and reads the writers again from the seating with the engine's own test, so
  a step that may write and is seated to review counts as none. A Flow that
  begins by reading is still offered while its checks come after a writer:
  the rule is about where a check runs, not about what comes first. The engine holds the same line where a
  check runs: in a Run a phone started, a check with no writer's checkout and
  no `base` is refused, and the Run stalls and says why. The door's rule is
  read from the Flow before it starts; the engine's is read from what the Run
  actually did, so neither depends on the other being complete.
- **A result is read from records, and the page says which commit.** A phone
  shows less than a desk, so what it shows must not need checking against a
  transcript. A check counts by its recorded exit status and a review by its
  recorded verdict, each only for the commit the change is on now. An approval
  is the plain word, never whatever word a Flow routes on; and a Run that
  stopped with a round unanswered is not ready, however much was recorded
  before it stopped. A person's step that ended the Run without merging it is
  a decision already made, so the Run is not ready either. And the three
  facts are not enough while the Flow still has work of its own to do. Ready
  was first written as what is left when nothing speaks against it, and each
  case found was taken away: a person's answer the Flow did not list as an
  ending, a round opened with no card yet, an answer that sent the change
  back. It is now said in two cases and in no other: the Run is running and
  the person's step is really open, with an answer that lands the change, or
  the engine settled the Run after an answered round that was not theirs,
  on a last word of an agent's that says the work was finished, or that the
  Flow lists as an ending and that does not refuse.
  Only the step that ended the Run can decline it: an earlier answer the
  Flow went on from declines nothing. A Run that was stopped or stalled is
  never ready: it did not end by itself, and what it still owed cannot be
  told from outside. A table in the tests gives the word for every state,
  kind of last round, card and next step.
- **Rejected:** reading the Flow's rules to say whether a Run that was cut
  short had only the person's step left. It was built and taken out. The
  reading had to follow the engine's routing in a second place, and each
  round found an ending it did not know: a card abandoned behind a rule with
  no condition, a consent answered no, a job that failed. Saying stopped for
  a stopped Run is true, and costs the person one look at the desk.
- **Rejected:** requiring a verdict from every role the Flow declares
  independent. A Flow with a second reader on one branch only would never
  read ready on the other.
- **What a check printed stays on the desk.** A phone reads whether a check
  passed, its exit status, its commit and its command; the output is in the
  desk's own evidence and on the Run's page in the window. Output is the one
  text here that neither the person nor the Flow's author wrote, and each way
  of cleaning it for a phone left a way through: a value cut from its name,
  a secret over two lines, a shape no pattern knew. A check's command is
  still offered only when it reaches the phone exactly as it will run, by the
  phone's own text cleaning and by the desk's credential screen together. A
  Flow's id is a file's name, so a Flow whose name would not be sent whole is
  not listed.
- **A secret's value is read whole or to the end of its line.** The cleaning
  named the shapes of a value and hid what matched; a quoted cookie, a scheme
  word before a credential and a quote that never closed each got past a
  shape. It is turned round: two shapes are read whole (a string in quotes
  that closes, a plain run), each only where it ends its line or stops at a
  separator, and everything else takes the rest of its line. A line loses its
  end more often than before, on a phone and in a search hit, and that is the
  price.
- **Rejected:** forcing every seat of a phone start into its own checkout,
  whatever the Flow says. A reviewer must read the writer's commit, which the
  engine arranges from the Flow's own roles; a second rule beside it would be a
  second place to get that wrong.
- **Rejected:** letting the same key retry after a failed start. The answer a
  key got would then depend on when it was asked.
- **Rejected:** a `readOnly` refusal code. The link refuses a phone without the
  tier before the host sees the call, so the host has nothing to answer.
- **Not yet:** merging from a phone. The merge stays at the desk.

## A removed phone is told in the desk's own words — 2026-12-23

Removing a phone at the desk closed its open session with code 4423 and said
nothing else. Nearby that is enough: the socket is the desk's own, so the code
is the desk's word, and the phone says "This phone was removed". Through the
relay it is not. A relay closes a phone's socket with codes of its own, and a
phone that took 4423 from that route as the desk's word would be taking the
relay's. So it could only say that it was no longer linked, and it went on
trying a computer that would never answer it again.

- **The desk says it before it closes.** A session that is signed in gets the
  sealed `error` message with `reason: 'removed'`, the same message a removed
  phone already gets when it signs in again, and then the close with 4423. The
  message is end to end, so no route can say it for the desk.
- **Nothing else is sent from that moment.** What was waiting its turn to go
  to that phone is dropped, and nothing more is taken for it, so the words
  are the next thing it reads: a removed phone is not served for the second
  the close may take.
- **The close never waits on the words for long.** They go behind the one
  frame that may already be on its way for at most a second, and are not
  weighed against the send budget. A phone that cannot take them is still
  closed as removed.
- **The account's unlink comes after, and waits for the socket to end.** The
  unlink makes the relay end the phone's socket itself, with its own close and
  no words. Sent as soon as the desk's words were written, it could overtake
  them: a test with an account that unlinks at once showed the phone hearing
  the relay's close first. So `revoke` returns only when the phone's socket is
  known to have ended, by the socket's own end nearby and by the relay's
  `gone` through the relay, which the relay already sends for a socket the
  desk closed. It waits two seconds at most; a relay that never says it, or a
  phone that never answers the close, does not hold the removal.
- **Rejected:** a fixed pause before the unlink. It guesses how long a line
  takes, and is too long on a good one and too short on a bad one.
- **It is not a refusal.** The desk's own removal is not recorded in the list
  of sign-ins it refused; that list is for phones that came and were turned
  away.
- **Rejected:** a new message for it. The phone already reads this one, and a
  second way to say the same thing is a second thing to keep in step with the
  app.

## The desk comes back within seconds of its relay, and still backs off when turned away — 2026-12-23

After each failed try the desk waited a random part of a ceiling that doubled
to five minutes, whatever the failure was. Measured after a one-minute relay
outage: 8 of 20 desks took more than 30 seconds to return, the longest 102. A
person who walks back to a phone finds the computer missing for no reason they
can see.

- **Two waits, by what the failure says.** A relay that is away (no answer, a
  timeout, a 5xx, a socket that had lasted and dropped, a room that never says
  `ready`) is tried again within 15 seconds at most. A desk that was heard and
  turned away (a 4xx at the door, a close for what the desk itself sent, the
  one retry after a refused token) keeps the five-minute ceiling: coming back
  sooner changes nothing, and it would only send the same thing again.
- **A socket that did not last keeps climbing.** Let in and dropped again
  within half a minute is a desk on a bad line. Each round has the relay tell
  every waiting phone that the computer is here and then away, so at a short
  ceiling the computer would flicker for everyone watching.
- **The long wait counts only what was held off.** One count of failures for
  both waits meant an outage raised the long ceiling too: after a minute away,
  the first drop of a link that had just returned waited up to five minutes
  (measured: 68 of 80 returns over 30 seconds). A try that failed because the
  relay was away says nothing about a relay that turns the desk away. So the
  long ceiling doubles with held-off tries alone, from one second; a desk on
  a bad line still climbs it, and one drop after an outage does not start at
  the top. The short wait and what the desk shows as unreachable still count
  every failed try.
- **A wait that is asked for is obeyed.** The relay itself never sends
  `Retry-After`; the network in front of it can. It is obeyed up to five
  minutes, over a random wait that would have been shorter. The account
  service counts tries by the minute, so told it has had too many, the desk
  waits that minute out.
- **Fifteen seconds was agreed with the relay's side.** A try is two requests,
  each desk has a room of its own, and the relay has no rate limit and no
  database: N desks returning inside 15 seconds is ordinary traffic for it.
- **The account's trouble is not the relay's.** When the account cannot give
  the desk its credentials, the long wait stays. A short one would have every
  desk asking the account every few seconds while it is down.
- **A computer that is offline is not an account that is down.** The desk's
  account token lasts an hour, so an outage of the computer's own network can
  end with the token run out, and the first thing the desk then needs is the
  account. Its request cannot leave the computer, and that counted as the
  account's trouble: measured after a ten-minute outage, 36 of 40 desks took
  over 30 seconds to return. A request that failed before it could reach any
  server (no name, no route, nobody listening, no connection in time) asked
  nobody, so it is tried again within the 15 seconds of a relay that is away
  and does not raise the long wait. A request that may have been sent and got
  no answer (a reset, the request's own ten-second limit) waits at most 20
  seconds: the account may be busy or waking, so it is not asked every few
  seconds, but nobody said no, and five minutes away after one slow answer
  is five minutes nobody asked for. It was a minute at first; measured with
  the internet out behind a working router for ten minutes, 13 of 40 desks
  then took over 30 seconds to return, and that case is an ordinary one.
  Twenty seconds asks a silent account more often for each desk (about 1.7
  times, by a simulation of the waits), and most of those requests never
  leave a computer whose internet is what is out. Those tries are counted by themselves
  and start over when the account answers: counted with the tries that were
  turned away, ten silent minutes left the first dropped socket after the
  return waiting up to five minutes (measured: 35 of 40 over 30 seconds).
  Anything the account answered keeps the long wait, or the time the answer
  asked for when that is longer.
- **Still random.** The wait is a random part of the ceiling, so the desks of
  one relay spread over those 15 seconds when it returns.
- **Rejected:** one shorter ceiling for everything. It fixes the return and
  makes a refused desk a nuisance.
- **Rejected:** starting the wait over as soon as the relay answers anything.
  A relay that answers no is not back.

## A paired device has a kind, and the button decides it — 2026-12-23

Everything that paired was a phone: one table of calls, and the person's
default grants. A web page that follows a Team's work has to pair too, and it
must not get a phone's reach. Its page is served by the account's site, so its
promise is weaker than an app's.

A device now has a kind (`docs/device-kinds.md`). The first two are a phone and
a browser that only reads.

- **The button decides, not the device.** The kind is kept beside the code's
  one-time secret and written on the device when it pairs. A device may say
  what it is, and that can only get it refused: the claim is compared after the
  secret matches and before the code is spent, so a wrong device costs the
  right one nothing. A kind taken from the device's own word would be a grant
  the device gives itself.
- **A grant is not enough.** A browser holds `read`, and many of a phone's
  calls are reads: a conversation, the Lead's thread, the dashboard. So each
  kind has a table of its own, chosen per call, and a ceiling no caller and no
  restored file passes.
- **A browser is sent what is named.** Its view of the work is built field by
  field, never by taking the phone's snapshot and leaving things out. A field
  added to the snapshot later reaches no browser by being forgotten.
- **Phones stay in the list an older build reads.** A build from before kinds
  takes every entry of `devices` for a phone. Other devices are in a second
  list, which such a build never reads and drops when it rewrites the file. A
  downgrade forgets browsers. It can never promote one.
- **A browser lives by its account link.** It has no way in but the relay, and
  the desk holds it to that: on this network a browser's link pairs nothing
  and a paired browser does not sign in. So the desk drops it when the account
  ends its link or this computer signs out, however the desk comes to hear of
  either. A phone keeps its pairing on this network, as before.
- **Pairing again cannot change a kind.** A device already paired as one kind
  that shows a code of another is refused before the code is spent. Otherwise
  a phone handed a browser's link would lose its grants at one press of Allow,
  and a browser's key on a phone's code would become a phone.
- **Rejected:** one live code per kind. Two codes on screen at once is a
  second thing to explain, and the page already says "replaced".
- **Rejected:** recording a wrong claim for the person. It is a page or an app
  opened on the wrong link, the code names its kind, and the code still works.
- **Rejected:** telling a device of an unknown kind it is not paired. It would
  delete a key that is still good on the build that made it.

## An assistant elsewhere is a paired device, and one list holds both — 2026-12-23

An assistant on this computer is a program that speaks to the desk's own socket.
One used on the web, or in an app of its own, runs on another company's servers.
It needs a way in from outside, and it cannot keep a key: the account's service
keeps one for it and can read what passes.

- **It is a third kind of device, not a second door.** Pairing, the one-time
  code, the ceiling, removal and the account link were already right for a
  browser that only reads. A grant kept anywhere else would be a second answer
  to "what may it do".
- **The person sees one list.** Settings › Permissions › Assistants shows both,
  with the same page, ticks, words and daily number. A chip says which came
  through the account. Two places to look is how one gets forgotten.
- **The same name opens nothing.** A program's name is what it says of itself.
  An answer given to one on this computer does not cover one from the account.
- **It is told four kinds of words.** Project names, Flow names, a Team's goal
  and a Run's state. The answers are built from that list and the page the
  person allows it on says it, in the same words as the data boundaries. A test
  compares the list with what is sent, so a wider answer has to be a decision.
- **What a Run waits for is a number.** The question itself can hold a command
  or code, so it is read on the desk or the phone.
- **Start work is a tick on its own page**, off, and not the phones' switch. It
  covers saved Flows only, and its starts come out of the assistants' one number.
- **Rejected:** using a browser's kind with one more grant. The ceiling would
  then rest on who asked, and a browser would be one mistake from starting work.
- **Rejected:** a match code on both screens. The person has just pasted a
  one-time code into a page signed in to their own account, and a second one
  would prove the same thing.
- **Rejected:** a switch for all of them. Each is allowed, changed and removed by
  itself, and none is there until the person makes a code.
- **The row waits for the account to say it can.** `GET /v1/desk/account` says
  `assistants: true` where the service makes these codes, and Settings shows
  **Connect an assistant** only then. A build that carries the row can ship before
  the service does, and a desk signed in to a service that has it shows it with
  no switch. Rejected: a greyed row, or one that says "not available yet". It
  would tell everyone about something nobody can use.
- **Not yet:** allowing an assistant from the phone, and stopping a Run from one.

## A dialog is one sheet, and its second button has one look — 2026-12-23

This amends the dialog footer rule above ("A dialog footer has one filled
button"). Measured across the 53 dialogs the preview opens, a dialog was three
bands: a head with a rule under it, the body, and a grey footer. A question of
one sentence stood 248px tall, and most of that was frame. Its content stood
24px in while its close button's cross stood 31px in. The answer beside the act
was words alone, a grey plate or a drawn frame, depending on who wrote the
dialog.

A dialog is now one sheet with 20px inside every edge, and only space separates
its parts. The same question stands 174px tall. A line appears only where the
body is cut by scrolling, which is the one place a line says something: there is
more. It is tied to the scroll itself, so it needs no script, and it is there
too when the person asks for less motion.

Every answer that is not the act is the same grey plate, in a dialog and in an
approval. The footer no longer restyles a button it holds, so a `secondary`
looks the same wherever it stands, and the audit refuses the other two looks.

- **Kept:** one filled act in every footer, a filled lone button, and the soft
  red for a page's own remove action.
- **Followed:** the command palette reads the same inset, so it is 20px too. Its
  picked row now stands 10px from both sides; it was cut 4px by its own scroller
  on the left and stood 30px in on the right.
- **Kept:** the rule under the head of a sheet of panes. Its panes run from that
  line, and without it their divider would start in mid-air.
- **Rejected:** a line over the buttons in every dialog. It divides a short
  question for nothing, and then says nothing when there really is more below.

## A button's place says its height, and its box says its icon — 2026-12-23

Every button in the app was drawn on one sheet and measured. The buttons
themselves agreed. What did not was the row each stood in: the act at the top of
a page was 32, 28 or 26 tall depending on the page and stood before the filter on
some and after it on others; one tool row mixed 28 and 26; and about sixty icon
buttons passed an icon size of their own, so the same square held 11, 12, 13, 14,
15 or 16. The small × had twelve looks and the ⋯ fourteen.

- **One height per place.** 32 at the top of a page, in a dialog and in a form;
  28 in a tool row; 24 in a row, a card, a notice or a chip. The page action's
  own 26px size is gone: it was made to match tabs that were themselves the odd
  ones, and the tabs are 28 now.
- **The same height is the same painted height.** A filled button has a clear
  border, and its fill stopped inside it: black drew 30 beside an outline's 32.
  The three filled kinds (`default`, `danger`, `secondary`) now paint to the edge
  of the box. Hover plates keep the inset; they never stand beside an edge at rest.
- **The box picks the glyph.** 16 in 32 and 28, 14 in 24, set in `Button`. A
  screen passes an icon and no number. Rejected: a lint for wrong numbers, which
  keeps the number in sixty places and argues about each. The sidebar is the one
  exception: its rows draw 16 in 24, so the tools beside Projects do too, and
  stand on the rows' own trailing line.
- **The page's act is last, filled, and flush right.** The eye goes to one place
  for it on every page. What is not the page's purpose (Refresh, a way back, Stop
  run…) says `quiet` and stays an outline there. Rejected: filled for every
  action in that slot, which made Refresh the loudest thing on the Dashboard.
- **One × and one ⋯ for each kind of place.** A bar's are 28 and ink; a row's are
  24 and grey, because a list of cards should not be a column of dark dots.

## The Lead shows limits and leaves costs to Usage — 2026-12-23

A person deciding whether to approve a plan or accept a result needs the work
and its evidence. An amount beside each reply or result reads as a bill for
that reply, and the person has no decision to make about it there. Dashboard
and Usage are where the desk reports cost.

- **The person sets a spending limit.** It starts Off. A set limit earns an
  allowance in the plan and Limits rail, a notice at 80%, and a stop at the
  limit. An unreadable worker cost holds work when the desk needs it to
  enforce that limit.
- **Work with the limit Off can continue when a worker's cost is unreadable.**
  The desk still records the costs it can verify. Reviews, checks and the
  person's decision still govern acceptance and publication. The round
  allowance, deadline, project withdrawal and the person's Stop still apply.
- **Unresolved effects still hold work.** An incomplete record, an overflowing
  ledger or a Lead request with an uncertain outcome still holds or stops the
  goal. A start that may already have created a run blocks the next start
  until the desk can reconcile it. Sending another could create duplicate work.
- **A failure sentence says what happened and what to do.** It no longer says
  what the try cost, which the 2026-12-10 entry on failed requests had it do.
  The ledger counts each try as before.
- **A limit set while workers run is checked at once.** Whether it is set in
  Settings, in the goal's Limits or with a card, the desk starts reading their
  cost as it is saved, so a cost it cannot read stops the goal then, not at
  the next reading. Nothing waits for that reading, the person's Stop least
  of all.
- **Turning the limit Off releases what only the limit held.** A thread that
  waited because a cost was unreadable goes on, and a message left unanswered
  keeps its Resume, since saving a setting should not itself send a model
  request. A goal already stopped at a limit stays stopped, and its line keeps
  saying the limit stopped it.
- **An older desk may not open what this one writes.** With the limit Off the
  ledger can record a round while a cost is unreadable, which an older desk's
  replay refuses. Journals are read forward only, as the 2026-11-11 entry on
  reminder wakes decided. Rejected: marking such records so an older desk
  could read them (its strict parser refuses keys it does not know either).

## Team pages say each state one way — 2026-12-23

The Team pages were drawn side by side and read as one set. The same fact had a
different look on each. *Working* was a pulsing ring round a card, a blue chip, a
green dot, a tinted plate and a word; a finished step wore a badge, a finished
card a chip and a finished Seat a line of text. Five board columns each had a
colour of their own, and an empty one was a grey rail with a button on it. The
Run's graph shrank to fit its pane, so a long Flow was read at 60%.

- **One mark for each state, everywhere.** A turning ring while it works, an
  orange dot when it waits on the person, a check when it is done, a red dot when
  it failed, plain words for the rest (`StateMark`). Rejected: a chip for each,
  which puts twelve filled plates on a page whose subject is twelve names.
- **One frame on the page, on the step at work.** Deep blue with a soft band
  outside it, or orange when the step waits on the person. The owner asked for the
  deeper blue: it is the one thing on Work that should be found without reading.
  Every other card is flat, with a hairline border.
- **The drawing never shrinks.** Steps keep their reading size and the road folds
  onto a new line when the pane is full, so nothing on Work zooms or pans.
  Rejected: fitting the whole Flow into the pane (unreadable past five steps) and
  one line that scrolls sideways (the step at work can be off the edge).
- **A card's place means its order and nothing else.** The first build let a
  second row start wherever its lines suited, and the owner asked what the offset
  stood for. It stood for nothing, so it went: a new line starts at the left, and
  a branch stands under the step it leaves.
- **A word on a line only where there is a choice.** *Done* on every arrow of a
  straight Flow says what the arrow does.
- **A board column is a place, not a category.** Columns lost their colours and
  their dots. Those with cards share the width; one without is its name and a
  zero, and opens nothing, because there is nothing in it.
- **A board card leads with its title, then who has it, then how long.** Its
  number is an aside, and what it asks of the person stands under the title in
  words. The tag, the priority chip and the clock are gone from it.
- **A mark says who, once.** The agent's own mark at 16px stands before its name,
  with no tile behind it; faces keep their tile where the face is the subject.
- **The Receipt opens on its own words.** What finished is the page's first
  paragraph, not a card with a heading over it.

## Eight things a walk through the whole app found — 2026-12-24

A walk through every page of a packed build, in both themes, with scripted
agents. Each piece had passed on its own board; what was left showed only where
two pieces met.

- **New Team draws its Flow the way the Team page does.** The dialog kept the old
  editing canvas, which cut the drawing at both sides and left half a frame of
  nothing under it. Rejected: fitting that canvas to the dialog, which shrinks a
  long Flow past reading. The pickers are a list above the drawing, so a card
  holds a name and never a form.
- **A Run's state has one word on every page.** Run history said *Running* while
  the panel said *Needs you*, and *Settled* where the rest of the app says
  *Done*. The words live in `lib/run-state.ts`, and a Run that waits on the
  person says so wherever it is listed.
- **A choice of one is a fact, not a control.** An agent with a single mode drew a
  grey chip in one place and a menu's shape in another. It is now the mark and
  the word its menu would have, with no chevron (`ComposerFact`).
- **In a narrow head the name outlasts the rest.** Split chat cut names to two
  letters to keep a permission in full. The permission is said in two words there
  and whole on hover, and the model gives way before the name does.
- **The full record wears the marks the rest of the page wears.** It had its own
  glyphs, a tag for each kind and a grey plate that touched the words. The kind is
  now a word on the second line, and the plate stands 8px clear of the text.
- **The line over a list wraps as one thing.** The jobs list left its menu alone on
  a second line. The filter, the states and the menu are one shared part now
  (`PanelFilterBar`), where the states and the menu move together.
- **A person never reads a wire word.** *landed*, *writer* and their kin are
  spelled as names wherever a step, a role or an answer is shown.

## The Lead runs on a signed-in agent — 2026-12-24

The Lead needed a model key, so a person who had signed in to an agent still met a key
form on its first page. It now runs on an agent signed in on the computer, and a key is one way
among others.

- **The loop, the gate and the journal stay the desk's.** An agent only answers the
  requests the provider used to answer. When it calls a tool the call waits, and the
  desk checks, records and runs it as before. Rejected: giving the agent the desk's
  tools directly as a tool server. That is a second path for permissions and recovery,
  and the desk could no longer say what the Lead did.
- **Only an agent that can be held to managing may run it.** No shell, files, web or
  tool server, read back from the agent's own answer before a word is sent, and one
  step outside ends the session. An agent that can't be held is listed greyed out with
  the reason, and can still work for the Lead.
- **An agent's own program answers, each held in its own adapter.** Codex and Claude are the
  two that can be held so far. Rejected: reading an agent's sign-in and calling its
  service from the desk, which would hand the desk a sign-in that isn't its own.
- **An agent runs the Lead on its sign-in, never on a key.** Its program gets only the
  machine's own variables and where its sign-in is, so choosing an agent can't quietly be
  billed to a key. Rejected: letting the agent decide as it does in a terminal, and taking
  out the names we know, because that list is never complete.
- **One agent, not one account.** When it runs out, another vendor's agent takes over.
  Rejected: switching to a second account of the same agent. An agent of the same brand
  that was added by itself has a switch of its own: a brand is a name anybody can write.
- **Nobody there, nobody works, until the person says so for that agent.** The question is
  asked once, when it first matters, and is off until answered. A rule that always allows
  something does not count as an answer. Rejected: one switch for everything, which
  would allow an agent the person never thought about.
- **One Lead for every project.** Rejected: one for each project. The person would have
  to remember which one to ask, and nothing would see across them.

## Finished work says what is shown, line by line — 2026-12-24

"Done" was the worker's own word. The Lead now writes down what the person asked for as
short lines before the work starts, and the desk finds out which of them hold.

- **Only the desk writes a mark.** The Lead writes the lines and may ask for a try. It
  can't choose the command, tick a line or take one away. The rule holds in the wire,
  not in its instructions.
- **A tick means the desk's own record or the person's word.** Another agent's opinion is
  a speech bubble under its name and is counted apart. Rejected: counting two agents
  that agree as proof.
- **A mark belongs to one version of the files.** An agent's chat usually leaves its work
  uncommitted, so the version is the commit plus the changes on top of it. Any later change
  makes the mark old.
- **Nothing shown is said, with a way to find out.** *Not shown* and *Not checked* carry
  their buttons. Rejected: leaving such lines out, which reads as done.
- **Pictures are not in it yet.** A line about how something looks is the person's to
  judge.

## The Lead's page is a conversation and one list — 2026-12-24

- **The first page asks what to do**, with the agent that will answer beside Send. The key
  form, the context gauge, cache figures and the money block are gone from the screens.
- **The rail is one list of work** in four groups, and is there only while there is work.
  Goal, Plan, Workers and Limits were four cards about one thing.
- **Unasked work is said in plain words**: Off, Just note it, Do it.
- **The morning summary is on by default.** The desk makes it from its own records, so it
  costs nothing. It says nothing on a day with nothing to say.

## After a reset the desk goes on only with a yes — 2026-12-25

A conversation that ran out went on by itself when its allowance came back: at three in the
morning, on a card nobody had answered, in a project the person had put down. When an
agent works without them is the person's to decide, and the desk already had a switch for
it, for the Lead alone.

- **Three things are a yes.** "Wait until reset" on the card, for that one reset; the
  person being there; and **Work when I'm away** for that agent. Without one the desk
  sends nothing and asks, with Continue first. Rejected: asking every time. A person who
  is there, or who said to wait, has already answered.
- **A rule is not a yes for when nobody is there.** "Wait until it resets" says what to do
  about a limit, for every conversation from then on; it was not an answer about this
  night. It still means wait: what it no longer means is starting unasked. The same holds
  for the Lead, where no saved permission stands in for the switch.
- **One switch, with the Lead off as well.** It is on the agent's own page beside what
  happens when an account runs out, and on the Lead's. Rejected: a second switch for
  ordinary chats, which would be two answers to one question.
- **Being there is using a window.** A window says so at most once a minute, while it is
  used, and nothing of it is kept. An open window nobody touches is not somebody there,
  nor is one where a card opened and took the focus.
- **Only the account that ran out goes on by itself.** With somebody else signed in when
  the reset comes, the desk asks: whoever is there, whatever the switch says, and also
  under the rule. One function decides (`carry-on/same-account.ts`), and every path that
  sends asks it last: the reset, Continue, the Lead's own chats, and a message of the
  Lead's that waited behind a running turn. It says yes for the same account, and for an
  agent that has none to tell, then and now. Not known, then or now, is a no: an agent
  that could not say, a sign-in that changed while it was being read, and an agent that
  shows the last account it knew because it can't read who is signed in. An agent that
  never names its account goes on while it says the same. The desk keeps digests to tell
  accounts apart, never a name.
- **Who ran out is read as the turn ends,** before the meter or anything else is waited
  for. Whoever signs in a moment later is somebody else.
- **Continue is for the account signed in when it is pressed,** and the record keeps that
  one. So is "Wait until reset". An agent at rest may name its account only once a
  conversation is open; for Continue it is that one.
- **To the Lead, the person's word on a chat names that chat.** The account is read as
  the message comes in, not when the Lead gets to it. It counts when the message names
  the chat by its handle, or picks an answer that starts it to a question of the Lead's
  that names it; "Stop" is no word on the account. After any other message the chat
  still belongs to the account that ran out: the Lead may send it on with that one, and
  with another it is refused and has to ask, by name. Rejected: letting the Lead say
  which message was about which chat. That is the mistake this is here for.
- **It holds until the chat has worked again.** The chat itself is asked, at the last look,
  whether a turn has gone well since: the Lead does not hear of one while the person holds
  the chat, after the request is over, or while it is off. Nothing else ends it. The end of
  a request, a Stop, a message the desk refused, one it could not confirm, and another
  failure on top all say nothing about the account. Sending a queue on that stopped over
  the account is no word on it either: the person tells the Lead, or writes in the chat
  themselves.
- **What is left is the moment between the look and the send.** A sign-in that changes in
  those few milliseconds goes unseen. Rejected: holding the account still for the send. An
  agent's sign-in is its own, and the desk can't lock it.
- **A name is all the desk reads.** "Leave web-opus-2 alone" names the chat too, and counts.
  The desk does not guess at what a message means; the Lead reads that.
- **An answer is to one question.** A conversation that went on and ran out again asks anew,
  and an answer still on its way to the question before is refused. A box ticked before
  the reset is not a rule after it.
- **A wait an older version left behind is asked about.** It does not say who chose it, nor
  which account ran out. Only an agent with no account to tell goes on.
- **A throttle's pause is not a reset.** A minute or five after "too many requests", the
  same turn is tried again; no allowance came back and no new work starts.

## A second account is picked by hand — 2026-12-25

A limit's rule could be "Switch to another account", and the card offered that account
first, with a box that made it the rule. The desk then spent one of a person's accounts
after another by itself. Which account does the work is the person's to say, each time.

- **The list, not the first answer.** The card offers another agent first, or the reset
  when there is none. The agent's other accounts are behind the link, last. Rejected:
  leaving them off the card. The person may well want that one, and it is the only
  choice that keeps the thread.
- **No "always" for it, anywhere.** Not on the card, not for the desk, not for one agent.
  While the box is ticked, its row says why it can't be picked. The host holds the same
  line: a pick of another account never writes a rule, whatever a window asks for.
- **An agent stands for one account.** The first signed in, in the person's order: when it
  is out, the agent is. Two moves in a row would otherwise come back to the first agent's
  second account, and of two accounts elsewhere the one that resets sooner would be taken.
  A signed-out account does give way to the next: it isn't one the person uses.
- **It holds for every agent alike.** The desk compares the two accounts' agent and
  nothing else, so no agent is named and none is an exception.
- **"Continue with another agent" is a rule of its own.** It used to be the second half
  of switching accounts, and came after waiting when the reset was within five hours. It
  now does what it says. While nobody is there it hands work only to an agent that may
  work then.
- **A saved rule falls back to asking.** The desk reads an old "switch" as Ask me, for the
  desk and for each agent, and says so once in the bell. Rejected: reading it as
  "Continue with another agent". Work would go to a company the person never chose for it.
- **New chats stay where the person put them.** An account that ran out used to move
  the default to the next one. The banner over a stopped chat offers another agent, not
  another account.
