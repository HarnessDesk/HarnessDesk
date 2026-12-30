import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { GIVE_UP_AFTER_MS, attachAppUpdates, feedOverride, updatesAllowed } from './app-updates.mjs'
import { attachQuitConfirmation, quitPrompt } from './quit-confirm.mjs'

/**
 * The updater's decisions, exercised against a fake electron-updater. What is
 * pinned here is the behaviour the shell promises: background checks that
 * never interrupt, dialogs only for checks the person asked for, one menu
 * item whose words follow the phase, and never an older version.
 */

/** An electron-updater-shaped fake: the same events, recorded calls. */
const fakeUpdater = () => {
  const updater = new EventEmitter()
  updater.calls = { checks: 0, installs: 0, feeds: [] }
  updater.checkForUpdates = () => {
    updater.calls.checks += 1
    return Promise.resolve(null)
  }
  updater.quitAndInstall = () => {
    updater.calls.installs += 1
  }
  updater.setFeedURL = (options) => {
    updater.calls.feeds.push(options)
  }
  return updater
}

/** Attach with recording callbacks; dialogs answer with `answer`. */
const rig = ({ env = {}, packaged = true, answer = 0 } = {}) => {
  const updater = fakeUpdater()
  const menus = []
  const dialogs = []
  const flow = attachAppUpdates({
    updater,
    env,
    packaged,
    version: '0.1.0',
    onMenu: (item) => menus.push(item),
    showDialog: (request) => {
      dialogs.push(request)
      return Promise.resolve(answer)
    },
  })
  return { updater, menus, dialogs, flow }
}

test('checks are for packaged apps, the kill switch wins, a feed opens the dev door', () => {
  assert.equal(updatesAllowed({ packaged: true, env: {} }), true)
  assert.equal(updatesAllowed({ packaged: false, env: {} }), false)
  assert.equal(updatesAllowed({ packaged: true, env: { HARNESSDESK_NO_UPDATE_CHECK: '1' } }), false)
  assert.equal(
    updatesAllowed({ packaged: false, env: { HARNESSDESK_UPDATE_FEED: 'http://127.0.0.1:9000' } }),
    true,
  )
  assert.equal(feedOverride({ HARNESSDESK_UPDATE_FEED: '  ' }), null)
  assert.equal(feedOverride({ HARNESSDESK_UPDATE_FEED: ' http://x ' }), 'http://x')
})

test('a packaged app checks only where a release publishes its feed; a named feed still opens the door', () => {
  assert.equal(updatesAllowed({ packaged: true, env: {}, platform: 'darwin' }), true)
  assert.equal(updatesAllowed({ packaged: true, env: {}, platform: 'win32' }), false, 'no release carries a Windows latest.yml')
  assert.equal(updatesAllowed({ packaged: true, env: { HARNESSDESK_UPDATE_FEED: 'http://127.0.0.1:9000' }, platform: 'win32' }), true)
  assert.equal(updatesAllowed({ packaged: true, env: { HARNESSDESK_UPDATE_FEED: 'http://127.0.0.1:9000', HARNESSDESK_NO_UPDATE_CHECK: '1' }, platform: 'win32' }), false)
  const menus = []
  const flow = attachAppUpdates({ updater: { on: () => assert.fail('no listener on a platform without a feed') }, env: {}, packaged: true, platform: 'win32',
    version: '1.0.0', onMenu: item => menus.push(item), showDialog: async () => 0 })
  assert.deepEqual(menus, [null], 'the menu item is absent, not disabled')
  assert.equal(flow.menu(), null)
})

test('disallowed means no menu item and never a network call', () => {
  const { updater, menus, flow } = rig({ packaged: false })
  assert.deepEqual(menus, [null])
  flow.check(true)
  assert.equal(updater.calls.checks, 0)
  flow.dispose()
})

test('the one menu item follows the phase from check to restart', () => {
  const { updater, flow } = rig()
  assert.equal(flow.menu().label, 'Check for Updates…')
  assert.equal(flow.menu().enabled, true)

  flow.check(false)
  updater.emit('checking-for-update')
  assert.equal(flow.menu().label, 'Checking for Updates…')
  assert.equal(flow.menu().enabled, false)

  updater.emit('update-available', { version: '0.2.0' })
  assert.equal(flow.menu().label, 'Downloading Update…')
  assert.equal(flow.menu().enabled, false)

  updater.emit('update-downloaded', { version: '0.2.0' })
  assert.equal(flow.menu().label, 'Restart to Update (0.2.0)')
  assert.equal(flow.menu().enabled, true)

  // The ready item installs rather than re-checking.
  flow.menu().click()
  assert.equal(updater.calls.installs, 1)
  flow.dispose()
})

test('an install is reported as under way from the click until it fails, so a quit over it is never asked about', async () => {
  const { updater, flow } = rig()
  updater.emit('update-downloaded', { version: '0.2.0' })
  assert.equal(flow.installing(), false)
  flow.menu().click()
  assert.equal(flow.installing(), true)
  updater.emit('error', new Error('no space left'))
  assert.equal(flow.installing(), false)
  flow.dispose()
})

test('a background check stays out of the way, ready or not', () => {
  const { updater, dialogs, flow } = rig()
  flow.check(false)
  updater.emit('checking-for-update')
  updater.emit('update-not-available')
  updater.emit('checking-for-update')
  updater.emit('update-available', { version: '0.2.0' })
  updater.emit('update-downloaded', { version: '0.2.0' })
  assert.deepEqual(dialogs, [])
  flow.dispose()
})

test('an asked-for check answers: up to date, restart offer, or the error', async () => {
  const { updater, dialogs, flow } = rig({ answer: 0 })

  flow.check(true)
  updater.emit('checking-for-update')
  updater.emit('update-not-available')
  assert.equal(dialogs.length, 1)
  assert.match(dialogs[0].detail, /0\.1\.0/)

  flow.check(true)
  updater.emit('checking-for-update')
  updater.emit('update-available', { version: '0.2.0' })
  updater.emit('update-downloaded', { version: '0.2.0' })
  assert.equal(dialogs.length, 2)
  assert.deepEqual(dialogs[1].buttons, ['Restart Now', 'Later'])
  // `answer: 0` chose Restart Now; the install call follows the promise.
  await Promise.resolve()
  assert.equal(updater.calls.installs, 1)

  flow.dispose()
})

test('errors end quietly in the background and out loud when asked', () => {
  const background = rig()
  background.flow.check(false)
  background.updater.emit('checking-for-update')
  background.updater.emit('error', new Error('feed unreachable'))
  assert.deepEqual(background.dialogs, [])
  assert.equal(background.flow.menu().label, 'Check for Updates…')
  background.flow.dispose()

  const asked = rig()
  asked.flow.check(true)
  asked.updater.emit('checking-for-update')
  asked.updater.emit('error', new Error('feed unreachable'))
  assert.equal(asked.dialogs.length, 1)
  assert.match(asked.dialogs[0].detail, /feed unreachable/)
  asked.flow.dispose()
})

test('an error after download keeps the downloaded update', () => {
  const { updater, flow } = rig()
  flow.check(false)
  updater.emit('checking-for-update')
  updater.emit('update-available', { version: '0.2.0' })
  updater.emit('update-downloaded', { version: '0.2.0' })
  updater.emit('error', new Error('a later background check failed'))
  assert.equal(flow.menu().label, 'Restart to Update (0.2.0)')
  flow.dispose()
})

test('an update only goes forward, installs on quit, feed overridable', () => {
  const { updater, flow } = rig({
    env: { HARNESSDESK_UPDATE_FEED: 'http://127.0.0.1:9000/feed' },
    packaged: false,
  })
  assert.equal(updater.allowDowngrade, false)
  assert.equal(updater.autoInstallOnAppQuit, true)
  assert.equal(updater.autoDownload, true)
  assert.equal(updater.forceDevUpdateConfig, true)
  assert.deepEqual(updater.calls.feeds, [
    { provider: 'generic', url: 'http://127.0.0.1:9000/feed' },
  ])
  flow.dispose()
})

/** An updater on a line that can change, with a release list to read. */
const lineRig = (first, versions, current = '0.8.0-beta.1', hold) => {
  const updater = fakeUpdater(), dialogs = [], menus = []
  let line = first
  const flow = attachAppUpdates({ updater, env: {}, packaged: true, version: current, line: () => line,
    onMenu: (item) => menus.push(item?.label), showDialog: async (request) => { dialogs.push(request.message); return 1 },
    fetch: async (url) => url.endsWith('.atom')
      ? (await hold, { ok: versions !== null, status: 500, text: async () => (versions ?? []).map((version) => `/releases/tag/v${version}"`).join('\n') })
      : { ok: true } })
  const settle = async () => { for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setImmediate(resolve)) }
  return { updater, dialogs, menus, flow, settle, follow: (next) => { line = next } }
}

test('the beta line takes the highest version, and going back to finished releases points the updater home', async () => {
  const rig = lineRig('beta', ['0.7.4', '0.8.0-beta.2'])
  assert.equal(rig.updater.allowPrerelease, false)
  rig.flow.check(true)
  rig.flow.check(true)
  assert.equal(rig.menus.at(-1), 'Checking for Updates…')
  await rig.settle()
  assert.deepEqual(rig.updater.calls.feeds, [{ provider: 'generic', url: 'https://github.com/HarnessDesk/HarnessDesk/releases/download/v0.8.0-beta.2', useMultipleRangeRequest: false }])
  assert.equal(rig.updater.calls.checks, 1, 'a second check waits for the one reading the list')
  rig.updater.emit('update-not-available')
  rig.follow('stable')
  rig.flow.check(false)
  assert.deepEqual(rig.updater.calls.feeds.at(-1), { provider: 'github', owner: 'HarnessDesk', repo: 'HarnessDesk' })
  assert.equal(rig.updater.calls.checks, 2)
  rig.flow.dispose()
})

test('leaving the beta while its list is read asks the finished line instead', async () => {
  let release
  const rig = lineRig('beta', ['0.8.0-beta.2'], '0.8.0-beta.1', new Promise((resolve) => { release = resolve }))
  rig.flow.check(true)
  rig.follow('stable')
  rig.flow.follow()
  release()
  await rig.settle()
  assert.deepEqual(rig.updater.calls.feeds, [], 'the beta that was found is dropped')
  assert.equal(rig.updater.calls.checks, 1)
  rig.updater.emit('update-not-available')
  await rig.settle()
  assert.deepEqual(rig.dialogs, ['You’re up to date'], 'the person who asked is still answered')
  rig.flow.dispose()
})

test('joining the beta during a check asks its list as soon as that check ends', async () => {
  const rig = lineRig('stable', ['0.8.0-beta.2'])
  rig.flow.check(false)
  rig.updater.emit('checking-for-update')
  rig.follow('beta')
  rig.flow.follow()
  assert.deepEqual(rig.updater.calls.feeds, [])
  rig.updater.emit('update-not-available')
  await rig.settle()
  assert.equal(rig.updater.calls.feeds.length, 1)
  assert.equal(rig.updater.calls.checks, 2)
  rig.flow.dispose()
})

test('changing lines during a check asks again only once the updater has let go of it', async () => {
  const rig = lineRig('beta', [])
  rig.follow('stable')
  let running = null, asked = 0
  // As electron-updater does: one check at a time, whose promise is cleared after its events.
  rig.updater.checkForUpdates = () => {
    if (running) return running
    asked += 1
    running = Promise.resolve().then(() => { rig.updater.emit('checking-for-update'); if (asked === 1) rig.flow.follow(); rig.updater.emit('update-not-available') })
      .finally(() => { running = null })
    return running
  }
  rig.flow.check(true)
  await rig.settle()
  assert.equal(asked, 2)
  assert.deepEqual(rig.dialogs, ['You’re up to date'], 'the person who asked is answered once')
  rig.flow.dispose()
})

test('leaving the beta stops its download, and one already down is named', async () => {
  const rig = lineRig('beta', ['0.8.0-beta.2'])
  let fail, cancels = 0
  rig.updater.checkForUpdates = () => {
    rig.updater.calls.checks += 1
    return Promise.resolve(rig.updater.calls.checks > 1 ? null : { cancellationToken: { cancel: () => { cancels += 1; fail(new Error('cancelled')) } },
      downloadPromise: new Promise((_resolve, reject) => { fail = reject }) })
  }
  rig.flow.check(false)
  await rig.settle()
  rig.updater.emit('update-available', { version: '0.8.0-beta.2' })
  rig.flow.follow()
  assert.equal(cancels, 0, 'still on the beta line')
  rig.follow('stable')
  rig.flow.follow()
  await rig.settle()
  assert.equal(cancels, 1)
  assert.ok(rig.updater.listenerCount('download-progress') > 0, 'without a listener a partial download never looks for the cancel')
  assert.equal(rig.updater.calls.checks, 2, 'the finished line is asked once the download has let go')
  assert.equal(rig.flow.ready(), null)
  rig.updater.emit('update-downloaded', { version: '0.8.0' })
  assert.equal(rig.flow.ready(), '0.8.0')
  rig.flow.dispose()
})

test('a beta served as the latest release is refused on the finished line', () => {
  const rig = lineRig('stable', [])
  assert.equal(rig.updater.isUpdateSupported({ version: '0.8.0-beta.1' }), false)
  assert.equal(rig.updater.isUpdateSupported({ version: '0.8.0' }), true)
  rig.follow('beta')
  assert.equal(rig.updater.isUpdateSupported({ version: '0.8.0-beta.1' }), true)
  rig.flow.dispose()
  // electron-updater's own test, such as the lowest system version, still counts.
  const updater = fakeUpdater()
  updater.isUpdateSupported = () => false
  const flow = attachAppUpdates({ updater, env: {}, packaged: true, version: '0.8.0', onMenu: () => {}, showDialog: async () => 0 })
  assert.equal(updater.isUpdateSupported({ version: '0.8.1' }), false)
  flow.dispose()
})

test('the beta line says when it is up to date or could not look, and can look again', async () => {
  const current = lineRig('beta', ['0.7.4'])
  assert.equal(current.flow.checkedAt(), null)
  current.flow.check(true)
  await current.settle()
  assert.deepEqual(current.dialogs, ['You’re up to date'])
  assert.equal(current.updater.calls.checks, 0)
  assert.ok(current.flow.checkedAt() > 0)
  current.flow.dispose()
  const down = lineRig('beta', null)
  down.flow.check(true)
  await down.settle()
  assert.deepEqual(down.dialogs, ['The update check failed'])
  assert.equal(down.menus.at(-1), 'Check for Updates…')
  down.flow.dispose()
})

/** A release list that can be read or not, with the line changing under one app, as Settings changes it. */
const listRig = (first = 'stable') => {
  const updater = fakeUpdater(), dialogs = []
  const state = { line: first, status: 200 }
  const flow = attachAppUpdates({ updater, env: {}, packaged: true, version: '0.8.0', line: () => state.line,
    onMenu: () => {}, showDialog: async (request) => { dialogs.push(request.message); return 0 },
    fetch: async () => ({ ok: state.status === 200, status: state.status, text: async () => '' }) })
  const settle = async () => { for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setImmediate(resolve)) }
  const change = (next) => { state.line = next; flow.follow() }
  /** What Settings is told: when this line last found nothing newer, and whether the last check could not be made. */
  const told = () => ({ checkedAt: flow.checkedAt(), couldNotCheck: flow.couldNotCheck?.() })
  return { updater, dialogs, flow, state, settle, change, told }
}

test('a change of line drops the old line’s time, and a check that could not be made is told', async () => {
  const rig = listRig()
  // Stable works.
  rig.flow.check(false)
  rig.updater.emit('checking-for-update')
  rig.updater.emit('update-not-available')
  assert.ok(rig.told().checkedAt > 0)
  assert.equal(rig.told().couldNotCheck, false)
  // Beta fails.
  rig.state.status = 503
  rig.change('beta')
  assert.equal(rig.told().checkedAt, null, 'Stable’s time is not Beta’s')
  await rig.settle()
  assert.deepEqual(rig.told(), { checkedAt: null, couldNotCheck: true })
  assert.deepEqual(rig.dialogs, [], 'nobody asked for this check, so no dialog')
  // Beta works.
  rig.state.status = 200
  rig.flow.check(false)
  assert.equal(rig.told().couldNotCheck, false, 'a new check is under way')
  await rig.settle()
  const good = rig.told().checkedAt
  assert.ok(good > 0)
  assert.equal(rig.told().couldNotCheck, false)
  // The same line fails: its last good time stands.
  rig.state.status = 503
  rig.flow.check(false)
  await rig.settle()
  assert.deepEqual(rig.told(), { checkedAt: good, couldNotCheck: true })
  rig.flow.follow()
  assert.equal(rig.told().checkedAt, good, 'the line did not change')
  rig.flow.dispose()
})

test('a check still under way when the line changes answers for neither time nor failure on the new one', async () => {
  for (const answer of ['update-not-available', 'error']) {
    const rig = listRig()
    rig.flow.check(false)
    rig.updater.emit('checking-for-update')
    rig.state.status = 503
    rig.change('beta')
    rig.updater.emit(answer, new Error('synthetic'))
    assert.deepEqual(rig.told(), { checkedAt: null, couldNotCheck: false }, `${answer}: that was Stable’s answer`)
    await rig.settle()
    assert.deepEqual(rig.told(), { checkedAt: null, couldNotCheck: true }, `${answer}: Beta could not be read`)
    rig.flow.dispose()
  }
})

test('a download that fails is not told as a check that could not be made', () => {
  const rig = listRig()
  rig.flow.check(false)
  rig.updater.emit('checking-for-update')
  rig.updater.emit('update-available', { version: '0.9.0' })
  // macOS's own updater can say one failed download twice.
  rig.updater.emit('error', new Error('synthetic download'))
  rig.updater.emit('error', new Error('synthetic download'))
  assert.deepEqual(rig.told(), { checkedAt: null, couldNotCheck: false })
  rig.flow.dispose()
})

test('a beta is published under the feed name every install reads', () => {
  // electron-builder would write beta-mac.yml for a beta: the staple step repairs and the recipe uploads latest-mac.yml,
  // which electron-updater falls back to.
  const { build } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(build.detectUpdateChannel, false)
})

test('no double-check while one is running', () => {
  const { updater, flow } = rig()
  flow.check(false)
  updater.emit('checking-for-update')
  flow.check(true)
  assert.equal(updater.calls.checks, 1)
  flow.dispose()
})

test('a check once the update is downloaded keeps it, and an asked-for one offers the restart', async () => {
  // #48: the four-hourly check ran with an update ready, and the menu went back to Check for Updates.
  const { updater, dialogs, flow } = rig({ answer: 1 })
  flow.check(false)
  updater.emit('checking-for-update')
  updater.emit('update-available', { version: '0.2.0' })
  updater.emit('update-downloaded', { version: '0.2.0' })
  const checks = updater.calls.checks
  flow.check(false)
  assert.equal(updater.calls.checks, checks, 'the background check did not run')
  assert.equal(flow.menu().label, 'Restart to Update (0.2.0)')
  flow.check(true)
  assert.equal(updater.calls.checks, checks, 'nor the asked-for one')
  assert.equal(dialogs.at(-1)?.message, 'HarnessDesk 0.2.0 is ready')
  await Promise.resolve()
  assert.equal(updater.calls.installs, 0, 'Later leaves it for the next quit')
  flow.dispose()
})

test('the restart offer answers Escape with Later, and Restart Now from it installs', async () => {
  // Round 1 of #165: with no cancel button named, Electron answers 0 for Escape, and 0 was Restart Now.
  const later = rig({ answer: 1 })
  later.updater.emit('update-downloaded', { version: '0.2.0' })
  later.flow.check(true)
  const offer = later.dialogs.at(-1)
  assert.equal(offer?.buttons[offer.cancelId], 'Later')
  later.flow.dispose()

  const now = rig({ answer: 0 })
  now.updater.emit('update-downloaded', { version: '0.2.0' })
  now.flow.check(true)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(now.updater.calls.installs, 1)
  now.flow.dispose()
})

test('a dialog that fails is logged, not left to crash the shell', async () => {
  // Round 1 of #165: the shell reads an unhandled rejection as a crash and relaunches.
  const updater = fakeUpdater()
  const logged = []
  const unhandled = []
  const onUnhandled = (reason) => unhandled.push(reason)
  process.on('unhandledRejection', onUnhandled)
  try {
    const flow = attachAppUpdates({
      updater,
      env: {},
      packaged: true,
      version: '0.1.0',
      onMenu: () => {},
      showDialog: () => Promise.reject(new Error('the window closed')),
      log: (message) => logged.push(message),
    })
    updater.emit('update-downloaded', { version: '0.2.0' })
    flow.check(true)
    await new Promise((resolve) => setImmediate(resolve))
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual(unhandled, [])
    assert.ok(logged.includes('app update dialog failed'))
    assert.equal(updater.calls.installs, 0)
    flow.dispose()
  } finally {
    process.off('unhandledRejection', onUnhandled)
  }
})

test('an answer that throws is logged, not left to crash the shell (#175)', async () => {
  // The dialog answered Restart Now, and quitAndInstall threw.
  const updater = fakeUpdater()
  updater.quitAndInstall = () => {
    throw new Error('the installer is gone')
  }
  const logged = []
  const unhandled = []
  const onUnhandled = (reason) => unhandled.push(reason)
  process.on('unhandledRejection', onUnhandled)
  try {
    const flow = attachAppUpdates({
      updater,
      env: {},
      packaged: true,
      version: '0.1.0',
      onMenu: () => {},
      showDialog: () => Promise.resolve(0),
      log: (message) => logged.push(message),
    })
    updater.emit('update-downloaded', { version: '0.2.0' })
    flow.check(true)
    await new Promise((resolve) => setImmediate(resolve))
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual(unhandled, [])
    assert.ok(logged.includes('app update install failed'), 'logged as the install, not the dialog')
    flow.dispose()
  } finally {
    process.off('unhandledRejection', onUnhandled)
  }
})

test('Restart to Update from the menu that fails is logged and said, not left to crash the shell (review of #221, round 1)', () => {
  // The menu is the usual way to install, and its click called quitAndInstall with nothing around it.
  const updater = fakeUpdater()
  updater.quitAndInstall = () => {
    throw new Error('the bundle is gone')
  }
  const logged = []
  const dialogs = []
  const flow = attachAppUpdates({
    updater,
    env: {},
    packaged: true,
    version: '0.1.0',
    onMenu: () => {},
    showDialog: (request) => {
      dialogs.push(request)
      return Promise.resolve(0)
    },
    log: (message) => logged.push(message),
  })
  updater.emit('update-downloaded', { version: '0.2.0' })
  assert.equal(flow.menu().label, 'Restart to Update (0.2.0)')
  assert.doesNotThrow(() => flow.menu().click())
  assert.ok(logged.includes('app update install failed'))
  assert.equal(dialogs.at(-1)?.type, 'error')
  flow.dispose()
})

test('an install that fails the way electron-updater fails is said, from the menu and from the offer (review of #221, round 2)', async () => {
  // BaseUpdater.install catches its installer's throw and emits `error`; MacUpdater forwards the native
  // updater's. Nothing throws, and no route to an install leaves `interactive` set.
  for (const route of ['menu', 'offer']) {
    const updater = fakeUpdater()
    updater.quitAndInstall = () => {
      updater.calls.installs += 1
      updater.emit('error', new Error("No update filepath provided, can't quit and install"))
    }
    const logged = []
    const dialogs = []
    const flow = attachAppUpdates({
      updater,
      env: {},
      packaged: true,
      version: '0.1.0',
      onMenu: () => {},
      showDialog: (request) => {
        dialogs.push(request)
        return Promise.resolve(0)
      },
      log: (message) => logged.push(message),
    })
    if (route === 'menu') {
      updater.emit('update-downloaded', { version: '0.2.0' })
      // The control: an error nobody asked about stays out of the way, downloaded or not.
      updater.emit('error', new Error('a later background check failed'))
      assert.deepEqual(dialogs, [], route)
      flow.menu().click()
    } else {
      flow.check(true)
      updater.emit('checking-for-update')
      updater.emit('update-available', { version: '0.2.0' })
      updater.emit('update-downloaded', { version: '0.2.0' })
      // The offer answers Restart Now a tick later.
      await new Promise((resolve) => setImmediate(resolve))
    }
    assert.equal(updater.calls.installs, 1, route)
    assert.equal(dialogs.at(-1)?.type, 'error', route)
    assert.match(dialogs.at(-1)?.detail ?? '', /No update filepath/, route)
    assert.equal(logged.filter((line) => line === 'app update install failed').length, 1, route)
    assert.equal(flow.menu().label, 'Restart to Update (0.2.0)', `${route}: the update is still there`)
    flow.dispose()
  }
})


const bridgeRig = async () => {
  const { attachAppUpdateBridge } = await import('./app-updates.mjs')
  const lines = []
  assert.equal(typeof attachAppUpdateBridge, 'function')
  const handlers = new Map(), actions = new Map(), sent = []
  let item = null
  let window = { isDestroyed: () => false, webContents: { send: (...args) => sent.push(args) } }
  const bridge = attachAppUpdateBridge({
    ipcMain: { handle: (name, run) => handlers.set(name, run), on: (name, run) => actions.set(name, run) },
    currentWindow: () => window, currentMenu: () => item, setLine: async line => { lines.push(line) },
  })
  return { bridge, sent, lines, setLine: (sender, line) => handlers.get('harnessdesk:app-update-line')({ sender }, line), read: sender => handlers.get('harnessdesk:app-update-read')({ sender }),
    action: sender => actions.get('harnessdesk:app-update-action')({ sender }),
    window: () => window, setWindow: value => { window = value }, setMenu: value => { item = value } }
}
test('the registered update bridge reads only current window facts and preserves current action guards', async () => {
  const rig = await bridgeRig(), sender = rig.window().webContents
  assert.equal(rig.read(sender), null)
  assert.throws(() => rig.read({}), /Only the app window/)
  let clicks = 0
  rig.setMenu({ label: 'Checking for Updates…', enabled: false, click: () => { clicks += 1 }, action: 'none' })
  rig.action(sender); assert.equal(clicks, 0)
  rig.setMenu({ label: 'Restart to Update (1.0.0)', enabled: true, click: () => { clicks += 1 }, action: 'install' })
  assert.deepEqual(rig.read(sender), { label: 'Restart to Update (1.0.0)', enabled: true })
  rig.action({}); assert.equal(clicks, 0)
  rig.action(sender); assert.equal(clicks, 1)
  const replacement = { isDestroyed: () => false, webContents: { send: () => {} } }
  rig.setWindow(replacement)
  assert.throws(() => rig.read(sender), /Only the app window/)
  rig.action(sender); assert.equal(clicks, 1)
  rig.action(replacement.webContents); assert.equal(clicks, 2)
})
test('the registered update bridge skips absent/destroyed windows and publishes null without inventing a fact', async () => {
  const rig = await bridgeRig()
  rig.bridge.publish()
  assert.deepEqual(rig.sent, [['harnessdesk:app-update', null]])
  rig.setMenu({ label: 'Downloading Update…', enabled: false, click: () => {}, action: 'none' })
  rig.bridge.publish()
  assert.deepEqual(rig.sent[1], ['harnessdesk:app-update', { label: 'Downloading Update…', enabled: false }])
  rig.setWindow({ isDestroyed: () => true, webContents: { send: () => assert.fail('destroyed window push') } })
  rig.bridge.publish()
  assert.throws(() => rig.read(rig.window().webContents), /Only the app window/)
  rig.setWindow(null); rig.bridge.publish()
  assert.throws(() => rig.read(undefined), /Only the app window/)
})

test('only the app window chooses which updates to get, and hears the facts after', async () => {
  const rig = await bridgeRig(), sender = rig.window().webContents
  rig.setMenu({ label: 'Check for Updates…', enabled: true, click: () => {}, action: 'check' })
  await assert.rejects(rig.setLine({}, 'beta'), /Only the app window/)
  assert.deepEqual(await rig.setLine(sender, 'beta'), { label: 'Check for Updates…', enabled: true })
  assert.deepEqual(rig.lines, ['beta'])
  assert.equal(rig.sent.length, 1)
})

test('the registered update action invokes the existing updater check and ready restart policy', async () => {
  const bridge = await bridgeRig(), { updater, flow } = rig()
  try {
    const sender = bridge.window().webContents
    bridge.setMenu(flow.menu()); bridge.action(sender)
    assert.equal(updater.calls.checks, 1)
    updater.emit('checking-for-update')
    bridge.setMenu(flow.menu()); bridge.action(sender)
    assert.equal(updater.calls.checks, 1)
    updater.emit('update-available', { version: '1.0.0' })
    bridge.setMenu(flow.menu()); bridge.action(sender)
    assert.equal(updater.calls.checks, 1)
    updater.emit('update-downloaded', { version: '1.0.0' })
    bridge.setMenu(flow.menu()); bridge.action(sender)
    assert.equal(updater.calls.installs, 1)
  } finally { flow.dispose() }
})

test('an install failure returns the repair surface after its error is answered', async () => {
  const updater = fakeUpdater()
  let resumed = 0
  updater.quitAndInstall = () => { throw new Error('synthetic install failed') }
  const flow = attachAppUpdates({ updater, env: {}, packaged: true, version: '1.0.0', onMenu: () => {},
    showDialog: async () => 0, onInstallFailed: () => { resumed++ } })
  updater.emit('update-downloaded', { version: '1.2.3' })
  flow.menu().click()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(resumed, 1)
  flow.dispose()
})

test('repair can report a background check result without opening another dialog', () => {
  const updater = fakeUpdater(), statuses = [], dialogs = []
  const flow = attachAppUpdates({ updater, env: {}, packaged: true, version:'1.0', onMenu:()=>{},
    showDialog: async request => { dialogs.push(request); return 0 }, onCheckResult: status => statuses.push(status) })
  flow.check(false); updater.emit('update-not-available')
  flow.check(false); updater.emit('error', new Error('synthetic'))
  assert.deepEqual(statuses, ['up-to-date', 'failed'])
  assert.deepEqual(dialogs, [])
  flow.dispose()
})

test('install failure resumes repair even when its error dialog rejects', async () => {
  const updater = fakeUpdater(); let resumed = 0
  updater.quitAndInstall = () => { throw new Error('synthetic') }
  const flow = attachAppUpdates({updater, env:{}, packaged:true, version:'1', onMenu:()=>{},
    showDialog:async()=>{throw new Error('synthetic dialog')}, onInstallFailed:()=>{resumed++}})
  updater.emit('update-downloaded',{version:'2'}); flow.menu().click()
  await new Promise(resolve=>setImmediate(resolve)); assert.equal(resumed,1); flow.dispose()
})

test('a rejected check without an updater error event still reports failure to repair', async () => {
  const updater = fakeUpdater(), statuses = []
  updater.checkForUpdates = () => Promise.reject(new Error('synthetic'))
  const flow = attachAppUpdates({updater, env:{}, packaged:true, version:'1', onMenu:()=>{}, showDialog:async()=>0,
    onCheckResult:status=>statuses.push(status)})
  flow.check(false); await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(statuses,['failed']); flow.dispose()
})

test('a late rejected older check cannot replace a newer completed result', async () => {
  const updater = fakeUpdater(), statuses = []; let rejectFirst
  updater.checkForUpdates = () => rejectFirst ? Promise.resolve(null) : new Promise((_,reject)=>{rejectFirst=reject})
  const flow = attachAppUpdates({updater, env:{}, packaged:true, version:'1', onMenu:()=>{}, showDialog:async()=>0,
    onCheckResult:status=>statuses.push(status)})
  flow.check(false); flow.check(false); updater.emit('update-not-available')
  rejectFirst(new Error('synthetic')); await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(statuses,['up-to-date']); flow.dispose()
})

test('a late rejection after a downloaded update does not report a failed check', async () => {
  const updater = fakeUpdater(), statuses = []; let rejectCheck
  updater.checkForUpdates = () => new Promise((_,reject)=>{rejectCheck=reject})
  const flow = attachAppUpdates({updater, env:{}, packaged:true, version:'1', onMenu:()=>{}, showDialog:async()=>0,
    onCheckResult:status=>statuses.push(status)})
  flow.check(false); updater.emit('update-downloaded',{version:'2'}); rejectCheck(new Error('synthetic'))
  await new Promise(resolve=>setImmediate(resolve)); assert.deepEqual(statuses,['ready']); assert.equal(flow.menu().action,'install'); flow.dispose()
})

test('a later background download replaces an older up-to-date repair status', () => {
  const updater = fakeUpdater(), statuses = []
  const flow = attachAppUpdates({updater, env:{}, packaged:true, version:'1', onMenu:()=>{}, showDialog:async()=>0,
    onCheckResult:status=>statuses.push(status)})
  updater.emit('update-not-available'); updater.emit('checking-for-update'); updater.emit('update-downloaded',{version:'2'})
  assert.equal(statuses.at(-1),'ready'); assert.equal(flow.menu().action,'install'); flow.dispose()
})

test('a rejected checking request restores retry and answers an interactive check', async () => {
  const updater = fakeUpdater(), dialogs = [], statuses = []; let calls = 0
  updater.checkForUpdates = () => { calls++; updater.emit('checking-for-update'); return calls === 1 ? Promise.reject(new Error('synthetic rejection')) : Promise.resolve(null) }
  const flow = attachAppUpdates({updater, env:{}, packaged:true, version:'1', onMenu:()=>{},
    showDialog:async request=>{dialogs.push(request); return 0}, onCheckResult:status=>statuses.push(status)})
  flow.check(true); await new Promise(resolve=>setImmediate(resolve))
  assert.equal(flow.menu().enabled,true); assert.equal(flow.menu().action,'check')
  assert.equal(dialogs.length,1); assert.match(dialogs[0].message,/check failed/i)
  assert.equal(statuses.at(-1),'failed'); flow.check(true); assert.equal(calls,2); flow.dispose()
})

test('a synchronously thrown checking request restores retry without duplicate dialogs', async () => {
  const updater = fakeUpdater(), dialogs = []; let calls = 0
  updater.checkForUpdates = () => { calls++; updater.emit('checking-for-update'); if(calls===1) throw new Error('synthetic throw'); return Promise.resolve(null) }
  const flow = attachAppUpdates({updater, env:{}, packaged:true, version:'1', onMenu:()=>{}, showDialog:async request=>{dialogs.push(request); return 0}})
  assert.doesNotThrow(()=>flow.check(true)); await new Promise(resolve=>setImmediate(resolve))
  assert.equal(flow.menu().enabled,true); assert.equal(flow.menu().action,'check'); assert.equal(dialogs.length,1)
  flow.check(true); assert.equal(calls,2); flow.dispose()
})

test('an error event followed by rejection answers one interactive check once', async () => {
  const updater = fakeUpdater(), dialogs = [], statuses = []; let calls = 0
  updater.checkForUpdates = () => {
    calls++; updater.emit('checking-for-update'); const error = new Error('synthetic')
    updater.emit('error', error); return Promise.reject(error)
  }
  const flow = attachAppUpdates({updater, env:{}, packaged:true, version:'1', onMenu:()=>{},
    showDialog:async request=>{dialogs.push(request); return 0}, onCheckResult:status=>statuses.push(status)})
  flow.check(true); await new Promise(resolve=>setImmediate(resolve))
  assert.equal(dialogs.length,1); assert.deepEqual(statuses,['checking','failed'])
  assert.equal(flow.menu().action,'check'); assert.equal(flow.menu().enabled,true); assert.equal(calls,1); flow.dispose()
})

test('an old rejection cannot undo a later retry after an error event', async () => {
  const updater = fakeUpdater(), statuses = []; let rejectFirst, calls = 0
  updater.checkForUpdates = () => { calls++; updater.emit('checking-for-update'); return calls===1 ? new Promise((_,reject)=>{rejectFirst=reject}) : Promise.resolve(null) }
  const flow = attachAppUpdates({updater,env:{},packaged:true,version:'1',onMenu:()=>{},showDialog:async()=>0,onCheckResult:value=>statuses.push(value)})
  flow.check(false); updater.emit('error',new Error('first'))
  flow.check(false); updater.emit('update-downloaded',{version:'2'})
  rejectFirst(new Error('late')); await new Promise(resolve=>setImmediate(resolve))
  assert.equal(calls,2); assert.equal(flow.menu().action,'install'); assert.equal(statuses.at(-1),'ready'); flow.dispose()
})

test('a failed automatic download is reported once and never left as an unhandled rejection', async () => {
  // electron-updater 6.8.9 hands the automatic download back as the check
  // result's `downloadPromise`: a failure is dispatched as an `error` event
  // and then rethrown from that promise. Nothing held it, so a download that
  // failed (here, the native updater refusing an app run from a read-only
  // disk image) became an unhandled rejection, and the shell relaunched as if
  // it had crashed.
  const { updater, menus, flow } = rig()
  const failure = new Error('Cannot update while running on a read-only volume.')
  updater.checkForUpdates = () => {
    updater.calls.checks += 1
    const downloadPromise = Promise.reject(failure)
    queueMicrotask(() => updater.emit('error', failure))
    return Promise.resolve({ isUpdateAvailable: true, downloadPromise })
  }
  const unhandled = []
  const record = (reason) => unhandled.push(reason)
  process.on('unhandledRejection', record)
  try {
    flow.check(false)
    await new Promise((resolve) => setTimeout(resolve, 20))
  } finally {
    process.off('unhandledRejection', record)
  }
  assert.deepEqual(unhandled, [])
  assert.equal(updater.calls.checks, 1)
  // The failure still reached the menu: the check is over and can be asked again.
  assert.equal(menus.at(-1).label, 'Check for Updates…')
  assert.equal(flow.menu().enabled, true)
  flow.dispose()
})

/**
 * electron-updater 6.8.9's MacUpdater over Electron's own updater. It says `update-downloaded` first and only then
 * hands the file to macOS, which unpacks it with no word of progress. A press before that ends leaves a listener and
 * returns, and every further press leaves another one.
 */
const fakeMac = () => {
  const native = new EventEmitter()
  native.calls = { checks: 0, restarts: 0 }
  native.checkForUpdates = () => { native.calls.checks += 1 }
  native.quitAndInstall = () => { native.calls.restarts += 1 }
  const updater = fakeUpdater()
  let staged = false
  native.on('update-downloaded', () => { staged = true })
  native.on('error', (error) => updater.emit('error', error))
  updater.quitAndInstall = () => {
    updater.calls.installs += 1
    if (staged) native.quitAndInstall()
    else native.on('update-downloaded', () => native.quitAndInstall())
  }
  const downloaded = () => {
    updater.emit('update-downloaded', { version: '0.2.0' })
    native.checkForUpdates()
  }
  return { updater, native, downloaded }
}

const OFFER = 'Restart to Update (0.2.0)'
const UPDATING = 'Updating, restarts by itself'

/** The shell's wiring on a Mac, with a dialog that stays open until the test answers it. */
const macRig = (extra = {}) => {
  const mac = fakeMac()
  const menus = [], dialogs = [], answers = []
  let failed = 0
  const flow = attachAppUpdates({
    updater: mac.updater, native: mac.native, env: {}, packaged: true, version: '0.1.0',
    onMenu: (item) => menus.push(item && { label: item.label, enabled: item.enabled }),
    showDialog: (request) => new Promise((resolve) => { dialogs.push(request); answers.push(resolve) }),
    onInstallFailed: () => { failed += 1 },
    ...extra,
  })
  const said = () => ({ label: flow.menu().label, enabled: flow.menu().enabled })
  const press = () => flow.menu().click()
  return { ...mac, flow, menus, dialogs, answers, said, press, failed: () => failed }
}
const updating = { label: UPDATING, enabled: false }
const offered = { label: OFFER, enabled: true }
const turn = () => new Promise((resolve) => setImmediate(resolve))

test('from the press on, the item says it is updating, and a second press starts nothing', () => {
  const rig = macRig()
  rig.downloaded()
  const item = rig.flow.menu()
  item.click()
  assert.deepEqual(rig.said(), updating)
  assert.deepEqual(rig.menus.at(-1), updating, 'the menu and the window are told at once')
  assert.equal(rig.flow.installing(), false, 'no restart has been asked for yet, so a quit is still the person’s')
  assert.equal(rig.flow.ready(), null, 'Settings no longer says it installs when you quit')
  // The item as it was drawn before the press, and the one drawn after it.
  item.click()
  rig.press()
  assert.equal(rig.dialogs.length, 0, 'nor is the restart offered again')
  rig.native.emit('update-downloaded')
  rig.native.emit('update-downloaded')
  assert.equal(rig.flow.installing(), true)
  assert.equal(rig.updater.calls.installs, 1)
  assert.equal(rig.native.calls.restarts, 1)
  assert.equal(rig.native.calls.checks, 1, 'macOS unpacks it once')
  rig.flow.dispose()
})

test('a press once macOS has unpacked restarts at once', () => {
  const rig = macRig()
  rig.downloaded()
  rig.native.emit('update-downloaded')
  rig.press()
  assert.equal(rig.native.calls.restarts, 1)
  assert.deepEqual(rig.said(), updating)
  rig.flow.dispose()
})

test('Restart Now in the offer says the same as the menu, and a check asked for meanwhile offers nothing', async () => {
  const rig = macRig()
  rig.downloaded()
  rig.flow.check(true)
  rig.answers[0](0)
  await turn()
  assert.deepEqual(rig.said(), updating)
  rig.flow.check(true)
  assert.equal(rig.dialogs.length, 1)
  rig.native.emit('update-downloaded')
  assert.equal(rig.native.calls.restarts, 1)
  rig.flow.dispose()
})

test('an offer still open when the update starts elsewhere is withdrawn, and its answer installs nothing more', async () => {
  const rig = macRig()
  rig.downloaded()
  rig.flow.check(true)
  assert.equal(rig.dialogs[0].signal.aborted, false)
  assert.equal(rig.dialogs[0].inPlace, true, 'being able to withdraw it brings no window to the front')
  rig.press()
  assert.equal(rig.dialogs[0].signal.aborted, true)
  rig.answers[0](0)
  await turn()
  rig.native.emit('update-downloaded')
  assert.equal(rig.updater.calls.installs, 1)
  rig.flow.dispose()
})

test('an unpacking that fails brings the offer back with the reason, and the next press unpacks again', () => {
  const rig = macRig()
  rig.downloaded()
  rig.press()
  rig.native.emit('error', new Error('Code signature did not pass validation'))
  assert.deepEqual(rig.said(), offered)
  assert.deepEqual(rig.menus.at(-1), offered)
  assert.equal(rig.flow.installing(), false)
  assert.equal(rig.flow.ready(), '0.2.0')
  assert.equal(rig.dialogs.at(-1).message, "The update couldn't be installed.")
  assert.equal(rig.dialogs.at(-1).detail, 'Code signature did not pass validation')
  assert.equal(rig.failed(), 0, 'the repair surface waits for the answer')
  rig.press()
  assert.deepEqual(rig.said(), updating)
  assert.equal(rig.native.calls.checks, 2)
  rig.native.emit('update-downloaded')
  assert.equal(rig.native.calls.restarts, 1)
  rig.flow.dispose()
})

test('an unpacking that failed before the press is tried again by the press, not waited for', () => {
  // macOS says this once. electron-updater asked again for nothing, so the press waited for ever.
  const rig = macRig()
  rig.downloaded()
  rig.native.emit('error', new Error('No space left on device'))
  assert.equal(rig.dialogs.length, 0, 'nobody had asked')
  rig.press()
  assert.equal(rig.native.calls.checks, 2)
  rig.native.emit('error', new Error('No space left on device'))
  assert.deepEqual(rig.said(), offered)
  assert.equal(rig.dialogs.at(-1).detail, 'No space left on device')
  rig.flow.dispose()
})

test('macOS finding nothing to unpack is a failed install too', () => {
  const rig = macRig()
  rig.downloaded()
  rig.press()
  rig.native.emit('update-not-available')
  assert.deepEqual(rig.said(), offered)
  assert.equal(rig.dialogs.at(-1).detail, 'macOS could not unpack the update.')
  rig.press()
  assert.equal(rig.native.calls.checks, 2)
  rig.flow.dispose()
})

test('no restart and no error for ten minutes brings the offer back, and nothing restarts on its own after that', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const rig = macRig()
  rig.downloaded()
  rig.press()
  t.mock.timers.tick(GIVE_UP_AFTER_MS - 1)
  assert.deepEqual(rig.said(), updating)
  t.mock.timers.tick(1)
  assert.equal(GIVE_UP_AFTER_MS, 10 * 60_000)
  assert.deepEqual(rig.said(), offered)
  assert.equal(rig.dialogs.at(-1).detail, 'HarnessDesk had not restarted after 10 minutes.')
  rig.answers.at(-1)(0)
  await turn()
  assert.equal(rig.failed(), 1)
  rig.native.emit('update-downloaded')
  assert.equal(rig.native.calls.restarts, 0, 'the offer is an offer again')
  rig.press()
  assert.equal(rig.native.calls.restarts, 1)
  assert.equal(rig.native.calls.checks, 1, 'the unpacking that was under way is not begun a second time')
  rig.flow.dispose()
})

test('a restart that macOS was asked for and never made is given up on as well', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const rig = macRig()
  rig.downloaded()
  rig.native.emit('update-downloaded')
  rig.press()
  t.mock.timers.tick(GIVE_UP_AFTER_MS)
  assert.deepEqual(rig.said(), offered)
  rig.press()
  assert.equal(rig.native.calls.restarts, 2)
  rig.flow.dispose()
})

test('the ten minutes say nothing over an app that is already closing', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const rig = macRig({ quitting: () => true })
  rig.downloaded()
  rig.press()
  t.mock.timers.tick(GIVE_UP_AFTER_MS)
  assert.deepEqual(rig.said(), updating)
  assert.equal(rig.dialogs.length, 0)
  rig.flow.dispose()
})

test('a quit the person says no to leaves nothing updating, and the offer works', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const rig = macRig()
  rig.downloaded()
  rig.flow.stay()
  assert.deepEqual(rig.said(), offered, 'nothing was updating')
  rig.press()
  rig.flow.stay()
  assert.deepEqual(rig.said(), offered)
  assert.deepEqual(rig.menus.at(-1), offered)
  assert.equal(rig.flow.installing(), false)
  rig.native.emit('update-downloaded')
  t.mock.timers.tick(GIVE_UP_AFTER_MS)
  assert.equal(rig.native.calls.restarts, 0)
  assert.equal(rig.dialogs.length, 0)
  rig.press()
  assert.equal(rig.native.calls.restarts, 1)
  rig.flow.dispose()
})

test('the shell waits on macOS’s own updater, and tells the updates of a quit that was declined', async () => {
  const source = readFileSync(new URL('./main.mjs', import.meta.url), 'utf8')
  const slice = (from, to) => {
    const start = source.indexOf(from), end = source.indexOf(to, start)
    assert.ok(start >= 0 && end > start, from)
    return source.slice(start, end)
  }
  const mac = fakeMac()
  let asks = 0
  const run = new Function('attachAppUpdates', 'electronUpdater', 'nativeUpdater', 'app', 'process', 'showMessage', 'net', 'quitConfirmation',
    'let updateLine={get:()=>"stable",keep:async()=>{}}, appUpdates=null, updateMenuItem=null, repairMode=true, repairStopping=false, logger=null;\n' +
    slice('const startAppUpdates = () => {', '/** The repair dialog owns its lifetime') + '\nconst flow = startAppUpdates(); return flow')
  const flow = run(attachAppUpdates, { autoUpdater: mac.updater }, mac.native, { isPackaged: true, getVersion: () => '0.1.0' },
    { env: {}, platform: 'darwin' }, async () => 1, { fetch: async () => ({ ok: false }) },
    { askToRestart: () => { asks += 1; return true } })
  mac.downloaded()
  flow.menu().click()
  assert.equal(asks, 1, 'the press goes through the quit question')
  assert.equal(mac.updater.calls.installs, 0, 'the restart is asked for once macOS has unpacked')
  mac.native.emit('update-downloaded')
  assert.equal(mac.native.calls.restarts, 1)
  flow.dispose()
  let options, stays = 0
  new Function('attachQuitConfirmation', 'app', 'process', 'showMessage', 'appUpdates',
    slice('const quitConfirmation = attachQuitConfirmation(app, {', '/**\n * Quit. With'))(
    (_app, given) => { options = given }, {}, { env: {} }, async () => 1, { stay: () => { stays += 1 } })
  options.onStay()
  assert.equal(stays, 1)
  // The offer can be withdrawn and still opens where it did: only the stalled quit's question takes the front.
  const owners = []
  const showMessage = new Function('mainWindow', 'BaseWindow', 'app', 'dialog', 'process',
    slice('const showMessage = async (request) => {', '\n/**\n * The command line this app carries') + '\nreturn showMessage')(
    null, class { constructor() { owners.push(this) } show() {} isDestroyed() { return true } }, { focus() {} },
    { showMessageBox: async () => ({ response: 1 }) }, { platform: 'darwin' })
  await showMessage({ message: 'ready', signal: new AbortController().signal, inPlace: true })
  assert.equal(owners.length, 0)
  await showMessage({ message: 'still saving', signal: new AbortController().signal })
  assert.equal(owners.length, 1)
})

/** The real quit question over the real updates, wired as the shell wires them. `answer` presses its button. */
const askingDesk = ({ working = 2, starting = 0, kept = true, background = false, env = {} } = {}) => {
  let confirmation = null
  const rig = macRig({ confirmRestart: () => confirmation.askToRestart() })
  const app = new EventEmitter(), questions = [], resolves = []
  const work = { count: working }
  let quits = 0
  app.quit = () => {
    const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true } }
    app.emit('before-quit', event)
    if (!event.defaultPrevented) quits += 1
  }
  confirmation = attachQuitConfirmation(app, {
    working: () => work.count, starting: () => starting, startsKept: () => kept, env,
    installing: () => rig.flow.installing(), onStay: () => rig.flow.stay(),
    finishesInBackground: async () => background,
    ask: (prompt) => { questions.push(prompt); return new Promise((resolve) => resolves.push(resolve)) },
  })
  const press = async () => { rig.press(); await turn() }
  const quit = async () => { app.quit(); await turn() }
  const answer = async (response) => { resolves.at(-1)(response); await turn() }
  return { ...rig, work, press, quit, answer, questions, quits: () => quits, confirmation }
}

/** What Quit asks, with the button named for what this press does. */
const restartQuestion = (...facts) => ({ ...quitPrompt(...facts), buttons: ['Restart to Update', 'Cancel'] })

test('with chats at work the press asks what Quit asks, and Cancel leaves everything as it was', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const desk = askingDesk()
  desk.downloaded()
  const drawn = desk.menus.length
  await desk.press()
  assert.deepEqual(desk.questions, [restartQuestion(2, 0, true)])
  await desk.answer(1)
  assert.deepEqual(desk.said(), offered)
  assert.equal(desk.menus.length, drawn, 'nothing was said to be updating')
  assert.equal(desk.flow.installing(), false)
  assert.equal(desk.flow.ready(), '0.2.0')
  desk.native.emit('update-downloaded')
  t.mock.timers.tick(GIVE_UP_AFTER_MS)
  assert.equal(desk.updater.calls.installs, 0)
  assert.equal(desk.dialogs.length, 0)
  await desk.press()
  assert.equal(desk.questions.length, 2, 'a later press asks again')
  desk.flow.dispose()
})

test('a yes goes on as before, asked once: not at the handover, nor for a chat that starts meanwhile', async () => {
  const desk = askingDesk()
  desk.downloaded()
  await desk.press()
  await desk.answer(0)
  assert.deepEqual(desk.said(), updating)
  desk.work.count = 5
  desk.native.emit('update-downloaded')
  assert.equal(desk.native.calls.restarts, 1)
  await desk.quit()
  assert.equal(desk.questions.length, 1)
  assert.equal(desk.quits(), 1)
  desk.flow.dispose()
})

test('with nothing at work the press goes at once, and so it does where Quit never asks', () => {
  for (const options of [{ working: 0 }, { env: { HARNESSDESK_QUIT_WITHOUT_ASKING: '1' } }]) {
    const desk = askingDesk(options)
    desk.downloaded()
    desk.press()
    assert.deepEqual(desk.said(), updating, JSON.stringify(options))
    assert.equal(desk.questions.length, 0)
    desk.flow.dispose()
  }
})

test('Restart Now in the offer asks the same, and a press elsewhere withdraws that offer for the question', async () => {
  const fromOffer = askingDesk()
  fromOffer.downloaded()
  fromOffer.flow.check(true)
  fromOffer.answers[0](0)
  await turn()
  assert.deepEqual(fromOffer.questions, [restartQuestion(2, 0, true)])
  assert.deepEqual(fromOffer.said(), offered)
  await fromOffer.answer(0)
  assert.deepEqual(fromOffer.said(), updating)
  fromOffer.flow.dispose()

  // The offer's sheet would stand in front of the question's.
  const elsewhere = askingDesk()
  elsewhere.downloaded()
  elsewhere.flow.check(true)
  await elsewhere.press()
  assert.equal(elsewhere.dialogs[0].signal.aborted, true)
  assert.equal(elsewhere.questions.length, 1)
  elsewhere.flow.dispose()
})

test('a second press while the question stands does nothing', async () => {
  const desk = askingDesk()
  desk.downloaded()
  const item = desk.flow.menu()
  await desk.press()
  await desk.press()
  item.click()
  desk.flow.check(true)
  await turn()
  assert.equal(desk.questions.length, 1)
  assert.equal(desk.dialogs.length, 0)
  await desk.answer(0)
  desk.native.emit('update-downloaded')
  assert.equal(desk.updater.calls.installs, 1)
  desk.flow.dispose()
})

test('new chats a window is still starting count as they do for Quit', async () => {
  for (const [working, starting, kept] of [[1, 1, true], [2, 2, false], [3, 1, true]]) {
    const desk = askingDesk({ working, starting, kept })
    desk.downloaded()
    await desk.press()
    assert.deepEqual(desk.questions, [restartQuestion(working, starting, kept)])
    desk.flow.dispose()
  }
})

test('with agents kept running the restart still stops them, so the press asks about them all', async () => {
  const desk = askingDesk({ working: 3, starting: 1, background: true })
  desk.downloaded()
  await desk.press()
  assert.deepEqual(desk.questions, [restartQuestion(3, 1, true)])
  desk.flow.dispose()
})

test('a quit while the restart question stands waits for it, and a press while a quit question stands does nothing', async () => {
  const restartFirst = askingDesk()
  restartFirst.downloaded()
  await restartFirst.press()
  await restartFirst.quit()
  assert.equal(restartFirst.questions.length, 1, 'one question at a time')
  assert.equal(restartFirst.quits(), 0)
  assert.equal(restartFirst.confirmation.asking(), true, 'a held quit, so a signal still goes')
  restartFirst.flow.dispose()

  const quitFirst = askingDesk()
  quitFirst.downloaded()
  quitFirst.native.emit('update-downloaded')
  await quitFirst.quit()
  await quitFirst.press()
  assert.equal(quitFirst.questions.length, 1)
  assert.deepEqual(quitFirst.said(), offered)
  assert.equal(quitFirst.updater.calls.installs, 0)
  await quitFirst.answer(1)
  await quitFirst.press()
  assert.equal(quitFirst.questions.length, 2)
  quitFirst.flow.dispose()
})

test('once the restart has been asked for, a no that arrives takes nothing back', () => {
  const rig = macRig()
  rig.downloaded()
  rig.native.emit('update-downloaded')
  rig.press()
  rig.flow.stay()
  assert.deepEqual(rig.said(), updating)
  assert.equal(rig.flow.installing(), true)
  rig.flow.dispose()
})

test('a quit by the person while macOS unpacks asks about work as any quit does, and withdraws the press', async () => {
  const desk = askingDesk()
  desk.downloaded()
  await desk.press()
  await desk.answer(0)
  await desk.quit()
  assert.equal(desk.questions.length, 2)
  assert.deepEqual(desk.questions.at(-1), quitPrompt(2, 0, true))
  await desk.answer(0)
  assert.equal(desk.quits(), 1)
  // macOS finishes while the app is still saving: the person said Quit, not restart.
  desk.native.emit('update-downloaded')
  assert.equal(desk.updater.calls.installs, 0)
  desk.flow.dispose()
})

test('with agents kept running that quit goes as it would without an update, and nothing restarts over them', async () => {
  const desk = askingDesk({ background: true })
  desk.downloaded()
  await desk.press()
  await desk.answer(0)
  await desk.quit()
  assert.equal(desk.questions.length, 1, 'Quit itself asks nothing there')
  assert.equal(desk.quits(), 1)
  assert.deepEqual(desk.said(), offered, 'the window opened again offers the restart')
  desk.native.emit('update-downloaded')
  assert.equal(desk.updater.calls.installs, 0)
  desk.flow.dispose()
})

test('the ten minutes start again at the handover, so they cannot run out while the windows close', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const rig = macRig()
  rig.downloaded()
  rig.press()
  t.mock.timers.tick(GIVE_UP_AFTER_MS - 1_000)
  rig.native.emit('update-downloaded')
  t.mock.timers.tick(GIVE_UP_AFTER_MS - 1)
  assert.deepEqual(rig.said(), updating)
  assert.equal(rig.dialogs.length, 0)
  t.mock.timers.tick(1)
  assert.deepEqual(rig.said(), offered)
  rig.flow.dispose()
})

test('an error that is not macOS’s leaves the install going, unpacked or not', () => {
  // electron-updater copies its block map after macOS has the file; a full disk there says nothing about the unpacking.
  const rig = macRig()
  rig.downloaded()
  rig.press()
  rig.updater.emit('error', new Error('ENOSPC: copyfile current.blockmap'))
  assert.deepEqual(rig.said(), updating)
  assert.equal(rig.dialogs.length, 0)
  rig.native.emit('update-downloaded')
  assert.equal(rig.native.calls.restarts, 1)
  rig.updater.emit('error', new Error('ENOSPC: copyfile current.blockmap'))
  assert.deepEqual(rig.said(), updating)
  assert.equal(rig.dialogs.length, 0)
  rig.flow.dispose()
})
