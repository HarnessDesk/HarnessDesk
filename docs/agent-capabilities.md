# What each agent declares it can do

> **Historical — a survey taken on 2026-08-23 and not re-run since.** It
> records what four runtimes declared that day; it is not the current list.
> The runtimes added after it — Gemini CLI, OpenClaw, OpenCode, Cline,
> Hermes Agent, CodeBuddy Code, Kimi CLI, pi, Grok Build, GitHub Copilot,
> Antigravity and Devin ([runtimes.md](runtimes.md)) — are not in it, and
> neither are the `RuntimeCapabilities` fields added after it:
> `sessionEnvironment`, `sourceTranscript`, `nativeServerSelection`,
> `archiveHistory`, `nameHistory`, `deleteHistory`, `readableHistory`,
> `instructions`, `backgroundTasks` and `perToolMcpApproval`. The current
> source is the code: the interface in `packages/protocol/src/runtime.ts`,
> and what each adapter answers — `packages/adapter-codex` for Codex,
> `packages/adapter-acp/src/runtime.ts` for every ACP agent, which reads most
> of its answers off the agent's `initialize` reply.
>
> One cell is known to read differently in the code now. The ACP adapter
> declares `searchHistory` whenever an agent advertises
> `sessionCapabilities.list`, and the Cursor bridge does
> (`packages/cursor-acp/src/bridge.ts`), so Cursor now declares it. The
> table keeps the ○ it measured; what Cursor's search does on a real desk
> has not been recorded.

Agents differ, and the interface is built to say so rather than to paper over
it: a runtime **declares** its capabilities, and a control for something an
agent cannot do is simply not drawn.

This is the historical survey, read out of the running app rather than off the
source —
`codex-cli 0.149.0`, `claude 2.1.240`, `cursor-agent 2026.08.11`, DeepSeek
Harness `0.0.1`, on 2026-08-23. What each agent has been *shown* to do, in
live recordings against signed-in agents, is a different question — each of
those claims is pinned by a test, and `script/check-claims.mjs` fails when one
stops naming a test that exists.

| | | Codex | Claude Code | Cursor | DeepSeek Harness |
| --- | --- | :-: | :-: | :-: | :-: |
| **Conversation** | `interrupt` — stop a turn | ● | ● | ● | ● |
| | `reasoning` — thinking is shown | ● | ● | ● | ● |
| | `plans` — a plan is an item, not prose | ● | ● | ● | ● |
| | `steer` — redirect a turn in flight | ● | ○ | ○ | ○ |
| | `undo` — drop the last N turns | ● | ○ | ○ | ○ |
| | `compaction` — compact on demand | ● | ○ | ○ | ○ |
| | `memory` — per-conversation memory, on and off | ● | ○ | ○ | ○ |
| | `goals` — a standing objective per session | ● | ○ | ○ | ○ |
| | `review` — review changes on a side thread | ● | ○ | ○ | ○ |
| **History** | `resume` — reopen a past conversation | ● | ● | ● | ○ |
| | `listHistory` — its own sessions are listed | ● | ● | ● | ○ |
| | `searchHistory` — searched by the agent | ● | ○ | ○ | ○ |
| | `fork` — branch a conversation | ● | ○ | ○ | ○ |
| **Input** | `imageInput` — takes an image in a prompt | ● | ● | ● | ○ |
| **Config** | `skills` — its own commands, per session ¹ | ● | ○ ¹ | ○ ¹ | ○ |
| | `mcp` — HarnessDesk manages *its* MCP servers ² | ● | ○ | ○ | ○ |
| | `extensionStore` — a plugin catalogue | ● | ○ | ○ | ○ |
| | `hooks` — configured hooks are visible | ● | ○ | ○ | ○ |
| **Account** | `account` — something to sign in to | ● | ● | ● | ● |
| | `metered` — reports quota or balance | ● | ○ | ○ | ○ |
| **Tools** | `pluginTools` — receives HarnessDesk's plugin tools ³ | ● | ● | ● | ● |

¹ `skills` is answered per session for ACP agents — the agent's commands
arrive when a session opens, so it reads false until one has. Claude Code
declares 51 of them once you are in a conversation.

² Not "speaks MCP" — Claude Code plainly does. It means HarnessDesk can
enumerate and manage that agent's own MCP servers, which the ACP bridges
cannot.

³ The tools row reflects the current source declaration. The `pluginTools`
capability is reported truthfully per runtime — an agent that refuses the
server reports `false`, not hope.
HarnessDesk offers every agent an MCP server carrying its built-in plugin
tools (the browser, iOS Simulator, Android, checkpoint and todo plugins among
them; installed plugins add their own on top). Codex takes them as dynamic
tools; Claude Code takes the server; Cursor takes them through a generated
plugin directory passed as `--plugin-dir` (its own `~/.cursor/mcp.json` is
never touched). DeepSeek Harness takes the server per session on its own ACP
server, `dsh --profile acp` (since DSH 0.1.2-alpha.1), the way Claude Code
does. A `dsh-mcp-client` entry for HarnessDesk left in a DSH composition from
the older setup is no longer needed and should be removed. (This cell was
re-measured on DSH `0.1.7-rc.2` on 2026-09-25: a DeepSeek seat finished a
flow card through the per-session server, attributed to its own session.)

The [browser tools](browser-control.md#trying-a-moving-page) include
`browser_steps` for an ordered sequence on the conversation’s driven tab.
It requires edit access. Each step keeps its own site and developer checks.

Codex is the fullest column because it is the one HarnessDesk speaks to
natively; everything else reaches it through ACP, which carries less. That is
a property of the protocol, not a ranking of the agents.

## Phone tools

Phone tools use the same screenshot pixels on both platforms. The origin is
the top left. Supply the optional `frameId` from a capture to check its target
and geometry. Use `serial` on Android and `udid` on iOS. Give a gesture
`saveAs` to keep its resulting frame in the conversation.

| Action | Android | iOS | Arguments |
| --- | --- | --- | --- |
| Swipe | `android_swipe` | `ios_swipe` | `from`, `to` as x/y points, optional `durationMs` |
| Hold and drag | `android_drag` | `ios_drag` | `path` of 2–600 x/y/tMs points. Start at zero and repeat a position for a hold. |
| Long press | `android_long_press` | `ios_long_press` | `x`, `y`, optional `durationMs` |
| Pinch | `android_pinch` | `ios_pinch` | `center`, `startDistance`, `endDistance`, optional `durationMs`. Increase distance to spread. |
| Device orientation | `android_rotate` | `ios_rotate` | `orientation` of `portrait`, `portraitUpsideDown`, `landscapeLeft` or `landscapeRight`. Unverified device operations can refuse. |
| Open link | `android_open_url` | `ios_open_url` | `url` |
| Stop app | `android_terminate` | `ios_terminate` | `bundleId` (package name on Android) |
| Appearance | `android_get_appearance`, `android_set_appearance` | `ios_get_appearance`, `ios_set_appearance` | Set `appearance` to `light` or `dark`. Check the observed value. |

`android_get_font_scale` reads the current scale. `android_set_font_scale`
takes `scale` from 0.5 to 2 and checks the result. Device settings persist.
Android pinch requires API 26 or later, a JDK, SDK platform and d8 build tools.
An unsupported gesture returns a refusal.

Omit the iOS device to use only simulators created by HarnessDesk.
The conversation reuses its own reservation, takes an unreserved
HarnessDesk simulator or creates one. The same rule applies to every
size in `ios_screenshots_on`. To use another simulator, pass its `udid`
on each call. Taking over a held device requires your approval.
Listing devices and checking setup leave reservations alone. Remove
unused HarnessDesk simulators in **Settings › Simulator**.

- `ios_build` takes a `scheme` and optionally a simulator `destination`
  (`platform=iOS Simulator,id=<udid>` or `generic/platform=iOS Simulator`).
  It returns diagnostics, result and the product path when identified.
- `ios_app_log` reads a `bundleId` subsystem and optionally a `process`.
  Supply literal `filter` text, a `level` (default, info, debug, error or fault),
  `since` such as `5m` and `lines` (default 100, maximum 1000). Newest lines come last.
- `ios_crash_reports` lists up to 50 recent reports for the `bundleId` and
  simulator, newest first. Pass a returned `id` for the full report.
- `ios_screenshots_on` takes an app `path`, `bundleId`, optional deep link
  `url`, `settleMs` (default 1200) and `saveAs` prefix. It tries a small and
  large phone, tablet and foldable. It saves individual pictures and labels
  a sheet when two or more succeed. Skipped sizes include reasons. Use a
  deep link that sets the desired state. App data stays local to each device.

## Play evidence

Give `browser_screenshot`, `browser_steps`, `ios_screenshot` or
`android_screenshot` a short `saveAs` name. Use `picture_compare` with
2–9 saved picture ids or names from the same conversation to make a
labelled sheet. See [picture options](browser-control.md#saved-pictures).

Call `report_play_finding` with a title, reproduction steps as text,
`where` (a URL, position or app state), `confidence` (`sure` or `unsure`)
and optionally up to nine saved picture ids or names in `pictures`. Both
tools accept a name only when it identifies one picture. Use the id if
the name repeats. Reports keep the resolved ids. The host uses
the pinned commit, otherwise the checkout HEAD at report time, or null
outside a repository. It attaches up to ten recent captured console errors,
each limited to 512 characters. An individual brief returns reports from
its own turn. A Team tester must hold one active card.

A Lead can use `list_findings` on its run and `decide_finding` with the
report id and state `real`, `not real` or `intended`. Include the zero-based
`fault` index with `real` to mark a match. Use `split` with an attached id
to separate it, or `card` with a real finding to add it to the board.
These decisions leave code review verdicts unchanged.

## Named development servers

The built-in `servers` plugin offers four tools through the agent’s tool
interface. They need a conversation with a verified checkout and a process
provider for starting work. They work independently of native
background task support.

If the conversation’s sandbox prevents listening on a port, the first start
asks to run its servers outside the sandbox. **Allow once** is for the start
on the card, and the next one asks again. **Allow for this conversation**
lets server commands change files, listen on a port and reach the network.
That choice survives a restart and ends when you archive or delete the
conversation. A paired phone shows the command and can allow it once. If you refuse or leave the question unanswered, no server
starts and the next attempt asks again. Reusing a running server needs no
additional permission.

- `server_start` starts or reuses a name (default `dev`) in that checkout.
  Supply a shell line or use the saved run command, then the manifest
  suggestion if none is saved. It never installs dependencies on its own.
  The result includes the name, URL, port, state and whether the server is
  yours. A failed start includes the exit code when known and recent output.
- `server_logs` reads the latest 100 lines by default. Set `lines` to change
  the count, `errorsOnly` for errors and their neighbours, or `search` for
  a literal substring.
- `server_list` includes servers started here and live servers shared by this
  checkout. A shared server has `yours: false`.
- `server_stop` stops only a server started by this conversation. A requested
  stop returns `stopped` without an error. A server that ends on its own
  returns `exited`. Both keep the exit code. If a signal ended the process,
  the code is 128 plus the signal number.

## Claude bridge capability update — 2026-11-06

The historical table above retains its measured 2026-08-23 cells. With the
bundled Claude Agent ACP bridge at 0.101.0, the current source declarations are:

| Capability | Declared now | Negotiated contract |
| --- | --- | --- |
| `fork` | Yes | `agentCapabilities.sessionCapabilities.fork` → `session/fork` |
| `steer` | Yes | `_meta.steering.supported` → `_session/steering` |
| `goals` | Yes | `_meta.jetbrains.air.goal`, version 1 with set/clear → `_session/goal` |
| `mcp`, `undo`, `compaction`, `memory`, `review`, `hooks`, `metered` | No | No advertised control matching these host capabilities |

These declarations are covered by the scripted ACP peer tests in
`packages/adapter-acp/test/session-capabilities.test.ts` and the bundled bridge
fake-CLI tests in `packages/claude-acp/test/claude-acp.test.ts`. They establish
wire behavior, forks on their source connection with shared worker lifetime,
read-ceiling inheritance, visible branches after post-creation errors, steering
completion races and structured goal controls during running turns; they are not a new live-agent survey. MCP
status is available as `/mcp` chat output, and compaction as `/compact`, without
claiming structured MCP management or an advertised compaction control. See
[the bridge follow-ups](claude-agent-acp-follow-ups.md) for the source audit and
remaining acceptance work.

## Ceiling controls added in phase 3

Ceilings describe checkout and publishing authority for an Agent seat. Their
four cumulative levels and legacy-file behavior are defined in
[agents.md](agents.md); they do not classify every possible browser, device or
external side effect.

The capability declaration is source-backed, not a new live survey. Codex
declares two controls in
`packages/adapter-codex/src/mapping/options.ts`: `read` selects its read-only
sandbox and person-reviewed approvals; `edit` selects its workspace sandbox
and the same reviewer. The workspace control is narrower than the ladder's
edit level because it cannot commit, reach the network or listen on a port.
`packages/adapter-codex/test/capabilities.test.ts` checks the declaration and
the settings read back after a session opens.

No runtime declares a held `publish` or `merge` control in this phase. The
bundled Claude Code bridge declares a held read ceiling through its native
pre-tool guard. This is tool enforcement, not an operating-system sandbox;
plan mode alone does not establish a held ceiling. ACP peers without that guard
remain *asked*. The desk's classified tools still refuse calls beyond the
effective ceiling, including delegated calls correlated to their root seat.
Unknown callers and
runtime-native shell actions are explicit limits: the desk does not claim a
global shell interceptor.

These declarations and tests establish the mapping and host contract; they are
not evidence that a live runtime rejected an action. The
[phase-3 ceiling walkthrough](verification/2026-09-18-agents-ceilings.md)
records the inspected synthetic UI paths separately from the real-runtime cases
that are complete and the native-runtime case that remains blocked; no native
sandbox-enforcement result is claimed here.
