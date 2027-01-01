# Where your data actually goes

[VISION.md](../VISION.md) makes a promise about this: everything is local by
default, nothing leaves without you choosing it, and choosing not to costs you
no capability you already had. That is the rule. **This page is what the rule
comes to in practice** — one section per lane, each saying what leaves this
machine, where it is kept, for how long, and how to switch it off and have it
deleted.

Two things follow from the promise and apply to every section below:

- **A lane states its boundary before it can be switched on.** Not in a
  changelog afterwards, and not in a settings screen you have already agreed
  to.
- **No new lane may quietly widen a boundary you already agreed to.** Turning
  on one thing is never consent for the next thing.

## Saved pictures and play reports

Saving a picture or making a comparison sheet writes a PNG to the host’s
local evidence folder, outside the project. The tool returns its id and
local path alongside the picture. Archiving keeps the files. Deleting the
conversation removes the folder and its individual play reports. Team
reports, including picture references, steps, location, revision, confidence,
captured console errors and verdicts, stay in the local project evidence
store. A deleted picture becomes unavailable there. Saving, comparing and
judging add no network request or publication.

## Named development servers

The host briefly binds 127.0.0.1 to choose a free port. It reads readiness
from the sandboxed command’s output and sends no request to the printed URL.
The command runs under the terminal provider’s network rules. The host keeps
up to 64 KiB of recent output per server in memory. Conversations in the same
checkout can read the log. Tool results enter the conversation like other
command output. Clearing finished tasks, replacing an exited server, archiving
or deleting its conversation, or quitting the host releases that buffer.

## First messages

From the press of Send in a new chat, the desk keeps its message, attachments,
and start location in `failed-starts/` in the local host state folder. The file
is deleted when the agent has the message or it is back in its message box. One
whose session did not start stays there until it is sent or discarded. A local
browser copy waits only while the host has not acknowledged a change. A desk
ended in the middle of writing the file can leave a temporary copy beside it.
Retry sends the saved input to the chosen agent through the ordinary message
queue. Sending or discarding it then removes the words and attachments and
leaves a receipt so a repeated request cannot deliver the same message again.
The host's start failure log records the operation and failure category.

## Messages not sent yet

What is written in a message box and not sent stays in `unsent.json` in the
local host state folder, so it is there again after a quit: a chat's box, a
project's New session, the Lead's and a Team's box, what New Team asks for, and
a message that came back unsent. The words can hold a secret, so only their
owner can read the file, and they are out of it as soon as they are sent or
cleared, or their chat is deleted. File and context chips stay with the words;
of a pasted image only the note that it was there. One box is kept up to
200,000 characters and all together up to 2,000,000, the ones left alone longest
going first, and nothing longer than 30 days after its last change. One that
grows too long is not kept at all, its older version included. The file is
in no backup the desk makes and is sent nowhere. A phone, a paired browser, the
command line and an assistant cannot ask for it, and the log never quotes it. A
desk ended in the middle of writing it can leave a temporary copy beside it.

## Merges asked for ahead of a turn's end

A merge asked for with **Let the agent resolve it** is kept in
`asked-merges.json` in the local host state folder until it is made and read, or
answered otherwise, one that was called off included: the conversation's id, the worktree's path, the two
branches, how it stands, and why it stopped, which can hold what a Git hook
printed. At most 200 are kept. Only its owner can read the file, it is in no
backup the desk makes, and it is sent nowhere. The desk pushes nothing when it
makes such a merge. A paired phone is told only that the chat needs the person
because a merge stopped, not the reason.

## Plugin jobs and artifacts

A Flow stores the frozen source, provider identities, operation and card
ids, input digests, decision facts, results and artifact references locally.
The consent request includes the resolved target input. A downstream
Agent receives bounded result and artifact facts from its dependencies
as untrusted context through the usual runtime. Keep secrets out of job
results and consent fields. The handoff excludes artifact bytes and logs.
An active Run can delay cleanup of its job and artifact records.

A plugin's job is recorded in the `jobs` folder of the desk's state folder:
its plugin, kind, title, the input it was started with (up to 64 KB), its
state, progress, times, the conversation and project it ran for, its result
(up to 64 KB) and the references of what it made. Its log is a file beside
the record, cut at 4 MB, and the job has its own working folder there,
removed when it ends. The newest 200 finished jobs are kept; a conversation's
Clear forgets the finished jobs it started. Files a job keeps go to
`artifacts/` in the same state folder, never into the checkout, stored once
by their SHA-256 with a record of name, kind, size, plugin, job, project,
commit and build. Each plugin's artifacts are kept by kind until the newest
ten, or for the number of days the plugin chose; the bytes go with the last
record that names them. A record that is there but cannot be read is copied
aside beside it, and nothing in that project's folder is removed until that
copy is gone. An agent is told an artifact's reference and facts,
never its bytes. The desk reads bytes to its own window over the same
token-gated loopback connection as everything else, for the plugin that made
them. `jobs/start` and `artifacts/read` act as the person who holds that
connection's token, for any installed plugin that is turned on, naming it as
the panel that asks. Jobs and artifacts add no network request of their own: a job reaches
the network only through the plugin's granted `ctx.http` and `ctx.binary`, as any
plugin call does. Both send what the plugin wrote to a host its manifest names
and its install review showed; `ctx.binary` carries bytes, up to 64 MB each way.

A plugin with the `storage` permission can also keep small values of its own
between runs. They are in `plugin-store/` in the same state folder: one folder
for each plugin and one file for each project, readable only by the account
that runs the desk, in plain text and up to 4 MB. No call gives them to
another plugin, an agent or the window, nothing sends them anywhere, and
uninstalling the plugin removes them, which the question about it says. The
window can ask only whether there are any. They are files, so an open project that
contains the state folder, such as the home folder, contains them too. A file
that cannot be read is copied aside beside it before a new one is started.

## Insight observations

Insight reads agent-owned transcript corpora and foreign database snapshots;
it never writes them. Source identifiers emitted to the renderer are opaque
and do not contain transcript paths. Historical turn observations live beside
the host transcript, not in evidence or receipts. They are absent for old
transcripts rather than inferred from current configuration.

---

## Local — the default

Your work does not leave. Agent credentials, API keys, vendor sessions, source, terminal
output, diffs, transcripts, browser state, the audit log, what the desk
observed — every Seat it kept and every fact it recorded — an Agent's own
declared skills and MCP servers, a person's local approval of an Agent-local
bundle, and every retained project-memory citation, are files on your disk,
under `~/.harnessdesk` and your own repositories. Reviewing a repository's
`AGENT.md` and the bundle beside it never runs anything on its own — it only
ever produces bytes a person reviews before they are trusted to load. The
host binds a loopback socket the renderer talks to. An authenticated desktop may request
`host/clock` with empty parameters; the response contains Host wall time and a
random epoch for that Host lifetime, with no account or provider data. Phones
and agent tools cannot call it. Managed chat ownership
paths, including canonical aliases, are stored in local preferences and sent to
connected desktop clients as a versioned snapshot; the push carries no other
preferences. A failed write can leave that ownership in memory until restart;
backup import can replace it. Explicit Lead and Mobile choices live in
`features.json` beside a separate transition intent and repair barrier. They
travel only when the person exports a backup: the optional `features` sidecar
contains acknowledged partial booleans, never launch defaults, pending intents,
repair markers, provider keys or phone identities. Unknown or transitioning
choices are omitted. A background host leaves its own Mobile choice, and whether
its account can be reached, as they are when a backup is restored onto it.
Import validates the sidecar before any writes and applies
choices through the live host lifecycle, so restoring an explicit On may open
the corresponding lane below. Feature controls are desktop-only; phones and
agent tools cannot change them. Local phone access adds a
LAN listener only when explicitly enabled, as described below.
The desktop cache snapshot request may return a conversation already held by
the host, with its local revision, sequence and transcript identity. It is not
available on the limited client surface.
To see a card's pull request and its CI, the desk asks your forge with your
own forge login in the card's checkout. Publication uses the separately pinned
host gateway described below. A flow's check command may read
`HARNESSDESK_FLOW_CONTEXT`: bounded, host-derived JSON naming the revision,
checkout and lane ports a round's own subjects are — never an arbitrary
environment map, and never anything that was not already visible in the
checkout the command runs in.
When a conversation reaches its usage limit and carries on with another agent,
the desk copies its recent text into a new conversation with that agent, which
then goes to that agent's vendor (see [Vendor clouds](#vendor-clouds--already-happening-and-not-ours-to-promise-about));
this is on by default and is turned off with **Use other agents too** in
Settings › Permissions.

Messages that wait in a conversation (behind a turn, held, or set for later) are
kept in `sessions.sqlite` in the desk's home from the moment they are queued:
their words and what they carry, a pasted picture whole, the time they are set
for, why they are held, and the id of the paired device a message came from.
Nothing typed and not yet sent is in it. A message leaves the file as it goes to
the agent, or is removed or discarded, and with its conversation when that is
removed. The three daily copies of that file hold what waited when each was made,
until newer copies take their place. None of it leaves the computer by this.

As a turn begins in a repository the desk keeps, in `sessions.sqlite`, the names
of the files that already held changes, the commit HEAD was on and when the turn
ran; once it has ended, and again when a window shows the chat after HEAD has
moved, the commits that hold its work, the HEAD they were read at and the names
of the files they left out or took in from before it. Names and commit ids, never
contents, and they go with the conversation when it is removed. A paired phone is
sent those names with a turn's changes.

`harnessdesk mcp` speaks only to the assistant that started it, over standard
input and output, and to the desk's local socket. It makes no network request.
What you allow is what it can hand that assistant, and what an assistant reads
goes to that assistant's provider: agents and their models, the projects open on
the desk, plugins, tasks and Teams with their results and code changes. Your own
chats are not in it, and neither is any folder outside those projects: a task's
changes are shown for the project that is open, not for the rest of its
repository or for another worktree of it. It also reads the names of the skills
and tool servers your agents have, wherever they are kept; what a skill says or
is for is shown only for one in an open project, and how a tool server is
started is not shown at all. What HarnessDesk's own plugins read for an
assistant, what a task changed and what a skill says leave out files, lines and
changes that look like they hold a password, a key or a token; a plugin you
installed answers for itself. A task that is waiting for you also hands the
assistant the kind of each request and, where the desk can vouch for it, a few
words: the program name of a single command and no argument, the paths of the
files, the name of a tool server and its tool, or a question the agent asks itself with its
choices, cut to 500 characters and left out when it looks like it holds one of
those. Nothing typed into a running command, no tool server's message and no
saved sign-in's card is passed on. A text check cannot find a bare password, so
a password the agent writes into its own question as plain words would pass, as
it would in its last message. With Start work, that includes what a plugin's
tool answers, and the tool may use the network as far as you let that plugin.
Which assistants you have answered, and what each may do, is kept in
`assistants.json` in the desk's state folder: the name each gave, your answer,
and when it was last used. How many times they started work today is in
`client-starts.json` beside it. Neither file holds a key, and a backup carries
neither, so a restored desk asks again. A count file that cannot be read is kept
beside the new one under a `.corrupt-` name, and no more work starts that day.

**Retention:** yours. Deleting the folder deletes it.

The app does ask the network a few questions of its own — whether a newer
build exists, what a model costs, which agents the registry lists. None of
them carries your work; each one is listed
[below](#what-the-app-itself-asks-the-network-for).

### Walkthroughs in Review

Choosing **Write a walkthrough** sends one ordinary message through the
original conversation’s configured runtime. It carries the checkout path and
a bounded excerpt of the compared patch. A conversation with folder limits
can receive the excerpt only when its read access covers the checkout. The
desktop may request the current comparison and saved walkthrough over the
local socket. The validated explanation, comparison digest and location
fingerprints are kept in the desk’s local `walkthroughs` directory. Deleting
the conversation removes these records.

When the person presses Send in a conversation that has an answer already, the
desk notes the commit its folder is on and the files as they are, so Review can
show what is new since. Files that differ from the last commit are kept in the
desk’s local `review-marks` directory, new ones up to 200 files, 1 MB each and 4
MB together, and none that Git ignores. A message that waits in the queue has
its own until it goes or is taken back. Those of the last message and of the
five before it are kept, and deleting the conversation removes them. Nothing is
written into the repository, and nothing of it leaves the computer.

### Switching agents in a chat

The desk stores the ordered native session references and a pending hand-off
packet in its local session database. When the person switches agents, the next
message to the selected agent carries bounded excerpts from the earlier chat.
They can include the original request, recent messages, file names, commands
and their output. The message follows the selected agent’s configured provider
connection. Switching by itself does not send the packet.

### Saved browser sign-ins

Settings sends a password and optional one-time-code key once over the local
window connection to the credential broker. The broker encrypts both with the
desktop cipher. Site, username and usage dates are local metadata. Listing an
account returns metadata only. The approval names the site and username.

On approval, the built-in browser types the password and any locally generated
code into the approved site. Only that page submits them. The host sends them
nowhere else and adds no network request. The key stays on this machine.
The site's scripts can see typed input. Browser tool text masks filled secrets
for the conversation. Screenshots follow the existing image path unchanged.
See [Saved sign-ins](browser-control.md#saved-sign-ins).

### Plugin secrets

A plugin may declare secrets: an API token, a username and password, an App
Store Connect API key, or a Google service account key. Using one is the
`secrets` proposed API: only a plugin that names `"secrets"` in its manifest's
`proposedApi` can have a request signed or ask about a secret, and a released
build runs such a plugin only with Allow proposed APIs on in Customize ›
Plugins. The person enters
each one on the plugin's page in Plugins. The window sends it once over the
local connection to the credential broker, which encrypts it with the same
desktop cipher as saved sign-ins and keeps it in `credentials.json` in the
state directory, with the plugin, the secret's name and kind, whose it is
(the person's or the Lead's) and a role the person typed. A host that cannot
encrypt stores none. Listing returns that metadata only; no answer to the
window, an agent, a log or a transcript carries the value. Uninstalling the
plugin removes its secrets, unless you choose to keep them for a later install
of the same plugin; that install's review names them before you agree to it.

The host uses a secret only to sign a request the plugin asked for, to a host
in the plugin's network grant (and in the secret's pinned hosts, when it has
them), over `https:` unless it is to this machine's loopback address; that
request goes where the plugin sends it and nowhere else. The value goes in the
`Authorization` header, or in the one header or query parameter the plugin's
manifest names for it, which the install sentence says. A Google
service account key adds one request of the host's own: the host exchanges a
signed assertion for an access token at the key's token endpoint (by default
`oauth2.googleapis.com`), sending the account's email, the scopes the plugin
asked for and the assertion. The token is held in memory and reused until a
minute before it expires. A plugin sees a secret's value only when its
manifest asked to read it, which the install sentence names.

### Optional native computer use

Computer use is off until explicitly enabled. Its bundled helper communicates
only over local standard input/output, under the host's per-app conversation
approvals and tier policy. Settings and exact bundle-id rules live in
`computer-use.json` in the chosen desk home and are not restored from preference
backups. Permission-status reads do not prompt; requesting macOS permissions is
an explicit desktop settings operation. No remote endpoint is added.

Approved app screenshots and accessibility outlines are tool results. They are
stored and sent through the same transcript and configured agent/provider path
as browser tool results; ordinary app content can therefore reach that provider.
Secure/protected fields lose their values and derived names before becoming
outlines, and secure typing is refused. Main-display screenshots are not exposed
to tools because they could include unapproved apps. See [computer use](computer-use.md).

Simulator settings read the local Xcode installation and device inventory
through the desktop host. The selected simulator UUID is saved in the desk
preferences. Refresh and boot contact the local Simulator service.

Finding the repositories inside a project folder reads the local filesystem
only, folder listings and each repository's HEAD file; it runs no program and
sends nothing anywhere. The chosen list stays in the desk preferences.

### Git publication and its local record

The host gateway uses the person's forge credentials to push an exact commit
and tree to an approved, pinned repository. Pushes send Git objects and an
explicit branch refspec and lease. Pull-request creation, updates, reviews,
merges and comments send their requested fields and text to that pinned forge
repository. The first repository push and rewrites require approval; owned
branch continuations are bound to the recorded requester and head. Settings ›
Permissions chooses Ask, Always or Never for steering an agent's own writes,
with project overrides, and controls recording of observed outside heads.

Pins, private mirrors and append-only Git records stay in the host state
folder. Records retain requester, operation, repository, branch or PR, head,
approval, time and outcome; command observations omit bodies and URL userinfo.
Outside attribution comes from remote observation. Disabling outside recording
stops those observations being recorded; gateway writes remain recorded.
Existing local records remain until removed with their state. Published Git
objects and forge text follow the remote service's retention rules.

For a pull-request review, the host reads the PR number, head, destination
ref and destination commit from the pinned GitHub repository. Without a pin,
it reads the explicit GitHub origin proposal for an informational review;
that review cannot authorize an automatic merge. Before an automatic
review-backed merge it reads the PR and destination branch again. After a
merge submission, and when reconciling an uncertain submission, the host asks
GitHub's GraphQL API for the PR state, merged flag, merge-queue entry and
auto-merge request. These on-demand reads name the repository and PR number;
they use the existing host forge login. No review text or local journal is
sent with these reads. The observation is point-in-time and is not an atomic
lease on the destination branch.

Opening the issue and pull request picker or changing its search reads from
github.com using the existing `gh` login and shell grant. The host verifies
the draft’s project or conversation checkout locally. It uses the project’s
pin or reads the checkout’s raw GitHub origin locally for this lookup. The
request sends the repository name and either an item number, a title search
of up to 300 characters, or the request for the latest open items. The
picker returns up to 30 open references with their titles and kinds. The
lookup creates no pin or publication authority. Send reads the chosen
reference’s title, body and discussion through the same login.

When a detached conversation omits the PR number in view, checks, review or comment, the host reads that conversation's intact successful creation records locally and asks the pinned GitHub repository for each recorded PR's number, state and head branch. The outbound request names the repository and PR number and uses the host's existing forge login; the local journal and conversation identity are not sent. Follow-on plugin view and checks reads explicitly name the pinned repository on github.com through the existing shell grant; the review-link API read also names github.com as its hostname. This is on demand, with no background polling. Only a unique open matching creation is selected; the capability returns minimal selection metadata, and the existing tool reads and write checks still apply.

Settling review threads adds three GraphQL requests to the pinned GitHub repository, all on the host's existing forge login and all on demand. Before a settle, and when a plugin lists them, the host reads the pull request's review threads: one fixed query naming the repository and PR number as variables, returning the signed-in login, up to 100 threads with their id, path, line, resolved state, and each comment's author login, author type and body, and whether more threads or comments exist. A fixed thread is resolved with `resolveReviewThread`, which sends only the thread id. A declined thread is answered with `addPullRequestReviewThreadReply`, which sends the thread id and the one-sentence answer with the desk's marker line before it. Review text read back stays in memory for the call; only the first comment, bounded, goes to the plugin. `review-threads.json` in the host state folder keeps, per repository and PR, the repair rounds in which each bot reviewer's threads were settled and the ids of threads the desk answered. It holds no review text. A pull request's entries are dropped seven days after a read first sees it closed or merged (a reopen cancels that), or after 90 days with no settle on it, so the file stays small. A copy that cannot be read is renamed `review-threads.json.corrupt-<time>` beside it and kept for the person to inspect or remove.

### Optional: agents finish after Quit (macOS)

**Keep agents running after HarnessDesk quits** (Settings › General) is off by
default and stored with the desk's preferences. With it on, quitting while work
is under way keeps this same app process, and the agents it started, running
until that work ends: the app's windows close, the Dock icon hides and the menu bar item
says how many are finishing. No other process is started, no listener is
added, and the loopback socket, client door and phone link stay exactly as
they were while the app was open. Nothing keeps the Mac awake: a sleeping Mac
runs nothing, and the work goes on when it wakes. A shutdown, logout, update
install, **Quit Now** or a termination signal stops the agents as Quit always
did.

### Optional Machines access over SSH

Machines connects to a computer you name, through your system SSH client and
SSH configuration. A status command reads the remote host's version, protocol
version, loopback port and launch token. **Start** sends a start command only
after you ask. Once open, the window's HTTP and WebSocket traffic follows the
SSH forward. HarnessDesk services receive no Machines traffic.

This Mac saves the names and SSH destinations you add. Launch tokens stay
in the connection and the remote host's owner-only state file. The other
computer runs the host, holds its files and conversations, and makes requests
its agents and tools normally make from that computer. The window has no
desktop bridge and uses an isolated browser session. Closing the window,
removing a saved machine or quitting closes the connection.

### Optional local phone access

Settings › Mobile › Enable Mobile enables a LAN WebSocket listener.
`HARNESSDESK_PHONE_LINK=1` is only the default for a desk with no explicit choice.
A background host has no window, so `harnessdesk-host phone on` enables the same
listener and `harnessdesk-host phone pair` shows the code and asks its person
before a phone is let in. Those commands reach the host over loopback with the
launch token from its owner-only state file, and draw the code locally.
Settings › Mobile
issues a code containing the desk's public key, local endpoints and an
enrollment secret that works once for ten minutes. The phone proves its key;
the person allows or declines it on the desk. Pairing requires no account link
and sends nothing to the account service. Session traffic is encrypted between
the paired phone and this desk. The desk keeps, in memory only, a random id for
each code, the ids of the last eight codes spent and the ids of the last eight
that a newer code replaced (making a code ends every other live one), so its own
window can say why a code no longer works; neither the id nor those lists are in
the code or ever sent to a phone. While the desk asks about a phone, it also
keeps a digest of the code's secret with that phone's device id, in memory only,
and the name it gave first, so the same phone can come back to the question if its
link drops; it goes when the question is answered or its time ends, and nothing
more is sent to the phone. If the time ends while the phone is away, the question
stays on the desk to say that the phone has gone: its name, public key and device
id stay in memory until the question is closed, a new code is made or Mobile
stops. The device id also stays with that spent code's digest, among the last
spent codes the desk remembers, so that only this phone is told it came too late.
It also keeps, in memory only, up to five
connection attempts it refused in the last ten minutes: when, one of seven reasons
(not paired, removed, code expired or replaced, code used, code not matched, key
not proven, desk full) and the name the phone gave itself, cleaned (markup,
control, format and double-quote characters removed, names composed to NFC, runs of more than two combining marks cut) and cut to forty
characters; a code the desk never issued records no name. A count of attempts the
cap pushed off is kept for the same ten minutes. No code, key or
address is kept, and the list is read only through the window's `phone/state`,
never by a phone. A refused phone is told only the coarse reason (not paired,
removed, or code not accepted) over its encrypted session.

A paired phone can receive the Lead thread and redacted work projections,
page active and archived session metadata, and read their redacted transcripts.
The desk also hides values assigned to named sign-in fields such as
`pairingCode`, `userCode`, `otp`, `code_verifier` and `pushKey`.
A command with one of these assignments needs review on the desk. This
best-effort text filter cannot identify an unlabelled short number as a code.
It also receives up to 50 sorted, scrubbed admitted project names for starting
a session, including projects with no sessions yet; ambiguous names and the
folders the desk makes for no-folder chats are omitted, and no project root
paths are sent. A session with no title of its own is named, as on the desk,
from the scrubbed first line of its opening message.
A conversation it reads carries the name of the model the session is on, as
the session's own list names it. Of a conversation nobody holds open, that and
its permissions are what its next message runs on, from what the desk keeps
for it; what the desk cannot say is left out.
The Team row in `workspace/read` and the `workspace` event can preview a
readable seat's pending request as `team.ask`. When the request has a
conversation card, the preview also carries `session` (the runtime and
session ID joined by a colon) and `request` (the card ID used to answer the
approval or question). A paired browser gets these two preview fields only
with Answer enabled. Its conversation access still lets it read the request.
A phone with Read can also search the words of the conversations it lists. The
desk searches its own stored transcripts (messages, never tool output) and
sends back, for each matching conversation, its id and one matching line,
taken from the whole message scrubbed as its thread shows it, so a value the
thread hides across several lines stays hidden, and at most about 140
characters. A line counts only
where the words searched for are readable after the scrub, never where they
meet the mark the scrub leaves in place of what it removed. The desk does not keep the
query.
While a conversation is working, a phone with Read is also told which
conversation moved (its id, at most once a second for each, never a word of
it), so the one it has open is read again as steps and output arrive. Only
the person's own conversations, the ones the phone can open, are named.
An answer, and what the person wrote themselves, are sent whole up to 32,000
characters each, as much as a phone may send in one message; a longer one ends
at the end of a paragraph, a table or a code block, or at a line of the block
that does not fit when what stands before it is less than half of that, and its
turn says it was cut (`cut`). Every other text of a thread is short, 4,000
characters at most: among them the message that starts or continues a Team
seat's work, which the desk writes and which can carry a diff. In an answer's
inline code, and anywhere in the person's own words, a path is sent as written
when it cannot be a place on this computer: its first folder is not one a
computer usually has and is not on this one, and no part of it is the project,
its main checkout or the home folder. What follows
its `?` or `#` is not sent, nor is a part of it that could be a token or a
sign-in: whatever stands after a part such as `invite`, `reset`, `token` or
`keys`, or after `room`, `session`, `device` or `code` unless it is a number of
three digits at most or an ordinary word (`/sessions/42`, `/devices/register`), a
name with something after a `:`, a number of 13 digits or more, a UUID, 8
characters or more that mix letters and digits, and 16 or more that are not
plain words.

A path that is a place on this computer is sent, in an answer, in the person's
own words and in a step's output, as far as it says which file is meant. Inside
the project it is the path from the project's folder; in its main checkout the
same with `…/` in front, and those two folders themselves are `…/` and their
name. Under `/usr`, `/bin`, `/sbin` and `/etc`, which every computer has, and for
`/dev/null`, it is sent whole when each part of it is a plain name. Anywhere else
it is `…/` and the file's own name, and a folder is `…` with no name: a name
without an ending (`README`, `id_rsa`) or with a site's (`acme.com`) counts as a
folder's. A line number stays with it. The file's name goes too when it could be
a key or has the name of the home folder of whose computer this is in it. A path
on another computer (`\\server\share\…`), one with a drive's letter and one
written for a link (`%2FUsers%2F…`) are held to the same.

In a block of code of an answer or the person's own words, `‹hidden here›` stands
for what is kept back, as in a line of a diff; in a sentence, inline code
included, and in a step's output it is `…`.

A link in those three is sent whole when it carries no name or password, no
part of it looks like a key, and what follows its `?` and `#` is only short
words, plain numbers or line marks; else only its host is. Counted as a key,
with percent signs read first:

- any part after one such as `invite`, `join`, `reset`, `verify`, `login`,
  `token`, `keys`, `share`, `s`, `pin`, `pair`, `accept`, `license` or
  `webhooks`, and a part that has such a word and more in it
  (`invite-happy-tiger`), unless the rest are ordinary words of a page's name
  (`how-to-reset-your-password`);
- any part after `code`, `device`, `meeting`, `room`, `session`, `ticket`,
  `access`, `sign`, `link` or `connect`, one or many of them, unless the link is
  one of a manual (`docs.…`, `/docs/…`) and the part is an ordinary page's name
  (`/docs/sessions/overview`);
- letters and digits mixed that are no version, date or short name, and letters
  that do not follow each other in words;
- a number of six digits or more, unless it stands after a word such as `pull`,
  `issues`, `runs`, `job` or `questions`, and one of more than 12 anywhere;
- what follows a short address (`x.gg`, `ab.ly`) or a meeting's, and what
  follows the first word of a program's own link when that is one of the words
  above (`app://invite/…`);
- a value in a query that has no name, or a name such as `code`, `token`, `sig`,
  `state` or `email`.

A repository's link keeps its owner, its name, a commit's id and a file's path. A
video's id at `youtube.com/watch?v=` and a heading at `nodejs.org` are kept by
their form. A link to a file on this computer is sent as that file's place. Where
the words of a link are an address on another site than it leads to, that site is
written beside it. A message with more than 3,000 links is sent without any of
this: every place in it is hidden, every link that has more than a host is cut to
it, and its turn says it was cut (`cut`). A title, a note, a seat's brief and
everything a phone may answer keep the strict rule: no path, and of a link its
host.

Every other key-shaped string, named secret and address stays redacted. The desk
keeps a message's cleaned words in memory beside the message, and cleans it
again when its words, the project's folders or what the disk answers for its
paths changed.

In a title, a note, an answer and the person's words, a run of 40 or more
letters, digits, slashes, hyphens and underscores is taken for a key unless it
is one letter repeated or reads as words joined together: no digit in front of
a letter, no capital inside a word, few digits, and letters that follow each
other in words. A passphrase made of real words reads as words, so one is
hidden by its name: a value called a recovery, seed, backup, wallet or pass
phrase, seed or recovery words, a recovery key or code, or a mnemonic, with the
lines of words it goes on over, or that stand under it as under a heading, in a
block of code too. In an
answer and the person's words a sentence after `recovery codes:` is sent. A project's name is its folder's own and is
never hidden for its length. Known key forms, named secrets, the lines of a
private key and addresses are looked for first, in names too. A program's
output, a file's lines, a command and everything a phone may answer only when
it is shown whole (a tool call, a plugin's or a Flow's step, a check to run
again, a line the Lead proposes) keep the stricter rule: there every such run
counts as a key.

Command output tails are limited to 40 lines, 300 characters per line and 8 KB
per step. Diff hunks carry at most 400 lines per file and 1,500 per turn,
300 characters per line; totals remain complete. Output is scrubbed like
transcript text, with absolute paths rewritten to project paths and
key-shaped strings and addresses redacted; a link in a step's output is held to
the rule for links above. A line of a diff is sent as it is in
the file, with `‹hidden here›` in place of what is kept back: a key, a value
its name says is secret, who signs in to a link, a person's address, and a
folder of this computer (the home, the project, a temporary one or another that
is found on it). A path's last name is kept, and a path in the project keeps
what follows the project's folder. A character that cannot be seen, or that
turns the order of the ones around it, is written out by its number
(`‹U+202E›`). Its file then carries `hidden`. A longer
line ends in `‹line goes on›`. A route, an import and a system's own place such
as `/usr/bin/env` are sent as written, and so are a value of three characters or
fewer, an address at a name kept for examples and tests (`example.com`, `.test`),
a package's digest and the commit an action or a package is held at. A serialized thread is capped at
512 KB, retaining recent entries and bounded recent hunks so it fits the relay;
past that the older long texts are cut to 4,000 characters, and marked, before
an entry is left out.
Conversation row IDs and phone approval aliases are full SHA-256 digests of
tagged identifiers; predictable inputs can still be guessed. An approval alias
is matched against the target session’s pending requests on the desk, and an
ambiguous alias or legacy ID is refused. A deny may carry the person's typed
reason (`reason`, up to 10,000 characters); after the refusal the desk sends it
to that session as the person's own message, in the running turn where the agent
takes one and otherwise next, the way a deny with a reason on the desk's own
card does, and refuses one on a Team seat's request.
A request that names a change to files shows what else it asks for under them, on
the phone's and the browser's card as on the desk's: a command it runs, an
address, another file, any part of its input that is not the change itself. A
command there is screened as any command on a card is, a path is said as in the
next paragraph, a changed file outside the project included, and a request with
anything cut short or hidden is allowed on the desk only.
A request that is neither a command nor a change to files (to read a file, open
an address, reach a folder or a site) is named on that card as it is on the
desk's: its sentence, its facts, and the folders and sites it reaches. A path is
said as in a command: from the project, `~/…` in the home folder, and as it is
elsewhere. Keys, addresses of people, links with a password in them and the name
of the person's home folder are left out, and then the request is allowed on the
desk only. A notification about it says no path, as before.
An MCP confirmation with no fields uses that same approval call. The phone and
browser receive the server, tool and argument details if the whole request fits
within 2,000 characters and passes the desk's secret and privacy checks. They
can allow it once from the card or decline it. If any detail must be hidden, they
can still decline and the allow decision stays on the desk.
A question the person answered stays in the thread, on the step it was asked
through: its words, the choices they picked and what they typed, scrubbed like
transcript text. What they typed is left out when the question asks for a
password, a key, a code somebody was sent, their login or the number of a card,
an account or a paper, when it is four digits or more and nothing else (unless
the question asks for a number such as a port, an issue or a line), or when the
words may hold a secret.
The desk keeps the newest 100 of a conversation with it, already scrubbed, and
deletes them with the conversation's text: when it is deleted, or when it is
removed and Undo is over.
A thread read of a conversation in a linked worktree says that it is one, and
the name of the branch the worktree was made on, scrubbed like transcript text
and left out when that changes it. Never the worktree's folder.
A thread read of an ordinary session carries the replies waiting in its queue:
each one's id, its words scrubbed like transcript text and cut to 600
characters (a photo is counted, never sent), its send time and whether it is
on its way, at most twenty of them, the reason the queue holds, if it does, and
whether a message is still on its way to the agent with no turn begun for it.
With Run it can create a session in an admitted project or a fresh chat folder,
send text to an active ordinary session, and interrupt a supported running
turn. It can also continue a held queue or discard waiting replies, all or one
by id (`workspace/session/queue`), through the desk's own queue. Session starts and replies may include up to four JPEGs for an agent
that accepts images. The phone redraws them without original metadata and
sends at most 560,000 base64 characters in total. The work thread returns
attachment names and may include the session token count. A phone with Read
can request a visible message’s inline photos through `workspace/thread/photos`
using the session and row IDs. The same JPEG count and size limits apply.
The host never opens local files or fetches URLs for this request. Read also
lets it open a session's change (`workspace/session/changes`): the desk reads
Git in that session's checkout, as Review does, and sends each file's project
path, counts and lines, marked and cut as a turn's change is. In both, a
file that holds credentials (`.env`, a key, a token file) sends its path and
counts only, and a hunk with a secret in it is left out; such a file carries
`hidden` too. A request to change files is shown line by line in the same way.
One of a file that holds credentials, with a hidden part, or with more lines
than are read for a device is allowed at the desk only.
Answer permits
a reply to a pending question through `workspace/question/answer`. The
phone sends the session id, a card digest, selected indices and any requested
free text. The host verifies the card and resolves indices to option ids
before passing the reply to the agent. `workspace/read` advertises
`capabilities.questionOptions: true` when the desk accepts
`questionOptions: true` on `workspace/thread/read`. On that read, a form
question carries `optional: true` when it can be left blank, and the card
carries `canDecline: true` when its agent accepts a decline and its wait is still open. A blank optional
field is sent with `choices: []` and no `text`. Sending requires a choice or text. A decline is sent to
`workspace/question/answer` with `decline: true` and `answers: []` for a
card that offered it. These actions reuse the desk's host methods. With Run it can also set
one permission control of an active ordinary session (`workspace/session/option`:
the session id, the control's id and a listed value), through the desk's own
option change, and only toward more careful: to the current value or one its
agent ranks as more careful (`carefulOrder`), never a risky, disabled,
unranked or planning one, nothing behind a confirmation, nothing while
another control lets an agent answer in the person's place, and nothing on a
conversation the Lead holds. A thread read carries each ranked, enabled
Permissions control that asks no confirmation and is not on Plan, including
one already at its most careful value or frozen by another control, which
lists its current value as its only choice: each control's id, the agent's
scrubbed label and choice descriptions, the current value and the pickable
values, and whether the current one is risky; no path or account. With Run it
can also change such a session's model or effort (`workspace/session/model`:
the session id, a listed model's id, one of four effort steps). Where that can
be done, a thread read carries the model the session runs on, its effort, and
the models its agent offers it, in the same fields as below and at most 32 KB
of them. A paired browser is sent the same. New sessions may choose a model and effort from the default
runtime's own catalogue; the phone receives its model names, descriptions,
effort choices and fast-tier capability, never a hard-coded model list. It
also receives up to eight agents a session can start on, default first. Each
has an opaque runtime id, the name the desk shows for it, scrubbed, and that agent's
model list; none carries a path or a sign-in. Where an agent has a second account,
the shown name is the one the person typed for that account ("Work"), so a phone is
sent it wherever it is told an agent: on a conversation, a usage row, a choice for
a new session or a Team seat, and in a refusal's sentence. A conversation held by another of
the agent's accounts is refused with the name that account is signed in under. Only
the phone's sign-in list says "account 2" instead, and a paired browser is sent
neither name. A snapshot never starts an agent
for this. An agent other than the default shows the models the desk already
holds, or none if the read is slow or fails. When a person with Run picks an
agent, the device asks about that one (`workspace/agent/models`, with the
agent's id and at most a project's name). The desk then starts the agent, as
its own window does, unless it waits for a sign-in, and sends the same row with
what a start there begins with: model, effort and permission controls, or a
sentence saying why it cannot start. An agent may open a draft of its own
to say this; no message is sent, and no session is listed. A start may name one of those
agents; its model, effort and permissions are checked against that agent's own
catalogue and controls. A phone can also do six more things with what it is shown
(`docs/phone-actions.md`). With Run it sends words to add to a running turn or
to the Lead's worker, each with a key it made; the desk keeps, for 48 hours in
`phone-acts.json` in its state directory, each such key with the device id
that sent it, what it was for and its short answer, and never the words. A
phone or browser that lost Run and asks again with its key is still sent that
short answer while it has Read. With
Read it is sent a session's background tasks (each one's id, label, kind,
state, command line, times and a one-line summary, never its output) and a
review's findings (each one's title, text of at most 1,200 characters,
category, state, round, and a repository-relative file and line). Waiting
findings carry a flag and the list carries a decision stamp. With Run, phones
and browsers send the Team id, stamp, once-only key and the short ids of
findings to send back or dismiss. The host refuses remote security dismissals.
With Run it is sent, before a check is run again, that check's exact command and the commit
it would run at; a command that names a home folder or holds what reads as a
key is not sent and not run from a phone. The Lead's timetable and the Lead's
window reach a phone with each project's name in place of its folder's path; a
worker's request there keeps the command, file and working folder it asks about,
which the person reads before answering.
A paired browser (`docs/device-kinds.md`) is a device of its own kind, made
with **Show link** and reaching this computer through the account's relay only.
It is granted reading, and Start work and Answer only by the two switches on
its row in Settings › Mobile. The page it shows comes from the account's site,
and it is sent less than a phone: the work's rows, the text and changes of the
conversations and Teams the person opens, the names of the desk's open projects,
its agents and their models, how full each usage window is, the Lead's
conversation and timetable, and plugin cards. It is sent no account name, no
cost or balance, none of the Lead's memory, rules or settings, and no
notification. It sends what the person types and chooses there: a message, a
photo, a Team's goal, an answer, each with a key where doing it twice would
matter. A browser let in before it could read conversations is sent only the
desk's name, the work's rows, one Team's run and that Team's change, until the
person allows more at the computer. Everything it is sent passes through the
account's relay encrypted end to end between the desk and the page. The desk
tells a device its kind and grants as it pairs or signs in. A pairing code
says which kind it pairs. With Settings › Mobile › **Let paired phones start a saved Flow** on (it starts
off; `harnessdesk-host phone flows on` on a host with no window), a phone with Run can start a Flow saved in an open project as a Team run
(`docs/phone-team.md`). It sends the project's name, the Flow's catalogue id, a
revision, a goal of at most 2,000 characters and a key it made; never Flow
text, seats or commands. It is sent, for the Flows it can start, each one's id,
revision, name, summary, role names with their ceilings, check names and person steps.
For saved Flows it cannot start, only a phone gets `atComputer` with a cleaned
name and reason (at most 80 and 240 characters respectively, up to 50 rows).
No file name, id, revision, path or Flow text goes in those rows.
For a preview it gets the desk's name, the agent and model each seat would get,
each saved check's command or the project's suggested test command for Write
and review (a Flow whose command names a
home folder or holds what reads as a key, a cookie header or another
credential is not offered to a phone, and neither is one whose file name is an
address or key-shaped), the Flow's
loop limit and the starts left today. The desk keeps the switch, the day's count and, for 48
hours, each key with the device id that sent it and its outcome (the Team and
Run ids, or the refusal's sentence; for a stop, the Team and the Run it stops) in `phone-starts.json` in its state
directory; the goal's text is not kept there. A `phone-starts.json` the desk
cannot read is left as it is and, once the person sets the switch again, kept
beside the new one as `phone-starts.json.damaged-<hash>`. A Run started this way records
the phone's device id and name. With Read, a phone can read a Team's latest
Flow run: the Run id, the Flow's name, the name of the phone that started it,
each round's role and answer word, each check's command scrubbed as a thread's text is, its exit status and commit
(nothing a check printed: that stays in the desk's evidence),
each reviewing seat's agent, verdict word and commit, the writing checkout's
current commit and branch name, the name and state of each step of the Flow,
the Flow's steps with what leads to what (names, kinds, counts and answer
words), and what the Run waits on (a seat's request,
by the id the phone's answer takes). It can read the writing seat's change as
it reads a session's, and with Run stop the Run it names by its id. No path, sign-in or token is
in any of it. The notification for a Team that needs its person is the
Inbox's existing one and carries nothing new. It can also send to the Lead, stop or resume
it, answer its cards and permitted worker questions, and request required
checks. Approval decisions require Answer. So do setting, raising or turning off the
Lead's spending limit, switching what the Lead may do on its own, taking back a
saved approval, applying or declining a change the Lead proposed to its settings, and
keeping, declining or forgetting an entry of its memory. The phone never writes the
Lead's rules, deadline or memory, and never changes its key, its agent or its other
settings. Read, Run and Answer grants bound its
surface. Lead worker cards can carry complete bounded request details, including
extra permissions. Saved approvals expose target descriptions and counts; each
automatically allowed file change adds its exact bounded diff to that rule’s
retained entries in `savedApprovals`. The paired phone receives this bounded
history, including read-only revoked rows and an uncertainty flag for unacknowledged dispatches; it is excluded from the Lead provider conversation. Each paired phone also gets a push key of its own when it pairs, inside the
encrypted session, and again on every later sign-in, so a phone that did not keep it has it again; the desk seals
that phone's pushes with it (see the account section) and no service ever holds it. The same two welcome messages (`enroll.ok` when a phone pairs, `auth.ok` on every sign-in) also say what the desk runs on, as one word, `mac`, `windows` or `linux`, so the phone can call it a Mac or a PC; a desk on any other platform leaves the word out. The desk identity, paired-device keys and push keys, grants, revocations and port
live under `phone-link/` in the local state folder, with each phone's name, when
it paired and when it was last seen (the time its last connection ended, or
signed in while it is connected), and for a browser when a switch of its was last
turned on and which ones went off because it stayed away. Removing a phone closes its
connection and requires pairing again. A phone can remove itself: Disconnect on
the phone calls `phone/unpair` (read tier), which the phone link names with the
calling phone, so it never reaches another phone; the desk removes it exactly as
Remove in Settings › Mobile does, its account link included, and closes its link. A call that would remove no phone is refused rather than answered as done. Turning Mobile off closes LAN and relay
connections but keeps the independent pairing registry; turning it back on uses
the same identity and pairings. Account sign-out and deletion do not remove this
separate registry or change the Mobile choice. Relay access retains its own
account sign-in and Reachable requirements.

A phone can also ask whether a notification can reach it while its app is closed (`phone/alerts/read`, read tier, named with the calling phone the same way). With the ask the phone may say three things about itself: whether iOS lets the app notify (`allowed`, `denied` or `notAsked`), whether the account service took its push registration for the device id it uses here (`registered`), and whether it is signed in to a HarnessDesk account at all (`account`: `signedIn` or `signedOut`). The desk keeps the latest of those per paired phone in memory only, never on disk and never sent on, and forgets it when the phone is removed; Settings › Mobile shows the same answer on that phone's row. The account service tells the desk nothing about a phone's push registration (no request reads it), so the answer rests on the desk's own facts and the phone's word alone. The answer is a yes or no, one of seven reasons (no account on the computer, Reachable off, the phone not linked by that account, the phone signed in but not linked by the account this computer uses, no push key for the phone, notifications not allowed on the phone, the phone not registered with the account), a flag when the yes is unconfirmed because the phone said nothing of itself, and one sentence; it carries no account name, address or token. When a paired phone that has not said it is signed out asks, or signs in through the relay, and the account's last-read list of linked phones does not name it, the desk reads that list again at once (`GET /v1/desk/account`, the same request as every other read of the account, at most once in five seconds for one phone), since nothing reads it on a timer. When any paired phone's answer changes — the computer's account or Reachable, a link, a phone's own report — the desk sends the topic `alerts` (read tier) with `{ v: 1 }` and nothing else, and each phone asks again for its own answer.

A paired phone with Read can also list and read the cards of plugins the person allowed **Show cards on your phone** (`phone/cards/list`, `phone/cards/read`; `docs/phone-cards.md`). A card is the plugin's own panel, built again on the desk from its known blocks and nothing else: no field a plugin adds is sent, its text is scrubbed like transcript text (paths on the desk, addresses and key-shaped strings redacted), a table sends at most three columns, and a card is at most 64 KB. A button is sent as its label, a 16-hex-digit name derived from it (a prefix of a SHA-256 digest) and whether it asks first, never as the command or argument behind it. The plugin's manifest id and name and each card's name, label, a revision digest and the time it last changed come with the list. With Read, a phone can also read a picture or video a card shows (`phone/cards/media`), from the plugin's own kept artifacts, in pieces of at most 512 KB, with its type, size and SHA-256, never its project path; only an artifact the card shows now, and only as the kind its block names. With Run, a press (`phone/cards/press`) names the card and the button's name, and the desk runs the command the button has on the card as it is now. A button whose command performs a step the plugin declared as needing a person answers with a question instead: an id, the step's sentence, the plugin's id and name, whether it can be undone and when it expires (five minutes); with Answer, the phone's yes or no (`phone/cards/answer`) is written to the same consent record as the desk's answers to plugin steps (when, the plugin, the step, the sentence, the answer and who gave it: `person`, or `deadline` for an expired question, or `host` when its card went), and a yes that cannot be written there is not acted on. The desk keeps the waiting questions, at most 32, and each card's revision, in memory only. When a plugin's cards change the desk sends the topic `cards` (read tier) with `{ v: 1, plugins }`, the manifest ids of the plugins whose cards changed, at most once a second, and no words of any card. A phone reaches nothing through a card but the plugin's own commands and artifacts, and the desk fetches nothing for it.

Over the authenticated phone link, Read can fetch a live Flow question
through `consent/pending/read`. A complete view carries the request id and
revision, Team, Run, role and card, provider and action, marked sentence,
details, job target, resolved input, reversibility, standing eligibility,
creation time and deadline. A missing Team or values needing redaction,
truncation or unsupported formatting yield only the id, revision,
`deskOnly: true` and **Continue on desktop**. Answer sends the id, expected
revision, choice
and optional standing flag. The host checks the current view before accepting
it. A presence update announces a change without the question. Inbox entries
use a Team target or a counted notice. Account-linked notification delivery
uses the Team destination and a separate collapse identity per question.
The notification cannot authorize the action. Eligible job progress rows
may add Run, role, card and optional Team ids. They carry no project path,
full log or artifact bytes. See the [wire contract](../packages/phone-link/lead.md#flow-questions-and-jobs).

The same plugins can send the person a note (`ctx.notify`, the `notify` proposal; `docs/phone-cards.md`). A note is its plugin's manifest id and name, a title of one line (at most 120 characters, scrubbed as card text is), the name of one of the plugin's cards or none, when it was sent, and for a summary how many notes it stands for. The desk sends at most three of a plugin's notes an hour and folds the rest into one summary when the hour is up. It keeps the newest 50 notes in memory only and drops a plugin's notes when the plugin stops or is removed. With Read, a phone reads its notes (`phone/cards/notes`, named with the calling phone the same way as `phone/alerts/read`) and mutes or unmutes a plugin for itself (`phone/cards/mute`); the desk keeps each phone's mutes, the phone's device id and the plugin ids it muted, in `phone-cards/mutes.json` in its home, and drops a phone's entry when the phone is removed. When a note is sent or goes, or a mute changes, the desk sends the topic `notes` (read tier) with `{ v: 1 }` and nothing else. A note is pushed to each account-linked phone that has not muted its plugin, sealed like the desk's other pushes (see the account section). The workspace snapshot also carries up to two of the desk's running or queued plugin jobs as Live Activity rows, from plugins allowed **Show cards on your phone**: each job's plugin id and name, its id, its title (scrubbed, at most 80 characters), queued or running, how far along it is in hundredths, and its progress message (scrubbed, at most 40 characters), with a count of the rest.

### Signing agents in from a phone

Off for every phone until its person allows it for that phone, in Settings ›
Mobile or with `harnessdesk-host phone sign-ins <id> on`. It is a permission of its own,
`signIn`, and no default or other permission includes it.

A phone with it receives, over its end-to-end encrypted session, each agent's id,
name and brand, whether it is signed in, the ways a phone can finish, and for the
rest the command to run on the computer. It never receives an account name,
address or plan. The phone that starts a sign-in, and only that phone, also
receives the vendor's page and the code to type, and may send back the code the
page showed. Other phones with the permission hear that the agent is busy. The
topic `signIns` carries `{ v: 1 }` and nothing else.

The agent's own tool on this computer makes the sign-in and talks to its vendor
as it does for any other sign-in. The phone's browser opens the vendor's page
directly. What the sign-in makes stays where the agent keeps it on this computer
and is never sent to a phone or to another computer. This path adds no request of
HarnessDesk's own; an agent signed in from a phone is then used as one signed in
at the desk is.

The page and the code are kept in memory until the sign-in ends, at most fifteen
minutes, and how it ended for ten more. They are in no file, log or notification.
The host log records when a phone sign-in started and ended, with the phone's
device id, the agent, the way and the outcome. The full contract is
[phone-sign-in.md](phone-sign-in.md).

### Optional phone use of this computer's apps

Off until Settings › Mobile › **Use this computer's apps from a phone** is
turned on, and then only for a paired phone granted **Use apps** (its own
`screen` tier, never a default). The switch lives in `phone-screen.json` in the
desk home, apart from restorable preferences, so importing a backup never turns
it on; a file that cannot be read counts as off. Settings shows the Screen
Recording and Accessibility grants; requesting one is an explicit desktop
settings operation, and the helper never prompts. No remote endpoint is added.

A phone with Use apps receives the open windows (app name, bundle id, title,
size, whether frontmost or full screen) and the installed and running apps
(name and bundle id, each one's place in the Mac's Dock and when it was last opened, when known), with 64×64 icons on request (of the windows' apps with the list, and of up to 64 named apps a call through `screen/icons`) — never those of the apps
computer use blocks outright, HarnessDesk included. During a session it receives one app window's picture as H.264
frames, sealed in the paired phone's existing end-to-end session (plaintext
kind `0x02`), over the local network or the account relay, which sees only
ciphertext and frame sizes. The phone sends pointer, scroll, key and text
events into that window. After the phone's own input the desk also tells it
what has the keyboard in that app: whether it is a text field, whether it
hides its text, and its frame on the picture — never the field's name or
contents. The picture carries the pointer, and leaves out the windows of any
other running copy of the same app. Frames exist only in memory between
capture and the socket: nothing is recorded, transcribed or sent to an agent
or provider, and typed text never appears in a log, the stats or an error.

The one thing written down is where a fitted window was: the helper reports a
window's frame before it moves it, and the host keeps those frames in
`phone-screen/fits.json` in the desk home — process id, window number, the
frame before the fit and up to four frames it was fitted to, no titles or
pictures — so a crash still puts the window back. The window moves only once
that file holds the frame asked for (the frame of a window macOS places
elsewhere is written just after); a window the host cannot record is streamed
where it is. The list empties as windows are restored. See
[this computer's apps on a phone](phone-screen.md).

### Optional Lead requests

Lead requires Settings › Lead › Enable Lead (or the launch default
`HARNESSDESK_LEAD=1` when no explicit choice exists), a signed-in agent that can be
held to managing or a configured provider key, and a runtime whose permission model blocks the network for its restricted
child. The desktop app's bundled Node is downloaded from nodejs.org when the app
is built or started from source, never by the installed app. Source startup
uses the same pinned SHA-256 verification and continues if the fetch fails.
Packing the macOS app for the architecture the build machine is not downloads
that architecture's agent SDK package from the npm registry and checks it
against `pnpm-lock.yaml`; the installed app downloads neither. Its host sends model requests containing
the project root, system instructions, conversation, approved contract and tool
results to whoever runs the Lead: a session of the signed-in agent the person chose, over that
agent's own sign-in and connection, or the configured provider transport when it runs on a
key. An agent's session sends what that agent's own program sends in any conversation, and
the desk adds nothing to it: no sign-in, account address or key is read or passed on, and
its program is started with the machine's own variables (path, home, locale, proxy and
certificates) and the ones that say where its sign-in is, and nothing else of the person's
environment. Codex also reads the `AGENTS.md` (or the `AGENTS.override.md` in its place) in
the person's own Codex folder, as it does in every conversation. It
runs in an empty folder the desk owns and is given no file, shell, web or tool server.
When one agent runs out, another vendor's agent the person signed in may receive the
same conversation; Settings › Lead › When it runs out names it or turns that off. While
nobody is there nothing is sent unless the person switched that agent on. A line of
finished work that asks for another agent's opinion opens one read-only session of an
agent the person signed in, in that work's folder, with the work's title and the lines
asked about. When asked to manage project chats,
these results can include their titles, state and redacted transcript projections.
Chat reads are bounded to 12,000 serialized bytes, with separate counts for
omitted raw source turns (`omittedSourceTurns`) and projected phone entries
(`omittedPhoneEntries`); partial text still sets `truncated`. The phone wire
does not serialize this projection metadata.
Desk-wide read-only tools can also send summary counts, titles, project display
names and states across every project, plus cached account allowance windows,
balances, reset/run-out timestamps and their basis, freshness/errors, running
session totals and cached spend. Allowance is projected field by field from the
Dashboard cache without requesting a vendor refresh; account addresses,
identifiers and credentials are omitted. Accounts share a presentation name and
are distinguished by plan and ordinal. Each account also says how many minutes old its
reading is and whether the last refresh failed. Phone and Lead mark a reading
stale when its read time is unknown or in the future, its freshness period has
ended, or a non-placeholder window has passed its reset. Last-known figures and the
last refresh failure remain visible. The summary names the account
to use first with its window, what is left and its reset (`pacing`); all of it
comes from the same cache. A paired phone's usage rows carry the same
`refreshFailed` flag and, when an allowance is about to be lost, a `pacing` entry
(the row's id and name, the label the Lead gives that account — agent, plan and
account number, never an address — the window, what is left, the reset and the read time);
no account address travels in either. The phone's agent, allowance and session
rows (`PhoneWorkAllowance`, `PhoneSeatUsage`, `PhoneSessionRow`, `PhoneAgentLabel`,
`PhoneAgentChoice`) also carry an optional `brand`: the key of the mark the desktop
draws for that agent (`brandForRuntime`), lower-case letters and digits only, never
a label or an account. The phone's usage also carries `spentTodaySaid`, one of a
few fixed sentences saying what today's spend counts and whether it is a price
or a bill; it carries no account, path or figure. Each of its ranges (`week`,
`month`) carries the same kind of sentence as `spentSaid`, with the range's
length in days, and `spentBasis`, the ledger's pricing word (`listPrice`,
`vendorMetered` or `mixed`). Skill-use counts are a separate read.
For transcript reads and chat actions, only ordinary sessions in the selected canonical project are available; Team
seats and other projects are refused. Chat state notifications contain ids and
state, not transcript bytes. Ordinary delegated chats use the desk's saved session
permissions and their agent's existing connection and spend. Provider credentials stay in the
host; the child asks through a bounded provider-send port. Workers retain their
own agent connections. Lead's journal, plan decisions, allowances and worker
observations stay in the desk's state folder, as does its work ledger,
`lead/work.json`: work titles, project display names, chat, Team and pull
request references, host-written stage facts (including whether the person or the Lead stopped a chat, with the turn it stopped, recorded as the stop is sent and kept at most a minute), and the Lead's own notes, at most
256 items and closed items for 30 days. It also holds the reminders the Lead set: each one's text (at most 200 characters), whom it is for, the item it belongs to, its due time and whether it is set, fired or cancelled, and for a fired one whether the Lead's message about it was written (`delivery`: said or missed, with `deliveredAt`), plus the key of its last wake and whether it was retried (`wakeKey`, `retried`, kept in the file and never sent); at most 20 are set at once, and an ended one is kept for 7 days. Reminders ride the same Lead request block and the same phone board, scrubbed, and nothing else. A damaged ledger file is renamed beside it as `work.json.damaged-<date>`, never sent anywhere. Up to 3 KB of the open items rides each
Lead model request; a paired phone reads the same board, scrubbed.
Presence is kept in `lead/presence.json` in the same folder: for each window or paired phone an opaque device id, its short label, when it last looked and which digest it dismissed; the spans of the last few digests dismissed on any device, each with the journal revision and spend where its digest was built (no device name), the revision and spend where each pending digest ends, and which brief was dismissed; the clock and answer receipts (option label, device label, time) for asks that set one; the morning brief setting; and the day's observer spend. Nothing in it leaves the desk except the digest itself, which a paired phone reads and the optional summary call sends to the provider the Lead already uses: the digest's item titles, facts and counts (at most eight items), under the Lead's key, nothing else from the thread. Those titles now also come from the desk itself and from what the person or the Lead kept and set: the titles of desk Teams and chats that came to need the person or finished, the text of notes kept in memory, the text of the person's reminders that fired, and the names of settings applied, each clipped to the digest's title length. The morning brief's push still carries counts only (needs you, reminders, done, stopped), never a title, a note or a reminder's text, and a brief with nothing those counts cover pushes nothing. A host of another version reads the record leniently: unknown digest fields are left out and only a digest it cannot read is dropped; a host older than this change does not know the new digest fields and sets the file aside, starting presence empty (seen marks, asks' clocks and the brief setting), which loses no work or thread. Phones read the digest through the same view and ignore fields they do not know. The morning brief rides the phone link's `notices` topic as a title and body capped at 80 and 240 characters. Stop ends the active request and
owned work without deleting files; disabling the startup opt-in leaves the
journal on disk. The desktop probes its embedded runtime first, then its bundled or locally
fetched Node. If no candidate passes, Lead reports unavailable before sending
a request.

Autonomy is kept in `lead/autonomy.json` in the same folder: the full version history of each of the three rule sections the person edited (their own words, up to 3000 characters a section and 20 versions), what the person has acknowledged of a changed default, the deadline of the goal in hand (the goal's id and two times), the history of the person's changes (the last 64: the time and, for each, a mode moved from and to, a rules section and the version saved, or the deadline set or cleared; no words of the rules), and the ids of the live runs the Lead started on its own, which the host counts against its cap. The modes, the sections in force and the deadline are also in the Lead's journal. Nothing in the file leaves the desk except through the Lead's own request: the sections in force are part of the standing instructions of a new conversation epoch, so the provider the Lead already uses receives them under its key, nothing else from the file. The file also keeps the Lead's last 16 proposals to change a mode or a rule section, each with its words (a line to add, or a section's new words, up to 3000 characters), its state, the place in the conversation it was made (the Lead's journal position and the person's latest message), the shipped default's version when it was made over unedited words, and its last 8 events with their times; and the person's last 32 Noes, each the proposal's id, a key for the change (the kind and mode, the section and the added line, or a hash of a section's whole words), the time and the person's message position. A proposal's words leave the desk only as the person's own section once they apply it, and the Lead's own requests carry each proposal's state, times and up to 200 characters of its words. A paired phone reads the modes, the sections in force, the newest five saved versions of each edited section with their words and the shipped words, the deadline and the 32 newest changes, and the proposals, with the Lead's words scrubbed like the work board, and can change a mode and apply or decline a proposal, except that a section's whole new words, and a line the scrub changed, are applied at the desk; it cannot edit the words.

The host keeps the Lead's provider conversation in the Lead state folder:
`context.jsonl` (the turns and tool results as sent, bounded at 2 MB, desk
context of each moment replaced by a one-line stub and model reasoning never
stored) and `context-checkpoints.json` (the latest eight summaries, oldest
first; a summary that fails the reply screen keeps its place without its text).
Before stored turns are used again, the desk screens them for credential-shaped
pieces and its configured provider key, replacing rejected pieces in the stored
conversation with the same stand-ins used for requests, preserving tool
correlations. If the protection service is unavailable, it leaves the stored
conversation and journal alone and refuses the operation. The journal records the replacement and one content-free
notice in the thread; a restart completes or discards the replacement according
to that record. New incoming messages still pass their existing admission check.
The summary's section of the person's words is built on the desk from the
person's messages in the Lead's journal, never from what the model wrote or
from an earlier summary's text, and is stored and served as data (each
message's reference and text); the model's own text before its first section
is dropped. The approved plan is stored once, as the host sent it, and sent
again after a summary replaced the part that held it. When the
conversation fills, or the person chooses Summarise now, the host sends the same
conversation to the same provider with one more instruction and stores the
summary it writes; if that fails, the host builds one from the conversation
itself without a request. Each request marks up to four places the provider may
cache; the provider's cache read and write counts are kept in the wake ledger,
and the spend of a summary request is filed marked as compaction.
`lead/context/read` gives the window and a paired phone (read tier) the
context-use and cache facts and the kept summaries' text; it changes nothing.
`lead/context/use` gives the Lead about itself and a paired phone (read tier)
four numbers: the window's size, the latest request's prompt size, that as a
percent, and when the conversation was last summarised, with how long ago in
the desk's words ("2h ago"). No conversation text.

`lead/inbox/read` gives the window and a paired phone (read tier) the one list
of what waits on the person: the Lead's own row with a count, an open question,
waiting Teams and chats, and the kept notices. It is built on the desk from what
the desk already holds and sends nothing anywhere. Every title and body passes
the phone scrub first (titles cut to 160 characters, bodies to 300, and paths on
this machine, addresses and key-shaped strings replaced), on the window as on the phone; ids,
kinds, times, counts and project display names go as they are.

The Lead's memory is kept in the same folder. `lead/memory-store.json` holds the notes (each at most 400 characters, at most 400 in all), the proposals waiting for the person (at most 24), a normalised copy of the proposals the person declined (at most 200, each with the place in the conversation where it was declined, so the same one is not offered again until the person says it again), the Lead's last 40 proposals with what became of each (waiting, kept, kept in the person's words, declined or forgotten, the entry it became, the date, up to 8 dated events such as proposed or asked again, and its words, which Forget and Forget all take out), the date of the last Forget all, the last 40 versions for Undo, whether the Lead may keep its notes without asking, and the day's tidy spend. `lead/memory-conversation.jsonl` is the search copy of the Lead's conversation: the person's messages and the Lead's replies, each cut to 4,000 characters and dated when the desk first saw it, the latest 4,000 kept, and the ids of passages Forget took out (no text). Both are written with owner-only permissions. A damaged store is renamed `memory-store.json.damaged-<date>` beside it and never sent anywhere. `lead/memory.json`, where earlier versions kept the Lead's memory lines, stays in place and is read once to carry its lines across. Core, at most 6 KB, rides the Lead's model requests in its standing instructions; search results, at most 2 KB, ride the request that asked for them. Search runs on the desk. Once a day the tidy sends the observer model the Lead's own notes (at most 80, each quoted with its id, kind and date) under the Lead's key, and nothing else: the person's notes never leave the desk for it, and a tidy that would cost more than what is left of its daily cap is not sent. Forget removes a note from the store and from every saved version of it, including the notes a tidy merged into it, and drops the passages of the search copy that quote it (its words, however spaced, cased or styled, or nearly the same words); a passage that says it in other words stays searchable. Forget all removes every note, proposal and version and empties the search copy. Neither touches the Lead's journal, `lead/<thread>.ndjson` and its sealed segments, which are kept: its `memory-core` records hold each Core the Lead was given and its `memory-epoch` records the Core an epoch began with, note text included, its checkpoints carry the same, and the conversation a note came from stays in its message records. A paired phone reads the inbox and the counts (read tier) and can keep or decline a proposal and forget one note (answer tier); it cannot propose, search, add, edit, move, undo, forget all or change automatic keeping. Memory never goes into a worker's prompt.

### An armed trigger polls the same forge, on its own schedule

Once a project's trigger is explicitly armed on this machine, the desk polls
that forge — as the same signed-in person, with no new credential minted —
without a person asking each time, which is a different boundary from
reading a card's pull request on demand, and the arming review says so before
the switch takes effect: what it reads, how often, and that a fork's contents
are never read for anything beyond deciding whether to open a read-only
review. What it reads becomes bounded, validated facts a firing acts on, held
locally in this machine's own trigger consent, cursors and admission journal
(`~/.harnessdesk`) — never a second copy of the forge's own data, and never
free text from a PR or an issue treated as anything but information. Pausing
or disarming stops the polling immediately; deleting the state folder deletes
the consent and everything it recorded, the same as any other local file.

For a failed check observation, the host can retain up to eight check names
or status contexts from the existing forge response. The Lead quotes those
labels as untrusted text in the repair brief for the matching PR head.

A mention trigger also reads the repository's issue comments, the issue or
pull request a comment is on, the account behind a named person or bot, and
the comment author's permission, all as the same signed-in person. Its
decisions, the comment's first 280 characters as an excerpt (left blank when
the comment looks like it holds a credential, on the desk and on the phone),
a digest of the comment's text (so Re-evaluate can tell it was edited), its
observe/act mode and its work threads (with the asking comment's URL and the
Lead work item the thread is on) are kept in `triggers-mentions.json` in
the state folder, at most 500 decisions and 256 threads. With the Lead on, an
accepted thread is also an item in `lead/work.json`, linking that comment's
URL, the issue or pull request reference and the thread's Teams; nothing
about it leaves the machine beyond the Lead's work cards described above. A
comment that stops the Lead's goal is recorded in the Lead's journal by its
URL, on the stop it caused. Who may ask is read
from the forge at most once in five minutes per account. For open pull requests
already linked to its work, it also reads each pull request (`pulls/{n}`), its
reviews (`pulls/{n}/reviews`), its inline review comments (`pulls/{n}/comments`),
and the comments of a newly submitted review (`pulls/{n}/reviews/{id}/comments`),
all paged and bounded. It reads at most 20 linked pull requests per poll, rotating
between them; independent per-pull-request coverage and a five-minute overlap
are kept in the local trigger cursor. When an older already-open thread is
linked later, the newly eligible earlier interval is read without replaying the
previously covered later interval. A legacy cursor that lacks its prior linked
boundary is kept conservatively from the source baseline; it cannot prove that
earlier missing reviews were backfilled. An addressed, allowed review or inline
comment joins the existing work under the comment rules; its text is not sent
for a new assessment. Draft reviews wait until submitted, and the desk's own
posts do not resume work. Reviewing a still-eligible review decision reads that review
(`pulls/{n}/reviews/{id}`) or inline comment (`pulls/comments/{id}`) again;
an inline comment's parent review is read too. Stop intents retain their existing
durable, one-shot rules. While a work thread
has no pull request, the issue it follows is read on each sweep to see
whether it closed. With the Lead
enabled and a key configured, each comment that passes the trigger's rules is
sent once, as data, to the Lead's provider for a one-sentence assessment: the
trigger id, its handle and what it opens, the repository, the thread's kind,
number and title, and the comment's author and text. A comment that looks
like it contains a credential is never sent, and at most 200 are sent a day.
Each such request is held against a separate daily mention assessment budget before
it is sent. The budget is Off until a person chooses a cap in desktop Settings ›
Lead. The host keeps the cap and request receipts in `lead/mention-observer-budget.json`:
request IDs, model and captured price schedule, bounds, period and amounts, but
no comments, credentials or provider payloads. A companion SQLite lock file
coordinates desk processes; it stores no assessment content. A settlement records reported
usage; an unknown outcome counts the authorized hold as unconfirmed. A durable
manual decision is recorded before dispatch, so a crash does
not automatically send the same comment again. Up to 500 unconfirmed decisions
are protected from history rotation; if protected history is full, new decision
records and forge-stop reservations are refused, and the source cursor stays put.
Existing records remain available for review. Explicit Re-evaluate remains a new person request.
The hold is admission accounting, not a guarantee about invoices outside the reported usage
contract. Days use the host's local date and are assigned when the request starts;
a clock moving backwards does not create fresh credit. Existing Lead goal amounts
and old holds remain in the Lead journal. The phone cannot configure this budget.
When the budget is Off, unavailable or exhausted, nothing is sent and the person
decides.
The paired phone reads the decisions list (`phone/triage/list`) read-only, with
the armed mention triggers beside it: each one's id, project folder name,
repository, mode on this machine, `from`, and its named people and bots (forge
logins the triggers file already names).

A trigger armed for `@harnessdesk` requests on pull requests also reads, as
the same signed-in person, one repository-wide list of conversation comments
updated since the comment window opened, and never since before the earliest
trigger that asks was armed
(`issues/comments?sort=updated&direction=asc&since=…`, paged), whatever number
of pull requests moved; the reviews (`pulls/{n}/reviews`) of those pull
requests the source's existing list read shows as updated, every page, and
once more, five minutes later, of one read within five minutes of its update
— from the page that held the last review it listed, and the whole list again
only when that review has moved off its place or the list showed a draft, at
most 20 pull requests a poll and the rest on the next;
the inline comments of each review newly submitted there
(`pulls/{n}/reviews/{id}/comments`); and, for a comment on a pull request that
list did not show, or one whose reviews are read again after it left the list,
that one pull request (`pulls/{n}`). An issue's comment in the list is dropped
unread. Every comment that asks — and only those, on issues and pull requests
alike — has its edit history read in one GitHub GraphQL query per poll (per
issue, for an issue trigger) of at most 100 comments: a fixed query that sends
only the comments' node ids, as their REST answers named them, and reads back
for each its kind, `lastEditedAt` and `includesCreatedEdit`; it changes
nothing, and it counts against the same signed-in person's GraphQL rate limit,
about one point a read. With
`from: collaborators` the author's permission is read once per author in a
read, only for a request the forge says was never edited — after its edit
history is read, so an edited request never costs that read. What it keeps beside
the trigger's cursor is only what it handled inside its windows — comment,
review and pull request ids with a time, and for a pull request awaiting its
second read the count and last id of the reviews it listed, at most 2,000,
dropped as the windows move — and the time of the newest comment a complete read covered, and each
request as an admission fact: its comment or review URL, the author's account
digest, whether the forge says it was never edited, and the words after
`@harnessdesk`, clipped like every other body. Those words, the thread's title and its links
are sent to the Lead's model provider when the request is handed to the Lead,
inside the untrusted-context fence, on the same terms as every other Lead
request; words that look like they hold a credential are replaced before they
are sent. Nothing is posted back to the thread.

**Retention:** yours. Deleting the folder, or disarming the trigger, stops it.

### Goal backups carry history, not authority

A HarnessDesk backup includes Goal documents, receipts, migration metadata and
lane descriptors after pending Goal writes settle. It does not include browser
cookies or storage, browser profile directories, worktree contents, live Seat
ownership, port reservations or the machine's lane preferences. On restore,
Goals are stamped as imported read-only history, operation journals are cleared,
and lane descriptors become released archives with no Seat or browser binding.
Nothing restored starts an agent, reserves a port or replays a wrap.

### Memory citations and Seat attachment history restore as history, never as a grant

A backup also carries every retained project-memory citation (the exact
cited bytes, the source Goal's receipt and the Seats that were there) and
every Seat's frozen attachment history. It never carries a person's local
attachment approvals, a staging directory, a gateway token, an MCP server's
address, or any other live capability state — none of those travel, and
restoring a backup never grants one. An imported Seat attachment epoch is
always marked restored and never shown as currently loaded; an imported
citation can satisfy only the one dependency edge it originally created,
never authorize a fresh Goal. One damaged object in an otherwise-good backup
is refused and counted, never silently dropped from a total that then reads
as complete.

### Access limits are live state in the session database, and an agent is told only the folders

The limits a person puts on a conversation (the folders it may change, a level,
the agents it may ask) are kept by the host in two tables of the local session
database (`sessions.sqlite`): one holds the limits stored for each conversation,
and whether the person set them or a fork carried them; the other holds the
conversation each helper was recorded under. A Seat's own record keeps the
limits it was opened under, beside the rest of that record on this machine.
They are folders and levels, never a credential. The HarnessDesk account
service and the relay are never sent them, and no method a paired phone may
call returns them. A window is shown a conversation's limits with its settings,
or asks the host for them where none are shown (`session/grant`, a read no
paired phone may make), and sets them only through `session/grant/set`: a
request that names them when it creates, reopens or forks a conversation is
refused as set by the host only, and a settings patch that names them leaves
them as they are. What a window is told of them also lists the real folders
the host works the conversation in, which are the ones a person may choose
among, and never what an agent says of its own folders. A person's setting and
clearing them is written to the local audit log.

An agent is told what it needs to hold them and nothing more: the folders its
conversation may change, when it opens (on Codex a list set on a live thread
is told again with its next turn), and the settings its runtime's controls
name, such as a level's ceiling or who reviews what goes past a sandbox. The
agents a conversation may ask, and whether the desk's own tools read only its
folders, are decided by the host and told to no agent. The one other place they
leave is a backup the person exports, which is the next section.

**Retention:** until a person clears them or the conversation is deleted.
Deleting one removes its limits and the places of its helpers, and leaves each
helper the limits it held as its own; a conversation that is only removed from
the list keeps them, as it can be opened again. A build older than the one that
added them cannot open the session database, and says so, so there is no going
back past it.

### A backup carries the access limits of its conversations, and a restore only narrows them

A backup carries the access limits stored for each conversation (what they are,
and whether the person set them or a fork carried them) and the conversation it
was recorded under, so that a restore never brings a conversation back held to
nothing. They are a list of their own, and do not depend on transcripts: a
conversation the desk keeps no body for, or one that was limited before it said
anything, is in it all the same. A conversation with no limits of its own and no
parent is not in it, and a desk that holds none writes no list at all. They are
folders and levels, never a credential, and leave the machine only inside the
backup file the person exports.

A restore reads the list as it reads everything else in a backup file, as
untrusted, and before any transcript, so a conversation it brings back is never
listed or opened here without the limits it was held to. Limits that cannot be
read are restored as the narrowest there are, never as none. A folder they name
is kept only if it is still that same real folder on this machine: one that is
gone, is now a file, is a link or lies under one, or is written with `..` is
dropped, and a list that empties stays empty (the conversation may then change
nowhere), never any. What is kept is met with the limits this desk already holds
for the conversation, so a restore never widens one, and leaves one it does not
narrow exactly as it is. Who set a limit is taken from the file only for a
conversation this desk has not seen; one it already holds is narrowed as `carried`.
The list is read before anything else in the backup is written, and one of more
than ten thousand entries or sixty-four megabytes refuses the whole restore.

A place (the conversation another was recorded under) is written only where the
desk would write one itself: for a conversation the desk does not hold and has not
heard reported as another's helper, under a conversation that is read to a stored
limit (its own or one above it, here already or written by this restore), and never
under itself. What that conversation is held to, read to the top of its chain, is met
into the helper's own limits as the place is written, so a place only ever adds
limits to a helper, and the helper keeps them were the place ever gone. A
conversation that holds none, or cannot be read to its top, is no place to give: the
helper is left unplaced, which reads as closed. A helper is placed after the
conversation it is recorded under, whatever order the file lists them in. A place
stands first, so a conversation that reports the helper afterwards does not move it,
but what that conversation holds is met into the helper's own limits too, and a place
written first is no way round it.

One entry that cannot be written does not stop the others: it is logged (the
conversation's id and the reason) and counted in the one line the restore logs
when it ends. Each row a restore writes or narrows is audited as a person's set is,
with the detail `restored`; the line names a folder only when the desk already holds
the conversation. A conversation that is open when its limits are written or
narrowed is held to them on the handle it has, as a person's set is, and every window
is told; one that is not open is held when it is opened, and the gate reads the stored
limits at once. Restoring never widens what a conversation may do.

---

## Nothing reports home

HarnessDesk sends no usage analytics, crash reports or telemetry of any kind,
and carries no analytics or telemetry SDK.

An agent's sign-in stays with that agent. HarnessDesk reads it only to show
that agent's own account and usage, and sends it only where the agent itself
sends it. Nothing derived from it — the account id, an address, or a hash of
either — goes to the HarnessDesk account service, its relay, or anyone else.

`script/check-data-boundaries.mjs` holds this in `pnpm verify` and CI.

---

## What the app itself asks the network for

Local is not the same as offline. Apart from the agents themselves, the forge
reads above, and what you open yourself — a page in the browser pane, a
`git fetch` from the Git panel, or a **Help** menu link (**Documentation**, **What's New**, **Report an Issue…**), which your own browser opens and the app never fetches — the following are its maintenance requests, read from the host and shell on
2026-10-25. The optional account and Lead requests are listed in their own
sections.
None of them carries source, a prompt, a transcript, a diff, or anything the
desk observed. Each maintenance read fails quietly: an answer that does not come leaves the
last good copy, or nothing, in its place.

- **App updates.** The packaged app asks its release feed — the project's
  GitHub releases — 30 seconds after launch, every four hours after that, and
  whenever you choose **Check for Updates…**. The request is for the feed
  itself; an update it names is downloaded and installs when you quit. With
  **Beta** chosen in Settings › General, it reads the public list of releases
  first and looks for the newest one's update file, from the same place. The
  choice stays on this computer.
  `HARNESSDESK_NO_UPDATE_CHECK=1` in the app's environment turns this off
  entirely, and `HARNESSDESK_UPDATE_FEED` points it at another feed. A build
  from source never checks unless it is given a feed.
  (`packages/desktop/electron/app-updates.mjs`)
- **Agent update advisories.** For each agent that names its npm package, the
  host reads that package's `latest` tag from `registry.npmjs.org` — at most
  once a day per package, remembered in `update-checks.json` in the state
  directory — so it can say an agent is behind. It sends the package name and
  nothing else, and installs nothing. The same `HARNESSDESK_NO_UPDATE_CHECK=1`
  turns it off. (`packages/server/src/updates.ts`,
  `packages/server/src/bootstrap.ts`)
- **Model prices.** The usage ledger fetches the public, keyless price
  catalogue at `models.dev` at most once a day and keeps a copy in the state
  directory's cache. The request carries no account and no usage.
  There is no switch for it today; prices you set in `pricing.json` take
  precedence over the catalogue but do not stop the fetch.
  (`packages/server/src/ledger/pricing.ts`)
- **The ACP registry.** When **Add a runtime › Browse more…** lists it, when a
  new draft looks for agents already installed on this Mac (the host reads the
  registry to see which listed agents it finds locally; the renderer only gets
  the answer), or the
  desk checks whether an agent added from it has a newer version, the host
  reads the registry document from `cdn.agentclientprotocol.com`, asking again
  at most every six hours. Adding a binary entry downloads that agent's archive
  from the address the registry names; an `npx` or `uvx` entry's runner fetches
  its package the first time the agent starts. `HARNESSDESK_ACP_REGISTRY_URL`
  points the host at a registry of your own.
  (`packages/server/src/acp-registry.ts`)
- **What an account has left.** For an agent you have added whose vendor
  publishes the figure only on its own servers, the host asks that vendor —
  Cursor, Gemini Code Assist, GitHub Copilot, Cline, OpenRouter, DeepSeek —
  with the credential that agent already holds on this machine, read-only and
  never refreshed or written back. The credential goes only to the vendor that
  issued it; what comes back is a quota or a balance, kept on this machine. For
  Cursor, whose dashboard is the only record of per-request usage, the ledger
  also reads those events from the same account. Those IDE credential reads apply
  to the legacy CLI. When that seat switches to unified Grok Build, the host
  retires its cached dashboard reading and stops reading the IDE account.
  For supported meters, a completed turn or a stale reading triggers a refresh.
  Removing the agent stops it.
  (`packages/server/src/usage/`)
- **Claude Code's structured usage.** When a visible usage surface asks, or a completed turn invalidates the
  reading, the host can ask an already-running Claude Code query for the structured data behind `/usage`,
  with its transcript scan disabled. Claude Code owns any vendor quota request and credential use; the desk
  starts no conversation and copies no token. The bridge limits reads to one a minute and backs failures off
  to fifteen minutes, with an eight-second deadline. It verifies account, figures and observation time against
  the CLI-owned local cache because the control can return old data after a failed request. No live query means
  file fallback only; a provider/key query without subscription quota cannot borrow the global OAuth cache.
  (`packages/claude-acp/src/usage.ts`)
- **A skill from a repository.** Adding or previewing a skill from a GitHub
  address fetches that one repository over HTTPS with `git`, anonymously —
  your credential helpers and `.netrc` are cut off — within 64 MB and 60
  seconds. Only when you ask. (`packages/server/src/library-sources.ts`)
- **Test connection on an MCP server.** Only when you click it on one copy of
  a server, the host starts that server from the declaration on disk — never
  from anything the window sends — asks it to initialize and list its tools,
  and stops it, within 15 seconds. A local command runs in its own process
  group with the variables it declares on top of a minimal environment (no
  HarnessDesk variables, a proxy without its user name and password, in the
  project folder for a project's server). The same environment, and the same
  group, serve a tool call or listing an approved attachment server makes. The
  environment is `PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`, the locale names
  and every `LC_*`, every `XDG_*`, `TZ`, `TMPDIR`, `TEMP`, `TMP`, the proxy
  names (`HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY` and their lower-case forms),
  the certificate names (`NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`,
  `SSL_CERT_DIR`, `REQUESTS_CA_BUNDLE`, `CURL_CA_BUNDLE`), and on Windows
  `SystemRoot`, `windir`, `ComSpec`, `PATHEXT`, `USERPROFILE`, `APPDATA`,
  `LOCALAPPDATA` and `ProgramData`; no credential, token or agent socket is
  among them; a remote server is asked at the
  address it declares, with the headers it declares, no redirect followed,
  and its session ended afterwards. A server the project's own file declares
  shows its exact command or address first, with the variables that decide
  what starts. What comes back is a tool count and the server's name;
  variable and header values never appear in the answer, and a server that
  asks for sign-in is not signed in to. (`packages/server/src/mcp-test.ts`)
- **Plugins, on request.** The built-in **web** plugin fetches a page only
  from hosts you have added to its allowlist, which starts empty; a plugin you
  install from npm is downloaded when you install it.
- **A plugin from a git repository.** Reading an install or update from a
  `git+https://` address fetches one commit of that repository with `git`,
  anonymously: no credential helper, no `.netrc`, no global or system git
  configuration, redirects off, within 120 seconds and 256 MB. A tag is
  resolved first with `git ls-remote --tags`, which sends nothing but the
  request for the repository's refs. Only when you ask; a plugin never fetches
  its own code. (`packages/cordis-host/src/git-source.ts`)
- **Plugin update checks.** When Customize › Plugins opens, when you choose
  **Check for updates** or **Read again**, and when you set, change or clear
  the plugin index there, the host asks each installed plugin's source
  whether it has something newer — never on a timer. For a plugin from npm,
  `npm view <package>@latest version` asks the registry npm is set up with for
  that one package's version; for a plugin from git, `git ls-remote --tags`
  reads the repository's tags as above. The request names the package or
  repository and nothing else; it sends no list of what is installed and
  installs nothing. (`packages/cordis-host/src/plugin-updates.ts`)
- **The plugin index.** None is set by default. When you set an address in
  Customize › Plugins, or press **Use HarnessDesk’s index** there, which sets
  `https://harnessdesk.app/plugins.json`, the host reads it at once, then when that page opens
  and when you choose **Check for updates** or **Read again** — never on a
  timer. An `https://` index is
  one GET with no cookies, no credentials, no redirects and nothing about you
  or the desk in it, within 30 seconds and 1 MB; a `file://` index is read
  from this computer. The address is kept in the window state, and left out of
  a backup. Installing from the index fetches the package it names as above,
  and refuses one whose digest differs from the index's.
  (`packages/cordis-host/src/plugin-index.ts`)

**Retention:** the caches and readings above are files in `~/.harnessdesk`,
and deleting the folder deletes them. What the far end keeps of a request is
that service's policy, the same as any request your machine makes.

The Dashboard can show an earlier saved quota or balance when its first read
after restart fails. The reading is dated and its account is unverified; it
never decides whether a runtime may work. The private local cache stores only
normalized numerical quota and balance facts, not account labels, credentials,
provider error text or plan prices. It keeps at most 128 runtime readings and
1 MiB of observations, with at most 32 windows per reading. For a file-backed
reading, the source account identifier may be compared in memory to detect a
change of sign-in; it is not saved in this cache. Turning usage
tracking off does not read its saved reading. Signing out or removing an agent
forgets its reading; if the local cache cannot be cleared, sign-out still
proceeds and the desk warns that the anonymous reading may remain on this
device. A storage failure can leave that earlier reading visible after a later
restart. A stranded cache lock after an interrupted or failed write leaves saved
readings unavailable across restarts rather than assuming that a partial
cleanup succeeded.

---

## Vendor clouds — already happening, and not ours to promise about

When you run Codex, your prompt and the context it gathers go to OpenAI. The
same is true of Claude Code and Anthropic, Cursor and Cursor, and every other
agent you sign in to. HarnessDesk does not change that, cannot change it, and
does not pretend to: **you chose that agent, and its vendor's terms govern
what it does with the work.**

A gateway account you add is the same boundary one step closer: its
conversation's model requests leave through a loopback process on this machine,
to the provider you named, with the key you gave it.

What HarnessDesk owes you here is honesty about *which* agent is about to
receive something — which is why the composer names the agent and the model
before you send, and why the audit log records which one ran.

**Asking another agent.** When a Flow lets a seat use `ask_agent`, the
question, the optional context, and whatever files the asked agent reads in
the caller's checkout go to that agent's vendor, the same as any conversation
on that agent. The desk adds no endpoint of its own. The conversation is
deleted from the agent's history after it answers, where the agent allows
deletion (`deleteSession`). The answer is kept only in the caller's
transcript; the audit log records which agent was asked, how the ask ended
and its sizes in bytes, never the words.

**Naming a chat.** After the first answer in a chat of yours that has no name,
the desk asks that chat's own agent once for a few words to call it by, and a
second time after a later answer if the first gave none. The question holds
the start and the end of your first message and the start of the answer,
which that agent has seen already, and goes over the agent's own sign-in to
its own vendor and to nobody else. It goes out only by the very account the chat
itself uses. A chat that may be running on something else, such as an API key, a
key helper, a token or another vendor's address set in the environment, in the
agent's or the project's settings or at the desk, is not asked about, and
neither is one where the desk cannot tell, or where somebody else signed in to
the agent after its answer. The question runs apart from your
chats: no tools, an empty folder of its own, and nothing kept in the agent's
history. A chat that changed agents is not asked about again, and an agent with
less than 5% of a limit left is not asked. The name, how often the
agent was asked and the tokens it used are kept in `chat-names.json` in the
state folder, beside the names you choose yourself. Only agents that can be held to this are asked. **Name chats
automatically** in Settings › General turns it off.

**Retention:** the vendor's, under the vendor's policy. Not ours to state.

---

## HarnessDesk account — only after you choose Sign in

The host sends its public key and desk name to the configured HarnessDesk
service (`app.harnessdesk.app` for a released app or an installed host; a desktop or host run from source uses `app-staging.harnessdesk.app`, unless its desk finished signing in to production and not to staging; `HARNESSDESK_CLOUD_URL` overrides either). The browser shows that name and a
short code matching the desktop. Linking requires an explicit approval on
that page. The host polls the result, proves its key to obtain a desk session,
and reads account name, email, picture URL and linked-phone metadata. The
host fetches the picture over HTTPS without browser cookies or a referrer,
accepting only a bounded raster image at a public address. It passes image
data to the renderer; the renderer keeps its local-only image policy. No prompt, file, transcript,
agent credential or project path is sent through this lane (the names, goals and states an assistant you connect may
read are the one thing apart: [below](#an-assistant-connected-through-your-account--only-after-you-make-its-code-and-press-allow)); a push to a linked phone travels sealed, as described
below, and the service cannot read it.

The desk key, session and cached account data are sealed on this computer: by the
system keystore for the desktop, and for a background host by a key made from the
passphrase its person types at `harnessdesk-host start --unlock`. The command
passes it directly to the host over their private local channel. The host derives
the key in memory. Its data directory holds only a salt and a check value for
the passphrase in `host-key.json`. A background host started
without the passphrase makes no account request at all. `harnessdesk-host account …`
asks for the same operations as Settings › Account and adds none.

The host's complete account request inventory is below. Paths are
relative to that origin. JSON requests carry
`Content-Type: application/json`; authenticated rows carry the renewable desk
token as `Authorization: Bearer …`. Host JSON requests have a ten-second deadline; picture downloads have a
five-second deadline. Both refuse redirects. The browser handles its own sign-in session; its cookies
never become the desktop's desk token.

| Request | What it carries | When |
| --- | --- | --- |
| `POST /v1/desk/challenge` | Empty JSON object | Before starting a sign-in or obtaining a replacement desk session |
| `POST /v1/desk-link/start` | Desk public key, desk name, challenge and signature proving the desk key; the record secret this computer keeps (`recordSecret`, of which the service stores only a hash); and `replaces`, the id of this computer's earlier record on the account, when the desk knows one that its new key does not name | After choosing Sign in, once the challenge arrives. An approval by the account that owns that record, when the secret matches the one the record was given, reuses it with the new key, keeping its phone links; otherwise the service ignores it |
| Browser opens `GET /link#code=…` | Verification URL with the short code in its fragment; the fragment is not part of the HTTP request | After creating the pending request, or choosing Open page again; the person approves the named desk in the browser. The page says when approving reuses this computer's earlier record, and lists the account's other computers with the same name, with the day each was added, for the person to remove in the same approval. **Copy link** puts the same URL on the desk's clipboard, for a browser on another device; on Linux the desk hands it to `xdg-open`, which runs locally and sends nothing itself |
| `POST /v1/desk-link/poll` | The pending request's poll secret | While approval is pending, at the service's interval clamped to 1–30 seconds; also during best-effort unfinished-sign-in cleanup on Cancel or startup |
| `POST /v1/desk/session` | Desk public key, challenge and signature proving the desk key; the record secret, so a record approved before the desk kept one is given its hash; for a record an approval reused, that record's id (`deskId`), which the signature covers | After approval or whenever the saved desk session has at most 60 seconds left; it follows a new challenge. A refusal signs this desk out here, as a refused account read does |
| `GET /v1/desk/account` | Desk bearer token; no body | After approval, on restoring an existing sign-in, and within a second of turning Mobile on, or of turning Reachable from your phone on while Mobile runs. Never on a timer: while Mobile runs, the desk reads it again only when something says its list of linked phones may have moved — the relay lets a connected phone go because the account ended its link or names a phone whose link the account ended, connected or not (one read for a phone however many ways the relay says it, and none for a phone the list no longer names), the relay refuses this desk, the relay comes back after a drop such as the computer sleeping, or first connects more than a minute after it was turned on (reads for a return are at least ten minutes apart: a return sooner is read once when the ten minutes end, unless another read came first, and a wait for it ends with sign-out, or with Reachable or Mobile turned off), the service refuses a push because the phone is not linked to this desk or no longer accepts this desk's session, or a paired phone the last read did not name asks whether alerts reach it or signs in through the relay (at most once in five seconds for one phone; `phone/alerts/read` above), or this desk holds a browser or an assistant that no read has named since it paired or since the desk signed in, or one whose link the account ended as it was being let in (one read that succeeds, asked after it paired, settles it). Reasons that arrive before a read starts share it. Reads for what the relay or the service said (a phone revoked, this desk refused, a push refused) are at least a minute apart however often it is said: one asked for sooner is read once when the minute ends, unless another read came first. A failed read is tried again while Mobile is on, or until a restored sign-in first reaches the service: after 30 seconds, then twice as long each time up to 15 minutes, starting over once a read succeeds; turning Mobile off lets a retry already waiting be the last |
| Picture `GET` to the returned HTTPS picture URL | Raster accept header; no cookies, credentials or referrer | When account metadata names a picture not already cached; the host validates the public address and bounded image before supplying local image data |
| `POST /v1/account/profile` | Desk bearer token and exactly `{nickname: string \| null}`; no account target or provider fields | When Display name Save is confirmed; blank editor values reset with null. Updated id/nickname/provider metadata is cached only in this origin’s encrypted account file |
| `POST /v1/desk/rename` | Desk bearer token and new desk name | When Rename is confirmed while signed in; a signed-out rename only saves locally |
| `POST /v1/links/revoke` | Desk bearer token, desk id and phone device id | When Unlink is confirmed in Settings › Mobile; followed by an account refresh |
| `POST /v1/desks/revoke` | Desk bearer token and this desk's id | On ordinary sign-out, or best-effort cleanup of an approved but unfinished sign-in; local-only sign-out makes no account request |
| `POST /v1/account/delete` | Desk bearer token and an empty JSON object | After confirming Delete account; session renewal may first obtain a challenge and session |
| `POST /v1/invites` | Desk bearer token and an empty JSON object; for a browser's link, `{ "kind": "browser" }`, and for an assistant's code, `{ "kind": "assistant" }` | When Show code or New code is chosen in Settings › Mobile, or Connect or New code for an assistant in Settings › Permissions, while signed in, Reachable from your phone is on and the phone link runs; the one-time invite goes into the pairing code only |
| `POST /v1/links/revoke` (queued) | As above | After a phone the account linked is removed in Settings › Mobile, or an assistant in Settings › Permissions; while the account cannot be reached, the device id waits in `relay-unlinks.json`, in the phone link's folder under the HarnessDesk home, and is sent once it can |
| `POST /v1/push/send` | Desk bearer token; the phone's device id, its push key's number (`kid`), a 12-byte nonce, the sealed push, priority `high`, and a collapse tag (22 characters of a SHA-256 hash of the Inbox id, conversation destination, or note id) | When something newly needs you in the Inbox, a Team's Run finishes with completion alerts enabled, a Lead or chat answer follows a message from a phone, or a plugin allowed **Show cards on your phone** sends a note. With Reachable from your phone on and Mobile running, the signed-in desk sends one request per account-linked phone paired here with Read. An Inbox item already waiting when pushing began is skipped, as is one that returns within ten minutes, unless you answered it in between: a conversation whose last open request you answered is pushed again when it asks for something new. The Lead can have a new need under the same Inbox row. The desk sends requests first, at most 30 a minute and 12 a minute per phone. Answer alerts count recent requests and endings when checking those limits and leave the request allowance available. Plugin notes have their own pace of 6 a minute. The desk holds off for a minute after the service says too many, and leaves an unregistered phone alone for ten minutes. A push refused with 401, the service no longer accepting this desk's session, also holds pushes for a minute and has the account read, which signs the desk out here if the read is refused too. A failure is logged and dropped |

New room user actors may record the host-known account id and the nickname or provider display name at the initiating action. Email addresses, credentials and pictures never enter an actor. Historical user actors without recorded identity remain anonymous; later sign-ins never relabel them. This stamp reads current host metadata synchronously and makes no account request.

The desk name is one local preference (`accountDeskName`) shared by account discovery, phone metadata and newly issued pairing codes. The desktop supplies the Mac ComputerName as the initial default through the host platform seam, with hostname fallback; Rename never changes the operating system's name. The application icon is a separate `appIcon` preference. When absent, an existing `profile.avatar` is a read-only migration fallback; an explicit choice or null reset ends that fallback without rewriting legacy profile fields or unrelated preferences.

The sealed push is AES-GCM under that phone's own push key, bound to its device id and key number, and at most
2,048 bytes before sealing. Inside it is the contract's `PushPlaintext` (`packages/contract/src/api.ts`):
`{"v":1,"id","ts","kind","title","body","deep","waiting","card","risk"}`, where `id` names the push and `ts` is when it was made in
seconds. `waiting` is a count and nothing else: how many Inbox items wait on the person as the push is sent, for the
number on the app's icon (optional, 0 to 9999; a phone older than the field ignores it). Completion alerts leave this
count unchanged. For `needs-you`, the title is the
conversation's or Team's name, or the Lead's name for the Lead and its questions (at most 80 characters); the body is
one line (at most 120 characters) saying what it waits on: the Lead's question, how many things the Lead waits on, or
for a conversation the request of its newest open approval (the command, scrubbed as the phone's transcript is; a
single file's name or a count of files; a permission's summary; the question asked), for a Team why it waits as its
phone row says it (a seat's approval or question, a stopped run's reason, or the ask of a card its seat released as
waiting for a person, scrubbed as the phone's transcript is), otherwise "Waiting on you"; and
`deep` is the Inbox's own id for the item (`ask:<id>`, `lead`, `chat:<agent>:<session>` or `team:<id>`). For a
conversation with an open approval, `card` is that request's id as the phone's card for it carries it (a hash of the
approval's id, not its words) and `risk` is `low` or `high`: `low` only when the phone's own card would offer Allow
once with no warning mark (the same reading, `assessApproval` in `packages/server/src/phone-thread.ts`; a command
that runs the project's own checks, such as `pnpm test`, included), `high` otherwise; with `low` the notification may offer Allow once and Deny, which answer over the phone link like a tap on
the card, naming the push's `id` as `notice` in `workspace/approval/decide`. The desk keeps, in memory only, which
request each such push was about until that request is answered or its session ends, and takes a notification's answer
only for that request; an allow only once, and only while the request still reads `low`. Both fields are inside the sealed body only.

For `done`, the title is the Team's name and `deep` is `team:<id>`. The body is one fixed sentence about the ending,
including whether known seats, helpers or background tasks are still running after 20 minutes of silence. It carries
no transcript, diff, path, command, approval card or risk. The run journal holds one pending flag, cleared before the
send so a restart cannot repeat it. An ending that became eligible with no reachable phone is skipped. These alerts
follow **Goals ready to wrap** in Settings › Notifications.

For `message`, a plugin's note: the title is the plugin's name (at most 80 characters), the body the note's title, or
for a summary how many notes it stands for and the last one's title (scrubbed, at most 120 characters), `id` is the
note's own id, and `deep` is `card:<plugin id>/<card name>` or `plugin:<plugin id>`. It carries no card content and
goes to no phone that muted the plugin.

A Lead or chat answer also uses `message`. The title is the Lead's chosen
name or the chat's name. The body is the first line with Markdown removed and
private details scrubbed, clipped at a whole character. A failed chat turn can
say “The turn failed.” The destination is `lead` or `chat:<agent>:<session>`.
A later answer in the same conversation replaces the previous answer alert.

The Lead's journal keeps the surface of the last message you sent. The chat
index keeps that same fact for an ordinary chat. A chat records your sender
when the desk admits the message, including a reply that waits in the queue.
The alert goes to reachable phones with Read, except one whose app is in front.
None goes out while the phone you wrote from is in front, or while somebody is
looking at that conversation. An open connection says neither, since a phone
keeps it for minutes after its app has left the screen. The app is in front when
it asks for its Inbox after the answer came. A phone or a browser says that a
chat is on its screen; a browser says nothing of the Lead's page. A window says
so when it shows the conversation and was used in the last two minutes and since
you wrote from the phone. While something is connected the desk waits seven
seconds for that word, and otherwise a second and a half. These times, and which
phone wrote last, stay in memory only. Writing from the computer or a browser
ends answer alerts for that conversation until you send from a phone again. After
the desk restarts, a last message to the Lead from a browser counts as a
phone's. **Settings › Notifications › On your phone › Finished chats** turns off
the alerts of chats. A request that gets an Inbox alert takes precedence over
the answer. Team seats, desk helpers and stopped turns get no chat answer alert.
Push logs give the kind and outcome. They also say when the phone was in front,
the answer was being looked at, or the computer was the last sender.

The account
service checks that the phone is linked to this desk, passes the sealed push to the phone's push service with a fixed
visible alert ("HarnessDesk", "New activity"), and sees which phone, when and how large, never the content. Source:
`packages/server/src/phone-push.ts`.

While signed in with Reachable from your phone on, and the phone link running,
the host also keeps one connection to the relay the desk session names
(`wss://relay.harnessdesk.app` by default):

| Request | What it carries | When |
| --- | --- | --- |
| Relay `GET /v1/challenge` | Nothing | Before each relay connection |
| Relay `WSS /v1/desk/{deskId}` | The relay's own token from the desk session (the account API refuses it), the challenge, and a signature of it with the desk key | Held open while the conditions above hold; a small `ping` every 20 seconds; after a drop it reconnects with growing, randomised waits up to five minutes; a refused token is renewed once, and a second refusal stops it |

Over that connection the relay passes each phone's frames to the desk and back.
They are the same end-to-end encrypted session as a phone on the same network:
the relay sees which linked device connected, when, and how many bytes cross,
never the content. The desk paces its frames under the relay's limit. A phone
that connects through the relay must prove the device key the relay names as
linked, and the session is pinned to the desk key from the pairing code; a new
phone still waits for **Allow this phone?** on the desk.

A phone that comes while the desk is not connected may say it can wait
(`RelayHeaders.wait` in `packages/contract/src/relay.ts`). The relay then keeps
its socket instead of closing it, and announces it to the desk the moment the
desk connects, exactly as a phone arriving then would be. While it waits, the
relay tells that phone only whether a desk is connected (`away`, `here`) and,
when the relay saw the desk's connection end, when that was (`since`, by the
relay's own clock), nothing else about it, and the desk sends and receives
nothing new.

So that a computer that is off can be called offline, and since when, the relay
keeps two times for each desk: when it last connected, and when the relay last
saw its connection end. They hold no content and no address. They are told to
that desk's own account: its signed-in pages, and its linked phones as `since`
above. Removing the computer from the account deletes both.

The relay is also how the desk hears of account changes, since nothing reads the
account on a timer. When the account ends a phone's link, the relay closes that
phone's connection and names the phone (`revoked`), whether or not it is
connected. `revoked` is a later addition that older relays do not send: with one
of those, a phone unlinked while it was disconnected is noticed at the desk's
next account read. When the account ends this desk, from another device or by
deleting the account, the relay closes the desk's connection for good, and the
account read that follows signs the desk out here. With Reachable from your
phone off, or no relay connection, the desk hears of an account change at its
next session renewal (for the relay, an invite or a push), sign-in or restart. A
renewal refused with 401 signs the desk out here. A 503 with Retry-After (the
service's database paused), a 429, another 5xx or no network leaves it signed
in, and the renewal is tried again later.

After initial load, reading ordinary account status returns host state. The
initial load refreshes an existing sign-in or cleans up an unfinished one.
Reachable from your phone opens the relay connection above when the desk is signed in and the phone link runs; it is off until turned on. A fresh signed-out desk
does not begin the account lane until Sign in is chosen. A restored sign-in
refreshes its metadata, and cleanup may contact the service for a previously
unfinished request. Source: `packages/server/src/harnessdesk-account.ts` and
`packages/server/src/account-picture.ts`.

The browser's account session stays in the browser. The host's private desk
key, session and cached account details are encrypted using the desktop's
existing OS keystore cipher. Ordinary preferences retain the desk name and
phone-access choice. The app cannot sign in when encrypted storage is
unavailable. Each service origin uses a separate sealed file, excluded from app backups. An unreadable identity is kept and reported; a new sign-in
cannot silently overwrite it. When the file does not open, the desk asks the
keystore to seal one fixed, harmless word and open it again. The word is written
nowhere and nothing leaves this computer. If the keystore can, only the old
file is lost to it (its key was made anew), and Settings › Account offers to set
the file aside and sign in again; nothing is set aside before the person presses.
If it cannot, the file is reported as closed for now. A keystore slow to refuse
is asked for the word only after the person presses. Beside it, `account-<origin hash>.desk.json`
(mode 0600, not encrypted, excluded from app backups) holds only the id of this
computer's record on the account and a random secret made for it, so a desk
that can no longer open its sealed file can still ask the account to reuse that
record when it signs in again; the secret alone signs nothing in, and the file
holds no key, token or account detail. Interrupted approvals are cleaned up on
Cancel or startup using the desk key, best effort.
If the record file cannot be read, a new sign-in or account deletion reports
the file, says what to do and leaves it in place. A damaged one is put aside
beside it under a `.damaged-` name and sign-in goes on, as a new computer;
account deletion stays refused until the person has signed out and in again. An
existing signed-in session remains usable. No message or log line about a file
here quotes what the file held.

**Retention:** the cloud keeps the account's desk registration and phone-link
revocation records, and the relay keeps the two connection times above for each
desk until the next ones replace them or the computer is removed; signing out revokes this desk and its links rather than
deleting the cloud account. Settings › Mobile can unlink a phone; Settings › Account can sign out
of HarnessDesk. Sign-out clears the local key, token and cached account
identity and drops any account read waiting to retry; it keeps the record id
file. If the cloud cannot be reached or fails,
sign-out still clears the local identity, and the desk stays listed on the
account until it is removed from another device, or this computer signs in to
the same account again and the approval reuses that record.
An already-revoked cloud identity does not prevent local sign-out. A local
preference prevents a legacy copy from restoring a signed-out identity.
Settings › Account also offers **Delete account…**. Its confirmation removes
the cloud account and unlinks every desk and phone. The host clears its local
identity, and the record id file, after the cloud confirms deletion or rejects its credentials as no
longer authorized. Other failures keep the identity; an offline attempt must be
retried when connected. The service retains anonymous desk and link generation counters
and a hash of the deleted account id to reject old credentials; neither
contains the deleted profile or device registrations. Agents and local work
on this Mac are unaffected.
Agent accounts and all local work stay available. Turning Reachable from your
phone off closes the relay connection.

### An assistant connected through your account — only after you make its code and press Allow

Unlike your phone, an assistant is not end-to-end encrypted. HarnessDesk’s
service and the assistant’s company can read what passes: the names of your
projects and Flows, each Team’s goal, and the state of each Run. HarnessDesk
keeps none of it and writes none of it to a log. What the assistant’s company
keeps is up to that company. Your conversations, code, commands, check output
and file paths are never sent.

An assistant on another company's servers cannot hold a device's key, so
HarnessDesk's service holds one for it. The session between that service and
this computer is still encrypted, and the relay between them reads nothing.
This computer makes every answer for an assistant from a list of its own, field
by field, before anything is encrypted. Beside the words above an answer carries
ids, times, counts and yes or no. The whole list is in
[Device kinds](device-kinds.md#an-assistant), and a test fails when an answer
and that list differ. An assistant hears no event and gets no notification.

With **Start work** it can start a saved Flow in a project open here, and the
goal it sends for that passes the same way. Its code names no computer, and
Settings offers one only while the account service says, in its answer to
`GET /v1/desk/account`, that it makes them. Until it does, nothing connects this
way.

**Retention:** the service keeps that the connection exists: which assistant, the
ids of its device and of this computer, its device key sealed with the
assistant's own token, and times. This computer keeps the assistant's entry, with
the name it gave and what you allowed, in `phone-devices.json` beside your
phones; the keys of its start requests and what became of each in
`assistant-starts.json`; and its share of the day's starts in
`client-starts.json`. The audit log keeps what each asked, what you decided and
which name it was. The connection ends when you remove it in Settings ›
Permissions, when the account ends its link, or when this computer signs out.

## Account transport boundary

Signing in does not enable hosted execution or work synchronization, and opens
no relay connection until Reachable from your phone is turned on. Local phone
pairing and agent/provider connections have their own boundaries above.

## Planned, not built yet: a sealed list of recent Runs

**The app does not do this today.** It has no switch for it and sends nothing,
and our service has no place to keep it. Only the format exists, in
`packages/crypto/src/page.ts`, and nothing uses it. This section says what the
list will be allowed to hold, before anyone builds the rest.

**What it is for:** reading on your phone how the last Runs went while the
computer is off. It will be off until you turn it on, with a switch of its own,
and will need a signed-in HarnessDesk account with Reachable from your phone on.

**What it will hold:** the format's version, the time it was made and, for at
most 50 Runs that ended or changed in the 30 days before that: the Run's id,
title (at most 80 characters) and project name (at most 60, never its path); its
state, start and end; why it ended, from a fixed list of reasons; how many checks
passed, failed or did not run; how many reviews approved or asked for changes;
and whether it waits on you. A title is free text and holds whatever was typed
into it. Nothing else will be in it: no conversation, code, diff, output, file
name, path, branch, account, cost or model name.

| Request | What it will carry | When |
| --- | --- | --- |
| Write the list | The desk's token and the sealed list | When a Run ends or its state changes, at most every five minutes; at once after a phone is paired or removed |
| Read the list, from a phone | An authorization for that phone, that computer and that account, checked against the live link | When the phone shows a computer that is not connected |
| Delete the list | The desk's token | When the switch is turned off, repeated until the service confirms |

**Who will be able to open it:** only phones paired with that computer, allowed to
read there and linked to the same account. The computer will seal each list under
a new key, seal that key separately for each of those phones, and sign the whole.
Our service will hold no key that opens it, and cannot recover it for you: the
original is on your computer. A browser or an assistant will never be given a key.

**What our service will see:** which computer has a list and which account it
belongs to; which phones it is for, with a key number for each; the format's
version and a counter, so how many lists were made; which of four padded sizes it
is; and when it is written, read and deleted, and from which address. The service
could hold back a new list, so the phone will always show when the list was made.

**Retention:** one list per computer, replaced each time. It will be deleted when
you turn the switch off, remove the computer or delete the account. 30 days after
it was written it will no longer be served, and then it will be deleted, so a Run
on it can be up to 60 days old. Signing out everywhere will not delete it, but
your phones cannot fetch it until they sign in again. The computer will say it is
deleted only when the service answers that there is none. A phone you removed can
still open the lists made for it before that.

## Local provenance

Capture reads available refs and Git objects for registered projects on this machine. Its journal, immutable patch fingerprints, original Seat links and known history gaps stay beneath the project's folder in the host's evidence directory. It retains neither raw patches nor another transcript or brief body. It contacts no remote and never fetches a missing object.

**Retention:** observations remain until the corresponding local evidence data is removed; disabling capture keeps existing history. Workspaces › a project › Provenance turns capture off for that project on this machine, including its linked checkouts. The preference lives in `provenance-preferences.json` in the host state directory, outside the repository.

A backup may carry the versioned, size-limited historical sidecar. Restored records are marked historical; imported cursors, health and preferences do not activate capture or authorize new local associations. No provenance data leaves unless the person chooses to export or share it.
