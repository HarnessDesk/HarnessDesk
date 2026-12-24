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
This command builds all three archives using the installed workspace dependencies.

```sh
node script/package-headless.mjs --output /tmp/harnessdesk-host-archives
```

Choose **linux-x64** for Linux on x86-64, **linux-arm64** for Linux on ARM64,
or **darwin-arm64** for a Mac with Apple silicon. The target needs Node.js
22.19 or later, Git for Git work, and any agent you want to use installed and
configured there. The built-in terminal runs through an agent that can run
commands for the app, so install Codex there to use it.

The installer records the Node it runs with, so a Node from a version manager
works too. Run `install.sh` again after you remove or replace that Node.

Copy the matching archive to the target. On that machine, extract it in a
directory where you plan to keep it and install its launcher.

```sh
mkdir -p "$HOME/.local/share"
cd "$HOME/.local/share"
tar -xzf "$HOME/harnessdesk-host-0.7.3-linux-x64.tar.gz"
sh ./harnessdesk-host/install.sh
"$HOME/.local/bin/harnessdesk-host" start
```

Use your own version and target in the archive name. `status` prints JSON
with the version, protocol version, port and private launch token. Keep
that output private. `stop` shuts down the host and its work. The default
host data directory is `~/.harnessdesk-host`. If you set
`HARNESSDESK_HOME`, set it consistently for every launcher command and use a
dedicated directory. For a replacement archive, stop the old host before
changing its launcher link, then start the replacement.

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
when SSH is reachable again. The host binds only to loopback. Mobile,
native computer control, simulator control, and features that need the desktop
encrypted credential store are unavailable in background mode.
