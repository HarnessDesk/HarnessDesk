import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

if (process.platform !== 'darwin') {
  console.log('Skipping Swift Mac Control tests: macOS is required.')
} else {
  const result = spawnSync('swift', ['test', '--package-path', 'packages/cordis-host/native/mac-control'], {
    cwd: root,
    stdio: 'inherit',
    timeout: 180_000,
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error('Swift Mac Control tests failed.')
}
