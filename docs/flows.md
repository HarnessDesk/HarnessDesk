# Flows

A room is a shared board with a **human referee**: somebody decides who does
what, moves work between agents, reads results, and takes the irreversible
steps. A **flow** is that referee's policy written down instead of performed —
a named set of roles, the rules that move work between them, and the seeding
prompt each role is handed — so a team of agents can run a full loop (do the
work → have it reviewed → act on the verdict → repeat until it passes) with the
person choosing exactly which steps stay theirs.

It configures the third way of cooperating in
[docs/multi-agent.md](multi-agent.md) §1. It is not a fourth.

---

## Where a flow lives

```
.harnessdesk/
  flows/
    fix-and-review.yml
    comparison.yml
```

In the repository it serves, which is a decision rather than a detail. A flow
there is versioned with the code it governs, reviewed like code, diffed when it
changes, and shared by everyone who clones — which is the difference between a
team habit and a team tool. It also means a flow can be **proposed in a pull
request**, which is the right way for a team to change how its agents work.

A flow can also be started from text that was never written to disk. The file
is the shareable form.

**Across projects.** The catalogue resolves each id in this order.

1. The project's own Flow
2. Your personal Flow
3. An installed plugin's Flow
4. A built-in Flow

The winning entry lists what it shadows. A broken winner stays visible. Two
plugins offering the same id produce one unavailable choice naming the
conflict. Neither registration order nor a built-in of that name decides it.
An inactive provider can leave an unavailable row while the desk remembers
its description in memory. After restart the desk rebuilds this layer from
current contributions.

Plugin templates are read-only. Choose **View source**, then **Customize…**.
Choose **For this project** or **For you** and a file name. The desk checks
the selected project, source and provider again while copying. Edit the
saved file independently. Its job and consent roles still require the
providers they name.

Who sits is not part of a template's steps. **New Team** lets you choose each
seat's agent, model and effort for one Run, in the grammar of a role's
`seats:` and without changing how many seats a step has. The choice travels
beside the unchanged text: the preview token covers it, the Run records it,
and it holds after a restart. Any other change still needs a copy.

An installed plugin's tools need a seat that may do what the plugin was
granted: **Merge** for running programs, operating apps, acting on pull
requests and issues, reaching the network or starting agents, **Edit** for
changing files. A refused call names the plugin and the power. The preview of
a plugin's Flow says the same before Start, as a warning, for each step whose
grant is below that.

## A release with a job and a decision

The [release fixture](../packages/server/test/fixtures/acme-release/index.js)
packs a small ZIP. The second job issues a local test receipt without a
network request. Only after that job succeeds does an Agent receive the
archive facts and receipt.

```yaml
version: 2
name: Test release
budget: { rounds: 6, without-progress: 4 }
roles:
  archive: { kind: job, job: { plugin: acme-release, kind: archive, input: {} } }
  approve: { kind: consent, consent: { plugin: acme-release, action: upload-testing, for: upload, details: { build: { $ref: steps.archive.result.build } } } }
  upload: { kind: job, job: { plugin: acme-release, kind: upload, input: { build: { $ref: steps.archive.result.build }, archive: { $ref: steps.archive.result.archive } } } }
  notes: { kind: agent, uses: researcher }
seed: { role: archive, title: Archive build }
rules:
  - { on: archive, when: { every: [succeeded] }, then: { role: approve, title: Approve upload } }
  - { on: approve, when: { every: [yes] }, then: { role: upload, title: Upload for testing } }
  - { on: upload, when: { every: [succeeded] }, then: { role: notes, title: Report the receipt } }
complete: { notes: [gathered] }
```

A version 2 `job` selects a plugin and registered job kind. Its input must
resolve to a JSON object. A `consent` selects a declared action, a flat map
of scalar details and exactly one target job of that plugin. The sole exit
is `yes`, and the target cannot be the seed or have another incoming route.
The job provider declares which action the job requires. A Flow must put
that consent immediately before the job. The question uses values from
the job input. Any matching fields in `details` must agree with that input.
Both kinds open one host-owned card and use no Agent seat. Optional
`timeout` values are whole seconds from 1 to 1,209,600. Defaults are one hour
for a job and one day for consent.

Use a single-key object such as `{ $ref: inputs.channel }` for a declared
Flow input or `{ $ref: steps.archive.result.build }` for a result field.
A reference replaces the whole value and preserves its JSON type. The job
must be an unambiguous predecessor on every route. The desk resolves the
actual dependency chain for this card and requires exactly one matching
successful job. Missing fields, unsafe keys, oversized data and ambiguous
results stop dispatch. Values inside results are never evaluated as further
references. Preview shows unresolved fields and the desk validates the final
input again before starting. An artifact reference conveys no access to
another plugin's bytes.

Preview shows how the project's action policy applies at the consent card,
including the date of a standing answer when recorded.

| Mode | What happens |
| --- | --- |
| Off | The desk refuses the step and stops the Run. |
| Observe | The desk records the observation and stops without running the target. |
| Ask | Review the action, resolved input, deadline and reversibility. Choose Allow once or Refuse. From now on appears only for eligible actions. |
| Act | The desk records approval and proceeds without a question. |

Act and From now on require the plugin to offer standing approval and the
action to be undoable or private. Observe requires an undoable action. An ineligible mode falls back to Ask. Irreversible public actions,
including production releases and public posts, cannot receive standing
approval. A refusal, expiry, withdrawal or decision that cannot be recorded
ends this attempt. No answer stops the Run. A recorded yes can authorize
only that target with that input, once. History cannot authorize a retry.

A job may route `succeeded` or send `failed` to a diagnostic Agent. Cancellation,
interruption and expiry cannot open a successor. After a restart the desk
can finish recording a known result. It never automatically repeats a job
or spends a past answer. Inspect uncertain work and check the destination
before starting a fresh Run. A replacement provider needs a fresh preview.

Triggers that admit forks cannot use a Flow with jobs because the desk cannot
guarantee read-only execution. A new firing during an opening or active host
step stops the prior work and asks for attention, preventing overlapping
jobs or questions.

---

## The model, in one paragraph

A **role** is who does a kind of work. A **round** is N sibling cards of one
role, opened together, where N is that role's `count`. A **rule** fires when a
round finishes, reads its outcomes, and opens a round of another role that
*depends on* the one that ended — which is how the finished round's context
packages reach the new one, because the board already hands a claimant
everything its dependencies left behind. A round that matches no rule ends the
run.

That makes this a **statechart** — states, transitions, guards — and not a
pipeline. n8n, Node-RED and Zapier are data-flow graphs: a payload travels
along edges through transforming nodes, and the graph is a DAG. Here a node is
a round of work held by a role, an edge is a rule with a guard, and it loops:
review sends work back to fix, which comes back to review.

---

## The file

```yaml
# Anything after a # is a comment, and the file is yours to write by hand.
name: Fix and review
description: One fixer, three reviewers, and the merge stays yours.

# What the person fills in when they start it. Every {{slot}} in a template
# is one of these or a built-in (below).
inputs:
  work:
    label: What to fix
    default: ""

# Seconds one `await_work` call blocks before it answers "nothing yet". A seat
# loops on that answer inside its one turn, so this is how often it says so —
# not how long it may wait. Optional; 240 by default.
wait: 240

roles:
  fixer:
    kind: agent                       # agent | person | check
    seat: cursor=gpt-5.3-codex/xhigh  # runtime[=model][/effort][+thinking]
    count: 1                          # how many cards a round of this opens
    permission: publish               # read | publish | merge
    outcomes: [published, cannot]     # the only words it may answer
    order: |
      What this role is for, in your words. The loop scaffolding and the git
      rules are generated around it, so this is only the brief.

  reviewer:
    kind: agent
    seat: cursor=gemini-3.8-flash/high
    count: 3
    permission: read
    outcomes: [approve, request-changes]

  referee:
    kind: person                      # a step the human takes
    outcomes: [merged, dropped]       # answered from the card's own menu

seed:
  role: fixer
  title: "{{work}}"
  detail: |
    {{work}}

rules:
  # Tried in file order; the FIRST match fires. So the unhappy branch is
  # written first: one reviewer asking for changes sends the work back however
  # many approved.
  - id: review-it
    on: fixer
    when: { every: published }
    then:
      role: reviewer
      title: "Review round {{round}} — {{n}} of {{count}}"

  - id: fix-again
    on: reviewer
    when: { any: request-changes }
    then: { role: fixer, title: "Answer round {{round}}'s reviews" }

  - id: hand-to-the-person
    on: reviewer
    when: { every: approve }
    then: { role: referee, title: "Merge it — every reviewer approved" }

# Where a visual builder keeps node positions. The engine never reads it.
layout:
  fixer: { x: 40, y: 40 }
```

### Roles

| key | what it is |
| --- | --- |
| `kind` | `agent` seats a conversation. `person` opens a card addressed to you. `check` runs a command. |
| `seat` | `runtime[=model][/effort][+thinking]`, or a **list** of them — one per card of the round, which is how a race runs two different models. Required for `agent`, refused for the others. The effort words are the runtime's own; one it does not offer is refused before any seat opens. |
| `count` | How many cards a round of this role opens. Defaults to the number of seats listed. |
| `permission` | `read`, `publish` or `merge`. See below. |
| `outcomes` | The only words this role may answer. The engine refuses anything else. |
| `order` | The brief, as a block scalar. |
| `isolate` | `true` gives each card of the round a worktree of its own, on a branch of its own. |

**`check` is what makes a flow trustworthy rather than merely automated.** It
seats nobody, costs nothing, and cannot be talked round:

```yaml
  tests:
    kind: check
    onRequest: true      # a read Seat may request this test check
    run: pnpm verify
    cwd: .              # relative to the room's project unless absolute
    timeout: 1200       # seconds; running over reports `otherwise`
    exits: { 0: pass }
    otherwise: fail
```

A flow whose only gates are opinions is one to be suspicious of. A check's
command is the one thing a flow file makes happen on your machine, so the dry
run prints every one of them verbatim and nothing runs until you press start.

**Let a read Seat run a check on request.** A check must explicitly set
`onRequest: true` for a Seat to run it with `run_check`; omitting it or setting
`false` keeps it off. Use it for tests, builds or lint that only read and report.
Never set it on a landing, publishing or deployment step: those commands act,
and must wait for the Flow's rules to reach them. In a nested `check: { ... }`
declaration, put `onRequest` inside that map with `run`.

With no name, `run_check` chooses the only opted-in check. With none, it refuses;
with several, it asks for a name and lists only those a Seat may run. It runs
the committed change the card was handed in a fresh checkout, and records
advisory evidence that no rule counts. The field does not change when the Flow
runs its own check cards or when you confirm a check retry.

The host sets `HARNESSDESK_FLOW_ADVISORY=1` in a check requested by a Seat and
`0` in the Flow's own check cards, including retries. A command can refuse an
advisory run before it acts:

```sh
if [ "$HARNESSDESK_FLOW_ADVISORY" = 1 ]; then
  echo "This command runs only as a Flow check card." >&2
  exit 1
fi
```

This flag comes from the host's launch mode, never an inherited environment
value. It complements `onRequest`; a landing, publishing or deployment check
still leaves that field off.

**Run a check again.** A finished or interrupted check card on a running or
stalled run offers *Run this check again…*. A stopped or settled run refuses
the retry; start a new run instead. Reopening a check from the board uses the
same **Run this check again?** consent dialog. It shows that card's exact
command, checkout and timeout; confirm on a live run starts that one card,
keeps its previous evidence and output, and returns when the child has started.
The new output and answer arrive when it finishes. Sibling checks are not run
again. A fresh preview accepts the checkout at its current revision, including
changes the previous check made; movement after that preview requires another
preview. A check already running cannot be duplicated. Rechecking an earlier
round updates its evidence without reopening downstream rounds already created.
The Run view offers the same dialog from the check's row and its inspector, and
lists every result the desk recorded for that card (`flow/check/attempts`): each
attempt's exit, the commit it ran at and the last of what it printed. An attempt
appears once its result is recorded; while a retry runs, the check says so.

Before a host-started check can execute its command, the host durably records
its exact process group. Startup stops those recorded groups before recovering
Flow runs; an interrupted check waits for this same consent dialog, never starts
a second copy automatically. Only the recorded groups are signalled, with a
leader identity check guarding against a reused process ID. A process that
leaves its check's group is outside that guarantee.

**Route a non-landing outcome back to a check.** `retry` is an outcome word,
like `fail`; pair it with a rule rather than relying on the word to execute
anything by itself:

```yaml
version: 2
roles:
  land:
    kind: check
    run: node land.mjs
    exits: { 0: landed, 1: no-pr }
    otherwise: retry
complete: { land: [landed] }
seed: { role: land, title: Land the reviewed commit }
rules:
  - id: try-again
    on: land
    when: { every: [retry, no-pr] }
    then: { role: land, title: Try landing again }
budget: { rounds: 3, without-progress: 2 }
```

For an existing landing rule, list every outcome that should retry in its
`when: { every: [...] }`, including explicit `exits:` words such as `no-pr`.
Leave successful outcomes out: a matching rule takes priority over `complete`,
so an unconditional fallback would retry `landed` too. Rules still fire in file
order, and the normal round and progress budgets bound the loop. Without a
matching rule the declared `landed` outcome completes the run; other outcomes
still ask for you. Start a new run to run its check again.

### Permissions

The standing order handed to a seat is **generated** from its role's legacy
`permission`, and re-rendered from the role every time. Flow syntax is unchanged
in this phase: it still accepts `read`, `publish` and `merge` and does not have a
`grant` key.

- **`read`** — keeps its established meaning: it maps to `edit` on the four-level
  ceiling ladder, so the seat may edit and commit in its checkout but may not
  push, merge, reset or force. It remains the default.
- **`publish`** — may branch, commit, push **its own branch**, and open a pull
  request. In a worktree the desk made for it, it stays on that worktree's
  branch, the only one `commit_work` commits on there. Still refuses merge,
  the default branch, reset, rebase, amending published history, force, and
  deleting anything it did not make. A card that appears to ask for one of
  those must be released as blocked rather than interpreted generously.
- **`merge`** — everything above plus merging what a card names.

Flow seats are *asked*, not claimed as runtime-held. Their level and hold are
shown as explicit chips in the dry run and on the running seat. While the flow
runs, the desk's own tools enforce the translated ceiling even though the
runtime itself may only have been asked to respect it.

An `agent` role with `merge` is flagged by the dry run, because **autonomy is
opt-in per step, never per room**. A flow whose every step is an agent is a
flow its author chose; it must never be the path of least resistance.

### Guards

Two quantifiers, deliberately:

```yaml
when: { every: published }                # every card answered one of these
when: { any: request-changes }            # at least one did
when: { every: [approve, accept] }        # a list is "one of"
# no `when:` at all                       # always
```

That is enough for every loop this has needed, and resisting a general rule
engine is what keeps "can this rule ever fire?" and "does this loop have an
exit?" exactly answerable.


A v2 Flow's rule has one more condition, about the findings ledger rather than
the answers: `when: { every: [approve], findings: open }` is met when the
round that just finished raised findings that are still open and that no
person declined. It is how an approve that still lists findings goes back to
the writer. For advisory findings, the rule fires once per run and needs room
for the repair, its re-review and the handoff. A blocking regression, a
first-review blocking security finding or a finding sent back by the person
can use the rule whenever another writer round remains. Dismissed findings are excluded. When the rule is passed over, the next rule
fires as it would have, and a card may say how many findings are open with
`{{findings.open}}`, so nothing is dropped without being counted. The
writer reads what it was sent back for with `list_findings`. `finding/list`
with a `run` answers with that run's own open findings by the same rule, a
losing attempt's and a declined exception left out, so the list a person reads
beside such a card is what its number counts.

### The brief input

A Flow that declares an input named `brief` gets a **Brief** text area in the
start dialog, separate from the Goal's title. Paste paragraphs, or use
**Attach a file…** to replace the field with a text file up to 64 KiB
(65,536 bytes). Start waits while the file is read and its text is checked.
A refused or unreadable file leaves the draft and its checked choice intact. The
area grows to twelve lines, then scrolls. Flows without that input keep their
ordinary fields.

The brief travels through the same input variables as every other field.
Use `{{brief}}` in an order or detail to hand its text to a Seat; keep the
card's title a short sentence of its own.

### Slots

Every template — a title, a detail, a role's order — may carry `{{slots}}`.
The built-in ones are `flow`, `run`, `room`, `repo`, `role`, `round`, `n` and
`count`; everything else must be declared under `inputs`. A slot nothing fills
is an error the dry run reports rather than a gap an agent reads as a typo.

A rule's `then` template gets two more, for **the round that just finished**:
`{{from}}` (its role) and `{{answered}}` (how many cards it had). They are
there because `count` is the round being *opened*, and an author writing the
card that reads the finished round means the other number — "Judge
{{count}} attempts" on a one-seat judge rendered as "Judge 1 attempts" in a
live run, and "All {{count}} reviewers approved" on a one-person referee
rendered as "All 1 reviewers approved". Both were hand-written and both looked
right in the file. Using either on the `seed` is an error: nothing finishes
before it.

---

## Dry run

Dry run **spends nothing** — no seat is opened, no request is billed, no card
reaches a board, and a check's command is printed rather than run — and it
prints:

- every seat the flow would open, and what **opening** it costs — one turn
  each, since a seat is opened and handed its order in a single turn — together
  with its translated ceiling and whether that limit is held or asked;
- every check command, verbatim;
- a trace of the loop against outcomes you supply, so both the approve path
  and the request-changes path are visible from one file;
- **validation**: every role a rule names exists, every template's slot
  resolves, no rule can never fire, no loop lacks an exit, and no round seats
  two Seats that may commit in one working tree (see *Agents and Seats*).

The last two are exact rather than sampled. Both quantifiers depend only on
which outcomes are *present* in a round, so the space to search is the
non-empty subsets of what a role declared, capped at the round's size. A run
ends when a round matches no rule, so a flow terminates when every role the
seed can reach can reach a role with an answer no rule claims — and anything
else is reported with the roles it is stuck between.

A flow with an error offers no way to start it.

---

## Running one

Start a Team (**New Team…**, ⇧⌘N) and choose a flow. The dry run is
shown before the button that runs it.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="images/app/flow-dark.png" />
    <img src="images/app/flow-light.png" width="900" alt="The Flow start preview: a task and brief, writer and reviewer Seat choices with Edit and Read only ceilings, the named verify check, the round sequence, and Start and Cancel controls." />
  </picture>
</p>

Every seat it would open, what opening them costs, and a trace of the loop —
before the button. A flow with an error offers no way to start at all.

Once a Team has work, its board groups jobs by state. This illustrative board
shows examples in Needs you, Working, In review, To do and Ready:

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="images/app/flow-board-dark.png" />
    <img src="images/app/flow-board-light.png" width="900" alt="An illustrative Checkout hardening board with jobs in Needs you, Working, In review, To do and Ready. The first Needs you job shows a failed verification, and Ready jobs show recorded checks." />
  </picture>
</p>

What then happens, in order:

1. **Every seat is opened first**, before any card exists — a seat still
   opening when its card appears is a card nobody can take. Each is opened with
   the model and effort the seat asked for and then **read back**: a runtime
   drops a pick it declines rather than failing.
2. Each seat joins the room, is given its role on the board, and is handed
   **one standing order** — the whole job inside one turn, because a second
   message is a second billed request.
3. The seed round opens. From there the loop runs itself.

While it runs, the board is the board: cards carry the role they are addressed
to, a finished card carries the word it answered, and a card addressed to a
`person` role offers that role's own words instead of "Mark done". The person's
answer may carry a context package of its own, exactly as an agent's does —
their step is a step, so what they say reaches the round that depends on it.

When you use **Add to this turn** in a working Seat's conversation, the desk
keeps the text the agent takes. Cards opened in later rounds for that role
in the same Run show it under **Added by the person** and pass it to their
Seats. The desk keeps up to 500 characters per addition and 1,000 per role,
keeping the newest additions when space runs out. Only text you add
directly to the turn is carried forward.

**A run holds the flow it started with, frozen.** Editing the file under a
running flow changes the next run and never this one — a run whose rules
changed halfway has cards open under a policy that no longer exists. To change
a running flow: stop it, edit, start again. Stopping keeps the cards as the
record and tells every seat to stand down.

### What a Run records

A new Run keeps a short revision of its parsed Flow: whitespace, comments and
quoting do not change it; a changed rule does. It freezes the Flow's declared
brief input (or no brief) and can name an earlier Run it continues, without
changing or resuming that earlier Run. Its start time is the stored start,
and its first departure from running is timed once, even if the same Run is
later continued. The current ending records completion of an answered final
role, a card and outcome that no outgoing rule follows, a person or desk stop,
the loop budget used, or a stall, alongside the existing reason sentence.
Continuing clears the current ending while preserving that first departure
time. Older Runs keep the fields they actually recorded; missing history is
never filled in from when it was read.

A room runs one flow at a time. Two would open cards into one board and neither
could tell which were its own. For the same reason, a desk that cannot read the
runs it keeps starts none until it can: it could not tell whether a room is
already running one. The refusal names the folder and the reason.

---

## What a run costs

One turn per agent seat to open it. That is the number the dry run shows, and
it is **the entry fee, not the price**.

A seat lives inside that one turn, which is what makes the loop possible on a
plan that bills by turn — but living inside a turn is not the same as being
free. Every step of `wait → claim → work → finish → wait` is a model round
trip that re-sends the accumulated context, and on usage-based pricing each
one is billed. Measured on the first live runs of this feature, one fix and
one round of three reviews cost:

| seat | tool calls, in one turn |
| --- | --- |
| fixer (Codex 5.3, extra-high effort) | 46, and 26 on the second run |
| reviewer (Gemini 3.8 Flash, high) | 31, 34, 38 |

**What is not the lever: effort.** It changes how many reasoning tokens a
round trip spends, and on Cursor a turn at `xhigh` is billed the same one
request as any other. The effort choices are the runtime's, not this format's
— Cursor's Codex offers `default, low, high, xhigh` and no `medium` — and a
seat naming one it does not offer is refused before anything is opened.

**A re-armed seat is put back on its model first.** A bridge that restarts
holds no session state, so a conversation it reopens comes back on the agent's
own default — measured after a desk restart, a re-armed Gemini seat billed as
`default`, Cursor's Auto. A flow whose reviewers quietly become Auto cannot say
who did the work, so the seat's picks are re-applied and read back before its
order goes out, and a seat that comes back on something else is said so.

**An agent that goes away mid-turn is a turn that ended.** When an agent's
program exits while its Seat is working, no turn end is reported, so the host
tells the run itself. The card goes back to the same conversation as soon as the
agent can be reached: at once, then after 2, 10 and 30 seconds. An agent whose
program does not come up again by itself is started by the desk, once for each
of these tries; one that was stopped on purpose is not, and a conversation
closed or removed while its agent starts is not opened after all. An order the
program took with it before any turn answered goes out again the same way, and
so does one it went away in the middle of being sent; an order whose turn did
begin is never sent a second time for the same end. All of it spends the same
re-arm budget. A run whose agent does not come back stalls, saying that the
agent stopped, whether it had begun the card, why it could not go on, and what
to do next (#2935).

**A running run always has something that will move it.** Every hand-back, sent
or not, ends on one check: the seat holding an open card has a turn, an order
still to begin, a later look, or a hold somebody lifts. With none of them the
card is looked at again, a few times, or the run stalls and says why. Every
order is watched until its turn begins, whatever sent it: a seat that takes its
card and has not begun after a minute stalls the run, which says so.

**What is the lever: how often a seat is made to think.** A seat whose turn
ends while its run is going is handed its order again — but only when there is
a card it can take, which includes one it is *holding*: a seat that stopped
mid-card has the most urgent work there is. Re-arming a seat to an empty board costs a turn and buys
nothing, and it is what a model that closes its turn after finishing a round
invites: three reviewers did exactly that in one live run and each burned its
whole allowance inside a minute. A seat with nothing to do is left down, and
the round that needs it is what wakes it.

 After each answer a
waiting seat calls `await_work` again, so a short block is a seat paying to be
told nothing. The block is therefore clamped to what the agent will actually
hold a tool call open for and **named in the standing order**: left to guess
it, two seats chose ten seconds, which is six round trips a minute to do
nothing.

**What is still unexplained.** Cursor's own usage events carry a
`billing_mode` of `BILLING_MODE_SEAT` (flat, one per prompt) or
`BILLING_MODE_TOKEN` (priced by tokens), plus `is_token_based_call` and
`max_mode`. The seats in the first runs here billed token-based — fractional
rows — while standing workers on the same account, same models, same minute
billed flat. `max_mode` was false on every seat. Which of the two a call gets
is decided by Cursor's server; nothing in the client sets it, so this is
recorded as measured and not explained.

## What makes a seat wait for free

`await_work` is a team tool that blocks until the caller's board has a card it
can take. Nothing is spent *while* it blocks — the board is in the same
process and a waiter is woken by the write that made its card claimable, so
nobody polls and no tokens move. That is what lets a seat live inside **one
turn** for as long as the desk is up.

What it costs is one round trip per *answer*, which is why the block wants to
be as long as the agent will hold it. It is clamped per runtime to a measured
ceiling — Cursor's MCP client times a tool call out at exactly 60 seconds — and
the number is written into the standing order, because a seat left to guess
guesses low.

The answer hands back the cycle number to pass next time. That is not
decoration: two seats in an earlier hand-rolled version of this ended their
turns saying, in as many words, that the harness had stopped accepting the
identical blocked call. Varying the call is the fix, and the model never has to
remember a number.

`stand down` is the only answer that may end a seat's turn, and the flow engine
is the only thing that says it.

---

## The two primitives this needed

Everything else composes from a board that already worked.

- **`Intent.role`** — a card addressed to a role, claimable only by a member
  holding it. Before it, `claim_next` took the lowest-numbered claimable card
  whatever it was, so a reviewer would do the fix and the fixer would review its
  own pull request; the only workaround was separate rooms, and an agent's
  `add_intent` reaches its own room and no other, so the loop could not close
  itself and a person had to carry every card across by hand. A card with no
  role is claimable by anyone, exactly as every card is today.
- **`Intent.outcome`** — the one word a rule branches on. `note` is still the
  human line and the context package is still the contract; without a
  machine-readable result, "did all three approve?" was answered by matching on
  signature text.

A third rule came out of building it: a card addressed to a role is not
claimable by a member already holding an addressed card. Nothing had stopped
the first reviewer to ask from taking all three cards of a round while the other
two waited on work that was already gone.

---

## The file format, for a visual builder

A drag-and-drop canvas — *Your own shape*, below — reads and writes this
format. Two decisions in it exist for that:

- **`layout:` is reserved and ignored.** Node positions have to live somewhere,
  and a format with nowhere to put them forces a canvas to invent a second file
  or to change this one under everybody's committed flows. It is inside the
  file rather than a sidecar so that one file is what a reviewer reads and a
  `git mv` takes the positions with it.
- **Every rule has a stable `id`.** A canvas has to address a node across an
  edit. A rule that omits one is called `<on>-<position>` and warned about,
  because moving it then changes its name.

### What the format accepts

A deliberately small slice of YAML: maps, lists, plain and quoted scalars,
block scalars (`|`, `|-`, `>`, `>-`), one-line flow collections (`[a, b]`,
`{a: b}`), and comments. Anchors, aliases, tags, multiple documents and tabs
are **refused by name, with the line**. A flow that is quietly mis-read is a
room of agents doing the wrong thing unattended, so everything outside the
slice fails loudly rather than being half-supported.

---

## Your own shape

*Your own shape*, reached from the front door, is an ordered editor of a real
`FlowPolicy` — the exact object the dry run and the engine already read —
never a second grammar of its own. A step is an Agent, a check or a person,
named in those plain words; a rule is which finished round it watches, any or
every over the answers that round declared, the five evidence guards
(`check`, `ci: green`, `review`, `pr`, `diff: true`), and one round it opens.
Every edit calls the host's own `authoring/shape/render`, which is `writeShape`
behind the wire: the source pane only ever shows text the host has already
proven reads back as the exact policy on screen. The call also carries the text
being edited, and only the lines the edit changes are rewritten: the file keeps
its own order, quoting and comments, so the diff on Save is the edit. Typing into that source pane
directly works too, parsed back through the same dry run the front door runs;
a source that does not parse to the current format keeps the last valid
ordered form and marks it stale, with *Start* disabled, rather than guessing a
fix or discarding what does not parse.

**The graph is the same document, not a second one.** It renders the same
`FlowPolicy` spatially — a node per step, a decorative line per rule, an
accessible list of both beside the canvas so an off-screen node or a loop's
back edge is still reachable and readable without a pointer. Moving a node,
by drag or by the visible Horizontal/Vertical fields a selected node shows,
edits `layout.positions` and nothing else: role order, seed, rules, grants,
guards, messaging and budget are untouched, and no coordinate is written
until a person actually moves something — an unpositioned shape draws stable
role-order rows as a view default.

`layout.frontDoor` is the other reserved key the front door reads: `order`
places a shape among the shipped choices, and `contexts` names which starts
(a plain project, a branch, a pull request, a diff, a working-tree diff) it
accepts — absence of either is never a refusal, only the absence of an
opinion. `packages/server/flows/` sets `order: 0` on `fix-and-review` and
`order: 1`–`6` on `independent-review`, `fan-out`, `comparison`,
`staged-relay`, `investigation` and `alignment`, each of which starts from a
plain project only, as does `review-pr`;
`mechanical-contest` stays an unordered custom starting point. A branch, a
pull request, a diff or the working tree is offered `review`: three
read-only specialists, and nothing that opens with an edit step. Its
`bindings` fill its `head`, `base` and `pr` inputs from what the host
resolved — a fact that start does not have (a branch's pull request, a
working tree's head) takes the input's written default — and a bound input
is never typed over. Like `layout.positions`, none of this grants, seats or
routes anything — an authoring shortcut only, read defensively and never
trusted for more than display.

A start from a branch, a pull request or a diff works at the commit it
resolved, whatever the project has checked out. The token carries that
commit; the run records it as its `target`, its Goal is pinned to it (`at`),
and every Seat of a pinned Goal is given a lane of its own cut from exactly
that commit — the same lanes an isolating role gets — and is handed no work
until git, read fresh in its checkout, says it is there. A working tree has
no commit to pin: its reviewers read the project's own checkout, and its
snapshot is what the token binds. A review of a committed change starts a
Goal of its own rather than landing on one a person made. Independence from
the author is reported as unknown for every such start: the change was
written outside the run, and nothing here knows its author's provider.

*Save* previews the exact diff — new Agents the shape names, then the flow
file itself — for the project or for you, through the same guarded
transaction an Agent's own field edits use; a project-only Agent a
user-scope save cannot reach is a visible refusal, never a silently
substituted one. Saving is independent of running: a shape built here can be
started without ever being saved, the same in-memory `source` the shipped
catalogue already starts from.

---

## Agents and Seats (v2)

Everything above is the legacy grammar (`permission:`, `count:`, one
runtime spec per seat). A flow written with `uses:` and `grant:` instead of
`seat:`/`order:`/`permission:` is read on the current, second-generation
format — mixed old and new fields in one role, or one document, refuses with
both locations rather than guessing which the author meant.

```yaml
version: 2
name: "Fix and review"
inputs:
  task: { label: "Task" }
roles:
  fixer: { kind: agent, uses: [implementer], isolate: true, grant: edit, independentOf: [] }
  verify: { kind: check, onRequest: true, run: "pnpm verify", exits: { "0": pass }, otherwise: fail, timeout: 900 }
  reviewer: { kind: agent, uses: [code-reviewer], grant: read, independentOf: [] }
seed: { role: fixer, title: "{{task}}" }
rules:
  - { id: to-verify, on: fixer, then: { role: verify, title: "Check the fix" } }
  - { id: to-reviewer, on: verify, when: { every: [pass] }, then: { role: reviewer, title: "Review the fix" } }
messaging: board-only
wait: 240
budget: { rounds: 3, without-progress: 2 }
```

### Asking another agent (`ask:`)

An agent role may let its seats ask another agent one question, with the
`ask_agent` tool. It is a consult, not a delegation:

```yaml
roles:
  fixer:
    kind: agent
    uses: [implementer]
    grant: edit
    independentOf: []
    ask: { seats: [claude, codex=gpt-5/high], times: 2, timeoutSeconds: 300 }
```

- `seats` names the agents a seat may ask (one to four), in the seat
  grammar; a named model and effort are the ones the consult opens with.
- `times` is how many asks each seat gets per run, 1 to 20. The count is
  kept on the run, so a restarted desk does not refill it.
- `timeoutSeconds` is how long one answer may take, 30 to 900, 300 when
  omitted.

The desk opens the asked agent in a conversation no window, Team or search
shows, in the caller's checkout, ephemeral where the agent can be, and held at
the `read` ceiling — read back, never assumed — for the consult's whole life,
desk tools it calls included, and so is every conversation it hands work to,
however deep; once it has answered, nothing of it is admitted at all. Before
the question goes, the desk records which seat asked, beside that seat, so a
crash mid-answer still leaves the work attributed. It sends the question, takes
the one turn's last message as the answer (control characters stripped, cut
at 32 KiB with a marker), and deletes the conversation. Any approval the
asked agent raises is declined by the desk. The asked agent is never offered
`ask_agent` itself, so asking is one level deep. Its usage counts against the
caller's run: on a trigger's Goal it is metered as `<seat>/ask/<n>` on that
Goal's budget, and a Goal at its cap refuses the ask — checked again after the
consult's turn is on the meter, the last thing before the question goes, so a
cap that read finds reached sends nothing. The usage is read from
the live conversation before it is deleted and reconciled with whatever the
recorded usage already counted — the final reading stands, never the sum, and
a final reading below one taken earlier (a total that reset) leaves the spend
unknown; a recorded reading older than one already counted, which the record
hands back at every read, is nothing when it is at or below that count, and
leaves the spend unknown when it is above it — the total once stood higher. An agent that reported none leaves the Goal's spend unknown, and — unless
that agent's account is billed by a plan that still has room — the
next ask is refused with that reason until a recorded reading taken at or
after the consult's turn ended repairs it — one from part-way through repairs
nothing; a Goal stopped meanwhile is still read for it — every Goal is read
until its reservation settles — and one wrapped meanwhile settles then, after
a restart too. A question withdrawn before it was sent costs nothing, and one
withdrawn while it is being sent is not sent at all. Insight counts the
consult under the seat that asked, from that same live reading kept with the
seat when the last reading on disk is not larger. The consult is closed the
moment its ask ends, before its deletion is even asked for, and nothing of it
or of what it handed work to is admitted after; a runtime that hands its id
out again opens a new consult, not the old one. The deadline
bounds every step — opening, the read hold, metering and the answer — and
cleanup has a bound of its own, so a consult that opens after its ask gave up
is deleted rather than kept, and the agent's other conversations, held back
while it opens, are let through one cleanup bound after that opening's
deadline, whatever other openings started since.

Only an agent whose adapter reports a read ceiling can be asked; any other is
refused by name when asked. Whether each agent's read mode really prevents
writes is a claim a recorded sitting per agent has to make (rule 7), and that
sitting is still to come: this section claims nothing beyond the ceiling the
adapter reports and the desk reads back.

Only a seat whose role says `ask:` is offered the tool. Every other
conversation — a person's own chat, a seat whose role says nothing about
asking, the consult itself — is refused at call time even if its list shows
the tool (a Codex thread keeps the tools it started with).

### Start from a fetched base

An optional v2 `base` chooses where the Team starts:

```yaml
base: { remote: origin }                # fetch the remote's default branch
# Or choose a named branch:
# base: { remote: upstream, branch: main }
```

The remote must already be configured in the project; this field does not
take a URL. The preview says that Start will fetch, but makes no network
request. Start fetches the remote's current default (`HEAD`) or the named
branch, then freezes the full commit id in the run before opening any Seat.
A missing remote, missing branch or failed fetch refuses the start; a cached
remote-tracking ref is never used as a fallback.

Every Seat gets a managed lane cut from that commit, including roles without
`isolate: true`. The person's project branch, index and uncommitted files stay
as they are. Later rounds handed one writer's finished commit start from that
work instead, and recovery reuses the frozen base without fetching again.
A check with no predecessor runs in a retained managed checkout of the base;
its explicit relative `cwd`, if any, is resolved inside that checkout.
The host retains a ref for the run so the base remains reachable if the remote
moves. Trigger starts use the same fetch and pin, before their first dispatch.

A Flow with `base` starts a new Goal from a project. It cannot also reuse an
existing Goal or name a review target; that target already chooses its own
commit. Omit `base` to keep the existing checkout-based start behavior.

**Declare a successful end.** In version 2, `complete: { land: [landed] }`
names successful outcomes by role. The engine tries continuation rules first.
When none matches, every card in the closed round must be done and answer one
of that role's listed outcomes to end `complete`; a mixed round or an abandoned
card still ends `unrouted` and asks for you. A matching rule waiting on evidence
still waits. Role ids and outcome words must exist: checks use their exit map
and `otherwise`, people use `outcomes`, and agents use the resolved Agent's
`answers`. Each list has 1–64 words, each at most 200 characters.

An omitted role keeps the existing behavior: a role with no outgoing rules
completes on an answered round; unmatched outcomes of a ruled role ask for you.
The declaration is frozen with each new Run. Existing settled Runs keep their
recorded ends. Stopping a Run sets aside only its unanswered person cards,
without answering them or firing a rule; follow-up cards remain open.
If a card cannot be saved, the Run stays stopped and **Retry stop…** finishes
its cleanup. Restart also retries those cards, keeping the recorded end intact.
Stop and its cleanup retries interrupt only that Run's checks; a later Run on
the same Team keeps working.

A role's own file no longer carries an Agent's brief, answers or ceiling —
those come from the resolved Agent named in `uses:`, the same one the Agents
window lists. Every agent role needs `uses:` to name at least one Agent.
`seats:` is optional and supplies seat specs (`runtime=model/effort+`) for
those Agents: one Agent can be paired with a list of seats to open one card
per seat, or a list of Agents can be paired with zero or one seat to open one
card per Agent. Two lists with more than one entry are refused; the role
never expands them as a cross product. An explicit `count:` sets the width
when neither list has multiple entries, and when a list has multiple entries
it must match that list's length. Each list holds at most 32 entries, and
`count:` is a whole number from 1 to 32. A seat's actual ceiling is
`narrower(Agent's own ceiling, this role's grant)`; an omitted `grant:` is
`read`.

**A card never offers or accepts a word that belongs to another role.** The
card's displayed instruction and what `complete_claim` actually accepts are
the Agent's declared `answers`, minus a word that a rule of some *other* role
in this flow branches on (a `when.every` or `when.any`) and no rule of this
role's own also branches on. An outcome no rule anywhere routes is not
illegitimate — it is how a round always ends when nothing claims it, and that
is exactly how a flow stops for a person — so a declared word stays a
legitimate answer unless it is specifically borrowed from a sibling role. An
Agent playing two roles of the same flow with two different vocabularies
(UC1's `requirements-analyst` as both `analyst` and `acceptance`; UC5's
`implementer` as both `proposal` and `contract`) never lets one role's card
offer or accept the other's words: a plausible but wrong word is refused by
name, at the moment it is answered, instead of silently passing and only
surfacing later as a generic "no rule takes it further". Two things keep the
full declared list, unnarrowed: a role no rule is ever `on` (a terminal step
whose outcome settles the run rather than routing anywhere — nothing to
compare it against), and a role with a rule that names no `when` at all (or
one naming neither `every` nor `any`), since that rule alone already fires on
any outcome, so every word the Agent could ever say already routes somewhere.
And when a round does close on a word no rule takes anywhere, the run settles
at once, naming the exact card and word — never a wait for a later ceiling to
notice.

Every Seat of a round is seated at once, and a round with no `base` that is not
`isolate: true` seats them all in the one working tree. When that ceiling lets
them commit — `edit`, `publish` or `merge` — they move each other's HEAD and
land commits on each other's branches, so the dry run, and with it the start,
refuses a role without `isolate: true` in which two or more Seats may commit,
naming the role and the two ways out: isolate it, or lower its grant to
`read`. Nothing isolates it silently. Seats that may only read share a tree
safely, so one writer beside reviewers that only read is fine, and a round
opens exactly one role, so no two roles run at once.

Such a writer commits on whatever branch the project's checkout is on: the
desk never moves that checkout, and an agent cannot make a branch there, since
its sandbox may keep `.git` read-only, so `commit_work` commits for it. The dry
run says which branch before Start (a warning, "Any commits the first step
makes will go on main, the branch checked out in this project."), and the
shipped Write and review tells its writer to commit there rather than make a
branch of its own. What is already uncommitted in that checkout when a card is
claimed is not the card's work, so `commit_work` leaves it out, even if the card
changes it. The dry run says so in a second warning, with their number (a folder
that is new as a whole counts as one) and, for three or fewer, their names, with
a renamed file's old name beside its new one. Past
the 500 the desk keeps track of, it says instead that the desk cannot commit the
first step's work. Start is refused, to be reviewed again, when a file is
uncommitted that was not when the dry run read the checkout. A folder the dry
run counted as one covers what is in it, so a file there does not refuse Start,
whether it is listed by itself since (once staged, say) or was added after the
dry run. Where the dry run had already warned that there are too many, Start
goes on. A Team pinned to a commit (a start on a branch, a pull request or a
diff, and Run again on such a Team) seats nobody in the project's checkout, so
it is told neither.

One lane the file does not spell out is taken on purpose: a card handed one
earlier step's commit that was written in another checkout opens in a
worktree of its own cut from that commit (see *A card's checkout holds the
work it is handed* below). The dry run marks each such Seat with an "Own
worktree" chip on its line, the full sentence on hover, so the start screen
still says what runs. A reading Seat's lane of this kind lets its ports and browser profile go
as soon as that Seat closes; its folder stays, since the card's recorded stop
is read against it. A committing card seated this way — not isolated, after an
isolated writer — commits on that lane's own `harnessdesk/lane-…` branch, a
branch the file never named. Nothing is stranded: the next card is handed
that commit the same way, and a person merges it like any lane's branch.

**Files and splits.** A rule's `then` may name the paths its card owns while
claimed, `files: [src/api/**]`, and claiming a card claims them: the board
refuses a claim — an agent's, the host's own for an opening Seat, or a
person's assignment — whose paths overlap a live one, naming the paths and the
card that holds them. One list suits a round of one card only; on a round of
more, every card would own the same paths and only one could ever be claimed,
so the dry run, and with it the start, refuses it. These are the compiler's
rules, not the parser's: a run saved before them re-reads its own text on
every launch, and still restores. Several cards each take their own part of a split
the agents agreed: `then: { role: dev, title: "Build part {{n}}", split: contract }`
gives card n the n-th list the latest `contract` round recorded. The
`contract` card is told to finish with `complete_claim`'s `split` — one list
of path patterns per `dev` card, in card order — and a split whose lists
overlap is refused as it is recorded. When no usable split is there (none
recorded, two different ones, or the wrong number of lists), the round stops
before any card opens and says which, rather than seating every card on the
same paths. A round refused at a card's claim lets go of the Seats it already
opened, interrupting their first turn, so no sibling is left holding its card.

**Independence** (`independentOf: [build]`) is judged on the vendor behind
each Seat, as the runtime's adapter reads it from the agent's own
configuration — Codex's `config.toml`, Claude Code's settings files and
environment, Gemini CLI's `.env` files and settings, DeepSeek Harness's own
`cordis.patch.yml` layers. Anything that could point an agent at another
provider or base URL, a gateway account, or an agent the desk has no reader
for, makes the vendor unknown, and an unknown vendor is never taken for an
independent one: the step is refused a seat and the run stalls with the
reason. A runtime's name decides nothing. A project's own files arrive with a
clone, so they are read bounded and without blocking, a regular file only,
through a link at no point below the project; anything that cannot be read
that way is unknown.

An independent reviewer therefore needs a seat that both holds the role's
ceiling (`read` for every shipped reviewer) and reads as a different vendor
from the roles it is independent of. Which seat that is stays the person's
choice: the Agent's `prefer:` list, a role's `seats:`, or the seat picked at
Start. When none qualifies, the preview lists each candidate it passed over
with its reason — it cannot hold the ceiling, it has the same provider as the
writer, its provider can't be confirmed, it is spent, its model is missing —
so the fix is visible before the run starts.
A checkout the run has not opened yet, an isolated lane or a predecessor's,
is judged by the project's own configuration, since that is what it is cut
from; if the opened checkout reads as a different vendor, the run stops at that
seat and says why.

Codex's read is scoped to the configuration actually *in force* for the
session that runs, merged across every layer it reads (its home
`config.toml`, each sibling `<name>.config.toml`, and a project's own
`<project>/.codex/config.toml`): the `profile` every layer names must agree, or the
answer is unknown outright; once agreed (or none is set anywhere), that
profile's `[profiles.<name>]` table and any root override are read from
*every* layer that has one, not only the layer that happened to select it —
a home table a project merely selects still counts. A `config.toml` kept
around with an unselected profile or provider table — a local Ollama setup
for occasional use, say — no longer makes every session on that Codex
unknown; only what is actually selected does. The scanner is deliberately
cruder than a TOML parser, but never *silently* cruder: a header it cannot
fully parse (a trailing comment and whitespace around a dot are normalized —
only outside a quoted segment's own text, so `[profiles."a . b"]` still
means the profile literally named `a . b` — a key captured from quotes that
carries a backslash is not, since this scanner does not decode the escape it
could be hiding), a dotted key, an inline table, or a multi-line string
anywhere in the file — each of which could hide a real header or key from a
line-based scan — answers unknown rather than being skipped or guessed at. A
bracketed array left open at the end of a line is followed to its own
closing bracket across as many lines as it takes instead — common as an
`[mcp_servers.*]` table's own `args` — unless the key holding it is one this
reader tracks (`profile`, `model_provider`, a `*base_url` key), which is
never a shape any of them is legitimately written in and so stays unknown
too. A Codex launch's own `-c` override counts the same way when it names
`model_provider`, `base_url`, or `profile`, since a profile switch from the
command line is exactly as much a redirection as one written in the file.

DeepSeek Harness always starts on its `acp` profile, so only that profile's
own patch and the home-level patch that outranks it are read — and only when
the row is actually launched with `--profile acp` and nothing past it; any
other argument could select a different profile or load an overlay these two
files never speak for, so the row's own args are unknown rather than
assumed. A patch aimed at one of DSH's other profiles is inert the same way.
Each patch is read with the same strict YAML this desk reads a flow with
(`packages/server/src/yaml.ts`): a shape it refuses, or a list holding
anything but maps, is unknown outright, never guessed at from whatever a
looser scan could make of the lines. Within those two layers, DeepSeek's own
API is answered only when every one of these holds:
no `llm-deepseek`, `llm-deepseek-account` or `llm-deepseek-api-key` entry
sets a `baseURL` outside `api.deepseek.com`; no `agent-default-model` entry
names a `provider` other than the vendor default, `deepseek-official`; no
`llm-pi-ai` entry carries any `config` at all, since that entry ships
mounted dormant until a settings document gives it live routes to some other
vendor; and no layer has an `insert` anywhere, since a patch that inserts a
plugin can add any capability at all, including a different default
provider. `DSH_HOME` is expanded the same way DSH itself expands it — a
leading `~` against the OS home — and a value that is still relative once
expanded is unknown, not a guess against whichever directory this process
happens to be running in.

Cursor has no reader: which vendor a Cursor session reaches is a
per-conversation model choice, not a runtime- or project-level setting, and
this check is asked about a runtime, never a session — so Cursor stays
unknown rather than guessed at from whichever model happened to run last.

When independence cannot be proven because an *earlier* Seat's own provider
could not be read at all — never merely because every candidate would repeat
an already-used one — the stall names the agent that held that card, by
number, and by its own presentation name where the desk has one, never a raw
runtime id. The way forward it names depends on whether there is anything to
fix: an agent with a reader that merely could not rule an override out can
have that configuration fixed; an agent with no provider reader at all
(Cursor) has nothing there to point at, so the stall says instead to drop
`independentOf` for the step or seat that earlier card on an agent whose
provider can be read. The guard itself stays fail-closed either way — only
the wording changes.

**The start asks once rather than refusing.** When a person starts a run — New
Team or Run again — and a reviewer's provider, or the provider of the work it
must be independent of, cannot be read, the dry run asks whether the one agent
uses a different company's model from the other. Nothing starts until that is
answered (the question is an error on the dry run, carrying `confirm`). The
answer is kept on this desk for the two agents (`confirm.pair`, the
`independentAgents` preference) and read by every later dry run a person is at:
a yes confirms the seat, and a no passes the candidate over as `sameProvider`.
It is kept with a digest of how both agents are set up (`confirm.setup`, from
`AgentRuntime.setupAt`): the command, the provider and service address the
agent's own configuration names, and when the agent was added here. No key and
no model is among them. Once either agent is set up differently, the kept answer
no longer counts and the question is asked again.

Each seat of a step has a question of its own, and a yes to one says nothing of
another. `confirm.id` names the question: the seat, how each agent is set up,
and the two models where one agent sits on both sides. A yes for this start
alone is sent back as that id, in `independent`. One agent on both sides has no
pair to keep an answer for, since it can run another model on each, so its yes
always goes that way. The token carries the ids to the run, which records them
(`FlowExecution.independent`), so a restart seats the reviewer without asking
again. Run again keeps a yes while its question is the same one, and asks where
the seat, a set-up or one of those models changed since. The rule itself does not change: an unknown provider is never taken as
independent on its own, only on the person's word, and a provider the writer
is *known* to share is refused whatever was answered. Only a client with a
person there to answer asks: it sends `independent` (empty until answered) on
`flow/preview` or `authoring/start/preview`. A paired phone or browser has no
place for the answer, so there the question ends the look: the Flow has to be
started at the computer, and the device is told so and shown the question. Once
the answer is kept on the desk for those two agents, it starts from the device
as well. A dry run nobody is there to
answer — a Lead's plan, a trigger's arm, a call that leaves the field out —
still only warns, and the step decides when it is reached, as above. The warning
says that an answer given in the app doesn't count there, which `harnessdesk flow
preview` and `flow start` print. An
answer that is not kept is asked for again with another shape or another earlier
Run.

**A Seat's card** is claimed for it as the Seat opens, and the Seat reads its
Agent's brief in a turn of its own. A Seat that asks for work inside that turn
is handed its card there and may finish it there; the card's own order is left
*prepared* and sent, once, only when that turn ends — well or in an error —
with the card still open, never into a turn that is running: an agent refuses
a second message while it works, and a run does not stall on that refusal. A
restart keeps a prepared order as it is. The run's rounds follow the board: a
card finished inside the brief's turn closes its round like any other.

**A Goal's board has one writer**: the Team engine's copy. Agents' verbs, a
person's answers and the Goal's own claims and releases all change that copy,
and it is saved as it stands when the save runs, so what is saved is never
older than what is shown, two changes to one card are one sequence, and a
card has one holder. A completion or a person's answer is told to the agent,
and to the run, only once it is saved; one whose save fails is put back and
refused. A wrap holds the board before it reads it: from then on nothing is
added to it, and a card added just before is on the board the wrap reviews,
so the wrap is refused rather than leave it out. Once a Goal is wrapped its
document's dispositions are final; a card an earlier build let in after the
wrap read the board is set aside, saying so, when that wrap finishes.

**A run is bounded.** `budget: { rounds: 3, without-progress: 2 }` is how
far a run may go before it stops for a person: closed rounds in all, and
closed rounds in a row that brought no new evidence. Each is a whole number
from 1 to 100; a file that names none gets those two numbers, frozen when a
run starts, and a save writes them out. Every closed round counts — repair,
check and person rounds too — and progress is what the desk observed that it
had not seen before: a confirmed finding, a new diff, a changed check, CI or
review result. Two repairs of one finding rejected in turn stop the run as a
design problem. A run saved before budgets existed keeps running as it was.
The budget counts rounds the way the engine runs them; the Team's Run facts
and the Teams list count the way a person reads a review loop, one write and
its review as one round, so the built-in Write and review's `rounds: 7` is
**up to three rounds** there, as its summary says. When **Check the change
with** is set in New Team, the same three-cycle limit allows ten engine
rounds. The check runs on the committed change before the reviewer opens.
Failure hands its captured output to the next writer and uses the same run
budget. The reviewer can also rerun it with `run_check` because the check is
marked `onRequest`. The final handoff requires a passing automatic check at
the approved revision. An empty command leaves the direct review route.

**Findings are a ledger.** A reviewer raises each finding with
`raise_finding` against a candidate it was offered; the writer claims a
repair with `repair_finding` at its committed head; only the Agent that
raised it confirms or withdraws it, from a later review card. The raising
card may also withdraw its own mistaken finding while it is still open;
the reason is required and stays in the finding’s history. It cannot
confirm a repair or reject one from that card. A claimed
repair stays blocking until then. The first review of a subject freezes
the blocking set. A later ordinary finding is advisory. A blocking
regression or a first-review blocking security finding goes back to the
writer while the agreed rounds allow it. A non-blocking regression, a
non-blocking security finding or a new security finding on a later review
waits for the person. A ready rule also waits
while an admitted blocker is unresolved. A review round with several
reviewers is blind until it closes: no reviewer reads another's card,
context, findings or messages through the desk. A later review is handed a
packet — the findings still in question and the exact delta since the last
review — pinned before its Seats open, and a delta that cannot be read in
full stops the run instead.

**Checks fan out.** A check with no explicit `cwd` opens one card, and
records one fact, per predecessor subject — each competitor's own isolated
checkout — rather than picking one of them for an aggregate command. Naming
`cwd:` explicitly keeps the old one-aggregate-card behaviour, resolved
relative to the Goal's own checkout, with every subject still visible to the
command through the bounded `HARNESSDESK_FLOW_CONTEXT` JSON (never an
arbitrary environment map). Each card's checkout and revision are journaled
when its round opens. Automatic dispatch refuses a checkout whose head moved
since that plan. A person can retry at its current revision after a fresh
preview, still in that card's own checkout. A stopped or settled run refuses
the retry and asks you to start a new run. A retained launch whose recorded
group is not proven gone blocks another attempt on that card until its
cleanup is resolved. A retry that started before the run ended still counts
as busy work; Stop and wrapping wait for its command and completion to finish.
A writer whose checkout has uncommitted changes stops the round before any
command runs.

**A card's checkout holds the work it is handed.** An agent card is handed
its predecessors' work through the same walk: the nearest cards back along
its dependencies that may change files. When that work was written somewhere
other than where the card would sit — an isolated predecessor, or an isolated
card after a shared one — the desk decides where the card opens before any
Seat does, and journals it beside the round. One commit handed means a lane of
the card's own, cut from that commit on a branch of its own, whatever the
role's `isolate` says: UC1's tester runs the tests on the dev's commit, never
on the commit the run began at. Several different commits (a debate round
reading both analysts' positions, a judge comparing competitors) keep the
checkout the role gives the card, and its order names each one — card,
commit, branch and the folder it was written in — which any checkout of the
project reaches by id. A card that shares its one predecessor's own tree
already has it and is left as it was. Work that cannot be reached — its Seat
cannot be read, its checkout is gone or has no commit, or it was left
uncommitted — stops the round before its card opens, naming the card and the
predecessor. The person's own checkout is never moved.

**Evidence guards** read what the desk already observed, never a message or
an agent's own claim. A guard judges *subjects*: the revisions of the
nearest cards back along the finished round's dependencies whose grant lets
them change files and whose Seat is not there to review — never a judge's
or reviewer's own checkout, even one granted edit. An Agent that produces both
diffs and reviews is there to review only where its ceiling cannot commit. A fact
speaks for a subject when it is filed on a card of that walk (the finished
round's own, the rounds between, or the subject's own), names the subject's
current revision, is fresh, and was observed on this desk. `check:` takes a
check role's id or its command. So
`evidence: [{ check: "pnpm verify" }]` is satisfied by the check card's own
fact at the writer's head, `{ review: "picked" }` by the judge's structured
review naming one candidate revision (and it narrows several candidates to
that one), and `{ diff: true }`, `{ ci: green }` and `{ pr: open }` by what
the desk observed on the writer's branch. A diff is the card's own committed
work, measured from where the card began — the commit its holder's checkout
was at when it took the card, which the claim records: the non-merge commits
on the checkout's first-parent line since then that its own record of HEAD
(the reflog) says were made there — committed, amended, picked, reverted or
applied with `git am` — rather than brought in by a pull. A commit written with
`commit-tree` and moved in with `update-ref` leaves no such record, so it is not
counted. So it holds for a step that commits straight onto the
project's default branch (a role neither isolated nor told to branch), the
step's commits stay its own after it pushes them, a pull is not its work, a
merge brings nothing of its own, and a Seat that takes a second card is
measured from that card's start. A checkout that keeps no reflog sets aside
what the remote's copy of its branch held when the card was taken (the claim
records that too), which keeps a push and cannot tell a later pull apart.
What git cannot say is whose commit it is: on a checkout several Seats share,
every commit made in it while the card was held counts — `isolate: true`
gives a step a checkout of its own. A card whose claim recorded no start is
measured from where its Seat opened, else against the base branch its branch
came from. The dry run says "A committed change in
the checkout since this step began". A diff that turns out empty is an
explicit failure, not a wait.

A person role may name one of its declared outcomes with `unchanged: outcome`.
That answer requires a fresh, explicitly empty diff on the chosen attempt’s
own checkout and revision. The host uses the review that opened the card, or
the attempt chosen through the person review dialog. A missing, stale or
unreadable diff gives no permission to answer. The host checks the checkout
again when the person answers. Uncommitted or untracked changes prevent
acceptance, even if those paths were already dirty when the card began. Side
by side uses `unchanged: accepted`, and accepting completes the run. The
command line can answer an existing pick. A step that still needs the person
to choose an attempt opens in the app.

The last observation of each
question decides; a guard whose fact has not landed yet *waits*, and every
durable append of a new fact wakes it; one contradicted by a fresh, explicit
failure is a *no-match* a later fallback rule may still take. Neither is
silent: a run waiting on evidence says in its status which rule waits and for
what, and a run that ends because no rule applied says which guarded rule did
not and why. A writer whose checkout has uncommitted changes waits rather than
being left out. An untracked file that was there before the writer's card was
claimed is not such a change, so a project with a folder git was never told to
ignore can still be reviewed; a changed tracked file always is. A card
may name what authorized it — `{{evidence.review.at}}`, say — and a field
the facts do not settle to one value stops the run before any card is
added.

**Finishing dirty is refused, not a zero diff.** A round whose role produces
no diff at all is not the defect — UC5's `proposal` round runs the
implementer Agent and the right answer there is words, so `complete_claim` on
an empty diff is left alone. What is refused is finishing *dirty*:
`complete_claim`, and a review that finishes a card the same way, checks a
committing Seat's own checkout — `edit` and above, the same ceiling the
shared-tree rule above reads. A Seat that may only read is never checked; it
could not have committed anything, so reading it as dirty would be a dead
end.

The refusal names `commit_work`, and that is how such a Seat commits: the
host commits the card's own work — the paths dirty now that were not in the
claim's snapshot below — in the Seat's checkout, with the agent's message.
An agent never needs to write `.git` for it, which matters because a
sandbox may keep `.git` read-only, and giving an agent `.git` would give it
the repository's hooks and configuration, which the next unsandboxed git
runs. When a finish is refused for uncommitted work on turn after turn until
the run's re-arm budget gives up, the stall says the Seat could not commit its
work, rather than only that its turns kept ending (#1074).

`commit_work` commits only on the branch the desk recorded for the Seat's own
worktree. When the worktree is on another one, `complete_claim` does not name
`commit_work`: both give the one command that puts it right, from what Git says
then: the branch's name back, a switch back, or a switch and a merge of the commits
the branch lacks. If the turn ends like that, the Run stops, and the card waits for
the person and says the same. `complete_claim` refuses until those commits are
on the branch, even with nothing left to commit, and also when no `commit_work` was
refused before. When the recorded branch is not there at all, renamed or deleted, the
card is refused too, with nothing missing: nobody would find the work by its name. Once the card's work is there, the
same Run goes on.

A Goal's checkout is shared by default, and most shipped flows are not
isolated, so the check is never "is the whole tree clean" — a person's own
untracked file, a half-finished edit sitting there from before the card was
even claimed, or unignored build output would refuse every finish on that
checkout for dirt nobody on the card made. Instead, the moment a card is
claimed, the desk takes a snapshot of every path `git status` already shows
changed or untracked in that checkout (`IntentClaim.dirtyPaths`, read the same
way `head` and `upstream` already are). Finishing compares the checkout now
against that snapshot and refuses only for a path dirty now that was not
dirty then, naming how many. A path already dirty at claim is never counted
even if the card's own work touched it again — the two reads cannot tell that
apart, and that is a stated limit, not a hidden one. The same blind spot hides
a new file inside a folder that was already untracked at claim: `git status`
names the folder (`dir/`), not what is later added inside it, so nothing
about that file is ever new either. A claim with no snapshot — written before
this existed, one whose read failed at claim time, or one past 500 dirty
paths (a checkout that never learned to ignore something like
`node_modules` turns a snapshot into tens of thousands of strings, so the
list is dropped to `null` rather than carried in full) — is never refused for
dirt it cannot attribute: it fails open. The live read at finish is the same
one the desk's own evidence observer already takes of a checkout (`headOf`,
never a second probe beyond the one already needed for the snapshot),
bounded and fail-open there too: a read that cannot answer never blocks the
finish, only logs. A person finishing a card by hand through the board is not
refused this way at all — they may have decided the leftovers do not matter
— but the board still shows it: a diff fact recorded while the checkout held
a path dirty since the claim draws stale, the same way a check that ran on
uncommitted changes always has; pre-existing dirt from before the claim never
draws it stale on its own.

The snapshot itself is host-only: it is stored with the claim so it survives
a restart, but a shared checkout's own file names — a `.env`, anything else
`git status` would name — are never a value a board or a `goal/read` result
shows. Every renderer-facing card list has it stripped before it leaves the
host.

**The catalogue** a project's Flows section and `/race` both read is layered
— a project's own `.harnessdesk/flows`, then this Mac's, then the ones that
ship — the nearer file always winning, broken or not, with what it shadows
listed rather than hidden. *Update…* converts an old project file in place:
every Agent it names becomes a real file, then the flow file itself is
replaced, previewed as one whole diff before either write, journaled so a
partial result (Agent files written, flow file not yet) can be continued
rather than repeated. A role that had no `order:` becomes an Agent whose
brief is the sentence the old engine gave it — "You are the *role*. The cards
say the rest." — so a flow that ran before *Update…* still seats every role
after it. *Customize…* copies a shipped or your-Mac file into
the project verbatim, no conversion — a project flow is then edited in
place, through the normal editor, not through this dialog again.

**`/race`** is UI input to an ordinary file, not a second execution path: it
asks for one Agent and two explicit, isolated seats, substitutes them into
the effective `comparison` catalogue entry's own designated Agent role (a
plain `layout: { race: <role id> }` marker, never an engine-read execution
type), and previews and starts that complete source exactly the way any
other flow does. `packages/server/flows/` ships ten such starting points —
`fix-and-review`, `comparison`, `fan-out`, `independent-review`,
`staged-relay`, `investigation`, `alignment`, `mechanical-contest`,
`review-pr`, `review` — as ordinary,
editable files over the same three step kinds; no shape's id ever reaches the
engine.

`comparison`'s own `competitor` role declares `count: 2` alongside its one
`uses:`, so it seeds two competitor cards from either entry point — the
generic Flow-start dialog reads the file through the same compiler `/race`
does, with no dialog-specific path, so it never depended on `/race`'s
substitution to open more than one. `/race`'s own value stays real on top of
that: it still strips whatever `seats:`/`count:` the role carries and writes
two explicit seats for the two attempts a person chose, so a race started
that way compares two named seats instead of two cards on the role's one
default Agent.

The comparison judge is optional and may share a vendor with either
competitor. `/race` and New Team → Side by side default **Judge · optional**
to **You**: completed attempts go directly to the person referee, who chooses
the attempt to merge. Selecting an agent judge keeps its recorded-pick path;
the shipped judge declares no independence constraint. Other flows can still
require `independentOf`.

A `kind: person` role can declare `review: true` to choose a predecessor
revision even when it is the last step. The attempt dialog records that
revision with the person's answer. Without this field, an outgoing review
evidence guard still makes a person step a review step as before.

A `review: true` step that follows a review also notices a branch that moved
after the approval. When the attempt's head is not the commit the review
approved, and no reviewer has read the new head since, its candidate carries
`unreviewed: { approved }` and the person can send it back with
`flow/review/again`.

The person does not have to open the question to learn it. The host keeps the
same answer on that round (`unreviewed: { approved, at }`), and the Merge card
in the Flow and the Team's **A decision is waiting** line read **Older version
reviewed**, with both commits on hover. It is read when the step opens, when a
turn of the Team's conversations ends and when the question is opened, never
while the window draws. A commit made some other way, in a terminal say, shows
at the next of those.

The sentence in the question names the two commits and "this attempt"; the
branch's name is on hover. A terminal keeps a name, and says a Team's own
branch as its first eight characters. The host refuses that unless the head really moved; it
abandons the person card ("Sent back for another review") and opens a new
round of the role that reviewed, with the same title, brief and dependencies
as the round that approved, on the moved head. An approve there opens a fresh
person card. Every step that led there from the writer runs again on the moved
head, in the same order: a Flow's own checks, or the command set in Write and
review, then the review. Only the review runs again when a rule lets one of
those steps reach a person, or the end, without it, and when the first of
them names the evidence it read last time. A reviewer asked again alone, whose
card names what those steps read (`{{evidence.check.at}}`), gets it from the
facts of the moved head when there are any. Without them the card is titled
**Review the change as it is now**, says that the branch moved, and goes on
naming the commit its own words were true of. The steps between the reviewer
and the person belong to the same request. The Run saves the request and
replays the same round after a restart.

On the merge step, **Send back to the writer…** takes up to 1,000 characters of
feedback. The writer receives those words on a card starting from the approved
commit, and the same steps follow on the revised commit. A person who stands
between the writer and this step is asked again there, by the Flow's own rules.
The Run still pauses for pending findings before returning the next
approval to you. The requested pass uses none of the automatic round budget,
also when the Flow takes it past a step that the last pass did not need.
Any further repair the Flow starts on its own uses its ordinary budget.
The separate limits on unattended trigger work still apply.

While a sent-back change is being redone, the Run does not draw the last pass
as finished. The person's step, and every step between the one the work went
back to and it, reads as not reached until it opens again: on the Run's page
and its Flow, on the Teams board, and in the path a paired phone is sent. The
same holds when a person's answer is taken by a rule back to a step that writes
and has run before, and for the steps after the reviewer on **Review again**. A
step that only repaired the last pass, and does not run again, stays done. The
rounds already taken stay in the Run's record with their times, where a card
sent back by its button says so. Details, standing on the old card, reads
**Not started** as the Flow does, with why in place of "0 of 1 answered", and
goes on to the new card when that opens; a card the person chose meanwhile stays
chosen. A Run that is settled or stopped is drawn as it ended. `stepsWaitingAgain` in `packages/protocol` is the one rule behind all
of them.

Write and review's
person card reads `revision {{evidence.review.short}} on
{{evidence.review.branch}}`: the approved revision's first seven characters and
the branch it was read on (`a detached HEAD` when it had none).

When an agent judge is selected and checks are enabled, the `to-judge` rule reads `any: [pass]`, not `every: [pass]`: the judge round
opens once every competitor's check has finished and at least one passed,
with every competitor's own check card still on the board as the judge's
evidence, mixed or not. Only
when nothing passed does no rule fire, which stops the run for the person as
above, naming each card and what it answered, rather than opening a judge
round with nothing to weigh.

When a review guard selects one attempt, only that attempt’s findings gate
its keep step. Findings on an unselected attempt stay open: picking another
attempt is no claim that they were repaired. Once the route opens, those
findings read **Not published**, with the selected revision as the reason. A
losing advisory finding carries the same explanation. It belongs to the
review that raised the finding and survives later reviews of the kept attempt.
The open Findings list and detail refresh when the route accepts its evidence.
Later gates keep that exclusion even when only the kept attempt remains in
their dependency walk. A
finding on the selected attempt still blocks, as does a blocker in an ordinary
single-attempt write and review flow. Unreadable findings and pending
exceptions still wait for a person.

## Findings, budgets and blind rounds

A round that reviews raises **findings** — attributed claims recorded once,
never a second copy of the same thing. `raise_finding`, `repair_finding`,
`decide_finding` and `list_findings` are the four verbs a Seat has for this;
the desk resolves which Seat, which card and which revision from the calling
conversation itself, never from anything the request names. A raising Agent
can withdraw its own mistaken finding with a reason while
the card that raised it is still open. Other verdicts need a later review
card; a withdrawal’s reason is kept in its history. A repair is a
*claim* until a later review of the same finding confirms it — `repaired`
without `confirmed` is never shown as "Verified" — and a confirmed finding
never reopens; a regression is a new, linked finding instead. A round
reviews when its Agent produces reviews and, for an Agent that produces diffs
too, its ceiling there cannot commit. Any other round is a plain one: it opens
no review series, and a findings ledger it never read cannot stop it.

**A review round with more than one card is blind until it closes.** No
sibling reads another sibling's findings, its review, or anything it posted,
through any desk route — the board, `get_context`, `list_findings`, the
channel — while the round is open, and neither can it post to a bound pull
request: `pr_review`, `pr_comment` and `issue_comment` all refuse for an
embargoed Seat and the conversation it delegated to. A reviewer's own
verdicts and repairs recorded in the round are left out of a sibling's reads
too, not only what it raised, and a reviewer in an open blind round adds no
card to the board and takes no card but its own — a card is read by every
member at once. Once every reviewer's
card has durably completed, the round's whole batch — every finding, every
review, one comment each — is decided and journaled together, then sent one
comment at a time; a person watching mid-round sees how many reviewers have
finished, never a claim that the others agree.

An Agent role's `blind:` key sets this. A review round is blind unless its role
says `blind: false`, which lets siblings read each other's finished work while
still holding their posting until the round closes. A plain round with more
than one card, such as two analysts writing positions, is not blind by default,
and becomes blind the same way when its role says `blind: true`: no sibling
reads another's note, context package or messages until the round closes.

**A later review of the same series is handed a delta, not a transcript**: the
repairs claimed since its last review, what is still unresolved, and the exact
two-tip diff between the revision it judged and the subject's committed head
now — pinned before the reviewer is seated, so a verdict at a head that moved
since is refused rather than judging the wrong thing.

**`budget: { rounds: N, without-progress: M }`** bounds a review loop: `N`
closed rounds in all, `M` in a row that brought no new evidence — a confirmed
finding, an observed diff interval, a changed check or CI result, a review at
a new revision. Absent, a new-format flow gets three rounds and two without
progress; a run already saved keeps whatever it started with, even across a
restart. Two rejected repairs of one finding stop the run early, at any round,
because that is a design problem rather than a patch loop.

First-review blocking findings go to the writer, including security findings.
Security findings outside that baseline and non-blocking regressions wait
for a decision. **Decide findings** on Work shows the title and file and asks whether to send each one
back to the writer or dismiss it. After the final decision, the Run resumes
within the existing round allowance and evaluates its usual routing and stops.
A blocking regression goes into the repair set without a decision.

A run that hits its ceiling, its
idle limit or a rejected repair loop stalls with the reason on the Goal's
findings status, and a person chooses from there: **another round** (one
transition past the stop, consumed once — a repair *and* a review may need two
presses, not one), **merge anyway** (records the exact unresolved blocker IDs,
the head, and the reason, `by: 'person'`, then hands off to the existing merge
action with its own expected-head precondition — this never edits a check,
CI, review or finding to passing, and never merges by itself), or **drop**
(stops dispatch and keeps every partial answer, claim and lane; nothing here
deletes the Goal). A stopped run's decision is bound to the exact stamp the
person read it at, so a resubmission of that same stamp replays the outcome
already reached rather than either double-spending a round or refusing a
lost-answer retry outright; a different action under a stamp already used is a
genuine conflict and refuses. The check and the action are one step in the
run's own queue, so two submissions of one read never both apply. Merge anyway
asks only for a bound pull request, not for posting to be on. A Goal that is
wrapped, being wrapped or from a backup takes no decision at all; a person may
also decide a single finding themselves from its history — withdraw it, or
accept or reject a repair once one is claimed — with a reason, recorded as a
person's verdict.

Posting is on by default the moment a Goal is bound to a pull request — bound
by host-observed evidence, never by a URL anyone typed — and off for a Goal
with none, kept entirely on the desk. A person may turn it off for a bound
Goal too. A posting that paused (the pull request moved, a comment was edited
by hand, the pull request could not be read) or whose answer was lost waits on
the Goal's Findings pane for a person: **post again** reads the pull request
back first — one exact copy is recorded where it is and never sent again,
several are left for the person to look at, and none, with the person having
asked, is the one fresh attempt — and **skip** records, with the person's
reason, a gap the receipt carries. Rounds kept on the desk before a pull
request was bound are posted only when a person previews exactly what would
go and confirms it. When a wrap finds a posting still unsettled after working it to its
end, it refuses to finish until the person says `publicationGaps: 'record'`,
which writes each one into the receipt as a gap rather than silently dropping
it. A wrap's receipt freezes every finding the Goal owned and any override a
person recorded, by id — a later Goal can carry an unresolved one forward by
reference, same id, same original Seat, the source receipt untouched.

`packages/server/flows/review-pr.yml` is the shipped shape this section
describes: a fixer, two independent reviewers, a mechanical check, and a
person referee gated on the pull request the review actually judged still
being open. It is an ordinary file, edited like any other — nothing in the
engine reads its name.

## Triggers

A flow is started by a person pressing a thing, or by a project's own
committed declaration doing it on their behalf. The ladder:

```
Run manually  →  PR opened / pushed  →  Issue labelled / closed / commented  →  Schedule  →  Webhook
```

The first four rungs exist. A project names them in `triggers.yml`, in its
`.harnessdesk` folder — a pull request, an issue, or an interval, what each
firing opens, how firings group into one Goal, and a bounded budget — and
that declaration runs nowhere until a person arms it on their own machine,
with the exact flow, Seats and commands it would run shown first. An issue
trigger that reads comments says whose count with `from: me | collaborators |
anyone` (only the armed account's, by default), and a comment the desk posted
itself never fires one. Arming,
history and the machine's own pause and daily cap are covered in
`docs/multi-agent.md`'s Intake section; nothing here changes how a person-started
flow works. A webhook or an inbound message source is still undecided: Intake
reads only host-validated facts it polled itself, and any future source enters
that same boundary rather than a listener of its own.

A project can also take requests in words from its threads: a trigger on
`issue` or `pull-request` with `events: [mentioned]` and `opens: { lead: true }`
hands a comment whose first line starts with `@harnessdesk` to the Lead, which
drafts a plan for the person to approve. It never starts a flow directly —
a triggered flow receives no outside text, so it could not know what was
asked. `docs/multi-agent.md` says exactly which comments ask.

### Every time

*Every time…*, on a shape (from the front door) or an Agent (from its page),
composes exactly that declaration rather than a person hand-writing YAML: the
source (pull request, issue or schedule), its finite fields, the Goal grouping
and dedupe keys, budget, and — for a pull request or an issue — whether a
later firing continues an open Goal's round or only records the fact. For
an issue or a pull request, *When someone asks @harnessdesk* drafts a request
trigger instead: the Lead is its only target and the other events turn off,
each saying why on hover, and *Who may ask* picks `from`. A
schedule draft starts at 60 minutes, visibly editable; nothing here invents a
field `triggers.yml` cannot already carry. *Save* writes the working tree
alone, through the same guarded transaction a shape or an Agent field uses,
and answers *Saved. Commit this file before arming* — it is never itself
consent. Arming stays exactly what it was: the existing preview, bound to the
*committed* bytes, and an explicit Arm. An unsaved shape is saved first, so no
trigger ever names a renderer-only draft; an existing, unreadable
`triggers.yml` refuses an addition rather than risk losing a declaration it
cannot parse.

---

## What lands on top of this

- **Jury** — blind cross-agent review lands above, not instead of, the
  findings ledger this section describes: raising, the blind round and its
  budget are built; a jury's own idea, *normalising several findings into one
  consensus or disagreement*, is not — this ledger deliberately makes no
  semantic guess that two reviewers meant the same thing. A jury **is a
  flow**, not a second engine: a round of N reviewer steps plus a view over
  the same records.
- **Landing Queue** — deciding the order several agents' branches land in.
  It needs exactly the dependency and outcome machinery here, and needs it
  sound.
- **Evidence Pack / Change Receipt** — a run is the natural unit a receipt is
  cut from, so every run already emits a durable, machine-readable record:
  started, seated (with the seat as the desk describes it), each round opened,
  each outcome, each check and what it exited with, and how it ended. Rendering
  it is not this feature's job.
