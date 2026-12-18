import { execFile } from 'node:child_process'
import { normalize, win32 } from 'node:path'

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

export interface EndTreeOptions {
  readonly platform?: NodeJS.Platform
  readonly env?: NodeJS.ProcessEnv
  /** Runs the program and answers whether it succeeded; a test hands one in. */
  readonly run?: (file: string, args: readonly string[]) => Promise<boolean>
}

const runQuietly = (file: string, args: readonly string[]): Promise<boolean> =>
  new Promise((resolve) => {
    execFile(file, [...args], { windowsHide: true, timeout: 5_000 }, (error) => resolve(error === null))
  })

/**
 * End a launched process and every process under it, on Windows.
 *
 * A batch file runs under `cmd.exe`, so the child Node holds is the command
 * processor and the agent is its child. Windows has no process groups to
 * signal, and `child.kill()` ends only the process it names, which left the
 * agent running after its shell had gone. `taskkill /t` walks the tree by
 * parent, so it runs while the shell is still there to hold the tree together;
 * `/f` is what `child.kill()` already does on Windows.
 *
 * Answers whether the tree was ended. Off Windows it runs nothing and answers
 * false, so the caller's own signal stands, as it does when `taskkill` fails
 * (the process had already gone, say).
 */
export const endTree = (pid: number, options: EndTreeOptions = {}): Promise<boolean> => {
  if ((options.platform ?? process.platform) !== 'win32') return Promise.resolve(false)
  const env = options.env ?? process.env
  const root = env['SystemRoot'] ?? env['SYSTEMROOT'] ?? 'C:\\Windows'
  return (options.run ?? runQuietly)(win32.join(root, 'System32', 'taskkill.exe'), ['/pid', String(pid), '/t', '/f'])
}
