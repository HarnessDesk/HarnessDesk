import { readlinkSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, parse, resolve, sep, win32 } from 'node:path'

import type { PluginPermissions, PluginSecretDeclaration } from '@harnessdesk/protocol'

/**
 * The plugin side of the permission engine.
 *
 * Plugins never receive raw `fs` or `fetch`; they receive handles that consult
 * this first. A plugin therefore cannot widen its own reach at runtime — the
 * only way to gain a capability is for the user to grant it in the manifest.
 */

export class PermissionDenied extends Error {
  constructor(
    readonly capability: string,
    readonly detail: string,
  ) {
    super(`Permission denied: ${capability} — ${detail}`)
    this.name = 'PermissionDenied'
  }
}

const normaliseHost = (value: string): string => value.trim().toLowerCase()

/**
 * A host, and the port written after it if there is one; null for a pattern
 * that is not one. An IPv6 address is bracketed the way a URL writes it, so
 * its own colons are never a port. Anything malformed matches nothing: read
 * loosely, `[::1]evil` and `localhost:` were `[::1]` and `localhost` on every
 * port, wider than anything the manifest said (review, round 1).
 */
const splitHost = (value: string): { readonly name: string; readonly port: string | null } | null => {
  const host = normaliseHost(value)
  /* A port a pattern writes with leading zeros is the same port, compared as
     its digits, since a number can't tell two long ones apart. `URL`
     normalises a target's port itself. An IPv6 address's port too: the
     bracketed form kept its zeros (review of #221, round 2). */
  const digits = (port: string): string => port.replace(/^0+(?=\d)/, '')
  if (host.startsWith('[')) {
    const bracketed = /^(\[[0-9a-f:.]+\])(?::(\d+))?$/.exec(host)
    const name = bracketed ? ipv6(bracketed[1]!) : null
    const port = bracketed?.[2]
    return name ? { name, port: port === undefined ? null : digits(port) } : null
  }
  const parts = host.split(':')
  /* A name written with the root's trailing dot is the same host: `URL` keeps
     a typed dot, so a pattern without it matched nothing, and the other way
     round (#172). Not `*.`, which is no host with a dot on it, and stripped
     read as `*`, every host (review of #221, round 1). */
  const named = (name: string) => {
    const bare = name.replace(/\.$/, '')
    return bare === '*' && bare !== name ? '' : bare
  }
  if (parts.length === 1) {
    const name = named(host)
    return name === '' ? null : { name, port: null }
  }
  if (parts.length === 2) {
    const [written, port] = parts as [string, string]
    const name = named(written)
    return name !== '' && /^\d+$/.test(port) ? { name, port: digits(port) } : null
  }
  // More than one colon is an IPv6 address written without its brackets.
  const name = /^[0-9a-f:.]+$/.test(host) ? ipv6(`[${host}]`) : null
  return name ? { name, port: null } : null
}

/**
 * An IPv6 address as a URL writes it, `[::1]` for `[0:0:0:0:0:0:0:1]`, or null
 * for one that is not an address. A URL compresses the address, and a pattern
 * written out in full never matched it (review, round 2).
 */
const ipv6 = (bracketed: string): string | null => {
  try {
    return new URL(`http://${bracketed}/`).hostname
  } catch {
    return null
  }
}

/** The port a URL leaves out because its scheme implies it. */
const DEFAULT_PORTS: Readonly<Record<string, string>> = { 'http:': '80', 'https:': '443', 'ws:': '80', 'wss:': '443' }

/**
 * Host matching supports a single leading wildcard label (`*.example.com`),
 * which covers the common case without inviting the ambiguity of full globs.
 * A pattern with no port allows every port on its host, and one with a port
 * (`localhost:3000`) allows that port alone.
 */
export const hostAllowed = (allowed: readonly string[], host: string): boolean => {
  const target = splitHost(host)
  if (!target) return false
  return allowed.some((pattern) => {
    const candidate = splitHost(pattern)
    if (!candidate) return false
    if (candidate.port !== null && candidate.port !== target.port) return false
    if (candidate.name === '*') return true
    if (candidate.name.startsWith('*.')) {
      const suffix = candidate.name.slice(1)
      return target.name.endsWith(suffix) && target.name.length > suffix.length
    }
    return candidate.name === target.name
  })
}

/**
 * One path as the disk really spells it, or null where the disk will not say.
 *
 * `realpathSync.native` is asked first because it is the only one of the two
 * that applies `..` *after* following a link, which is the order the kernel
 * uses. With `link -> /etc`, `link/../passwd` is `/passwd`; Node's JS
 * implementation begins by collapsing the string, so it answers as though the
 * `..` applied to the link's lexical parent and never looks at where the link
 * actually goes. Measured both ways on this checkout before choosing.
 *
 * The JS one is kept as a fallback rather than dropped because `.native` is
 * documented to need `/proc` mounted when Node is linked against musl. Losing
 * it there should cost the ordering of `..`, and not cost the following of
 * links, which is the whole point.
 *
 * **It is asked only where `.native` cannot answer at all**, which is what its
 * failure on the path's own root says: that is always there. The code of the
 * first failure cannot say it, since `ENOENT` is also what musl without `/proc`
 * reports for a path that is plainly there. Asked after any failure, as it once
 * was, the JS one answered for paths that are *not* there: with `b -> ..` and
 * `d -> b/..` it finds `d/name` beside them, where the disk goes two folders up
 * and finds nothing, so the path read as inside a root a write then left.
 */
const resolved = (path: string): string | null => {
  try {
    return realpathSync.native(path)
  } catch {
    try {
      realpathSync.native(parse(path).root)
      return null
    } catch {
      // Not on this machine: the JS one follows links too.
    }
    try {
      return realpathSync(path)
    } catch {
      return null
    }
  }
}

/** What a link says, or null for anything that is not one. */
const linkAt = (path: string): string | null => {
  try {
    return readlinkSync(path)
  } catch {
    return null
  }
}

/** As many links as a system follows for one path before it gives up on it. */
const MOST_LINKS = 40

/**
 * Where a link in `folder`, a real one, leads when what it names is not there:
 * a part at a time, as the disk would go, since a `..` after a link inside it
 * leaves from where that link leads. `left` is counted over the whole path,
 * so links that lead to each other end.
 */
const leadsTo = (folder: string, link: string, left = { links: MOST_LINKS }): string => {
  let at = isAbsolute(link) ? parse(link).root : folder
  for (const part of link.slice(isAbsolute(link) ? at.length : 0).split(process.platform === 'win32' ? /[\\/]/ : '/')) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      at = dirname(at)
      continue
    }
    const next = join(at, part)
    const real = resolved(next)
    const further = real === null && left.links-- > 0 ? linkAt(next) : null
    at = real ?? (further === null ? next : leadsTo(at, further, left))
  }
  return at
}

/**
 * A path as the filesystem sees it: symlinks followed, and any part that does
 * not exist yet carried along unchanged.
 *
 * `resolve` on its own is a *lexical* answer — it rewrites the string and never
 * asks the disk — so a symlink inside the root read as inside it (#110). Asking
 * the disk means touching it, and this runs inside synchronous guards, so two
 * properties are load-bearing and neither is free:
 *
 * - **It stays synchronous**, because the guards are. Measured here,
 *   `realpathSync` on a path whose parent exists costs ~8µs, and every caller
 *   of the gate is about to do a real filesystem operation on the same path —
 *   `ctx.fs.read` reads it, `ctx.fs.write` writes it — so the check costs the
 *   same order as the operation it guards rather than adding a new kind of work.
 * - **It answers for a path that does not exist yet**, which is exactly what a
 *   write guard is asked about. The walk stops at the nearest ancestor that
 *   does exist and re-attaches the missing tail: if that ancestor is inside the
 *   root then anything created below it is too. A component that is a link to
 *   something not there yet does not resolve either, and a write follows it,
 *   so the walk does too (`leadsTo`).
 *
 * A path that cannot be resolved at all — a parent no one may read, a link that
 * loops — walks up to the filesystem root and falls back to the lexical answer.
 * That is what this returned before and is no weaker than it: a directory the
 * host cannot traverse is one the plugin cannot traverse either.
 */
const canonical = (path: string): string => {
  // Drive letters and backslashes name Windows paths only on Windows.
  const isWinPath = process.platform === 'win32' && /^[a-zA-Z]:[/\\]/.test(path)
  const isAbs = isWinPath ? win32.isAbsolute(path) : isAbsolute(path)
  let walk = isAbs ? path : resolve(path)
  const missing: string[] = []
  for (;;) {
    const real = resolved(walk)
    if (real !== null) return isWinPath ? win32.join(real, ...missing.reverse()) : join(real, ...missing.reverse())
    const link = linkAt(walk)
    const folder = link === null ? null : resolved(dirname(walk))
    if (link !== null && folder !== null) return join(leadsTo(folder, link), ...missing.reverse())
    const up = isWinPath ? win32.dirname(walk) : dirname(walk)
    // The root resolves on any sane filesystem; this is the belt to that brace.
    if (up === walk) {
      return isWinPath ? win32.join(walk, ...missing.reverse()) : resolve(path)
    }
    /* `basename`, not arithmetic on the parent's length: `dirname('/work')` is
       `'/'`, which already ends in a separator, and the slice would take the
       first letter of the name with it. */
    missing.push(isWinPath ? win32.basename(walk) : basename(walk))
    walk = up
  }
}

/**
 * Contains a path to a root, as the filesystem sees it.
 *
 * Both sides are canonicalised before comparison — `..` collapsed *and*
 * symlinks followed — so neither a `..` nor a link inside the root can walk out
 * of it, and the separator check stops `/work` from matching `/workspace`.
 */
export const pathWithin = (root: string, path: string): boolean => {
  /* Resolution is the half that was missing, and it is the half that matters:
     `/work/../etc/passwd` carries the prefix `/work/` and is not in `/work`.
     A string test cannot see that, because the escape is spelled *inside* the
     prefix it is being tested against — and it cannot see a symlink at all.
     `/work/link` pointing at `/etc` is spelled entirely inside `/work` and is
     not inside `/work` (#110), which no amount of string arithmetic can tell;
     only the filesystem knows, so both sides are asked of it. */
  const base = canonical(root)
  const target = canonical(path)
  const isWin = process.platform === 'win32'
  const normBase = (isWin ? base.replace(/\\/g, '/') : base).replace(/\/+$/, '')
  const normTarget = (isWin ? target.replace(/\\/g, '/') : target).replace(/\/+$/, '')

  if (isWin ? normTarget.toLowerCase() === normBase.toLowerCase() : normTarget === normBase) return true

  const prefix = `${normBase}/`
  return isWin
    ? normTarget.toLowerCase().startsWith(prefix.toLowerCase())
    : normTarget.startsWith(prefix)
}

export class PermissionGate {
  constructor(
    private readonly permissions: PluginPermissions,
    private readonly workspaceRoot: () => string | null,
    /** True while the call runs in a checkout other than the open workspace, so a refusal names the right folder. */
    private readonly inOtherCheckout: () => boolean = () => false,
  ) {}

  assertWorkspaceRead(path: string): void {
    if (!this.permissions.workspace.read) {
      throw new PermissionDenied('workspace.read', 'this plugin cannot read the workspace')
    }
    this.#assertInsideWorkspace(path)
  }

  assertWorkspaceWrite(path: string): void {
    if (!this.permissions.workspace.write) {
      throw new PermissionDenied('workspace.write', 'this plugin cannot write to the workspace')
    }
    this.#assertInsideWorkspace(path)
  }

  /** Any program, or a line for a shell: the whole grant. */
  assertShell(command: string): void {
    const { shell } = this.permissions
    if (shell !== true) {
      throw new PermissionDenied('shell', `refused to run: ${command.slice(0, 80)}${shell ? ` (this plugin may run only ${shell.programs.join(', ')})` : ''}`)
    }
  }

  /**
   * One program. A grant that names programs covers exactly those names, and
   * is `'named'`: whoever runs one looks it up on the host's own PATH.
   */
  assertProgram(command: string, args: readonly string[]): 'any' | 'named' {
    const { shell } = this.permissions
    if (typeof shell === 'object' && shell.programs.includes(command)) return 'named'
    this.assertShell(`${command} ${args.join(' ')}`)
    return 'any'
  }

  /** The variables a plugin sets for a program: any under the whole grant, and otherwise the ones the grant names. */
  assertProgramEnvironment(names: readonly string[]): void {
    const { shell } = this.permissions
    if (shell === true) return
    const other = names.find((name) => !(shell && shell.env?.includes(name)))
    if (other !== undefined) throw new PermissionDenied('shell.env', `this plugin did not say it sets ${other.slice(0, 80)} for the programs it runs`)
  }

  assertBrowser(): void {
    if (!this.permissions.browser) {
      throw new PermissionDenied('browser', 'this plugin cannot control a browser')
    }
  }

  assertEditor(): void {
    if (!this.permissions.editor) {
      throw new PermissionDenied('editor', 'this plugin cannot open or annotate files in the editor')
    }
  }

  /**
   * Editing a file needs both grants, and the workspace confinement on top.
   *
   * The editor grant opens a surface; it must not become a second road to the
   * disk that skips `workspace.write`. Checked in this order so the message
   * names the grant that is actually missing.
   */
  assertEditorWrite(path: string): void {
    this.assertEditor()
    this.assertWorkspaceWrite(path)
  }

  assertApp(): void {
    if (this.permissions.app !== true) {
      throw new PermissionDenied('app', 'this plugin was not granted a screen of its own')
    }
  }

  /** A command the plugin's page asks to run: one the person read by name when they agreed to it. */
  assertAppCommand(name: string): void {
    this.assertApp()
    if (!this.permissions.appCommands?.includes(name)) {
      throw new PermissionDenied('appCommands', `this plugin’s screen was not granted /${name}`)
    }
  }

  assertStorage(): void {
    if (this.permissions.storage !== true) {
      throw new PermissionDenied('storage', 'this plugin was not granted a place of its own outside the project')
    }
  }

  assertTeam(): void {
    if (!this.permissions.team) {
      throw new PermissionDenied('team', 'this plugin cannot reach the team board or message other conversations')
    }
  }

  assertForge(write = false): void {
    const grant = this.permissions.forge
    if (write ? typeof grant !== 'object' || grant.write !== true : grant !== true && !(typeof grant === 'object' && (grant.publish === true || grant.write === true))) {
      throw new PermissionDenied(write ? 'forge.write' : 'forge', 'this plugin cannot sign for a conversation or record what it published')
    }
  }

  assertComputer(): void {
    if (!this.permissions.computer) throw new PermissionDenied('computer', 'this plugin cannot see or operate apps on this Mac')
  }

  assertIos(): void {
    if (!this.permissions.ios) {
      throw new PermissionDenied('ios', 'this plugin cannot control the iOS Simulator')
    }
  }

  assertAndroid(): void {
    if (!this.permissions.android) {
      throw new PermissionDenied('android', 'this plugin cannot control Android devices')
    }
  }

  assertNetwork(url: string): void {
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      throw new PermissionDenied('network', `not a valid URL: ${url.slice(0, 80)}`)
    }
    /* `host` carries the port and a manifest names hosts, so `localhost` never
       matched http://localhost:3000 (#21). The port is compared only where a
       pattern names one, and a URL leaves its scheme's own port out, so that
       is put back for the comparison. */
    const port = parsed.port || DEFAULT_PORTS[parsed.protocol] || ''
    if (!hostAllowed(this.permissions.network.hosts, port ? `${parsed.hostname}:${port}` : parsed.hostname)) {
      throw new PermissionDenied('network', `${parsed.host} is not in this plugin's allowed hosts`)
    }
  }

  assertAgentInvoke(): void {
    if (!this.permissions.agents.invoke) {
      throw new PermissionDenied('agents.invoke', 'this plugin cannot invoke agents')
    }
  }

  assertUiContribute(): void {
    if (!this.permissions.ui.contribute) {
      throw new PermissionDenied('ui.contribute', 'this plugin cannot contribute UI')
    }
  }

  /** A panel marked for the phone, or a note to one: the `ui.phone` grant, agreed to at install. */
  assertUiPhone(): void {
    if (this.permissions.ui.phone !== true) {
      throw new PermissionDenied('ui.phone', 'this plugin cannot show cards on a phone; ask for "ui": { "phone": true } in its manifest')
    }
  }

  /** The declaration of a secret this plugin may use, or the refusal. */
  assertSecret(name: string): PluginSecretDeclaration {
    const declared = this.permissions.secrets.find((secret) => secret.name === name)
    if (!declared) {
      throw new PermissionDenied('secrets', `${String(name).slice(0, 64)} was not granted to this plugin`)
    }
    return declared
  }

  /**
   * Whether a request to `url` may carry the secret: the plugin's network
   * grant must reach the host, and a secret pinned to hosts goes to those
   * alone. Checked before the value is read.
   */
  assertSecretHost(name: string, url: string): PluginSecretDeclaration {
    const declared = this.assertSecret(name)
    this.assertNetwork(url)
    if (declared.hosts) {
      const parsed = new URL(url)
      const port = parsed.port || DEFAULT_PORTS[parsed.protocol] || ''
      if (!hostAllowed(declared.hosts, port ? `${parsed.hostname}:${port}` : parsed.hostname)) {
        throw new PermissionDenied('secrets', `${declared.name} may be sent only to ${declared.hosts.join(', ')}, not ${parsed.host}`)
      }
    }
    return declared
  }

  /** Reading a secret's value itself is its own grant. */
  assertSecretRead(name: string): PluginSecretDeclaration {
    const declared = this.assertSecret(name)
    if (!declared.read) {
      throw new PermissionDenied('secrets.read', `this plugin may have requests signed with ${declared.name}, not read it`)
    }
    return declared
  }

  #assertInsideWorkspace(path: string): void {
    const root = this.workspaceRoot()
    if (!root) {
      throw new PermissionDenied('workspace', 'no workspace is open')
    }
    if (!pathWithin(root, path)) {
      throw new PermissionDenied('workspace', `${path} is outside ${this.inOtherCheckout() ? 'the checkout this call runs in' : 'the open workspace'}`)
    }
  }
}
