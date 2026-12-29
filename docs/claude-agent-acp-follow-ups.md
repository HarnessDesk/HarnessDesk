# Claude Agent ACP follow-ups

`packages/claude-acp` layers HarnessDesk's session controls over the official
Claude Agent ACP bridge, pinned at an exact version in
`packages/claude-acp/package.json` — `@agentclientprotocol/claude-agent-acp`
0.114.0 as of 2026-12-01, beside exact pins of the Claude Agent SDK
0.3.334, the ACP SDK 2.12.0 and the MCP SDK 1.32.2. There is no version range in that
list, so nothing
moves until someone bumps it. The migration to the official bridge is verified
against the scripted ACP peer. The following items are deliberately left as
follow-ups rather than hidden behind the compatibility layer:

- Prefer the standard native-subagent and async-task update types in the host protocol once their SDK types are stable; the current bridge also emits the existing HarnessDesk task/delegation extensions for older consumers.
- Replace the pinned package patch once upstream offers a public v1 agent factory or equivalent extension hooks. The bridge uses the raw SDK-message callback (`emitRawSDKMessages`, read back as `_claude/sdkMessage` in `packages/claude-acp/src/bridge.ts`) for the existing task and delegation projections.
- Drop the `dist/resumed-session.js` part of that patch once upstream links a compaction boundary whose `logicalParentUuid` is not in the transcript. Claude Code writes such a boundary now and then, and the replay then began at the summary and left out everything before it. The patch links it to the last message the compaction says it kept.
- Add live-provider acceptance coverage for compaction, auth transitions, and interruption ordering. The repository tests cover the wire and state transitions with the credential-free fake peer; they do not claim vendor-account parity.

## Version check — 2026-12-01

The [0.114.0 release](https://github.com/agentclientprotocol/claude-agent-acp/releases/tag/v0.114.0)
ships the v1 agent and its complete request router. Its public `serveAcp` entry point
constructs the agent internally. `patches/claude-agent-acp-0.114.0.patch` exposes
the shipped v1 class, router and stdio adapters, and gives the router an optional
factory for the connection's agent. The factory supplies HarnessDesk's subclass
and passes it the connection's MCP transport. Upstream registers its standard
methods, including auth status, session status, options and title. HarnessDesk
registers its own extension methods on that router. Option discovery applies
the same settings and tool guards as session creation.

The wrapper runs Agent SDK 0.3.334 (Claude Code 2.1.334). The upstream
bridge declares 0.3.333, so a package-specific override keeps both consumers
on the same SDK. Both versions include the skill-shell guard added in Claude Code 2.1.332. The test suite also exercises the new
standard status and option requests over the real router with a fake CLI.

## Version check — 2026-11-25

The bridge moved to 0.102.0 and the Agent SDK to 0.3.332 (Claude Code
2.1.332). At the time, 0.102.0 was the last release that exported
`ClaudeAcpAgent`. Release 0.103.0 narrowed the package's public exports to
`serveAcp` and the auth-status names.

0.102.0 pins Agent SDK 0.3.321. Claude Code 2.1.332 is the first to ship the
`PreSkillShellCommand` hook and to treat a mid-turn message as the person's
own unless it says `isSynthetic`, so the root `pnpm.overrides` entry
`@agentclientprotocol/claude-agent-acp>@anthropic-ai/claude-agent-sdk` moves
the bridge onto 0.3.332 as well. There is still one SDK instance; the package
contract test checks the override and the resolved version. Drop the override
once a bridge this layer can build on pins 0.3.332 or later itself.

SDK 0.3.332 is also the first with the `PreSkillShellCommand` hook: a skill's
`!` shell lines run while the skill loads, never reach `canUseTool`, and run
unless a hook refuses them. The bridge registers one beside its PreToolUse
guards and decides each line the way a shell call is decided — the read
ceiling's allowlist, then bypass or don't-ask mode, then the person's earlier
"don't ask again" for that skill and command, and otherwise a permission
request the adapter shows as the skill's, with the skill and command as facts.
It does not set `onFailure: 'block'`, which fails the query at startup on an
older Claude Code.

The hook is registered only when the Claude Code the bridge runs is known to
be 2.1.332 or later. The Agent SDK's `buildInitializeRequest` copies every
`options.hooks` key into the initialize request without checking the event
against the CLI (its own "Unknown hook event … was ignored" warning belongs to
the settings-file validator, not to initialize), so an older CLI would meet an
event it does not know. The version comes from the adapter, which already
runs the resolved copy's `--version` and now passes it as
`CLAUDE_ACP_CLI_VERSION` beside `CLAUDE_CODE_EXECUTABLE`; with no copy named,
the bridge runs the SDK's bundled Claude Code, whose version is the SDK
package's `claudeCodeVersion`. An older or unknown version means no hook, a
log line at bridge start, and `skillShellGuard: false` in the initialize
`_meta.harnessdesk`.

## Version and capability check — 2026-11-06

The wrapper now matches the official 0.101.0 package's exact ACP and Claude
Agent SDK pins. Its Zod pin also matches upstream's 4.6.7: peer dependency
contexts otherwise create duplicate SDK instances even when their versions
match. The lockfile has one instance of each SDK for the bridge. Keep these
pins matched on future bumps. The repository's existing Zod override rewrites
SDK peer ranges to 4.6.6, so pnpm reports peer warnings for upstream's 4.6.7;
the scripted suites exercise that shared instance.

SDK 2.x keeps the v1 protocol but splits stable and unstable entrypoints.
The wrapper uses `@agentclientprotocol/sdk/unstable` for fork and provider
handlers; it already used the app API, so no legacy connection class remains.
`packages/adapter-acp/src/executable.ts` only mentions the package in its documentation;
the adapter has no ACP SDK import or dependency to migrate.

The adapter exposes `session/fork` when the agent advertises
`agentCapabilities.sessionCapabilities.fork`. Forks retain the source's
completed displayed history and read ceiling and receive their own tool caller,
attachment preparation. A fork uses its source's connection and process
environment, so even peers with no persistent store can resolve the source.
Closing either handle preserves the other's worker. A running source must
finish before it can be forked. Once the peer creates a branch, the adapter
returns it and reports any concurrent source change or unapplied setting;
it marks uncertain displayed history as incomplete. A missing lane-environment
acknowledgement keeps the returned branch visible but blocks prompts until a
safe reopen.

Steering uses `_session/steering`, negotiated through initialize's
`_meta.steering.supported`. It opts into `promptRequired` so a turn that ended
just before injection gets a new host-tracked prompt, except for a message from
the host's queue: that one is refused, and the queue sends it next or holds it
if the person pressed Stop. Goals use `_session/goal`
and the versioned `_meta.jetbrains.air.goal` declaration (set and clear), with
state updates mapped to the host goal model. Busy and idle goal requests both
use the structured control method; the adapter never builds a slash command.
If a goal starts a continuation as the original prompt ends, its output and
completion remain in the tracked turn. These two extensions advertise in
initialize's `_meta`, rather than `agentCapabilities`; no agent identity gate is
used. Idle goal commands own tracked turns too.

The installed source has `/mcp` status/reconnect/enable/disable chat commands,
but advertises no structured MCP-status listing. MCP management stays off, and the generic ACP loadout fallback continues to
report MCP as unavailable. The bridge-specific context loadout is unchanged. `/compact` can be sent as a command, but has no
advertised on-demand compaction control; automatic compaction updates are a
different contract. Undo, per-conversation memory switching, detached review,
hook inventory and account quota/balance reporting also lack advertised control
contracts, so those capability flags stay off. Prompt token/cost usage is
already reported and does not establish an account balance.

`packages/adapter-acp/test/session-capabilities.test.ts` tests the negotiated
controls and refusals against the scripted ACP peer. The bundled bridge tests
exercise steering, goal set/clear and a guarded fork through the real SDK and
fake Claude CLI. These are credential-free wire and lifecycle proofs; no new
live-provider or native UI parity is claimed.
