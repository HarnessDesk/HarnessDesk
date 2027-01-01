# Plugin isolation

How HarnessDesk runs code that someone else wrote, and what you can rely on
when it does.

This page is for three readers:
- someone deciding whether to install a plugin;
- an author writing one;
- a contributor adding a capability to the plugin API.

The [authoring guide](extending.md) explains what a plugin can contribute.
This page explains the boundary the plugin runs behind.

> **Status.** All six layers are built. The sixth, an operating-system
> sandbox around each plugin process, is in place on macOS and not yet on
> Linux or Windows. The [Delivery](#delivery) table says which parts are in
> place.

## Words used here

- **Host.** The HarnessDesk process that owns your conversations, windows
  and credentials.
- **Plugin process.** The process one installed plugin runs in.
- **Pipe.** The private channel between the host and one plugin process
  (that process's standard input and output).
- **Plane.** One kind of service the host offers plugins: files, network,
  shell, the browser, the editor, the team board, the forge (pull requests
  and their record), devices.
- **Manifest.** The `harnessdesk.plugin.json` file in a plugin's package. It
  declares the plugin's id and the permissions it needs.
- **Snapshot.** A plugin process's report of what its plugin registered:
  its tools, hooks, context providers, commands and panels.
- **Lease.** The host's record of one call it made into a plugin (defined
  under [layer 3](#3-the-host-holds-the-authority)).

## The short version

**Every installed plugin runs in a process of its own,** and the host talks to
each process over that process's own pipe.

The host never asks a plugin who it is, what it may do, or which conversation
it is working for. It already knows all three:
- **who it is:** the pipe the request arrived on;
- **what it may do:** the manifest the person agreed to when they installed
  the plugin, which the host recorded;
- **which conversation:** the host started the call the plugin is answering.

A plugin uses the machine through the capabilities the host serves it:
`ctx.fs`, `ctx.http`, `ctx.shell`, the browser and the rest. The host checks
each one against that plugin's recorded permissions, at the moment of use.
Once the runtime is confined ([layer 5](#5-the-runtime-is-confined)), the
plugin process has no file, network or process access of its own, so those
capabilities are the only way in. On macOS the operating system holds it to
the same answer from outside the process
([layer 6](#6-the-operating-system-holds-the-process)).

**Built-in plugins** run in the host process on the same API, and are held to
their manifests the same way. They ship with the app and are reviewed with
it, which is a different kind of trust from code a person installs.

```
                      ┌──────────────────────── host process ──────────────────────────┐
                      │                                                                 │
  agent / person ───► │  extension host                                                 │
                      │   ├── built-in plugins (in process, same API, same checks)      │
                      │   ├── plugin records   id → consented manifest, grants, config  │
                      │   ├── leases           live calls the host started, per plugin  │
                      │   └── capability broker  fs · http · shell · browser · editor   │
                      │                          team · forge · ios · android           │
                      │        │                 │                  │                   │
                      └────────┼─────────────────┼──────────────────┼───────────────────┘
                         pipe A│            pipe B│            pipe C│
                      ┌────────▼──────┐  ┌───────▼───────┐  ┌───────▼───────┐
                      │ plugin A      │  │ plugin B      │  │ plugin C      │
                      │ own process   │  │ own process   │  │ own process   │
                      │ (confined:    │  │ (confined:    │  │ (confined:    │
                      │ no fs, net or │  │ no fs, net or │  │ no fs, net or │
                      │ spawn)        │  │ spawn)        │  │ spawn)        │
                      └───────────────┘  └───────────────┘  └───────────────┘
                       each inside the operating system's sandbox, on macOS
```

## What it promises, and what it does not

The promises come in two kinds:
- **What the host will do for a plugin.** These hold for every plugin,
  confined or not.
- **What a plugin can do without asking the host.** This is bounded only as
  far as the confinement reaches.

### What the host will do: holds for every plugin

1. **The host never acts for one plugin on another's request.** A request is
   attributed to the pipe it came from. Nothing a plugin writes into a
   request changes that. The one thing a plugin can have another do is run a
   tool that plugin offers and the person agreed to
   ([a call to another plugin](#a-call-to-another-plugin)).
2. **The host never grants more than the person agreed to.** At install, the
   host records the permissions the person saw and accepted. It checks every
   call against that record. It refuses to start a plugin whose manifest has
   changed since, until the person agrees again. A permission a plugin
   reports about itself, or exports from its code, counts for nothing.
3. **The host acts for a conversation only while it is calling the plugin
   for that conversation.** Team, forge, browser and device actions ride a
   lease. The lease belongs to the plugin's own pipe and ends when the call
   ends.
4. **The host never shows one plugin another's work.** The host sends each
   call, and each lease, down the pipe of the plugin it is for, and no
   other. A tool used by another plugin hands that plugin its answer, as it
   would an agent.

### What a plugin can do without asking

5. **A failing plugin fails alone.** A crash takes down one process. So does
   a call that overruns its deadline, a process that goes over its memory
   limit, and one that stops answering while it has nothing to do, because
   the host stops the process from its own side. The other plugins keep
   working, and the host restarts the failed one with backoff.
6. **A confined plugin cannot reach the machine except through the host.**
   Under [layer 5](#5-the-runtime-is-confined), the plugin process cannot
   open files, connect to the network, start programs or load native code on
   its own. On macOS, [layer 6](#6-the-operating-system-holds-the-process)
   has the operating system refuse the same things, so the promise does not
   rest on the runtime alone.

### What it does not protect

- **A granted permission is real power.** A plugin granted `shell: true` can
  run programs as you. One whose grant names its programs can run only those,
  but what they go on to start is theirs. One granted `workspace.write` can change your
  checkout. One granted `browser` drives a browser, which can open the files
  your account can read. Isolation makes sure a plugin gets *only* what it
  was granted. It does not make a broad grant safe. Read what a plugin asks
  for before you install it.
- **Confinement is a seat belt, not a vault.** Layer 5 uses Node's permission
  model. Node documents that model as protection against *accidental* reach,
  not as a guarantee against code written to escape it. A plugin that
  escapes it, or that runs where no confining runtime was available, has
  your user account's own access to the machine:
  - it can read other plugins' files;
  - it can signal other processes you own;
  - it can change files the host does not check.

  Promises 1–4 still hold, because they concern what the host does, but
  promise 6 does not. On macOS, layer 6 holds a confined process from
  outside it, so this applies there only to a plugin whose runtime cannot
  run under the sandbox, and its stats say so. On Linux and Windows there is
  no such layer yet (see [Delivery](#delivery)).
- **The sandbox starts from the system's own base.** Layer 6 builds on the
  base profile macOS gives every sandboxed process: the system's libraries,
  settings files and the system services they talk to. It narrows files,
  the network, programs and signals; it does not narrow that base. It also
  lets the process see that the folders above its grants exist, without
  listing them, and lets Node's module loader read the `package.json` files
  in the folders above the plugin's directory, which the loader reads to
  decide how to load the plugin's files.
- **The consent record is out of a confined plugin's reach, not out of
  yours.** It lives beside the plugins directory, not in any plugin's own
  files, and it catches a manifest that changed without the person agreeing:
  by hand, by a tool, or by a plugin editing its own. A confined plugin can
  write no file of its own, so it can rewrite neither its manifest nor the
  record. An unconfined one, or any other program running as you, could.
- **Signals are guarded by the plugin process, not by Node.** `process.kill`
  is outside Node's permission model. So before any plugin code loads, a
  confined process locks it down to signal only itself (asking whether a
  process exists, signal 0, still works). This holds only while the
  permission model holds, like the rest of layer 5. Under layer 6 the
  operating system refuses a signal to any other process, signal 0
  included.
- **Links inside a package.** Node follows a symbolic link wherever it
  leads, even past the paths a process may read. So the installer refuses a
  package with a link that leads outside it; a link that stays inside is
  copied as written. The host looks again before every start, restarts
  included, so a copy installed before that check, or a link placed into a
  plugin's directory since, keeps the plugin from starting. A link placed
  while the plugin runs is found at its next start.
- **Everything runs as your user account.** Plugins never run as a separate
  user. What is sensitive stays out of their reach by keeping it in the
  host: plugin processes get an environment built from scratch, and
  credentials never leave the host.
- **CPU time, disk use and timing channels are out of scope.** The host caps
  each plugin process's memory and stops one that no longer answers while it
  has nothing to do, as [Lifecycle](#lifecycle) says. It does not cap the
  CPU time a plugin uses while it answers, nor the disk it fills through the
  capabilities it was granted.

## The layers

Layers 1–4 decide what the host will do. Layers 5 and 6 limit what a plugin
can do without asking: layer 5 from inside the process, layer 6 from the
operating system.

### 1. One process per plugin

Each enabled installed plugin gets one process. That process loads exactly
one plugin, from its installed directory, and refuses to load a second.

- **Started:** when the host starts, for each enabled plugin, in parallel;
  and when a plugin is installed or enabled. A plugin's contributions exist
  only once its code has run, so the host cannot wait until a tool is first
  called.
- **Restarted:** after a crash, on the backoff in [Lifecycle](#lifecycle).
- **Held to limits:** a memory limit, 1 GB unless the host says otherwise,
  and an answer heartbeat. Both are in [Lifecycle](#lifecycle). The runtime
  gets a heap limit of the same figure, so a plugin that fills its heap
  stops at the limit even between the host's readings.
- **Stopped:** when the plugin is disabled or uninstalled, and when the host
  shuts down. A disabled plugin has no process, and costs nothing.
- **Fresh environment:** the process gets an environment built from a short
  allowlist:
  - the variable that makes the desktop binary run as plain Node;
  - the plugins directory;
  - locale, time zone and the temporary directory.

  Not even the search path, home or proxy: since
  [layer 4](#4-capabilities-are-served-not-handed-over) the host serves the
  plugin's files, network and programs, and the programs `ctx.shell` and
  `ctx.programs` start get those variables from the host. A process never inherits the host's
  environment, so a token the host was started with does not reach plugin
  code. `NODE_OPTIONS` is never passed.
- **No sharing between plugins:** each process has its own kernel, module
  graph and timers. Plugins that need to cooperate do it through the host's
  planes (the team board, the forge, the editor), where each side is
  attributed.

### 2. The channel is the identity

The host keeps one record per plugin process. The record holds:
- which plugin it is;
- which pipe it uses;
- the calls open on it;
- its restart state.

A message read from a pipe belongs to that record's plugin, and that is the
only identity it has.

The consequences:

- **The pipe decides who is asking.** When a request names a plugin, for
  instance in the scope of a team or forge call, the host replaces the name
  with the pipe's own.
- **Contribution ids are namespaced per plugin** (`plugin:<id>:<n>`). Every
  tool, hook, context provider and command names the process that answers
  it, and two plugins can never shadow each other.
- **The host names the instance.** A process numbers its own plugin
  instances, and a plugin can write any number into a frame. So the instance
  id everyone else sees (`<id>#installed`) is the host's, the same in every
  process the plugin runs in, and the one team and forge calls are attributed
  to.
- **A snapshot is checked against its own record.** The host keeps only the
  contributions of the plugin on that pipe, and only those its permissions
  allow. A panel, for instance, needs `ui.contribute`. Each kept entry is
  stamped with the host's own copy of the plugin's identity and permissions.
- **So is every event.** Events go straight to Settings and the window, which
  key plugins and contributions by instance id. An event about any plugin but
  the one on the pipe is dropped. One about its own plugin is held to the
  same rules as a snapshot, and a log line is the plugin's own, whatever owner
  it names. A frame of the wrong shape, an event with no plugin in it say, is
  dropped: it is that process's mistake, and never the host's to crash on.
- **And every request.** A plugin can skip its `ctx` services and write a
  request frame itself, so the host checks each one against the grants it
  holds before any engine sees it. An `editor/*` request needs `editor`, plus
  `workspace.read` to show or mark a file and `workspace.write` to change one,
  and a change is refused while an agent's tool call, or a job an agent
  started, runs in that process: the frame cannot say who asked, and an
  agent's edits belong to its own runtime and its own approval.

### 3. The host holds the authority

Three questions decide whether an action is allowed. The plugin answers none
of them:

| Question | Answered by | Never by |
| --- | --- | --- |
| Which plugin is asking? | the pipe the request came in on | a field in the request |
| What may it do? | the permissions recorded when the person agreed to the manifest, plus any grant they gave in Settings | the manifest as it is on disk now, the snapshot, or the plugin's exports |
| For which conversation and checkout? | the lease the host opened when it started the call | a scope the plugin names |

**The consent record.** When the person installs a plugin, they see what its
manifest asks for, and the host records exactly that, outside the plugins
directory. An update is an install: the person sees the new manifest, and
their agreement replaces the record. "Exactly that" is held by a digest: the
dialog that showed the manifest passes its digest back with the install, the
copy is checked against it before it replaces the installed one, and the
record keeps the digest of what was shown, never one read from the copy. A
source that changes between the dialog and the click is refused, and the
installed version stays as it was. At every start, the host reads the
manifest again and compares. If it no longer matches the record, the plugin
does not start. Settings lists it as failed, saying its manifest changed
since it was installed; installing it again shows the person the new manifest,
and their agreement replaces the record. Plugins installed before the record
existed are recorded the first time they start.

Simulator authority is checked against the record more often than that.
Each time the host hands a call simulator access, it compares the manifest
with the record again, so a manifest changed while the plugin runs loses
`ctx.ios` at once, not only at its next start. Because a process holds one
plugin, the grant is that plugin's alone: a neighbour installed without it
neither blocks nor widens it.

**A lease** is the host's record of one call it made into a plugin. It
holds:
- the conversation;
- the checkout the host admitted for it;
- who started the call, the *actor*: an agent calling a tool, a person
  running a command, or the host resolving context;
- a cancellation signal;
- the call's deadline.

**How a lease works:**
- **Opened, then closed.** The host opens a lease before it sends the call
  and closes it when the answer arrives, or when the call times out or is
  cancelled.
- **Scoped to one pipe.** A lease's id means something only on the pipe it
  was opened for. A plugin may serve several calls at once, so a capability
  request names the lease it belongs to. An id from another pipe is refused.
- **Its name outlives it.** What a call left running goes on asking under the
  lease's name. A file, network or shell request is then served where the call
  was, in its checkout and held to the same grants, and never in the open
  workspace because the call is over. A job it starts belongs to the same
  conversation. A plane that acts for a conversation refuses it.
- **The source of every scope.** The conversation, checkout and actor of a
  team, forge, browser or device action come from the lease. If a request
  names a different conversation, it is refused.

**Calls outside a lease.** A plugin's code also runs when no call is open:
- while it starts;
- in the timers it set by itself;
- when it is reconfigured.

Planes that need no conversation work there. These are files in the open
workspace, the network, the editor and the workspace's name and branch.
Planes that act for a conversation are refused: the team board, the forge,
the browser and devices.

### 4. Capabilities are served, not handed over

Inside a plugin process, these are thin stubs:
- `ctx.fs`, `ctx.http` and `ctx.shell`;
- `ctx.browser` and `ctx.editor`;
- `ctx.team` and `ctx.forge`;
- `ctx.ios` and `ctx.android`.

Each call becomes a request on the plugin's pipe. Files, network, shell and
Android devices share one request, `capability/call`, whose body says which
(`{ kind: 'fs', method: 'read', path }`, `{ kind: 'http', url, init }`, and
so on); the others have a request each. The host reads every field of the
body before anything runs, and refuses one it cannot read. The host's
capability broker answers it:

1. **Identify** the plugin by the pipe, and the lease by its id on that pipe.
2. **Check** the permission against the plugin's record, at the point of
   use. For files and shell, this includes the checkout the lease admitted
   and the symlink rules described in [extending.md](extending.md#permissions-and-isolation).
3. **Do the work** in the host, with the host's own implementation. These
   are the same functions the built-in plugins use.
4. **Answer** on the same pipe, within the lease's deadline. While a slow
   host operation runs, the lease's deadline waits for it, so the plugin is
   not timed out for waiting on the host. Booting a simulator is an example.
   Every such operation has its own limit (two minutes for a simulator boot),
   so a plugin cannot use one to hold a lease open indefinitely.

Because the work happens in the host, the check and the action sit in the
same trusted process. A plugin cannot skip the check by calling the action
some other way: in a confined process there is no other way.

**Where a call runs.** A tool call or a context read runs in the checkout the
host admitted for its conversation, as the same call made by a built-in
plugin would. So does a hook, for the call it is about, and a command given in a
conversation, whose jobs are that conversation's. Where the host has no folder
for the conversation, the lease says why in place of a root, and the parent
answers every request for a folder with that sentence, never with the open one.
A command given in none keeps
the folder that was open when it started, for as
long as it runs, by the folder's real path: a link opened as the project can be
led elsewhere without taking the command along. A job it starts is held to that
folder. With another one open when its turn comes, another worktree of the
project included, the job fails and says so. So does the job of a command that
ran with no folder open, once one is. What any of them leaves running after its
answer stays in that place. Work outside any lease runs in the open workspace.

**Android devices need a live lease.** A device acts for a conversation, so
a `capability/call` for one is refused when it comes from startup, a timer,
or a lease that ended, whatever the plugin was granted.

**Hosted work stops with the plugin.** A program, a request or a device
command the host runs for a plugin is ended when that plugin's process
exits, is turned off or is uninstalled. It does not finish for a plugin that
is gone. What a job asked for ends with the job, stopped or done, and code it
left running starts no program after that. The job, or the call, is over once the
host has read its answer: a request that arrives with the answer is already too late.

**Secrets are used in the host, not handed over.** Secrets are the `secrets`
proposed API, so the first check is the parent's own record of whether it gave
the plugin that proposal (`PluginCapabilityHost.assertProposal`): a
`secrets` call, or an `http` call carrying `auth`, from a process whose
manifest did not name `"secrets"` in `proposedApi` is refused there, whatever
the process sends, before anything is read or sent. A request a plugin asks
to have signed (`ctx.http.fetch(url, { auth: { secret } })`) is checked,
signed and made in the host: the secret must be declared, the host must be
in the network grant and in the secret's pinned hosts if it has any, the
request must go over `https:` (or to a loopback address), and only then is the
stored value read. The credential is put there in `Authorization`, or in the
header or query parameter the declaration names, the request does
not follow a redirect, and the answer the plugin gets has the credential
replaced with `[secret]` where it appears as it is, escaped or in base64. An
answer in a compression the host cannot undo is refused, since it could not be
searched, and so is a request for a part of an answer (`Range`), before it is
sent. What keeps a secret is the hosts it may be sent to, not the search.
`ctx.secrets.describe` answers
whether a secret is set, whose it is and its role; the value crosses to the
plugin process only through `ctx.secrets.read`, for a secret whose declaration
asks for it with `read: true`.

`agents.invoke` is already in the manifest schema, but no plane serves it to
an installed plugin yet. It will be added by the recipe under
[Adding a capability](#adding-a-capability).

### 5. The runtime is confined

The plugin process starts under Node's permission model:

```
--permission --no-allow-net --no-addons
--allow-fs-read=<each part of the plugin process's own code>
--allow-fs-read=<plugin directory, as the host names it and as it resolves>
```

`--permission` denies file writes, child processes, worker threads and WASI
by default. The two `--no-*` flags deny the network and native addons. The
plugin may read its own directory and the code the plugin process itself
runs on, and nothing else:
- **Its own code** is the plugin host's compiled child and every package it
  imports, followed through their dependencies. A package of this repository
  is granted its compiled output and manifest, never its source or tests.
- **Its directory** is granted under both spellings a path can have, since a
  home behind a symbolic link (`/var` on macOS) is two paths, and the process
  is handed the resolved one. A plugin's npm dependencies have to be inside
  that directory, which the installer already does.

**Signals.** Node's permission model does not cover `process.kill`. So the
plugin process guards it itself, before any plugin code loads: it may
signal only its own process. Asking whether another process exists
(signal 0) changes nothing and stays allowed here; layer 6 refuses it. The guard cannot be
reassigned or redefined, and the permission model already refuses
`process.binding`, the other way to the system call.

**What the host does for it.** A confined process has no disk, network or
programs of its own, so a few things it once did for itself the host now
does:
- **Files, network, shell and Android devices** are served by
  [layer 4](#4-capabilities-are-served-not-handed-over).
- **Workspace roots.** A contribution scoped to a workspace names its root.
  The host resolves that path once, the first time it sees it from that
  process, and tells the process what it resolved to, so a link retargeted
  later cannot move a contribution to another folder.
- **The browser.** Every page a confined plugin places goes through the
  host, which picks the placement the person chose for that profile: the
  app's own pane, Chrome or the system browser. A tool call, a command and a
  context read each carry a browser identity the host minted for that call,
  so each of them can open a page. A hand-off to the system
  browser takes only an `http` or `https` address, and only during a call.
  A saved PDF is written by the host, in a folder that is removed with the
  plugin's process, and the files an upload names are looked for by the
  host.

**Which runtime runs it.** The Lead's candidates, in their order: the app's
own runtime, then the Node it bundles for the Lead. A probe starts each
candidate with these flags and has it try three things: a loopback
connection to a listener the host owns, a read of a file outside its grants,
and starting a program. Only a runtime that refuses all three is used. The
probe records what the runtime actually does, not what its version number
suggests, and runs once per runtime for the life of the host.

**When no runtime passes,** for example a source checkout without the
fetched Node, plugins run unconfined. Layers 1–4 still attribute and check
every call the plugin makes through the host. But nothing stops an
unconfined plugin from using Node's own modules directly. The plugin host's
stats record, for each plugin process, whether it is confined and on which
runtime, or why it is not, and the host logs a warning when a plugin starts
unconfined.

### 6. The operating system holds the process

On macOS a confined plugin process also runs inside a sandbox the kernel
enforces. The host starts it through the system's sandbox launcher with a
profile written for that process, so the profile holds from the runtime's
first instruction, and nothing the process does can lift it.

The profile denies everything, then allows:
- **reading** the system's own libraries and files, from the base profile
  every sandboxed macOS process gets; the runtime's own folder; and exactly
  what layer 5 grants: the plugin process's own code and its plugin's
  directory;
- **starting** the runtime itself, which is how the launcher becomes it, and
  nothing after that;
- **signals** to its own process only.

It allows no file writes (the null device aside), no network, loopback
included, no new processes and no signal to any other process. The home
folder, other plugins, the temporary folders and the consent record are out
of its reach. Every path in the profile is the one the file resolves to,
since that is the path the kernel checks: `/tmp` is granted as
`/private/tmp`, and a plugin directory behind a link as its target.

**Which runtime runs under it.** A second probe, run once per runtime for
the life of the host, starts the runtime under the profile a plugin would
get, without the permission model, so every refusal it sees comes from the
kernel. It tries six things: a read and a listing outside its grants, a
write, a loopback connection to a listener the host owns, starting a
program, and a signal to the host. Only a runtime the kernel refuses all
six is run under the sandbox. Where the first candidate that confines
cannot run under it, the first later candidate that confines and can is
used instead. The Node the app bundles is self-contained and passes; a
runtime that loads its libraries from outside its own folder, as some
package managers' builds of Node do, does not start under the profile and
fails the probe.

**When the sandbox cannot be applied,** because a runtime fails that probe,
the plugin runs confined without it, as layer 5 alone. This follows layer
5's own rule for a runtime that cannot confine: the plugin still works, and
the gap is reported rather than hidden. The plugin host's stats record, for
each confined process, whether it runs inside the sandbox or why not, and
the host logs a warning the first time a plugin starts outside it. A plugin
that runs unconfined gets no sandbox either, since the profile mirrors
layer 5's grants.

**Linux and Windows** have no such layer yet. The stats say so for every
confined process there.

## A call, end to end

An agent in conversation *X* calls `issues_search`, a tool contributed by the
installed plugin `acme-issues`. The tool reads one file and makes one HTTP
request.

1. **The host finds the owner.** The tool's id is `plugin:acme-issues:3`, so
   the call goes to the `acme-issues` process.
2. **The host opens a lease** and sends `tool/invoke` on that process's
   pipe, naming the lease. The lease records:
   - the plugin, `acme-issues`;
   - the conversation, *X*;
   - the checkout the host admitted for *X*;
   - the actor, *agent*;
   - the deadline, 30 s.
3. **The plugin calls `ctx.fs.read('README.md')`.** Its stub sends
   `capability/call` on the pipe, with `{ kind: 'fs', method: 'read', path:
   'README.md' }` and the lease. The broker checks four things:
   - the pipe is `acme-issues`'s;
   - the lease is open on that pipe;
   - the recorded permissions grant `workspace.read`;
   - the path resolves inside the lease's checkout.

   It then reads the file and answers.
4. **The plugin calls `ctx.http.json('https://api.acme.dev/issues')`.** The
   broker checks the host name against the recorded `network.hosts`, and
   makes the request from the host.
5. **The plugin returns its result.** The host closes the lease. A request
   naming that lease, arriving any time after this, is what the call left
   running: it is served in *X*'s checkout, as it was during the call, and
   gets nothing that takes a live conversation.

**Two refusals:**
- **Another plugin names the lease.** Say plugin `other` sends a request
  naming the lease from step 2. The broker looks the lease up on `other`'s
  pipe and finds nothing, and the request is refused. It is not taken for
  `other`'s own background work, which names no lease.
- **The plugin asks for too much.** If `acme-issues` asks for a path outside
  the checkout, or a host its record does not list, the broker refuses. It
  uses the same `Permission denied` message a built-in plugin gets.

## A call to another plugin

`ctx.plugins.call` (proposed) has one plugin use a tool another offers. The two
processes never speak: the caller asks the host, and the host makes the call an
agent would have made. On every call, before anything runs, the host checks its
own copies of what was agreed, never what a process says:

1. The caller was given the `plugins` proposal, and its manifest names this
   plugin and tool under `calls`.
2. The request names a live tool call of the caller's own. That call's lease
   gives the conversation, the project and Stop; the request has no field for
   them. A lease that itself runs for another plugin is refused, so there is
   never a third in the chain.
3. The plugin with that id is a copy the person agreed to. The consent record
   keeps, for each plugin a caller may call, where that plugin was installed from
   and the digests of the manifests the person was shown for it, the newest
   eight. A package that takes the id over later does not match, and neither does
   a copy a rollback brings back that was never shown for this caller. The same
   check is made again when the tool is about to run, after any step that waited.
4. The called plugin is on and running, and its manifest offers the tool.

The record is written from what a review showed. Each review has an id, and the
host remembers for it the package and its digest, the place it would come from,
the installed copy it would replace and the other plugins it was about: the copies this one would
call, and the copies of those that would call it, each by its manifest and by
where it came from, a folder by its real path. The install names the review it
answers. If any of that is another by then, the install is refused and the
review has to be read again; another review of the same package, open or left,
changes nothing. An install that names no review agrees to no new call.

The call then enters by the server's gate, from a context of its own, so nothing
the calling tool was admitted for goes with it: not its answer from the person,
its checkout or its grants. The ceiling, the pins, the hooks and the person are
asked as for an agent. The called tool runs in its own plugin's process with its
own plugin's grants, and is told who called. A step that waits is asked about
under both names, and an answer given for one caller, or for an agent, is not an
answer for another. The caller's deadline waits for a call that is made, which
has its own, and never for one that is refused. So that a waiting deadline is not
a way to keep another plugin busy, the host counts by lease: 4 calls open at a
time and 100 in all, every call the host is asked for among them.

What the called tool then asks the host for comes down its own pipe, with nothing
on it that says for whom. The host knows: each lease it minted for that tool
call, and for a hook that runs before it, holds the call between the two plugins
(`pluginCallNow`), and the host takes that up again before it serves a request
under the lease. The hooks that run after the tool are not waited for, so they
get a call of their own between the same two plugins. So the browser's gate, the
computer's, a push and every held question see one call object, name both plugins,
and keep a yes by that object alone. What the conversation was allowed is not
read for it, and what was blocked or refused is. A lease ends with the call, and
with the caller's own tool call if that ends first, even while the called tool is
still at work: its next request is refused. A team, forge or agent request also
says which lease it was made under, so what such a call left running is refused
even while an agent's own call to the same plugin is open. A browser request is
held to the call it arrived in, taken as it arrives: one that has to wait for the
browser or for the page's address, and whose call ends meanwhile, does nothing and
asks nothing.

Two limits of this. A page can start a download after the click that asked for it
has answered, and nothing in the browser says which click that was. A download
that starts during such a call, or within ten seconds of its end, is asked about
as that call's, and one that starts later as the agent's own. While two such calls
use one conversation's browser at once, it is asked about as the later one's. Each
file has its own question, so at most five wait for an answer at once and a further
one is refused, and a no to one takes back the questions about the others from that
site. And where an
agent's client gives a call up before the person has answered, the question goes
with the call instead of waiting for the agent to ask again.

Both the call and a refusal are written to the desk's record, without what was
said. A request that names no live tool call, or is past the count, is written to
the caller's own log instead, which has a fixed size. When Stop or the end of the
caller comes first, the called tool is told to stop as for an agent's call and the
record says `stopped`: how it ended is not known.

## Lifecycle

| Event | What happens |
| --- | --- |
| **Inspect** | The installer reads the package's manifest in a short-lived process with no plugin code loaded. The person sees what it asks for before anything runs. |
| **Install or update** | The person agrees to the manifest. If an older version is running, its process is stopped first, so it cannot touch the files being replaced. The host records the manifest before the installer writes the package into the plugins directory, so a record that cannot be written leaves the installed version's files alone, and a copy that fails puts the earlier entry back and restarts the version that was running. A new plugin process then loads the new version. |
| **Start** | A plugin is the directory it was installed into: a manifest that names another plugin does not start. The host checks the manifest against the record, before every spawn, restarts included. The process is spawned and greeted: protocol version, browser settings, workspace, and the permissions the host holds the plugin to, which it applies rather than re-reading the manifest. It loads its one plugin. The host replays the plugin's stored configuration and keeps its snapshot. A restart that cannot load the plugin again ends that process and shows the plugin as failed. A start that is overtaken, by the plugin being turned off or started again, gives up and stops the process it made. |
| **Reload** | `harnessdesk plugin dev` asks after a save, on a desk where the person turned on **Reload from the command line** (always on in a build run from source). It reaches only a plugin installed by path from that folder, matched by real path, and only one that is on. The folder is copied into staging and fingerprinted before and after; a folder that changed in between loads nothing. The copy's manifest must be the one the record holds: one that differs loads nothing and the window opens the install review instead. The running process is then stopped as at any stop, the copy replaces the installed one, and a new process loads it. Code that fails to start leaves the plugin stopped, with its reason on its page, not the old code running; a copy refused before the swap leaves the old code running. |
| **Enable / disable** | Enabling starts the process. Disabling stops it and withdraws its contributions. The plugin stays listed in Settings either way, under the same instance id, showing the access it gets back when it is turned on: the grants of the agreed manifest, or none when the manifest is no longer that one. |
| **Configure** | The setting goes to that plugin's process only. The host keeps the stored value and replays it after every restart. |
| **Crash** | The calls in flight on that pipe fail at once and their leases close. A plugin gets three restarts, after 250 ms, 1 s and 4 s. A fourth crash with no healthy run in between marks it failed, with the reason, and it stays stopped until the person enables it again. A healthy run is 30 s up; the plugin's own events do not count, since loading it produces them. No other plugin is affected. |
| **Memory** | Every 5 s the host reads each plugin process's memory from the operating system on macOS and Linux. Two readings in a row over the limit, 1 GB unless the host says otherwise, and the host kills the process from its own side. The runtime's heap limit is set to the same figure, so a heap that fills between readings stops the process there too; on Windows, where the host has no reader of its own yet, that heap limit is what holds the figure. The calls and jobs in flight fail with the reason, the plugin's page says it under *Last stopped* until the plugin is turned off, updated or removed, and the crash path then takes over: a plugin stopped this way again after its restarts waits for the person, with that reason. |
| **Silence** | Every 5 s the host asks each plugin process a question it answers from its own loop. A process that leaves six questions in a row unanswered (30 s) while the host has nothing else in flight with it is killed from the host's side, with the reason on its page, and the crash path takes over. A call or a job in flight, however long, is the plugin working, so it never counts; nor does a question that went out late because the machine slept or the host was itself held up. Its run counts as healthy only until it last answered, so a plugin that goes silent each time it starts uses up its restarts and then waits for the person. |
| **Wedge** | A call that overruns its deadline (30 s unless the host says otherwise) gets the process killed from the host's side. The crash path then takes over. A call from the plugin's own page is answered at its deadline instead, and its handler is told to stop; the process runs on. A handler that has not ended five seconds later has its process restarted at once, logged as a call that would not stop and not counted as a crash; after three such restarts within ten minutes, the next stops the plugin until the person starts it again. |
| **Uninstall** | The process is stopped, then the installed directory and the consent record's entry are removed. The directory is moved out of its place first: from then on the plugin is gone, even if some of its files or its entry cannot be: one left behind grants nothing new, since an install writes its own entry first. What the plugin kept in its store goes too, for every project; when it cannot be removed the person is told, and an install with no copy of the plugin in place removes it first or does not go ahead. A copy an update had set aside when it was cut short still counts as in place for a package from the same source, where the last yes was for that source too. A question that named no saved data is not enough once there is some: the uninstall is refused, and the plugin goes on. Once an uninstall begins, turning the plugin on or installing it again is refused until it ends. |
| **Host shutdown** | Every process is asked to stop by closing its pipe. After 2 s it is killed. |

Install, reload, uninstall and enable or disable of one plugin run one at a time, in the order they were asked for, so none of them acts on a plugin another has changed under it.

## A plugin's own screen

A plugin granted `app` declares a page in its manifest, and the desk shows
that page as a destination of its own, under an **Apps** group in the
sidebar. It is the one place a plugin's own code draws, so the page is sealed
from everything but its own plugin process.

**What the page gets:**
- **An origin of its own,** `harnessdesk-app://<plugin id>`, in a browsing
  session of its own that keeps nothing on disk. The origin serves the folder
  of the page's entry file, inside the plugin's own directory, and the desk's
  kit (its design tokens as CSS, a few controls and the bridge script). It
  never serves the plugin's manifest, a hidden file or folder (which includes
  what the desk writes into the plugin's directory), or `node_modules`. The
  session's walls are all in place before the page's web view is attached;
  a web view on a session that is not yet sealed is refused. The page's own
  walls (no windows, no navigation away, WebRTC only through the proxy) are
  set when its web contents are made, before it loads anything.
- **One message port,** handed to it by the desk. Each message is JSON text,
  at most 1 MB; a page sends at most 300 messages and 4 MB of text a second.
  A message names a method of its own plugin process, and the process
  answers; the process can post events back. Nothing else travels on the
  port. A page that sends anything else (not text, too large, or too much)
  is closed at its first such message: its port and its web view are
  closed, and the desk draws why in its place.
- **A reader of its own.** The page's port is read in a process of its own
  for each plugin, never in the desk's main process, and that process passes
  the desk only messages that keep to the port's rules. However large a
  message a page sends, the desk's window does not wait on it.
- **A bounded number of calls.** A page has at most 64 calls running in its
  plugin at once, and a call keeps its place until its handler has ended,
  not only until it is answered, so reloading the page frees none. Past
  that, a call is answered "busy".
- **Its plugin's artifacts, to show.** An artifact its own plugin kept has an
  address on the page's origin. The desk looks it up under the plugin whose
  session asked, so another plugin's reads as missing; it needs `artifacts`
  in `proposedApi` as `ctx.artifacts` does; and the plugin's grant and state
  are checked again for each piece, so one turned off part way serves no
  more. It is served as data: its content policy admits no script and
  sandboxes it, and anything but a picture, video, sound or JSON is plain
  text or bytes.
- **A question to the person.** A page may ask for one of its plugin's own
  commands to be run, if the manifest names it in `appCommands`. The page
  gives the name and the argument, and nothing else in the question is its
  own: the desk draws it over the page, with the sentence the manifest
  declares, the command and the whole argument. The host checks the grant
  when it is asked and again when it is answered, and never takes a standing
  "act without asking" for a page. The desk asks only just after a person
  pressed something in the page, which it reads from the input the page was
  given and not from the page; each press asks once, so a page cannot ask
  over and over. The answer that runs it does nothing for the first moment
  the question is up, so a press meant for the page is not taken for a yes. A
  yes is for the folder that was open when the desk asked: opening another one
  withdraws the question.

**What the page cannot do:**
- **Reach the network.** Every request that is not to its own origin is
  refused by its session, whatever the page's code or content policy says.
  What does not pass as a request, such as a preconnect or hyperlink
  auditing, goes to a proxy that answers nothing, with no exception for
  local addresses, and WebRTC sends nothing but through that proxy. Its
  content policy also admits only its own origin, and no inline script.
- **See the desk.** It runs in Chromium's sandbox with context isolation and
  no Node. Its only global from the desk asks for the port, once; the desk's
  page, the wire, its token and the file system are out of reach.
- **Reach another plugin.** Another plugin's origin is refused like any other
  host, and its storage is in another session. A message from one plugin's
  page is delivered to that plugin's process and no other: the desk binds a
  port to the plugin whose origin asked for it.
- **Outlive the plugin it was opened for.** A port is bound to the plugin as
  it was when the desk checked the page's grant and served it, not as it is
  when the port is handed over. If the plugin is turned off, restarted,
  installed again or removed, or its grant changes, before or after, the
  port is closed and every call on it is refused; Reload opens the page for
  the plugin as it is now.
- **Open windows, dialogs or downloads.** New windows, navigation away from
  its own origin, `alert` and its kin, permission prompts and downloads are
  all refused.
- **Draw the desk's own chrome.** The top bar, the sidebar row's state and
  every ask the desk puts to the person are drawn by the desk, outside the
  page. The chip beside the app's name says where it was installed from, from
  the desk's own record, never a name the plugin gives itself. The page
  cannot set a badge, a count or a colour on its row, and it
  cannot draw or imitate a consent ask: while the desk asks, the page is
  dimmed and takes no input. It hears only whether its command ran, or why
  it did not.

**The bridge adds no authority.** A method a page calls runs in its plugin's
process, with that plugin's grants, checked at the point of use like every
other call. A page can ask its plugin to do only what the plugin could do
anyway.

**The plugin's side is a proposed API.** A plugin answers its page with
`ctx.app` only if its manifest names `app` in `proposedApi`, and a released
build starts such a plugin only while Allow proposed APIs is on. A screen
needs that name end to end: for a manifest that declares `app` without it,
the desk lists no app, serves no page and makes no line, whether or not
proposed APIs are allowed. The desk checks both the `app` grant and that name
itself, against the manifest it started the plugin with, before it passes on
an event for the plugin's pages.

**A plugin with no `app` gets no web view at all.** Its pages are never
created, and the scheme does not answer for it.

**When something fails:**
- If only the page fails, Reload brings it back; the process keeps running.
- If the page breaks the port's rules, the desk closes it and draws why, with
  Reload; the process keeps running. A closed page is given time to go on
  its own, so another page sharing its renderer is not stopped with it;
  one still standing after that has its renderer stopped.
- If a call from the page passes its deadline, the page is answered then and
  the handler is told to stop. A handler that has not ended five seconds
  later has its process restarted, which the log records as a call that
  would not stop, not as a crash. After three such restarts within ten
  minutes, the next one stops the plugin instead, and the page's place
  says why, with Restart, as after repeated crashes.
- If the process quits, the desk restarts it once. A second quit within five
  minutes leaves it stopped, with Restart and its log.
- If the plugin is refused at start (its manifest changed since the person
  agreed, it needs a newer HarnessDesk, or its files are not as installed),
  the desk shows why in the page's place, and no page is created.

The desk UI also runs in a plain browser: the preview harness and the
website's demos. There is no sandbox to give a page there, so an app's page
says it opens in the HarnessDesk app.

## Every plane, and how it is attributed

| Plane | Manifest permission | Where the work happens | Identity | Conversation and checkout |
| --- | --- | --- | --- | --- |
| Tools | — | plugin process | pipe | lease (actor *agent*) |
| Hooks | — | plugin process | pipe | none: the hook sees the turn it checks, as data |
| Automatic context, chips | — | plugin process | pipe | lease (actor *context*) |
| Slash commands | — | plugin process | pipe | lease (actor *person*) |
| Panels and UI blocks | `ui.contribute` | renderer, as data | pipe | — |
| The plugin's own page | `app` | a sealed web view on the plugin's own origin ([below](#a-plugins-own-screen)) | the page's port, bound to its plugin by the desk | — |
| A page's artifacts (proposed) | `app`, and `app` and `artifacts` in `proposedApi` | host, which serves them on the page's own origin | the session the page runs in, bound to its plugin by the desk | — |
| A command a page asks for (proposed) | `appCommands`, naming it, with `app`, and `app` in `proposedApi`; then the person's yes, each time | plugin process, as the person's command | the page's port, bound to its plugin by the desk | none |
| `ctx.app` (proposed) | `app`, and `app` in `proposedApi` | plugin process, answering its own page | pipe | none: its capability calls run in the open workspace, for no conversation |
| `ctx.workspace` | — | host, as data | pipe | lease's checkout, else the open workspace |
| `ctx.fs` | `workspace.read` / `write` | host | pipe | lease's checkout, else the open workspace |
| `ctx.fs` bytes and folders, `ctx.files` (proposed) | `workspace.read` / `write`, and `files` in `proposedApi` | host | pipe | lease's checkout, else the open workspace |
| `ctx.fs` in a job's own folder (proposed) | `storage`, and `files` in `proposedApi` | host | pipe | the lease of the running job, which names the folder (required) |
| `ctx.store` (proposed) | `storage`, and `store` in `proposedApi` | host, in its data folder | pipe, as the plugin whose data it is | the project of the lease's checkout, else of the open workspace |
| `ctx.http` | `network.hosts` | host | pipe | — |
| `ctx.binary` (proposed) | `network.hosts`, and `binary` in `proposedApi`; with `auth`, `secrets` in `proposedApi` too | host, which measures the body before it is decoded and the answer as it arrives | pipe | none; a running job's Stop ends its requests, as it does for `ctx.http` |
| `ctx.shell` | `shell`, whole or naming the program | host, which finds a named program on its own PATH | pipe | lease's checkout, else the open workspace |
| `ctx.programs` (proposed) | `shell`, as for `ctx.shell`; each variable it sets, when the grant names programs; `storage` for a job's own folder; and `programs` in `proposedApi` | host, which sends the output to the call that asked for it | pipe | lease's checkout, else the open workspace; the lease of the running job, for that job's own folder (required) |
| `ctx.plugins` (proposed) | `calls`, naming the plugin and the tool, and `plugins` in `proposedApi`; `offers` in the called plugin's manifest | the called plugin's process, with that plugin's grants, through the server's gate | pipe | the lease of a tool call (required), and never one made for another plugin |
| `ctx.browser` | `browser` | host's browser, a page per plugin and profile | pipe | lease (required) |
| `ctx.editor` | `editor` | host's editor plane | pipe | — |
| `ctx.team` | `team` | host's team engine | pipe | lease (required) |
| `ctx.forge` | `forge` (`publish`, `write`) | host's forge engine, through the git gateway | pipe | lease (required); context resolution may read, never write |
| `ctx.ios` | `ios`, re-checked against the consent record on every call | host's simulator engine | pipe | lease (required) |
| `ctx.android` | `android` | host's device engine | pipe | lease (required) |

**Hooks** are ordered across plugins the way they are within one. The host
knows every hook's event, tool match and priority from the snapshots. It
runs the matching hooks one at a time, in priority order, each in its own
plugin's process. A denial ends the check.
Built-in plugins' hooks run first in priority order, then installed plugins'
hooks run in priority order.

The host combines the tool's declared action and every hook Ask in one
plugin-step approval. The card identifies the tool provider and the plugins
that asked. Off or a denial refuses the call before the card appears. The
call, turn, conversation and registrations must still be live when the
answer is used. The host records the answer before applying a standing
choice.

The desk and phone send declared command steps through the same host check.
A question holds the resolved command and argument in memory. The host
consumes its ID on the answering surface, records the answer and rechecks
the command before dispatching it.

**A hook that cannot run:**
- A `preToolUse` hook that throws denies the tool call, an observer that
  throws is logged and skipped, and a handler still pending after its own
  budget is spent is skipped.
- A hook's deadline is 5 s by default and capped at 30 s. From the time the
  host sends the request, it waits for the hook's deadline plus one second
  for the reply. Time spent waiting for a host capability counts toward that
  limit. If the process has yet to reply when the time runs out, a `preToolUse`
  hook denies the tool call and other hooks are skipped. The host ignores
  late replies and the usual process health checks continue. If the process
  is down or exits before the reply deadline, the host counts the check as `deny`.
- A plugin that is not running at all, because it is turned off or failed to
  start, contributes no hooks, exactly as if it were not installed. Settings
  shows it as off or failed.

Running hooks one at a time means their latency adds up across plugins,
which is the price of a stable order.

**Automatic context** is resolved in every plugin process that provides it.
The processes are asked in parallel, which is new: within one process,
providers are still asked in turn, each within 5 s. The results are joined
in install order. A process that cannot answer contributes nothing, because
context is additive.

## Failure posture

| What fails | What happens |
| --- | --- |
| A tool in a plugin that is down | The call fails with a plain error. The turn continues, and the agent is told the tool is unavailable. |
| A hook whose plugin is down | The hook denies. |
| Context from a plugin that is down | It is absent. |
| A capability request that cannot be attributed | It is refused, and the refusal says why: wrong pipe, closed lease or no lease. |
| A plugin whose manifest no longer matches its record | The plugin does not start, and Settings says why. So does its app page, in its own place. |
| A plugin's page | Reload brings it back; its process keeps running. |
| A plugin process with a page, twice within five minutes | It stays stopped, and its page offers Restart and its log. |
| A plugin process over its memory limit, or silent with nothing to do | It is stopped and restarted, and its page says why. Any call or job in flight fails with that reason. |
| A runtime that cannot run under the operating system's sandbox | Its plugins run confined without it. The stats say why, and the host logs a warning. |

None of these affects any other plugin.

## What it costs

- **Memory.** Each plugin process is a separate runtime. Measured idle, an
  installed plugin's process holds 72 to 88 MB, depending on the runtime
  that runs it. The plugin host reports each process's memory, so the cost
  of a heavy plugin is visible and attributed, and holds each to its limit.
- **Start-up.** Plugin processes start in parallel. A slow plugin delays its
  own tools, not the others' and not the host's. The sandbox probe runs once
  per runtime, the first time a confined plugin starts on it; measured on a
  current Mac it takes about 0.2 s. The sandbox launcher hands its process
  over to the runtime, so a sandboxed plugin costs no extra process or
  memory.
- **Brokered work crosses a pipe.** A file read or an HTTP request costs one
  round trip more than an in-process call. Plugin work is paced by agent
  turns, not tight loops, so the trade is worth it.
- **Hooks run in turn,** as above.
- **No services shared between installed plugins.** One installed plugin can
  no longer `inject` a service another installed plugin `provide`s. The
  host's own services remain available to every plugin.

## Extending the model

### Writing a plugin

Nothing about the API changes. A plugin written for the
[authoring guide](extending.md) runs the same way. Three things to know:

- **Your plugin is alone in its process.** It cannot reach another plugin's
  module state, and no other plugin can reach yours.
- **Use `ctx`, not Node's modules, and that includes your dependencies.** A
  confined plugin process has no `node:fs`, `node:child_process`, `node:net`
  or `fetch` of its own. A dependency that calls them fails there too.
  `ctx.fs`, `ctx.shell` and `ctx.http` are the way in, and they work the same
  in tests and in the app.
- **Declare what you use.** A permission the manifest does not name is
  refused at the call, never prompted for. Asking for more in an update
  means the person agrees again before the update runs.

### Adding a capability

A new `ctx.<plane>` takes six edits, in this order:

1. **The permission.** Add it to the manifest's parser in
   `packages/cordis-host/src/manifest.ts`. Add the sentence the consent
   screen shows to `describePermissions`. A permission the person cannot read
   is not a permission they gave.
2. **The implementation, in the host.** In `packages/cordis-host`, write a
   function of three inputs: the plugin's permission gate, the lease's
   scope, and the arguments. Built-in plugins call it directly through their
   service.
3. **The protocol.** Declare `<plane>/<verb>` in `packages/extension-protocol`
   and bump `EXTENSION_PROTOCOL_VERSION`. A request names its lease when the
   plane needs a conversation. It never names a plugin.
4. **The stub.** In the plugin process, `ctx.<plane>` forwards to the pipe
   and nothing more. It holds no policy.
5. **The broker.** In `packages/extension-host`, take the identity from the
   pipe, the permission from the record and the scope from the lease, then
   call the function from step 2. If the operation can outlast the call's
   deadline, give it a limit of its own and let the lease's deadline wait for
   it.
6. **The tests.** Write each one so it fails before the broker exists:
   - a plugin without the permission is refused;
   - a request on one plugin's pipe naming another plugin's lease is refused;
   - a request with no lease, or with a closed one, is refused where the
     plane needs a conversation;
   - a plugin crash mid-operation releases what the operation held.

Then document the capability in [extending.md](extending.md), and add a row
to the plane table above.

### Adding a kind of extension

Some extensions are not code plugins, and do not belong here:
- **Skills, MCP servers and agent settings** belong to the agent, which keeps
  them in its own directories ([architecture.md](architecture.md)).
- **Panels** are data, rendered by the host's own components. No plugin code
  runs in the desk's renderer.
- **A plugin's own screen** is the one exception to panels being data, and it
  is declared: a plugin granted `app` draws its own page, in a sealed web view
  of its own ([above](#a-plugins-own-screen)), never in the desk's renderer.
  Its authority stays on the host's side of the pipe: the page reaches only
  its plugin's process.

A future kind of code extension plugs in behind the same pipe. A plugin
compiled to WebAssembly, or one that runs on another machine, would each be
a new way to start a plugin process. The host's half stays as it is:
records, leases, broker and attribution. Keeping the authority on the host's
side of the pipe is what makes that possible.

## Alternatives considered

| Option | Why not |
| --- | --- |
| **One process for all installed plugins** | A crash stays out of the host, but requests cannot be attributed by channel: every plugin shares one pipe, so identity would have to be claimed, and the process is one trust domain. |
| **A worker thread per plugin** | Threads share one address space and one permission model, and a crash in native code takes them all down. They isolate less than processes for nearly the same cost. |
| **`vm` contexts** | Node documents that the `vm` module is not a security mechanism. |
| **A WebAssembly or embedded-JavaScript sandbox** | It confines the most, but plugins could no longer use npm packages or the plugin API they are written against. It remains open as a future kind of plugin. |
| **Plugins as agent tool servers only** | A tool server can contribute tools, but not hooks, turn context, commands, panels or editor marks. A process per plugin gives the same isolation without giving those up. |

## Delivery

| Part | Status |
| --- | --- |
| 1. One process per plugin, with a fresh environment | built |
| 2. The channel is the identity | built |
| 3. The host holds the authority, including the consent record | built |
| 4. Capabilities are served, not handed over | built |
| 5. The runtime is confined | built |
| Limits per plugin process: memory and an answer heartbeat | built |
| 6. An operating-system sandbox per plugin process | built on macOS; not in place on Linux or Windows |

The record of this choice, its costs and its alternatives is in
[decisions.md](decisions.md#installed-plugins-run-one-to-a-process).
