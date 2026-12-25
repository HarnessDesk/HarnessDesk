import assert from 'node:assert/strict'
import { chmod, mkdir, readFile, readdir, readlink, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { installedLauncher, serviceCommand, serviceIo, type ServiceIo } from '../src/managed-service.js'
import { tempDir } from './scratch.js'

const UNIT = 'harnessdesk-host.service'

/** A person's account on a Linux machine: its folders, and a systemd that remembers what it was told. */
const machine = async (over: Partial<ServiceIo> & { lingers?: boolean; mayLinger?: boolean; reachable?: boolean; fails?: string; reads?: string } = {}) => {
  const { lingers = false, mayLinger = true, reachable = true, fails, reads, ...io } = over
  const userHome = tempDir('hd-service-')
  const launcher = join(userHome, '.local/bin/harnessdesk-host')
  await mkdir(dirname(launcher), { recursive: true })
  await writeFile(launcher, '#!/bin/sh\n')
  await chmod(launcher, 0o755)
  const state = { lingers, enabled: false, fails, signedIn: true, wants: false, calls: [] as string[], said: '' }
  const unit = join(userHome, '.config/systemd/user', UNIT)
  const done = (code = 0, out = '', err = '') => ({ code, out, err })
  const given: ServiceIo = {
    platform: 'linux', user: 'jane', home: join(userHome, '.harnessdesk-host'), configDir: join(userHome, '.config'), launcher,
    write: text => { state.said += text },
    run: async (command, args) => {
      const line = [command, ...args].join(' ')
      state.calls.push(line)
      if (command === 'loginctl') {
        assert.equal(args[0], '--no-ask-password')
        if (args[1] === 'show-user') return state.lingers ? done(0, 'yes\n') : state.signedIn ? done(0, 'no\n') : done(1, '', 'User ID 1000 is not logged in or lingering')
        if (args[1] === 'enable-linger') { if (!mayLinger) return done(1, '', 'Could not enable linger: Access denied'); state.lingers = true; return done() }
      }
      if (command === 'systemctl' && !reachable) return done(1, '', 'Failed to connect to bus: No medium found')
      // The link is made before systemd says it failed, which is the half-done case.
      if (state.fails && line.includes(` ${state.fails}`)) { if (state.fails === 'enable') state.wants = true; return done(1, '', `Failed to ${state.fails}`) }
      if (line === 'systemctl --user show-environment') return done(0, 'LANG=C.UTF-8\n')
      if (line === `systemctl --user show ${UNIT} --property=FragmentPath --value`) {
        const file = join(reads ?? join(userHome, '.config'), 'systemd/user', UNIT)
        return done(0, `${await exists(file) ? file : ''}\n`)
      }
      if (line === 'systemctl --user daemon-reload') return done()
      if (line === `systemctl --user enable ${UNIT}`) { state.enabled = state.wants = true; return done() }
      if (line === `systemctl --user disable ${UNIT}`) { state.enabled = state.wants = false; return done() }
      if (line === `systemctl --user is-enabled ${UNIT}`) return state.enabled ? done(0, 'enabled\n') : done(1, 'disabled\n')
      throw new Error(`Not expected: ${line}`)
    },
    ...io,
  }
  const ask = async (...args: string[]) => { state.said = ''; state.calls = []; return serviceCommand(args, given) }
  return { ask, state, unit, userHome, launcher, given }
}
const exists = (path: string) => readFile(path).then(() => true, () => false)

test('service on writes a unit that starts and stops this home, and turns it on for the next start only', async () => {
  const { ask, state, unit, given, launcher } = await machine()
  assert.equal(await ask('on'), 0)
  const text = await readFile(unit, 'utf8')
  assert.match(text, new RegExp(`^ExecStart="${launcher}" start$`, 'm'))
  // A host the person stopped by hand is not a failure when the machine goes down.
  assert.match(text, new RegExp(`^ExecStop=-"${launcher}" stop$`, 'm'))
  assert.match(text, new RegExp(`^Environment="HARNESSDESK_HOME=${given.home}"$`, 'm'))
  assert.match(text, /^WantedBy=default\.target$/m)
  assert.equal(state.enabled, true)
  assert.equal(state.lingers, true)
  // Nothing is started or stopped now: a host that is up, unlocked, stays as it is.
  assert.ok(!state.calls.some(call => /--now|--user (start|stop|restart)\b/.test(call)), state.calls.join('\n'))
  assert.match(state.said, /starts by itself/)
  assert.match(state.said, /locked/)
  // The account may do more than before, and that outlives the unit.
  assert.match(state.said, /while you are signed out/)
  assert.match(state.said, /loginctl disable-linger/)
  await ask('on')
  assert.doesNotMatch(state.said, /disable-linger/)
})

test('the unit holds no passphrase, no way to give one, and no other option', async () => {
  const { ask, unit } = await machine()
  await ask('on')
  const text = await readFile(unit, 'utf8')
  assert.doesNotMatch(text, /unlock|passphrase|credential|StandardInput|EnvironmentFile/i)
  assert.deepEqual(text.match(/^Exec.*$/gm)?.map(line => line.replace(/"[^"]*"/, 'X')), ['ExecStart=X start', 'ExecStop=-X stop'])
})

test('lingering comes first: without it nothing is written, and the person is told the one command', async () => {
  const { ask, state, unit } = await machine({ mayLinger: false })
  assert.equal(await ask('on'), 1)
  assert.equal(await exists(unit), false)
  assert.equal(state.enabled, false)
  assert.match(state.said, /sudo loginctl enable-linger jane/)
  assert.match(state.said, /Nothing was changed/)
})

test('a machine without systemd user services is refused in words, and nothing is written', async () => {
  const { ask, state, unit } = await machine({ reachable: false })
  assert.equal(await ask('on'), 1)
  assert.equal(await exists(unit), false)
  assert.equal(state.lingers, false)
  assert.match(state.said, /systemd/)
  const none = await machine({ run: async () => ({ code: null, out: '', err: 'spawn systemctl ENOENT' }) })
  assert.equal(await none.ask('on'), 1)
  assert.match(none.state.said, /systemd/)
})

test('a unit is not written where systemd does not look for it', async () => {
  const elsewhere = tempDir('hd-service-config-')
  const { ask, state, unit } = await machine({ configDir: elsewhere })
  assert.equal(await ask('on'), 1)
  assert.ok(state.said.includes(join(elsewhere, 'systemd/user')), state.said)
  assert.match(state.said, /nothing was turned on/)
  assert.deepEqual([state.enabled, state.wants], [false, false])
  assert.deepEqual([await exists(unit), await readdir(join(elsewhere, 'systemd/user'))], [false, []])
  // systemd reads the same folder, so it is found there.
  const told = await machine({ configDir: elsewhere, reads: elsewhere })
  assert.equal(await told.ask('on'), 0, told.state.said)
  assert.equal(await exists(join(elsewhere, 'systemd/user', UNIT)), true)
})

test('a shell that names another folder is not told that it is off while systemd has it on', async () => {
  const { ask, state, unit, given, userHome } = await machine()
  assert.equal(await ask('on'), 0)
  const elsewhere = tempDir('hd-service-config-')
  Object.assign(given, { configDir: elsewhere })
  for (const command of ['off', 'status', 'on']) {
    assert.equal(await ask(command), 1, command)
    assert.ok(state.said.includes(unit) && state.said.includes(elsewhere), state.said)
    assert.match(state.said, /Nothing was changed/)
    assert.deepEqual([state.enabled, await exists(unit), await readdir(elsewhere)], [true, true, []])
  }
  // With the folder systemd reads it goes, and then it is off for every shell.
  Object.assign(given, { configDir: join(userHome, '.config') })
  assert.equal(await ask('off'), 0)
  Object.assign(given, { configDir: elsewhere })
  assert.equal(await ask('off'), 0)
  assert.match(state.said, /It was not on/)
})

test('an older unit in this shell\'s folder does not hide the one systemd uses', async () => {
  const { ask, state, unit, given } = await machine()
  assert.equal(await ask('on'), 0)
  const elsewhere = tempDir('hd-service-config-'), older = join(elsewhere, 'systemd/user', UNIT)
  await mkdir(dirname(older), { recursive: true })
  const text = await readFile(unit, 'utf8')
  await writeFile(older, text)
  Object.assign(given, { configDir: elsewhere })
  for (const command of ['off', 'status', 'on']) {
    assert.equal(await ask(command), 1, command)
    assert.ok(state.said.includes(unit), state.said)
    assert.deepEqual([state.enabled, await readFile(unit, 'utf8'), await readFile(older, 'utf8')], [true, text, text], command)
  }
  // The same folder by another name is the same unit.
  const linked = join(tempDir('hd-service-link-'), 'config')
  await symlink(join(dirname(unit), '../..'), linked)
  Object.assign(given, { configDir: linked })
  assert.equal(await ask('status'), 0, state.said)
})

test('an older unit is put back as it was when systemd does not read its folder', async () => {
  const elsewhere = tempDir('hd-service-config-'), older = join(elsewhere, 'systemd/user', UNIT)
  const { ask, given, unit } = await machine()
  assert.equal(await ask('on'), 0)
  const text = (await readFile(unit, 'utf8')).replace('TimeoutStopSec=30', 'TimeoutStopSec=20')
  const other = await machine({ configDir: elsewhere })
  await mkdir(dirname(older), { recursive: true })
  await writeFile(older, text.replaceAll(given.home, other.given.home))
  const before = await readFile(older, 'utf8')
  assert.equal(await other.ask('on'), 1)
  assert.match(other.state.said, /nothing was turned on/)
  assert.deepEqual([other.state.enabled, await readFile(older, 'utf8')], [false, before])
})

test('off and status do not guess when systemd cannot be asked', async () => {
  const { ask, state } = await machine({ reachable: false })
  for (const command of ['off', 'status']) {
    assert.equal(await ask(command), 1, command)
    assert.match(state.said, /could not be asked/)
    assert.match(state.said, /Failed to connect to bus/)
    assert.doesNotMatch(state.said, /was not on|does not start by itself/)
  }
  // Nor does anything change by the unit's name alone, whichever moment systemd stops saying which one it uses.
  const on = await machine()
  assert.equal(await on.ask('on'), 0)
  const text = await readFile(on.unit, 'utf8')
  on.state.fails = 'show harnessdesk-host'
  for (const command of ['off', 'status', 'on']) {
    assert.equal(await on.ask(command), 1, command)
    assert.match(on.state.said, /could not be asked/)
    assert.deepEqual([on.state.enabled, await readFile(on.unit, 'utf8')], [true, text], command)
  }
  on.state.fails = undefined
  for (const before of [text, null]) {
    if (before === null) await rm(on.unit)
    else await writeFile(on.unit, before.replace('TimeoutStopSec=30', 'TimeoutStopSec=20'))
    const was = before === null ? null : await readFile(on.unit, 'utf8')
    const later = { ...on.given, run: async (command: string, args: readonly string[]) => {
      if (args.includes('daemon-reload')) on.state.fails = 'show harnessdesk-host'
      return on.given.run(command, args)
    } }
    on.state.said = ''
    on.state.enabled = false
    assert.equal(await serviceCommand(['on'], later), 1)
    assert.match(on.state.said, /could not be asked/)
    assert.deepEqual([on.state.enabled, await readFile(on.unit, 'utf8').catch(() => null)], [false, was])
    assert.match(on.state.said, before === null ? /No unit was left/ : /Its unit is as it was/)
    assert.doesNotMatch(on.state.said, /Nothing was changed/)
    on.state.fails = undefined
  }
  // Refused before lingering is asked for, which would stay on.
  const fresh = await machine({ fails: 'show harnessdesk-host' })
  assert.equal(await fresh.ask('on'), 1)
  assert.deepEqual([fresh.state.lingers, await exists(fresh.unit)], [false, false])
  // A machine without systemd has nothing to ask, and nothing on.
  const none = await machine({ run: async command => ({ code: null, out: '', err: `${command} is not installed` }) })
  assert.equal(await none.ask('off'), 0)
  assert.equal(await none.ask('status'), 3)
})

test('a unit that could not be turned on is taken away again, with the link systemd had made', async () => {
  const { ask, unit, state } = await machine({ fails: 'enable' })
  assert.equal(await ask('on'), 1)
  assert.equal(await exists(unit), false)
  assert.equal(state.wants, false)
  assert.match(state.said, /Failed to enable/)
  // What did change is said.
  assert.match(state.said, /loginctl disable-linger/)
  assert.doesNotMatch(state.said, /Nothing was changed/)
})

test('a unit that could be neither turned on nor off stays, so that service off can still undo it', async () => {
  const { ask, unit, state, given } = await machine({ fails: 'enable' })
  const run = given.run
  let broken = true
  const io = { ...given, run: async (command: string, args: readonly string[]) =>
    broken && args[1] === 'disable' ? { code: 1, out: '', err: 'Failed to disable' } : run(command, args) }
  assert.equal(await serviceCommand(['on'], io), 1)
  assert.match(state.said, /Failed to enable[^]*Failed to disable[^]*service off/)
  assert.equal(await exists(unit), true)
  broken = false
  assert.equal(await ask('off'), 0)
  assert.equal(state.wants, false)
  assert.equal(await exists(unit), false)
})

test('a unit that worked is still there when turning it on again fails', async () => {
  for (const fails of ['daemon-reload', 'enable']) {
    const { ask, unit, state } = await machine()
    await ask('on')
    const older = (await readFile(unit, 'utf8')).replace('TimeoutStopSec=30', 'TimeoutStopSec=20')
    await writeFile(unit, older)
    state.fails = fails
    assert.equal(await ask('on'), 1)
    assert.equal(await readFile(unit, 'utf8'), older)
    assert.equal(state.enabled, true)
    assert.match(state.said, /as it was/)
  }
})

test('a link where the unit goes, and a file that is not this run\'s, are left alone', async () => {
  const { ask, state, unit } = await machine()
  await mkdir(dirname(unit), { recursive: true })
  await symlink('/nowhere/harnessdesk-host.service', unit)
  assert.equal(await ask('on'), 1)
  assert.match(state.said, /did not write/)
  assert.equal(await readlink(unit), '/nowhere/harnessdesk-host.service')
  await rm(unit)
  const pending = `${unit}.${process.pid}.tmp`
  await writeFile(pending, 'theirs')
  await assert.rejects(ask('on'), { code: 'EEXIST' })
  // The account was changed before this failed, and the person knows.
  assert.match(state.said, /loginctl disable-linger/)
  assert.equal(await readFile(pending, 'utf8'), 'theirs')
})

test('a unit somebody else wrote is never replaced or removed', async () => {
  const { ask, state, unit } = await machine()
  await mkdir(dirname(unit), { recursive: true })
  await writeFile(unit, '[Service]\nExecStart=/usr/bin/true\n')
  for (const command of ['on', 'off']) {
    assert.equal(await ask(command), 1)
    assert.match(state.said, /did not write/)
    assert.equal(await readFile(unit, 'utf8'), '[Service]\nExecStart=/usr/bin/true\n')
  }
  assert.equal(await ask('status'), 1)
})

test('service on again repairs its own unit, and refuses one for another data directory', async () => {
  const { ask, state, unit, given } = await machine()
  await ask('on')
  const first = await readFile(unit, 'utf8')
  await writeFile(unit, first.replace('RemainAfterExit=yes', 'RemainAfterExit=no'))
  assert.equal(await ask('on'), 0)
  assert.equal(await readFile(unit, 'utf8'), first)
  assert.deepEqual(await readdir(dirname(unit)), [UNIT])
  const other = { ...given, home: `${given.home}-two`, write: (text: string) => { state.said += text } }
  state.said = ''
  assert.equal(await serviceCommand(['on'], other), 1)
  assert.match(state.said, /another data directory/)
  assert.equal(await readFile(unit, 'utf8'), first)
})

test('service off removes the unit, stops nothing, and leaves lingering as it is', async () => {
  const { ask, state, unit } = await machine()
  await ask('on')
  assert.equal(await ask('off'), 0)
  assert.equal(await exists(unit), false)
  assert.equal(state.enabled, false)
  assert.equal(state.lingers, true)
  assert.ok(!state.calls.some(call => /--now|--user stop|disable-linger/.test(call)), state.calls.join('\n'))
  assert.match(state.said, /keeps running/)
  assert.equal(await ask('off'), 0)
  assert.match(state.said, /was not on/)
})

test('service status tells on from off, and says what is missing when it is half on', async () => {
  const { ask, state, launcher, given } = await machine()
  assert.equal(await ask('status'), 3)
  assert.match(state.said, /does not start by itself/)
  await ask('on')
  assert.equal(await ask('status'), 0)
  assert.match(state.said, /starts by itself/)
  state.lingers = false
  assert.equal(await ask('status'), 1)
  assert.match(state.said, /would wait until you sign in/)
  assert.match(state.said, /loginctl enable-linger jane/)
  state.signedIn = false
  assert.equal(await ask('status'), 1)
  assert.match(state.said, /did not say.*not logged in or lingering.*loginctl enable-linger jane/)
  state.lingers = true
  state.enabled = false
  assert.equal(await ask('status'), 1)
  assert.match(state.said, /service on/)
  state.enabled = true
  // An answer that did not come is not an answer of no.
  state.fails = 'is-enabled'
  assert.equal(await ask('status'), 1)
  assert.match(state.said, /Failed to is-enabled/)
  state.fails = undefined
  for (const [tool, out] of [['systemctl', 'enabled\n'], ['loginctl', 'yes\n']]) {
    const half = { ...given, run: async (command: string, args: readonly string[]) => command === tool ? { code: 1, out: out!, err: 'cut off' } : given.run(command, args) }
    state.said = ''
    assert.equal(await serviceCommand(['status'], half), 1)
    assert.match(state.said, /cut off/)
  }
  await chmod(launcher, 0o644)
  assert.equal(await ask('status'), 1)
  assert.match(state.said, /cannot be run/)
  await rename(launcher, `${launcher}.gone`)
  assert.equal(await ask('status'), 1)
  assert.match(state.said, /cannot be run/)
})

test('a path a unit file would read as something else is refused before anything is written', async () => {
  for (const odd of ['%h', '$HOME', 'a"b', 'a\\b', 'a\nExecStart=/bin/sh', 'a\u202eb']) {
    const { ask, state, unit, given } = await machine()
    const io = { ...given, home: `/home/jane/${odd}` }
    state.said = ''
    assert.equal(await serviceCommand(['on'], io), 1, JSON.stringify(odd))
    assert.match(state.said, /cannot hold/)
    assert.equal(await exists(unit), false)
    assert.equal(state.lingers, false)
    assert.equal(await ask('status'), 3)
  }
  const spaced = await machine()
  assert.equal(await serviceCommand(['on'], { ...spaced.given, home: '/srv/bücher/my desk' }), 0)
  assert.match(await readFile(spaced.unit, 'utf8'), /^Environment="HARNESSDESK_HOME=\/srv\/bücher\/my desk"$/m)
})

test('a tool this machine does not have is said to be missing, in words', async () => {
  const io = await serviceIo('/nowhere/packages/server/dist/src', '/srv/desk')
  assert.deepEqual(await io.run('hd-no-such-tool', []), { code: null, out: '', err: 'hd-no-such-tool is not installed' })
  assert.deepEqual(await io.run(process.execPath, ['-e', 'console.log(1); console.error(2); process.exit(4)']), { code: 4, out: '1\n', err: '2\n' })
})

test('only Linux, an installed host and the three words are accepted', async () => {
  const mac = await machine({ platform: 'darwin' })
  assert.equal(await mac.ask('on'), 1)
  assert.match(mac.state.said, /Linux/)
  assert.deepEqual(mac.state.calls, [])
  const checkout = await machine({ launcher: null })
  assert.equal(await checkout.ask('on'), 1)
  assert.match(checkout.state.said, /install\.sh/)
  const { ask } = await machine()
  for (const args of [[], ['start'], ['on', 'now']]) await assert.rejects(ask(...args), /Usage: harnessdesk-host/)
})

test('only the installed launcher counts, because a unit that names an archive would not follow a newer one', async () => {
  // The real path: a Mac's temporary folder is itself behind a link.
  const root = await realpath(tempDir('hd-service-launcher-'))
  const archive = join(root, 'share/harnessdesk-host')
  const here = join(archive, 'packages/server/dist/src')
  const own = join(archive, 'bin/harnessdesk-host')
  await mkdir(here, { recursive: true })
  assert.equal(await installedLauncher(here, root), null)
  await mkdir(dirname(own), { recursive: true })
  await writeFile(own, '#!/bin/sh\n')
  assert.equal(await installedLauncher(here, root), null)
  const link = join(root, '.local/bin/harnessdesk-host')
  await mkdir(dirname(link), { recursive: true })
  await symlink(join(root, 'elsewhere'), link)
  assert.equal(await installedLauncher(here, root), null)
  await rm(link)
  await symlink(own, link)
  assert.equal(await installedLauncher(here, root), link)
})
