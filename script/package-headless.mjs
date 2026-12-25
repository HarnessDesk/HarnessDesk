#!/usr/bin/env node
import { cp, mkdir, mkdtemp, readFile, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const targets = new Set(['linux-x64', 'linux-arm64', 'darwin-arm64'])
const bridges = ['claude-acp', 'cursor-acp']
const repository = fileURLToPath(new URL('..', import.meta.url))
const manifest = async directory => JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'))

const installed = async (name, parent) => {
  const search = createRequire(join(parent, 'package.json')).resolve.paths(name) ?? []
  for (const base of search) {
    const directory = await realpath(join(base, name)).catch(error => {
      if (error.code !== 'ENOENT') throw error
      return null
    })
    if (directory) return directory
  }
  throw new Error(`Production dependency ${name} is missing from ${parent}. Install workspace dependencies first.`)
}

const runtimeFiles = (root, source) => {
  const segments = relative(root, source).split(sep)
  if (segments.includes('node_modules') || segments[0] === 'dist' &&
      (segments[1] === 'test' || segments[1] === 'native' || source.endsWith('.tsbuildinfo') || /\.d\.[cm]?ts(\.map)?$/.test(source))) return false
  if (/\.(node|dylib|so|dll)(\.\d+)*$/.test(source)) {
    throw new Error(`Platform-specific dependency needs a target build: ${source}`)
  }
  return true
}

/** One launcher per program in the archive: `program` is its entry, `setup` what it needs first. */
const launcher = (program, setup = '') => `#!/bin/sh
set -eu
entry=$0
while [ -L "$entry" ]; do
  link=$(readlink "$entry")
  case "$link" in /*) entry=$link ;; *) entry=$(dirname "$entry")/$link ;; esac
done
archive=$(CDPATH='' cd -- "$(dirname "$entry")/.." && pwd)
case "$(uname -s):$(uname -m)" in
  Linux:x86_64) platform=linux-x64 ;;
  Linux:aarch64|Linux:arm64) platform=linux-arm64 ;;
  Darwin:arm64) platform=darwin-arm64 ;;
  *) echo "This machine does not match a supported host archive." >&2; exit 69 ;;
esac
if [ "$platform" != "$(cat "$archive/target")" ]; then
  echo "Install the $platform host archive on this machine." >&2
  exit 69
fi
# An SSH command often misses the PATH a version manager sets in an interactive
# shell, so the installer records the Node it ran with. While it installs it names the one it is trying.
node=\${HARNESSDESK_INSTALL_NODE:-}
if [ -z "$node" ] && [ -f "$archive/node-path" ]; then node=$(cat "$archive/node-path"); fi
if [ ! -x "$node" ]; then node=$(command -v node || true); fi
if [ -z "$node" ]; then
  echo "HarnessDesk host requires Node.js 22.19 or later. Install it, then run install.sh again." >&2
  exit 69
fi
# Node runs an empty program as if all were well, and a power cut soon after unpacking leaves files empty.
if [ ! -s "$archive/${program}" ]; then
  echo "This archive is not complete: ${program} is missing or empty. Unpack it again." >&2
  exit 69
fi
# Node 22 calls its own SQLite experimental at every start, which reads like a fault here.
${setup}exec "$node" --disable-warning=ExperimentalWarning "$archive/${program}" "$@"
`

const hostLauncher = launcher('packages/server/dist/src/bin.js')
// The background host keeps a home of its own, and the command alone would look for the desktop app's.
const commandLauncher = launcher('packages/cli/dist/src/bin.js', 'export HARNESSDESK_HOME="${HARNESSDESK_HOME:-$HOME/.harnessdesk-host}"\n')

/**
 * Puts the archive's two programs on the person's own PATH. Another archive's place is taken only with --replace and
 * only while its host is stopped: stopping ends the work it runs, so that stays the person's own step. The archive that
 * was replaced is left where it is. It may not open data the newer one has since changed, so the way back is a copy of
 * the data directory from before the newer one first ran, and the person is told while that is still possible.
 */
const install = `#!/bin/sh
set -eu
replace=
case "$#:\${1:-}" in
  0:) ;;
  1:--replace) replace=yes ;;
  *) echo "Usage: install.sh [--replace]" >&2; exit 2 ;;
esac
archive=$(CDPATH='' cd -- "$(dirname "$0")" && pwd)
launcher=$archive/bin/harnessdesk-host
# The Node recorded before stays recorded until this shell's has run both programs: this archive may be the one in use,
# and it starts with that Node after a restart too. A shell with no Node installs with the recorded one.
HARNESSDESK_INSTALL_NODE=$(node -p process.execPath 2>/dev/null || true)
export HARNESSDESK_INSTALL_NODE
# An older Node stops at an option the launchers give it, before the program can say what it needs.
case "$(node -p process.version 2>/dev/null || true)" in
  v?.*|v1?.*|v20.*|v21.*) echo "HarnessDesk host requires Node.js 22.19 or later. Install it, then run install.sh again." >&2; exit 69 ;;
esac
"$launcher" --help >/dev/null
for part in bin/harnessdesk-host bin/harnessdesk packages/cli/dist/src/bin.js packages/server/host-version packages/ui/dist/index.html; do
  if [ ! -s "$archive/$part" ]; then echo "This archive is not complete: $part is missing or empty. Unpack it again." >&2; exit 1; fi
done
"$archive/bin/harnessdesk" --help >/dev/null
if [ -n "$HARNESSDESK_INSTALL_NODE" ]; then
  echo "$HARNESSDESK_INSTALL_NODE" > "$archive/node-path.$$"
  mv -f "$archive/node-path.$$" "$archive/node-path"
fi
unset HARNESSDESK_INSTALL_NODE
# What was just unpacked may be in memory only. The machine is asked to write it before a command or a service points at
# it. It is no reason to refuse where that cannot be asked.
sync -f "$archive" 2>/dev/null || sync 2>/dev/null || true
link=$HOME/.local/bin/harnessdesk-host
command=$HOME/.local/bin/harnessdesk
data=\${HARNESSDESK_HOME:-$HOME/.harnessdesk-host}
data=$(CDPATH='' cd -- "$data" 2>/dev/null && pwd || echo "$data")
version_of() { cat "$1/packages/server/host-version" 2>/dev/null || echo "(archive removed)"; }

current=
if [ -L "$link" ]; then current=$(readlink "$link"); fi
other=
if [ "$current" != "$launcher" ] && { [ -e "$link" ] || [ -L "$link" ]; }; then
  case "$current" in /*/bin/harnessdesk-host) other=\${current%/bin/harnessdesk-host} ;; esac
  if [ -z "$other" ] || { [ -e "$current" ] && [ ! -f "$other/packages/server/host-version" ]; }; then
    echo "$link is not a HarnessDesk host launcher, so nothing was changed." >&2
    exit 1
  fi
  if [ -z "$replace" ]; then
    echo "Host $(version_of "$other") is installed from $other. Nothing was changed." >&2
    echo "To use $(version_of "$archive") instead, stop that host, then run: sh \\"$archive/install.sh\\" --replace" >&2
    exit 1
  fi
  # The unit names its own data directory, and this shell may not.
  unit=\${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/harnessdesk-host.service
  own=
  if [ -f "$unit" ]; then own=$(sed -n 's/^Environment="HARNESSDESK_HOME=\\(.*\\)"$/\\1/p' "$unit"); fi
  if [ -n "$own" ] && [ "$own" != "$data" ]; then
    echo "The host that starts by itself keeps its data in $own, not in $data. Nothing was changed." >&2
    echo "Run: HARNESSDESK_HOME=\\"$own\\" sh \\"$archive/install.sh\\" --replace" >&2
    exit 1
  fi
  if ! HARNESSDESK_HOME=$data "$launcher" __can-start; then
    echo "Nothing was changed. If a host is running, wait until its work is done, run \\"$link stop\\", then this again." >&2
    exit 1
  fi
fi

mkdir -p "$HOME/.local/bin"
if [ -n "$other" ]; then
  # Both new links are made before either is renamed into place, so what stops one leaves the old pair whole.
  ln -s "$launcher" "$link.$$"
  if [ -L "$command" ] && [ "$(readlink "$command")" = "$other/bin/harnessdesk" ]; then
    ln -s "$archive/bin/harnessdesk" "$command.$$" || { rm -f "$link.$$"; exit 1; }
    mv -f "$command.$$" "$command"
  fi
  mv -f "$link.$$" "$link"
fi
if [ -L "$command" ] && [ "$(readlink "$command")" = "$archive/bin/harnessdesk" ]; then :
elif [ -e "$command" ] || [ -L "$command" ]; then
  echo "$command is already there and was left alone. This host's own is $archive/bin/harnessdesk."
else ln -s "$archive/bin/harnessdesk" "$command"
fi
if [ "$current" = "$launcher" ]; then
  echo "Host launcher is already installed."
elif [ -n "$other" ]; then
  echo "Host $(version_of "$other") was replaced with $(version_of "$archive"). Start it the way you started the old one."
  echo "Only $data was checked for a running host. If yours keeps its data elsewhere, stop it with HARNESSDESK_HOME set to that directory, and start this one the same way."
  if [ -d "$other" ]; then echo "The old one is still in $other, but it may not open your data once the new one has started."; fi
  if [ -d "$data" ]; then
    copy="$data.before-$(version_of "$archive")-$(date +%Y%m%d-%H%M%S)"
    echo "To be able to go back, copy the data directory before you start:"
    echo "  mkdir -m 700 \\"$copy\\" && cp -Rp \\"$data/.\\" \\"$copy\\""
  fi
else
  ln -s "$launcher" "$link"
  echo "Host launcher installed. Run $link start."
fi
`

/** Assemble the installed production graph without fetching or running dependency scripts. */
export const stageHeadless = async ({ root, destination, version, target }) => {
  if (!targets.has(target)) throw new Error('Choose linux-x64, linux-arm64 or darwin-arm64.')
  const server = await realpath(join(root, 'packages/server'))
  const copied = new Map()

  const workspace = join(root, 'packages') + sep
  const stage = async source => {
    const prior = copied.get(source)
    if (prior) return prior
    // Workspace packages keep the repository's sibling layout: the host finds the
    // tool bridge and the agent bridges as `../<package>` from its own folder.
    const path = source.startsWith(workspace)
      ? join(destination, 'packages', relative(workspace, source))
      : join(destination, '.packages', String(copied.size))
    copied.set(source, path)
    await mkdir(path, { recursive: true })
    const pkg = await manifest(source)
    if (source.startsWith(workspace)) {
      // Runtime files for workspace packages come from the existing publish manifest.
      for (const file of ['package.json', ...pkg.files]) {
        await cp(join(source, file), join(path, file), { recursive: true, filter: filePath => runtimeFiles(source, filePath) })
      }
    } else {
      await cp(source, path, { recursive: true, filter: filePath => runtimeFiles(source, filePath) })
    }
    const peers = Object.keys(pkg.peerDependencies ?? {}).filter(name => !pkg.peerDependenciesMeta?.[name]?.optional)
    const dependencies = new Set([...Object.keys(pkg.dependencies ?? {}), ...peers])
    for (const name of dependencies) {
      const nested = await stage(await installed(name, source))
      const link = join(path, 'node_modules', name)
      await mkdir(dirname(link), { recursive: true })
      await symlink(relative(dirname(link), nested), link, 'dir')
    }
    return path
  }

  await stage(server)
  // The harnessdesk command: how a person on the machine, or an assistant there, asks this host.
  await stage(await realpath(join(root, 'packages/cli')))
  // The agent bridges are not host dependencies; the host runs them by path.
  for (const bridge of bridges) {
    const source = join(root, 'packages', bridge)
    if (await stat(join(source, 'package.json')).then(file => file.isFile(), () => false)) await stage(await realpath(source))
  }
  const ui = join(root, 'packages/ui/dist')
  if (!(await stat(join(ui, 'index.html')).then(file => file.isFile(), () => false))) throw new Error('Build the host interface first.')
  await cp(ui, join(destination, 'packages/ui/dist'), { recursive: true })
  await mkdir(join(destination, 'bin'))
  await writeFile(join(destination, 'bin/harnessdesk-host'), hostLauncher, { mode: 0o755 })
  await writeFile(join(destination, 'bin/harnessdesk'), commandLauncher, { mode: 0o755 })
  await writeFile(join(destination, 'install.sh'), install, { mode: 0o755 })
  await writeFile(join(destination, 'packages/server/host-version'), version + '\n')
  await writeFile(join(destination, 'target'), target + '\n')
  const license = join(root, 'LICENSE')
  if (await stat(license).then(file => file.isFile(), () => false)) await cp(license, join(destination, 'LICENSE'))
}

/** macOS tar otherwise stores extended attributes that make Linux tar warn once per file. */
export const archiveArgs = (file, directory) => [
  ...(process.platform === 'darwin' ? ['--no-xattrs', '--no-mac-metadata'] : []),
  '-czf', file, '-C', directory, 'harnessdesk-host',
]

const run = (command, args) => {
  const result = spawnSync(command, args, { cwd: repository, stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${command} exited with ${result.status ?? result.signal}.`)
}
const main = async () => {
  const { values, positionals } = parseArgs({ options: { output: { type: 'string' }, 'skip-build': { type: 'boolean' } }, allowPositionals: true })
  if (positionals.some(target => !targets.has(target))) throw new Error('Choose linux-x64, linux-arm64 or darwin-arm64.')
  const output = resolve(values.output ?? 'release/headless')
  const version = (await manifest(join(repository, 'packages/desktop'))).version
  if (!values['skip-build']) {
    run('pnpm', ['exec', 'tsc', '-b'])
    run('pnpm', ['--filter', '@harnessdesk/ui', 'run', 'build'])
  }
  await mkdir(output, { recursive: true })
  for (const target of new Set(positionals.length ? positionals : targets)) {
    const temp = await mkdtemp(join(tmpdir(), 'hd-headless-'))
    const filename = join(output, `harnessdesk-host-${version}-${target}.tar.gz`)
    const partial = join(output, `.${basename(filename)}.${process.pid}.tmp`)
    try {
      await stageHeadless({ root: repository, destination: join(temp, 'harnessdesk-host'), version, target })
      run('tar', archiveArgs(partial, temp))
      await rename(partial, filename)
      process.stdout.write(filename + '\n')
    } finally {
      await rm(temp, { recursive: true, force: true })
      await rm(partial, { force: true })
    }
  }
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try { await main() }
  catch (error) { process.stderr.write(error.message + '\n'); process.exitCode = 1 }
}
