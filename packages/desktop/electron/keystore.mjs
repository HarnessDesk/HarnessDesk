/**
 * The OS keystore behind stored credentials, asked so that it cannot hold up start.
 *
 * On macOS and Windows the keystore answers at once, and is asked as it always was. On Linux, Chromium reaches it
 * through the Secret Service (GNOME Keyring or KWallet). A keyring that is locked, in a session with no way to ask for
 * its password (a remote desktop whose login did not unlock it), leaves the synchronous question waiting until the bus
 * gives up: 20 to 28 seconds on every start, before the window. So on Linux the keystore is first asked the
 * asynchronous way, which waits off the main thread, and for a few seconds at most. The synchronous API is used only
 * after that answer was yes, when the keyring is open and it no longer waits. A keyring that answers after the wait
 * is used from the next start, which finds it open in time; nothing from a start that fell back sticks.
 *
 * A keystore that cannot be used is said, not hidden. The cipher then is the same file-permissions fallback the host
 * takes when it is given none, and it carries a sentence that names what is missing. The account service says that
 * sentence when it refuses Sign in, and the shell logs it, so the diagnostics bundle has it too.
 *
 * This is the one file that asks a keystore API (`safeStorage`); the main process passes the answer to the host.
 */

/** Why Sign in is refused on a Linux desk whose keyring cannot be used. */
export const KEYRING_NEEDED =
  'Signing in needs an unlocked keyring (GNOME Keyring or KWallet). Unlock it, or sign in to the desktop session with one, then open HarnessDesk again.'

/**
 * What Sign in says once a keyring that missed the wait has answered yes: an unlock prompt typed into after start.
 * This run keeps the fallback it started with; the next start finds the keyring open in time and uses it.
 */
export const KEYRING_OPENED =
  'The keyring is unlocked now, but HarnessDesk started without it. Open HarnessDesk again to sign in.'

/** Long enough for an open keyring to answer, which takes well under a second; far short of the bus's own wait. */
export const KEYRING_WAIT_MS = 3000

const nativeCipher = (safeStorage, protection) => ({
  protection,
  encrypt: (plaintext) => safeStorage.encryptString(plaintext),
  decrypt: (blob) => safeStorage.decryptString(blob),
})

/** The host's own fallback when it has no keystore (`plainCipher`), saying why as it stands now. */
const withoutKeystore = (reason) => ({
  protection: 'file permissions only',
  get unavailable() { return reason() },
  encrypt: (plaintext) => Buffer.from(plaintext, 'utf8'),
  decrypt: (blob) => blob.toString('utf8'),
})

/** The answer, or `'no-answer'` once `ms` have passed. The timer never outlives the answer. */
const within = (answer, ms, setTimer, clearTimer) =>
  new Promise((resolve) => {
    const timer = setTimer(() => resolve('no-answer'), ms)
    void answer.then((value) => {
      clearTimer(timer)
      resolve(value)
    })
  })

/**
 * Asks the keystore once, at start, after the app is ready.
 *
 * Resolves `{ cipher, problem?, late? }`. `cipher` is undefined only off Linux when the keystore is unavailable, as
 * before. `problem` is set when a Linux keystore could not be used: `'no-answer'` when it did not answer in time (a
 * locked keyring, waiting on an unlock prompt or unable to show one), `'unavailable'` when it said no (no keyring this
 * desktop can use). With `'no-answer'`, `late` resolves with the answer when it comes, `true` for a keyring unlocked
 * after the wait, and never resolves if none comes.
 */
export const openKeystore = async ({
  safeStorage,
  platform,
  wait = KEYRING_WAIT_MS,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) => {
  if (platform !== 'linux') {
    return safeStorage.isEncryptionAvailable()
      ? { cipher: nativeCipher(safeStorage, platform === 'darwin' ? 'macOS Keychain' : 'OS keystore') }
      : { cipher: undefined }
  }
  const asked = Promise.resolve()
    .then(() => safeStorage.isAsyncEncryptionAvailable())
    .then((ok) => (ok ? 'yes' : 'unavailable'), () => 'unavailable')
  const answer = await within(asked, wait, setTimer, clearTimer)
  if (answer === 'yes' && safeStorage.isEncryptionAvailable()) return { cipher: nativeCipher(safeStorage, 'OS keystore') }
  if (answer !== 'no-answer') return { cipher: withoutKeystore(() => KEYRING_NEEDED), problem: 'unavailable' }
  // The question goes on after the wait. On a desktop that logs in without a password the login keyring is locked, and
  // its unlock prompt takes longer than the wait to type into. A yes then is heard, and Sign in stops asking for an
  // unlock that has happened. This run keeps the fallback it started with: the credential store and the account
  // already went by it, and each labels what it keeps with the protection it was written under.
  let opened = false
  const late = asked.then((value) => (opened = value === 'yes'))
  return { cipher: withoutKeystore(() => (opened ? KEYRING_OPENED : KEYRING_NEEDED)), problem: 'no-answer', late }
}
