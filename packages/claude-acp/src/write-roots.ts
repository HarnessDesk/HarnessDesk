import { existsSync, lstatSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'

import { DESK_TOOL_CEILINGS, within } from '@harnessdesk/protocol'

import { readOnlyShellCommand } from './shell-allowlist.js'

type Meta = Record<string, unknown> | null | undefined

/** Claude Code's own helper tools: switched off under a write list until probe 11b shows the guard reaches them. */
export const HELPER_TOOLS = ['Task', 'Agent'] as const

const EDIT_TOOLS: Readonly<Record<string, string>> = { Write: 'file_path', Edit: 'file_path', MultiEdit: 'file_path', NotebookEdit: 'notebook_path' }
const READ_ONLY_TOOLS = new Set(['Read', 'Grep', 'Glob', 'LS', 'WebFetch', 'WebSearch', 'TodoWrite', 'TaskStop', 'ExitPlanMode'])

/**
 * The desk's own tools, by the names it ships them under, whatever each one's ceiling: the set the read ceiling names its own from.
 * A cloned project can declare a server called `harnessdesk` of its own, so the prefix is not who is speaking, and only a name the
 * desk ships is left to the desk's own gate.
 */
const DESK_TOOLS: ReadonlySet<string> = new Set(Object.values(DESK_TOOL_CEILINGS).flatMap((tools) => Object.keys(tools)))
const DESK_TOOL = /^mcp__harnessdesk__(.+)$/

/** Whether Claude Code says a call came from the desk's own server: the one the desk serves its tools from while it runs. */
const fromDeskServer = (server: unknown): boolean =>
  typeof server === 'object' && server !== null &&
  (server as { name?: unknown }).name === 'harnessdesk' && (server as { source?: unknown }).source === 'dynamic'

/**
 * The list a conversation started with `meta` in `cwd` is guarded by: the one `meta` names, where there is a folder to start the
 * conversation in, and none otherwise. The guard, the helpers turned off and the echo all read it here, so a list the host is told
 * is held is never one that nothing guards.
 */
export const writeRootsApplied = (meta: Meta, cwd: string | undefined): readonly string[] | null => (cwd ? writeRootsIn(meta) : null)

/** Whether two lists name the same folders, in any order and however often; a conversation with no list is its own kind of list. */
export const sameWriteRoots = (a: readonly string[] | null, b: readonly string[] | null): boolean => {
  if (a === null || b === null) return a === b
  const left = new Set(a)
  const right = new Set(b)
  return left.size === right.size && [...left].every((root) => right.has(root))
}

/** The write list the host sent, or null when it sent none or anything that is not a list of absolute paths. */
export const writeRootsIn = (meta: Meta): readonly string[] | null => {
  const harnessdesk = meta?.['harnessdesk']
  const list = typeof harnessdesk === 'object' && harnessdesk !== null ? (harnessdesk as Record<string, unknown>)['writeRoots'] : undefined
  if (!Array.isArray(list) || !list.length || !list.every((entry) => typeof entry === 'string' && isAbsolute(entry))) return null
  return list as string[]
}

const isLink = (path: string): boolean => {
  try { return lstatSync(path).isSymbolicLink() } catch { return false }
}

/**
 * The real path of a file that may not exist yet: its deepest existing parent, resolved, then the rest. Null where that cannot be
 * said: a link on the way that leads nowhere (or round in a circle) is not a place, and a file made through it is made wherever the
 * link points, so nothing can be shown of where it lands.
 */
const realish = (path: string): string | null => {
  let head = path
  const tail: string[] = []
  while (!existsSync(head) && dirname(head) !== head) {
    if (isLink(head)) return null
    tail.unshift(basename(head))
    head = dirname(head)
  }
  try {
    return join(realpathSync(head), ...tail)
  } catch {
    return null
  }
}

const deny = (reason: string) => ({ permissionDecision: 'deny' as const, permissionDecisionReason: reason })
const ask = (reason: string) => ({ permissionDecision: 'ask' as const, permissionDecisionReason: reason })

const UNCHECKABLE = 'This edit names its file in a way that cannot be checked against the folders this conversation may change.'
const RELATIVE = 'This edit names its file without its full path, so it cannot be checked against the folders this conversation may change. Name it by its full path.'
const GOES_UP = 'This edit names its file by a path with ".." in it, which cannot be checked against the folders this conversation may change. Name it by its full path, without "..".'

const GIT_FILES = 'This file belongs to Git itself. It says which repository and branch this folder is, so no edit may change it.'

/** What a file system may leave out of a name, or let stand at its end, so that it opens `.git` all the same: the names Git itself refuses to check out. */
const UNSEEN = /[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/g
const gitName = (part: string): boolean => {
  const name = part.replace(UNSEEN, '').replace(/:.*$/, '').replace(/[. ]+$/, '').toLowerCase()
  return name === '.git' || name === 'git~1'
}

/**
 * Whether a path has a part that is Git's own, at any depth below the folder it is in. The `.git` of a worktree is one line naming the
 * repository it belongs to: an edit of it, even one a person allowed, points every later git command, the desk's own commit among
 * them, at another checkout. What lies above the folder is the person's own choice of place and is not looked at.
 */
const gitOwned = (path: string, roots: readonly string[]): boolean => {
  const inside = roots.filter((root) => within(path, root))
  return (inside.length ? inside.map((root) => path.slice(root.length)) : [path]).some((rest) => rest.split(/[\\/]/).some(gitName))
}

/**
 * What the write-root guard says of one tool call; undefined lets it through to the read guard and the engine. `server` is what
 * Claude Code says a call came from, where it says (`mcp_server` of the hook's input): a call of an MCP tool that is not from the
 * desk's own server is refused whatever its name.
 */
export const writeRootsDecision = (toolName: string, toolInput: unknown, roots: readonly string[], server?: unknown) => {
  const input = typeof toolInput === 'object' && toolInput !== null ? toolInput as Record<string, unknown> : {}
  const field = EDIT_TOOLS[toolName]
  if (field !== undefined) {
    const raw = input[field]
    if (typeof raw !== 'string' || !raw) return deny('This edit names no file, so it cannot be shown to be inside the folders this conversation may change.')
    // The agent reads a path trimmed, which a path as it is judged here is not.
    if (raw !== raw.trim()) return deny(UNCHECKABLE)
    // Every other name (`src/a.ts`, `./a.ts`, `~/a.ts`) is read from the agent's own working folder, or from the home folder, and
    // not from anywhere this can place it.
    if (!isAbsolute(raw)) return deny(RELATIVE)
    // The file system follows a link before it goes up a `..`, and a string goes up first: where the two end up is not the same.
    if (raw.split(/[\\/]/).includes('..')) return deny(GOES_UP)
    const path = realish(raw)
    if (path === null) return deny(UNCHECKABLE)
    if (gitOwned(raw, roots) || gitOwned(path, roots)) return deny(GIT_FILES)
    return roots.some((root) => within(path, root)) ? undefined : deny(`${raw} is outside the folders this conversation may change.`)
  }
  if (toolName === 'Bash') return readOnlyShellCommand(input['command']) ? undefined : ask('This conversation may change files only in some folders, and a command cannot be checked for that.')
  if (toolName.startsWith('mcp__')) {
    const desk = DESK_TOOL.exec(toolName)?.[1]
    if (desk === undefined || (server !== undefined && !fromDeskServer(server))) return deny('This conversation\'s limits block tools from other servers.')
    // The desk's own gate judges what the desk ships; a name it never shipped, even from its own server, is put to the person.
    return DESK_TOOLS.has(desk) ? undefined : ask('This conversation\'s limits put this tool to you.')
  }
  if (READ_ONLY_TOOLS.has(toolName)) return undefined
  return ask('This conversation\'s limits put this tool to you.')
}

export const writeRootsHook = (roots: readonly string[]) =>
  async (input: { readonly tool_name: string; readonly tool_input: unknown; readonly mcp_server?: unknown }) => {
    // Claude Code runs a call unless a hook refuses it, so a call this cannot judge is refused, never let through by an error.
    const decision = (() => {
      try {
        return writeRootsDecision(input.tool_name, input.tool_input, roots, input.mcp_server)
      } catch {
        return deny('This conversation\'s limits could not be checked for this call.')
      }
    })()
    return decision ? { hookSpecificOutput: { hookEventName: 'PreToolUse', ...decision } } : {}
  }

/**
 * Starts Claude Code without what a cloned folder can bring it that no guard of ours sees: the hooks its settings name (one that
 * runs a command writes wherever it likes, and one that answers `allow` skips the guard), the settings of its project and local
 * files, and every tool server but the ones this bridge hands it. The callback hooks the bridge adds are not hooks of a settings
 * file and stay, the guard among them. A source the options had left out stays out. `settings` is what the conversation's settings
 * are to be, the options' own where it has them; a settings file named on the command line is the same flag, so it is dropped.
 * The read ceiling starts the same way, so what one reads back as held the other does.
 */
export const closeAmbientConfig = (options: Record<string, unknown>, settings: Record<string, unknown>): void => {
  settings['disableAllHooks'] = true
  options['settings'] = settings
  const sources = options['settingSources']
  options['settingSources'] = Array.isArray(sources) ? sources.filter((source) => source === 'user') : ['user']
  options['strictMcpConfig'] = true
  const { settings: _file, ...extraArgs } = (options['extraArgs'] as Record<string, string | null> | undefined) ?? {}
  if (Object.keys(extraArgs).length > 0) options['extraArgs'] = extraArgs
  else delete options['extraArgs']
}

/**
 * Puts the guard on the options one conversation's agent is started with: the helper tools off, the guard before every other hook,
 * so that an earlier `allow` from another of the desk's hooks cannot skip it, and what the guard cannot see closed (see
 * `closeAmbientConfig`). Every way of starting an agent that carries a list goes through here, because a list that is echoed back is
 * a list the host takes as held.
 */
export const guardWrites = (options: Record<string, unknown>, roots: readonly string[], settings: Record<string, unknown>): void => {
  closeAmbientConfig(options, settings)
  options['disallowedTools'] = [...new Set([...((options['disallowedTools'] as string[] | undefined) ?? []), ...HELPER_TOOLS])]
  const hooks = (options['hooks'] ?? {}) as Record<string, unknown>
  options['hooks'] = { ...hooks, PreToolUse: [{ hooks: [writeRootsHook(roots)] }, ...((hooks['PreToolUse'] as unknown[] | undefined) ?? [])] }
}

/** The applied list, echoed so the host can read it back. Nothing when none was applied. */
export function writeRootsAck<T extends object>(response: T, roots: readonly string[]): T & { readonly _meta: { readonly harnessdesk: { readonly writeRoots: string[] } } }
export function writeRootsAck<T extends object>(response: T, roots: readonly string[] | null): T
export function writeRootsAck<T extends object>(response: T, roots: readonly string[] | null): T {
  if (!roots) return response
  const meta = (response as { _meta?: Record<string, unknown> })._meta ?? {}
  const harnessdesk = (meta['harnessdesk'] ?? {}) as Record<string, unknown>
  return { ...response, _meta: { ...meta, harnessdesk: { ...harnessdesk, writeRoots: [...roots] } } }
}
