/**
 * Which files a turn's shell commands say they wrote. The desk reads it where a
 * change is not one the agent's edit tool reported: the window before a commit,
 * the host after one.
 */
import { unwrapGitCommand } from './git-steer.js'
import type { Turn } from './session.js'

/** Explicit write operands only; scripts and implicit tree-wide writes cannot
 * prove which already-dirty files belong to this turn. Quotes stay together so
 * a command mentioned in an echo or a sed expression is never run here. */
const writeOperands = (command: string): string[] => {
  const tokens = command.match(/(?:[^\s'"\\;&|<>()]|\\.|"(?:[^"\\]|\\.)*"|'[^']*')+|\d*(?:>>?|<<?)&?|&>>?|&&|\|\||[;&|()\n]/g) ?? []
  const word = (token: string): string => token.replace(/"((?:[^"\\]|\\.)*)"|'([^']*)'|\\(.)/g, (_match, double: string | undefined, single: string | undefined, escaped: string | undefined) => double ?? single ?? escaped ?? '')
  const writes: string[] = []
  let words: string[] = []
  const take = (): void => {
    const [verb, ...args] = words
    const operands = args.filter((arg) => !arg.startsWith('-'))
    if (verb === 'cp') writes.push(...operands.slice(-1))
    else if (verb === 'mv' || verb === 'rm' || verb === 'touch' || verb === 'tee') writes.push(...operands)
    else if (verb === 'sed') {
      let script = false
      let inPlace = false
      const files: string[] = []
      for (let at = 0; at < args.length; at += 1) {
        const arg = args[at]!
        if (arg === '-e' || arg === '-f') { script = true; at += 1 }
        else if (arg === '-i') { inPlace = true; if (args[at + 1] === '') at += 1 }
        else if (/^-\w*i/.test(arg)) inPlace = true
        else if (arg.startsWith('-')) continue
        else if (!script) script = true
        else files.push(arg)
      }
      if (inPlace) writes.push(...files)
    } else if (verb === 'git' && ['checkout', 'restore', 'reset', 'clean'].includes(args[0] ?? '')) {
      const separator = args.indexOf('--')
      if (separator >= 0) writes.push(...args.slice(separator + 1))
      else if (args[0] === 'restore' || args[0] === 'clean') writes.push(...operands.slice(1))
    }
    words = []
  }
  for (let at = 0; at < tokens.length; at += 1) {
    const token = tokens[at]!
    if (/^(?:&&|\|\||[;&|()\n])$/.test(token)) take()
    else if (/^(?:\d*|&)(?:>>?|<<?)&?$/.test(token)) {
      const target = tokens[++at]
      if (target && /^(?:\d*|&)>>?$/.test(token)) writes.push(word(target))
    } else words.push(word(token))
  }
  take()
  return writes.filter((path) => !/^(?:\/dev\/null$|\/tmp\/|\/var\/|\/private\/)/.test(path))
}

/**
 * Which of the working tree's changed paths this turn's own shell commands
 * name. The renderer has no snapshot of what was already dirty when the turn
 * began, so a count of "everything dirty" would charge the person's earlier
 * work, and the previous turn's, to this one. A path written out in a command
 * that can write is evidence that is this turn's. Build output and files a
 * script writes by itself are not named, and are not counted.
 */
export const shellWrittenPaths = (turn: Turn, dirty: readonly string[], root: string | null = null): string[] => {
  const base = root ? root.replace(/\/$/, '') : null
  const commands = turn.items
    .flatMap((item) => (item.type === 'command' ? [{ text: unwrapGitCommand(item.command), cwd: item.cwd }] : []))
    .map(({ text, cwd }) => {
      // The command's directory below the repository root, which its relative
      // paths are written from; null when it ran outside the repository.
      const below = base && cwd === base ? '' : base && cwd.startsWith(`${base}/`) ? cwd.slice(base.length + 1).replace(/\/$/, '') : null
      return { paths: writeOperands(text).map((path) => path.replace(/^\.\//, '')), below }
    })
  if (commands.length === 0) return []
  return dirty.filter((path) => commands.some(({ paths, below }) => {
    if (base && paths.includes(`${base}/${path}`)) return true
    if (below === null) return base === null ? paths.includes(path) : false
    if (below === '') return paths.includes(path)
    // From a subdirectory a path is named relative to it (`generated.ts`),
    // or climbs back out of it (`../other.ts`).
    if (path.startsWith(`${below}/`)) return paths.includes(path.slice(below.length + 1))
    const depth = below.split('/').length
    return paths.includes(`${'../'.repeat(depth)}${path}`)
  }))
}
