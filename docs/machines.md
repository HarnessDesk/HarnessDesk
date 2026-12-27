# Open a desk on another machine

The other machine runs the host, its agents and tools, and keeps the files and
conversations. Your Mac opens a window over SSH.

## A cloud machine is yours

The other machine can be a computer you own or a server you rent. A server you
rent is in your own account with the company you rent it from: your bill and
your machine. HarnessDesk does not rent it for you, and we hold no key to it.
Nothing extra goes to HarnessDesk because a machine is rented.

That company can read the machine, as with any server: its disk, its snapshots
and its memory. That includes your code, your conversations and the sign-ins
your agents keep there. Give the machine sign-ins of its own, so you can end
them without touching your other computers. Before you delete it, sign its agents
out, remove it from your HarnessDesk account if it is signed in there, and delete
its snapshots too.

## Build and install a host

Build the archive for the target from a checkout matching your desktop release.
A release does not carry one to download. The second command builds all three
archives, on any computer with Node.js, pnpm and Git.

```sh
pnpm install --frozen-lockfile
node script/package-headless.mjs --output /tmp/harnessdesk-host-archives
```

Choose **linux-x64** for Linux on x86-64, **linux-arm64** for Linux on ARM64,
or **darwin-arm64** for a Mac with Apple silicon. The target needs Node.js
22.19 or later, Git for Git work, and any agent you want to use installed and
configured there. Node.js from a Linux system's own packages is often older (18 on
Ubuntu 24.04), and the installer refuses it: take a current one from nodejs.org or
a version manager. The built-in terminal runs through an agent that can run
commands for the app, so install Codex there to use it.

The installer records the Node it runs with, so a Node from a version manager
works too. Run `install.sh` again after you remove or replace that Node.

Copy the matching archive to the target. On that machine, extract it in a
directory where you plan to keep it and install its launcher.

```sh
mkdir -p "$HOME/.local/share"
cd "$HOME/.local/share"
tar -xzf "$HOME/harnessdesk-host-0.8.0-linux-x64.tar.gz"
sh ./harnessdesk-host/install.sh
"$HOME/.local/bin/harnessdesk-host" start
```

Before it says it is done, the installer asks the machine to write the files to its disk.
If the power goes before that, files can be left empty: unpack the archive again, also
when the installer prints nothing at all.

If your shell does not find `harnessdesk-host` by its name alone, sign in again or
use the full path. Use your own version and target in the archive name. `status` prints JSON
with the version, protocol version, port, private launch token and whether the host is
unlocked. Keep that output private. `stop` shuts down the host and its work. The default
host data directory is `~/.harnessdesk-host`. If you set
`HARNESSDESK_HOME`, set it consistently for every launcher command and use a
dedicated directory. To move to a newer archive later, see
[Replace it with a newer version](#replace-it-with-a-newer-version).

The installer also adds the `harnessdesk` command, so you or a script on that
machine can ask the host what is running. It uses the host's own data directory
unless you set `HARNESSDESK_HOME` or pass `--home`. If a `harnessdesk` is
already in `~/.local/bin`, the installer leaves it alone and prints where this
one is. [The command line](cli.md) lists what it can do.

```sh
"$HOME/.local/bin/harnessdesk" status
```

## Connect from your Mac

1. Connect once in Terminal with your SSH alias or destination. Verify the host
   identity and make sure your SSH sign-in works without a password prompt.
2. Choose **Settings › Machines › Add machine**. Enter a name and the SSH
   destination, for example `work-box` or `jane@work-box:2222`.
3. Choose **Check connection**, then **Save machine**. Choose **Open** to work
   there. If the host is installed and stopped, you can choose **Start**.

Closing the window leaves work running on the host. A dropped tunnel reconnects
when SSH is reachable again. The window's port binds only to loopback. Native
computer control and simulator control are unavailable in background mode.

## Reach it from your phone

A phone can use this machine with no window open anywhere. It is off until you
turn it on, and stays as you left it when the host starts again. Restoring a
backup onto a background host changes neither this nor `account reachable`.

```sh
harnessdesk-host phone on
harnessdesk-host phone pair
```

That reaches it from the same network. A server you rent is usually on its provider's own
network, and then your phone cannot reach the address in its code: go on to
[your HarnessDesk account](#from-anywhere-else) before you pair.

`phone pair` draws a code in the terminal. Scan it with the HarnessDesk app,
then answer the question the terminal asks before the phone is let in. The
question names eight characters: check that the phone shows the same ones. It asks
only about the phone that used the code it shows. The code works once, for ten
minutes. In a script, with no terminal, it prints the link only, and you answer
with `phone allow <id>`.

| Command | What it does |
| --- | --- |
| `phone on`, `phone off` | Listens for phones, or stops. Off ends every connection and keeps the pairings |
| `phone pair` | Shows a pairing code and asks before the phone is let in |
| `phone list` | Paired phones, what each may do, and phones waiting for an answer |
| `phone allow <id>`, `phone deny <id>` | Answers a waiting phone |
| `phone remove <id>` | Forgets a phone and ends the connection it holds. It needs a new code to return |
| `phone sign-ins <id> on`, `off` | Lets that phone sign this machine's agents in, or stops it |
| `phone flows on`, `off` | Lets paired phones start a saved Flow as a new Team in a project that is open on the host, or stops it. Off until you turn it on. `harnessdesk open <folder>` opens a project |
| `phone repair` | Turns Mobile and Lead off after a change that did not finish |

`<id>` is an id from `phone list`, or its first characters. The host must be
running for all of them.

**On the same network,** the phone connects to the port `phone on` prints.
`start --phone-port <number>` picks the port and `start --phone-loopback` adds
`127.0.0.1` to the code, for a phone simulator or a tunnel. The host listens on
every network the machine has. A server with a public address therefore offers
that port to the internet. Only a paired phone, or one with a live pairing code,
gets past the handshake, but keep the port closed in the machine's firewall
unless you mean to use it.

### From anywhere else

Use your HarnessDesk account. The host makes one
connection out, so no port has to be open. This needs encrypted storage, below.

```sh
harnessdesk-host stop
harnessdesk-host start --unlock
harnessdesk-host account sign-in
harnessdesk-host account reachable on
harnessdesk-host phone on
harnessdesk-host phone pair
```

`account sign-in` prints a page and a short code. Open the page on any device,
check that it shows the same code, and approve. `account status` says who the
host is signed in as, `account cancel` ends a sign-in that is waiting, and
`account sign-out` signs it out; add `--local-only` when the account cannot be
reached. Signing in does not turn on `reachable`, and `reachable` does not turn
on `phone`: each is its own choice.

## Finish a Team there

A phone shows a Team's work and answers its agents, but a step a Flow leaves to you, a
merge above all, is decided at the computer. With no window, decide it in your own terminal
on that machine:

```sh
harnessdesk-host steps
harnessdesk-host steps answer <id>
```

`steps` lists what waits. `steps answer` shows what the step asks, what the agents wrote,
the commit, the branch it would merge into, what the Team already put on that branch, the
findings still open, and the Git command that prints the change, or the last commit where
there is nothing to compare it with. Then it offers the answers the window offers, and asks
once more before it writes anything. Enter leaves the step as it is.

If a merge stops on a conflict, nothing is answered. Settle the files in the project's
folder and commit, then answer the step again with **I merged it**.

It asks only at a terminal, and refuses one that a program of the host opened, so a script
or an agent does not answer for you by accident. That is no lock: the agents run as the same
user as the host. Over `ssh`, sign in first, or add `-t` to run it as one command.

## Encrypted storage

A desktop keeps secrets under the system keychain. A machine with no screen
usually has none that is open, so a background host asks you for a passphrase
instead:

```sh
harnessdesk-host start --unlock
```

The first time, it sets the passphrase, at least 12 characters. After that only
the same one opens the storage. You type it at each unlocked start; a script can
give it as one line of standard input. It is never an argument, an environment
variable or a file, and it cannot be recovered. The machine keeps a salt and a
check value in `host-key.json`. The key itself is in the host's memory while the
host runs.

A host started without `--unlock` is **locked**, and **Start** in Settings ›
Machines starts it that way too. A locked host writes no secret in the clear and
leaves what is sealed as it is. A host that
[starts by itself](#start-it-with-the-machine) is locked too.

| | Unlocked | Locked, or no passphrase set |
| --- | --- | --- |
| Sessions, agents already signed in | Yes | Yes |
| Phones on the same network, pairing them | Yes | Yes |
| Signing agents in from a phone | Yes | Yes. The agent keeps its own sign-in |
| HarnessDesk account, phones away from the network | Yes | Refused, and it says how to unlock |
| API keys you give HarnessDesk | Yes | Refused |

**What it protects.** Someone who copies the disk, a snapshot or a backup cannot
open what is sealed without the passphrase. It does not protect against a program
that runs as the same user while the host is unlocked, and the agents are such
programs. Give the host a user of its own to keep the machine's other programs out.

If you forget the passphrase, stop the host, move `host-key.json` and the
`.sealed` files out of its data directory, set a new passphrase, and sign in
again. Remove the old computer from your account page.

## Start it with the machine

On Linux with systemd, the host can come back by itself after a restart. It is
off until you turn it on:

```sh
harnessdesk-host service on
```

`service status` says whether it will, and `service off` ends it. Neither `on`
nor `off` starts or stops a host that is running.

It writes one systemd unit of your own, `harnessdesk-host.service`, which runs as
you. A host that starts before you sign in needs your account's programs to be
allowed to run while you are signed out. `service on` turns that on for the whole
account and says so; `service off` leaves it on, and `loginctl disable-linger`
ends it. Where only an administrator can allow it, nothing is changed and you see
the one command to run.

**It starts locked.** The unit holds no passphrase, so your sessions, your agents
and phones on the same network come back, and your HarnessDesk account, phones
away from the network and API keys wait for you:

```sh
harnessdesk-host stop
harnessdesk-host start --unlock
```

Look at what is running first: stopping the host ends its work. The unit starts
the host once, when the machine starts. It does not bring back a host that you
stopped or that failed later.

**After a power cut**, the Linux service usually starts again by itself if the
data directory is on a local disk (ext4, XFS, Btrfs, ZFS or F2FS). On a Mac,
open the app or start the host again. On local APFS and HFS+ volumes it can
also recognise a lock from an earlier boot, even if another process has the
old host's number.

On a network folder, with an older lock, or if the power went while the host
was starting, the lock can still keep it down.
`harnessdesk-host start` then says "The host did not start", and the host's log,
`~/.harnessdesk-host/logs/host.ndjson`, says "Another desk holds this state directory",
"The desk writer lock is unreadable" or "Desk writer recovery is already held".

Check `harnessdesk-host status` first. A host started in a terminal can still be
running. Check that `pgrep -f server/dist/src/bin.js` prints nothing, the desktop
app is closed and no other machine or container uses this directory. **If you
are unsure, leave the lock in place.** Two hosts could write the same data.
Once you are sure, move `desk-writer.lock` and any `desk-writer-recovery` folder
out of the data directory and start the host again.

## Replace it with a newer version

A new archive goes in a folder of its own, never over the old one. Unpacking it
changes nothing yet:

```sh
mkdir ~/.local/share/harnessdesk-host-0.8.1 &&
tar -xzf ~/harnessdesk-host-0.8.1-linux-x64.tar.gz -C ~/.local/share/harnessdesk-host-0.8.1 --strip-components 1
```

Wait until the host has no work running, then stop it and let the new one take
its place:

```sh
harnessdesk-host stop
sh ~/.local/share/harnessdesk-host-0.8.1/install.sh --replace
```

`--replace` moves the `harnessdesk-host` and `harnessdesk` commands to the new
archive. It refuses while a host is running with its data in
`~/.harnessdesk-host`, and when the new one is not for this machine, does not run
with this Node.js or lacks files a start needs. If you start your host with
`HARNESSDESK_HOME`, set it for `install.sh` too: a host whose data is somewhere else
is not looked for. A host that starts by itself uses the new one from then on.

**Before you start it, copy the data directory.** A newer host may change its data
so that an older one cannot open it, and the copy is the only way back.
`--replace` prints the command to run. Then start the host as you did before.

To go back, stop the host, put the copy in place of the data directory, and run
the old archive's `install.sh --replace`. An archive made before this option
existed does not know it: first remove those of the two commands in `~/.local/bin`
that are links into the newer archive, then run its `install.sh`. The copy holds everything the data directory does. Remove
it, and the old archive, once you are happy with the new version.

## Add and sign in its agents

The host finds Codex by itself once it is installed. It lists any other agent only
from `agents.json` in its data directory, which the desktop's **Add a runtime**
writes. On a machine with no window, write the file yourself, then stop and start the
host. For Claude Code, once its own command is installed there:

```json
{ "agents": [{ "id": "claude-code", "template": "claude-code" }] }
```

`cursor`, `dsh`, `gemini`, `openclaw` and `hermes` work the same way.
[Getting started](getting-started.md) shows how to write a row for any other agent.
`harnessdesk agents` shows what the host found.

### If Codex's sandbox cannot start

Codex runs its commands in a sandbox of its own, and a new Ubuntu 24.04 machine
refuses to start it. You see it in one of these ways:

- A command fails at once with `bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted`.
- A card, on the desktop or on your phone, asks to retry without the sandbox and says
  that the computer the agent runs on does not let its sandbox start.

Let that one program through, as
[its own guide](https://developers.openai.com/codex/concepts/sandboxing) says to.
If `/etc/apparmor.d/bwrap-userns-restrict` is there already, these commands leave it alone:
somebody has decided about it, so find out what first.

```sh
sudo apt install bubblewrap apparmor-profiles
test ! -e /etc/apparmor.d/bwrap-userns-restrict &&
  sudo install -m 0644 /usr/share/apparmor/extra-profiles/bwrap-userns-restrict /etc/apparmor.d/ &&
  sudo apparmor_parser -r /etc/apparmor.d/bwrap-userns-restrict
codex sandbox -- /bin/true && echo "The sandbox works."
```

The system's own limit stays on for every other program, the rule holds after a
restart, and the host does not have to be started again. From Ubuntu 25.04 on,
installing `bubblewrap` is enough.

To take back the rule you added:

```sh
sudo apparmor_parser -R /etc/apparmor.d/bwrap-userns-restrict &&
  sudo rm /etc/apparmor.d/bwrap-userns-restrict
```

The two packages can stay: without the rule the sandbox does not start again.

### Sign them in

An agent on the machine signs in with its own tool, there. `ssh` in and run its
command, or let a paired phone do it: turn on `phone sign-ins <id>` for that
phone, and it can open the vendor's page and carry the code. Not every agent can
be signed in this way. [Signing agents in from your phone](phone-sign-in.md)
lists which can and what the phone is shown.
