import { normalize } from 'node:path'

/**
 * How to start a command so that Windows will run it.
 *
 * On Windows most agent commands are not programs. npm installs `codex`,
 * `npx` and every other global package as a `.cmd` batch file, and Node has
 * refused to spawn a `.cmd` or `.bat` without a shell since the fix for
 * CVE-2024-27980: the spawn throws `EINVAL`, and an agent the machine has
 * reads as one that cannot start. Turning `shell: true` on would hand every
 * argument to `cmd.exe` unescaped, which is the hole that fix closed.
 *
 * So a batch file runs through `cmd.exe /d /s /c` with the line built here,
 * every metacharacter escaped, and Node told to pass that line through as it
 * is (`windowsVerbatimArguments`). The escaping is the long-settled rule
 * npm's own tooling uses: quote each argument, double the backslashes that
 * end up before a quote, and put a caret before each character `cmd.exe`
 * would act on. A shim npm wrote under `node_modules/.bin` passes `%*` on to
 * another command line, so its arguments are escaped twice.
 *
 * Anything else — a real `.exe`, any command off Windows — is returned as it
 * came, so the change is invisible everywhere a spawn already worked.
 *
 * `platform` and `env` are parameters for the reason `which.ts` gives: this is
 * a Windows rule, and a test on another machine must be able to exercise it.
 *
 * It lives in three packages, byte for byte: `packages/server/src/installs/`,
 * `packages/transport-acp/src/` and `packages/codex/src/`, each `launch.ts`,
 * because none of them may import another. A test in `packages/server` holds
 * the three equal, so a change is made in one and copied.
 */
export interface Launch {
  readonly command: string
  readonly args: readonly string[]
  /** Set when `args` is one prepared `cmd.exe` line that Node must not quote again. */
  readonly windowsVerbatimArguments?: boolean
}

export interface LaunchOptions {
  readonly platform?: NodeJS.Platform
  readonly env?: NodeJS.ProcessEnv
}

const META = /([()\][%!^"`<>&|;, *?])/g
const BATCH = /\.(cmd|bat)$/i
const NPM_SHIM = /node_modules[\\/]\.bin[\\/][^\\/]+\.cmd$/i

const escapeArgument = (value: string, twice: boolean): string => {
  let quoted = value
    // Backslashes before a quote are doubled, and the quote is escaped.
    .replace(/(\\*)"/g, '$1$1\\"')
    // Backslashes at the end are doubled, since a quote follows them.
    .replace(/(\\*)$/, '$1$1')
  quoted = `"${quoted}"`.replace(META, '^$1')
  return twice ? quoted.replace(META, '^$1') : quoted
}

export const launchFor = (command: string, args: readonly string[], options: LaunchOptions = {}): Launch => {
  const platform = options.platform ?? process.platform
  if (platform !== 'win32' || !BATCH.test(command)) return { command, args }
  const env = options.env ?? process.env
  const file = platform === process.platform ? normalize(command) : command
  const twice = NPM_SHIM.test(file)
  const line = [file.replace(META, '^$1'), ...args.map((arg) => escapeArgument(arg, twice))].join(' ')
  return {
    command: env['ComSpec'] ?? env['COMSPEC'] ?? env['comspec'] ?? 'cmd.exe',
    args: ['/d', '/s', '/c', `"${line}"`],
    windowsVerbatimArguments: true,
  }
}
