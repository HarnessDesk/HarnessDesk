// The one list of shell commands that are read-only by their spelling, shared by the read ceiling and by the write-root guard. It lives
// apart from the bridge so that the guard can name it without importing the bridge, which imports the guard.

const SHELL_WORD = /^[A-Za-z0-9_./:@%+=,-]+$/
const SHELL_META = /[;&|<>`$(){}*?\\!"'\n\r\t]/

/** One unchained, unquoted command from the explicit, read-only shell allowlist. */
export const readOnlyShellCommand = (command: unknown): boolean => {
  if (typeof command !== 'string' || command.length === 0 || command.length > 4096 || SHELL_META.test(command)) return false
  const words = command.trim().split(/ +/)
  if (words.some((word) => !word || !SHELL_WORD.test(word))) return false
  const [program, subcommand, ...args] = words
  if (!program) return false
  if (program === 'git') {
    if (!['status', 'diff', 'log', 'show', 'rev-parse', 'ls-files'].includes(subcommand ?? '')) return false
    return !args.some((arg) => /^-(?:c|C|p)$/.test(arg) || /^--(?:config|config-env|exec-path|pager|paginate|ext-diff|textconv|output)(?:=|$)/.test(arg))
  }
  if (!['ls', 'cat', 'head', 'tail', 'wc', 'rg', 'grep', 'find'].includes(program)) return false
  if (program === 'find' && words.some((word) => /^-(?:exec|execdir|delete|fprint\w*|fprintf|ok|okdir|fls)$/.test(word))) return false
  if (program === 'rg' && words.some((word) => /^--pre(?:=|$)/.test(word))) return false
  return true
}
