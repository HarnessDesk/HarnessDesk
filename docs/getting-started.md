# Getting started

## Install HarnessDesk

Download the app for macOS 13 or later, Apple silicon or Intel, from the
[latest release](https://github.com/HarnessDesk/HarnessDesk/releases/latest),
open the disk image and drag HarnessDesk to Applications. It is signed and
notarized, and it updates itself. No account is needed.

Then, in order: [install an agent](#install-an-agent--or-three),
[sign it in](#sign-in), and [open a project](#first-run). Working on HarnessDesk
itself starts from [the source](#build-and-run) instead.

## Install an agent — or three

HarnessDesk drives the agents already on your machine rather than bundling any,
so each one's configuration, MCP servers and skills apply unchanged.

```bash
brew install codex          # or: npm i -g @openai/codex   — 0.145.0 or later
npm i -g @anthropic-ai/claude-code
curl https://cursor.com/install -fsS | bash   # Grok Build, as cursor-agent
```

**Codex** is spoken natively. **Claude Code** and **Grok Build** (formerly Cursor) arrive through the
ACP adapter, using the bridges in this repository. Settings › Runtimes ›
**Add a runtime** lists them at the top with **DeepSeek Harness**, **Gemini
CLI**, **OpenClaw** and **Hermes Agent**, one click each. Every other agent the
[public ACP registry](https://agentclientprotocol.com) lists (~40 of them) is
one click under **Browse more…** in the same dialog and on the sign-in page,
and for the ones the desk already knows — OpenCode, Cline, Kimi CLI, Grok
Build, GitHub Copilot and others — it also knows where their installers put
them, how old a copy can be, and how they sign in. HarnessDesk reads the
registry, says which entries can run on your machine, and adding one either
points it at `npx`/`uvx` or downloads the agent's own build into HarnessDesk's
data folder — verified against the registry's digest when the entry carries
one, and deleted again when you remove the agent. An agent the registry does
not know is the custom-command form in the same dialog, or one entry in
`~/.harnessdesk/agents.json`, the same file the dialog writes:

```json
{ "agents": [
  { "id": "claude-code", "name": "Claude", "brand": "claudecode",
    "command": "node", "args": ["<repo>/packages/claude-acp/dist/src/main.js"],
    "executable": { "command": "claude", "env": "CLAUDE_CODE_EXECUTABLE" },
    "account": { "status": { "command": "claude", "args": ["auth", "status"] },
                 "login":  { "command": "claude", "args": ["auth", "login"] },
                 "logout": { "command": "claude", "args": ["auth", "logout"] } } },
  { "id": "cursor", "name": "Grok Build", "brand": "cursor",
    "command": "node", "args": ["<repo>/packages/cursor-acp/dist/src/main.js"],
    "executable": { "command": "cursor-agent", "env": "CURSOR_ACP_COMMAND" },
    "account": { "status": { "command": "cursor-agent", "args": ["status"] },
                 "login":  { "command": "cursor-agent", "args": ["login"],
                             "env": { "NO_OPEN_BROWSER": "1" } },
                 "logout": { "command": "cursor-agent", "args": ["logout"] } } }
] }
```

`account` is what lets Settings › Runtimes show who is signed in and sign in for
you; `executable` matters when the command is a bridge that embeds its own copy
of the agent, pointing the bridge at the newest installed CLI on your machine.
Details in [runtimes.md](runtimes.md) and [interface.md](interface.md).

### DeepSeek Harness

Add **DeepSeek** from the agent catalogue, or put `{ "id": "dsh", "template":
"dsh" }` in `agents.json`. It runs DeepSeek Harness's own ACP server,
`dsh --profile acp`, so it needs nothing but `dsh` on your PATH
(`npm install -g @deepseek-ai/dsh`) and a DeepSeek key, which DSH keeps in its
own `~/.dsh/.credentials.yaml`.

DSH boots a **profile** — an ordered stack of plugin-bundle patch layers — and
`acp` is the one it ships for this. Plugins you install into that profile come
with it, running in DSH's own process under DSH's own services; HarnessDesk
shows them rather than rebuilding them. Why ACP rather than a native adapter is
[the DSH decision](decisions.md#deepseek-harness-joins-over-acp-and-its-plugins-stay-in-its-own-profile).

What it does and does not carry, measured on DSH `0.1.7-rc.2` on 2026-09-25:

- **HarnessDesk's plugin tools arrive per session.** Since `0.1.2-alpha.1` the
  server mounts the `mcpServers` a `session/new` or `session/resume` offers on
  that session's own agent, so each DeepSeek conversation gets its own tool
  bridge carrying its own caller token, and a DeepSeek seat's board calls —
  `complete_claim` and the rest — are attributed to that seat. Remove any
  `@deepseek-ai/dsh-mcp-client` entry for HarnessDesk left in your
  composition from an older setup. Each session's own server takes
  precedence over it, so attribution holds, but it still starts one bridge
  per DSH process that no call should reach, and one that did would carry no
  caller token and be refused. The app says so when it finds one.
- **Messages and reasoning arrive whole**, one update per committed message
  rather than streamed token by token. Tool calls, context usage, and model and
  reasoning effort as session options all reach the wire.
- **A reopened conversation resumes rather than replays.** The server offers
  `session/resume` and no `session/load`, so the agent gets its context back
  and the wire carries none of the past. The conversation you see is the one
  HarnessDesk recorded: its earlier turns are kept ahead of the new ones and
  never overwritten. Turns taken outside HarnessDesk are not shown.
- **No plans or titles on the wire.** The Tasks panel reads the plan from
  DSH's `todo_write` calls instead; a conversation is named by its opening ask.

## Build and run

```bash
pnpm install
pnpm build
pnpm app
```

### Running headless

```bash
pnpm serve
```

After building, `node packages/server/dist/src/bin.js --help` (or `-h`)
prints the headless host's options and exits without opening a data home.
To keep a host running in the background on another computer, open it from your
Mac or reach it from your phone, see [machines.md](machines.md).
Unknown options print usage and exit with status 2.

The host prints a URL containing a launch token:

```
HarnessDesk host ready
  http://127.0.0.1:52034/?token=…
```

It binds `127.0.0.1` only and rejects connections without that token, so the URL
is not shareable and is regenerated on every launch.

## Sign in

Settings › Runtimes signs in each agent through its own flow. For Codex the
first-run screen offers
**Sign in with ChatGPT** (opens your browser) or **Sign in with a code** (for a
machine whose browser cannot reach localhost). Codex runs the flow and keeps the
sign-in in `~/.codex`; HarnessDesk makes no copy of it. The CLI works too, and the
window notices either way:

```bash
codex login
```

For Claude Code and Grok Build, sign in through their CLIs or the button in
Settings › Runtimes:

```bash
claude auth login
cursor-agent login
```

Agents requiring an API key (such as Gemini CLI or DeepSeek Harness) accept it in
Settings › Runtimes or from their environment variables. HarnessDesk does keep a
key you paste: on this Mac, encrypted through the macOS Keychain in the desktop
app, and handed to the agent when it starts.

## First run

1. Choose a project folder. HarnessDesk remembers recent folders under
   `~/.harnessdesk`.
2. Start a session, or open a conversation you previously used in HarnessDesk
   from the sidebar. To browse an agent’s earlier conversations, choose
   Import history in its runtime settings, then open Settings › Conversations ›
   History. Continuing one adds it to the sidebar.
3. Set the agent, model, reasoning effort, approval policy and mode from the
   controls under the composer.
4. Press `⌘K` for anything else: sessions, files, agents, commands, settings.

In a Git project, a new conversation starts in a **new worktree**: a checkout
and branch of its own, so your folder stays as it was until you bring the work
back. To have the agent change the folder itself, choose **Local** under the
message box before the first message.

## From your phone

The phone app is in testing and is not in the App Store yet.
[harnessdesk.app/phone](https://harnessdesk.app/phone) says when it is, and
**Get the phone app** in Settings › Mobile copies that address.

1. On the computer, open Settings › Mobile and turn on **Enable Mobile**. With
   no phone paired yet, a pairing code appears; **Show code** makes another.
2. On the phone, choose **Pair a computer** and scan the code, or paste its link.
   The phone has to be on the same network. A code works once, for ten minutes.
3. The computer asks **Allow this phone?** Check that both screens show the same
   code, then choose **Allow**. Keep the app open until then. If the phone drops
   off, open the app and use the same code again. You have two
   minutes from when the phone first showed it.

No HarnessDesk account is needed for that. To reach the computer from another
network, sign in under [your HarnessDesk account](#your-harnessdesk-account) on
the computer, then turn on **Reachable from your phone** in Settings › Mobile.
**Remove** disconnects a phone, which then has to be paired again.

## Use HarnessDesk from another assistant

An assistant you already use can see what this desk is doing and start work on
it, once you allow it. This is not offered on Windows yet.

On a Mac, with HarnessDesk in Applications, add
[the package](https://github.com/HarnessDesk/harnessdesk-plugins/tree/main/assistants)
for the assistant you use:

```bash
claude plugin marketplace add HarnessDesk/harnessdesk-plugins
claude plugin install harnessdesk@harnessdesk
```

```bash
codex plugin marketplace add HarnessDesk/harnessdesk-plugins
codex plugin add harnessdesk@harnessdesk
```

Then start a new session and ask it to open HarnessDesk. The first time,
HarnessDesk asks **Allow this assistant?**. **Read** is on; tick **Start work**
or **Change settings** if you want it to do that too. Change or remove it later
in Settings › Permissions › Assistants.

On Linux, or without the package:

1. In the HarnessDesk menu, under **Settings…**, choose **Install command-line
   tool…**. If the message after it says the folder is not on your PATH, add the
   line it gives you and open a new terminal window first.
2. Add it once, for every project, to the assistant you use:

   ```bash
   codex mcp add harnessdesk -- harnessdesk mcp
   claude mcp add --scope user harnessdesk -- harnessdesk mcp
   ```

3. Then ask the assistant to open HarnessDesk. On Linux, open it yourself
   first.

An assistant works only in the projects open in HarnessDesk. For another folder,
HarnessDesk asks **Add this folder as a project?**.

Any other MCP client, and every tool it gets, is in
[cli.md](cli.md#using-it-from-an-agent-mcp).

## Your HarnessDesk account

The account is optional. It lets your phone reach this computer from another
network, and it is separate from the agents' own sign-ins and from your files.

Open Settings › Account and choose Sign in. Your browser shows this computer's
name and a code that matches the app; approve it there. Account settings then
offer Rename, linked-phone removal, Sign out and Delete account. Deleting asks
again first and needs the service to answer, so when you are offline the account
stays and you can try again. [Data
boundaries](data-boundaries.md#harnessdesk-account--only-after-you-choose-sign-in)
lists every request it makes and what signing out does on this computer.

## Lead

[Lead](interface.md#lead) is one conversation that plans work, asks you to
approve the plan and follows it. It is off until you turn it on in Settings ›
Lead, and your other conversations work the same either way. The desktop app
carries everything it needs; a [headless](#running-headless) host needs Node 26.
Where it cannot run, it says why and does not send.

## Keyboard

| Shortcut | Action |
| --- | --- |
| `⌘N` | New session |
| `⇧⌘N` | New Team… |
| `⌘O` | Open folder… |
| `⌘B` | Toggle sidebar |
| `⇧⌘D` | Show changes |
| `⌘G` | Switch Conversation and Editor mode |
| `⌘P` | Go to file, in Editor mode |
| `⌘L` | Quote in message |
| `` ⌃` `` | Show or hide Terminal |
| `⌘J` | Go to the message box, from the terminal or a panel |
| `⌥⌘↑` / `⌥⌘↓` | Previous or next conversation, in the sidebar's order |
| `⇧⌘U` | Next conversation that needs you, then the unread ones, in the sidebar's order |
| `⌘1`–`⌘9` | Go to the nth conversation in the sidebar's order |
| `⌥⌘1`–`⌥⌘4` | Focus tile 1–4 |
| `⌥⌘↵` | Expand or return the focused tile |
| `⌘,` | Settings |
| `⌘U` | Dashboard |
| `⌘K` | Command palette |
| `⌘W` | Close the focused pane, or the right panel's open tab when you are in it. A running turn keeps going |
| `⌘[` | Back, to what the middle showed before |
| `⌘]` | Forward, after going back |
| `Enter` | Send — while a turn runs, queue for when it ends |
| `⌘Enter` | Steer the running turn, where the agent can |
| `⇧Enter` | New line |
| `1`–`9` | Answer the open approval |
| `Esc` | Deny the open approval, or close a dialog |

Panels are split through the panel's `⋯` menu (**Side by side** or **One above
the other**), not by shortcut.

## The command line

The app ships a `harnessdesk` command for a terminal or a script: list Teams and
runs, start a flow, watch it, stop it, and answer the cards it addressed to
you. Choose **HarnessDesk › Install command-line tool…** in the app's menu to
install the launcher. If its folder is not on your `PATH` yet, the dialog gives
you the one line to add. If another `harnessdesk` comes first, the dialog names
it. If the app cannot tell what your terminal's `PATH` is, it says only where the
file is. The tool needs no separate Node install and never asks for a password.
[cli.md](cli.md) has every command, flag and exit code.

## Plugins

Twelve ship built in: git, files, search, task list, team, checkpoints,
guardrails, web, browser, iOS simulator, Android and tests. Their tools reach
every agent — Codex as dynamic tools, Claude Code and DeepSeek Harness through
an MCP server offered with each conversation, and Grok Build through a generated
plugin directory. If your DSH composition still has a `dsh-mcp-client` entry
for HarnessDesk from an older setup, remove it. **Customize** in the sidebar,
on its **Plugins** tab, shows each one's state, what it contributes, what it was granted, and
its configuration.

Two are worth knowing about immediately:

- **Web** starts with an empty host allowlist and does nothing until you add a
  host. That friction is deliberate.
- **Checkpoints** records a recoverable snapshot before the agent first changes
  files, as a commit on no branch — nothing you can see changes, and `git restore
  --source <sha> -- .` puts it back.

To write your own, see [extending.md](extending.md).

## Packaging

```bash
pnpm dist
```

`.dmg` and `.zip` for both architectures (arm64 and x64), into
`packages/desktop/release`. `notarize` is off, so the result is signed but
Gatekeeper rejects it anywhere but the machine that built it — `pnpm --filter
@harnessdesk/desktop run dist:notarized` is the same build with Apple credentials
in the environment. That one goes further than electron-builder does: it also
notarizes and staples the disk images themselves and repairs `latest-mac.yml` to
match. electron-builder notarizes the `.app` and then builds a fresh DMG around
it, so until that pass runs the DMG carries no ticket of its own and a first
launch needs Apple to be reachable. For a local `.app` and nothing else, `pnpm
--filter @harnessdesk/desktop run pack` skips the disk images and the second
architecture.

Root `pnpm dist` rebuilds every Node package and the production UI before
packaging. `release/` is gitignored and `pnpm clean` does not touch it, so a
clean release removes that directory separately. The signed release procedure
— clean output, full verification, `dist:notarized`, stapling, checksums and
the Gatekeeper check — is [release.md](release.md).

`pnpm --filter @harnessdesk/desktop run smoke` then launches the built `.app`
against a throwaway home and fails if any catalogue row says the build "does
not carry" a bridge — the class of defect that only exists after packaging,
which no test and no dev launch can see.

## Your data: where it lives, moving it, removing it

HarnessDesk keeps its main local data in two folders:

- `~/.harnessdesk` — the host's own state: the conversation index and its daily
  snapshots, transcripts, work evidence, Teams, worktrees, downloaded agents,
  your HarnessDesk account file, the keys you pasted (`credentials.json`), a
  folder for each extra account you added (`accounts/`) and `logs/`. Setting
  `HARNESSDESK_HOME` moves it. Settings › Storage measures part of it.
- `~/Library/Application Support/HarnessDesk` — the window's own data: the
  browser pane's cache, cookies and sign-ins.

The agents keep their own sign-ins, settings and history in their own folders
(for example `~/.codex` or `~/.claude`). HarnessDesk reads them and never moves
or removes them.

**Moving to a new Mac.** On the old Mac, Settings › General › Backup ›
Export… writes one file. Install HarnessDesk on the new Mac, then choose
Restore… and pick that file. Restoring adds conversations, agents and work
evidence beside what is already there, but the preferences in the file replace
the ones on this Mac (theme, defaults, conversation folder and so on), so
restore onto a fresh install rather than one you have set up. Sign in again
afterwards: your HarnessDesk account and the agents' sign-ins are not in the
file. Neither is any key HarnessDesk stored for you — a custom endpoint or a
provider key — so enter each one again on the new Mac; the settings that use
them come back, the keys do not. Gateway accounts do not come back at all:
add each one again, then enter its key. Copying `~/.harnessdesk` across
instead does not carry your account either: its file is sealed with this
Mac's keychain, and the new Mac cannot open it.

An agent HarnessDesk downloaded for you comes back listed but cannot start,
because the backup holds its entry and not the program, which lives in
`acp-agents/` under your HarnessDesk home. Remove its restored entry and add
it again on the new Mac so HarnessDesk downloads a fresh copy; restoring the
entry alone does not reinstall it.

Install agents you installed yourself on the new Mac too. Their saved command,
arguments and environment values come back unchanged, including absolute paths
beneath the old home directory. Preserve those paths, or remove the restored
entry and add it again with the command and paths for the new Mac.

The backup does not carry files on disk: the worktrees in `worktrees/` under
your HarnessDesk home (`~/.harnessdesk` unless `HARNESSDESK_HOME` names
another) and the folders of conversations started without a project (`chats/`
in the same home, or the folder chosen under Settings › General ›
Conversation folders). Commit and push any work in them, or copy those
folders across yourself, before you retire the old Mac. Paths are restored
exactly as they were, so copy the folders to the same place on the new Mac;
if that place differs (another user name, say), choose the conversation
folder again under Settings › General, and expect conversations restored from
the backup to point at the old folders.

**Uninstalling.** Before quitting, note the location under Settings › General ›
Conversation folders and any locations you previously used. Quit HarnessDesk
and move it from Applications to the Trash. That removes the app and nothing
else. To remove everything it kept, also move these to the Trash:

- `~/.harnessdesk` (or your `HARNESSDESK_HOME`)
- `~/Library/Application Support/HarnessDesk`
- `~/Library/Caches/app.harnessdesk.desktop`,
  `~/Library/Caches/app.harnessdesk.desktop.ShipIt` and
  `~/Library/Caches/@harnessdeskdesktop-updater` (the updater's downloads)
- `~/Library/HTTPStorages/app.harnessdesk.desktop`
- `~/Library/Preferences/app.harnessdesk.desktop.plist`
- `~/.local/bin/harnessdesk` or `~/bin/harnessdesk` (whichever your shell's
  `PATH` had), if you chose Install command-line tool…

In Keychain Access, search the login keychain for **HarnessDesk Safe Storage**
and delete that item: it holds the key HarnessDesk sealed its stored credentials
with, and macOS does not remove it when you move the app to the Trash.

Inspect the configured Conversation folders location and any previous custom
locations too, even if they are outside your HarnessDesk home. Changing or
resetting that setting leaves the existing dated conversation folders in place.
Save any work you need before moving HarnessDesk-created child folders to the
Trash. Remove only those working folders you have inspected; a custom parent
can contain unrelated files and projects, so do not delete the whole parent.

Export a backup first if you might come back. Worktrees under `worktrees/` in
your HarnessDesk home can hold work that was never committed: look before you
remove them.

## Troubleshooting

**macOS keeps asking to install command line developer tools during agent
commands, although they are installed** — when Xcode is the selected developer
directory, its Git shim can run a first-launch check that an agent's sandbox
cannot complete. If `/Library/Developer/CommandLineTools` is installed, you can
opt in to using those tools for agent processes by starting HarnessDesk with
`HARNESSDESK_COMMAND_LINE_TOOLS=1` in its environment. From a source checkout:

```bash
HARNESSDESK_COMMAND_LINE_TOOLS=1 pnpm app
```

For the installed app, quit it first and start its executable from a terminal
with the same setting:

```bash
HARNESSDESK_COMMAND_LINE_TOOLS=1 /Applications/HarnessDesk.app/Contents/MacOS/HarnessDesk
```

The setting applies only on macOS, when Xcode is selected and the Command Line
Tools directory exists. It supplies `DEVELOPER_DIR` to native and ACP agent
processes, including their new accounts, and records the choice in the host
log. It does not change the system's selection or the host's own tools.
An explicit `DEVELOPER_DIR` in the app's environment or an ACP agent's `env`
entry wins, including an empty value.

**Trade-off:** Command Line Tools do not include Xcode's iOS build tools. For an
Xcode build, set `DEVELOPER_DIR` to your Xcode developer directory for that
command or agent. To undo the workaround for all agents, quit HarnessDesk,
remove `HARNESSDESK_COMMAND_LINE_TOOLS` from its launch environment, and restart
it. Leaving the setting off preserves your developer environment by default.
Agents can filter inherited variables; this workaround does not certify the
behavior of every agent's sandbox.

**"Codex is not installed on this machine"** (or older than 0.145.0) — the
binary was not found or is below the minimum supported version. The message
carries the fix (`brew install codex` or `npm i -g @openai/codex`). HarnessDesk
looks on `PATH` first, then Homebrew and the standard global locations, and
looks again once the `PATH` your login shell builds has arrived, so a Codex
your shell profile puts on `PATH` is found without a restart.

**"Codex was found at … but would not report its version"** — a copy is there
and running `codex --version` failed; the message says how (an exit code and
what it printed, or that it did not answer). The usual cause with an npm or
Homebrew-npm install is that `node`, which the `codex` script starts, is not on
the `PATH` HarnessDesk was started with. Run `codex --version` in a terminal to
see the same words. HarnessDesk keeps asking in the background for several
seconds after it opens, and again once the `PATH` your login shell builds has
arrived, so a machine that was busy or a `PATH` still arriving clears by
itself. It also looks each time you come back to its window, so a Codex you
repaired or installed in a terminal is found without a restart. Empty output is
retried too.
Nonempty output that is not a version, or a non-executable copy, is reported
without scheduled retries.

**"Usage limit reached"** — the agent is healthy and signed in, but a rolling
usage window is spent, so turns will fail until it resets. Past sessions stay
readable. A prepaid credit balance of zero is not this: plan users who never
bought credits run fine.

**"requires a newer version of Codex"** — the selected model is newer than the
installed CLI. Pick another model, or upgrade Codex (`brew upgrade codex` or
`npm i -g @openai/codex@latest`).

**"… did not answer the ACP handshake: The agent exited (code 1)"** — the
bridge has no entry point to run. `agents.json` spawns the ACP bridges by
absolute path into `packages/*/dist`, so a `pnpm clean` that was not followed by
`pnpm build:node` leaves Node with a missing module and an immediate exit 1.
The giveaway is which agents survive: Codex is a binary and DeepSeek Harness
builds in its own repository, so they come up while Claude Code and Grok Build both
fail together. `pnpm build:node` restores them.

**"the plugin tool bridge is missing"** — a warning, not a failure: agents run,
without HarnessDesk's tools. Same cause one step later. `packages/mcp-tools/dist`
was empty when the app was packaged, so the bundle has no
`app.asar.unpacked/node_modules/@harnessdesk/mcp-tools/dist/src/main.js`. Only a
rebuild *and* a repackage fix it — the bridges above live at repository paths
and recover from a rebuild alone, but this one is copied into the `.app`.

**Logs** — `~/.harnessdesk/logs/host.ndjson`, also reachable from
Help → Open Diagnostics Folder. At 10 MB it is set aside as `host.1.ndjson`,
and the one before that as `host.2.ndjson`; nothing older is kept.
