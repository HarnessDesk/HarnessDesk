import assert from 'node:assert/strict'
import { test } from 'node:test'
import { KEYRING_NEEDED, KEYRING_OPENED, openKeystore } from './keystore.mjs'

/**
 * A stand-in for Electron's `safeStorage`. `sync` is what the synchronous question answers; `async` is what the
 * asynchronous one resolves with (`'never'` leaves it waiting, as a locked keyring with no prompt does; `'throw'`
 * rejects; `'later'` waits until the test calls `answer(value)`, as an unlock prompt being typed into does). Every
 * call is counted, so a test can say which question was never asked.
 */
const fakeStorage = ({ sync = true, async = true } = {}) => {
  const calls = { sync: 0, async: 0 }
  let answer = () => {}
  return {
    calls,
    answer: (value) => answer(value),
    isEncryptionAvailable: () => { calls.sync += 1; return sync },
    isAsyncEncryptionAvailable: () => {
      calls.async += 1
      if (async === 'never') return new Promise(() => {})
      if (async === 'later') return new Promise((resolve) => { answer = resolve })
      if (async === 'throw') return Promise.reject(new Error('no secret service'))
      return Promise.resolve(async)
    },
    encryptString: (plaintext) => Buffer.from(`sealed:${plaintext}`),
    decryptString: (blob) => blob.toString().replace(/^sealed:/, ''),
  }
}

/** Timers that record what was set and cleared, and fire only when told. */
const fakeTimers = () => {
  const pending = new Map()
  let next = 0
  return {
    pending,
    setTimer: (fire, ms) => { const id = ++next; pending.set(id, { fire, ms }); return id },
    clearTimer: (id) => { pending.delete(id) },
    fireAll: () => { for (const [id, { fire }] of pending) { pending.delete(id); fire() } },
  }
}

for (const [platform, protection] of [['darwin', 'macOS Keychain'], ['win32', 'OS keystore']]) {
  test(`${platform} asks the keystore once, at once, as before`, async () => {
    const storage = fakeStorage()
    const { cipher, problem } = await openKeystore({ safeStorage: storage, platform })
    assert.equal(cipher.protection, protection)
    assert.equal(problem, undefined)
    assert.equal(cipher.unavailable, undefined)
    assert.equal(cipher.decrypt(cipher.encrypt('synthetic')), 'synthetic')
    assert.deepEqual(storage.calls, { sync: 1, async: 0 })
  })

  test(`${platform} with no keystore passes no cipher, as before`, async () => {
    const { cipher, problem } = await openKeystore({ safeStorage: fakeStorage({ sync: false }), platform })
    assert.equal(cipher, undefined)
    assert.equal(problem, undefined)
  })
}

test('Linux with an open keyring asks the asynchronous way first, then uses the keystore', async () => {
  const storage = fakeStorage()
  const timers = fakeTimers()
  const { cipher, problem } = await openKeystore({ safeStorage: storage, platform: 'linux', ...timers })
  assert.equal(cipher.protection, 'OS keystore')
  assert.equal(problem, undefined)
  assert.equal(cipher.unavailable, undefined)
  assert.equal(cipher.decrypt(cipher.encrypt('synthetic')), 'synthetic')
  assert.deepEqual(storage.calls, { sync: 1, async: 1 })
  assert.equal(timers.pending.size, 0, 'the time limit is cleared once the keyring answers')
})

test('Linux with a keyring that does not answer starts without waiting on it, and never asks the blocking question', async () => {
  const storage = fakeStorage({ async: 'never' })
  const timers = fakeTimers()
  const opening = openKeystore({ safeStorage: storage, platform: 'linux', ...timers })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(timers.pending.size, 1)
  assert.equal([...timers.pending.values()][0].ms, 3000, 'a few seconds at most, not the bus’s 25')
  timers.fireAll()
  const { cipher, problem } = await opening
  assert.equal(problem, 'no-answer')
  assert.equal(storage.calls.sync, 0, 'the synchronous question is the one that waits 20 to 28 seconds')
  assert.equal(cipher.unavailable, KEYRING_NEEDED)
  assert.equal(cipher.protection, 'file permissions only', 'the same fallback the host takes with no cipher')
  assert.equal(cipher.decrypt(cipher.encrypt('synthetic')), 'synthetic')
})

for (const [why, storage] of [
  ['says no', fakeStorage({ async: false })],
  ['fails', fakeStorage({ async: 'throw' })],
  ['answers yes, but only to the asynchronous question (no keyring this desktop can use)', fakeStorage({ sync: false })],
]) {
  test(`Linux names the keyring when the keystore ${why}`, async () => {
    const { cipher, problem } = await openKeystore({ safeStorage: storage, platform: 'linux', ...fakeTimers() })
    assert.equal(problem, 'unavailable')
    assert.equal(cipher.unavailable, KEYRING_NEEDED)
    assert.equal(cipher.protection, 'file permissions only')
  })
}

test('a keyring unlocked after the wait is heard, and Sign in says to reopen rather than to unlock', async () => {
  // A desktop that logs in without a password: the login keyring is locked, and its unlock prompt is still being
  // typed into when the wait ends.
  const storage = fakeStorage({ async: 'later' })
  const timers = fakeTimers()
  const asking = openKeystore({ safeStorage: storage, platform: 'linux', ...timers })
  await Promise.resolve(); await Promise.resolve()
  timers.fireAll()
  const { cipher, problem, late } = await asking
  assert.equal(problem, 'no-answer')
  assert.equal(cipher.protection, 'file permissions only')
  assert.equal(cipher.unavailable, KEYRING_NEEDED)

  storage.answer(true)
  assert.equal(await late, true)
  assert.equal(cipher.unavailable, KEYRING_OPENED)
  // This run keeps the fallback it started with: what the store and the account already did by it stays readable.
  assert.equal(cipher.protection, 'file permissions only')
  assert.equal(cipher.decrypt(cipher.encrypt('token')), 'token')
  assert.equal(storage.calls.sync, 0, 'the blocking question is still never asked')
})

test('a keyring that says no after the wait leaves the sentence asking for an unlocked one', async () => {
  const storage = fakeStorage({ async: 'later' })
  const timers = fakeTimers()
  const asking = openKeystore({ safeStorage: storage, platform: 'linux', ...timers })
  await Promise.resolve(); await Promise.resolve()
  timers.fireAll()
  const { cipher, late } = await asking
  storage.answer(false)
  assert.equal(await late, false)
  assert.equal(cipher.unavailable, KEYRING_NEEDED)
})

test('a keyring that answers in time leaves nothing to hear later', async () => {
  const { late } = await openKeystore({ safeStorage: fakeStorage(), platform: 'linux', ...fakeTimers() })
  assert.equal(late, undefined)
})

test('the sentence names the keyring and what to do, not the app', () => {
  assert.match(KEYRING_NEEDED, /unlocked keyring \(GNOME Keyring or KWallet\)/)
  assert.match(KEYRING_NEEDED, /Unlock it, or sign in to the desktop session with one/)
  assert.doesNotMatch(KEYRING_NEEDED, /desktop app/)
})
