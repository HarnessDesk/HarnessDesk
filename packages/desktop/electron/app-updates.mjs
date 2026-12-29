/**
 * The app's own updates — every decision, none of the drawing.
 *
 * The shell hands this module an updater (electron-updater's, or a fake in
 * tests) and callbacks for the two things it cannot do itself: change the menu
 * and show a dialog. Everything else — when to check, what the menu item says
 * in each phase, which results deserve a dialog and which stay quiet — is
 * decided here, away from Electron, where node:test can reach it.
 *
 * The behaviour it encodes:
 *
 * - Checks happen only in the packaged app, shortly after launch and every few
 *   hours after that, and only where a release publishes a feed
 *   (`FEED_PLATFORMS`). `HARNESSDESK_NO_UPDATE_CHECK=1` — the same switch that
 *   silences agent-update advisories — turns them off entirely.
 * - A background check never interrupts. It speaks through one menu item,
 *   which reads "Check for Updates…" until an update is downloaded and
 *   "Restart to Update (x.y.z)" afterwards; quitting installs it regardless.
 * - Only a check the person asked for answers with a dialog — "up to date",
 *   the restart offer, or the error. Silence after a click reads as broken.
 * - A press over chats at work first asks the quit question (`confirmRestart`);
 *   until it is answered yes, nothing has happened.
 * - From the press to the restart the item says it is updating and takes no
 *   second press. macOS unpacks the download only after electron-updater has
 *   called it downloaded, for minutes and with no word of progress, so the
 *   press waits here for Electron's own `update-downloaded`. An error or
 *   nothing to unpack, said by that updater, or `GIVE_UP_AFTER_MS` brings the
 *   offer back. So does a quit of the person's while it waits: theirs is an
 *   ordinary quit, and only the one the install makes asks nothing.
 * - `HARNESSDESK_UPDATE_FEED` points the updater somewhere else — a staging
 *   feed, or a local one in the verification rig — and is also the one door
 *   into checking from an unpackaged build.
 * - An update only goes forward. An older build refuses a newer build's session
 *   database, so walking back would shut a person out of their conversations:
 *   a bad release is answered with a higher version (docs/release.md).
 * - Betas (`x.y.z-beta.n`) come only to an install that follows the beta line
 *   (`update-lines.mjs`); the choice is read at every check.
 */

import { STABLE_FEED, betaFeed, isBeta } from './update-lines.mjs'

/** A first check soon after launch, but never in the way of it. */
export const FIRST_CHECK_AFTER_MS = 30_000

/** How often a running app re-asks the feed. */
export const CHECK_EVERY_MS = 4 * 60 * 60 * 1000

/** How long an asked-for install may take to restart the app before the offer comes back. */
export const GIVE_UP_AFTER_MS = 10 * 60_000

/** The runtime feed override, empty and whitespace treated as absent. */
export const feedOverride = (env) => {
  const url = env['HARNESSDESK_UPDATE_FEED']
  return typeof url === 'string' && url.trim() !== '' ? url.trim() : null
}

/**
 * The platforms a release publishes an update feed for. A release builds,
 * signs and uploads the macOS app alone (`docs/release.md`), so an installed
 * Windows app would ask GitHub for a `latest.yml` no release carries and could
 * only ever answer with an error. Add a platform here in the same change that
 * makes a release publish its feed.
 */
export const FEED_PLATFORMS = new Set(['darwin'])

/**
 * Whether this process should look for app updates at all. Packaged builds
 * do unless switched off or no release publishes for their platform; a dev
 * build only when explicitly pointed at a feed, which is how the updater is
 * exercised without shipping anything — on any platform. `platform` is the
 * shell's own; it defaults to the one a release covers.
 */
export const updatesAllowed = ({ packaged, env, platform = 'darwin' }) => {
  if (env['HARNESSDESK_NO_UPDATE_CHECK'] === '1') return false
  if (feedOverride(env) !== null) return true
  return packaged && FEED_PLATFORMS.has(platform)
}

/** What the one menu item says and does in each phase. */
const menuFor = (phase, version) => {
  switch (phase) {
    case 'checking':
      return { label: 'Checking for Updates…', enabled: false, action: 'none' }
    case 'downloading':
      return { label: 'Downloading Update…', enabled: false, action: 'none' }
    case 'ready':
      return { label: `Restart to Update (${version})`, enabled: true, action: 'install' }
    case 'updating':
      return { label: 'Updating, restarts by itself', enabled: false, action: 'none' }
    default:
      return { label: 'Check for Updates…', enabled: true, action: 'check' }
  }
}

/**
 * Wire an updater to the shell. Returns `{ check, menu, dispose }`:
 * `check(interactive)` starts a check (the menu item passes true), `menu()`
 * reads the current item, and `dispose()` clears the timers so a test — or a
 * closing app — is not held open by them.
 */
export const attachAppUpdates = ({
  updater,
  env,
  packaged,
  platform = 'darwin',
  version,
  onMenu,
  showDialog,
  onInstallFailed = () => {},
  /** Electron's own updater where it unpacks what was downloaded (macOS), and null where nothing is unpacked first. */
  native = null,
  /** Whether a quit is already under way. */
  quitting = () => false,
  /** Whether a restart may go ahead: true at once, a promise while the person is asked, false while a question stands. */
  confirmRestart = () => true,
  onCheckResult = () => {},
  log = () => {},
  /** Which releases this install follows, and how to ask for the beta line's. */
  line = () => 'stable',
  fetch = globalThis.fetch,
}) => {
  if (!updatesAllowed({ packaged, env, platform })) {
    onMenu(null)
    return { check: () => {}, menu: () => null, follow: () => {}, installing: () => false, stay: () => {}, checkedAt: () => null, couldNotCheck: () => false, ready: () => null, dispose: () => {} }
  }

  // Downloads start on their own; a downloaded update installs on quit even
  // if the restart offer was declined. Never an older version.
  updater.autoDownload = true
  // A partial download looks for a cancel only while someone listens to its progress (electron-updater 6.8.9).
  updater.on('download-progress', () => {})
  updater.autoInstallOnAppQuit = true
  updater.allowDowngrade = false
  // electron-updater turns this on by itself in a beta, and would then pick by date (`update-lines.mjs`).
  updater.allowPrerelease = false

  const override = feedOverride(env)
  if (override) {
    // An unpackaged build has no app-update.yml; the override is its config.
    if (!packaged) updater.forceDevUpdateConfig = true
    updater.setFeedURL({ provider: 'generic', url: override })
  } else {
    // A beta marked as the latest release by mistake still goes only to those who asked for betas.
    const supported = updater.isUpdateSupported
    updater.isUpdateSupported = (info) => (line() === 'beta' || !isBeta(info?.version ?? '')) && (supported ? supported(info) : true)
  }

  let phase = 'idle'
  let readyVersion = null
  // Whether the person is waiting on the current check — only then do results
  // get a dialog. Background checks keep to the menu item.
  let interactive = false
  // Whether an install was asked for and has had no answer. electron-updater
  // answers a failed one with an `error` event, and nothing sets `interactive`
  // on the way to an install (review of #221, round 2).
  let installing = false
  // Whether a press waits on the person's answer about chats at work. Nothing has happened yet.
  let confirming = false
  // Whether that install has asked the updater for the restart. From then the windows close for it.
  let handedOver = false
  // Whether macOS has the update unpacked, or said it could not: it says either once.
  let staged = false
  let unpackFailed = false
  // Ends an install that neither restarts the app nor says why, and withdraws an offer an install has overtaken.
  let deadline = null
  let offer = null
  // For Settings to say: when a check last found nothing newer, and whether the last one could not be made.
  let checkedAt = null
  let couldNotCheck = false
  // The line the latest check asked, which both are about, and whether that check still waits for its answer.
  let asked = line()
  let unanswered = false
  // Whether the last check asked the beta line, so the next one on the finished line points the updater back.
  let onBetaFeed = false
  // The release list is being read for the beta line: nothing is asked of the updater yet.
  let reading = false
  // The line changed while the updater was checking the other one, so it is asked again when that ends.
  let again = false
  // The version found, and what stops its download.
  let found = null
  let download = null
  let cancelled = false
  let checkGeneration = 0
  let reportedGeneration = -1

  const item = () => menuFor(installing ? 'updating' : phase, readyVersion)
  const menu = () => ({
    ...item(),
    // Read at the click: an item drawn before a press must not act on the one after it.
    click: () => {
      const { action } = item()
      if (action === 'install') install()
      else if (action === 'check') check(true)
    },
  })
  const publish = () => onMenu(menu())

  /* Every dialog goes through here. The shell treats an unhandled rejection
     as a crash and relaunches, so a dialog that fails, say because its window
     closed under it, is logged and read as no answer (review, round 1). */
  const ask = (request, onAnswer = () => {}, onError = () => {}) => {
    /* An answer that throws is caught the same way: the only one calls
       quitAndInstall, and a throw from it read as a crash too (#175). */
    void showDialog(request)
      .then(onAnswer)
      .catch((error) => {
        log('app update dialog failed', { error: String(error?.message ?? error) })
        onError()
      })
  }

  /** Nothing is updating any more, for whatever reason: the item is the offer again. */
  const settle = () => {
    installing = false
    handedOver = false
    clearTimeout(deadline)
    publish()
  }
  const arm = () => {
    clearTimeout(deadline)
    deadline = setTimeout(giveUp, GIVE_UP_AFTER_MS)
    deadline.unref?.()
  }

  /* The one way an update is installed, from the menu or from the offer. A
     failure is logged under its own name and said, because silence after a
     click reads as broken. It comes two ways. electron-updater 6.8.9 turns
     most into an `error` event: `BaseUpdater.install` catches its installer's
     throw and emits it, and `MacUpdater` forwards the native updater's. The
     handler below answers those while `installing` is set (review of #221,
     round 2), except where macOS unpacks: there its own updater is listened to,
     since electron-updater can fail at something beside it. And
     `quitAndInstall` can still throw: from the menu nothing caught that, the
     shell read it as a crash and relaunched, and a second click inside a
     minute made the crash policy give up (#175, review of #221, round 1). */
  const installFailed = (error) => {
    settle()
    const reason = String(error?.message ?? error)
    log('app update install failed', { error: reason })
    ask({ type: 'error', message: "The update couldn't be installed.", detail: reason, buttons: ['OK'] }, onInstallFailed, onInstallFailed)
  }
  const handOver = () => {
    handedOver = true
    // Its own ten minutes: the first may be nearly spent, and must not run out while the windows close.
    arm()
    try {
      updater.quitAndInstall()
    } catch (error) {
      installFailed(error)
    }
  }
  const giveUp = () => {
    // An app that is closing is on its way to the restart, however long saving takes.
    if (!quitting()) installFailed(new Error(`HarnessDesk had not restarted after ${GIVE_UP_AFTER_MS / 60_000} minutes.`))
  }
  const begin = () => {
    installing = true
    offer?.abort()
    // Said before anything is asked of the updater: a handover closes the windows.
    publish()
    if (!native || staged) return handOver()
    arm()
    // Still unpacking: its `update-downloaded` hands over. Asked a second time, macOS would unpack it twice.
    if (!unpackFailed) return
    unpackFailed = false
    try {
      native.checkForUpdates()
    } catch (error) {
      installFailed(error)
    }
  }
  /** Every press comes here, from wherever it was made, and is asked about once. */
  const install = () => {
    if (installing || confirming) return
    const answer = confirmRestart()
    if (answer === true) return begin()
    if (answer === false) return
    confirming = true
    // The offer's own sheet would stand in front of the question.
    offer?.abort()
    void answer
      .then((goes) => {
        confirming = false
        if (goes) begin()
      })
      .catch((error) => {
        confirming = false
        log('app update question failed', { error: String(error?.message ?? error) })
      })
  }
  /**
   * A quit of the person's, or their no to one: a press still waiting on macOS is withdrawn, so nothing restarts
   * over what they chose. Once the restart is asked for there is nothing to withdraw, and its closing windows end
   * an open question with what reads as a no.
   */
  const stay = () => {
    if (installing && !handedOver) settle()
  }

  native?.on('update-downloaded', () => {
    staged = true
    if (installing && !handedOver) handOver()
  })
  native?.on('error', (error) => {
    if (!staged) unpackFailed = true
    if (installing) installFailed(error)
  })
  native?.on('update-not-available', () => {
    if (staged) return
    unpackFailed = true
    if (installing) installFailed(new Error('macOS could not unpack the update.'))
  })

  /** What a downloaded update offers: restart now, or let it install at the next quit. */
  const offerRestart = () => {
    offer = new AbortController()
    ask(
      {
        message: `HarnessDesk ${readyVersion} is ready`,
        detail: 'Restart to finish updating, or keep working — it installs when you next quit.',
        buttons: ['Restart Now', 'Later'],
        // Escape, or closing the dialog, is Later. With no cancel button named,
        // Electron answers 0 for either, and 0 is Restart Now (review, round 1).
        defaultId: 0,
        cancelId: 1,
        signal: offer.signal,
        // Withdrawn once an install starts elsewhere; it takes the front no more for that.
        inPlace: true,
      },
      (choice) => {
        if (choice === 0) install()
      },
    )
  }

  /** A rejected check, whether emitted, thrown or returned as a rejection, makes retry possible again. */
  const checkFailed = (error) => {
    // A downloaded update stays downloaded; anything earlier starts over.
    if (phase !== 'ready') phase = 'idle'
    // A download that fails comes this way too, after its check was answered.
    if (unanswered && asked === line()) couldNotCheck = true
    unanswered = false
    reportedGeneration = checkGeneration
    onCheckResult('failed')
    log('app update check failed', { error: String(error?.message ?? error) })
    publish()
    if (again) { again = false; check(interactive); return }
    if (interactive) {
      interactive = false
      ask({
        message: 'The update check failed',
        detail: String(error?.message ?? error),
        buttons: ['OK'],
      })
    }
  }

  const check = (wanted = false) => {
    if (installing || confirming || phase === 'checking' || phase === 'downloading') return
    /* A downloaded update is the newest there is to find, and checking again
       only loses it: the updater's `checking-for-update` takes the phase off
       ready, and the four-hourly check turned "Restart to Update" back into
       "Check for Updates" with the build still on disk (#48). Asked for, the
       answer is the restart that check would have led to. */
    if (phase === 'ready') {
      if (wanted) offerRestart()
      return
    }
    interactive = Boolean(wanted)
    asked = line()
    unanswered = true
    couldNotCheck = false
    const generation = ++checkGeneration
    const failed = (error) => {
      if (generation === checkGeneration && reportedGeneration !== generation) checkFailed(error)
    }
    /* With autoDownload on, the check's result carries the download as
       `downloadPromise`. electron-updater dispatches a failed download as an
       `error` event, which the handler below answers, and then rethrows it
       from that promise. Held by nothing, the rethrow was an unhandled
       rejection, and the shell relaunched as if it had crashed: any failed
       download did it, including the native updater refusing an app run from
       its read-only disk image. The event is the report; the rethrow is
       absorbed here. */
    const absorbDownload = (result) => {
      download = result?.cancellationToken ?? null
      result?.downloadPromise?.catch?.(() => {}).then(() => {
        if (!cancelled) return
        cancelled = false
        // It can have finished before the cancel reached it, and is then one that installs.
        if (phase !== 'downloading') return
        phase = 'idle'
        check(false)
      })
    }
    const poll = () => {
      try { updater.checkForUpdates()?.then?.(absorbDownload, failed) }
      catch (error) { failed(error) }
    }
    if (override || line() !== 'beta') {
      if (onBetaFeed) { onBetaFeed = false; updater.setFeedURL(STABLE_FEED) }
      poll()
      return
    }
    // Held as a check from here, so a second one cannot start while the list is read.
    phase = 'checking'
    reading = true
    onCheckResult('checking')
    publish()
    void betaFeed({ current: version, fetch }).then((feed) => {
      if (generation !== checkGeneration) return
      reading = false
      if (!feed) { upToDate(); return }
      onBetaFeed = true
      updater.setFeedURL(feed)
      poll()
    }).catch((error) => {
      if (generation === checkGeneration) reading = false
      failed(error)
    })
  }

  /** The person chose the other line: what was under way for the first one stops, and theirs is asked. */
  const follow = () => {
    // What was found out about the other line says nothing about this one.
    if (line() !== asked) {
      checkedAt = null
      couldNotCheck = false
    }
    if (reading) {
      checkGeneration += 1
      reading = false
      phase = 'idle'
      check(interactive)
    } else if (phase === 'checking') again = true
    else if (phase === 'downloading') {
      if (line() === 'beta' || !isBeta(found ?? '') || !download) return
      cancelled = true
      download.cancel()
    } else check(false)
  }

  updater.on('checking-for-update', () => {
    onCheckResult('checking')
    phase = 'checking'
    publish()
  })

  updater.on('update-available', (info) => {
    phase = 'downloading'
    unanswered = false
    found = info?.version ?? null
    checkedAt = null
    again = false
    log('app update found', { version: info?.version })
    publish()
  })

  const upToDate = () => {
    // A check begun before the line changed still ends here, and its answer is the other line's.
    if (asked === line()) checkedAt = Date.now()
    unanswered = false
    reportedGeneration = checkGeneration
    onCheckResult('up-to-date')
    phase = 'idle'
    publish()
    if (again) {
      again = false
      const wanted = interactive
      interactive = false
      // The updater says this from inside the check, and answers another one with that same check until it has ended.
      setImmediate(() => check(wanted))
      return
    }
    if (interactive) {
      interactive = false
      ask({
        message: 'You’re up to date',
        detail: `HarnessDesk ${version} is the newest version.`,
        buttons: ['OK'],
      })
    }
  }
  updater.on('update-not-available', upToDate)

  updater.on('update-downloaded', (info) => {
    onCheckResult('ready')
    unanswered = false
    reportedGeneration = checkGeneration
    phase = 'ready'
    readyVersion = info?.version ?? 'update'
    log('app update downloaded', { version: readyVersion })
    publish()
    if (interactive) {
      interactive = false
      offerRestart()
    }
  })

  updater.on('error', (error) => {
    // An install that was asked for is answered as an install, not as a check.
    if (installing) {
      // Where macOS unpacks, only its own updater says the install failed, and it is heard directly.
      if (!native) installFailed(error)
      else log('app update error during an install', { error: String(error?.message ?? error) })
      return
    }
    checkFailed(error)
  })

  publish()
  // Unref'd so no timer ever holds the process open — the app quits when it
  // quits, and a test that forgot dispose() still exits.
  const first = setTimeout(() => check(false), FIRST_CHECK_AFTER_MS)
  first.unref?.()
  const every = setInterval(() => check(false), CHECK_EVERY_MS)
  every.unref?.()

  return {
    check,
    follow,
    menu,
    /** The restart has been asked for: the quit that follows is the install's own, not the person's to cancel. */
    installing: () => handedOver,
    stay,
    /** When a check last found nothing newer; null before one has. */
    checkedAt: () => checkedAt,
    /** Whether the last check on this line could not be made. */
    couldNotCheck: () => couldNotCheck,
    /** The version downloaded and waiting for the next quit; null when there is none. */
    ready: () => (phase === 'ready' && !installing ? readyVersion : null),
    dispose: () => {
      clearTimeout(first)
      clearInterval(every)
      clearTimeout(deadline)
    },
  }
}


/** Project the current native menu; the renderer receives facts, never updater authority. */
export const attachAppUpdateBridge = ({ ipcMain, currentWindow, currentMenu, facts = () => ({}), setLine }) => {
  const fact = () => {
    const item = currentMenu()
    return item === null ? null : { label: item.label, enabled: item.enabled, ...facts() }
  }
  const owns = (event) => {
    const window = currentWindow()
    return window !== null && !window.isDestroyed() && event.sender === window.webContents
  }
  ipcMain.handle('harnessdesk:app-update-read', (event) => {
    if (!owns(event)) throw new Error('Only the app window can read updates')
    return fact()
  })
  ipcMain.on('harnessdesk:app-update-action', (event) => {
    if (!owns(event)) return
    const item = currentMenu()
    if (item?.enabled) item.click()
  })
  const publish = () => {
    const window = currentWindow()
    if (window && !window.isDestroyed()) window.webContents.send('harnessdesk:app-update', fact())
  }
  ipcMain.handle('harnessdesk:app-update-line', async (event, line) => {
    if (!owns(event)) throw new Error('Only the app window can choose updates')
    await setLine(line)
    publish()
    return fact()
  })
  return { publish }
}
