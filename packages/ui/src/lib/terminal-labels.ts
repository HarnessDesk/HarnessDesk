import type { TerminalView } from '../state/layout'
import { shortPath } from './paths'

/**
 * A shell tab is named for what it runs, else its folder, with an ordinal
 * when names repeat (`numbered`). A conversation worktree's folder is a
 * `session-<uuid>` name nobody chose, the same on every shell in it, so such a
 * shell is a plain "Terminal" and the folder stays on the tab's hover (#2462).
 */
export const terminalName = (view: TerminalView, occurrence = 1, numbered = occurrence > 1): string => {
  const command = typeof view.command === 'string' ? view.command.trim().split(/\s+/)[0] : view.command?.[0]
  const folder = view.cwd.split('/').filter(Boolean).at(-1)
  const name = command?.split('/').filter(Boolean).at(-1)
    || (!folder || /^session-[0-9a-f-]{8,}$/i.test(folder) ? 'Terminal' : folder)
  return numbered ? `${occurrence} · ${name}` : name
}

/** Home-shortened path text for a tab or action tooltip, clipped from its middle. */
export const terminalPathTitle = (path: string, home: string): string => {
  const trimmed = path.length > 1 ? path.replace(/\/+$/, '') : path
  const visible = shortPath(trimmed || '/', home)
  const maxLength = 32
  if (visible.length <= maxLength) return visible

  const prefix = visible.startsWith('~/') ? '~/' : visible.startsWith('/') ? '/' : ''
  const folder = visible.split('/').filter(Boolean).at(-1) ?? visible
  const shortened = `${prefix}…/${folder}`
  if (shortened.length <= maxLength) return shortened

  const charactersToKeep = maxLength - 1
  const leading = Math.ceil(charactersToKeep / 2)
  const trailing = charactersToKeep - leading
  return `${visible.slice(0, leading)}…${visible.slice(-trailing)}`
}
