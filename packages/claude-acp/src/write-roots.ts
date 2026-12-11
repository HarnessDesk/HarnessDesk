import { existsSync, lstatSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'

import { within } from '@harnessdesk/protocol'

import { readOnlyShellCommand } from './shell-allowlist.js'

type Meta = Record<string, unknown> | null | undefined

/** Claude Code's own helper tools: switched off under a write list until probe 11b shows the guard reaches them. */
export const HELPER_TOOLS = ['Task', 'Agent'] as const

const EDIT_TOOLS: Readonly<Record<string, string>> = { Write: 'file_path', Edit: 'file_path', MultiEdit: 'file_path', NotebookEdit: 'notebook_path' }
const READ_ONLY_TOOLS = new Set(['Read', 'Grep', 'Glob', 'LS', 'WebFetch', 'WebSearch', 'TodoWrite', 'TaskStop', 'ExitPlanMode'])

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

/** What the write-root guard says of one tool call; undefined lets it through to the read guard and the engine. */
export const writeRootsDecision = (toolName: string, toolInput: unknown, roots: readonly string[], cwd: string) => {
  const input = typeof toolInput === 'object' && toolInput !== null ? toolInput as Record<string, unknown> : {}
  const field = EDIT_TOOLS[toolName]
  if (field !== undefined) {
    const raw = input[field]
    if (typeof raw !== 'string' || !raw) return deny('This edit names no file, so it cannot be shown to be inside the folders this conversation may change.')
    // The agent reads a path trimmed, and `~` or `~/` as the home folder. `resolve` does neither, so a path spelled either way would
    // be judged as a file in the working folder and written somewhere else.
    if (raw !== raw.trim() || raw.startsWith('~')) return deny(UNCHECKABLE)
    const path = realish(resolve(cwd, raw))
    if (path === null) return deny(UNCHECKABLE)
    return roots.some((root) => within(path, root)) ? undefined : deny(`${raw} is outside the folders this conversation may change.`)
  }
  if (toolName === 'Bash') return readOnlyShellCommand(input['command']) ? undefined : ask('This conversation may change files only in some folders, and a command cannot be checked for that.')
  if (toolName.startsWith('mcp__')) return toolName.startsWith('mcp__harnessdesk__') ? undefined : deny('This conversation\'s limits block tools from other servers.')
  if (READ_ONLY_TOOLS.has(toolName)) return undefined
  return ask('This conversation\'s limits put this tool to you.')
}

export const writeRootsHook = (roots: readonly string[], cwd: string) =>
  async (input: { readonly tool_name: string; readonly tool_input: unknown }) => {
    // Claude Code runs a call unless a hook refuses it, so a call this cannot judge is refused, never let through by an error.
    const decision = (() => {
      try {
        return writeRootsDecision(input.tool_name, input.tool_input, roots, cwd)
      } catch {
        return deny('This conversation\'s limits could not be checked for this call.')
      }
    })()
    return decision ? { hookSpecificOutput: { hookEventName: 'PreToolUse', ...decision } } : {}
  }

/**
 * Puts the guard on the options one conversation's agent is started with: the helper tools off, and the guard before every other
 * hook, so that an earlier `allow` from another of the desk's hooks cannot skip it. Every way of starting an agent that carries a
 * list goes through here, because a list that is echoed back is a list the host takes as held.
 */
export const guardWrites = (options: Record<string, unknown>, roots: readonly string[], cwd: string): void => {
  options['disallowedTools'] = [...new Set([...((options['disallowedTools'] as string[] | undefined) ?? []), ...HELPER_TOOLS])]
  const hooks = (options['hooks'] ?? {}) as Record<string, unknown>
  options['hooks'] = { ...hooks, PreToolUse: [{ hooks: [writeRootsHook(roots, cwd)] }, ...((hooks['PreToolUse'] as unknown[] | undefined) ?? [])] }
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
