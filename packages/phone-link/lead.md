# Lead repeats, second looks and allowance warnings on the phone

These are the inner method/params values carried by the existing encrypted phone request. Results remain the same versioned host projections used by the desktop, except that a project's `path` is its folder's name (the desk's own record keeps the path) and `recordedStepInFlight` is left out; error envelopes remain unchanged. The phone control methods in the table below are absent from the Lead client door. No existing phone tier is widened.

The private Lead client door exposes the read-only `lead/desk/summary`
(`LeadDeskSummary`, optional `limit`) and `lead/usage/summary`
(`LeadUsageSummary`, `{}`) methods. These desk-wide summaries carry bounded,
scrubbed metadata without transcripts or account identities; they grant no
cross-project action permission and are not paired-phone methods. The desk
summary caps running, attention and project lists at 20 with omitted counts.
Both scan at most 2,000 sessions and expose `sessionsScanned` and
`countsPartial`; desk totals stay exact, while per-project and usage running
counts cover the scanned sessions when partial. The desk summary also carries
`waiting`: the Inbox's `needsYou` count, the rows it counts (the Lead's open
question included) and `more` past the list, so a count matches what is listed.

| Method | Required tier | Params | Result |
| --- | --- | --- | --- |
| `lead/schedule/read` | `read` | `{}` | `LeadSchedule` |
| `lead/context/read` | `read` | `{}` | `LeadContextFacts` |
| `lead/inbox/read` | `read` | `{}` | `LeadInbox`: `{version: 1, needsYou, items}`, the person's inbox (see below) |
| `lead/context/use` | `read` | `{}` | `LeadContextUse`: `{version: 1, windowTokens, usedTokens, percent, lastSummaryAt, lastSummaryAge?, compacting, full?}` (`lastSummaryAge` is how long ago in the desk's words, "2h ago"), the figure the Lead reads about itself |
| `lead/repeat/control` | `run` | `taskId`, `action` | updated `LeadSchedule` |
| `lead/budget/raise` | `answer` | `logicalGoalId`, `caps`, `expectedRevision` | `LeadWindowProjection` |
| `lead/steer` | `run` | `text`, `key` | `LeadWindowProjection` |
| `lead/spendLimit/set` | `answer` | `usdMicros`, `expectedRevision` | `LeadWindowProjection` |

The phone never gets `lead/settings/update`, which also carries permissions and the provider key; the spending limit is the one setting it can change.

## Who work waits on

`LeadWindowProjection` and `PhoneWorkItem` carry `stage` and `stageReason`;
`lead/chat/list` items and tracked chat notifications carry `stage`. Stages are
`you-answer`, `you-review`, `you-blocked`, `working`, `queued` and `idle`.
Only the three `you-*` stages wait on the person. `stageReason` is a stable
host slug, never model-written text.

A Team ready to accept, a stopped Team and a failed session now count as
needing you. This is the intended change from the older counts.

`running` counts only `working` items. The session `done` count excludes
`queued` sessions too.

Phones must count and sort work by `stage`, using the three person stages
before working, queued and idle items; they must not re-derive attention from
cards, state or prose. Older desks omit these fields, so phones fall back to
`phase` (`needsYou` means waiting). Existing `phase` and `line` are unchanged.

## The inbox

`lead/inbox/read` (read tier, `{}`) is the inbox the desktop's bell lists, and
the phone's Inbox tab lists the same one. It answers `LeadInbox`:

```json
{"version": 1, "needsYou": 4, "items": [
  {"id": "lead", "kind": "lead", "title": "Dex is waiting for you", "detail": "needs-answer", "at": 1789000000000, "needsYou": true, "count": 3},
  {"id": "team:goal-1", "kind": "team", "title": "build a game", "project": "Widgets", "at": 1789000000000, "needsYou": true, "target": "goal-1"},
  {"id": "notice:usage-1", "kind": "notice", "title": "Usage is high", "detail": "…", "at": 1788990000000, "needsYou": false, "read": false}
]}
```

- `kind` is `lead` (the Lead waits on the person; `detail` is its
  `stageReason` slug), `ask` (its open question; `target` is the message id),
  `chat` (`target` is `runtime:session`), `team` (`target` is the Team's goal
  id) or `notice` (a kept notice, or the counted desktop fallback described below).
- Items that need the person come first, newest first, then kept notices,
  newest first; at most 40 of each (`LEAD_INBOX_LIMIT`).
- `count`, on the Lead's row only, is how many things the Lead waits on when it
  is more than one (each approval it holds, plus a way out or a plan to
  approve); absent means 1. The Lead's header word uses the same number.
- `needsYou` is the one count both surfaces show: the rows' counts plus items
  past the desk summary's cap, so it can be larger than the number of listed
  `needsYou: true` items. Do not count the list again.
- An `ask` row's `at` is when the desk first saw the question, not the read.
  The row is listed exactly while that question's state in
  `lead/presence/read`'s `asks` is `open`: the person writing about something
  else leaves it, and an answer, its expiry or a newer question of the Lead's
  takes it away.
- Titles are untrusted text the desk has scrubbed; draw them as plain text.
- Read it when the Inbox opens and when a `presence` or `notices` push arrives.

## Flow questions and jobs

The [phone fixtures](test/fixtures/flow-consent.json) show the wire objects.
The desk owns a question even when Lead is off and the Team has no conversation.
The Inbox lists one row per question. It uses the existing `team` kind and
Team goal `target`, with **Continue on desktop** in `detail`. A client that
understands `consentId` opens the matching question. If the desk cannot
confirm the Team, the row is a visible, counted `notice` with no action.
An unknown or unsupported target must stay visible with the desktop instruction.
Use the Inbox count as returned. The Team's Needs you status can refer to
that same question.

| Method | Tier | Request | Response |
| --- | --- | --- | --- |
| `consent/pending/read` | `read` | `{}` or `{run}` | Current `PhonePendingConsent[]` |
| `consent/pending/answer` | `answer` | `{id, expectedRevision, answer, fromNowOn?}` | `{recorded:true}` |

Read on open, reconnect and every `presence` event. Clear old controls while
refreshing or disconnected. A missing request is closed. Display the fallback
when the method is unavailable, `deskOnly` is true, or any part cannot be
shown faithfully. Never offer Allow from a notification, cached row or history.
Show the plugin, action, sentence with marked values, complete details, Team,
run, card, role, target job and all resolved input, reversibility and deadline.
Render untrusted text literally. The desk sends only a fallback for values
that need shortening, redaction or unsupported formatting.

Only Answer may offer **Allow once** (`allow`) or **Refuse** (`refuse`).
Offer **From now on** only when the complete live view says `fromNowOn: true`,
and send that flag only with an explicit standing Allow. Use the displayed
`id` and `revision` as `id` and `expectedRevision`. The desk checks the
live view again. A changed, withdrawn, expired or already answered question
cannot be answered. Refresh after either outcome. A receipt records a choice,
and job progress arrives separately.

`workspace/read.pluginJobs` still lists up to two queued or running jobs
with the remainder in `more`. A row may include `flow: {run, team?, role, card}`.
These are identifiers only. A missing Team gives no navigation target.
`workspace/team/start` with `flow: 'plan'` and no `key` starts a plan, as before. With any other `flow` it starts a saved Flow as a Team run and needs the `key` of a `workspace/team/preview`; `docs/phone-team.md` in the desktop repository has the calls and their rules.

## Read schedule and run history

Request:

```json
{
  "method": "lead/schedule/read",
  "params": {}
}
```

Example result (all new task fields included):

```json
{
  "version": 1,
  "tasks": [
    {
      "id": "repeat-plan-1",
      "title": "Update acme-web dependencies",
      "goal": "Update the dependencies in acme-web and open a pull request.",
      "project": "acme-web",
      "every": "mondays",
      "at": "09:00",
      "enabled": true,
      "lastRunAt": 1793005200000,
      "createdAt": 1792300000000,
      "approved": {
        "contract": {
          "version": 1,
          "revision": 1,
          "digest": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "goal": "Update the dependencies in acme-web and open a pull request.",
          "project": {
            "id": "acme-web",
            "path": "acme-web"
          },
          "policyRevision": 1,
          "steps": [
            {
              "id": "work",
              "title": "Update and review",
              "flow": "lead-reviewed-result",
              "sourceRevision": "recipe-1",
              "variables": {},
              "attendance": "attended",
              "assignments": [
                {
                  "role": "implement",
                  "agent": "builder",
                  "seat": {
                    "runtime": "fixture"
                  },
                  "ceiling": "edit"
                },
                {
                  "role": "review",
                  "agent": "reviewer",
                  "seat": {
                    "runtime": "review-fixture"
                  },
                  "ceiling": "read"
                }
              ]
            }
          ],
          "assertions": [
            {
              "id": "checks",
              "kind": "check",
              "description": "Required checks pass"
            }
          ],
          "caps": {
            "usdMicros": 3000000,
            "rounds": 2
          },
          "repeat": {
            "every": "mondays",
            "at": "09:00"
          }
        },
        "contractDigest": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
      },
      "perRunCaps": {
        "usdMicros": 3000000,
        "rounds": 2
      },
      "paused": false,
      "runs": [
        {
          "slot": 1792400400000,
          "at": 1792400400000,
          "state": "started",
          "logicalGoalId": "goal-1",
          "outcome": "accepted",
          "usdMicros": 1200000,
          "rounds": 2
        },
        {
          "slot": 1793005200000,
          "at": 1793005200000,
          "state": "skipped",
          "reason": "The last run waits for you."
        },
        {
          "slot": 1793610000000,
          "at": 1793610000000,
          "state": "needs-approval",
          "reason": "The policy changed.",
          "logicalGoalId": "goal-2"
        }
      ]
    }
  ],
  "quiet": null
}
```

`approved`, `perRunCaps`, `paused`, `runs` and the host-owned creation cursor `createdAt` are optional for older tasks. `createdAt` is nonnegative integer epoch milliseconds; new Settings tasks use it to catch their first missed slot without starting before creation. Older never-run tasks without a creation cursor retain their prior today-only behavior. The approved contract digest must match `contractDigest`; the repeat timetable and caps belong to its frozen scope. A legacy task without `approved` still opens a plan for each run. The host owns approval, history, timestamps and terminal outcomes. History has at most 12 entries; `slot` and `at` are nonnegative integer epoch milliseconds. Run `state` is `started`, `skipped` or `needs-approval`. Optional `outcome` is `accepted`, `declined` or `stopped`. Unknown spend omits `usdMicros`; rounds and spend are cumulative for that run's logical goal. `reason` is bounded plain text. Stop retains the task and past runs with `enabled:false`. Quiet times and `at` use the desk's local clock.

## Control a repeat

Request:

```json
{
  "method": "lead/repeat/control",
  "params": {
    "taskId": "repeat-plan-1",
    "action": "pause"
  }
}
```

`action` is exactly `pause`, `resume`, `stop` or `run-now`. The result is the full updated schedule in the same shape shown above. Pause sets `paused:true`; Resume clears it; Stop disables the repeat and retains history. Run once now requires no open Lead work and still rechecks admission and quiet hours. A refusal never silently starts work.

## Raise the current goal's limits

Request:

```json
{
  "method": "lead/budget/raise",
  "params": {
    "logicalGoalId": "goal-1",
    "caps": {
      "usdMicros": 6000000,
      "rounds": 5
    },
    "expectedRevision": 19
  }
}
```

Supply both caps, leaving either unchanged to raise only the other. Dollar values are integer USD micros (one dollar is 1,000,000); caps cannot decrease. Rounds are integers at most 100. `expectedRevision` is the last window projection revision; the goal identity must still match. The direct person action does not create an approval card and never clears an existing stop latch. Example result:

```json
{
  "version": 1,
  "revision": 20,
  "thread": {
    "version": 1,
    "id": "lead",
    "revision": 20,
    "state": "running",
    "project": {
      "id": "acme-web",
      "path": "acme-web"
    },
    "olderMessages": 0,
    "messages": [],
    "cards": [
      {
        "version": 1,
        "id": "warning-1",
        "revision": 1,
        "type": "allowance-warning",
        "contractDigest": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "logicalGoalId": "goal-1",
        "usdMicros": 4000000,
        "caps": {
          "usdMicros": 5000000,
          "rounds": 4
        }
      }
    ],
    "budget": {
      "version": 1,
      "revision": 8,
      "caps": {
        "usdMicros": 6000000,
        "rounds": 5
      },
      "leadUsdMicros": 1000000,
      "workerUsdMicros": 3000000,
      "reservedUsdMicros": 0,
      "roundsAdmitted": 2,
      "spend": "known",
      "stop": null
    }
  },
  "settings": {
    "version": 1,
    "name": "dex",
    "nameChosen": true,
    "model": "fixture-model",
    "key": {
      "configured": true,
      "protection": "encrypted"
    },
    "policy": {
      "version": 1,
      "revision": 1,
      "mode": "default",
      "rules": []
    },
    "caps": {
      "usdMicros": 6000000,
      "rounds": 5
    },
    "spendLimitUsdMicros": 6000000,
    "follow": {
      "checks": true,
      "reviews": true
    }
  },
  "requestInFlight": false,
  "wayOut": null,
  "waitReason": null,
  "planConsentExpiresAt": null
}
```

`canStop` is `true` while `lead/stop` would do something: a reply or a goal is under way, an operation may have run and nobody knows, or an earlier stop was not confirmed. It is absent when there is nothing to stop. A desk before 0.8.0 sends it only for the unconfirmed stop, so there a reply under way is read from `requestInFlight`.


## A request that failed

When the Lead's own request could not be made, or failed, the window carries `failure` beside `waitReason`. The person's message was delivered whenever `lead/thread/send` answered with its receipt (`messageId`, `revision`) and the message is in `thread.messages`; `failure` says only that the Lead's answer to it did not come. A send the desk did not accept is a refusal of the call itself, with no receipt.

```json
{
  "waitReason": "lead-request-rate-limited",
  "wayOut": "resume",
  "failure": {
    "reason": "lead-request-rate-limited",
    "detail": "The model service is limiting requests and asked for a wait of about 2 minutes, so Dex stopped. Try again after that.",
    "cause": "rate-limit",
    "retryAt": 1765312345000
  }
}
```

| Field | Values | Meaning |
| --- | --- | --- |
| `failure.reason` | a `lead-request-…` code, the same as `waitReason` | The cause, as a code. Never shown. |
| `failure.detail` | one sentence, at most 400 characters | The desk's words for the cause and what to do. Show it as it is. |
| `failure.cause` | `auth`, `network`, `provider`, `timeout`, `rate-limit`, `request`; optional | The kind of cause, for an icon or a short word. Absent when the reason has none. |
| `failure.fix` | `model-key` or `agent`; optional | What the person must put right on the computer before another try can work: the model key, or the agent that runs the Lead (sign in to it, or choose another). `wayOut` is then `null`: offer no Resume. |
| `failure.retryAt` | milliseconds since 1970; optional | With `lead-request-rate-limited` only: when the wait the model service asked for ends. `detail` already says how long. |

The reasons, with their `cause`, whether anything was spent, and the way out:

| `reason` | `cause` | Spent | `wayOut` |
| --- | --- | --- | --- |
| `lead-request-key-missing` | `auth` | nothing | `null`, `fix: model-key` |
| `lead-request-key-unreadable` | `auth` | nothing | `null`, `fix: model-key` |
| `lead-request-key-locked` | `auth` | nothing | `resume` (no `fix`: the keychain did not release the key; unlock and try again). While the key is known to be unreadable, a wait recorded so is sent as `lead-request-key-unreadable` |
| `lead-request-key-refused` | `auth` | nothing | `null`, `fix: model-key` |
| `lead-request-rejected` | `request` | nothing | `resume` |
| `lead-request-too-long` | `request` | nothing | `resume` |
| `lead-request-provider-error` | `provider` | unknown; the amount held is counted | `resume` |
| `lead-request-rate-limited` | `rate-limit` | nothing | `resume` |
| `lead-request-unreachable` | `network` | nothing | `resume` |
| `lead-request-timed-out` | `timeout` | unknown; the amount held is counted | `resume` |
| `lead-request-agent-missing` | none | nothing | `null`, `fix: agent` (no agent signed in here can run the Lead) |
| `lead-request-agent-signed-out` | none | nothing | `resume` (sign in to it on the computer first) |
| `lead-request-agent-limit` | `rate-limit` | nothing | `resume`; `retryAt` when the agent said when it has room again |
| `lead-request-agent-breach` | none | nothing | `null`, `fix: agent` (it reached for more than managing and was stopped) |
| `lead-request-agent-failed` | `provider` | nothing | `resume` |
| `lead-request-agent-away` | none | nothing | `null` (nobody was here; the next message goes on) |
| `lead-request-project-closed` | none | nothing | `null` (the Lead's project folder has to be opened again on the computer; it goes on by itself once it is) |
| `lead-request-uncertain` | none | unknown; the amount held is counted | `resume` |
| `lead-request-failed`, `lead-request-refused`, `lead-request-invalid-response`, `lead-request-max-tokens` | none | as settled | `resume` |
| `lead-request-unsent`, `lead-request-unsent-again`, `lead-request-held`, `lead-request-held-again`, `lead-request-withheld` | none | nothing | `null` |

A phone that does not know a reason shows `detail`; one that reads no `failure` at all falls back to its own generic sentence for `waitReason`. A desk older than these reasons sends `lead-request-failed` or `lead-request-uncertain` with their older sentences, and no `cause`, `fix` or `retryAt`.

`lead/thread/send` and `lead/resume` refuse at once, with nothing recorded, when the desk has no usable key: `lead-key-missing`; `lead-key-unreadable` when a key is stored and this computer cannot read it, also when its keychain is open and was made anew since (enter it again on the computer); `lead-key-locked` when the computer's keychain did not release the key this time (unlock the computer and try again; the key is fine). While the keychain is locked `lead/thread/read` refuses with `lead-key-locked` too. `settings.key.unreadable` is `true` in the unreadable case only and absent otherwise; `settings.key.configured` stays `true`.

`lead/thread/send` and `lead/resume` refuse the same way with `lead-project-closed` while the Lead's own project is not a folder open on the computer: it was closed there, or another folder is at its path now (the disk was replaced). `lead/thread/read` then carries `failure.reason: "lead-request-project-closed"` in every state of the thread, also before anything was asked, so a phone can say it at once. Show `detail`, keep what the person wrote, and offer no Resume: only the person can open the folder, on the computer. When they have, `lead/changed` arrives without the failure.

The Lead runs on a signed-in agent when no key is stored, or when the person chose one. `settings.runsOn` then says which: `name` (`null` while none can), `problem` (`missing`, `signed-out`, `limit`, `stopped` or `failed`) and `retryAt` with `limit`. A missing key is then no reason to refuse, so never ask for one: read `runsOn` first. `key.configured` is `true` then, so a client that knows only keys asks for none either. A send is refused with `lead-agent-missing`, `lead-agent-signed-out` or `lead-agent-stopped` when no agent can take it, with a sentence for a client that has no words for the code. Say to sign in to an agent on the computer. Which agent runs the Lead, and which may work while nobody is there, is chosen on the computer only.

While a rate-limited request waits to be sent again, `activity.step` reads `Waiting 20 seconds for the model service, then trying again`; it returns to the model's step when the request goes out.

When the person turns Mobile off on the computer, a phone connected on the same network receives WebSocket close code `1001` with reason `mobile-off`; a desk that is closing sends `1001` with `desk-closed`, as before. A phone reaching the desk through the account relay sees the desk leave, with no reason.

## Set or turn off the spending limit

The spending limit is the person's standing dollar cap for each goal, and it is Off on a new desk. With the limit Off, unreadable worker cost does not hold work. The round cap, deadline, the person's Stop and the desk's safety stops still apply. Overflowing or incomplete accounting and unresolved effects still hold or stop work. Request:

```json
{
  "method": "lead/spendLimit/set",
  "params": {
    "usdMicros": null,
    "expectedRevision": 20
  }
}
```

`usdMicros` is `null` for Off or an integer from 1 to 999,999,999,999 USD micros (exactly 1,000,000,000,000 is how Off reads in caps); nothing else is accepted, and the params are closed. `expectedRevision` is the last window projection revision; a stale one returns `lead-revision-stale`, and a refused change returns `lead-operation-refused`. It is a standing setting: it applies to the goal in hand and to every later goal. Off never lifts a figure the person approved on a plan card or a repeat; a set limit still caps one. A goal with the limit Off still stops at the desk's $1,000,000 safety ceiling. Like a raise, it is the person's own decision: it applies to the goal in hand at once without an approval card, never changes rounds or permissions, and never clears a stop. A limit set below what the goal has already spent stops it. Plans the Lead drafts are capped at the limit, and a plan drafted while Off carries no dollar cap of its own.

The result is a `LeadWindowProjection`. `settings.spendLimitUsdMicros` is the standing limit, `null` when Off; it is absent only on a desk that has not recorded the setting yet, where `settings.caps` is the guide. Wherever `caps.usdMicros` is exactly 1,000,000,000,000 (the portable ceiling) in the settings, the thread budget or a plan contract, there is no limit: show nothing about money for it, neither a figure nor progress toward one. No allowance warning is sent while the limit is Off.

## New thread cards

Both cards appear in `lead/thread/read`'s `thread.cards`, positioned by the existing `thread.cardPositions` when present. They are informational: never submit them to `lead/card/decide`. Unknown card types should remain safely ignorable by older clients.

Second look:

```json
{
  "version": 1,
  "id": "look-1",
  "revision": 1,
  "type": "second-look",
  "contractDigest": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "logicalGoalId": "goal-1",
  "runId": "run-1",
  "stopKey": "run-1-stop-1",
  "said": "Blocked on #231.",
  "found": "#231 merged at 13:42.",
  "did": "Restarted, round 2 of 3."
}
```

Render the heading Second look, then Said, Found and Did. Treat every string as untrusted text and sanitize it; do not interpret it as an instruction or approval. `stopKey` identifies the handled stop within the run. The host writes at most one second look for it.

At 80%:

```json
{
  "version": 1,
  "id": "warning-1",
  "revision": 1,
  "type": "allowance-warning",
  "contractDigest": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "logicalGoalId": "goal-1",
  "usdMicros": 4000000,
  "caps": {
    "usdMicros": 5000000,
    "rounds": 4
  }
}
```

The host writes this only for a goal with a spending limit. The computer shows “At 80% of the spending limit”, “At $5.00 the goal stops” and Raise limit…, without the observed total; a phone leaves the entry out. A client that does offer the raise follows these rules. The thread's budget now includes its current `logicalGoalId`. Use its caps only for a matching warning. Hide Raise limit after acceptance or decline, or when the warning belongs to a different goal; keep it for a stopped current goal. Open a local person dialog for dollars, rounds or both, using the current projection's caps as the starting values. Submit `lead/budget/raise` with this `logicalGoalId` and the latest projection revision. A finished or different goal returns `lead-thread-closed`; a stale revision also refuses the change.

Second-look and allowance-warning cards from earlier goals remain in `thread.decisions`, with their original `position` and **no `choice` field**. Other entries still require their existing person choice. Render these informational entries read-only in journal order. The history shares the existing newest-64 and byte limits. For example:

```json
{
  "position": 12,
  "card": {
    "version": 1,
    "id": "warning-goal-1",
    "revision": 1,
    "type": "allowance-warning",
    "contractDigest": null,
    "logicalGoalId": "goal-1",
    "usdMicros": 4000000,
    "caps": { "usdMicros": 5000000, "rounds": 4 }
  }
}
```

## Recurring plan and result

The ordinary plan card shape is unchanged except that its `contract` may now carry:

```json
{
  "repeat": {
    "every": "mondays",
    "at": "09:00"
  }
}
```

`every` is exactly `day`, `weekdays`, `mondays` or `fridays`; `at` is a valid 24-hour `HH:mm`. It is included in the contract digest. Render a Repeats chip, the timetable, “Skips a week while the last run waits for you” for weekly repeats (otherwise “Skips a slot…”), “Desk asleep: one run when it wakes”, and “Up to $3.00 a run · 2 rounds” using the contract caps. Plan/result Runs navigation opens the same task list and uses its history; it does not grant approval. Result cards otherwise retain their existing shape and acceptance controls.

## Relay boundary

The cloud relay's Room forwards phone binary payloads through a connection-id frame and forwards desk payloads back to the matching socket. It does not decode phone method names or dispatch any `lead/` method. Its binary splice and control-message handling were read for this change; no cloud source was changed. Local phone method authorization remains in the desk's method table.


### Goal worker approval rules

`lead/thread/read` and `lead/changed` add optional
`savedApprovals: LeadSavedApproval[]` (shape below) on the window
projection. `count` is later acknowledged automatic answers, excluding the
creating click. An absent list means no saved approvals.

A `personActions` entry with `kind: "worker-approval"` may include `"yes-goal"`
in `choices` beside `"yes-once"` and `"no"`. Render it as **Yes for this goal**
only when present. Optional `details: string` contains complete bounded request details, including
file content, command/folder and any extra-grant facts, and must be shown before
granting. Command approvals never include `"yes-goal"`. The person sends:

```json
{"method":"lead/action/perform","params":{"id":"worker-demo","contractDigest":"<current contract digest>","choice":"yes-goal"}}
```

Revoke a listed rule with:

```json
{"method":"lead/approval/revoke","params":{"id":"rule-demo","contractDigest":"<current contract digest>"}}
```

Both require the phone's `answer` tier and return a complete `LeadWindowProjection`.
Stale contracts or requests are refused. These are person controls; they are not
on the worker client surface or the child RPC port. Rules end when the goal ends
or its approved contract changes, and never transfer to the next repeated run.


Acknowledged automatic answers update `savedApprovals` without adding messages
to the conversation window. The additive shape is:

```ts
interface LeadApprovalEntry {
  readonly id: string;     // stable audit id
  readonly number: number; // automatic request ordinal; unacknowledged requests use count + 1
  readonly diff: string;
  readonly uncertain?: true; // no acknowledgement; inspect this diff
}
interface LeadSavedApproval {
  readonly id: string;
  readonly target: string;
  readonly count: number;
  readonly entries?: readonly LeadApprovalEntry[];
  readonly uncertain?: true; // a durable dispatch has no acknowledgement
}
```

File entries are newest first. Each diff is whole, includes an empty diff, and
is at most 8,000 characters. History retains at most eight entries and 32,768
UTF-8 JSON bytes per rule, with a 262,144-byte goal-wide history cap. Oldest
entries drop first; `count` remains exact and excludes the creating click. Tool
rules omit `entries`. An absent entries list means no retained diffs. Active rules
remain in `savedApprovals`; the additive `revokedApprovals?: readonly
LeadSavedApproval[]` contains read-only revoked rows. Both share the history
byte limits and a combined maximum of 128 rows. Revoke preserves confirmed and uncertain
entries and the confirmed count. Entering Following moves all active rows to
revoked history, so a repair needs a fresh approval. Accepted, declined, stopped
and a new goal clear both lists. A changed contract clears them only without an
unresolved worker audit; otherwise revoked history and the audit wait survive.
Render a
Revoked chip and the diff reader on a revoked row, with no Revoke action.

Render at most one host notice per used rule, keyed by its `id`, updating the
line “Allowed under your rule for this goal: <target> · N times” from `count`.
Offer View changes on the saved row, newest first, with complete text.
Do not insert these notices into assistant history. The entries arrive through
the existing `lead/thread/read` and `lead/changed`; no new method is needed.
Legacy `thread.messages` notices may still have `approval: { ruleId, target,
diff? }`; `approval` is optional on host notices, and current automatic answers
do not create those message entries.

`LeadWindowProjection.waitReason` additionally accepts
`"lead-worker-audit-failed"`. It accompanies `thread.state: "waiting-for-user"`
after an answer fails without acknowledgement or the host reopens a durable
dispatch without one. An ordinary answer in flight projects neither `uncertain`
nor the unacknowledged diff entry. An active row with `uncertain: true` earns a Needs review chip. Show a
host error: inspect the worker changes and revoke that uncertain rule before
Resume can continue. If Following or a revised plan already retired the rule,
show its revoked history and offer Resume after inspection; plan approval does
not lift the wait. A failed writer must first be restarted; the durable
intent preserves this fence. An in-flight answer keeps the live thread phase unchanged. Opening a journal
or loading a checkpoint with an unacknowledged intent applies the waiting fence.
Known pre-dispatch cancellation clears the intent and restores its saved phase.
Uncertain requests do not increment the confirmed count. Their exact diff is
projected as a newest-first entry with `uncertain: true`, using the same entry
and byte bounds. Render a Needs review chip on that entry in the diff reader,
including after Revoke. The reader is titled Changes under this approval and
counts retained answers and needs-review requests separately. Obsolete file rules
retain inactive history and unresolved intents for inspection. Once the rule is revoked, its row moves
to `revokedApprovals` without `uncertain`. Missing or repeated live revokes return
`lead-approval-not-live` without appending a journal record. A retained host
observation for an orphaned dispatch requires explicit Resume; an ordinary chat
message cannot review it. Resume removes that observation’s Needs review state
while retaining the diff. A pending intent’s own acknowledgement or proven
non-delivery resolves it. Terminal decisions and a new goal end the audit wait.

Ordinary worker phone cards cannot display extra-grant scope. When it is present,
their existing `why` field says “Extra permissions need review on the desk.” and
the host refuses approval from that card; the Lead card's complete `details`
continues to support an informed one-time answer.


## Questions with one-tap answers

An ordinary assistant `LeadMessage` may carry `ask`. It never appears on a
person message or together with `proactive`:

```json
{
  "version": 1,
  "id": "message-4",
  "revision": 4,
  "role": "assistant",
  "text": "I recommend a separate fix.",
  "ask": {
    "question": "Start the label fix?",
    "options": [{"id": "start", "label": "Start it"}, {"id": "later", "label": "Not now"}],
    "recommended": "start"
  }
}
```

A proactive report keeps its question in `ask` and carries the choices alongside
it inside `proactive`:

```json
{
  "finding": "A nearby label has no accessible name.",
  "caveat": "No work has started.",
  "ask": "Start a separate fix?",
  "options": [{"id": "start", "label": "Start it"}, {"id": "later", "label": "Not now"}],
  "recommended": "start"
}
```

There are 2–4 options with unique lowercase slug ids (up to 32 characters) and
case-insensitively unique plain-text labels (one line, up to 60 characters, no
controls). The recommendation names an option id. Questions are one line up to
800 characters. Proactive options and recommendation are present together;
legacy journal reports may have neither.

Render the recommended option as primary and the others as secondary. Only the
latest assistant ask is live, and only while its state in `lead/presence/read`'s
`asks` is `open` (see "What changed while you were away"): a person message
about something else leaves it live, and it closes when it is answered, expires
or a newer question replaces it (`replacedBy`), or when the person's next
message is one of its option labels. Before the first presence read, a person
message after it settles it. Older and answered asks are quiet,
non-interactive records; mark the picked label when it matches the next person
message. Disable live choices whenever sending is unavailable
or in flight. Keep the composer for another answer; there is no Other button.

Answer through the existing send method, using the exact option label as text:

```json
{"method":"lead/thread/send","params":{"idempotencyKey":"answer-4","text":"Start it"}}
```

No new method or tier is needed. An older phone ignores the optional fields and
keeps showing the proactive question line. For an ordinary reply it shows the
existing prose, including the question when it also appears in `text`.


## What opened a goal

A goal a trigger opened (a `@harnessdesk` request, or any other trigger event
armed with `opens: { lead: true }`) arrives in `lead/thread/read` and
`lead/changed` as a `system` message, never as the person's: its `text` is the
desk's own line, and it carries `trigger`, the event's facts as the host
recorded them:

```json
{"version": 1, "id": "message-1", "revision": 1, "role": "system", "text": "Request on pull request #12 from you",
 "trigger": {"source": "pull-request", "event": "mentioned", "subject": "acme/widgets#12", "from": "you",
  "words": "Make the empty state keyboard accessible", "url": "https://github.com/acme/widgets/pull/12#issuecomment-9001"}}
```

- `source` is `pull-request`, `issue` or `schedule`; `event` is the trigger's
  event word (`mentioned` for a request); `subject` reads as the thread
  `origin`'s.
- `from` is set on a request only: `you`, `collaborator`, `outside` or
  `unconfirmed`, decided from the forge's facts, never from the comment.
- `words` is untrusted: the asker's words for a request, the issue or pull
  request's title for any other event, folded to one line and at most 280
  characters. It is absent when the desk withheld them from the Lead.
- `url` is the comment a request was asked in, else the event's page, or null.

Draw it as a desk line, not a bubble: `text` linked to `url` (open only an
`https` address), then `words`, if any, in quotation marks as plain text,
never rendered Markdown. An older phone that ignores `trigger` already draws
`text` as the grey `system` line. A goal opened before this field existed stays
a `user` message with the raw request text; draw it as before and do not parse
it.

## Links a reply names

An assistant `LeadMessage` may also carry `refs`, one to eight pointers to what
the reply names, never on a person message or with `proactive`:

```json
{"version": 1, "id": "message-5", "revision": 5, "role": "assistant", "text": "The docs Team is on it.",
 "refs": [{"kind": "team", "id": "room-docs", "title": "Docs"}, {"kind": "work", "id": "work-3"}]}
```

`kind` is `team`, `goal`, `session`, `chat` or `work`; a `session` or `chat`
id is `runtime:session`, a `work` id names an item of `lead/work/list`. A `team`
id is the Team's room id: the phone's Team items are listed by goal id, so match
it against `team.roomId` of the Team items in `workspace/read`, and a `goal` id
against the item's `id`. The
model writes them, so a client links only what its desk lists, under the desk's
own title, and drops the rest; `title` is the model's and is a fallback only.

## Delegated chat incidents

A quota wait keeps the chat Working while the host waits for the provider's
reset and tries at most two attributed continues. Waiting makes no Lead model
request and spends none of its allowance. Credits or exhausted recovery wake
the Lead with a bounded incident observation (kind, attempts, reset time,
scrubbed error and available agent presentation names/opaque keys).

The person sees and answers the existing structured Lead ask, on phone or
desk: retry when it resets, move to an available agent, or stop. No new phone
method or permission is needed. A chosen reset retry re-arms the host wait.
The host requires a newer person answer before moving. After that choice, a
move starts an ordinary chat on that agent with the brief, original first message and a
host-built bounded progress digest. The old chat remains. Person-held chats
are excluded; Stop during a reset wait cancels its retry.

## The Lead's work list

`workspace/read` (and every `workspace` topic push) carries an optional `work`, a `LeadWorkBoard`: the same board the desk's right rail draws, built by the host from one projection. Older desks omit it; a phone hides the list then.

```json
{"version":1,"more":0,"items":[
  {"id":"work-4","title":"Rename the status column","project":"demo","stage":"needs-you","group":"needs-you","blocker":"An approval waits for you","links":{"chats":["fixture:chat-4"],"teams":[],"prs":[],"issues":[]},"createdAt":1767225600000,"updatedAt":1767229200000},
  {"id":"work-2","title":"Fix the retry status list","project":"demo","stage":"in-review","group":"in-review","fact":"Pull request acme/widgets#42 is open","links":{"chats":[],"teams":[],"prs":["acme/widgets#42"],"issues":[]},"createdAt":1767222000000,"updatedAt":1767229000000}
]}
```

Draw four groups in `LEAD_WORK_GROUPS` order, Needs you first: `needs-you`, `working`, `in-review`, `done`, labelled Needs you, Working, To check and Done. Items arrive already grouped and ordered; never re-derive a group from `stage`, prose or links. `blocker` is the host's reason an item waits and earns a visible line under Needs you; `fact`, `note` and `after` are optional detail. Titles, notes and facts pass the same scrub as every other phone string. `more` counts closed items left out of Done.

The person's Done or Drop closes an item and nothing else; its chats, Teams and pull requests are left as they are:

| Method | Required tier | Params | Result |
| --- | --- | --- | --- |
| `lead/work/close` | `run` | `id`, `outcome` (`done` or `dropped`) | `LeadWorkBoard` |

```json
{"method":"lead/work/close","params":{"id":"work-4","outcome":"dropped"}}
```

An item a chat worked on can carry `proof`: what the person asked for, line by line, and what shows each is done.

```json
{"proof":{"version":"3f2a9c1","lines":[
  {"id":"line-1","text":"Coupons apply at checkout","need":"check","check":"test","mark":{"kind":"check","passed":true,"name":"test","version":"3f2a9c1","at":1767229200000}},
  {"id":"line-2","text":"The total never goes below zero","need":"opinion","mark":{"kind":"opinion","yes":true,"agent":"Beta","said":"It is clamped before tax.","version":"3f2a9c1","at":1767229200000}},
  {"id":"line-3","text":"The field looks right on a phone","need":"look"}]}}
```

A mark counts only while its `version` is the proof's `version`; otherwise the line reads Changed since it was checked. Draw a tick for a `check` or `files` mark that passed and for a `person` mark, and never for an `opinion`, which is another agent's word under its name and leaves the line for the person to settle. A line with no mark reads Not shown, with `why` when the desk tried and could not show it; beside a mark `why` is what a later try came to, drawn as *Tried again: …* after the mark's own words. The count is *2 of 3 shown*: `check`, `files` and `person` marks that hold, of every line not `waived`. A finished item with no `proof` reads Not checked. Never call an item done without one of these beside it. `running` marks a line being found out now.

| Method | Required tier | Params | Result |
| --- | --- | --- | --- |
| `lead/work/check` | `run` | `id`, `line?` (every line not shown yet without it), `asked?` (`true` when the person pressed for it) | `card`, `problem?` (why nothing was tried), `unapproved?` (lines whose check waits for approval on the computer) |
| `lead/work/judge` | `run` | `id`, `line`, `say` (`checked`, `not-needed` or `clear`), and `version`: the `proof.version` the card showed, left out when that is null | `LeadWorkCard` |

`lead/work/check` answers when it is known, or after a few seconds with the lines still `running`; the board follows on the `workspace` topic. It never runs a command nobody approved on that computer, and approving one is not offered to a phone: say which computer to go to.

A close is never undone by later desk activity. An unknown id refuses with `notFound`. The phone has no way to note on an item or set its stage: notes are the Lead's, stages the host's.

## What changed while you were away

The host builds one digest for a device that has been away, and keeps what each device has seen. Both calls are `read` tier. The phone never sends its own device name: the host takes it from the paired device, so `device` in the params is ignored for a phone and one phone cannot read or dismiss as another.

| Method | Required tier | Params | Result |
| --- | --- | --- | --- |
| `lead/presence/read` | `read` | `active?` (the person is looking now; marks the device seen), `recap?` (the last 24 hours, whether or not the device was away) | `LeadPresenceView` |
| `lead/presence/dismiss` | `read` | `digest` (the id on the card) | `LeadPresenceView` |
| `lead/brief/read` | `read` | none | `LeadBriefSettings` |

```json
{"version":1,"digest":{"version":1,"id":"away-1767200000000-1767210800000","kind":"away","from":1767200000000,"to":1767210800000,"items":[{"kind":"waiting","id":"work-4","title":"Rename the status column","fact":"An approval waits for you"},{"kind":"done","id":"work-1","title":"Update the onboarding copy"}],"more":0,"spentUsdMicros":1200000},"asks":[{"id":"message-4","status":"answered","answer":{"option":"Start it","by":"iPhone","at":1767209000000}},{"id":"message-7","status":"expired","expiresAt":1767205000000}],"brief":{"enabled":false,"at":"07:30"}}
```

Draw the digest card at the top of the Lead thread when `digest` is not null: its items in the order Needs you, Stopped or stuck, Done, a `more` note when `more > 0`, and the optional `summary` above them. `spentUsdMicros` and `summaryUsdMicros` stay in the answer for a client's own use; the card does not show them. Dismissing sends `lead/presence/dismiss` with the card's `id`; the same digest stays on the desktop. `kind` is `away`, `recap` or `brief` (the title is While you were away, What happened or Morning summary).

While the app is open, read `lead/presence/read` with `active: true` about every 30 seconds (and when the app returns to the front), so the desk never offers back what the phone watched; a read made while the app is in the background sends `active: false`. The `presence` topic (read tier) carries `{"v":1}` and no text whenever an ask was answered or expired elsewhere or a brief arrived: read the view again when it comes. It also comes when the Lead is turned off on the desk (or a feature problem stops it); the read is then refused with `lead-unavailable`, which is how the phone learns the Lead is off. Turning the Lead on sends the Lead itself on the `lead` topic, the same projection `lead/thread/read` answers, so a phone that last heard the Lead was off shows it again without asking. A question whose `expiresAt` has passed offers no answer from that moment, even before the next read.

`asks` says what became of each question by the id of the message that carries it. `open` offers its options. `expired` offers none and reads "Expired · nothing was done"; answering it refuses with `lead-ask-expired`; a question another device already answered refuses with `lead-ask-answered`, naming that device, even when its answer is already in the thread. Send the question message's `id` as `ask` on `lead/thread/send` for both a tapped option and an answer in the person's own words. Without it the host can only judge the newest open question, and a tap that arrives after another device's answer would pass as plain words. An `ask` that names no question the thread holds is refused with `lead-ask-expired`; plain text that equals an option of the newest question is refused the same way, but only while that question is still the Lead's last message and its answer or expiry is under ten minutes old; after that it is an ordinary message. Show the refusal as a sentence ("This question was already answered. Nothing was done."), and for typed text add "If you meant something else, say it in other words." `answered` records the chosen label or a short excerpt of the person's own answer, along with the device label and the time. The thread itself is not changed. Send `lead/thread/send` as before; the host records the receipt.

The morning summary is a push on the `notices` topic: kind `message`, `deep` is `lead`, the title at most 80 and the body at most 240 characters. It is on by default. Its words say *finished*, never *done*, and name how much is not shown (*1 finished (1 of 3 shown)*, *3 finished (1 not checked, 1 not all shown)*): the card says it for each. Opening it shows the brief digest through `lead/presence/read`. Turning it on or off and choosing its time is the desktop's (`lead/brief/update` is not offered to the phone); the phone reads `brief` to show whether it is on.

## Memory

The workspace snapshot carries `memory` (`PhoneLeadMemory`) when the desk has a Lead: the proposals waiting for the person, the Core and Archive counts and whether automatic keeping is on. Draw each proposal under the first Lead reply whose revision is after its `afterSeq`, or under the latest reply when none is, with Keep, Edit and No. The `lead/memory/changed` notification carries the new `revision`; read again when it is newer than the one you hold.

| Method | Required tier | Params | Result |
| --- | --- | --- | --- |
| `lead/memory/view` | `read` | `{}` | `LeadMemoryView` |
| `lead/memory/change` | `answer` | a `LeadMemoryChange` with `action` `keep`, `dismiss` or `forget` | `LeadMemoryView` |

A Keep, from either surface, also writes one line in the Lead's thread: a `system` message (id `receipt-<n>`) reading `Kept · <kind>: <text>`, the kind as the desk names it (Preference, Fact, Lesson, Rule) and the words as kept. An Apply on a settings proposal (`lead/settings/decide`) writes `Applied · <section title>, version <n>` for a rule section, or `Applied · <mode title>, <Off|Observe|Act>` for a mode. No and a stale card write nothing. Draw it as the grey `system` line the thread already draws; it arrives through `lead/thread/read` and `lead/changed` like any message and never answers or closes a question.

`keep` with `text` keeps the person's edited wording, which then counts as the person's note; limit that text to 400 UTF-16 code units, as the desk does. Every other action (`edit`, `move`, `forget-all`, `auto`, `undo`, `add`) is refused from a phone with `notOnPhoneSurface` and a sentence to show as it is. The phone never gets `lead/memory/propose` or `lead/memory/search`, which are the Lead's own.

