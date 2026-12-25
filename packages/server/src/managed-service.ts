import { execFile } from 'node:child_process'
import { access, constants, lstat, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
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
  /** What the unit runs; null when this host is not the one `install.sh` put in place. */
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
ExecStop=-"${launcher}" stop
TimeoutStartSec=90
TimeoutStopSec=30

[Install]
WantedBy=default.target
`

interface Unit { readonly ours: boolean; readonly text: string; readonly home: string | null; readonly launcher: string | null }
const readUnit = async (file: string): Promise<Unit | null> => {
  let text = ''
  // A link is somebody's own arrangement, whether or not it leads anywhere.
  try { if (!(await lstat(file)).isSymbolicLink()) text = await readFile(file, 'utf8') }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error }
  return { ours: text.startsWith(MARK + '\n'), text,
    home: /^Environment="HARNESSDESK_HOME=(.*)"$/m.exec(text)?.[1] ?? null, launcher: /^ExecStart="(.*)" start$/m.exec(text)?.[1] ?? null }
}

/** The link the installer made, if it leads to this archive. Only that one: a unit that named the archive would not follow a newer one. */
export const installedLauncher = async (here: string, userHome: string): Promise<string | null> => {
  const own = await realpath(resolve(here, '../../../../bin/harnessdesk-host')).catch(() => null)
  const link = join(userHome, '.local/bin/harnessdesk-host')
  return own && await realpath(link).catch(() => null) === own ? link : null
}

export const serviceIo = async (here: string, home: string): Promise<ServiceIo> => ({
  platform: process.platform, user: userInfo().username, home, launcher: await installedLauncher(here, homedir()),
  configDir: process.env['XDG_CONFIG_HOME'] || join(homedir(), '.config'),
  write: text => { process.stdout.write(text) },
  run: (command, args) => new Promise(done => {
    execFile(command, [...args], { timeout: 20_000, env: { ...process.env, LC_ALL: 'C' } }, (error, out, err) => {
      const missing = (error as NodeJS.ErrnoException | null)?.code === 'ENOENT'
      done({ code: !error ? 0 : typeof error.code === 'number' ? error.code : null, out, err: missing ? `${command} is not installed` : err || (error?.message ?? '') })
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
  const lingering = () => loginctl('show-user', io.user, '--property=Linger', '--value')
  const linger = `sudo loginctl enable-linger ${io.user}`
  /** Where systemd itself has this unit: in `file`, in a file elsewhere, nowhere, or it could not be asked. */
  const has = async (): Promise<{ readonly at: 'here' | 'nowhere' } | { readonly at: 'elsewhere'; readonly path: string } | { readonly at: 'unknown'; readonly why: string }> => {
    const shown = await systemctl('show', UNIT, '--property=FragmentPath', '--value')
    // Without systemd nothing here can be on.
    if (shown.code === null && shown.err === 'systemctl is not installed') return { at: 'nowhere' }
    if (shown.code !== 0) return { at: 'unknown', why: said(shown) }
    const path = shown.out.trim()
    // It can still name a file that is gone, until it reads its folders again.
    if (!path || !await lstat(path).then(() => true, () => false)) return { at: 'nowhere' }
    const real = (name: string) => realpath(name).catch(() => name)
    return await real(path) === await real(file) ? { at: 'here' } : { at: 'elsewhere', path }
  }
  const elsewhere = (path: string, kept = 'Nothing was changed.'): number => tell(`systemd has ${UNIT} from another folder: ${path}\nXDG_CONFIG_HOME names ${io.configDir} here. ${kept} ` +
    'Run this again with XDG_CONFIG_HOME set to the folder above "systemd/user" in that path.', 1)
  const unit = await readUnit(file)
  // This shell can name another folder than the one systemd reads, and an answer from here would be about neither.
  const before = await has()
  if (before.at === 'elsewhere') return elsewhere(before.path)
  // With no word from systemd, whether it is on would be a guess, and the unit it turned off by name could be another one.
  const unsaid = (why: string, kept = 'Nothing was changed.'): number => tell(`systemd could not be asked which ${UNIT} it uses: ${why}\n` +
    `${kept} Ask again from a sign-in of your own rather than "su" or "sudo".`, 1)
  if (before.at === 'unknown' && command !== 'on') return unsaid(before.why)
  if (unit && !unit.ours) return tell(`HarnessDesk did not write ${file}, so it was left alone.`, 1)

  if (command === 'status') {
    if (!unit) return tell(`This host does not start by itself. ${START_YOURSELF}`, 3)
    const missing = []
    if (!unit.launcher || !await access(unit.launcher, constants.X_OK).then(() => true, () => false)) missing.push(`${unit.launcher ?? 'The launcher'} cannot be run. Install the host again, then run "harnessdesk-host service on".`)
    const enabled = await systemctl('is-enabled', UNIT)
    if (enabled.code !== 0 || enabled.out.trim() !== 'enabled') missing.push(`systemd does not have it on: ${said(enabled)}. Run "harnessdesk-host service on".`)
    const lingers = await lingering()
    if (lingers.code !== 0 || lingers.out.trim() !== 'yes') missing.push(lingers.code === 0 ? `It would wait until you sign in. Run: ${linger}` : `This machine did not say that your programs may run while you are signed out: ${said(lingers)}. If they may not, run: ${linger}`)
    if (missing.length > 0) return tell(`This host is set to start by itself, but may not:\n${missing.map(line => `  ${line}`).join('\n')}`, 1)
    return tell(`This host starts by itself after a restart, locked. Data directory: ${unit.home ?? 'unknown'}`, 0)
  }

  if (command === 'off') {
    if (!unit) return tell('It was not on.', 0)
    const disabled = await systemctl('disable', UNIT)
    if (disabled.code !== 0) return tell(`systemd did not turn it off: ${said(disabled)}\nSee "harnessdesk-host service status", then try again.`, 1)
    await rm(file, { force: true })
    await systemctl('daemon-reload')
    return tell(`This host no longer starts by itself. A host that is running keeps running. ${START_YOURSELF}`, 0)
  }

  if (!io.launcher) return tell('Only the installed host can start by itself. Run install.sh in this archive first.', 1)
  for (const path of [io.home, io.launcher]) {
    if (!PLAIN_PATH.test(path)) return tell(`A systemd unit cannot hold this path as it is: ${JSON.stringify(path)}\nNothing was changed.`, 1)
  }
  if (unit && unit.home !== io.home) return tell(`It is on for another data directory: ${unit.home ?? 'unknown'}\nTurn that off first, with "harnessdesk-host service off".`, 1)
  const reached = await systemctl('show-environment')
  if (reached.code !== 0) {
    return tell(`This account cannot reach systemd's user services here: ${said(reached)}\n` +
      `They need a machine that runs systemd, and a sign-in of your own rather than "su" or "sudo". Nothing was changed. ${START_YOURSELF}`, 1)
  }
  if (before.at === 'unknown') return unsaid(before.why)
  // Before the unit: without lingering the host would start and stop with the person's own sign-ins.
  const lingers = await lingering()
  if (lingers.code !== 0 || lingers.out.trim() !== 'yes') {
    const asked = await loginctl('enable-linger')
    if (asked.code !== 0) {
      return tell(`This machine did not let you keep programs running while you are signed out: ${said(asked)}\nNothing was changed. ` +
        `Someone who may allow it runs this once, then "harnessdesk-host service on" again:\n  ${linger}`, 1)
    }
    // Said now, because it stays whatever happens next.
    io.write('Your programs may now keep running while you are signed out. "service off" leaves that on; "loginctl disable-linger" ends it.\n')
  }
  await mkdir(dirname(file), { recursive: true })
  const put = async (text: string) => {
    const pending = `${file}.${process.pid}.tmp`
    await writeFile(pending, text, { mode: 0o600, flag: 'wx' })
    try { await rename(pending, file) }
    catch (error) { await rm(pending, { force: true }); throw error }
  }
  await put(unitText(io.home, io.launcher))
  const loaded = await systemctl('daemon-reload')
  // A unit put where systemd does not look can be turned neither on nor off, so systemd is asked whether it has this one.
  const after = loaded.code === 0 ? await has() : null
  if (after && after.at !== 'here') {
    if (unit) await put(unit.text)
    else await rm(file, { force: true })
    await systemctl('daemon-reload')
    // Not "nothing was changed": lingering may have been turned on above, and was said then.
    const kept = unit ? 'Its unit is as it was.' : 'No unit was left.'
    if (after.at === 'elsewhere') return elsewhere(after.path, kept)
    if (after.at === 'unknown') return unsaid(after.why, kept)
    return tell(`systemd does not look for this account's units in ${dirname(file)}, so nothing was turned on.\n` +
      'Run this again with XDG_CONFIG_HOME as systemd has it. Its folders: systemctl --user show --property=UnitPath', 1)
  }
  const enabled = loaded.code === 0 ? await systemctl('enable', UNIT) : loaded
  if (enabled.code !== 0) {
    if (unit) await put(unit.text)
    else {
      // systemd can have made its link before it failed. Without the unit, "service off" would find nothing to undo.
      const undone = await systemctl('disable', UNIT)
      if (undone.code !== 0) return tell(`systemd did not take it: ${said(enabled)}\nIt did not undo it either: ${said(undone)}\nRun "harnessdesk-host service off".`, 1)
      await rm(file, { force: true })
    }
    await systemctl('daemon-reload')
    return tell(`systemd did not take it: ${said(enabled)}\n` +
      (unit ? 'Its unit is as it was. "harnessdesk-host service status" says whether it is on.' : `This host does not start by itself. ${START_YOURSELF}`), 1)
  }
  return tell('This host starts by itself after the machine restarts. It starts locked: for your HarnessDesk account, phones away\n' +
    'from its network and saved API keys, run "harnessdesk-host stop" and then "harnessdesk-host start --unlock".', 0)
}
