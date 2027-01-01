# Extending HarnessDesk

HarnessDesk has two distinct extension axes, kept apart by layering:

- **The extension plane** adds capabilities that **every** agent can use:
  tools, context providers, composer chips, slash commands, UI panels, and
  editor actions. Implemented as plugins on a Cordis kernel
  (`@harnessdesk/cordis-host`).
- **The agent plane** connects a coding agent backend — a CLI, a server, an
  ACP peer — into an `AgentRuntime` (`@harnessdesk/protocol`) so the rest of
  HarnessDesk can drive it.

They are orthogonal on purpose: a plugin registered once is usable across
every agent, and an agent added once can use every plugin.

Both planes and the host between them are drawn once, in
[architecture.md](architecture.md#the-two-planes). This page is the half of it
you write against.

## Writing a plugin

See the [Plugin UI guide](plugin-ui.md) for a numbered desktop map, screenshots and a working first panel.

A HarnessDesk plugin adds capabilities that **every** agent can use. It is a
manifest and an `apply` function, and it never imports Cordis, never touches
`fs` or `fetch` directly, and cannot widen its own reach at runtime.

### The shape

For an **installable plugin**, run `harnessdesk plugin new greeter`. In the
new `greeter` folder, `harnessdesk.plugin.json` holds the manifest and
permissions. Here is the `plugin` that `index.js` exports.

```js
export const plugin = {
  name: 'greeter',
  inject: ['tools'],
  apply(ctx) {
    ctx.tools.register({
      name: 'hello',
      description: 'Greets someone by name.',
      inputSchema: {
        type: 'object',
        properties: { name: { type: 'string', description: 'Who to greet.' } },
      },
      execute: (args) => `Hello, ${args?.name ?? 'world'}!`,
    })
  },
}
```

`inject` names the services the plugin needs. Cordis holds the plugin **pending**
until every one exists, and unloads it again if one disappears — so a plugin
never runs half-wired.

**Built-ins** in `packages/plugins` keep the manifest and plugin together
in TypeScript. This second example is for contributors to that package.

```ts
import type { HarnessContext, HarnessPlugin } from '@harnessdesk/cordis-host'

export const githubPlugin: HarnessPlugin = {
  manifest: {
    id: 'github',
    name: 'GitHub',
    description: 'Read issues and pull requests.',
    permissions: { network: { hosts: ['api.github.com'] } },
  },
  plugin: {
    name: 'github',
    inject: ['tools', 'http'],
    apply(ctx: HarnessContext) {
      ctx.tools.register({
        name: 'list_issues',
        description: 'List open issues on a repository.',
        inputSchema: {
          type: 'object',
          properties: { repo: { type: 'string' } },
          required: ['repo'],
        },
        execute: (args: { repo: string }) => ctx.http.json(`https://api.github.com/repos/${args.repo}/issues`),
      })
    },
  },
}
```

### What `ctx` offers

| Service | For |
| --- | --- |
| `ctx.tools` | Tools any agent can call |
| `ctx.hooks` | Observe or veto points in the agent's loop |
| `ctx.context` | Instructions and reference material folded into each turn |
| `ctx.commands` | Slash commands |
| `ctx.ui` | Panels, rows, and settings sections; `ctx.ui.blocks` writes a panel's blocks, and a panel can also be a card in the phone app |
| `ctx.app` | Proposed: the plugin's side of its own screen, to answer its page's calls and post it events. Name `"app"` in `proposedApi` to get it; see [A screen of its own](#a-screen-of-its-own) |
| `ctx.fs` | Within the current checkout, use `read(path)`, `write(path, text)`, `exists(path)` and `list(path)`. Call `list()` for the checkout root. Each entry has a `name` and a `directory` flag. The [`files` proposed API](#data-and-files) lets `write` take bytes and, with `write(path, content, { folders: true })`, create missing folders. It also lets a job reach its own folder. |
| `ctx.http` | For declared hosts, `fetch(url, init?)` returns the status, headers and text body. `json(url, init?)` parses the body as JSON. With the `secrets` proposed API, `fetch(url, { auth: { secret } })` has the host sign the request with a declared secret. For bytes see `ctx.binary`. |
| `ctx.binary` | A request whose body and answer are bytes: an image, a recording, an archive. A proposed API: name `binary` in `proposedApi`; it is held to the same `network` grant. See [bytes over the network](#bytes-over-the-network) |
| `ctx.shell` | `run(command, args?, options?)` runs a program without shell interpretation of its arguments. See [running programs](#running-programs). |
| `ctx.programs` | The same with variables of its own, in a job's own folder, and with its output as it comes. A proposed API: name `programs` in `proposedApi`; it is held to the same `shell` grant. See [running programs](#running-programs) |
| `ctx.pictures` | Save a PNG in the invoking conversation with a browser, simulator or Android grant. A browser or simulator grant permits comparison. Reporting requires the browser grant. |
| `ctx.servers` | Manage named development servers in the calling conversation’s checkout with the shell permission |
| `ctx.browser` | A real browser in the DevTools protocol — see [browser control](browser-control.md) |
| `ctx.editor` | The file the person is looking at — show it, mark it, edit it |
| `ctx.team` | The shared board and messages between conversations |
| `ctx.consent` | A [proposed API](#proposed-apis): ask the person before a step that waits for them, and spend the answer once — see [steps that wait for a person](#steps-that-wait-for-a-person) |
| `ctx.plugins` | A tool of another plugin, used with that plugin's own reach. A proposed API: name `plugins` in `proposedApi`; it also needs the tool named under `permissions.calls`. See [using another plugin's tools](#using-another-plugins-tools) |
| `ctx.agents` | One read-only question to another agent, answered once (`agents.invoke`); the host decides whether the calling conversation may ask, whom and how often |
| `ctx.forge` | Signing and transcript publication (`forge.publish`); host-executed push, PR, review, comment and review-thread writes (`forge.write`): “Push branches and open, update and merge pull requests through HarnessDesk, as you, recorded in the project's Git record.” |
| `ctx.ios` | The iOS Simulator, via `simctl` |
| `ctx.android` | Android devices and emulators, via `adb` |
| `ctx.jobs` | Long work in the background — a build, a render, an export — that outlives the turn which started it; see [jobs and artifacts](#jobs-and-artifacts). A [proposed API](#proposed-apis): name `jobs` in `proposedApi` |
| `ctx.artifacts` | The files that work makes, kept by the desk outside the checkout and handed to agents as `artifact:<id>` references. A proposed API: name `artifacts` in `proposedApi` |
| `ctx.store` | Small JSON values the plugin keeps for each project, between runs; see [data and files](#data-and-files). A proposed API: name `store` in `proposedApi`; it also needs `storage` |
| `ctx.files` | Reading a file's bytes, and making a folder. A proposed API: name `files` in `proposedApi` |
| `ctx.runRecord` | The project's run record, read-only: jobs, answers to steps, what was published and each turn's files — see [the run record](#the-run-record). A proposed API: name `runRecord` in `proposedApi`; it also needs `workspace.read` |
| `ctx.workspace` | The root the call runs in, and its git branch when that is the open project |
| `ctx.harness` | This plugin's identity and logging |

### Permissions and isolation

Anything the manifest does not declare is denied, and the check happens at the
point of use rather than at install time:

```ts
permissions: {
  workspace: { read: true, write: false },
  shell: false,      // or the programs it runs: { programs: ['ffmpeg'] }
  network: { hosts: ['api.example.com'] },   // '*.example.com' also works
  agents: { invoke: false },
  ui: { contribute: false },   // phone: true also shows panels as phone cards
  browser: false,
  ios: false,
  android: false,
  editor: false,
  team: false,
  forge: false,
  secrets: [{ name: 'deploy', label: 'Deploy token', kind: 'bearer' }],
  app: false,        // a screen of its own; see below
  appCommands: [],   // the commands that screen may ask you to run
  storage: false,    // data of its own, outside the project
  calls: [],         // tools of other plugins it may use: 'word-count/count_words'
}
```

`ctx.http.fetch` follows up to five redirects, and holds each one to the same
`network` grant before it is requested: a redirect to a host the plugin was not
granted is refused, not followed. A hop to another origin drops the request's
`Authorization` and `Cookie` headers.

A request a job makes ends when the job is stopped or returns, whether it is
still waiting for the answer or part of the way through it, and the call
rejects. One it makes after that is sent as usual, so a stopped job can still
cancel what it started elsewhere in the time it has to finish.

#### Bytes over the network

`ctx.http.fetch` reads its answer as text, which damages anything that is not.
`ctx.binary`, a [proposed API](#proposed-apis), sends and reads bytes:

```ts
const answer = await ctx.binary.fetch('https://api.example.com/v1/images', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ prompt: 'a lighthouse' }),   // or a Uint8Array
  auth: { secret: 'images' },                         // needs `secrets` too
  maxBytes: 20_000_000,
})
await job.artifacts.put({ name: 'lighthouse.png', bytes: answer.bytes })
```

The answer is `{ status, headers, bytes }`. Everything else is as it is for
`ctx.http.fetch`: the `network` grant at every hop, the time limit, signing and
a job's Stop. A body may be up to 64 MB each way. An answer longer than that, or
than the smaller `maxBytes` you name, is refused and its connection closed
rather than cut short, so what you get is always the whole of it.

#### Running programs

`shell: true` lets a plugin run any program on the computer. A plugin that
needs a few names them instead:

```json
{
  "id": "acme-render",
  "engines": { "harnessdesk": "^1.9" },
  "permissions": { "shell": { "programs": ["ffmpeg", "xcrun"], "env": ["QUALITY"] }, "storage": true },
  "proposedApi": ["programs", "jobs"]
}
```

The install review then says "Run ffmpeg and xcrun on this machine, and what
they start, setting QUALITY" instead of "Run programs on this machine". Every
other program is refused, for `ctx.shell.run` and `ctx.programs.run` alike.

- A program is a name, as in [`requires`](#what-a-plugin-needs-of-the-computer),
  never a path, and the desk looks it up on its own PATH. A file of that name
  inside the project is passed over, even where the PATH leads to it; when it is
  the only one, the answer says so. On Windows it is an `.exe` or a `.com`; a
  `.cmd` or `.bat` file needs `shell: true`.
- What a named program goes on to start is not checked, and the review says so.
  Many can be told to start another: `sh`, `node` and `make` by design, `git`
  through its settings. Naming one of those is close to `shell: true`.
- `env` names the variables `ctx.programs` may set. One that decides what code
  every program loads, such as `PATH`, `NODE_OPTIONS` or `LD_PRELOAD`, cannot
  be named. A plugin with `shell: true` may set any.
- A grant names up to 32 programs and 32 variables.
- A grant that does not read in full grants no program at all, and the plugin's
  page says what is wrong with it.
- `ctx.servers` runs a command line, so it needs `shell: true`.

`ctx.programs`, a [proposed API](#proposed-apis), runs a program the way long
work needs it. With the manifest above, a [job](#jobs-and-artifacts) keeps a
picture it made in its own folder:

```ts
async run(input, job) {
  const { exitCode, stderr } = await ctx.programs.run('ffmpeg', ['-i', input.source, 'poster.png'], {
    cwd: job.workDir,
    env: { QUALITY: 'high' },
    timeoutMs: 15 * 60_000,
    onOutput: (text) => job.log(text.trimEnd()),
  })
  if (exitCode !== 0) throw new Error(stderr)
  await job.artifacts.put({ name: 'poster.png', path: `${job.workDir}/poster.png` })
}
```

- `env` adds to the environment a `ctx.shell` program gets: up to 64
  variables and 32 KB in all.
- `cwd` is the running job's own folder or one in it, which needs `storage`, or
  a folder in the checkout, as it is for `ctx.shell.run`, which needs
  `workspace.read`. A program that names none runs in the open checkout, so it
  needs `workspace.read` as well.
- `onOutput(text, stream)` gets what the program writes while it runs, and
  `stream` is `stdout` or `stderr`. A piece is text, not a line: keep the end of
  one that stops half way. Each stream comes in order; the two are not timed
  against each other. A callback that throws, or whose promise is rejected
  while the program runs, is not called again, and `run` throws the same error
  once the program has ended.
- The answer and its limits are those of `ctx.shell.run`: `{ stdout, stderr,
  exitCode }`, 30 seconds unless `timeoutMs` says otherwise, and 16 MB from each
  stream. Every piece has been handed over before it comes.

#### Secrets

A plugin that talks to a service with a credential declares the secret, and
the person enters it on the plugin's page in Plugins. The value is stored
encrypted by the host, the way saved sign-ins are, and is never sent back to
the window, to an agent, or to the plugin.

Uninstalling asks first and names the stored secrets it deletes, counting
any an earlier version stored that this one no longer declares, with a
choice to keep them for a later install of the same plugin. An install of
that id names the kept secrets in its review, before it is agreed to,
because it will sign with them.

Using a secret is the `secrets` [proposed API](#proposed-apis): a signed
request and `ctx.secrets` are reached only by a plugin that names it in its
manifest, beside the declarations:

```json
{
  "id": "acme-deploy",
  "proposedApi": ["secrets"],
  "permissions": {
    "network": { "hosts": ["api.acme.dev"] },
    "secrets": [{ "name": "deploy", "label": "Deploy token", "kind": "bearer" }]
  }
}
```

A released build runs such a plugin only while **Allow proposed APIs** is on in
Customize › Plugins; a build run from source always does. For a plugin that
does not name it, `ctx.secrets` is absent and touching it throws `ctx.secrets
is a proposed API. Add "secrets" to proposedApi in harnessdesk.plugin.json to
use it.`, and `ctx.http.fetch` with `auth` is refused with the same sentence
before anything is read or sent. The declarations themselves,
`permissions.secrets`, are part of the versioned manifest.

```ts
secrets: [
  { name: 'asc', label: 'App Store Connect', kind: 'asc-jwt', hosts: ['api.appstoreconnect.apple.com'] },
  { name: 'play', label: 'Google Play', kind: 'google-service-account' },
  { name: 'ci', label: 'CI login', kind: 'basic', read: true },
  { name: 'deploy', label: 'Deploy token', kind: 'bearer' },
  { name: 'maps', label: 'Maps API key', kind: 'bearer', header: 'X-Api-Key' },
  { name: 'images', label: 'Images API key', kind: 'bearer', query: 'key' },
]
```

| `kind` | The person enters | The host sends |
| --- | --- | --- |
| `bearer` | a token or an API key | `Authorization: Bearer <token>`, or the value alone in the `header` or `query` the declaration names |
| `basic` | a username and password | `Authorization: Basic …` |
| `asc-jwt` | an issuer ID, key ID and `.p8` private key | a fresh ES256 JWT for each request, as App Store Connect expects |
| `google-service-account` | a service account's JSON key | an OAuth access token, exchanged at the account's token endpoint for the scopes the request names, and reused until a minute before it expires |

A service that takes an API key somewhere other than `Authorization` is still a
`bearer` secret. `header` names the header the key goes in, and `query` the
parameter it is added to the address as; a declaration names one of them, not
both, and the install sentence says which. Prefer `header` when the service
accepts either, because services often keep the addresses they were asked for in
their logs. Headers the request itself is built from, such as `Host`, `Cookie`
and `Content-Length`, cannot be named. These two fields need plugin API 1.8.

The plugin asks the host to sign a request; it never sees the value or the
header:

```ts
const answer = await ctx.http.fetch('https://api.appstoreconnect.apple.com/v1/apps', { auth: { secret: 'asc' } })
await ctx.http.fetch(url, { auth: { secret: 'play', scopes: ['https://www.googleapis.com/auth/androidpublisher'] } })
```

The check is made when the request is made: the secret must be declared, the
request's host must be in the `network` grant and, when the declaration pins
`hosts`, in those as well. A signed request goes over `https:`, or plain `http:`
only to `localhost`, `127.0.0.1` or `[::1]` for a dev server on the same
machine; anything else is refused before it is sent. Unlike an unsigned request, it does not
follow redirects: the plugin gets the redirect back. A header the plugin set where
the host puts the credential is replaced, a query parameter it set there is refused, and if the service echoes the credential (as it is, escaped as
JSON, an address or HTML does it, or in base64), the plugin sees `[secret]` in its
place. For that the host has to be able to read the answer: it chooses which
compression to accept itself, and refuses an answer in an encoding it cannot
undo. A signed request with a `Range` header is refused before it is sent: half
a credential does not read as one, so ask for the whole answer and take the part
you need. An echo changed in any other way, such as one inside a compressed file, is
not recognised, so what keeps a credential safe is the hosts it may be sent to.

`ctx.secrets.describe(name)` answers `{ set, owner, role }`: whether the person
has entered it, whether it is their own key or the Lead's, and the role the
key holds with the service (free text the person typed). It never carries the
value. `ctx.secrets.read(name)` returns the value itself, and only for a
secret declared with `read: true`, which the install sentence names on its own
line — prefer signing, and ask for this only when the service needs the value
in a form the host does not build.

The first form of the field, a list of names (`secrets: ['MY_API_KEY']`),
still loads; each name is read as a `bearer` secret labelled with its name.
An unknown `kind`, an invalid name or a name declared twice is refused when
the manifest is read.

`ctx.secrets` and `auth` may change while the proposal settles; the
[report](../packages/cordis-host/plugin-api.md) lists `ctx.secrets` under
**Proposed**.

Built-in plugins are held to their manifests exactly like third-party ones. That
is deliberate: a permission model only stays correct if the code you ship every
day runs through it.

An installed plugin runs in a process of its own, started for it alone, with a
short allowlist of environment variables rather than the host's. The host knows
which plugin is asking from the pipe a request arrives on, not from anything the
request says, and it holds each plugin to the manifest the person agreed to at
install: if the manifest on disk changes afterwards, the plugin does not start
until it is installed again. A plugin that crashes or hangs takes down only its
own process; the host restarts it with the config it had. Hooks from different
plugins run one at a time, in priority order, and a hook whose process cannot
answer denies. Where the runtime allows it, the process is also confined: it
cannot read outside its own directory, write any file, open a connection or
start a program on its own, so `ctx.fs`, `ctx.http`, `ctx.shell` and
`ctx.android` are the only way to reach them, and the host serves each call.
On macOS the operating system also holds a confined process to the same
answer, from outside it. Code that uses the capabilities sees no difference;
the one call it adds a refusal to is `process.kill(pid, 0)` on another
process, which fails there with `EPERM`. A plugin package may not contain a symbolic
link that leads outside it, and an installed plugin with one does not start.

An installed plugin's process is held to 1 GB of memory, and its runtime's
heap limit is set to the same figure, so a plugin that holds large files in
memory should stream them instead. Its process also answers a question from
the host every few seconds, from its own event loop, which your code never
sees. Work you were asked to do — a call, a job, however long — is never
counted against you, but code that blocks the loop for half a minute while
nothing is asked of it gets its process stopped and started again. Either
stop is shown on the plugin's page, and any call or job in flight fails with
the reason. A computation that takes long belongs in a job that yields, not a
loop at the top level of your module or in a timer.
[Plugin isolation](plugin-isolation.md) is the full design, including what
confinement does not cover.

During a tool call or context resolution, the host admits the calling
conversation to a checkout and supplies it through the invocation scope; tool
arguments cannot replace it. `ctx.shell.run` runs there by default, and an
explicit `cwd` is resolved against that root and must remain inside it, with
the same manifest grants and symlink checks.

That checkout is the conversation's own, whatever the window shows: the project
its folder is in, as the person opened it, or its worktree. A conversation whose
folder is in no opened project has none. Its calls run all the same, so a tool
that needs no folder works there. Whatever asks for the folder throws an error
whose message says why there is none and what to do about it: `ctx.workspace.root`
and `ctx.harness.workspaceRoot`, a read or write through `ctx.fs` or `ctx.editor`,
`ctx.shell.run`, `ctx.forge`, `ctx.servers`, `ctx.store`, `ctx.runRecord` and an
artifact put from a path. Let it through, and the agent and the person read that
sentence. A hook that throws it stops the call it is about, as any failed
`preToolUse` hook does. When the checkout is the folder that is open in the window —
a repository, a subfolder of one, a linked worktree or a folder reached through
a link — `ctx.fs`, `ctx.editor`, `ctx.workspace` and `ctx.harness.workspaceRoot`
work in the open workspace as it was opened, with its branch. Context providers
and chips follow the same rule, and so does a Seat started in that checkout.
When it is another checkout, including a main checkout while a linked worktree
is open, an isolated lane or another clone, they follow the call there: `ctx.fs`
resolves relative paths against it and refuses a path outside it, `ctx.editor`
shows and marks files there, `ctx.workspace.root` and
`ctx.harness.workspaceRoot` name it, and `ctx.workspace.branch` is `null`,
because the branch is a fact the host knows only about the folder it opened. A
hook works where the call it is about does, and a slash command given in a
conversation works in that conversation's checkout. What any of them leaves
running after its answer, in a timer for instance, stays there. Without a checkout in the
invocation scope, as for a call or a command that belongs to no conversation, the
open workspace remains the default and boundary.

The host admits managed lanes and the particular linked checkout the person
opened, using the project identity captured at open. A new Seat whose requested
checkout is not admitted is refused before its agent starts.

**Installed plugins run in the plugin host process** — a supervised child that
holds no window, no wire server, and no credential. A plugin that calls
`process.exit` takes down only that process; a plugin that spins is killed from
the healthy side; hooks in a dead plugin host fail closed. The permission gate
is still enforced at every call. Built-ins run in-process because they ship with
HarnessDesk and are reviewed with it — a plugin is still code from its author,
so install ones you would be willing to run.

### Automatic cleanup

Every registration is bound to the calling plugin's Cordis fiber. When the
plugin unloads, its tools, hooks, context providers, and commands withdraw
themselves:

```ts
apply(ctx) {
  ctx.tools.register({ /* … */ })   // no teardown code needed
}
```

A timer or external event listener registered outside `ctx.effect` outlives
its plugin instance unless you clean it up yourself.
If you need cleanup of your own — a timer, a watcher — use `ctx.effect`:

```ts
apply(ctx) {
  ctx.effect(() => {
    const timer = setInterval(poll, 60_000)
    return () => clearInterval(timer)
  }, 'poll')
}
```

### Scope

A contribution can be narrowed to where it applies, so a tool need not be global:

```ts
ctx.tools.register({
  name: 'deploy',
  scope: { kind: 'workspace', root: '/Users/me/prod-service' },
  // …
})
```

Valid scopes are `global` · `workspace` · `agent` · `session` · `turn`.

Workspace scope roots are captured as canonical paths at registration. Listing
and invocation use the same canonical identity, so opening a folder through an
alias does not change which tools or context apply. Scope matching grants no
shell authority: execution still uses only the root admitted by the host.

Scope decides where a contribution is **offered**, not only where it may run.
The composer's **Add context** list, the slash palette, a contributed panel and
a contributed row each ask whether a contribution applies to the conversation in
front of you, and the host refuses a call from outside its scope — so a tool
narrowed to one repository is not offered in another, and a chip narrowed to one
conversation is not offered, or resolved, in another.

`turn` is the exception, and deliberately: it narrows a hook or a tool *inside* a
running turn, and nothing in the window offers a turn-scoped contribution,
because the two calls the window can make on one (`command/run`,
`context/resolve`) name a conversation and never a turn.

## Contributing capabilities

### Tools

Tools registered with `ctx.tools.register` are offered where their contribution
scope applies. Pass a name, description, JSON Schema for inputs, optional
approval requirement, and an execute function:

```ts
ctx.tools.register({
  name: 'deploy',
  description: 'Deploy the service to an environment.',
  inputSchema: {
    type: 'object',
    properties: { environment: { type: 'string', enum: ['staging', 'production'] } },
    required: ['environment'],
  },
  requiresApproval: true,
  execute: async (args, scope) => { /* … */ },
})
```

`requiresApproval: true` makes the host ask the person before every call, in
the conversation that made it, with a sentence of its own ("Run deploy"). A
step with a name, a sentence and a per-project setting is a declared action:
see [steps that wait for a person](#steps-that-wait-for-a-person).

A plugin can also say what its tools are for, once for all of them, with
`toolsDescription` in its manifest. `description` is for the person choosing
plugins; `toolsDescription` is for the model choosing tools. Codex shows it as
the namespace description, and the MCP bridge adds it to the server's
instructions, naming the tools it covers. Without one, an agent is told whose
tools they are. The built-in browser's says it is the conversation's browser,
for any task on a web page ([browser-control.md](browser-control.md#one-browser-the-agents-own-are-turned-off)).

A plugin registers a tool once. Getting it to an agent is the projection
layer's job, and each agent has its own dialect:

How one registered tool reaches both kinds of agent — the projection for
Codex, the socket for everyone else — is drawn in
[architecture.md](architecture.md#the-extension-plane).

The gateway's auth is filesystem permissions: a 0600 socket in a 0700
directory the user owns. That is what lets an out-of-process projection serve
tools without the wire token or the window's transport. The MCP bridge uses
its live conversation for both the list and each call. A present caller token
gets tools only after its conversation attaches. Closing the conversation or
replacing its bridge revokes that token. Legacy tokenless bridges keep the
global catalog.

Within one bridge, an advertised tool name stays bound to its provider.
If that tool is withdrawn, a call to the old name fails. A different provider
with the same tool name receives a distinct alias.

**Identity is by name, never by position.** A live Codex run proved positional
contribution ids are a trap: the in-process kernel and the supervised child
both number contributions `c1, c2, …`, and any plugin reload reissues them.
So the child's ids are namespaced (`child:c2`) at the supervisor merge, and
every cross-boundary dispatch resolves `namespace/name` against the registry
*as it is now*.

**Engines belong to the host, not to plugins.** Chrome-over-CDP, simctl
and adb are engines a plugin *uses* through `ctx`, each behind its own
manifest permission with its own install-time sentence ("Control the iOS
Simulator on this machine"). They share one discipline in
`packages/cordis-host/src/device-exec.ts`: `execFile` only, mandatory timeouts,
PNG-to-data-URL screenshots — a hung device must never hang a turn, and every
screenshot rides the already-proven image-result pipeline.

The iOS capability's `diagnose()` (`ios_diagnose`) checks the selected Xcode,
license, first-launch components, iOS SDK and simulator runtimes with read-only,
bounded probes. It respects `DEVELOPER_DIR` and never switches Xcode, accepts a license or installs
components. A failed service query stays a service failure, rather than being
reported as a missing runtime.

Device operations take an optional UUID `udid` from `ios_devices`. Booting
requires an exact identifier from that inventory. An unnamed device operation
uses a reservation for the calling conversation. Each tool keeps
its chosen device for the action and the screenshot that follows.
`boot(udid, { openWindow: false })` boots without opening the Simulator window;
the default still opens it. `screenshot(udid?)` remains a PNG data URL, while
`frame(udid?)` returns `{ udid, frameId, width, height, mimeType, url }`. Dimensions
are the original PNG's pixels in its captured orientation, with the origin at
the top left. `frameId` is an opaque capture identity bound to that device,
boot generation and image geometry. Screenshot tools put those facts beside
the image. `rotation` records the measured interface rotation in clockwise quarter
turns when the runtime reports it. Input refuses unknown or changed geometry.

`interact(action, udid?)` serializes a complete action and its resulting frame on
one host-owned engine. `tap()` remains a compatibility wrapper. The simulator
plugin uses `interact()` for tap, long press, swipe, timed drag, pinch, clockwise
rotation gestures, text, keys and hardware buttons. Coordinates, distances and
radii are original screenshot pixels; optional `frameId` rejects a changed boot
or display geometry. Captures by other callers do not invalidate it.
Durations are 1–10000ms; drag paths contain 2–600 points, start at zero and have
strictly increasing times. Key counts are 1–100. All input tools require edit.

For unnamed operations and size comparisons the host checks the live
inventory against its persistent list of simulator IDs created by HarnessDesk.
It reuses this conversation’s matching reservation, then an unreserved
matching device, booting it if needed. Otherwise it creates a device.
The default supplies a creation template only. Explicitly naming another
device never adds it to this list. Transferring a reservation requires
the person's approval. Only Settings can remove an idle managed simulator. The parent binds installed
calls to their invocation's conversation. The built-in simulator plugin also
has host-only `appLog`, `crashReports`, `build` and `reserveSize` operations.
These accept no commands, diagnostic directories or checkout overrides.

`ctx.android.frame(serial?)` returns the PNG URL, dimensions and a geometry
identifier. `ctx.android.interact(action, serial?)` uses the same swipe,
timed drag, long press, pinch and device rotation shapes as simulator input.
`openUrl`, `terminate`, `getAppearance`, `setAppearance`, `getFontScale` and
`setFontScale` also accept a trailing serial. See the
[phone tools](agent-capabilities.md#phone-tools) for arguments and limits.

`ios_tap_sequence` accepts 2–12 points on one stable layout and the frame ID
they came from. Taps use one native connection and return one PNG after the
sequence. The requested interval from release to the next tap is 100–500 ms,
with a 160 ms default. Orientation is checked between taps and can extend that
interval if Xcode responds slowly. The host validates every point up front.
Native dispatch stops on cancellation or a rotation change. Inspect the resulting screen
after a failure before retrying because the earlier taps may have landed.

The repository-built `hd-ios-control` helper uses versioned NDJSON and Xcode 27's
DTUHID service with a liveness round trip. Native input does not move the macOS pointer or
use a window. Xcode selection is read, never changed. With an Xcode whose simulator frameworks
are Apple silicon only, the Intel build's simulator input is unavailable and the
app stays usable. If DTUHID is unavailable
or no helper was built, taps alone retain the previous `cliclick` window path:
it moves the pointer, requires Simulator's window and refuses multiple booted
devices. Other input tools remain unavailable there. Installed plugins forward typed requests over extension protocol
16; the parent verifies its invocation ID and the plugin's consented grant before
calling the same engine. Plugins cannot choose a native executable, symbol or
service name.

Installed plugins may call `ctx.ios` only during a live tool, command, hook or
context invocation. Calls from `apply()` or a timer outside that invocation are
refused; the parent checks the invocation lifetime and the grant it recorded when
the person installed the plugin. Each installed plugin runs in a process of its
own, so a grant is the plugin's alone: another plugin installed beside it never
widens or blocks it, and a manifest rewritten after installation grants nothing.

Text requires an observed US QWERTY guest keyboard and supports letters, digits, spaces and newlines through
HID and reports `hid-us-layout`; other characters are refused. It does not use
the host clipboard. Software-keyboard visibility, device rotation and deterministic
locking return explicit refusals because their native state changes are not yet
verified. `side` requests the physical side button and may lock or wake the device.

`getAppearance(udid?)` and `setAppearance('light' | 'dark', udid?)` use
`simctl ui` and read back after setting; `unsupported` and `unknown` stay
visible instead of claiming the requested appearance was applied. Their tools
are `ios_get_appearance` and `ios_set_appearance`. The setter tool returns
`{ requested, observed, applied }`; `applied` is true only when the read-back
state matches the request. Diagnosis and appearance reads have the read ceiling; appearance writes have edit. All these methods
require only the existing `ios: true` manifest permission.

### Steps that wait for a person

Some steps should not happen because an agent asked for them: archiving a
build, uploading it for testing, submitting it for review, releasing it to
everyone, publishing a post. A plugin declares those steps as **actions** in
its manifest, and the host — not the prompt, not the plugin — decides whether
each one goes ahead.

```json
{
  "id": "shipper",
  "name": "Shipper",
  "actions": [
    { "id": "upload-testing", "sentence": "Upload {build} of {app} to testing", "undoable": true, "audience": "private", "fromNowOn": true },
    { "id": "release", "sentence": "Release {build} of {app} to everyone", "undoable": false, "default": "ask" }
  ]
}
```

| Field | Meaning |
| --- | --- |
| `id` | Starts with a lower-case letter; then letters, digits, dashes and dots, up to 64 characters; unique in the plugin |
| `sentence` | What the person reads. `{name}` is filled from the call's argument of that name |
| `undoable` | Whether the step can be taken back. Required |
| `audience` | `private` (only the people working on it see the result) or `public`, the default |
| `default` | The mode until the person sets one: `off`, `observe`, `ask` (the default) or `act` |
| `fromNowOn` | Whether the person may answer "From now on". Absent is no |

A manifest whose `actions` are malformed declares none — the plugin still
loads, its review says the list cannot be read, and the problem is logged.
Nothing falls back to a looser default.

A tool names the action it performs, and the host decides before the plugin's
code runs:

```ts
ctx.tools.register({
  name: 'upload',
  description: 'Upload a build for testing.',
  inputSchema: { type: 'object', properties: { build: { type: 'string' }, app: { type: 'string' } } },
  action: 'upload-testing',
  execute: async (args, scope, consent) => {
    if (consent?.mode === 'observe') return `Would upload ${args.build}`
    // consent.mode is 'act': the person, or the project's policy, said yes.
  },
})
```

**Modes.** Each project has a table of every action its installed plugins
declare, in Settings › Lead › Plugin steps, one row per action:

| Mode | What happens |
| --- | --- |
| Off | Refused without asking; the agent is told the project's policy has it off |
| Observe | A dry run: the tool runs with `consent.mode === 'observe'`, and the agent is told it was sent to the plugin as a dry run. Offered only for a step that can be undone: a dry run is the plugin's to honour, so a step that cannot be undone is never set to Observe, declares it as a default in vain (it starts at Ask), and is asked about if a table holds Observe for it anyway |
| Ask | The person is asked, on this computer and on a paired phone, and the step waits for the answer |
| Act | Goes ahead without asking, and is recorded |

Until the person sets a row, the plugin's `default` holds. The Lead can
propose a mode for a row; the row shows the proposal, and only the person's
Apply changes it.

A project is the main checkout of the conversation's repository, so every
worktree of it shares one table; a folder outside git is its own project,
spelled as the disk spells it. A conversation whose project the host cannot
name is asked about every step: no row and no default applies there, and the
card says why.

An Act row — set by the person, or by From now on — belongs to the plugin as
it was when it was given: where it was installed from, the action exactly as
it was declared, the tools that claim it, and the plugin's version — for a
plugin installed from npm, also the version npm installed and the package's
integrity. Change any of those and the plugin is asked again until the person
chooses the row anew. A plugin loaded from a local folder is known by that
folder's path as it was given and its manifest's `version`: editing its code,
or leading a link at that path to another folder, keeps its choices until that
version changes, so bump it when a change should be asked about again.

**What the person sees.** An Ask is a card in the conversation that made the
call, and in the desk's list of what needs the person. It is titled "Approve
this step?" and leads with the plugin's sentence, each value filled in from the
call set apart from the plugin's own words; then every argument the call
carries, in the order the sentence and the tool's input schema name them, with
nested values as compact JSON and anything past twelve shown under "+N more";
whether the step can be undone; and when an unanswered card becomes a no. A
value too long for one line, or carrying a line break or a character that
would not show, is cut short there with a control that opens every character
of it, each invisible one written out as its escape. Its answers are Allow once, Refuse and — only where the action allows it —
From now on, which sets the project's row to Act. A phone shows the same card,
without From now on; a step with a value it would have to cut is left to the
desk. A step whose values come to more than 64 KB as JSON is refused without
asking, since the person could not read all of it.

**From now on.** A lasting yes is offered only when the action says
`"fromNowOn": true` and the step is either undoable or private. A public step
that cannot be undone — a release to everyone, a public post — is asked about
every time, whatever its manifest says, and its row offers no Act.

**Deadlines.** A step waits until the deadline it names, or 24 hours. An
unanswered card is a no at its deadline, and the agent is told it was not
answered in time. A deadline further away than 14 days is held to 14 days.

**A card lives as long as its call.** When the call that asked is gone — the
agent cancelled it, it timed out, or its turn ended or was interrupted — the
card is withdrawn and the record says so; an answer after that runs nothing.
A call made outside any turn lives until its own caller cancels it, times out
or goes away, and for no longer than the bridge would wait for it. The same
step asked again in the same conversation, with exactly the same values,
takes over the card already showing instead of adding a second one, and the
earlier call is told the newer one is waiting.

A step's tool runs on the bridge's usual clock; it stands still only while
that call's card is open, so a tool of the same plugin that hangs times out as
any other does.

**Asking in the middle of work.** A tool that reaches a step partway through
asks with `ctx.consent`. It is a [proposed API](#proposed-apis): the manifest
names it, beside the actions it asks about, and the plugin does not list it
in `inject`, because it is on `ctx` from the start.

```json
{ "id": "shipper", "proposedApi": ["consent"], "actions": [{ "id": "release", "sentence": "Release {build} of {app} to everyone", "undoable": false }] }
```

```ts
const step = { action: 'release', details: { build: args.build, app: args.app } }
const said = await ctx.consent.request({ ...step, deadline: Date.now() + 2 * 60 * 60 * 1000 })
if (said.answer === 'observe') return 'Would release'
if (said.answer !== 'yes' || !said.token || !(await ctx.consent.use(said.token, step))) return `Not released: ${said.reason}`
// release
```

`request` answers `yes`, `observe` or `no`, with the mode that decided and,
for a no, the reason. `details` are strings, numbers and booleans; a request
with anything else, or naming an undeclared action longer than 80 characters,
is a no. A yes carries a token the host issued for that one step of that
plugin, in the call that asked. `use(token, step)` spends it, once, naming the
step it is spent on: it answers false for a token spent already, expired,
issued to another plugin, or for another action, other details, another
conversation or another call than the one that asked, or not issued by the
host. The spend is written to the record before `use` answers true; if the
host cannot write it, `use` throws, the step must not go ahead, and the token
stays unspent for a retry in the same call. `ctx.consent` answers only during
a tool call, in that call's conversation, while that call is live; anywhere
else it is a no. Once the plugin stops, the `ctx.consent` it was given answers
no to everything. A released build runs a plugin that names `consent` only
while **Allow proposed APIs** is on; a build run from source always does.

**The record.** Every answer — the person's, the policy's, a deadline's, a
withdrawn card's — and every spent token is written to the desk's record with
who answered, when, the mode, the action and its details. The conversation
shows the outcome in the tool's result.

**A table that cannot be read.** If a project table's file is damaged, every
row is asked about until the person chooses it again. Choosing a row keeps the
damaged file beside a new one; a Lead's proposal is refused meanwhile, so it
never puts the person's rows aside.

### Using another plugin's tools

A plugin can use a tool that another plugin offers, instead of asking for the
access that tool needs or keeping a copy of its code. Both plugins say so in
their manifests. The one that has the tool lists it under `offers`:

```json
{ "id": "word-count", "permissions": { "workspace": { "read": true } }, "offers": ["count_words"] }
```

The one that uses it names the plugin and the tool under `permissions.calls`,
and names the `plugins` [proposed API](#proposed-apis):

```json
{ "id": "acme-release", "permissions": { "calls": ["word-count/count_words"] }, "proposedApi": ["plugins"] }
```

```ts
const { on } = await ctx.plugins.status('word-count')     // { installed, on }
const answer = await ctx.plugins.call('word-count', 'count_words', { path: 'README.md' })
if (answer.ok) use(answer.content)                        // else answer.error says why not
```

A call never throws: a refusal, a failure and a plugin that is not there all
come back as `{ ok: false, error }`, so write the tool to do without. Only tools
can be called, up to 32 of them by name, and a plugin can offer up to 64. A tool
nobody lists under `offers` stays the agents' alone. One tool call has at most 4
calls to other plugins open at a time and makes at most 100. Every call the desk
is asked for counts, one it refuses too. A call to a tool the manifest does not
name, or with arguments that are not JSON or are too large, is refused before the
desk is asked.

**Who agrees.** The author of the called plugin does, with `offers`. The person
does, when they install the calling plugin: its review has a line for each tool
with what that tool's plugin can reach, such as "Use count_words from Word count,
which can read files in the open project". If the called plugin is installed
later, its own review says who will use it. And the person is asked again at
[each step that waits](#steps-that-wait-for-a-person), every time: the card says
"Asked by Release, through Word count", it has no "From now on", and a project
set to **Act** for that step still asks, because that answer was given for the
other plugin. **Off** and **Observe** hold as they are. Wherever two plugins are
named, one whose name does not read as its id is shown with the id.

The same goes for every question the called tool leads to: using a site, a
sign-in, a download, developer access, an app on this computer, handing the
browser over, a push, or a merge that no Flow guards. Each names both plugins and
is asked even when the agent was allowed the same thing for the turn, for the
conversation or for good. A yes is for that one call, or for the one file a
download's question names, and there is no lasting answer to choose. A no given
earlier holds for as long as it holds for the agent, whether it was said to the
agent or to another call like this one, and it also ends what a call was allowed
before it. A question still open when the call ends is withdrawn with it, and a
browser that was handed over comes back. A hook that runs before the called tool
is part of the call. One that runs after it is asked about under both names too,
on its own.

**What the called tool can reach** is what its own plugin was granted, and none
of it passes to the caller. It runs in the caller's conversation and project,
which a caller cannot choose, and goes the way an agent's call goes: the
conversation's ceiling, the project's pins, every hook, Stop and the tool's own
time limit. The calling tool's time limit waits while the called one runs, and
not for a call that is refused. The call ends when the calling tool answers,
fails, runs out of time or is stopped, whether or not that tool waited for it.
From then on the desk does nothing more for the called tool on its behalf: no
browser, computer, simulator, publishing or step. What it had already done stays
done.

**What each side sees.** The caller sees the answer, up to 1 MB, and for a plugin
it names, whether that is installed and on. The called tool sees its arguments,
the conversation and project as for any call, and which plugin called it:
`ctx.plugins.caller()` answers `{ plugin: 'acme-release' }` there, and null for an
agent's call. A called plugin that wants to know names `plugins` in `proposedApi`
too. The desk's record keeps who called what and how it ended (`answered`,
`failed`, `refused` or `stopped`), and not the arguments or the answer.

**What is refused:**
- A call outside one of the plugin's own tool calls. A job, a command, a hook, a
  panel, its own page and work a tool left running have no conversation to call
  for. Have a tool make the call and hand the answer on. The refusal is in the
  plugin's own log, not in the desk's record.
- A third plugin. A tool that runs for another plugin cannot call one itself.
- A copy of the called plugin the person was not shown. The yes is for the plugin
  from where it came from then, a folder by its real path, with the manifest it
  had then. Installing or updating the called plugin shows who uses it, and
  agreeing to that review is a yes for the new copy too; when it asks for more, or
  a step of it no longer waits, the review says so. A copy from elsewhere with the same id is refused,
  and so is an earlier one a rollback brings back, unless it was agreed to for
  this caller. Installing the caller again shows the copy that is here now and asks
  about that. A built-in plugin has no copy to compare: it changes with the app.
- An install whose review is out of date. If another plugin the review is about
  changed after it was shown, nothing is installed and it has to be read again.
- A plugin that is off, missing or not running, and a tool it does not offer.

A built-in plugin is held to the same rules, and calls only other built-ins.

### Context and composer chips

*The textarea carries intent. Chips carry context and capability.*

Context provides instructions or reference material to a turn without spending
a tool call to find out. Registered via `ctx.context.register`, context comes in
two forms: **automatic context** folded into every turn, and on-demand
**composer chips** attached above the composer textarea.

#### Automatic turn context

When registered without a `chip` property, context is folded into every turn:

```ts
ctx.context.register({
  label: 'Repo conventions',
  resolve: () => 'This project uses tabs and Conventional Commits.',
})
```

Return an empty string to contribute nothing. The renderer shows every injection
as a labelled row the user can expand, so nothing reaches the model invisibly.
Automatic context has a 5 s timeout.

#### Composer chips

A chip is something attached to the next message: a token above the textarea,
removable, with its weight visible, that **resolves at send** into the
`UserContent` the target agent understands. The same chip works on every agent
— the adapters already normalise `UserContent` (`mention`, `image`, `skill`,
`text`) into each vendor's native form (a native file mention on Codex, a
resource block over ACP) — so what varies by agent is fidelity, never whether
the chip works.

The optional `chip.icon` picks a semantic mark in the composer's Add menu:
`image`, `diff`, `issue`, `check`, `terminal`, or `team`. Omit it to use the
form's default mark (`instructions` or generic reference material).

Why chips rather than pasting text:

- **Agent neutrality.** No vendor can read another's thread, tool calls or
  skill format. Text is the lingua franca; a chip is a promise to produce the
  right text (or image) for whichever agent is reading.
- **Cost before spend.** A chip says what it will cost — "summary", "full
  transcript", "3 files" — before the tokens go out.
- **Reversibility.** Remove it before sending. Nothing pasted to undo.

#### The chip kinds

| Chip | Source | Resolves to | Agents |
| --- | --- | --- | --- |
| File `@` | workspace files | `mention` — native on Codex, resource over ACP | all |
| Image | paste, drop, attach, a plugin screenshot — tiles, not chips | `image` (data URL + display name) | all that declare `imageInput`; the composer refuses the rest |
| Skill `$` | the runtime's skills | `skill` — native on Codex; `$name` text over ACP | where declared |
| Conversation | another session of the same agent | context text (summary) | all |
| Hand-off | another agent's conversation | the hand-off packet: goal, state, files changed, open plan, commit | all |
| **Context** | a plugin's context provider | the provider's text (and optional image), as a `<context>` block | all |
| **Note** | a pane or action (e.g. page annotations) | the composed block, as a `<context>` block | all |

Not chips: model, reasoning effort and permissions (they are controls — they
shape *how* the message is read, not what it says); worktrees and the
working folder (session options). Skills are already chips here; context chips
make external resources and plugin data pickable.

#### Context chips: the extension point

A chip is a context contribution made *pickable*:

```ts
ctx.context.register({
  label: 'Uncommitted changes',
  form: 'resource',
  chip: { description: 'The working tree diff, for review or a commit message.' },
  resolve: () => git(['diff', '--no-color']),
})

ctx.context.register({
  label: 'GitHub issue or PR',
  form: 'resource',
  chip: {
    description: 'Title, body and discussion, through gh.',
    prompt: 'Issue or PR URL, or #123',
    match: String.raw`https?://github\.com/[^/\s]+/[^/\s]+/(?:issues|pull)/\d+`,
  },
  resolve: (_scope, ref) => gh(ref),
})
```

- `chip` present → the provider appears under **+ → Add context**, and is
  resolved only when the user attached it. Without `chip`, a provider keeps
  its automatic, every-turn behaviour. A chip provider is never auto-injected:
  on-demand context that also rode every turn would make every turn pay for it.
- `prompt` means the provider needs a reference; the composer asks for it
  inline. `match` is a regular expression over pasted text: a pasted GitHub
  URL becomes a chip instead of a line of text, the way Codex treats one.
- A chip provider can also register `suggest(scope, query)`. The host
  advertises this with `chip.suggests` and dispatches `context/suggest { id,
  query, runtime?, sessionId?, workspaceRoot? }` under the provider’s existing
  permissions. A draft supplies the project it shows. The host verifies that
  project against its open workspaces or uses the addressed conversation’s own
  admitted checkout. A blank query asks for the initial list. Return
  rows with `ref` and `title`, plus optional `detail` and `state` text. The
  host returns at most 30 distinct references, discards references longer
  than 1,024 characters, and caps titles at 300, details at 200 and states
  at 40. Queries are capped at 300 characters. The reference is passed to
  `resolve` only on Send. Return an empty list when there are no matches and
  throw a short reason when the list cannot be read.
- **Nothing to add is not a failure.** A provider with nothing for *this*
  conversation — `Last test run` in a draft that has run nothing — resolves to
  an empty string. The composer leaves the chip off the message and names what
  it left off. Throwing is for a provider that should have answered and could
  not: that stops the send, because a message silently missing what its chip
  promised misleads the agent.
- Context providers and chips follow the [same workspace rules as tool
  calls](#permissions-and-isolation). Shell working directories use the
  host-admitted checkout. A caller's `workspaceRoot` cannot replace that
  admission; concurrent resolutions keep separate roots, and without an
  admitted checkout, resolution uses the open workspace.
- Resolution receives `(scope, ref)` and can return a plain `string` or `{
  text?, image? }` (e.g. for a screenshot). It resolves over the wire as
  `context/resolve { id, ref?, runtime?, sessionId?, workspaceRoot? }` → `{ label,
  text, image? }`, under the plugin's own permissions. Pass `runtime` and
  `sessionId` for a conversation's chip so providers resolve that conversation's
  state. Whereas automatic context times out after 5 s, chip resolution is
  allowed up to 30 s to accommodate
  network calls and screenshot generation.
- The result lands in the message as `<context source="label">…</context>`,
  the same envelope every other injected context uses, so the transcript
  shows it as a collapsed "Context added" row rather than a wall of text.

Because a provider's primary payload is plain text, every agent reads it the same
way. A provider that returns an image (the screenshot chip) resolves to an `image`
part beside its text on agents that accept images; on the rest, the text
goes alone with the omission named — never a message silently missing what
its chip promised.

#### First providers

| Provider | Plugin | Ref | Why |
| --- | --- | --- | --- |
| GitHub issue or PR | git | URL or `#123` | "Do this issue" and "review this PR" are the two most common ways a task starts. Uses the user's own `gh` login; HarnessDesk holds no token. |
| Uncommitted changes | git | — | "Write the commit message", "review what I did", "why does this fail". |
| Team board | team | — | The shared board: open intents, active claims, and dependencies. Briefs a conversation without billing every turn for the board's existence. |
| Last terminal output | the host itself | — | The error is right there; pasting it is the chore. Terminals never became a plugin, so the host contributes this one directly. |
| Current page screenshot | browser | — | "Why does it look like this." Resolves to an image, with a text fallback where the agent cannot look. |
| Page annotations | the pane itself | — | "This element, this region, this scribble." Marks made in the browser pane, with the page's own picture of them — see [browser-control.md](browser-control.md#annotating-pointing-at-the-thing-you-mean). Not a *provider*: there is nothing to resolve, because the pane composed the block already. It arrives as a **note chip**, which is the same chip with its content in hand. |
| Last test run | tests | — | Failures in, fix out. Carries the recorded verdict; it never re-runs the suite at send. |

#### Note chips: context already resolved

A provider's chip is a promise: the text is fetched when the message is sent,
with the workspace and the agent it is going to. Some context has no such
promise to make — the marks made on a page exist the moment they are made, and
the pane that composed them is the only thing that could. Those arrive as a
**note chip**: same row, same envelope on send, content already in hand.

Two things follow:

1. A note chip is what a queued message hands back when it is edited — the
   blocks it carried come off the message as chips holding exactly what was
   queued, rather than being dropped with an apology, because a provider
   cannot resolve a second time for a message that was composed once.
2. No composed context is ever written into the text box: the box is the
   person's, and an envelope typed into it is neither theirs to edit nor
   readable as anything they said.

Nothing travels in a vendor's format. A chip resolves to `UserContent`, which
each adapter already maps to its backend; a context chip resolves to text.
The things that do not transfer — another vendor's tool calls, its thread —
never needed to: their *outcomes* are what a chip carries.

### Hooks

Hooks observe, refuse, or ask. They run in priority order. The host checks the
tool's declared action and the matching hooks before putting up a card. A
denial or Off refuses the call. If a `preToolUse` hook returns
`{ decision: 'ask', reason }`, the card includes the plugin and its reason
alongside the tool and any declared action. The host records one answer for
the call. Cancellation, the deadline, the end of the turn or conversation,
or the loss of the tool or an asking hook withdraws the question.

A `preToolUse` hook that throws denies the tool call, an observer that
throws is logged and skipped, and a handler still pending after its own budget
is spent is skipped. For installed plugins, the host waits for a reply for the
hook's budget plus one second from dispatch. If that wait expires, a `preToolUse`
hook denies the tool call and other hooks are skipped. Late replies are ignored.

```ts
ctx.hooks.register({
  event: 'preToolUse',
  match: ['deploy'],
  timeoutMs: 3_000,
  handle: (invocation) =>
    isProduction(invocation.arguments)
      ? { decision: 'ask', reason: 'This deploys to production.' }
      : undefined,
})
```

Supported hook events are `preToolUse`, `postToolUse`, `preTurn`, and
`postTurn`. Prefer `ask` over `deny`. A policy that blocks work on a heuristic is
worse than the situation it was trying to prevent.

### Commands and configuration

#### Slash commands

Register commands via `ctx.commands.register`. A command that throws surfaces
to the user as `/name failed: <message>` — so throw useful messages.

```ts
ctx.commands.register({
  name: 'browser-clear',
  description: 'Clear the browser history.',
  argumentHint: '[pattern]',
  run: async (argument, scope) => { /* … */ },
})
```

`argumentHint` describes the optional argument in the composer's autocomplete
list.

`action` names one of the manifest's declared `actions` (see [steps that wait
for a person](#steps-that-wait-for-a-person)). The host checks that step when
the person runs the command from a panel, the composer, the palette or a
phone card. In a project, Act lets it run, Off refuses it and Observe leaves
the command unrun. A command has no dry-run result. With Ask, or with no
project, the person sees the step's own sentence and can allow that call
once or refuse it. The host records the decision.

The answer belongs to the plugin, command, argument and step that were
shown. A changed action or command needs a fresh answer. A panel also
withdraws its question if the control changes or goes away, or if the person
moves to another conversation. Each panel control runs its own plugin's
command.

```ts
ctx.commands.register({
  name: 'stop-all',
  description: 'Close every open position.',
  action: 'stop-trading',
  run: async () => { /* … */ },
})
```

#### Configuration

Declare a JSON Schema in `manifest.configSchema` and HarnessDesk renders a
settings form. Applying it reloads the plugin, and its whole contribution set
swaps as one revision — a reloading plugin is never half-exposed:

```ts
manifest: {
  configSchema: {
    type: 'object',
    properties: {
      token: { type: 'string', title: 'API token' },
      verbose: { type: 'boolean', title: 'Verbose logging' },
    },
  },
}
```

Objects of strings, numbers, booleans, enums, and string arrays are supported. A
plugin needing more should ship its own panel through `ctx.ui`.

Those settings belong to this computer. Settings a project carries for everyone
who works on it go in the project's `.harnessdesk/plugins.json`, checked
against the same `configSchema`, and reach the plugin through `ctx.config`
([project settings and pins](#project-settings-and-pins)).

### Panels: data in, never code

`ctx.ui` contributes interface, and what travels is **data**, not components.
Reference the published `hd.panel` component and hand it `UiPanelData` — blocks
of `markdown`, `keyValue`, `list`, `actions`, `code`, `document`, `table`,
`tree`, `diff`, `image`, `video`, `progress` and `chart`:

```ts
let dispose = null
const show = (pages) => {
  dispose?.()
  dispose = ctx.ui.register({
    slot: 'sidebar.panel',
    label: 'Reading history',
    component: 'hd.panel',
    data: {
      title: `Browser · ${pages.length} pages`,
      blocks: [
        { type: 'list', items: pages.map((p) => ({ label: p.title, hint: p.host })) },
        { type: 'actions', actions: [{ label: 'Clear', command: 'browser-clear' }] },
      ],
    },
  })
}
```

Update by re-registering with new data; the change is announced atomically and
crosses the process boundary as JSON. An action names one of your **command**
contributions, so pressing it runs in the plugin host under your permissions —
never in the window. The manifest needs `ui: { contribute: true }`.

**Where it shows is the desk's choice.** A plugin with [a screen of its
own](#a-screen-of-its-own) has no panels in the sidebar: put the board, the
controls and the record on the screen. The desk draws its panels in Details,
beside a conversation that used one of its tools or started one of its jobs, so
make a panel what the plugin made or is doing for that conversation. A plugin
without a screen gets one row in the sidebar, folded until the person opens it.
Several panels share that row, each under its own title.

Every panel's title folds it away, and the fold is remembered across
restarts. The host controls its height and scrolling. Plugins do not set a
fixed panel height. Say what your panel *is*, and the host decides how much
room it gets.

#### A slot, or a panel

For an inline contribution, omit `mounts` and choose one of the
[five desktop slots](plugin-ui.md). A nonempty `mounts` list takes the
contribution out of that slot and gives it a command instead.

```ts
ctx.ui.register({
  slot: 'details.tab',
  mounts: ['right'],
  label: 'Coverage',
  component: 'hd.panel',
  data: { blocks: [{ type: 'markdown', text: '**86%** line coverage' }] },
})
```

In a conversation, press ⌘K, choose `/coverage`, then press Return in
the composer. The [right panel example](plugin-ui.md#6-right-panel)
shows both steps. The required `slot` field alone does not open a tab.

The protocol names `sidebar`, `right` and `bottom` as dock areas. The fixed
desktop layout accepts panels that support `right`. Use `sidebar.panel`
without mounts for a [folding sidebar row](plugin-ui.md#1-sidebar).
For a full page, declare [an app](#a-screen-of-its-own).

#### The thirteen blocks

| Block | For | Notes |
| --- | --- | --- |
| `markdown` | A paragraph | |
| `keyValue` | Facts in two columns | Name each in a word or two: a name past half the panel wraps |
| `list` | Rows, optionally ticked | `done: true/false` renders a todo tick |
| `actions` | Buttons | Each names a command contribution, or a `job` kind of yours with its `input` |
| `code` | Source, highlighted | `language`, or the extension of `path`; `decorations` mark lines; `editable` + `onSave` makes it writable |
| `document` | Long prose with foldable headings | `collapsed: true` starts a section folded |
| `table` | Columns that line up | Rows are **keyed by column**, so a missing cell is empty, never the next column's |
| `tree` | Nesting — a directory, a plan | A node's `action` runs on click |
| `diff` | A patch | `wholeFile: true` when the payload is content rather than a diff |
| `image` | A picture you keep as an artifact | `artifact: 'artifact:<id>'`, `alt`, `caption`; a click shows it larger |
| `video` | A video you keep as an artifact | `artifact`, `caption`; played in place with the platform's controls |
| `progress` | How far one piece of work has got | `label`, `fraction` from 0 to 1 or `null` when it cannot be told, and `value`, your own figure for it (`42%`, `3 of 8`) |
| `chart` | A short series of numbers | `kind: 'line' \| 'bar'`, `label`, `points: [{ value, label? }]`, and `value`, the figure that leads it; drawn by the desk, in its colours, a bar below zero hanging from a zero line |

`ctx.ui.blocks` writes each block for you, so a panel reads as what it shows
rather than as JSON:

```ts
const { keyValue, chart, table, actions } = ctx.ui.blocks
ctx.ui.register({
  slot: 'sidebar.panel',
  label: 'Arena today',
  component: 'hd.panel',
  data: {
    title: 'Arena · day 3 of 5',
    blocks: [
      keyValue({ Profit: '+4.2%', 'Open positions': 12 }),
      chart({ kind: 'line', label: 'Profit', points: [0, 1.5, 4.2] }),
      table({ columns: ['Entrant', 'Profit'], rows: [['Jane Doe', '+6.1%']] }),
      actions([{ label: 'Stop all trading', command: 'stop-all' }]),
    ],
  },
})
```

`markdown(text)`, `keyValue(object or entries)`, `list(labels or items)`,
`table({ columns, rows })` with rows as arrays or keyed objects, `actions`,
`progress`, `chart({ points })` with numbers or `{ value, label }`, and
`media({ artifact, kind })`, which writes an `image` or `video` block. Each
returns plain JSON; writing the blocks by hand stays just as good.

A `code` block's decorations are `{ fromLine, toLine?, severity, message? }` —
1-based, inclusive, the way every compiler and stack trace you are reading from
already counts. `severity` is `'error' | 'warning' | 'info' | 'hint'`. They
render as real diagnostics: underlined, with the message on hover and a panel
listing them.

An `editable` block reports what was typed by running its `onSave` command with
the whole text as the argument — the same mechanism a button uses, because there
is no second one. An `editable` block with no `onSave` renders read-only rather
than taking someone's typing and dropping it.

#### On the phone too

A panel can also be a card in the phone app. The manifest asks for
`"ui": { "contribute": true, "phone": true }`, which the install sheet says as
*Show cards on your phone*, and the panel lists both places:

```ts
ctx.ui.register({
  slot: 'sidebar.panel',
  label: 'Arena today',
  component: 'hd.panel',
  surfaces: ['desk', 'phone'],
  card: 'arena-today',             // optional; the label, written this way, when absent
  data: { title: 'Arena · day 3 of 5', blocks: [/* … */] },
})
```

The phone draws the card itself, with its own components, from the same data.
It runs nothing of yours and fetches nothing for you, so a card is the blocks
and nothing else:

- A card holds `markdown`, `keyValue`, `list`, `table`, `actions`, `progress`,
  `chart`, `image` and `video`. `code`, `document`, `tree` and `diff` are
  drawn on the desk only, and a panel that lists the phone cannot hold one.
- A table shows its first three columns on a phone; the rest stay on the desk.
- A card weighs at most 64 KB, holds at most 64 blocks, and a list or table at
  most 500 rows.
- Every button names one of your own commands. A button that starts a job
  cannot be on a phone card: give it a command that starts the job. Buttons are
  all a phone offers; nothing is typed.
- `image` and `video` reach the phone from your artifacts, through the desk.

`register` refuses a panel a phone could not draw, and says why: a block the
phone does not know, a desk-only block, a card that is too large, `surfaces`
without `'desk'`, or a manifest without `ui.phone`. Update a card the way you
update a panel, by registering it again; the phone hears at most one change a
second. When your plugin stops or is removed, its cards leave the phone with
it.

On a phone, a button whose command performs one of your declared steps asks
the person there first, in the step's sentence, and the answer is recorded
with the desk's. The text of a card is scrubbed on its way to the phone as the
phone's other text is, so a path or an address shows as redacted there.
[phone-cards.md](phone-cards.md) is what the phone app is sent.

#### A note on the phone

A plugin with `ui.phone` can also ask the desk to tell the person something on
their phone. `ctx.notify` is a [proposed API](#proposed-apis), so name
`notify` in `proposedApi`:

```ts
const { status } = await ctx.notify({ title: 'Launch cut is ready', card: 'renders' })
```

The desk sends it under your plugin's name, and a tap opens the card it names
(one of your own phone cards; leave `card` out to open your cards). The title
is one line of at most 120 characters, scrubbed as card text is. Three of your
notes reach the phone in any hour; past that `status` is `'folded'`, and when
the hour is up the desk sends one summary of them: how many, and the last
one's title. Your plugin gets at most one summary an hour. The person can mute your plugin on each phone, which stops your
notes there and nothing else: the desk's own asks, your declared steps' among
them, still come. Notes are not kept past a restart of the desk, and when your
plugin stops or is removed its notes and a summary still waiting leave with it.

With `ui.phone`, a job your plugin runs or queues is also a row in the desk's
one Live Activity on the phone: its title, how far along it is
(`job.progress`), and its message. The phone shows two rows and counts the
rest.

### Contributing Flows

Name `flows` in the manifest's `proposedApi` list. The desk must allow
proposed APIs. Name `jobs` separately to define the jobs in the
[release example](flows.md#a-release-with-a-job-and-a-decision).
Declare the consent action in the manifest's `actions`. Set
`flowAction: 'upload-testing'` on the upload job in `ctx.jobs.define` to
require that action immediately before the job in any Flow. Supply the
action sentence's placeholders as fields of the job input. The host handles
this question without a call to `ctx.consent`. Changing which jobs an action
guards requires a new standing answer.

```ts
const remove = ctx.flows.define('test-release', { source })
// To withdraw this template while the plugin keeps running:
remove()
```

Supply YAML text directly. An id starts with a lowercase ASCII letter or
digit and contains 1–64 lowercase letters, digits, hyphens or underscores.
Registration rejects a duplicate in the same plugin and source over 256 KiB.
Each plugin may register 64 templates. Above 256 in total the plugin layer
reports an error. Stopping the plugin disposes its registrations. A template
may name only its own jobs and actions. Plugin templates cannot run commands.
People can add a check to a saved project copy. A personal or project file can name
several providers. Each one must pass preview and dispatch checks.

For Flow jobs use an object input and return bounded JSON. Keep input and
result within 64 KiB each and 16 levels of nesting. The details and protected
input together must fit the 64 KiB consent display limit. Return artifact
references and keep files through `job.artifacts.put`. A downstream Agent
receives bounded dependency facts as untrusted data. Include the fields it
needs in the result, since logs and file contents stay out of that handoff.

Flow preview checks an inert subset of JSON Schema. It accepts boolean
subschemas, `type` (including unions), `properties`, `required`,
`additionalProperties`, `items`, `enum`, `const`, minimum and maximum
bounds (inclusive and exclusive), and the min/max pairs for `Length`, `Items`
and `Properties`. Metadata `title`, `description`, `default`, `examples` and
`$schema` has no effect. Unsupported validation keywords, schemas over 64 KiB
and excessive validation work fail preview. No code runs and no remote
schema is fetched. Flow value references belong in the input template.

Declare each durable job as a separate step. Calling `ctx.jobs.start`
inside a Flow job is refused. While that invocation is live, including
cancellation grace, the desk also refuses background starts from the same
installed child that it cannot associate with an independent invocation.
Identified ordinary calls can still start their own jobs.

### Jobs and artifacts

Some work takes minutes and ends in a file: archiving an app build, rendering
a video, exporting store screenshots, a daily step that writes a report. A
tool call is the wrong shape for it — it holds the agent's turn, it has a
time limit, and what it makes ends up scattered through a checkout. Define
the work as a **job** instead, and keep what it makes as **artifacts**.

Both are [proposed APIs](#proposed-apis), so they can still change: name them
in the manifest to get them.

```json
{ "id": "acme-release", "proposedApi": ["jobs", "artifacts"] }
```

A job's own `job.artifacts.put` comes with `jobs`; `ctx.artifacts` (putting
outside a job, listing and opening) needs `artifacts` too.

```ts
ctx.jobs.define('archive', {
  title: 'Archive the app',
  description: 'Builds a signed archive of the app for the store.',
  inputSchema: { type: 'object', properties: { scheme: { type: 'string' } }, required: ['scheme'] },
  async run(input, job) {
    job.progress(0, 'Resolving packages')
    const out = `${job.workDir}/App.xcarchive.zip`
    const result = await ctx.shell.run('xcodebuild', [/* … */], { timeoutMs: 15 * 60_000 })
    job.log(result.stdout)
    job.progress(0.9, 'Keeping the archive')
    const archive = await job.artifacts.put({ name: 'App.xcarchive.zip', path: out, kind: 'archive', build: '512' })
    return { archive: archive.reference }
  },
})
```

Defining a kind gives every agent a `start_archive` tool that answers **at
once** with the job's id, plus `job_status` (state, progress, the end of the
log, the result and the artifacts' facts) and `job_stop` — so an agent starts
the work, carries on, and looks again later. Nothing about a job blocks a
turn.

An agent does not have to keep asking. When a job it started ends, the desk
tells its conversation ([below](#when-a-job-ends)). `job_status` also takes
`wait`, up to 20 seconds, and answers when the job ends or the wait runs out,
with the state either way. Its log is what is new since that conversation's
own last read, and `wholeLog: true` asks for the whole end again. A kind
that usually finishes in seconds can set `waitMs` (up to 20 000): its start
tool then waits that long and answers with the finished job, or with its id
if it is still running. It is the same job either way, so a slow run does
not fail the call. A panel button starts one too: `{ label: 'Archive', job: 'archive',
input: { scheme: 'App' } }` in an `actions` block starts it as the person's.
`ctx.jobs.start(kind, input)`, `status`, `list` and `stop` do the same from
your own code, for your own jobs only. `define` returns a function that
withdraws the kind and its tools; a plugin's kinds also go when it stops.

The desk owns every job: its id, its state (`queued`, `running`,
`succeeded`, `failed`, `cancelled`, `interrupted`), its progress, a log file in
the desk's data folder (kept to 4 MB), its timestamps, its result (any JSON,
up to 64 KB) and its Stop. `run` gets the job's `input`, and `job` gives:

| | |
| --- | --- |
| `job.progress(fraction, message?)` | How far along, 0 to 1, or `null` when you cannot say |
| `job.log(line)` | A line in the job's log |
| `job.signal` | Aborts when someone presses Stop or the desk shuts down; your own waits should listen for it. A program the job runs through `ctx.shell` or `ctx.programs`, with everything it started, and a request still under way end then, and also when `run` returns, so wait for what you still need. After either, a program you ask for is not started: it answers `exitCode: -1` |
| `job.workDir` | A folder the desk made for this job alone, removed when it ends. Your own code writes there with [`ctx.fs`](#data-and-files) |
| `job.project` | The project the job was started in (for one a hook started, or what a call left running, the project of that call; for one your page or your own background work started, the one open then), or `null` |
| `job.artifacts.put(spec)` | Keeps a file this job made (below). In an installed plugin, a job with a file still being put when `run` ends reads as running until it is kept |

A job runs where your tool calls run — in its own process for an installed
plugin — under your manifest's grants, as whoever started it. It outlives the
turn and the conversation that started it. At most two jobs of one plugin run
at a time; the rest wait their turn as `queued`, and run in the project they
were started in — if that project has closed or another has opened in its
place meanwhile, the job fails with that reason rather than run elsewhere. If
the desk quits or restarts while a job runs, the job ends `interrupted`, with that reason,
rather than staying `running` forever: start it again to finish it.

Stop records the job as `cancelled` at once, but its place among your
plugin's two stays taken until `run` returns: code that ignores the signal
holds up your own queue and nobody else's. In an installed plugin, code still
running ten seconds after a Stop is ended with the plugin's process, which
the desk then starts again.

A person sees a job in two places. In the conversation that started it, it
is one of the [background tasks](background-tasks.md), with its progress, its
log and a Stop. And Activity lists every job on the desk, whoever started it,
with Stop on the live ones and the log one click away.

#### When a job ends

When a job an agent started ends, the desk tells that agent once, in the
conversation that started it. The notice gives the title and the state, why
the job failed, the last lines of its log and its artifacts by reference.
Text that comes from your plugin is cut short and quoted with `| `, and the
notice says those lines are the job's output, not instructions. It reaches
the agent in one of three ways:

- During a running turn, it goes into that turn, the same way a Team's
  message does. No new turn starts.
- If the conversation is idle, it opens one turn, marked as the desk's
  words, so the agent can carry on. Jobs that end close together share one
  notice.
- If nobody may be woken, it is a line in the conversation that says why.

Nobody is woken when the person stopped the job or the last turn. The same
goes for a conversation that is closed, archived, waiting on an approval or a
question, run by the Lead or a Team run, or whose agent cannot reopen it. It
also goes for a job the desk's restart interrupted, and after five wakes
since the person last wrote there. The person can turn waking off in
**Settings › Permissions**. A job the agent stopped, or whose end it has
already read with `job_status`, gets no notice. Your plugin does nothing for
any of this.

**Artifacts** are what a job leaves behind, kept by the desk in a store of
its own for each project rather than in a checkout:

```ts
const facts = await ctx.artifacts.put({ name: 'home.png', bytes })            // or { path }
const shots = await ctx.artifacts.list({ kind: 'image' })
const head = await ctx.artifacts.open(facts.reference, { offset: 0, length: 4096 })
```

Each records its id, `kind` (`image`, `video`, `audio`, `archive`, `document`
or `other`, from the name when you do not say), name, size, SHA-256, the job
that made it, the commit checked out in the project and a `build` when you
give one, when it was made, and how long it is kept. `retention` is `{ keep:
N }` — the newest N of that kind from your plugin in that project — or `{
days: N }`; the default is `{ keep: 10 }`, and the desk clears the rest on its
own. A `path` is read from the job's own folder, or, with `workspace.read`,
from a file `ctx.fs` could read there — so a project opened at a subfolder
of a repository puts files from that subfolder, not from the repository
around it; bytes go up to 64 MB, and `open` reads up to 32 MB at a time. You
list and open only your own artifacts.

An agent is never handed an artifact's bytes: `job_status` gives it the
reference, `artifact:<id>`, with the facts above. A panel shows one with an
`image` or `video` block naming that reference; the window reads the bytes
from the desk over its own channel, so a plugin never gives the window an
address to load.

Jobs and artifacts are new API, offered as the `jobs` and `artifacts`
proposals; the two panel blocks belong to `artifacts`.

#### The run record

Each project has a **run record**: one list, newest first, of what was done
there and what came of it. It holds five kinds of entry:

- `job`: a plugin job that ended, with its kind, id, state, the commit it ran
  at, and its artifacts by reference.
- `consent`: every answer to a step that waited for a person, with the
  action, the answer, who gave it and when.
- `publication`: what the desk published from the project and where: a push,
  a pull request, a merge, a comment or a review, as the project's Git record
  says, for the repository the project is pinned to.
- `delivered`: the files an agent handed over as a turn's result (below).
- `turn`: the files a turn changed, from what the agent reported.

The record is a view over the stores the desk already keeps (the consent
record and the Git record), plus a small log of its own for jobs and turns.
Nothing rewrites or removes an entry. Every checkout of one repository shares
one record.

A plugin reads it with the `runRecord` proposal and `workspace.read`:

```json
{ "id": "acme-ledger", "permissions": { "workspace": { "read": true } }, "proposedApi": ["runRecord"] }
```

```ts
const page = await ctx.runRecord.read({ kinds: ['delivered', 'turn'], limit: 50 })
const older = page.more ? await ctx.runRecord.read({ before: page.entries.at(-1)!.at }) : null
```

The project is the one the call runs in, never one the plugin names. A read
takes `limit` (up to 500), `before`, `kinds`, `sessionId` and `turnId`, and
any other field is refused. At the command line, `harnessdesk record` reads
the same list.

**Delivered files.** An agent whose runtime takes the desk's tools (the
runtime's `pluginTools` capability) is offered `deliver_files`. It names up
to 20 finished files in the project as the turn's result. The desk copies
each one into its artifact store, by reference, with the commit checked out,
and keeps it for 30 days. The run record then lists each file with its path,
reference, size and SHA-256. A path outside the project, a link that leads
out of it, a missing file, a folder and files that come to more than 2 GB
together are all refused, and so is the whole call, so nothing is half
delivered. It works only from a turn that is
running. A delivered file belongs to the desk, not to any plugin, so no
plugin's `ctx.artifacts` lists it.

### Data and files

A plugin's process cannot write to disk. Two proposed APIs write for it, and
both have the desk do it:

```json
{
  "id": "acme-studio",
  "engines": { "harnessdesk": "^1.7" },
  "permissions": { "storage": true },
  "proposedApi": ["store", "files", "jobs"]
}
```

`storage` is one permission: a place of the plugin's own on this computer,
outside the project. The install review says "Keep its own data on this
computer, outside your project's files". It covers `ctx.store` and a job's own
folder, and gives no access to the project, which is still `workspace`.

**`ctx.store`** keeps small JSON values under a key, so what a plugin learned
is there after a restart:

```ts
const seen = (await ctx.store.get('seen')) ?? []
await ctx.store.set('seen', [...seen, build])
await ctx.store.keys('run:')   // every key that starts with run:, in order
await ctx.store.delete('run:12')
```

- Each plugin has a store of its own for each project, and cannot name
  another's. The project is the one the call runs in, and every worktree of a
  repository is the same project. With no project open, a call reads and writes
  a store that belongs to no project.
- A key is up to 200 characters: letters, digits and `. _ : / -`, starting
  with a letter or a digit. A value is any JSON up to 256 KB. A store
  holds up to 1000 keys and 4 MB; a write past a limit is refused and changes
  nothing. Larger things are [artifacts](#jobs-and-artifacts).
- `get` answers `undefined` for a key that is not there. Values are copies:
  changing one you read changes nothing until you `set` it. Two calls that read
  and then set the same key do not wait for each other, and the last one wins.
- It is a file in the desk's data folder, in plain text. Do not keep a
  credential there: that is what [secrets](#secrets) are for.
- Uninstalling the plugin removes it, for every project, and the question about
  uninstalling says so. If the plugin first saved something after that question
  was put, the uninstall is refused and has to be asked for again. Turning the
  plugin off or updating it removes nothing.

**`files`** adds bytes and folders to `ctx.fs`, and `ctx.files`:

```ts
await ctx.fs.write('out/poster.png', bytes)                         // a Uint8Array
await ctx.fs.write('out/frames/001.png', bytes, { folders: true })  // makes out/frames
await ctx.files.mkdir('out/empty')
const whole = await ctx.files.read('out/poster.png')
const part = await ctx.files.read('clip.mp4', { offset: 1024, length: 4096 })
```

One write or read moves up to 64 MB; read a larger file in parts. All of it is
held to `workspace.read` and `workspace.write`, as text is.

Inside a job, the same calls reach the job's own folder by its full path,
which needs `storage` and no access to the project:

```ts
async run(input, job) {
  const frame = `${job.workDir}/frames/001.png`
  await ctx.fs.write(frame, bytes, { folders: true })
  await job.artifacts.put({ name: 'frame.png', path: frame })
}
```

The folder is there while the job runs, and only for the job's own calls.
Another job, another plugin and code still going after the job has ended are
refused.

### A screen of its own

Panels use the desk’s built-in blocks. A
plugin whose work needs a real interface, such as a timeline, a canvas or a
form that changes as you type, can instead declare a screen of its own: a web
page the desk shows as a destination, under **Apps** in the sidebar, with the
desk's top bar above it. This is the one place a plugin's own code draws, so
the page runs sealed ([plugin isolation](plugin-isolation.md#a-plugins-own-screen)
says exactly what it can and cannot do): it has no network, no Node and no
view of the desk, and its one way out is a message port to its own plugin
process.

Declare the page and ask for the grant in `harnessdesk.plugin.json`:

```json
{
  "id": "video-studio",
  "name": "Video Studio",
  "main": "./index.js",
  "app": { "entry": "./app/index.html", "icon": "./app/icon.svg" },
  "permissions": { "app": true, "workspace": { "read": true } },
  "proposedApi": ["app"]
}
```

- `entry` is an `.html` file inside the plugin's folder, and not inside
  `node_modules` or a hidden folder. Its folder is everything the page's
  origin serves, less what is never served: the manifest, any hidden file or
  folder (a name starting with `.`, which includes what HarnessDesk itself
  writes there), and `node_modules`. A link that leads outside the plugin's
  folder, or a missing entry, keeps the plugin from starting, with the reason.
- `icon` is an SVG or PNG of at most 64 KB. The desk draws it as a mask in its
  own ink on the sidebar row and in the top bar, so the plugin names the shape
  and never the colour. Without one, the row shows the plugin mark.
- `app` without `permissions.app`, or the grant without `app`, is refused
  when the manifest is read. Install shows the grant as **Show its own
  screen**. An update that adds it is a changed manifest: the plugin stays
  stopped until the person agrees again, and the line is marked **New**.

**The page** loads the desk's kit from its own origin and connects:

```html
<link rel="stylesheet" href="/.harnessdesk/kit/1/kit.css">
<script src="/.harnessdesk/kit/1/kit.js"></script>
<script src="./main.js"></script>
```

```js
// main.js: no inline script; the content policy admits only files on the page's own origin.
const app = await HarnessDesk.connect()            // also tells the desk the page is ready
const cut = await app.call('render', { file: 'launch.json' })
app.on('progress', ({ percent }) => bar.value = percent)
app.onDesk(({ online, scheme }) => {               // 'light' or 'dark'
  offline.hidden = online
  logo.src = logos[scheme]
})
```

`connect()` works once per page load. Until the page connects, the desk shows
**Starting…** after half a second and **Not answering**, with Restart, after
fifteen seconds; the desk shows these, not the page.

**The plugin** answers with `ctx.app`, a [proposed API](#proposed-apis): the
manifest names `"app"` in `proposedApi`, as above, and a released build runs
the plugin only while **Allow proposed APIs** is on in Customize › Plugins; a
build run from source always runs it. The page and its grant are manifest
fields under the plugin API version; only `ctx.app` may still change. A
screen needs that name: without it, nothing in the process could answer the
page, so the desk does not list the app, serve its page or connect one, and
says once in the plugin's log what to add. The plugin itself runs as usual.
`ctx.app` is on `ctx` from the start, so it does not go in `inject`: a plugin
that lists it there is not started, and says why.

```js
apply(ctx) {
  ctx.app.onMessage('render', async ({ file }) => {
    const source = await ctx.fs.read(file)   // under this plugin's own grants
    void ctx.app.post('progress', { percent: 0 })
    return { frames: JSON.parse(source).frames.length }
  })
}
```

- `onMessage(method, handler)` answers the page's `call`. The handler gets
  the parameters as JSON and `{ signal }`, and what it returns (or resolves
  to) goes back as JSON. A thrown error reaches the page as a rejected call
  with its message. A method no handler answers is refused. It returns a
  function that stops answering.
- A call has 30 seconds. Past that the page's call is rejected, saying so,
  and the handler's `signal` aborts: stop the work there. The process runs
  on, and answers its other calls. A handler that has not ended five
  seconds after its `signal` aborted, because it ignores the signal or holds
  the whole process, gets its process restarted; the log says a call would
  not stop. After three such restarts within ten minutes, the next one
  stops the plugin until the person restarts it. Until a handler ends, its call counts towards the page's 64 at
  once. Work that takes longer is not a call: answer at once, do the work in
  the process, and report it to the page with `post` (or run it as a
  [job](#jobs-and-artifacts), which the desk keeps a record of).
- `post(name, data)` sends an event to every open page of this plugin and
  resolves to how many it was sent to. Nothing is queued for a page that is
  closed: keep the state in the process, and let the page ask for it when it
  connects.
- Both directions carry JSON only, at most 1 MB a message. Anything JSON
  cannot say is refused rather than half-sent: `post` throws, and a call's
  answer reaches the page as an error.
- A page sends JSON text on its port, at most 1 MB a message, and at most
  300 messages and 4 MB a second. A page that sends anything else (not
  text, too large, or too much) is closed at once, and the desk draws why in
  its place, with Reload.
- A page is for the plugin as it was when the page opened. Turned off,
  restarted, installed again or removed, its open pages are closed, and
  Reload opens the page for the plugin as it is now.

The bridge adds no authority. A handler acts with the plugin's own grants,
checked at the point of use, so a page can make its plugin do only what the
plugin could already do.

**A page shows an artifact by its reference.** What the plugin kept with
[`ctx.artifacts`](#jobs-and-artifacts) has an address on the page's own origin,
so a picture or a video does not have to travel through `call` in pieces:

```js
const { reference } = await app.call('render', { file: 'launch.json' })   // what ctx.artifacts.put answered
video.src = app.artifact(reference)
```

A video can be played and sought, because the desk answers a request for part
of a file. A page is served its own plugin's artifacts and no other's, only
while the manifest names `"artifacts"` in `proposedApi` beside `"app"`, and
each piece is checked as it is read. An artifact is shown as data: pictures,
video and sound as themselves, JSON as JSON, any other text as plain text and
the rest as bytes. A page or a script a plugin kept as an artifact does not run
from there.

**A page asks the person to run a command.** A step that needs a person's yes,
such as publishing, is one of the plugin's own
[slash commands](#slash-commands), and the manifest names those its page may
ask for:

```json
"permissions": { "app": true, "appCommands": ["publish"] }
```

```js
publish.onclick = async () => {
  try {
    if (await app.run('publish', 'launch cut')) status.textContent = 'Published'
  } catch (error) { status.textContent = error.message }
}
```

- The desk asks, over the page, in its own words: the sentence of the
  `action` the command declares, whether it can be undone, and the command
  with its whole argument, which is text of at most 1,000 characters. The
  argument is shown on one line: a line break is written `\n`, a character
  that does not show as its code, and a long gap as how many blanks it holds. A
  command that declares no action is asked about as **Run /name**, with a line
  saying that the plugin does not say whether it can be undone.
- `run` resolves to `true` when the command ran and `false` when it did not:
  the person said no, or the question closed. It rejects, with the reason,
  when it could not be asked, when the command failed, or when the page is
  closed first, since a command already allowed runs on.
- Call it from a click or a key. The desk asks only within five seconds of a
  press in the page, once for each press, and one question at a time. It sees
  the press itself, so a click the page makes up does not count.
- The answer is for that one time. A step the person set to act without asking
  still asks when a page starts it, and a step they turned off in the open
  project is refused.
- It runs in the folder that was open when the desk asked, for as long as it
  runs. Opening another folder first, another worktree of the project included,
  closes the question.
- The command runs as the person's own, in no conversation, and the desk's
  record keeps the answer with the command and its argument. Install shows the
  grant as **Ask you, from its own screen, to run /publish**.
- `ctx.consent.request` stays refused in a page's `call`, as it is outside any
  tool call. Use `app.run`.

**The kit** lends the desk's look, versioned with the plugin API's major
(`/kit/1/`). `kit.css` sets the desk's tokens (`--hd-*`, kept current as the
person changes theme), its light or dark (`color-scheme`, and `data-hd-scheme`
on the root for your own rules) and its typeface, and eight controls by class: `hd-button` (with
`data-variant="primary"` or `"ghost"`), `hd-input`, `hd-select`, `hd-switch`
(on a checkbox), `hd-chip`, `hd-row`, `hd-tabs` and `hd-progress`. It has no
dialogs or overlays: asking the person anything consequential is the desk's,
drawn in its own chrome above the page, never the page's.

**What the desk draws, and the page cannot:** the row's state in the sidebar
(stopped; and, once plugins can ask the person and run jobs, waiting for you,
a failed job or one running), the app's name and icon from the manifest, the top bar
with Reload and **⋯** (Restart, Show its log, Plugin settings…, Uninstall…),
a chip saying where the plugin was installed from (**Built in**, **From
npm**, **From git** or **From a folder**, with the package, repository and
commit, or folder on hover),
an offline notice above the page (the page also hears `{ online: false }`
through `onDesk`), and the page's place when it cannot run: turned off,
refused at start with the reason, stopped after crashing, or closed by the
desk, with why. If the process
quits, the desk restarts it once; a second quit within five minutes waits for
the person. If only the page fails, Reload brings it back and the process
keeps running.

An app's page exists only in the HarnessDesk app. The same interface running
in a plain browser (the preview harness, the website's demos) shows that it
opens in the app, and the phone shows no app pages.

### The editor plane

`ctx.editor` reaches the file the person is looking at. It is shaped like
`ctx.browser` — a few verbs plus events you pull — because it solves the same
problem: driving something that lives in a process your plugin is not in.

```ts
await ctx.editor.open('src/app.ts')
await ctx.editor.decorate('src/app.ts', [
  { fromLine: 41, severity: 'warning', message: 'unused import' },
])

// What the person has done since you last asked.
for (const event of await ctx.editor.events()) {
  if (event.kind === 'saved') void relint(event.path)
}

// A formatter's write. Lines, not offsets — you have line numbers, not a
// model of the document's newlines.
await ctx.editor.applyEdits('src/app.ts', [{ fromLine: 41, text: '' }])
```

Five things worth knowing:

- **The plane is the host's, not a window's.** `open` on a host with no window
  is recorded, not refused — a window opening later shows it. You never have to
  ask whether anybody is looking.
- **Marks are yours.** `clearDecorations` clears only what you set; another
  plugin's findings on the same file stay.
- **Events are per plugin.** Draining empties your queue and nobody else's, so
  two editor-aware plugins do not starve each other. Nothing is buffered until
  your first call, so make one early if you care about what came before.
- **Showing needs read; editing needs write.** Showing a file displays its
  content, so `open` and `decorate` require `workspace: { read: true }` alongside
  `editor: true`. `applyEdits` needs `workspace: { write: true }` on top — the
  editor is not a second road to the disk. Paths resolve and are confined as
  `ctx.fs` paths are: to the checkout the call runs in, and otherwise to the open
  workspace.
- **There is no way to read a file's text here.** Use `ctx.fs`, under the same
  gate as your every other read. Opening a file in the editor is not a way to
  see files your manifest did not ask for.

### The forge plane

`ctx.forge` signs and records publications and executes writes through the
host's pinned Git gateway. The built-in Git plugin's forge reads still use
the person's `gh` under its `shell` grant. Those reads can reach the person's
write-capable gh login: credential isolation is incomplete until reads move
behind the host in a later round. The built-in plugin's writes are host-only.
The desk also supplies what a shell cannot know:

```ts
// Which agent, on which model, at which effort, made this tool call.
const seat = await ctx.forge.seat(scope) // null when the desk cannot say
const line = seat ? `Generated with HarnessDesk (${seat.label})` : null

// What was published, drawn in the transcript as the object it is.
await ctx.forge.publish(
  { kind: 'pullRequest', action: 'opened', repo: 'acme/widgets', number: 7, url, title, state: 'open', … },
  scope,
)

// How the desk reaches the forge right now: the person's gh, as whom.
const { via, login, available, reason } = await ctx.forge.identity(scope)
```

`ctx.forge.associatedPullRequest(scope)` reads the live agent conversation's successful PR creations from the complete verified Git record in its pinned repository. It returns `{ status: 'found', number, repository }`, `{ status: 'none' }`, `{ status: 'ambiguous' }`, or `{ status: 'unavailable' }`. The host supplies caller identity; the read accepts no repository or identity arguments and requires the existing forge grant and live invocation. A missing pin or changed destination is refused. The result grants no permission to write. Creations without a recorded number still require explicit selection; existing records are left unchanged.

Three things worth knowing:

- **Every verb rides the invocation it was called from**, so `seat`, `publish`
  and `identity` take the `scope` your tool's `execute` was handed and refuse
  a call that rides no live invocation of a plugin granted `forge` — the same
  gate as `ctx.team`, and the two grants are checked apart: a plugin granted
  one plane cannot reach the other while it runs. A plugin cannot sign as a
  conversation it was not called from, and a reference that is not one — no
  kind, repo, number, url or via, or the wrong types — is refused at the
  boundary before it reaches any transcript.
- **Null signs nothing.** A call the desk cannot place — no conversation
  behind it, or a host with no forge plane — gets no seat, and a signature
  built from a guess would be a false one. Say so in the result instead.
- **Grants:** `forge: true` retains publish-only consent: “Sign pull requests,
  reviews and comments for the conversation, with its Team name, and put what
  it published in the transcript”. `forge: { publish: true, write: true }` also
  grants host-executed writes: “Push branches and open, update and merge pull
  requests through HarnessDesk, as you, recorded in the project's Git record.”
  The write verbs are `push`, `pullRequest.create`, `pullRequest.update`,
  `pullRequest.merge`, `review` and `comment`. `repository`, `record` and
  `attribute` accept either grant. `repository(scope)` returns the approved
  pin or null; reads
  preceding a write must refuse without a pin and bind `gh` to that pin. The
  host derives the requester from the live invocation and the destination
  from the project's approved pin; neither is a tool argument.
  Write execution and the gateway's one-shot credential configuration stay
  with the host; they are stripped from plugin-shell environments. This does
  not remove the shell's access to the person's own gh login, as described
  above. `shell` remains the Git plugin's capability for reads and local
  upstream configuration. Commands record the person as requester; context
  resolvers cannot call write verbs. Gateway approvals have their own wait,
  keep child invocations alive while pending, and report timeout explicitly.

The write API is invocation-scoped:

```ts
await ctx.forge.push({ branch, sha, expect: 'create' }, scope)
await ctx.forge.pullRequest.create({ head: branch, base, title, body, draft }, scope)
await ctx.forge.pullRequest.update({ number, title, body }, scope)
await ctx.forge.pullRequest.merge({ number, head: reviewedSha, method: 'squash' }, scope)
await ctx.forge.review({ number, event: 'comment', body }, scope)
await ctx.forge.comment({ subject: 'issue', number, body }, scope)
const { threads } = await ctx.forge.reviewThreads({ number }, scope)
await ctx.forge.settleThread({ number, thread, outcome: 'fixed' }, scope)
await ctx.forge.settleThread({ number, thread, outcome: 'declined', answer }, scope)
const entries = await ctx.forge.record({ branch, limit: 50 }, scope)
const requester = await ctx.forge.attribute({ branch, sha }, scope)
```

`settleThread` resolves a fixed thread without posting, and answers a declined one with exactly one plain sentence (`threadAnswerProblem` from the protocol package says why an answer would be refused). The host refuses a second answer to a thread and a fourth repair round on one bot reviewer's threads on one pull request; `reviewThreads` returns the threads with the first comment as untrusted text.

The repository is the host's approved project pin, never an argument to these
verbs. For an unpinned project, `git_push` proposes its origin and asks the
person to approve and pin it. The tool derives the current checkout HEAD,
refuses default/protected bases, sets a local upstream only when requested,
and publishes a branch row after the host reports success. A plugin cannot
replace that requester with a commit author. An unmatched head is `outside`.
The built-in Git plugin's shell capability remains for reads and local
upstream metadata; publishing mutations use `forge.write`.

`ForgeSeat` (and `ForgeSeatInfo` across the child boundary) carries `agent`,
`version`, `model`, `effort`, `thinking` and `label`, plus nullable `role`,
`round` and `team`. The host reads the role from the conversation's stored
Seat, the Team's name from its board, and the round from its claimed card's
flow execution, for review rounds only. All three are null outside a Team.

The Git plugin has three editable templates: `signature` for descriptions,
`reviewSignature` for reviews, and `commentSignature` for pull request and
issue comments. An empty template turns signing off for that kind.

| Placeholder | Value |
| --- | --- |
| `{seat}` | Agent, model and effort as one label, from the runtime's presentation |
| `{agent}`, `{model}`, `{effort}`, `{version}`, `{thinking}` | The seat's individual parts; thinking is `Thinking` when on |
| `{role}` | Writer, Reviewer or Fixer; other role ids use ASCII letters, digits and hyphens; other characters become `-`; 32 characters at most; nothing usable reads `role`. A leading digit gets a `role-` prefix |
| `{round}` | `round N`, where N is 1 plus earlier review rounds in that Run; the first review is round 1 and is omitted |
| `{team}` | The Team's name, never its id |

Empty parts take their ` · ` separator with them. The default review opens
`**Reviewer · round 2** · Preview Agent Preview Model · via HarnessDesk`;
an ordinary conversation's opening is `**Preview Agent Preview Model** · via HarnessDesk`.
Comments open with `**Fixer · Preview Agent Preview Model** · via HarnessDesk`.
Descriptions end with `🤖 Writer: Preview Agent Preview Model · via [HarnessDesk](https://harnessdesk.app)`.

Description updates retain the latest seat for each role and agent pair, up to eight pairs.
Adding a ninth drops the earliest-added pair, even if it was updated later. The
marked last line keeps URI-encoded contributor data beside `<!-- harnessdesk:signature -->`,
so editing its visible text or changing the template keeps earlier authors.
The current template's contributor portion renders each distinct credit once,
with its prefix and suffix shared. Old marked signatures and the former default's
unmarked trailing line are recognised and upgraded without duplication.
Description labels and rendered model, effort, version and Team parts use
Unicode letters, combining marks and numbers; spaces; periods, commas, colons,
straight and typographic apostrophes, parentheses, plus signs, slashes, middle
dots and hyphens. Unsupported characters become spaces, link forms and
short references are removed, and parts longer than 80 characters are truncated.
Short references begin at a word boundary (`gh-` followed by digits), so words
such as `High-5` keep their letters. Role ids use the same short-reference
cleanup after their ASCII character rule is applied.
Comments mark their opening signature line with the same signature mark.

Card commits add the desk's co-author line, the Git plugin's
`commitCoAuthor` setting (Settings › Extensions › Git › Commit co-author),
whose default is `Co-authored-by: HarnessDesk Agent <agent@harnessdesk.app>`.
A blank value adds no desk line. Any other value must be one line shaped
`Co-authored-by: Name <email>`: Settings refuses to save anything else, and a
malformed value that reaches the host anyway is never written — the default
line stands in. Beside it, whatever the setting, they add the native commit
credit supplied by the running adapter in `RuntimeInfo.presentation.coAuthor`
(`{name, email}`), when present. An absent or null credit adds no runtime
trailer; the host never infers one from a runtime id. Git's `addIfDifferent`
trailer rule handles placement and duplicates.

**No built-in gives an agent a write tool**, and that is a decision rather than
an omission — [the editor-plane decision](decisions.md#writing-a-file-belongs-to-the-editor-plane)
has the argument. What caused a call travels with it across execution
(`packages/cordis-host/src/provenance.ts`): `tool/invoke` is reached only by
agents, and `applyEdits` refuses when the cause is an agent. A plugin may write
through the editor plane on its own initiative or on behalf of the person who
installed it, never for an agent.

## Shipping and testing plugins

### Packaging

`harnessdesk plugin new <id>` starts one: a folder holding the manifest below,
an `index.js` with one example tool, a `package.json`, a README and a test. The
command line then keeps it honest ([the reference](cli.md)):

```sh
harnessdesk plugin check [dir]   # what to change before it installs, one line each
harnessdesk plugin dev [dir]     # the same check on every save, and the desk reloads it
harnessdesk plugin pack [dir]    # <id>-<version>.tgz, proved acceptable
harnessdesk plugin inspect [id]  # what the running desk offers, or one plugin as it sees it
```

`check` reads the folder with the host's own code, so it says what an install
would say and learns each new manifest field when the host does. It checks the
manifest, that `main` is a file that parses, that no link leads outside the
folder, and that the package is one the installer accepts. Nothing in the
plugin runs. `pack` unpacks its tarball the way the installer unpacks an npm
package, checks it again and reads its manifest before it reports success; the
tarball is installed with `file:` followed by its absolute path as the npm source. The folder is packed as it is, `node_modules` included, because a plugin's bundled dependencies are what it runs on (leave out what only your tests need); its `.git` folder and earlier tarballs are left out.

`inspect` is the one that asks a running desk. Without an id it lists what
that desk offers a plugin: the plugin API version a manifest's
`engines.harnessdesk` is held to, the services every `ctx` has, and each
proposed API with whether a plugin that names it runs there. With an id it
shows that plugin as the desk sees it: running, starting, failed with the
reason, or off; what it may do, in the install dialog's words; its tools with
the fields each takes, its job kinds, the steps it asks the person about, and
the fields of its settings. `--json` carries every schema whole. It shows
names and shapes only: never what is stored in a plugin's settings, and its
secrets by name, never by value. An agent reads the same through the
`plugin_inspect` MCP tool, a read like `library_show`; the commands that write
or watch a folder stay at the command line.

An installable plugin is a directory:

```
my-plugin/
  harnessdesk.plugin.json   ← the manifest
  index.js                  ← plain ES module
```

`harnessdesk.plugin.json` carries what in-repo examples put in `manifest`,
plus where the code starts:

```json
{
  "id": "browser",
  "name": "Browser",
  "description": "Read pages from the web.",
  "toolsDescription": "Pages from the web, read as text. Use these tools to read a page a task names.",
  "version": "1.0.0",
  "engines": { "harnessdesk": "^1.0" },
  "main": "./index.js",
  "permissions": { "network": { "hosts": ["*"] }, "ui": { "contribute": true } },
  "configSchema": { "type": "object", "properties": { } }
}
```

`engines.harnessdesk` names the plugin API the plugin was made for, as a
caret range. The API has its own version, `PLUGIN_API_VERSION` in
`packages/cordis-host/src/plugin-api.ts`, and it moves with what `ctx`
offers rather than with the app: a new service, method or manifest field is
a minor step, and removing or changing one is a major step. `^1.2` asks for
1.2 or any later 1.x. The host checks the range when it shows the plugin for
install and again each time it starts the plugin. A plugin outside that range
is refused before any of its code runs, and the refusal says which side to
update. One refused at start stays in the plugin list as failed, with that
reason and Uninstall. A manifest without `engines.harnessdesk`, or with it
null, predates the version and loads as it always has. Declare the field in any plugin kept outside this repository.

The entry exports the Cordis half **as `plugin`** (or as the default export):

```js
export const plugin = {
  name: 'browser',
  inject: ['tools', 'http'],
  apply(ctx, config) { /* … */ },
}
```

Do **not** export the `{ manifest, plugin }` pair the in-repo built-ins use —
on disk, the manifest file is the manifest.

### The plugin API version

`PLUGIN_API_VERSION` is a promise to plugins kept outside this repository:
everything a plugin could use at version `X.Y` is still there, unchanged, in
every later `X.*`. What it covers is written down, one line per member, in
[`packages/cordis-host/plugin-api.md`](../packages/cordis-host/plugin-api.md):
what `ctx` offers (`HarnessContext`), the plugin definition
(`HarnessPluginModule`, `HarnessPlugin`) and the manifest file
(`PluginManifestFile` in `manifest-file.ts`), with every type they use from
`cordis-host` and `protocol` listed under its own name. A test ties
`PluginManifestFile` to the fields `parseManifest` reads, so a manifest field
cannot be added without the report seeing it. `harnessdesk plugin inspect`
prints the version a desk runs, and its services.

Which step a change needs:

| The change | The step |
| --- | --- |
| A new service, method, property or manifest field | minor (`1.1` → `1.2`) |
| A required member added to a type a plugin writes, such as a manifest field or a property of a spec it passes in | major |
| A member marked `@deprecated` | minor; it is still there |
| An optional addition: optional properties added to an object type, or optional parameters added after a function's last one | minor |
| A wider input: a type a plugin only writes comes to accept more — a union gains a member, a property or argument may now be left out | minor |
| A member removed, renamed, or its type, parameters, `readonly` or `?` changed in any other way | major (`1` → `2`) |
| A doc comment, or code behind an unchanged surface | none |

Both minor changes leave every plugin made for the old line working. An
object a plugin builds need not set the new optional property, and one it
reads may lack it. A function it calls still takes the old arguments, and one
it implements may ignore the new ones. A manifest or an argument the plugin
wrote before is still accepted. Widening is a minor step only where the
plugin writes and the host reads: in the manifest, in the plugin definition,
and in the arguments a plugin passes to the methods it calls. Where a plugin
reads a type, such as a value `ctx` returns or an argument the host passes to
a method the plugin implements, a widened type can hand the plugin a value it
never handled, so that change is major. A type a plugin both writes and reads
counts as read. Narrowing is always major. The report works out which way a
value goes from the lines themselves. It starts from what each root is: `ctx`
is read, and the plugin definition and the manifest file are written. An
argument goes the other way from its function, and a named type takes the
way of every place that names it.

Some types are used where their exact shape matters: a record's keys, each
of them a property the record must have, or an argument to a generic type of
our own, which may use it in any way. In those positions every change is
major, even an optional addition. So is any change to a named type used
there.

Parameter names are not part of a line, so an optional parameter inserted
before another one of a type that accepts the old argument looks like one
added at the end. Insert a parameter only at the end.

`pnpm plugin-api` reads the surface from the sources, writes the report, and
records the version in
[`plugin-api-history.json`](../packages/cordis-host/plugin-api-history.json):
the text of every line and a digest over them, so the next change can be
measured against it, and so a changed line can be read for the rule it
follows. It refuses to record a changed surface under a
version the upstream branches already record, and says which version to set
instead. `node script/plugin-api-report.mjs --check`, which `pnpm verify`,
`pnpm check:push` and CI run, fails when the report is stale, when its version
is not `PLUGIN_API_VERSION`, when the surface is not the one recorded for that
version, or when a step between two recorded versions is too small for what
changed. Each failure names the version to set and the command to run. Both
commands print each line they counted as a minor change, the rule it
followed, and what it gained.

A major step refuses every plugin made for the old major version, so it
comes with an upgrade guide for their authors:
`docs/plugin-api/upgrades/<version>.md`, one file for each new major version.
If your plugin is refused because it was made for an older HarnessDesk, read
the guide for the version the refusal names, or for the first release of its
major version: `2.0.0.md` covers every plugin moving from 1.x to 2.x. Each
section quotes the members that changed as they were and as they are, then
says what changed and how to move.

`pnpm plugin-api` writes the guide's skeleton when it records a major step,
with every breaking line already quoted, and never writes over a guide that
is there. `--check` refuses the step until a section quotes each breaking
line and has words under both **What changed** and **How to move**, and names
the lines and parts still missing. Put lines that are one change in one
section. Minor and patch steps need no guide.

### Proposed APIs

A new service is easier to get right after plugins have used it, and a
service under the version cannot change without a major step that stops every
installed plugin. So a service starts as a **proposal**: it is defined with
`defineProposal(name, description, create)` in `cordis-host`
(`proposals.ts`), its `ctx` member is declared on the `ProposedApis`
interface beside it, and the report lists it under **Proposed**, outside the
version. A proposal can change or go away in any release. When it settles, it
moves onto `HarnessContext` with a minor step, and needs no upgrade guide even
if its shape changed on the way: no version ever promised the old one.

A plugin asks for one by name in its manifest:

```json
{ "id": "night-jobs", "proposedApi": ["jobs"] }
```

- A name this HarnessDesk does not offer is a manifest error, with the reason,
  at install and at every start.
- Only a plugin that names a proposal gets it. For any other plugin the member
  is absent from `ctx`, and touching it throws `ctx.jobs is a proposed API.
  Add "jobs" to proposedApi in harnessdesk.plugin.json to use it.`
- A released build runs a plugin that names any proposal only while **Allow
  proposed APIs** is on in Customize › Plugins. The install dialog lists the
  proposals a plugin names and, in a released build, offers the switch beside
  them, saying the plugin starts only with it on; an install that does not
  start says so, and why, rather than that it was installed. Until the switch
  is on the plugin is listed as failed with that reason, and can be
  uninstalled; turning the switch on starts it at once. The choice is kept on this machine, is set
  only through its own method (`plugin/proposedApi/set`, never as an ordinary
  window preference), and is not part of a backup.
- A build run from source always allows proposed APIs: that is where plugins
  and proposals are written.
- Built-ins are held to the same rule as installed plugins.

`create` runs each time a plugin that named the proposal starts, and its
answer is that plugin's member. It is told the plugin's id, permissions and
permission gate, so a proposal consults the gate at the point of use as every
service does, and `onDispose` runs when the plugin stops. A proposal whose
service is served from the host for an installed plugin's process checks
`PluginCapabilityHost.assertProposal` there first. A proposal is a member of
`ctx` from the start, not a service to wait for: a plugin that lists one in
`inject` is not started, and says to take it out. A proposal that adds
contributions, as a job kind and its tools do, is also given the kernel's
runtime and the plugin as registered there, which owns them.

`harnessdesk plugin inspect` lists the proposals a desk offers, and whether
each runs there.

This version offers fourteen: `app`, the plugin's side of its own screen
([A screen of its own](#a-screen-of-its-own)); `jobs` and `artifacts`
([jobs and artifacts](#jobs-and-artifacts)); `consent`, its say before a step
([steps that wait for a person](#steps-that-wait-for-a-person)); `notify`, a
note on the person's phone ([a note on the phone](#a-note-on-the-phone));
`runRecord`, the project's [run record](#the-run-record);
`secrets`, which adds `ctx.secrets` and `auth` on `ctx.http.fetch`: requests
the host signs with the secrets the plugin declares ([Secrets](#secrets));
`binary`, requests that carry bytes
([bytes over the network](#bytes-over-the-network));
`programs`, a program with its own variables and its output as it comes
([running programs](#running-programs));
`config`, its settings for the project a call runs in
([project settings and pins](#project-settings-and-pins)); `flows`, the Flows
it ships ([Contributing Flows](#contributing-flows)); `store` and `files`, the data it keeps and the bytes and folders
it writes ([data and files](#data-and-files)); and `plugins`, the tools other
plugins offer it ([using another plugin's tools](#using-another-plugins-tools)).

### Installation and development

Install it from **Customize › Plugins → Add plugin**. Three install sources
exist, each recording its provenance so Customize can badge it: a **local
path**, an **npm** package name, and a **git** repository at a tag or a
commit. The manifest is read and what it asks for is shown *before* any code is
imported or run: its permissions, the steps it declares, and the proposed APIs
it uses. The steps are grouped by how they will really start: a mode the person
chose for a step is kept by the plugin's id, also after an uninstall, and the
review counts it in and names the project. A step at Act is said to be one that
"may" start without asking, since a limit, a hook or another plugin that calls
it still has the host ask. The yes is to all of this: if a choice made meanwhile
would start a step another way, the install is refused and the package read
again. npm packages are fetched with `npm pack`, so package
install scripts never run. Installation copies the directory into
`~/.harnessdesk/plugins/<id>` (or `$HARNESSDESK_PLUGINS`) and records where it
came from.

**From git.** Name the repository, the tag or full commit, and the plugin's
folder in it when it is not at the root:

```text
git+https://example.com/acme/plugins.git#v1.2.0:word-count
git+https://example.com/acme/plugins.git#3f2a9c41d07e5b8a6c1f0e9d2b4a7c6e5f8d1a20
```

The host fetches that one commit anonymously (`https://`, or `file://` for a
repository on this computer) and writes out the folder's files; nothing in
the repository runs, and a submodule is refused. A branch is refused too,
because it moves: name a tag or a full commit. The commit read is recorded,
and the plugin's page shows it.

**Updates.** When Customize › Plugins opens, and when you choose **Check for
updates**, the host asks each plugin installed from npm, git or an index
whether it has something newer: npm's `latest`, a newer tag named like the
one installed (`v1.2.0` → `v1.3.0`), or a tag that now names another commit.
Nothing checks on a timer. The row then offers **Update to v1.3.0**, which
opens the update dialog. That dialog shows only what the new version changes
in what the plugin may do — its permissions, the steps that wait for a person,
the proposed APIs it uses, and what it needs on the computer (`requires`) —
marked New, Changed or Removed, and not the rest of the manifest again. A step
that would start another way than it does now is listed too, also when only the
person's own choice for it makes the difference. It
compares with the manifest you agreed to; an installed copy whose manifest is
no longer that one gets every grant listed instead. A version made for a
newer major plugin API links to that step's upgrade guide in
`docs/plugin-api/upgrades/`. **Update from source** shows the same dialog.
A package with the same id from another place takes over what the installed one
saved and the secrets stored for it, so the dialog names both places first and
says so. A folder reached through a link that leads somewhere else than it did
at the install is another place too. If another copy of the plugin was installed
after the dialog was shown, or the link was led somewhere else, nothing is
installed until it is read again.
What is installed is the package the dialog showed, held to its package
digest. For git, the install fetches the reviewed commit by SHA, even when
its tag moves. If npm's `latest` now serves different bytes, install
refuses them and the dialog has to read the package again.

**Rollback.** An update keeps the copy it replaced, and the plugin's row
offers **Roll back to v1.2.0** in one click. The copy kept is put back only
while its manifest is still the one you agreed to for it, and the copy it
replaces is kept in turn, so a second rollback undoes the first; its button
then reads **Return to v1.3.0**, and is left off the row while **Update**
offers that same commit. Uninstalling removes both.

**A failed install or update leaves nothing behind.** The new copy is made
and checked in a staging folder, then moved into place by renames inside the
plugins folder; a step that fails puts back what the steps before it moved,
so the installed copy and the kept one are exactly as they were, byte for
byte.

**The plugin index.** Customize › Plugins can read an index of plugins you
choose to trust — none is set by default, and **Use HarnessDesk’s index** sets
HarnessDesk's own, `https://harnessdesk.app/plugins.json`. It is a JSON file over `https://`,
or a `file://` path:

```json
{ "plugins": [
  { "id": "word-count", "name": "Word count", "version": "1.2.0",
    "engines": { "harnessdesk": "^1.4" },
    "source": { "kind": "git", "url": "https://example.com/acme/plugins.git",
                "commit": "3f2a9c41d07e5b8a6c1f0e9d2b4a7c6e5f8d1a20", "directory": "word-count" },
    "digest": "sha256:…" },
  { "id": "release-notes", "version": "0.3.1",
    "source": { "kind": "npm", "specifier": "@acme/release-notes@0.3.1" },
    "digest": "sha256:…" }
] }
```

An entry's `name` and `description` are optional. When supplied, they must be
non-empty text of at most 80 and 300 characters, respectively.
An entry with anything wrong refuses the whole index, with where and why. One
made for a plugin API this desk does not provide stays listed, unavailable,
with the reason. The index is read again when Customize › Plugins opens and
on **Check for updates**, so a version it lists since shows up. Installing
from the index goes through the same dialog as any other install, and the package fetched must have the digest the index
lists, or nothing is installed. A plugin installed from the index checks that
index for its updates first.

The **package digest** is `sha256:` and the SHA-256, in hex, of one line per
file and link in the plugin's folder, sorted by path byte by byte: `F <path>`,
a NUL, the file's SHA-256 in hex and a newline for a file; `L <path>`, a NUL,
the link's target and a newline for a link. Paths are relative, with `/`
between parts. The folder's own `.git` and the records an install writes
beside the plugin (`.harnessdesk-source.json`, `.harnessdesk-install.json`)
are left out, so the same package has the same digest wherever it is
unpacked. The plugin's page shows the digest it was installed with.

**The development loop:** install the plugin once by path, then edit it
where it lives with `harnessdesk plugin dev` running in its folder. Each save
is checked, and a save that passes is loaded by the desk:

```
$ harnessdesk plugin dev
Watching /work/plugins/sample for changes. Press Ctrl-C to stop.
No problems found.
✓ Sample plugin: reloaded.
```

Saves are gathered for a quarter of a second, and the folder is read again
after it is copied, so a file written in two steps never loads half written:
a folder that changed while it was copied is read again, and after three tries
the command waits for your next save.

**The manifest is the line.** A save that leaves `harnessdesk.plugin.json`
exactly as you agreed to it reloads with nothing to answer. A save that
changes it loads nothing: the desk opens the same review as **Update from
source**, with what the plugin now asks for, and the command says it is
waiting for you. Agree there and the new code loads; close it and the old code
goes on running, and that manifest is not put to you again.

What the command can reach is narrow. It reloads only a plugin installed by
path from that same folder, compared by real path, so a link elsewhere does
not point it at another plugin. It never installs a plugin, never turns on one
you turned off, and never loads a manifest you did not agree to. It answers
every other case with one line:

| It prints | Because |
| --- | --- |
| `Sample plugin: reloaded.` | the new code is running |
| `Waiting for you in the desk: …` | the manifest changed; the review is open |
| `No plugin on this desk was installed from this folder. …` | install it once by path first |
| `… was not reloaded: … is off …` | turn it on in Customize › Plugins |
| `… the new code did not start. …` | see below |
| `Reload from the command line is off on this desk. …` | see below |
| `No desk is running, so it is only checked.` | it goes on checking, and reloads once a desk answers |

A call that is running when a save lands is not cut short by the copy: the
plugin is stopped as at any stop, so the call fails with that reason rather
than mixing old and new code, and a job behaves as it does when a plugin is
turned off. When the new code fails to start, the old code does not go on
running: the plugin stays stopped, with the reason on its page and in its log,
until a save loads code that starts. When the copy itself is refused (a link
that leaves the folder, a manifest that no longer parses), nothing is
replaced and the old code runs on.

**Reload from the command line** is a switch in Customize › Plugins, under
Developer. A released build has it off; a build run from source has it always
on. With it off, `plugin dev` still checks every save and says the desk did
not reload. The command is one only the command line can use: an agent's
tools and the Lead cannot call it (see
[the decision](decisions.md#a-save-reloads-a-plugin-only-through-the-persons-switch--2026-12-20)).
Each reload is recorded in the plugin's log and in the desk's audit of
commands.

**Update from source**, in the More menu of a path-installed plugin's page,
does the same without the command line. The manifest in your folder is read
and shown, as for a first install; once you agree, the copy is refreshed and
the module reloaded. Either way, imports are cache-busted, so the new code is
really the code that runs.

What is installed is what was shown. The dialog carries back the digest of
the manifest it displayed, the copy is checked against it before it replaces
the installed one, and a manifest that changed in between is refused. That
digest is what the host records as agreed to, and it is the digest a reload
from the command line compares against.

[`examples/browser-plugin`](../examples/browser-plugin) is all of the above as
one working plugin — install it by path and read it side by side with this
guide.

There is no third source for DeepSeek Harness plugins, and that is a decision
rather than a gap: a DSH plugin is a Cordis plugin bound to *DSH's* services —
its tool dialect, its session event log, its agent packages — so it cannot run
on this kernel without reimplementing DSH. DSH plugins run where they were
written to run, in a DSH profile, and HarnessDesk surfaces them the way it
surfaces Codex's. See
[the DSH decision](decisions.md#deepseek-harness-joins-over-acp-and-its-plugins-stay-in-its-own-profile).

### Project settings and pins

A project says which plugins it works with, and how each is set up for it, in
`.harnessdesk/plugins.json` at the top of its checkout, committed with its
code. Another computer that opens the project sees the same list, installs the
same builds and gives them the same settings:

```json
{
  "plugins": {
    "release": {
      "version": "^1.4.0",
      "from": "@acme/harnessdesk-release",
      "digest": "sha256:9f2c…",
      "settings": { "scheme": "App", "track": "beta" }
    },
    "notes": { "version": "^2.0.0", "from": "./tools/notes" }
  }
}
```

Each entry is keyed by plugin id, and every field is optional:

- `version` is a range the installed copy must be in: `^1.4.0`, `~1.4`,
  `>=1.2 <2`, `1.x`, `*`, or several joined with `||`, as npm writes them.
  Hyphen ranges are not accepted. A prerelease is in a range only when the
  range names a prerelease of the same version, as in npm.
- `from` says where **Install** gets it: an npm package name, or a folder
  inside the project written from the project (`./tools/notes`). An absolute
  path, a URL and a folder above the project are refused, so the file means
  the same on every computer and points nowhere else.
- `digest` pins one build. Use the package digest shown on the plugin's
  page. A manifest digest from an older install still works.
- `settings` are the plugin's settings for this project, checked against its
  manifest's `configSchema`, with the schema's defaults filled in.

**Pin to this project**, in an installed plugin's More menu, writes the
installed copy's version as a caret range (none when the manifest's version
is not one, such as `dev`: the digest alone pins it), its digest and where it
came from, and keeps the settings already there. A package installed by a tag or a range
(`@latest`, `^1`) is written at the version npm installed, so `from` still
fetches the build the digest names after the tag moves on.

Customize › Plugins lists what the open project names under **This project**,
each as it stands on this desk: ready, built in, not installed, another
version, another build, or refused, with the reason. A row whose `from` the
desk can use offers **Install**, which opens the same consent dialog as any
install. That install is held to the project: a package with another id, a
version outside the range or a build other than the pinned one is refused
with the reason before anything is copied. Nothing a project names is
installed without that dialog.

The file is held against the installed copy at every tool call. A call in a
project that refuses the plugin (out of range, not the pinned build, or with
settings its schema refuses) is answered with the reason, such as
"Refused in this project (release): 1.2.0 is installed; this project accepts
^1.4.0. See .harnessdesk/plugins.json." The plugin keeps running for other
projects. Only its tools are held: its hooks, context and commands run as
before, because a hook may be a guardrail, and refusing it would weaken what
it guards. A built-in is part of HarnessDesk, so its entry takes only
`settings`, and a project never refuses it. A file that does not read (not
JSON, an unknown field, a link out of the project, larger than 256 KiB, or
in a folder the desk may not read) refuses nothing and gives no plugin its
settings: Customize says what is wrong with it, and `ctx.config` refuses
with the same words.

#### `ctx.config`

A plugin that names `config` in its manifest's `proposedApi` reads its settings
for the folder a call runs in, the same folder `ctx.fs` reads: the project as
it was opened (a subfolder or a linked worktree, for a call admitted to its
checkout), another checkout as it is, and the open project for a command or a
call that belongs to no conversation. In a conversation that has no folder here
it gets the schema's defaults, as with no project open. Its tool calls are held to that folder's file
too:

```js
export const plugin = {
  name: 'release',
  inject: ['tools'],
  apply(ctx) {
    ctx.tools.register({
      name: 'upload_build',
      description: 'Uploads the build for testing.',
      inputSchema: { type: 'object', properties: { build: { type: 'string' } } },
      async execute({ build }) {
        const { scheme, track } = await ctx.config.get()
        // …
      },
    })
  },
}
```

`get()` answers with the project's `settings`, the schema's defaults filled
in. With no project open, or none that names the plugin, it answers with the
defaults alone, and refuses with the missing setting's name when the schema
requires one. A project that refuses the plugin is refused here too, with the
same sentence. Read it in each call rather than once at start: the person can
change the file at any time, and a call in another project gets that
project's settings. The host reads the file for the plugin, so a plugin needs
no file permission to read its settings.

#### Moving a plugin's own project file to `ctx.config`

A plugin that kept its per-project settings in a file of its own, such as a
release plugin reading `.harnessdesk/release.json`, moves them like this:

1. Describe the settings in the manifest's `configSchema`: list the ones the
   plugin cannot work without in `required`, and give the rest a `default`.
2. Name `config` in the manifest's `proposedApi`.
3. Read `await ctx.config.get()` where the plugin read its file, and stop
   reading the file. Drop the `workspace.read` grant if the file was the only
   reason for it.
4. Move the file's contents under `settings` in the plugin's entry of
   `.harnessdesk/plugins.json`, and delete the old file. For one release, a
   plugin may still read the old file when `ctx.config` has nothing for it,
   and say in its output that the file has moved.

What changes for the person: the desk checks the settings before the plugin
sees them, Customize shows a bad value with the schema's message, and the same
file pins the plugin's version and build, so a second computer gets the same
plugin with the same settings.

### What a plugin needs of the computer

A plugin that only works on some systems, or that runs programs it does not
ship, says so in its manifest:

```json
"requires": { "os": ["macos"], "programs": ["xcodebuild", "xcrun"] }
```

`os` takes `macos`, `linux` and `windows` (`darwin` and `win32` are read as
the first and the last). `programs` are names, never paths: letters, digits,
`.`, `_`, `+` and `-`. The host looks each one up on its own PATH. It checks
when the plugin is shown for install, and refuses the install with the reason
("Release needs xcodebuild, which is not on this computer's PATH. Nothing was
installed."); it checks again each time it starts the plugin, which is listed
as failed with that reason and gets no process. `machineMeetsRequirements` in
`@harnessdesk/cordis-host` answers the same question for any machine, given
its platform and a way to look a program up, so a Flow can ask before it puts
a step on one. `requires` grants nothing: the plugin is not given a way to
search the PATH, and running a program still needs `ctx.shell` and the shell
grant. The plugin API moves to 1.5 for this field.

### The built-ins

Fifteen plugins are built in, all written against this same API — with no
privileged path:

| Plugin | Engine | What it adds |
| --- | --- | --- |
| git | `ctx.shell`, `ctx.forge` | status, diff, log; branch context; the "Uncommitted changes" and "GitHub issue or PR" context chips; `git_push`, the PR/comment writes and `pr_thread_settle` through the host's pinned gateway, signed for the conversation's seat and recorded in it; `pr_view`, `pr_checks` and `issue_view` read through `gh`; `pr_threads` reads a PR's review threads through the host |
| files | `ctx.fs` | read and list within the workspace (read-only &mdash; see [the editor-plane decision](decisions.md#writing-a-file-belongs-to-the-editor-plane)); it [offers](#using-another-plugins-tools) `read_file` and `list_directory` to other plugins |
| search | `ctx.shell` | content and filename search, through ripgrep (`rg`) in the workspace |
| task list | — | `todo_write` / `todo_read` for an agent whose runtime has no plan tool of its own; the sidebar's Tasks panel is the app's and is read from the conversation, not from here |
| team | `ctx.team` | shared task board tools and cross-conversation messaging; the "Team board" context chip |
| consult | `ctx.agents` | `ask_agent`: a Flow seat whose role says `ask:` asks another agent one question; the desk opens it hidden, ephemeral and held read-only in the caller's checkout, takes its one answer and discards it. Offered only to such a seat, and refused at call time to anyone else |
| checkpoints | `ctx.shell` | record and list recoverable working-tree snapshots; provide the person's recovery command |
| guardrails | hooks | repeated-identical-call escalation, destructive-command checks |
| web | `ctx.http` | fetch a page as text |
| servers | `ctx.servers` | `server_start`, `server_logs`, `server_stop` and `server_list` |
| computer | `ctx.computer` | inspect and operate desktop apps |
| browser | `ctx.browser` (CDP), `ctx.pictures` | `browser_screenshot` and `browser_steps` with `saveAs`, `picture_compare`, `report_play_finding`, open, look, click, type, hold keys, use touch, run [browser steps](browser-control.md#trying-a-moving-page), read refs, console, network, and any DevTools method |
| iOS simulator | `ctx.ios`, `ctx.pictures` | setup diagnosis, devices, boot, install, launch, terminate, screenshots and input with `saveAs`, open URL, appearance, `ios_app_log`, `ios_crash_reports`, `ios_build`, `ios_screenshots_on` |
| Android | `ctx.android` (adb), `ctx.pictures` | devices, install, launch, screenshot, tap, key, text, logcat, `android_swipe`, `android_drag`, `android_long_press`, `android_pinch`, `android_rotate`, `android_open_url`, `android_terminate`, `android_get_appearance`, `android_set_appearance`, `android_get_font_scale`, `android_set_font_scale` |
| tests | `ctx.shell` | `run_tests` with the framework detected, structured pass/fail; the `/test` command |

Pass the tool invocation scope to `ctx.pictures.save(pngUrl, name, scope)`,
`ctx.pictures.compare(options, scope)` and
`ctx.pictures.report(input, errors, scope)`. The host checks the caller,
resolves picture references and chooses the destination. Both
`picture_compare` and `report_play_finding` accept saved picture ids or names
in `pictures`. Use an id if a name repeats within the conversation.
The capability accepts no path.

The built-in server tools call `ctx.servers.manage(request, scope)` with the
tool’s invocation scope. The service checks the manifest’s `shell` grant on
every call and verifies the calling plugin and conversation. The host supplies
the folder and the same sandboxed process provider a terminal would use.
The plugin receives only data. The service runs in the host kernel and has
no bridge for installed plugin processes.

The `start` action accepts `name`, `command`, `readyPattern` and `timeoutMs`.
The shell gets a free loopback port in `PORT`. A printed loopback URL or a
match for the optional regular expression signals readiness. A match alone
uses the assigned port on 127.0.0.1. The wait defaults to 60 seconds and is
capped at 180 seconds. A timeout stops the group. The `logs` action filters
the last 64 KiB of plain text before taking the requested line count.
The `list` action reports ownership. Only the starting conversation can
use `stop` on that name. A new start after exit is an explicit retry.

`pr_create` uses the upstream to check for unpublished commits only when it
names the current branch on `origin` (or the first remote when there is no
`origin`). With no upstream, or one naming another branch such as
`origin/main`, it reads the current branch's published copy on that remote
instead. A missing copy or commits ahead of or behind it refuse creation;
the tool never pushes or changes the upstream.

`pr_merge` is deliberately head-bound. It requires the pull request `number`
and the reviewed full `head` commit (40 or 64 lowercase hexadecimal characters),
accepts an optional `method` of `squash`, `merge` or `rebase`, and defaults to
`squash`. The forge call uses `--match-head-commit`, so it refuses instead of
merging if the branch moved after review. Before merging, it reads the rules
and classic protection summary for the pull request's base branch and unions
their required checks. A required check's newest run must be complete with a
`success`, `skipped` or `neutral` conclusion; when GitHub identifies the
required app, only a run from that app counts.
Only an explicit allowlist of rule types known not to gate on CI is ignored;
any other rule type makes the requirements unreadable and keeps the every-check
fallback.
Missing, pending or failed required checks refuse the merge, while other
check-runs are ignored. If the requirements are absent or cannot be read, the
tool falls back to the earlier conservative rule: every check-run on the commit
must be green, and no check-runs or unreadable CI state refuse. Use `pr_checks`
to watch CI, then retry once it is green. Only a seat at the `merge` ceiling may
reach the tool.

### What not to build

Check whether the runtime already does it. Codex has its own sandboxed shell,
patch application, and background terminals; a plugin reimplementation would be a
worse duplicate competing with the real thing. Build what the runtime lacks, or
what should work identically across every runtime.

### Testing plugins

Load the plugin into a real kernel. Testing `apply` directly misses the case that
matters — a plugin that works in isolation and registers nothing under the
permission gate.

```ts
const kernel = new ExtensionKernel()
await kernel.load(githubPlugin)
await settle()

const tool = kernel.list('tool').find((t) => t.name === 'list_issues')!
const result = await kernel.invokeTool(tool.id, { repo: 'openai/codex' }, {})
```

`packages/plugins/test/plugins.test.ts` is the working reference.

A plugin made with `harnessdesk plugin new` carries this test already
(`plugin.test.js`, run by `node --test`): it loads the plugin through
`loadInstalled` into a real `ExtensionKernel` and runs the example tool. The
host package is private to HarnessDesk, so that part of the test runs where
`@harnessdesk/cordis-host` resolves from the plugin's folder, such as a
HarnessDesk checkout, and reports itself skipped elsewhere.

#### The test kit

An in-process kernel answers whether the plugin registers what it should. It
does not answer whether the plugin works the way a person will run it:
installed, in a process of its own, with the permission gate between it and
the machine. `@harnessdesk/plugin-testkit` (`packages/plugin-testkit`) does.
`startKit` starts the real plugin host with a scratch git checkout as its
workspace. `kit.load(path)` installs the plugin through the installer, as
**Add plugin** does, and starts it confined (on Node 26 and later, where the
runtime can confine it). From there the test plays everyone the plugin talks to:

- **The agent.** `kit.callTool(name, args)` calls a tool the way an adapter does,
  resolving it by name, running `preToolUse` hooks first and `postToolUse` hooks
  after. `kit.agent()` is a conversation of its own, and every call it makes is
  kept in its `transcript`.
- **The person.** A step that waits for a person (an `action` or
  `requiresApproval`) is decided by the host before the plugin runs it, as in
  the app. `consent` answers `'yes'`, `'no'` or `'observe'`, or a function of the
  question. With no answer the step is refused. `kit.consent.asked` keeps every
  question with its sentence and action.
- **The programs.** A program `ctx.shell` or `ctx.programs` runs by name can be scripted with
  `programs: { xcodebuild: (call) => ({ stdout: '…' }) }`. A function that
  returns nothing marks the call unexpected, and one that takes a second
  argument gets the variables the program ran with. A program with no script runs for
  real (git does, in the scratch checkout). `kit.ran` lists the scripted calls
  and `kit.unexpected` the unscripted ones. A program run by an absolute path
  cannot be scripted, so run it by name.
- **The services.** `services: { 'api.example.com': (request) => ({ json: { … } }) }`
  answers what the plugin sends there, with a `status`, `headers` and a `body` of
  text or bytes, or `json`. A request reaches the script after the host allowed
  it and signed it, so `request.headers` and `request.url` hold the key the host
  added, and `kit.requests` keeps each one. A function may take its time: Stop
  and the time limit end the request it has not answered. A function that throws is a
  service that could not be reached, and one that returns nothing marks the
  request unexpected (`kit.unexpectedRequests`). A host with no script is
  refused, so no test reaches a real service by accident; a server the test
  runs on this machine is reached as usual.
- **The person's secrets.** `kit.load(path, { secrets: { images: 'a stand-in key' } })`
  enters a secret as the person would in the plugin's settings, by the name the
  manifest declares; a kind with more than a token takes the fields its form
  asks for. `kit.secret(id, name, null)` takes one away again.
- **Other agents.** `agents` is a recording of what `ctx.agents.ask` answers, in
  order. An ask the recording does not have is refused.
- **Other plugins.** A plugin that [uses another's tools](#using-another-plugins-tools)
  is loaded beside it: `kit.load` both, in either order. A stand-in will do, with
  the same id and `offers` and tools that answer what the test needs. The question
  a step puts has the caller in `kit.consent.asked[0].callingPlugin`.

What the manifest does not grant is refused at the gate exactly as in the app,
and the refusal is the tool's answer:

```js
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resultText, startKit } from '@harnessdesk/plugin-testkit'

test('archiving waits for a person, and the archive is never uploaded', async (t) => {
  const kit = await startKit({
    checkout: { files: { 'VERSION': '1.4.0\n' }, remote: ['main'] },
    programs: { xcodebuild: (call) => call.args.includes('archive') ? { stdout: 'ARCHIVE SUCCEEDED\n' } : undefined },
  })
  t.after(() => kit.dispose())
  await kit.load(new URL('..', import.meta.url).pathname)

  assert.equal((await kit.callTool('release_archive')).ok, false)       // nobody answered
  kit.consent.answer('yes')
  assert.match(resultText(await kit.callTool('release_archive')), /archived/)
  assert.ok(kit.ran.every((call) => !call.args.includes('-exportArchive')))

  const write = await kit.callTool('release_notes', { text: 'Fixes' })   // no workspace.write
  assert.match(resultText(write), /Permission denied: workspace\.write/)
})
```

A job runs in the plugin's process too. `kit.startJob(kind, input)` starts it
the way an agent does, `kit.settled(id)` waits for it to end, and
`kit.stopJob(id)` stops it as the person would. `kit.artifacts({ job })` and
`kit.readArtifact(id)` read what it made. Panels are read with `kit.panels()`,
which holds the data the plugin last sent, and `kit.press('Publish')` presses the
button of that name: it answers whether what the button does ran, why not, or
the job it started. A command that waits for the person is put to `consent`, as
a tool's step is.

`kit.page(id)` opens the plugin's [own page](#a-screen-of-its-own) without a
browser. The page's HTML and scripts do not run: the test does what they would.
`page.app` is what a page gets from `HarnessDesk.connect()`, and what it sends
passes the desk's own checks on its way to the plugin:

```js
const page = await kit.page('acme-render')
const { reference } = await page.app.call('render', { file: 'launch.json' })
const video = await page.get(page.app.artifact(reference))                    // a Response, as the page's own fetch gets

await assert.rejects(page.app.run('publish'), /only just after you press/)   // no press, no question
kit.consent.answer('yes')
assert.equal(await page.press(() => page.app.run('publish', 'launch cut')), true)
```

`page.desk({ scheme: 'dark' })` and `page.desk({ online: false })` change what the
page hears through `onDesk`, `page.get(address)` loads a file of the page's folder
as the page would, and `page.closed` says why the desk closed it, if it did. After
`page.close()`, whatever `page.app` still waits for rejects. What
only a browser shows, such as the layout, needs the app.

`agent.tape()` turns a sitting into a recording, and `agent.replay(tape)` plays
it back and names each answer that moved. One kit runs at a time in a process,
and `kit.dispose()` stops the plugin's process and removes the scratch folders.
Register it with `t.after` as soon as the kit starts. A kit left running keeps
its plugin's process alive, and with it the test file's.

Like the host, the kit is private to HarnessDesk and is not published. A
plugin kept elsewhere uses it from a HarnessDesk checkout pinned to the release
it targets, after `pnpm run build:node`, by resolving the package from there
(`packages/plugin-testkit/test/kit.test.ts` is the reference, on a sample
plugin that does one of each thing). The kit needs no network, account or
agent of the machine's.

`@harnessdesk/plugin-types` (`packages/plugin-types`) is the API as declarations
alone: `HarnessContext`, `HarnessPluginModule`, `HarnessPlugin` and
`PluginManifestFile`, written from `packages/cordis-host/plugin-api.md` by
`pnpm plugin-api` and versioned with `PLUGIN_API_VERSION`. A plugin typed
against it is typed against exactly what that version promises, and the
report's `--check` reads the package back with the report's own reader to hold
it to that. It holds no code and is not published either.

Every built-in plugin is held to the outside path the same way:
`node script/plugins-out-of-process.mjs` packs each one with `plugin pack`,
installs it from the `.tgz` into the kit's host, and requires it to come up
confined with the same tools and contributions it has in process. CI runs it as
**Built-in plugins out of process** whenever a change touches that path.

## Writing a runtime adapter

An adapter turns one coding agent — a CLI, a server, an ACP peer — into an
`AgentRuntime` the rest of HarnessDesk can drive. The host, the wire protocol
and the renderer are already written against that interface; an adapter adds a
backend without touching any of them. The ACP adapter is written against this
guide rather than beside it: anywhere the guide proves insufficient, it gets
fixed in the same commit as the code that found the gap.

### Ground rules

1. **Speak to the host through `@harnessdesk/protocol`.** Backend clients and
   transport helpers stay inside the adapter; never import another adapter or
   a layer above it. Tests may use `@harnessdesk/adapter-testkit`.
2. **Never leak your backend's vocabulary.** Whatever your agent calls a
   thread, a profile, or a plan stays inside your package. The moment a caller
   needs your names, your mapping layer is incomplete.
3. **The interface says what you *can* do; capabilities say what you *do* do.**
   Every optional feature is declared in `RuntimeCapabilities`, and the UI
   hides what you do not declare. Throwing "not supported" from a declared
   capability is a bug; being asked for an undeclared one is the host's bug.
4. **A hang is worse than an error.** Every call either resolves, rejects, or
   is explicitly cancellable. If your backend can wedge, supervise it.

### The minimum viable adapter

Implement `AgentRuntime` (see `packages/protocol/src/runtime.ts`, which
documents every member):

- `info` — id, name, `capabilities`, and `presentation`. Presentation is how
  the shell talks *about* you: sign-in command, where history comes from, what
  skills are called. Fill it honestly; the shell renders these words verbatim
  and invents none of its own.
- `start` / `dispose` / `health()` / `onHealthChange` — lifecycle. `health()`
  drives the first-run screen: when your binary is missing, return
  `unavailable` with a `message` and a `remediation` a person can paste into a
  terminal.
- `subscribe` — one stream of `AgentEvent` for every session you own. The host
  demultiplexes by session id; you never track subscribers.
- `listModels` — returns `ModelInfo[]` for the model picker.
- `listSessions` / `searchSessions` / `readSession` — history. Read through to
  your backend's own store if it has one; a session started outside
  HarnessDesk should still appear.
- `createSession` / `resumeSession` / `forkSession` — return an
  `AgentSession`: `settings()`, `send`, `steer`, `interrupt`,
  `respondToApproval`, `options()`, `setOption`, `setTitle`,
  `updateSettings`, and `close`.
- `archiveSession` / `deleteSession` — history lifecycle, required even when
  you keep no archive: they are only called when `capabilities.archiveHistory`
  / `capabilities.deleteHistory` say so, and a runtime that declares no
  archive may throw from `archiveSession`.
- `getAccount` / `getRateLimits` — return empty rather than inventing: an
  account-less runtime returns `{ accounts: [], signInMethods: [] }` and
  declares `capabilities.account: false`.

Model everything your backend streams as `AgentEvent`s and let
`packages/protocol`'s reducer fold them; do not keep a private copy of session
state the reducer cannot reproduce.

### Options: the capability surface

Anything a user can set per conversation is a `ConfigOption` — a select or a
boolean with a `category` that decides where the renderer draws it (`model`,
`thought_level`, `mode`, `_permissions`, `other`). The rules:

- `options()` declares the whole list, including each option's `currentValue`.
- After any change, **re-declare the whole list**. Dependencies between
  options (a model narrowing its reasoning levels) are expressed by what the
  new list contains, never by rules the renderer would have to know.
- Refuse wrong values with `refuseOptionValue`'s wording; never half-apply.
- A restriction (managed config, plan limits) is a **disabled choice with a
  reason**, not a missing choice. Absence is indistinguishable from a bug.
- Implement `defaultSessionOptions(cwd, values?)` if you can say what a *new*
  session would start with — that is what gives the composer a model picker
  before any session exists. The `values` are the user's draft picks; apply
  them and re-declare, with the same refusals a live session would give.

### Optional surfaces

Declare the matching capability in `RuntimeCapabilities` for each surface you
implement:

| Surface | Capability | What it is |
| --- | --- | --- |
| `login` / `cancelLogin` / `logout` | `account` | Sign-in flows the shell can drive (`browser`, `deviceCode`), collect a pasted secret for (`apiKey`, kept by the credential broker and never sent back to the renderer), or only describe (`external`). Completion arrives as an `account/loginCompleted` event, never a return value. |
| `files` (`RuntimeFiles`) | — | Your backend's own view of the filesystem, used for `@` search and reads. **It is a view, not a sandbox**: the host confines paths to open workspaces before your code sees them. |
| `processes` (`RuntimeProcesses`) | — | Sandboxed interactive processes, if your backend can host them. The host builds its terminals on this. |
| `tasks` (`RuntimeTasks`) | `backgroundTasks` | The agent's long-running background tasks that outlive the turn. See [background tasks](background-tasks.md). |
| `extensions` (`RuntimeExtensions`) | `extensionStore`, `mcp` | Your backend's plugin catalogue, app directory, MCP servers, config import. HarnessDesk runs no store of its own. |
| `rollback` / `compact` / `setMemoryMode` / `review` | `undo`, `compaction`, `memory`, `review` | Conversation verbs. |
| `listSkills` / `setSkillEnabled` / `listHooks` | `skills`, `hooks` | Reusable instructions and configured hooks. |
| `AgentSession.setTitle` / `AgentSession.setGoal` | `nameHistory`, `goals` | A conversation's name and its standing objective. `setTitle` is a required session member; `nameHistory` says whether the name reaches the runtime's own history. `archiveSession` / `deleteSession` (required, above) are gated the same way by `archiveHistory` and `deleteHistory`. |
| `RuntimeInfo.grantControls.write` / `AgentSession.writeRoots` / `AgentSession.standNarrowed` | — | How a limit on the folders a conversation may change is held on this runtime, and read back from the agent. See [Holding a conversation's folders](#holding-a-conversations-folders). |

Declare `pluginTools: true` when HarnessDesk's plugin tools reach this runtime's
sessions via the tool gateway.

Declare `instructions: true` when a standing instruction the desk hands the
agent reaches it through the agent's own instruction layer — Codex takes it as
`developerInstructions` on every thread verb; an ACP bridge that declares
`instructions` in its `initialize` `_meta.harnessdesk` reads it from
`session/new`'s and `session/load`'s `_meta.harnessdesk.instructions`. The desk
never puts the sentence in the person's message; an agent with no such layer
hears it only as the tool server's own `instructions`, if it accepted one — and
an agent that declares the capability is answered nothing there, so it never
hears the sentence twice.

### Holding a conversation's folders

A person can limit a conversation to the folders it may change. The host keeps
the list and never takes an agent's word that it was kept: the details panel
calls a list *held* only where the host read the agent's own report of it back,
and *asked, not held* everywhere else, with the reason
([decisions.md](decisions.md)). A runtime that declares nothing is asked for
good. The host still decides for its conversation: no rule approves a command,
a permission or a file change there, and a change outside the list is refused.
Nothing is set on the agent that you did not declare.

To hold a list, an adapter does four things.

1. **Declare how**, as `RuntimeInfo.grantControls.write` (a `GrantControl`):
   - `settings` — the settings the list means nothing without, set on the
     session and read back the way a ceiling's are. Codex sets the approval
     policy to `on-request` and the reviewer to the person. A refused setting
     or a different value in the readback leaves the list asked, with the
     reason. Empty when there are no required settings.
   - `how` — one line, in the person's words, of what holds the list. It is
     what the panel shows under Held. Say only what a sitting with the real
     agent measured; a guard the agent's documentation promises is not a
     measured one ([the probes](../script/probe/README.md) say what was).
   - `includesCwd` — true when the list must contain the conversation's own
     folder. A list that does not is read as asked, not held.
   - `folderOff` — what turning one folder off does for this agent. It is the
     one sentence about a folder that the adapter writes: the panel shows it
     once, beside the folder switches, and writes every other word itself, so
     no string in an adapter's controls names the agent.
2. **Be told the list when the conversation opens.** Codex takes it as
   `runtimeWorkspaceRoots` on its thread verbs. An ACP bridge declares
   `_meta.harnessdesk.writeRoots: true` in its `initialize` reply, receives the
   list in `_meta.harnessdesk.writeRoots` of `session/new`, `session/load` and
   `session/resume`, and answers with the folders it applied in the same place
   of the reply. What the adapter was told is never evidence that it holds
   them.
3. **Report what the agent itself holds**, by implementing
   `AgentSession.writeRoots()`. It returns a `WriteRootsReadback`: the `roots`
   the agent says it may change now, taken from the agent and never from the
   list the host sent; `temporary`, when it also writes its temporary folders;
   `helpers`, which is `none` when the agent starts no helpers, `kept` only
   when it is proven that what it starts keeps these folders, and `unknown`
   otherwise; `why`, set when it cannot say, which makes the list asked with
   that reason; and `queued`, set
   while the folders it was told wait for its next turn, which makes the list
   asked whatever else is true until the host reads again at the end of a
   turn. The host holds a list only when every folder the agent reports lies
   inside it, once each is resolved on disk, `why` and `queued` are unset and
   `helpers` is not `unknown`. An adapter with no `writeRoots()`, an error, or
   an answer later than ten seconds is asked.
4. **Stand down when told.** An adapter that answers requests itself, such as
   a read the ceiling allows, implements `standNarrowed(narrowed)`. The host
   calls it whenever what it stores for the conversation changes: `true` and
   the adapter answers nothing on its own from then on; `false` and the limits
   are gone, but the adapter is not turned back to what it was before, so a
   setting that lets the agent act without asking stays where it is and is
   the person's to choose again. Do not work this out from what the adapter
   was told before.

### Conformance

`packages/adapter-testkit` is the contract in executable form. Run it
unmodified:

```ts
import { describeAdapterConformance } from '@harnessdesk/adapter-testkit'

describeAdapterConformance('my-adapter', {
  create: () => new MyRuntime(),
  sessionOptions: { cwd: '/workspace' },
  // Name a boolean option the suite may toggle, if your defaults require one:
  // runtimeToggle: 'feature.flag',
})
```

The suite is also run by the host's deliberately un-Codex-shaped fake runtime,
which is what stops "works with the testkit" from decaying into "shaped like
Codex". If your adapter cannot pass a case without modifying the testkit, the
bug is in the testkit or in `protocol` — fix it there, in the same commit, and
say why.

Test against a **scripted fake of your backend as a real child process**, not
against mocks of your own transport layer: the fake-codex fixture
(`packages/adapter-codex/test/fixtures/fake-codex.mjs`) is the pattern —
golden responses, real stdio, real process exits.

### Registration

Registration happens in `packages/server/src/bootstrap.ts`:

```ts
host.register(new MyRuntime({ logger: logger.child('mine') }))
```

That file is the single exemption from the layering rules — the wiring point
where concrete runtimes are chosen. Everywhere else, your adapter is invisible
behind `AgentRuntime`.

### Checklist before calling it done

- [ ] `pnpm verify` green, including the layering rules
- [ ] Conformance suite passes unmodified
- [ ] `health()` gives a useful first-run message with your binary absent
- [ ] Every capability you declare works; every one you don't is `false`
- [ ] Kill your backend mid-turn: the turn fails with a message, nothing hangs
- [ ] The word for your backend appears nowhere outside your package and
      `bootstrap.ts`
