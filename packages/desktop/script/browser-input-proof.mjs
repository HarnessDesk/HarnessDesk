import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import electron from 'electron'

const checkout = fileURLToPath(new URL('../../../', import.meta.url))
const fixture = fileURLToPath(new URL('./fixtures/browser-input-child.mjs', import.meta.url))
const profile = await mkdtemp(join(checkout, '.browser-input-proof-'))
try {
  const child = spawn(electron, [
    '--use-mock-keychain', `--user-data-dir=${profile}`,
    ...(process.platform === 'linux' ? ['--no-sandbox'] : []), fixture,
  ], { stdio: 'inherit', detached: true })
  const stop = () => {
    if (child.pid) {
      try { process.kill(-child.pid, 'SIGKILL') } catch (error) { if (error.code !== 'ESRCH') throw error }
    }
  }
  const timer = setTimeout(stop, 20_000)
  try {
    const [code, signal] = await once(child, 'close')
    assert.equal(code, 0, `Browser input proof exited with ${signal ?? code}`)
  } finally {
    clearTimeout(timer)
    stop()
  }
} finally {
  await rm(profile, { recursive: true, force: true })
}
