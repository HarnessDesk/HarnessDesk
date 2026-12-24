import { execFile } from 'node:child_process'
import { access, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { homedir, userInfo } from 'node:os'
import { dirname, join, resolve } from 'node:path'

/**
 * `harnessdesk-host service …`: whether the background host starts by itself after its machine restarts.
 *
 * It is one systemd unit of the person's own, so it needs no administrator and runs as them. The host it starts is
 * locked: the unit holds no passphrase and names no place to find one, and whoever wants the encrypted storage open
 * still types the passphrase at `start --unlock` (docs/decisions.md). Turning it on or off never starts or stops a
 * host, because one that is running unlocked could not be brought back without its person.
 */

export const SERVICE_USAGE = '  service on|off|status     Start this host by itself, locked, after the machine restarts (Linux)'

const UNIT = 'harnessdesk-host.service'
const MARK = '# Written by "harnessdesk-host service on". Remove it with "harnessdesk-host service off".'
const START_YOURSELF = 'After a restart, start the host yourself with "harnessdesk-host start".'

export interface Ran { readonly code: number | null; readonly out: string; readonly err: string }
export interface ServiceIo {
  readonly platform: NodeJS.Platform
  /** The account's name, for the one command that may need an administrator. */
  readonly user: string
  /** The host's data directory. */
  readonly home: string
  readonly configDir: string
  /** What the unit runs; null when this host was not installed from an archive. */
  readonly launcher: string | null
  readonly run: (command: string, args: readonly string[]) => Promise<Ran>
  readonly write: (text: string) => void
}

/**
 * Letters, digits and the marks paths are made of. A unit file gives `%`, `$`, quotes, backslashes and line ends a
 * meaning of their own, and a path that needs one of them is refused rather than escaped.
 */
const PLAIN_PATH = /^\/[\p{L}\p{M}\p{N}_./@+:,~ -]*$/u

const unitText = (home: string, launcher: string): string => `${MARK}
[Unit]
Description=HarnessDesk background host

[Service]
Type=oneshot
RemainAfterExit=yes
Environment="HARNESSDESK_HOME=${home}"
ExecStart="${launcher}" start
ExecStop="${launcher}" stop
TimeoutStartSec=90
TimeoutStopSec=30

[Install]
WantedBy=default.target
`

interface Unit { readonly ours: boolean; readonly home: string | null; readonly launcher: string | null }
const readUnit = async (file: string): Promise<Unit | null> => {
  let text
  try { text = await readFile(file, 'utf8') }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error }
  return { ours: text.startsWith(MARK + '\n'),
    home: /^Environment="HARNESSDESK_HOME=(.*)"$/m.exec(text)?.[1] ?? null, launcher: /^ExecStart="(.*)" start$/m.exec(text)?.[1] ?? null }
}

/** The link the installer made, while it leads to this archive, so the unit follows a replaced archive; else the archive's own. */
export const installedLauncher = async (here: string, userHome: string): Promise<string | null> => {
  const own = await realpath(resolve(here, '../../../../bin/harnessdesk-host')).catch(() => null)
  if (!own) return null
  const link = join(userHome, '.local/bin/harnessdesk-host')
  return await realpath(link).catch(() => null) === own ? link : own
}

export const serviceIo = async (here: string, home: string): Promise<ServiceIo> => ({
  platform: process.platform, user: userInfo().username, home, launcher: await installedLauncher(here, homedir()),
  configDir: process.env['XDG_CONFIG_HOME'] || join(homedir(), '.config'),
  write: text => { process.stdout.write(text) },
  run: (command, args) => new Promise(done => {
    execFile(command, [...args], { timeout: 20_000, env: { ...process.env, LC_ALL: 'C' } }, (error, out, err) => {
      done({ code: !error ? 0 : typeof error.code === 'number' ? error.code : null, out, err: err || (error?.message ?? '') })
    })
  }),
})

/** The first line a tool said, as one plain line. */
const said = (ran: Ran): string => (ran.err || ran.out).trim().split('\n')[0]!.replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, 200)

export const serviceCommand = async (args: readonly string[], io: ServiceIo): Promise<number> => {
  const [command] = args
  if (args.length !== 1 || (command !== 'on' && command !== 'off' && command !== 'status')) throw new Error(`Usage: harnessdesk-host <command>\n\n${SERVICE_USAGE}`)
  const tell = (text: string, code: number): number => { io.write(text + '\n'); return code }
  if (io.platform !== 'linux') return tell('Starting by itself is available on Linux.', 1)

  const file = join(io.configDir, 'systemd/user', UNIT)
  const systemctl = (...rest: string[]) => io.run('systemctl', ['--user', ...rest])
  // Never a password prompt from here: what needs an administrator is said, and the person runs it.
  const loginctl = (...rest: string[]) => io.run('loginctl', ['--no-ask-password', ...rest])
  const lingers = async () => (await loginctl('show-user', io.user, '--property=Linger', '--value')).out.trim() === 'yes'
  const linger = `sudo loginctl enable-linger ${io.user}`
  const unit = await readUnit(file)
  if (unit && !unit.ours) return tell(`HarnessDesk did not write ${file}, so it was left alone.`, 1)

  if (command === 'status') {
    if (!unit) return tell(`This host does not start by itself. ${START_YOURSELF}`, 3)
    const missing = []
    if (!unit.launcher || !await access(unit.launcher).then(() => true, () => false)) missing.push(`${unit.launcher ?? 'The launcher'} is not there. Install the host again, then run "harnessdesk-host service on".`)
    if ((await systemctl('is-enabled', UNIT)).out.trim() !== 'enabled') missing.push('systemd has it turned off. Run "harnessdesk-host service on".')
    if (!await lingers()) missing.push(`It would wait until you sign in. Run: ${linger}`)
    if (missing.length > 0) return tell(`This host is set to start by itself, but will not:\n${missing.map(line => `  ${line}`).join('\n')}`, 1)
    return tell(`This host starts by itself after a restart, locked. Data directory: ${unit.home ?? 'unknown'}`, 0)
  }

  if (command === 'off') {
    if (!unit) return tell('It was not on.', 0)
    const disabled = await systemctl('disable', UNIT)
    if (disabled.code !== 0) return tell(`systemd did not turn it off: ${said(disabled)}\nNothing was changed.`, 1)
    await rm(file, { force: true })
    await systemctl('daemon-reload')
    return tell(`This host no longer starts by itself. A host that is running keeps running. ${START_YOURSELF}`, 0)
  }

  if (!io.launcher) return tell('Only an installed host can start by itself. Unpack its archive and run install.sh first.', 1)
  for (const path of [io.home, io.launcher]) {
    if (!PLAIN_PATH.test(path)) return tell(`A systemd unit cannot hold this path as it is: ${JSON.stringify(path)}\nNothing was changed.`, 1)
  }
  if (unit && unit.home !== io.home) return tell(`It is on for another data directory: ${unit.home ?? 'unknown'}\nTurn that off first, with "harnessdesk-host service off".`, 1)
  const reached = await systemctl('show-environment')
  if (reached.code !== 0) {
    return tell(`This account cannot reach systemd's user services here: ${said(reached)}\n` +
      `They need a machine that runs systemd, and a sign-in of your own rather than "su" or "sudo". Nothing was changed. ${START_YOURSELF}`, 1)
  }
  // Before the unit: without lingering the host would start and stop with the person's own sign-ins.
  if (!await lingers()) {
    const allowed = await loginctl('enable-linger')
    if (allowed.code !== 0 || !await lingers()) {
      return tell(`This machine asks for an administrator before a program may run while you are signed out. Nothing was changed.\n` +
        `Run this once, then "harnessdesk-host service on" again:\n  ${linger}`, 1)
    }
  }
  await mkdir(dirname(file), { recursive: true })
  const pending = `${file}.${process.pid}.tmp`
  try {
    await writeFile(pending, unitText(io.home, io.launcher), { mode: 0o600, flag: 'wx' })
    await rename(pending, file)
  } finally { await rm(pending, { force: true }) }
  const loaded = await systemctl('daemon-reload')
  const enabled = loaded.code === 0 ? await systemctl('enable', UNIT) : loaded
  if (enabled.code !== 0) {
    await rm(file, { force: true })
    await systemctl('daemon-reload')
    return tell(`systemd did not take it: ${said(enabled)}\nThis host does not start by itself. ${START_YOURSELF}`, 1)
  }
  return tell('This host starts by itself after the machine restarts. It starts locked: for your HarnessDesk account, phones away\n' +
    'from its network and saved API keys, run "harnessdesk-host stop" and then "harnessdesk-host start --unlock".', 0)
}
