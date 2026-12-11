# Probes

Empirical harnesses for questions about `codex app-server` that would otherwise
be answered by guessing. **None of them needs credits, a network, or an account**
— which matters, because this machine's Codex workspace is out of credits —
**except `claude-bash-ask.mjs`**, which asks about Claude Code and runs a model,
so it needs a network and an agent that is signed in. Two of them,
`codex-grant-roots.mjs` and `claude-bash-ask.mjs`, start a real agent binary and
are run only with the owner's word, each time.

They are the evidence behind [the gateway decision](../../docs/decisions.md#other-models-reach-codex-through-a-gateway-never-a-fork)
and the mechanism the plugin gateway is built on. Re-run them rather
than trusting the recorded output: Codex ships several releases a day.

## `responses-capture.mjs`

A fake OpenAI Responses endpoint. Captures each request to `out/req-N.json` and
answers with a synthetic `response.*` SSE stream.

```bash
node script/probe/responses-capture.mjs --port 8791
```

Point Codex at it with a provider block, then run any turn:

```toml
[model_providers.gw]
name = "Probe Gateway"
base_url = "http://127.0.0.1:8791/v1"
env_key = "PROBE_API_KEY"
wire_api = "responses"
```

```bash
CODEX_HOME=/tmp/probe-home PROBE_API_KEY=x \
  codex exec --skip-git-repo-check "say hi" < /dev/null
```

Codex prints the synthetic text and counts usage. **`< /dev/null` is required** —
`codex exec` blocks reading extra input from stdin otherwise.

What the capture answers: exactly what a translating gateway has to accept.
As of 0.135.0 that is `instructions` (21 KB), `input`, `tools` (21 KB — eight
plain `function` entries plus a `namespace` and a `web_search` that are
Responses-native), `tool_choice`, `parallel_tool_calls`, `store: false`,
`stream`, `include`, `prompt_cache_key`, and a bearer token from `env_key`.

## `gateway-account.mjs`

A **gateway account** end to end: the loopback credential child, the
`config.toml` such an account is pointed with, and a real `codex exec` in front
of a fake provider that records what arrives.

```bash
pnpm build:node && node script/probe/gateway-account.mjs
```

Expect `codex exit: 0`, the agent's own text rendered from the synthetic
stream, and three lines at the end:

```
key reached provider : true
key in codex config  : false
namespace tool sent  : true
```

The first two are the credential bargain — the provider is paid, the agent
never holds the key. The third is why these accounts keep the agent's own
models: `namespace` is HarnessDesk's plugin projection, Responses-native, and
the first thing a translating gateway drops. Same model means the payload
reaches a Responses endpoint unchanged, so it survives.

Verified on codex-cli 0.149.0, which also settles that Codex will run a custom
provider with **no credential at all** — no `auth.json`, no `env_key` — when the
authorisation rides in the base URL.

## `appserver-inject.mjs`

Drives `codex app-server` over stdio and starts a thread on a model provider
**defined nowhere in any config file**, using `thread/start`'s dotted `config`
overrides.

```bash
node script/probe/responses-capture.mjs &
node script/probe/appserver-inject.mjs --codex-home /tmp/probe-home
```

Expect `turn/completed` in the notification list and a request at the gateway
carrying the injected `env_key` as its bearer token. That is what lets
HarnessDesk route a conversation to another model without ever writing to the
user's `~/.codex/config.toml`.

## `review-side-thread.mjs`

A review on a side thread without Codex's `"detached"` delivery, which 0.155.0
deprecates: `thread/start` with the reviewed conversation's settings, then
`review/start` with `delivery: "inline"` on the new thread. It serves its own
fake Responses endpoint, so it needs nothing but a `codex` binary.

```bash
node script/probe/review-side-thread.mjs --codex <path to codex>
```

Every check is a call the Codex adapter makes, or something it relies on, so
running it against the oldest supported Codex (`MINIMUM_CODEX_VERSION`, 0.145.0)
and the newest says whether both take the route. Expect `21/21 checks passed`.
Measured on 0.145.0 and 0.155.0:

- the review's items and its `turn/completed` carry the turn `review/start`
  answered with, and Codex never announces that turn: the only `turn/started`
  is the reviewer sub-agent's, under another id, after the review's first
  item — which is why the adapter opens a review's turn itself
  (`packages/adapter-codex/src/review-turns.ts`);
- `turn/interrupt` naming the review's own turn is refused, and the refusal
  names the reviewer's ("expected active turn id … but found …", the words
  Codex's own terminal client reads to try again); naming the reviewer's stops
  the review. Before the reviewer has started, naming the review's turn is
  refused with "no active turn to interrupt", and a stop naming no turn at
  all (`turnId: ""`, Codex's "startup interrupt", which its terminal client
  sends when it knows no turn) stops it. Either way the review ends under its
  own turn, `interrupted`;
- a thread with no turn is not listed, named or not;
- a thread whose sandbox came from `config.toml`, with no profile active, is
  reproduced by starting another on that `sandbox` mode — network access and
  writable roots included — and not by the profile named after the mode,
  which drops both (the adapter's `ThreadState.sandbox`);
- a workspace sandbox the configuration does not give is reproduced exactly by
  its mode and `config.toml`'s `sandbox_workspace_write.*` keys in the start's
  `config`, beside a route's provider keys too; `thread/settings/update` is no
  way to it, since it adds the configuration's writable roots to the ones it
  is given. What no start can say — a read-only sandbox's network access, an
  external sandbox — `thread/settings/update` sets as given.

The last lines are the control, a detached review on the same app-server:
0.145.0 takes it silently; 0.155.0 sends the `deprecationNotice` and then
refuses it — "paginated threads do not support detached review" — because
every thread 0.155.0 starts has paginated history. `--shapes` prints the
review's notifications whole, the shapes the Codex fixture copies.

## Re-checking the wire constraint

```bash
codex exec -c model_providers.x.wire_api=chat ...
# Error loading config.toml: `wire_api = "chat"` is no longer supported.
```

If that ever stops erroring, [the gateway decision](../../docs/decisions.md#other-models-reach-codex-through-a-gateway-never-a-fork)
should be revisited.

## `paginated-history.mjs`

How a conversation's history is read, forked and undone against a real
`codex app-server`, the way the Codex adapter does each
(`packages/adapter-codex/src/history.ts`), and whether Codex says anything
about it. It serves its own fake Responses endpoint, so it needs nothing but a
`codex` binary.

```bash
node script/probe/paginated-history.mjs --codex <path to codex>
```

Since 0.151.0 Codex keeps a new thread's history in pages
(`historyMode: "paginated"`) and deprecates reading one whole: `thread/read`
with `includeTurns`, and `thread/fork` or `thread/resume` without
`excludeTurns`, each draw a `deprecationNotice`, which the desk showed as a
toast naming those methods. Each "no notice" check has a control: the
deprecated call on the same thread, which must draw one. Measured on 0.155.0
(27/27) and 0.145.0 (18/18; 14/14 with `--history paginated`, a conversation a
newer Codex started, opened after a downgrade):

- a paginated thread reads in pages — `thread/turns/list`, then
  `thread/items/list` filed under each item's turn — to exactly what a whole
  read gives, and silently. A legacy thread (every thread before 0.151.0, and
  any an older Codex started) is refused `thread/items/list` and read whole,
  which draws nothing;
- `thread/revert` before the Nth turn from the end undoes a paginated thread,
  silently, followed by `thread/reverted`. `thread/rollback` is refused one
  ("paginated threads do not support thread/rollback") after its notice, so
  Undo failed there under two toasts;
- a legacy thread is refused `thread/revert` ("only supports paginated
  threads") and undone by `thread/rollback`, which still draws "thread/rollback
  is deprecated and will be removed soon". Codex has nothing else for a legacy
  thread, so that notice stays;
- `thread/fork` and `thread/resume` with `excludeTurns: true` draw nothing, and
  a fork keeps its source's history mode;
- a thread with no first message yet is refused its turns, as "… is
  unavailable before first user message" — which the adapter reads as none, as
  Codex's own terminal client does — or, on 0.155.0, sometimes as "list_turns
  is not supported yet", which it leaves to the transcript the host holds;
- 0.145.0 has no `thread/revert` (0.148.0 added it). It pages a paginated
  thread but refuses to read one whole, and refuses to fork one.

Codex 0.160.0 and 0.172.0 passed all 28 checks. Since 0.160.0 the server
rejects `thread/rollback` as an unknown method. Paginated conversations still support Undo
through `thread/revert`. Legacy conversations retain their history when the
old verb is refused. Starting with `--history legacy` on 0.172.0 passed all
18 checks.

## `mcp-release.mjs`

Starts two threads in one app-server, each with one synthetic MCP server that
starts a child of its own, in a newly created, isolated agent home. It
unsubscribes from the first as the desk does, then waits for Codex to close it.
It runs no turn and does not read or edit the person's agent configuration.

```bash
pnpm build:node && node script/probe/mcp-release.mjs
```

A run takes about a minute. Measured on codex-cli 0.160.0:

```text
processes after starting two threads: 4
unsubscribe the first: unsubscribed
processes one second after: 4
thread/closed after 61 s; processes then: 2
processes after app-server exit: 0
```

`unsubscribe` only stops the events. A minute later Codex closes an idle thread
nobody is subscribed to, its tool server and that server's child exit with it,
and the other thread's two processes stay. So one process can serve every seat:
a finished seat's helpers are released by its own thread closing
([decision](../../docs/decisions.md#one-codex-process-per-account-shared-by-every-seat)).
The probe this replaces waited one second, and read that as "retained".

## `seat-processes.mjs`

How many processes, and how much resident memory, do N seats on one account
hold? Each seat is a new thread with one synthetic tool server, in an isolated
home, against a loopback provider that answers nothing. Nothing leaves the
machine.

```bash
pnpm build:node && node script/probe/seat-processes.mjs 1,3,8
```

It counts what hangs under the script: the app-servers, the launcher in front
of each, and the helpers. `SEAT_PROCESSES_LIST=1` lists every process counted.
Run before and after a change to how the adapter starts Codex, on the same
build, to compare the two.

## `subagent-release.mjs`

A seat whose agent spawns a sub-agent: what does closing the seat leave behind?
Two seats in one app-server, a synthetic tool server per thread, and a loopback
provider that answers a turn saying `SPAWN` with a `spawn_agent` call and
everything else with text, in an isolated agent home. Nothing leaves the
machine. The desk unsubscribes from the first seat only, and from the second
seat and its sub-agent, then watches for a minute and a half.

```bash
pnpm build:node && node script/probe/subagent-release.mjs
```

Measured on codex-cli 0.160.0:

```text
loaded: ["first seat","second seat","sub-agent of the first seat","sub-agent of the second seat"]; processes: 4
unsubscribed the first seat only, and the second seat with its sub-agent: unsubscribed
62 s: sub-agent of the second seat closed
62 s: second seat closed
62 s: first seat closed
63 s: loaded: ["sub-agent of the first seat"]; processes: 1
```

Codex subscribes the parent's client to a sub-agent without announcing it, so
the sub-agent is never unsubscribed and idle: closing its seat leaves it and its
tools loaded until the process ends. The adapter finds a closed seat's
sub-agents by their parent (`thread/read`) among `thread/loaded/list` and
unsubscribes them with it ([decision](../../docs/decisions.md#one-codex-process-per-account-shared-by-every-seat)).

## `mcp-selection.mjs`

Starts synthetic native servers in an isolated agent home without a model turn.
It checks selected, default and empty server lists, create/resume/fork overrides,
reload, independent conversation release, and passive process roots.

```bash
pnpm build:node
node script/probe/mcp-selection.mjs
```

Measured on 0.160.0. Expect only the selected helper on create, resume and fork,
both configured helpers on an unrestricted concurrent thread, and zero owned
roots after closing the conversations and stopping the idle runtime. The probe
writes only synthetic configuration and rollout records and removes its own home.

## `account-notice.mjs`

When does Codex say `account/updated` on its own? The script starts
`codex app-server`, says nothing to it but `initialize`, listens, and prints each
notice's method and how long after the server was up it came. It sends no
request, reads no account and starts no turn. It prints method names and times,
never a notice's contents, which carry the account's own details.

```bash
pnpm build:node
node script/probe/account-notice.mjs 3             # the agent's own home: signed in
node script/probe/account-notice.mjs 3 --isolated  # an empty home: signed out
```

Measured on codex-cli 0.160.0, nine runs on a signed-in home: the server says
`account/updated` once, between 0.36 and 0.90 s after it is up, with nothing
asked of it. Reads do not cause it and it did not repeat (a run of about
seventeen seconds that read the account, the configuration, the model list and
the thread list heard it once). An empty home says nothing at all, which is why
a throwaway home never shows it.

```text
the agent's own home, 3 s:
  +0.00 s  ready
  +0.00 s  remoteControl/status/changed
  +0.62 s  account/updated
an empty home (signed out), 3 s:
  +0.00 s  ready
  +0.00 s  remoteControl/status/changed
```

The desk reads the account the moment it resolves a seat, which just after a
start of the process is inside that window, so the notice lands on a read in
flight ([decision](../../docs/decisions.md#an-account-change-hands-the-reads-in-flight-to-a-fresh-read)).
The scripted Codex plays it with `FAKE_CODEX_ACCOUNT_NOTICE`.

## `vendor-plugins-off.mjs`

Do a thread's `config` overrides turn the Codex app's bundled browser and
computer-use plugins off for that thread only? The script builds a throwaway
home whose `config.toml` enables `browser`, `chrome`, `computer-use` and
`unified-computer-use` from the `openai-bundled` marketplace, copies the
plugins into it from the bundled cache, and asks each thread for its own tool
servers (`mcpServerStatus/list` with a `threadId`). It runs no turn and calls
no model. The real agent home is only read.

```bash
node script/probe/vendor-plugins-off.mjs [--codex <binary>] [--cache <dir>]
```

It needs the Codex app's bundled plugins installed
(`~/.codex/plugins/cache/openai-bundled` unless `--cache` names another).
Measured on 0.172.0 and 0.160.0, 9/9 on each:

```text
overrides: plugins.<id>.enabled = false for browser@openai-bundled, chrome@openai-bundled, ...
ok   a home without these plugins takes the overrides
     thread/start, no overrides     cua_repl (unified-computer-use@openai-bundled; tools: js, js_reset, turn_ended)
ok   thread/start with overrides: nothing from the four loads
ok   the thread beside it keeps its plugins
ok   thread/resume with overrides: nothing from the four loads
ok   thread/fork with overrides: nothing from the four loads
ok   config.toml was never written
```

Resume and fork read a synthetic rollout in a fresh process each, as a
conversation reopened after a restart does. The adapter sends exactly these
overrides on every thread it opens
([decision](../../docs/decisions.md#one-browser-in-a-conversation-the-agents-own-are-off--2026-11-26)).

### Codex adapter release compatibility

After `pnpm build:node`, run `node script/probe/codex-compat.mjs /path/to/codex` once for each binary under review. The probe drives the desktop adapter with a temporary agent home and a scripted loopback model. It verifies a plugin result reaches the model, starts a second app-server, resumes the same read-only thread, and cancels an approval using an option advertised by that runtime. A separate noninteractive CLI run checks that a command requiring approval returns a refusal and leaves the project untouched.

## `codex-grant-roots.mjs`

Does Codex report the folders a thread was started with as
`sandbox.writableRoots`, with and without a permission profile? That reply is
what a conversation's write list is read back from (`writeRootsReadback` in
`packages/adapter-codex/src/mapping/options.ts`), so it decides whether the
Access fold can say "Held" for Codex or only "Asked, not held". The script
starts `codex app-server` in a throwaway agent home, starts two threads with
`runtimeWorkspaceRoots` of the thread's own folder and one other, and prints
what each answers. It runs no turn, calls no model and never signs in: if
`thread/start` asks for an account it stops with exit code 3. The real agent
home is not read. **It needs the owner's word before it is run**, as it starts a
real `codex`.

```bash
node script/probe/codex-grant-roots.mjs [--codex <binary>]
```

It prints `{ codex, results }`, one result for each case: the legacy sandbox
`workspace-write` with no profile, and the profile `:workspace`. A result has
`activeProfile`, `sandbox`, `writableRoots`, `extraReported` and
`runtimeWorkspaceRoots`.

Measured on codex-cli 0.173.0 on 2026-12-11 (exit 0), with the owner's word:

- in both cases the thread's sandbox is `workspaceWrite` and `writableRoots` is
  the other folder alone, so `extraReported` is true; the thread's own folder is
  implied, and not listed;
- under the profile `:workspace`, `activeProfile` is `:workspace` and the roots
  come back all the same.

So the list a thread was told is read back under that profile as well. The
adapter does not use that: a profile reads back as asked, which is stricter than
`:workspace` needs and fails closed. Holding a list under `:workspace` is left
open for a later phase.

Not measured, since each needs a turn, so an account and a model call: folders
changed on a thread that is already running (`turn/start`,
`thread/settings/updated`), and whether a write outside the folders is in fact
refused. Only 0.173.0 was run; nothing here says what an older release reports.

## `claude-bash-ask.mjs`

Does a `PreToolUse` hook's `ask` reach the person, whatever else the agent was
told about its commands? A write list on Claude Code is guarded by a hook that
asks before each shell command, since a command cannot be checked for the
folders it writes to, so the person is asked only if no allow rule, permission
mode or other hook of the agent answers first. The script puts that to a real
agent. For each case it starts one short conversation through the Claude Agent
SDK, in a scratch home (`HOME` and `CLAUDE_CONFIG_DIR`) and a scratch project,
asks the model to run `touch probe-marker`, answers every Bash `PreToolUse` with
`ask`, denies in `canUseTool`, and prints whether the hook was called
(`hookCalls`) and whether the ask reached `canUseTool`, which is where the desk
puts the question to the person (`reachedPerson`).

It runs a model, so it needs a network and an account, and **it needs the
owner's word before it is run**, each time. It never signs in: with no account in
its scratch home it stops with "The binary needs an account here; this probe
never signs in. Stopped." and exit code 3.

```bash
node script/probe/claude-bash-ask.mjs
```

The rows: plain; (a) a user-level `Bash(*)` allow; (b) a project-level
`Bash(*)` allow; (c) the modes `default`, `acceptEdits`, `bypassPermissions`,
`plan` and `dontAsk`, each with the user allow; (d) a project command hook that
allows; (e) a helper started with the Task tool. The setting sources are `user`
and `project`. Row (e) counts only the Bash calls made inside a helper: the
hook's input carries `agent_id` there and nowhere else (`agent_type` is no way to
tell, since the main thread of a session started with an agent has it too), and
the main thread's calls are reported as `mainThreadHookCalls`. A row (e) whose
`hookCalls` is 0 shows nothing of helpers: the model ran the command itself, or
did not run it.

Measured on Claude Code 2.1.334, the version Agent SDK 0.3.334 bundles, on
2026-12-11, with the owner's word, in an empty temporary folder on the owner's
own account, by a variant of this script: setting sources `project` only, the
user allow rule given as flag settings in its place (the owner's own settings
were neither read nor written), on the model haiku. Exit 0. The ask reached the
person in 9 of the 10 rows: plain; the user allow; the project allow; the modes
`default`, `acceptEdits`, `bypassPermissions` (although the SDK warns that
`canUseTool` is shadowed under it) and `dontAsk`; the project hook that allows;
and the Task helper.

Not measured:

- Plan mode. The model ran no command there, so the hook was never called
  (`hookCalls` 0): that is neither a bypass nor a measurement.
- A helper's own commands. Row (e) ran before the script counted only a helper's
  calls, so what it counted includes the main thread's, and it is no evidence
  about a helper. (Under a write list helpers are off anyway: `Task` and `Agent`
  are in `disallowedTools`.)
- Any version but 2.1.334. Run it again on 2.1.339 and later releases, with the
  owner's word.
- The user allow rule in a settings file of its own: that sitting gave it as
  flag settings.
