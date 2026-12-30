# Runtimes: installs, models, and accounts

HarnessDesk bundles no runtime — no agent CLI of its own. It drives whatever
you installed on your Mac, and on a real machine that is rarely one thing:
binaries arrive by several roads at different versions, each declaring its
own models and keeping its own credentials.

This document describes the rules and machinery for all three surfaces:
which copy of a runtime answers and how the app finds it, where the model
list comes from and why it is sometimes wrong, and how to hold more than
one account of the same runtime.

## Which copy of a runtime runs

A runtime arrives by several roads — `brew install`, `npm i -g`, a vendor's
`curl | sh`, `uv tool install`, a download HarnessDesk made from the ACP
registry, or the copy inside a vendor's own application. Each road leaves a
different binary at a different version with a different model list. The
row in `agents.json` names one command, and that command was right on the
day it was written.

### Why the configured command is only a fallback

Four failure modes shaped the install design on 2026-09-05, measured across
ten ACP agents on top of the three the desk already drove:

1. **The app could not see your terminal's PATH.** An application launched
   from Finder or the macOS Dock inherits launchd's environment. On a
   stock Mac, `launchctl getenv PATH` prints nothing, giving the process
   `/usr/bin:/bin:/usr/sbin:/sbin`. Measured on the development machine,
   that PATH finds none of `npx`, `claude`, `gemini`, `codex`,
   `cursor-agent`, `uvx`, or `openclaw`. Every template read "not
   installed", every registry entry read "needs npx", and the defect had
   stayed hidden only because developers launched the desk from a terminal.
2. **The public registry pins yesterday's version while you have today's.**
   The public ACP registry names `@google/gemini-cli@0.58.0` (npm view
   reported 0.58.0 too, that week), `@tencent-ai/codebuddy-code@2.143.1`
   while npm serves 2.146.0, `opencode` 1.18.27 while Homebrew has 1.18.29,
   and `@xai-official/grok@1.0.18` while npm's `latest` tag still pointed at
   1.0.13 with 1.0.21 published. Running the registry's pin runs a second,
   older copy beside the one you use, offering an outdated model list.
3. **Downloads made by the desk had no update story.** Registry rows
   recorded `registry: {id, version}` for updates, but nothing read the
   field.
4. **Some runtimes require more than an executable.** OpenClaw's ACP bridge is
   mute without its Gateway daemon, and the Gateway refuses configuration
   files written by another OpenClaw version — the development machine's
   `openclaw.json` was invalid for installed 2026.8.2 on the day this was
   built. Furthermore, runtimes such as Hermes and OpenClaw are not in the
   public registry at all.

### The discovery rule

**The row's command is the fallback. Your newest usable copy is what runs.**

Before every start, the host searches for every copy of the runtime it knows
how to locate, asks each for its version, and hands the runtime the newest
candidate meeting its floor — unless you pinned a specific copy in settings,
in which case that copy runs. When nothing installed qualifies,
the row runs as written: a package runner fetches its pinned version, or a
download the desk previously made answers.

This generalises the discovery rule built for Codex on 2026-08-22
(`packages/codex/src/discovery.ts`), where "the binary on PATH" was
frequently older than an update in another folder.

The corollaries:

- **Yours first, ours on request.** Adding an entry from the ACP registry
  whose runtime already exists on your machine downloads nothing. The row
  points at the installed copy and records the registry version as
  `deferred`. The registry's managed build remains one click away in
  settings if ever wanted.
- **A copy is found, never trusted.** Every candidate is probed for its
  version with a timeout. A binary that fails to answer is marked
  unreadable and never chosen. Symlinks are resolved to real paths before
  two candidate locations count as two copies.
- **Too old is listed, not run.** Each runtime specifies a version floor. For
  example, Gemini CLI gained `--acp` in 0.58.0, pi-acp requires pi 0.80.4
  for `--mode rpc`, and Codex requires 0.145.0 for turn-tagged thread
  items. A copy below the floor is displayed with the update command for
  its install road; it is never launched to fail. A row specifying a CLI
  below the floor — whether by bare name or absolute path — is refused
  rather than run. The row's command is a fallback only when it represents
  something the scan did not already evaluate and reject.
- **The desk updates only what it downloaded.** A copy you installed is
  shown alongside its update command (`brew upgrade opencode`,
  `npm install -g cline@latest`, `uv tool upgrade kimi-cli`, `grok update`,
  `cline --update`). The desk never executes package managers behind your
  back. A download the desk made into `<state>/acp-agents` is replaced by
  the desk at the registry's current version, and the old version is deleted
  only after the new one passes an initial handshake. A version left behind
  because the agent was busy, or any other way, is deleted at the next start,
  before any agent runs, unless a stored row or a pinned copy still points
  into it; an agent folder that no row names at all is left alone.

### How discovery and launch resolution work

```
        Resolve terminal PATH           at host start, in two steps, blocking neither
              │   now:    the remembered answer when your shell and its profile
              │           files are untouched since last learned; otherwise
              │           this process's PATH plus well-known install folders.
              │   soon:   an interactive login shell is asked for its PATH in
              │           the background; its answer is merged in front and
              │           remembered. HARNESSDESK_PATH prepends more.
              ▼
        Resolve launch executable       before every start, and on each check
              │
              ├─ Runtime table:  names, well-known folders, version floors,
              │                  and validation checks
              ├─ Find copies:    PATH × command names, vendor install folders,
              │                  the row's command, and the desk's download folder
              │                  → probe each for version → deduplicate symlinks
              ├─ Rank copies:    newest meeting the floor, or your pinned copy
              ├─ Preflight:      the runtime's own config check     ⎫ on start
              ├─ Daemon:         the external service it requires   ⎭ only
              ▼
        Run chosen copy                 or report why the runtime cannot start,
        (replaces the row's command         with the runtime's error and remediation
         for this start only)               commands formatted in Settings
```

One scan settles one decision: the judgment made at launch is handed to the
runtime description rather than evaluated again, avoiding dozens of
concurrent machine-wide scans when multiple runtimes start.

Preflight checks (`openclaw config validate`) and daemon checks run only
upon starting the process. Routine re-checks (the half-hourly refresh tick
and window focus returns) evaluate only whether a different executable has
become available, avoiding background execution of configuration
validators.

The implementation sits in `packages/server/src/installs/`:

- `shell-path.ts` — Resolves the PATH the desk runs with and applies it to
  `process.env`. Uses a disk cache keyed on shell profile modification
  times, refined in the background by probing an interactive login shell.
- `run.ts` — Executes probes in an isolated process group killed at the
  deadline with SIGKILL (using a negative PID on Unix). Probes settle on
  `close` rather than `exit`, backed by a 250 ms grace timer, ensuring fast
  version output is completely drained before closing streams.
- `channels.ts` — Identifies how a binary was installed by inspecting its
  resolved real path against package manager conventions (Homebrew Cellar,
  npm global prefixes, `uv/tools`, `pipx/venvs`, `.bun`, `.cargo`, `.app`
  bundles, vendor installer folders, and `<state>/acp-agents`), providing
  the appropriate update command.
- `known-agents.ts` — Data table of supported runtimes: command names,
  install paths, version arguments, ACP arguments, minimum floors,
  distribution packages, credential homes, auth mechanisms, daemons, and
  preflight validators.
- `locate.ts` — Finds candidates across PATH and well-known directories,
  executes version probes, and ranks copies newest first.
- `service.ts` — Coordinates launch decisions, UI standing descriptions,
  user pins, and bridge executable bindings.

### What the interface shows

Navigate to **Settings › Runtimes › [runtime]** to view its **Install** section:

- **Summary line:** Summarises current execution state:
  "Running 1.18.29 · via Homebrew (2 other copies found)",
  "Pinned to 1.18.29 · via Homebrew (2 other copies found)" (with a *Use newest*
  button to clear your pin), or
  "Running HarnessDesk's own 1.18.27 — no installed copy qualifies".
- **Candidate list:** One row per detected binary with a standing badge:
  *In use*, *Pinned*, *Older*, *Too old*, or *Unreadable*. The line states
  the reason: the active path on disk for the running copy, the upgrade command
  or pin explanation for an outranked copy, the required floor for an outdated
  copy, or that an unreadable copy timed out. Outranked copies offer a *Pin*
  button.
- **Managed downloads:** Desk-managed downloads feature an *Update to x.y.z*
  button on their row whenever a newer release appears in the registry.
- **Fallback row:** The command configured directly in `agents.json` gains
  a *Fallback* row with an *In use* or *Standing by* badge only when it
  provides unique value — when actively running, or when representing a
  replaceable download.
- **Manual setup:** If no installed copies are found, displays the one-line
  terminal command to install the runtime locally.
- **Runtime home and authentication:** Displays the runtime's home directory,
  environment variable overrides (such as `OPENCLAW_STATE_DIR` or
  `CLAUDE_CONFIG_DIR`), and sign-in instructions or terminal login commands.
- **Roster view:** The runtime list groups runtimes under "Needs you",
  "Not checked yet" and "Ready", shows account counts when present, and
  names a state on the row only where its group does not already say it.
  Runtimes needing no accounts omit redundant status text. A failed account
  read keeps the last answer, and only the runtimes still failing are asked
  again on their own, on one shared wait that starts at 2 s and doubles up
  to once a minute until every one of them has answered; one that is
  unavailable is re-read when it comes back up instead.
- **Startup failures:** When a runtime fails preflight or daemon checks, the
  interface presents the runtime's raw stderr findings in a scrolling pane
  alongside actionable remediation commands formatted as code blocks.
- **Add a runtime page:** Templates display detected versions (e.g., "Found
  opencode 1.18.29 via Homebrew"). When a runtime is already installed,
  registry cards indicate detection and switch the action button to *Add*
  rather than *Download*.

The page was called Agents until Agents — who does the work, a brief with the
seats it prefers — got a window of their own; a runtime is what an Agent sits
on ([agents.md](agents.md)).

### Supported runtimes, as measured

Measured across runtime CLIs, installer packages, and help outputs on
2026-09-05, and GitHub Copilot on 2026-09-12:

| Runtime | Launch / Bridge | Floor | Roads & Update | Home & State | Authentication |
| --- | --- | --- | --- | --- | --- |
| Gemini CLI | `gemini --acp` | 0.58.0 | npm `@google/gemini-cli`, brew `gemini-cli`, npx | `~/.gemini` | `/auth` browser sign-in; accepts `GEMINI_API_KEY` (`GOOGLE_API_KEY` only once Vertex AI is chosen) |
| OpenClaw | `openclaw acp` + Gateway | — | npm `openclaw` | `~/.openclaw` (`OPENCLAW_STATE_DIR`, `--profile`) | Gateway token (`gateway.auth.token`, `OPENCLAW_GATEWAY_TOKEN`) |
| OpenCode | `opencode acp` | — | `~/.opencode/bin`, brew `opencode`, npm `opencode-ai`; `opencode upgrade` | `~/.local/share/opencode` (`XDG_DATA_HOME`, `OPENCODE_CONFIG`) | `opencode auth login` in terminal |
| Cline | `cline --acp` | — | npm `cline`; `cline --update` | `~/.cline` (`--config`, `--data-dir`) | `cline auth` in terminal; accepts `CLINE_API_KEY` |
| Hermes Agent | `hermes acp` | — | `~/.local/bin/hermes`, pypi `hermes-agent`; `hermes update` | `~/.hermes` (`HERMES_HOME`) | `hermes setup` in terminal; ACP terminal auth |
| CodeBuddy Code | `codebuddy --acp` | — | npm `@tencent-ai/codebuddy-code`; `codebuddy update` | `~/.codebuddy` (`CODEBUDDY_CONFIG_DIR`) | `/login` browser flow; accepts `CODEBUDDY_API_KEY` |
| Kimi CLI | `kimi acp` | — | `uv tool` → `~/.local/bin`, Kimi Code → `~/.kimi-code` | `~/.kimi` | `/login` browser flow; accepts `KIMI_API_KEY` |
| pi | `pi-acp` adapter over `pi --mode rpc` | pi 0.80.4 | npm `@earendil-works/pi-coding-agent` | `~/.pi/agent` (`PI_CODING_AGENT_DIR`) | `/login` in UI; `pi-acp --terminal-login` |
| Grok Build | `grok agent stdio` | — | npm `@xai-official/grok` (trampoline to `~/.grok/bin`); `grok update` | `~/.grok` (`GROK_HOME`) | `grok login --device-auth`; accepts `XAI_API_KEY` |
| GitHub Copilot | `copilot --acp` | — | brew cask `copilot-cli`, npm `@github/copilot`; `copilot update` | `~/.copilot` (`COPILOT_HOME`) | `copilot login` in terminal; accepts `COPILOT_GITHUB_TOKEN`, `GH_TOKEN`, `GITHUB_TOKEN` |
| Antigravity | `agy_acp_server` | — | Registry download from dl.google.com | `~/.gemini/antigravity-acp` (`GEMINI_HOME`); token in the macOS keychain | Google browser sign-in, its own — not the IDE's, not `agy`'s; driven over ACP's `authenticate` and `logout` |
| Claude Code | `claude-acp` bridge | — | npm `@anthropic-ai/claude-code`, `~/.local/bin/claude`; `claude update` | `~/.claude` (`CLAUDE_CONFIG_DIR`) | `claude auth login` in browser |
| Cursor (legacy CLI) | `cursor-acp` bridge | — | `~/.local/bin/cursor-agent`; `cursor-agent update` | `~/.cursor` | `cursor-agent login` (with `NO_OPEN_BROWSER=1`) |
| Codex | `codex app-server` | 0.145.0 | brew `codex`, npm `@openai/codex`, `~/.local/bin/codex` | `~/.codex` (`CODEX_HOME`) | Browser sign-in, device code, or `codex login --with-api-key` |
| Devin † | `devin acp` | — | install script from devin.ai → `~/.local/bin/devin` or `~/.devin/bin/devin`; `devin update` | `~/.devin` | `devin auth login` in browser |

† Devin was added to the catalogue after the measurements above; its row is
read from its entry in `packages/server/src/installs/known-agents.ts`, not from
a sitting, and that entry is where it is kept current.

*(Note: DeepSeek Harness is a template on its own ACP server, `dsh --profile
acp`, and reads its key from `~/.dsh/.credentials.yaml`. See
`docs/decisions.md#deepseek-runs-on-dshs-own-acp-server-and-its-tools-arrive-with-the-session`.)*

**Unified Grok Build (2.0.6).** A saved `cursor` or `grok-build` row can run
the unified CLI. Add a runtime shows one Grok Build offer with the Cursor mark
when the two commands resolve to the same unified executable. Searching for
Cursor finds the offer. Either existing row can still be selected by its ID.
Both commands use the account in the selected CLI home. A seat configured
with its own `GROK_HOME` reads that home’s account and inventory.

Sign in offers the methods the agent advertises over ACP. Device sign-in uses
the selected executable with `login --device-auth`. Its status commands are
`whoami --format json` and `status --format json`. The unified CLI also accepts
`XAI_API_KEY`, `CURSOR_API_KEY` and `GROK_BUILD_API_KEY`. The Library reads
skills and MCP declarations from the unified agent’s home and project
configuration. The host passes its own MCP servers in the ACP session request.

In DeepSeek Harness 0.2.2-rc.5, automatic web search uses server-side search on
DeepSeek's official and account model routes. That search is billed in model
tokens. Other routes default to the DeepSeek Search API. Server-side search has
its own base URL, so a deployment using a gateway for model requests must
configure the search endpoint separately to route searches through that gateway.
An explicit search provider still takes precedence. HarnessDesk displays usage
reported over ACP. [DeepSeek Harness upgrade guide](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/docs/upgrade-guide/v0.2.2-rc.4/web-search-deepseek-model-default/guide.md)

### Traps and boundaries

- **Package tag lag:** On Grok Build, npm's `latest` dist-tag can lag the
  newest published release by several versions; registry entries pin
  versions that `latest` does not reference.
- **Generational renames:** Kimi CLI ships two distinct product
  generations under the same command name: the Python-based `kimi-cli`
  (installed via `uv tool` under `~/.local/bin`) and the native Kimi Code
  binary (under `~/.kimi-code`). The vendor installer defaults to Kimi Code
  and accepts `KIMI_CLI_FORCE_OLD=1` for the legacy CLI.
- **Package scope migration:** pi migrated from `@mariozechner/pi-coding-agent`
  to `@earendil-works/pi-coding-agent`. The old scope is deprecated and
  stops at version 0.73, below the 0.80.4 floor required by `pi-acp`.
- **Configuration schema validation:** OpenClaw configuration files
  written by one version can be rejected by another. The host runs
  `openclaw config validate` as a startup preflight, reporting validation
  failures directly and suggesting `openclaw doctor --fix` for automated
  migration. OpenClaw startup also suppresses banners and update notes
  (`OPENCLAW_HIDE_BANNER=1`, `OPENCLAW_SUPPRESS_NOTES=1`) to prevent
  protocol corruption over stdout. Per-session MCP servers are rejected by
  the OpenClaw bridge, so plugin tools do not reach OpenClaw sessions.
- **Launchers, not runtimes:** GitHub Copilot's Homebrew cask and npm
  package both install a launcher that fetches the release for the platform
  on first run and updates it in place, under `~/Library/Caches/copilot` on
  macOS and `$XDG_CACHE_HOME/copilot` elsewhere. `--version` therefore
  reports the cached release and can run ahead of both the cask's version
  folder and npm's `latest` — measured on 2026-09-12, a cask recorded as
  1.0.83 running 1.0.84-5. `COPILOT_AUTO_UPDATE=false` stops it.
- **A cask and a formula of almost the same name:** Copilot's Homebrew token
  is the *cask* `copilot-cli`. The `copilot` **formula** is a different
  vendor's program — AWS's ECS Copilot, deprecated with an archived upstream
  — so the update command the desk shows for a Caskroom copy is
  `brew upgrade --cask copilot-cli`, and the `--cask` is what keeps the
  formula from answering instead.
- **Unresponsive cask binaries:** Probing a Homebrew-cask `cursor-agent`
  revealed that older binaries could hang indefinitely on `--version`,
  ignoring SIGTERM for eleven minutes. Probes therefore execute in isolated
  process groups killed with SIGKILL at the deadline, marking non-responsive
  binaries unreadable.
- **No automated package managers:** Package manager upgrades (`brew upgrade`,
  `npm install -g`) must be run by you. The desk displays the command
  but never invokes external package managers automatically.
- **Non-headless sign-in:** For CLIs lacking headless authentication
  (Gemini, Kimi, CodeBuddy, and pi), the desk directs you to run the
  vendor's terminal sign-in command and exposes API key inputs where
  supported.
- **A CLI that is not the agent:** Antigravity's ACP server is a registry
  download of its own, and the `agy` CLI installed beside it is a different
  program with a different Google session. Neither of `agy`'s candidate
  verbs can serve the desk: `agy --print /help` prints the command list and
  exits 0 without starting any sign-in, and `agy --print /logout` exits 2
  always, because print mode refuses a slash command whose effect outlives
  the run — and clearing credentials is exactly that (measured on agy 1.2.4,
  2026-09-17). The desk therefore declares no sign-in or sign-out command
  for Antigravity, and uses the protocol instead: `authenticate` with one of
  the ids from `initialize`'s `authMethods` to sign in, and `logout`, which
  the server declares as `agentCapabilities.auth.logout`, to sign out. The
  sign-in hands back no URL — the server calls `webbrowser.open` on its own
  auth URL from inside the call — so the window waits for the flow to finish
  rather than offering a link.
- **A home that does not hold the account, unless it is told to:** On macOS,
  Antigravity's OAuth token lives in the keychain, not under `GEMINI_HOME`.
  Pointing `GEMINI_HOME` at an empty folder still opens a session as the
  previous account — the server refreshes the keychain token silently — so a
  second home *alone* is not a second account there (#749, measured
  2026-09-17). `AGY_ACP_FORCE_FILE_STORAGE=1` changes that: with it set, the
  server keeps its token in `<GEMINI_HOME>/antigravity-acp/acp_token.json`,
  and a `GEMINI_HOME` of its own is an account of its own. Measured with two
  Google accounts on 2026-10-17: each row's token stayed in its own folder,
  both survived a restart, signing one out left the other signed in, and the
  keychain was never touched. This pair is how the desk makes a second
  Antigravity account — a row of its own, over its own folder.
- **A listing that is not a status:** `opencode auth list` names the
  providers OpenCode holds a credential for and counts them; it carries no
  account, no address and no `--json`. Read as a status it says "signed
  out" always, and because a declared status replaces the desk's own
  observation, OpenCode showed a sign-in wall while running perfectly
  (measured on opencode 1.18.30, 2026-09-17). The desk asks it nothing and
  reads `auth.json` under `XDG_DATA_HOME` instead, naming the providers.
  OpenCode 2 also keeps its sign-ins in `opencode.db` there, a `credential`
  table with one row per sign-in; the desk reads the provider ids of the
  active rows and nothing else (measured on opencode 2.0.32, 2026-10-17).
- **A home that does not take the sign-in:** OpenCode 2 runs a background
  service (`opencode serve --service`, started by launchd) that keeps the
  default home, and `opencode auth login` hands the sign-in to it. With
  `XDG_DATA_HOME` pointed at an empty folder, a Console sign-in wrote nothing
  there and added an active row to the default home's `opencode.db` (measured
  on opencode 2.0.32, 2026-10-17). The row's own `opencode` still reads the
  moved folder, so a row that moves it reads only what is there, and its page
  says the terminal command cannot sign it in. A second OpenCode account
  therefore cannot come from `XDG_DATA_HOME` alone while that service runs,
  and Add another account stays off for OpenCode until a way that holds is
  measured.

## Where the model list comes from

HarnessDesk maintains no static list of models within the application.
It reflects the models declared by the running runtime process when it starts.
Every model picker discrepancy stems from the same issue: the process
responding is not the one expected.

### Two failures that proved the rule

On 2026-08-22, two investigations demonstrated why static catalogues fail:

- **Missing GPT-5.6 in Codex:** HarnessDesk invoked `/opt/homebrew/bin/codex`
  at version 0.135.0 — fourteen minor versions behind the 0.149.0 release
  found in another application bundle. Version 0.135.0 requested the active
  catalogue from OpenAI and failed to parse the response:
  ```
  codex_models_manager::manager: failed to refresh available models:
    unknown variant `max`, expected one of `none`, `minimal`, `low`, `medium`, `high`, `xhigh`
  ```
  GPT-5.6 introduced two new reasoning effort levels, `max` and `ultra`.
  Codex builds predating these levels could not decode the catalogue and
  fell back to compiled-in presets: 5.5, 5.4, 5.4-mini, 5.3-codex, and 5.2.
  Although desktop Codex had written `model = "gpt-5.6-sol"` to
  `~/.codex/config.toml`, HarnessDesk silently substituted the fallback
  catalogue default.
- **Claude Code catalogue:** The official
  `@agentclientprotocol/claude-agent-acp` bridge (0.79.0 at the time, bundling
  Agent SDK 0.3.274; the versions pinned now are in
  `packages/claude-acp/package.json`) can expose the installed Claude Code catalogue through the
  bridge. HarnessDesk still respects `CLAUDE_CODE_EXECUTABLE` so the bridge
  can drive an external Claude binary capable of declaring its current model
  set rather than silently relying on a stale embedded catalogue.
- **Cursor operated correctly:** The `cursor-acp` bridge queries
  `cursor-agent models` on every launch, and `cursor-agent` updates itself.
  It immediately advertised GPT-5.6 Sol/Luna, Fable 5, and Opus 5.

Re-verification against `cursor-agent` 2026.08.31 (Cursor 3.19.13) on
2026-09-05 confirmed:

- Sessions, the chat store (`schemaVersion` 1), and skills directories
  remained compatible.
- The syntax `--model 'id[effort=low,…]'` is accepted in print mode (a
  change from 2026.08.25, which rejected it; the bridge retains the config
  path for Max mode because it reliably exposes complete parameter sets).
- The `result` event includes split token counts for cached read and write
  tokens, forwarded over ACP.
- `cursor-agent models` prints over 200 rows and ignores IDE enabled-model
  toggles. HarnessDesk lets you filter which models appear in the picker via
  **Settings › Models**.
- The IDE synchronises `~/.cursor/skills-cursor` dynamically. The bridge
  reads skills at session initialization.
- On legacy request-based subscription plans, non-Max turns (Gemini 3.7
  Flash, Codex 5.3, Claude Opus 4.6) registered on the vendor usage
  dashboard as one *Included* request each.

### The catalogue rules

1. **No model catalogue in HarnessDesk.** The application maintains no list
   of model identifiers, reasoning levels, or display names. Identifiers
   such as `opus[1m]`, `gpt-5.6-sol`, and `claude-fable-5-thinking-xhigh`
   belong to vendors. The options interface passes declared runtime values
   directly. Unrecognised reasoning effort identifiers are displayed using
   their raw strings rather than dropped. Synthetic labels must never
   collide with prospective vendor names (`xhigh` was previously labelled
   "Max" until Codex introduced a literal `max`).
2. **Drive your installed runtime rather than an embedded copy.** Codex
   discovery scans candidate paths and selects the newest binary
   (`HARNESSDESK_CODEX_BINARY` provides an override). ACP agents follow
   the same rule. When a registry entry uses a bridge shim, it specifies an
   executable configuration naming the CLI command and the environment
   variable that points to it (such as `CLAUDE_CODE_EXECUTABLE` or
   `CURSOR_ACP_COMMAND`):
   ```json
   {
     "id": "claude-code",
     "command": "node",
     "args": ["…/packages/claude-acp/dist/src/main.js"],
     "executable": { "command": "claude", "env": "CLAUDE_CODE_EXECUTABLE" }
   }
   ```
   The CLI version is displayed in settings alongside the bridge version.
   If the CLI is missing, the bridge falls back to its bundled build and
   logs the condition.
3. **Query catalogues dynamically.** HarnessDesk saves the last observed model
   catalogue and other display observations in `runtime-cache.json`. They remain
   readable while a runtime is idle and across launches; live runtime answers
   replace them. If a runtime's binary changes on disk, the process restarts
   onto it once idle.
4. **Surface outdated runtimes beside the model list.** When a runtime
   publishes an npm package, the host checks npm's `latest` dist-tag once
   daily (cached in `<state>/update-checks.json`; set
   `HARNESSDESK_NO_UPDATE_CHECK=1` to disable). If an update is available,
   an advisory appears in the model selection menu and in runtime settings
   displaying the upgrade command. The notice is purely informative; no
   features are disabled. It is measured against the version shown beside
   it: a runtime's description carries the notice only for the version it
   carries, and a version not yet measured is measured when the description
   is next read.
   So when "Refresh models" restarts an idle runtime onto an upgrade, the
   notice about the old build goes with it — or, if the new build is still
   behind, comes back measured against that one — and it never names the
   build already running. The version compared is the runtime's own, so a
   bridge's `package` is the bridge's npm package, not the CLI it drives;
   the bridges in this repository are not published and name none.
5. **Parse protocols forward-compatibly.** Generated protocol types are
   aligned with vendor releases, but adapters treat enums (modes, reasoning
   efforts, model IDs) as open strings at runtime. Newer options pass
   through older HarnessDesk builds unimpeded. When a model or setting is
   unsupported, the runtime rejects it directly; HarnessDesk does not
   filter options based on static lists.

### Keeping models current

```
                 ┌──────────────────────────────────────────────────────┐
  start ───────► │ 1. Find the binary                                   │
                 │    Select newest installation; for bridges, pass     │
                 │    the CLI path via environment variable             │
                 ├──────────────────────────────────────────────────────┤
                 │ 2. Start process and query catalogue                 │
                 │    Runtime process advertises its available models   │
                 ├──────────────────────────────────────────────────────┤
                 │ 3. Render declared options                           │
                 │    Model picker populates directly from output;      │
                 │    catalogue parse errors shown in description       │
                 └──────────────────────────────────────────────────────┘
                                             ▲
   every 30 min, if in use ───────────┤   Background catalogue refresh
   "Refresh models" in menu ──────────┤   ① Check binary on disk
   window focus, if in use ───────────┤      If binary changed and idle: restart
   account change or process restart ─┘   ② Query active models
                                             Update open sessions
```

Catalogue freshness is managed across runtimes:

- **Schedule:** Runs every 30 minutes by default
  (`HARNESSDESK_CATALOG_REFRESH_MINUTES`, set to 0 to disable), on manual
  selection of *Refresh models* in the composer or **Settings › Models**,
  and when the application window regains focus after at least 10 minutes
  away (`STALE_AFTER_MS = 10 * 60 * 1000`). The schedule and the window ask
  only an agent in use: one with a conversation or a Seat open. An agent that
  rests, or runs with nothing open, is asked by its next start, by opening its
  menu, or by *Refresh models*. One that waits for a sign-in is asked by the
  person alone (`AgentRuntime.awaitsSignIn`).
- **Binary checks:** Re-runs installation discovery. If a newer version or
  altered path is detected while no conversation turn is in flight, the
  runtime process restarts onto the new binary. Codex persists session state
  independently, so conversations resume without losing progress.
- **Catalogue re-reads:** Codex refreshes its model lists in place and
  updates open sessions. Because ACP defines no catalog refresh request,
  ACP adapters restart the process when only an idle probe session is open,
  or defer updates until the next session. A probe is deleted where the agent
  offers that; any other agent keeps one for each folder, which is opened again
  for later questions and replaced once a day, by *Refresh models*, or by a new
  version of the agent (`kept-probes.ts`). The `cursor-acp` model cache
  expires after 10 minutes (`CURSOR_ACP_MODELS_TTL_MS`).
- **Status timestamps:** Menu footers display the last check time (e.g.,
  "models checked 4:41 PM").

Why this architecture protects older installations:

1. **The catalogue reflects actual binary capability.** The model picker
   offers only what the binary explicitly advertises. An older Codex that
   cannot parse new catalogue schemas serves its built-in presets, which
   represent the models it can execute without error.
2. **Degraded states are explained.** If Codex falls back to presets due to
   catalogue parsing failures, the explanation logged to stderr is captured
   and displayed directly in the model option description alongside the
   remediation advisory.
3. **Live answers replace saved observations.** The last observed model
   catalogue remains readable while a runtime is idle and across launches.
   After a runtime starts, its live answers replace the display observations
   saved in `runtime-cache.json`.
4. **Open string mappings.** Reasoning effort levels and options pass
   through as strings. In Codex 0.149.0, reasoning effort transitioned from
   an enum to an open string.
5. **Direct runtime validation.** If an option is invalid, the runtime
   provides a rejection explanation via its disabled state.

### Reasoning effort

Reasoning effort is declared dynamically by the runtime per model and rendered
in the composer's effort control:

| Runtime | Source of levels | Application mechanism |
| --- | --- | --- |
| Codex | Declared per model in its model catalogue | Applied through thread settings updates |
| Claude Code | Declared per model (low…max on Opus/Fable/Sonnet, none on Haiku) forwarded by `packages/claude-acp` | `--effort` at spawn; mid-conversation updates re-spawn with `--resume`; initial turn changes run `/effort` |
| Cursor | Suffixes parsed from `cursor-agent models` (`-high`, `-xhigh`, `-thinking`) by `packages/cursor-acp` | Selects corresponding variant identifier on subsequent turn |

`packages/claude-acp` wraps `@agentclientprotocol/claude-agent-acp` to add
HarnessDesk-specific session controls and compatibility extensions while
keeping the upstream bridge's public ACP surface intact.
The wrapper subclasses the bridge, adds the effort, auto-compact and output
style controls, records selected settings in `~/.harnessdesk/claude-acp/`,
and identifies as `bridge 0.1.0`. The "Default" selection passes no
`--effort` parameter, allowing Claude Code's terminal defaults to govern.
When changing a control restarts a conversation's Claude process, the bridge
reapplies the active model if Claude still offers it and accepts the selection.
The bridge sets `CLAUDE_CODE_DISABLE_SHELL_HEAD_START=1` in Claude's child
environment and generated flag settings to opt out of speculative shell
startup. An explicit CLI `--settings` file retains Claude's normal settings
precedence. [Claude Code v2.1.327 release notes](https://github.com/anthropics/claude-code/releases/tag/v2.1.327)

Model catalogue lists cannot be unified across runtimes: the same underlying
weights are exposed as `claude-fable-5[1m]` in Claude Code,
`claude-fable-5-thinking-xhigh` in Cursor, and remain unavailable in Codex.
Availability depends strictly on the account authenticated to each runtime.

### Verifying what a runtime serves

To inspect what models a runtime offers:

- **Inside HarnessDesk:** Open the model picker at the bottom of the
  composer, or navigate to **Settings › Models** to see every model
  advertised by the active runtime and choose which models are shown in the
  picker.
- **Cursor in a terminal:** Run `cursor-agent models` to print all models
  advertised by the Cursor CLI.
- **OpenCode in a terminal:** Run `opencode models` to list available
  models.
- **Codex in a terminal:** Running `codex app-server` prints startup
  logs to stderr, including any model catalogue refresh errors or schema
  parsing rejections.

#### Signing in

A person with four runtimes installed has four accounts to keep alive, and the
one that is signed out is rarely the one in front of them. So sign-in is a
**roster, not a modal for the current runtime**: every registered runtime
down the left with its state, the one selected on the right with the way in.
The public ACP registry, where new agents can be added in one click, is on
the **Add a runtime** page, behind **Browse more…** under the templates.

There are four flow shapes, and the page knows the shapes rather than any
vendor — a runtime declares which one it has, and the right control appears:

| Flow | What the page shows |
| --- | --- |
| `browser` | a button; the flow finishes in another application and the page waits on the event stream |
| `deviceCode` | the code to type, and where |
| `apiKey` | a masked field, a help link, Save — then Replace / Remove |
| `external` | what to do instead, when HarnessDesk cannot drive the flow directly |

**A paired phone can finish two of these,** when its person allows it: a
`deviceCode`, and a `browser` flow whose adapter says the page may be opened on
any device (`AuthMethod.anyDevice`). [phone-sign-in.md](phone-sign-in.md) lists
which agents that covers.

**The key never comes back.** A pasted secret goes straight to the host and
into the credential broker, which hands it to the runtime as an environment
variable when that runtime next starts. It is never in the snapshot, never
logged, and there is no method that returns it — so once one is stored the
page states that fact and offers to replace it, rather than pretending to
display a secret it does not have. The runtime that authenticates this way is
declared in the registry, not detected:

```json
{
  "id": "dsh",
  "secrets": [{ "env": "DEEPSEEK_API_KEY", "label": "DeepSeek API key",
                "helpUrl": "https://platform.deepseek.com/api_keys" }]
}
```

**What "stored" is worth is stated, not implied.** At-rest protection comes
from the host: the desktop shell supplies an Electron keychain cipher
(macOS Keychain material), a background host unlocked with its passphrase
seals under that ([machines.md](machines.md#encrypted-storage)) and stores
nothing while it is locked, and a host run in a terminal has only file permissions.
The host reports which is in force and the page prints it — "kept on this
machine (macOS Keychain)" or "(file permissions only)" — because a promise of
a keychain that is not there is worse than no promise.

The same file can be read by both, and a blob written under one cipher is
meaningless to the other. Each entry records which cipher wrote it; a reader
that cannot decrypt one treats it as **absent** and logs why, so the runtime
shows as signed out and the field comes back. Treating it as absent rather
than throwing is what keeps one unreadable entry from taking down the account
read for every runtime.

#### What else of the desk's environment a runtime sees

**An agent starts from an allowlist, not from everything the desk was
launched with.** A desk started from a terminal, or on Windows from a session
whose user variables every process inherits, carries every key the person
exports — and both spawn sites used to hand all of it to every agent, so
Claude Code saw the OpenAI key and Codex saw the Anthropic one. Now each agent
starts from the variables any program needs (PATH, HOME, locale, terminal,
temp, proxy and CA settings, the OS's own), plus the variables its own vendor
documents, keyed by the row's brand: `ANTHROPIC_*` and `CLAUDE_*` for Claude
Code (and `AWS_*` or the Vertex variables when `CLAUDE_CODE_USE_BEDROCK` or
`CLAUDE_CODE_USE_VERTEX` is set), `OPENAI_*` and `CODEX_*` for Codex,
`GEMINI_*` and `GOOGLE_*` for Gemini, `XAI_*` for Grok, `DEEPSEEK_*` and
`DSH_*` for DeepSeek, and so on. What the desk hands the agent itself — the
broker's key, the row's own `env`, the tool socket — goes on top, unfiltered.
The table and the base list are `packages/server/src/agent-env.ts`.

Claude Code's provider flag is read where Claude Code will read it, at every
spawn: the `env` block of its managed settings file, then of the person's
`~/.claude/settings.json` (`CLAUDE_CONFIG_DIR` moves it), then the row's own
`env`, then the desk's environment. A settings file's value wins, because
Claude Code writes it over the environment it was started with, and an empty
value there turns the provider off. The files are read bounded and only if
they are regular files. A project's own settings, in its `.claude` folder,
are not consulted: the agent is started once for every project it will work in, and
a flag that arrived with a clone must not decide which of the person's
credentials it is handed. A row that relies on one names the variables in
`envAllow`.

Agents that bring a provider of the person's choosing (OpenCode, Cline,
OpenClaw, Hermes, Pi) and rows with no known brand keep inheriting, because
any provider's key may be theirs; a row opts in with `"envPolicy":
"allowlist"`. A row adds names it needs with `"envAllow": ["AWS_PROFILE",
"AZURE_OPENAI_*"]` in `agents.json` (a trailing `*` is a prefix).
`HARNESSDESK_AGENT_ENV_ALLOW` in the desk's environment adds names for every
agent — Codex included, whose custom `env_key` providers need it — and
`HARNESSDESK_AGENT_ENV=inherit` turns the allowlist off. The policy is read at
every spawn, so a change reaches the next process.

#### Getting the key into the runtime, and knowing where it already is

Two things make a stored key real.

**A runtime reads its environment when it starts.** A key stored while it is
running reaches the next process, not the running one. Storing now signals the
runtime to restart immediately to pick it up, and reports what happened: *"Key
stored. DeepSeek Harness restarted with it."* A turn in flight is never killed;
in that case the interface reports that the key will apply on the next start.
When an ACP runtime is not ready, storing a key does not restart it; the interface
says it can pick the key up on its next start.

Unlike a catalogue refresh this restarts even when sessions are open and the
runtime cannot resume them. A runtime missing its key fails every turn, so a
conversation held open against it is worth nothing — whereas refusing to
restart leaves the user with no way to get the key in.

**The key may already be somewhere else.** DeepSeek Harness reads one from its
environment, from `~/.dsh/.credentials.yaml` — the file its own Models page
writes — and from two `.env` layers. Which of the environment and that file wins
depends on the build: the environment through 0.2.1-alpha.2, the file from
0.2.1-alpha.3 (measured; `docs/decisions.md`). HarnessDesk knowing only its own
broker meant "Not signed in" about a runtime that ran as expected, and a field
offered for a key already there. The registry declares those other locations,
and the build from which one is read ahead of the environment:

```json
"secrets": [{
  "env": "DEEPSEEK_API_KEY", "label": "DeepSeek API key",
  "alsoAt": [{ "path": "~/.dsh/.credentials.yaml", "format": "yaml",
               "label": "DeepSeek Harness's own store",
               "outranksEnvFrom": "0.2.1-alpha.3" }]
}]
```

`outranksEnvFrom` is optional; without it a file is read after the environment,
which is also the order used when the host has not read the agent's version.

They are read to answer one question — *does it have one, and from where* —
never to display a value, and HarnessDesk never writes to them. It keeps
one copy, in its own broker, and delivers it as an environment variable, which
outranks the file on the builds before that and is outranked by the file on the
builds from it. The page names the file when it is the one in use. Duplicating a
user's secret into another application's plaintext file to save a restart is not
a trade worth making.

The page therefore has three states rather than two: stored here, *"Already has
a key — it reads one from DeepSeek Harness's own store"*, and nothing yet. The
field stays open in the middle state, because a key stored here is used when the
agent has no other, and takes precedence over a `.env` and, on the builds that
read the environment first, over its store. On the builds that read the store
first the page says so instead (`Account.outranksHandedKey`): a key stored here is
used only if the store's key is removed, whether or not one is saved yet.

#### Usage, honestly

A backend reports three unrelated facts and they must not be conflated: the
plan's rolling **usage windows**, a **prepaid credit** balance (not applicable
for subscription users who never purchased prepaid credits), and whether a limit
was **reached**, the only signal that turns will actually fail. `lib/limits.ts`
reads them apart; the header, footer and Settings show what the vendor's own app
shows — "4% left · Weekly · resets 4:00 PM" — and the blocked banner fires only
on a reached limit. An account's Settings page shows the prepaid balance beside
the windows, a zero included.

## Multiple accounts of the same runtime

Codex maintains a single credential in `$CODEX_HOME/auth.json`. Signing in a
second time overwrites the existing credentials. The CLI provides no profile
flag or `--account` argument, and account status checks return a single
active account. Other supported runtimes share this single-identity model.

Supporting multiple accounts therefore requires running an independent
runtime process with a dedicated credential directory. In HarnessDesk,
multiple accounts and gateway accounts are currently implemented for
Codex, and multiple accounts for Antigravity; other runtimes operate with
their single workstation identity.

The two work by different mechanisms, because the agents keep their
credentials differently.

For **Codex**, an extra account is a symlink farm under
`~/.harnessdesk/accounts/` — see below.

For **Antigravity**, an extra account is an **agent row of its own** running
the same ACP server with two environment variables of its own:
`AGY_ACP_FORCE_FILE_STORAGE=1`, which moves the Google token out of the macOS
keychain and into a file, and `GEMINI_HOME=<stateDir>/accounts/<row id>`, a
folder only that row uses (measured with two Google accounts on 2026-10-17).
Its conversations are its own, in `conversations/` under that folder, rather
than shared the way a Codex account's are — the trade the keychain forces.
The desk cannot read which Google account the row is signed in to, so
Settings and Sign in ask you to name it when you add it, for example “Work”.
An empty field uses **Antigravity 2**, **Antigravity 3** and so on. The account
factory declares `slot.asksName` and `slot.ownSessions`; the UI follows those
facts for naming and folder copy. A supplied name is trimmed and capped at
80 characters; a blank
name uses the next number. The agent's original row is untouched: it keeps
the keychain and the default home. Removing an extra account asks it to sign
out, unregisters the row, and then moves its folder to the **Trash** — never
deletes it, because a person removing the wrong row wants it back. If sign-out
fails, including when the account's server never started, the folder still
holds a valid token when it goes to the Trash; moving it there does not
revoke that sign-in.

What that independence needs on the ACP side is already in place: an
agent's account commands — status, sign-in and sign-out — run with the
environment its row starts the agent with, under the command's own, and
once the agent has started, a command that names its CLI runs the copy
that start chose (before then, the name is looked up on PATH). A row
whose environment moves the agent's home therefore asks about, signs in
and signs out its own account rather than the default one (#1761).

### The credential home as a symlink farm

Configuring an empty directory for a secondary `CODEX_HOME` would isolate
credentials, but it would also isolate session history. All Codex accounts
on a workstation share access to existing sessions; the isolation boundary
lies between runtime vendors (Codex versus Claude), not between accounts of
the same runtime.

HarnessDesk constructs a symlink farm for each secondary account slot:
every entry in the primary runtime home is mirrored as a symlink, with the
exception of authentication credentials:

```
~/.harnessdesk/accounts/codex-7f3a91/
  auth.json            <- real file: this account's credentials only
  sessions             -> ~/.codex/sessions
  archived_sessions    -> ~/.codex/archived_sessions
  state_5.sqlite       -> ~/.codex/state_5.sqlite
  config.toml          -> ~/.codex/config.toml
  skills               -> ~/.codex/skills
  …                       (all remaining files in the runtime home)
```

Session rollouts, SQLite databases, runtime configuration, skills, and
plugins point to the identical bytes on disk. Only authentication state
diverges.

Measured against Codex 0.149.0: two app-server instances — one pointing to
`~/.codex` and the other to a symlink farm — return identical thread
histories and titles while reporting distinct identities (for example,
`user@acme.dev` alongside an unauthenticated slot), and shared SQLite
databases pass `pragma quick_check`. Codex is designed for concurrent access
between its CLI and desktop applications, using file locking across
`sessions/`, database files, and `thread-writer-locks/`.

Five items are excluded from symlinking:

- `auth.json` — The credential file isolated by the farm.
- `ipc` — Contains daemon domain sockets; sharing sockets would route
  requests to the wrong process home.
- `tmp` and `.tmp` — Scratch directories holding process-private data.
- `.DS_Store` — System folder metadata.
- `config.toml` — Kept private for gateway accounts to isolate custom
  provider endpoints.

Two directories must exist before symlinking can succeed:
`thread-writer-locks` and `mcp-oauth-locks`. If a slot is created before the
runtime has opened its first session, these directories do not yet exist in the
primary home. Left unlinked, secondary accounts would create independent,
unshared lock folders.

For `thread-writer-locks`, Codex uses `flock` per conversation to ensure
only one process appends to a rollout. Independent lock folders allow two
processes to write to the same transcript simultaneously (verified on
0.149.0, where unlinked accounts simultaneously resumed and corrupted a
single thread). For `mcp-oauth-locks`, Codex synchronises token store updates
across processes (`rmcp-client/src/oauth/store_lock.rs`). The host ensures
these directories exist in the primary home before constructing symlinks.
`sessions` and `archived_sessions` are made early for the same reason. A real
folder of either name in a slot is never replaced by a link. A real `*.sqlite`
that Codex's home has too is moved aside with its `-wal` and `-shm`, as
`set-aside-<name>`, and the shared one is linked. Beside a real `sessions` folder
it stays in place.

The symlink farm is rebuilt on every process start. When a runtime updates a
file via an atomic write (creating a new file and renaming it), the symlink
is replaced by a regular file. Re-evaluating links on startup prevents slots
from drifting into detached local copies.

### An account is a runtime

Secondary accounts are registered as independent runtimes with randomized
identifiers (`codex`, `codex-7f3a91`, etc.). Using randomized suffixes
instead of sequential counters prevents recycled identifiers from
inheriting detached state.

Each runtime appears independently across the sidebar, composer selectors,
and usage cards. Account slot metadata records parent runtime linkages,
credential locations, and removal permissions.

Extra accounts exhibit two specific behavioral differences:

- **History listing suppressed:** Because session storage is shared,
  querying history across every account would duplicate every conversation
  in the interface. Secondary accounts disable history listing and search;
  the primary account manages the master session index. Conversations
  started under any account remain visible to all accounts.
- **Dedicated rate limit tracking:** Usage rollouts are owned by the primary
  account to avoid double-counting conversation costs. However, rolling
  rate limits are queried directly from each process's own account status,
  enabling independent live limit meters for each identity.

### Account lifecycle and duplicate folding

Account registration follows a two-stage process: creating the home and
starting the process, followed by authentication. Separating creation from
authentication ensures that an abandoned sign-in leaves an empty account slot
available for retry rather than corrupting an active account. Account
creation waits for the underlying process to become ready, avoiding issues
where early sign-in queries are rejected during Codex startup.

Removing an account signs out the session, stops the process, deregisters
the runtime, and clears the slot of everything but conversations. The links to
`sessions` and `archived_sessions` stay, because Codex records a conversation's
file by its path through the slot, and refuses the conversation when that path is
gone. Real folders of those names and real databases stay as well. A removal that
was cut off is finished at the next start. Slots an older version deleted whole
are made again then with only those two links, when Codex's `state_5.sqlite`,
which is only read, still names them. Account additions and
removals are broadcast to clients in real time.

When you sign into an identity already authenticated on another account,
HarnessDesk prevents duplicate entries:

- **Workspace identity fingerprinting:** Codex credentials in `auth.json`
  contain an OIDC token where `sub` identifies the individual and
  `chatgpt_account_id` (or `tokens.account_id`) identifies the workspace.
  Because a single email address can access multiple ChatGPT workspaces
  with distinct quotas, both `sub` and the workspace ID are combined and
  hashed to establish identity. If either value is missing, the identity
  evaluates to null and accounts are not merged, avoiding accidental
  deletion of separate accounts.
- **Duplicate cleanup:** Startup sweeps remove empty and duplicate accounts.
  When a sign-in completes with an identity already present, the newly
  authenticated duplicate slot is pruned, displaying a notification naming
  the surviving account. The primary account is permanent; if it re-authenticates
  as an identity held by a secondary slot, the secondary slot is removed.
- **Safe sign-out:** When removing or folding duplicate accounts that share
  credentials with an active account, remote sign-out is skipped to avoid
  revoking the credentials of the surviving account.

### Gateway accounts

A gateway account runs the identical runtime binary, shares the symlink farm,
and accesses the same model catalog as the primary account, but routes
billing away from the vendor subscription to an external endpoint: a direct
API key, an enterprise gateway, or a managed proxy such as Vercel AI
Gateway.

Gateway accounts decouple runtime execution from subscription limits,
enabling teams to use enterprise billing or API credit pools without
changing their developer environment.

Key implementation details:

- **Native model fidelity:** Gateway accounts are restricted to the
  runtime's native models (e.g., routing Codex to `openai/gpt-5.6-sol` via a
  gateway). This preserves Codex's Responses API payload features:
  plugin namespaces, web search, session persistence options, and
  multi-agent blocks. Translating requests to non-native models strips these
  capabilities (see `docs/decisions.md#other-models-reach-codex-through-a-gateway-never-a-fork`).
- **Private configuration:** Gateway slots keep `config.toml` private
  rather than symlinked, preventing custom endpoint settings from modifying
  your primary `~/.codex/config.toml`.
- **Credential isolation:** Gateway slots never create an `auth.json`. The
  upstream API key is stored exclusively in the HarnessDesk credential
  broker. The runtime's local `config.toml` is written with a loopback
  address and a one-time token:
  ```toml
  model_provider = "harnessdesk_gateway"

  [model_providers.harnessdesk_gateway]
  name = "Vercel AI Gateway"
  base_url = "http://127.0.0.1:54993/t/7f58042…"
  wire_api = "responses"
  ```
  Codex strictly requires `wire_api = "responses"`; `"chat"` is rejected at
  startup. The loopback gateway (`packages/responses-gateway`) intercepts
  requests, replaces the token with the real key, and proxies upstream.
  The upstream key stays out of the runtime's process arguments, environment
  and configuration. HarnessDesk stores it in its credential broker, encrypted
  by the desktop cipher or protected only by file permissions in a standalone
  host.
- **Lifecycle and ports:** Loopback ports change upon every start, so the
  gateway configuration is rewritten at launch. Removing a gateway account
  terminates its gateway proxy and deletes the broker-stored key.
- **Verification:** Verified via `script/probe/gateway-account.mjs` against
  `codex exec` (tested against codex-cli 0.149.0): requests complete with
  exit code 0, usage metrics record accurately, upstream credentials
  remain shielded from the runtime environment, and plugin tools operate
  without modification.
