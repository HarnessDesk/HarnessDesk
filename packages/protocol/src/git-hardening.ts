/** Command-line arguments that keep git reads from running repository-configured programs. */
export const GIT_READ_HARDENING_ARGS: readonly string[] = [
  '--no-optional-locks', '--no-pager',
  '-c', 'core.hooksPath=/dev/null',
  '-c', 'core.fsmonitor=false',
  '-c', 'diff.external=',
  '-c', 'log.showSignature=false',
  '-c', 'submodule.recurse=false',
  '-c', 'gc.auto=0', '-c', 'maintenance.auto=false',
]

/**
 * A repository inside the project is its own, with its own settings. A read says which commit it is on and does not look inside.
 * These are arguments, not settings: the project's own `.gitmodules` outranks a setting.
 */
const INNER = '--ignore-submodules=dirty'
const COMMANDS: Readonly<Record<string, readonly string[]>> = {
  status: [INNER],
  diff: [INNER, '--submodule=short', '--no-ext-diff', '--no-textconv'],
  show: [INNER, '--submodule=short', '--no-ext-diff', '--no-textconv'],
  log: [INNER, '--submodule=short', '--no-ext-diff', '--no-textconv'],
  'diff-index': [INNER],
  'diff-files': [INNER],
}

/** The whole command line of one git read, `args` being the command and its own arguments. The one place that puts it together. */
export const gitReadCommand = (args: readonly string[]): readonly string[] => {
  const [command = '', ...rest] = args
  return [...GIT_READ_HARDENING_ARGS, command, ...(Object.hasOwn(COMMANDS, command) ? COMMANDS[command]! : []), ...rest]
}
