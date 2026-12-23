import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
export function testIosControl({ platform = process.platform, run = spawnSync, log = console.log, required = false } = {}) {
  // Where this run is the proof, a Mac that cannot run the suite is a failure.
  const skip = (reason) => { if (required) throw new Error(`Swift simulator tests did not run: ${reason}`); log(`Skipping Swift simulator tests: ${reason}`) }
  if (platform !== 'darwin') return skip('macOS with Xcode 27 is required.')
  const version = run('xcodebuild', ['-version'], { encoding: 'utf8', timeout: 120000 })
  const major = Number(version.stdout?.match(/^Xcode (\d+)/m)?.[1] ?? 0)
  if (version.status !== 0 || major < 27) return skip('select Xcode 27 or newer.')
  const result = run('swift', ['test', '--package-path', 'packages/cordis-host/native/ios-control'], { encoding: 'utf8', timeout: 180000 })
  if (result.stdout) log(result.stdout)
  if (result.stderr) log(result.stderr)
  if (result.status !== 0) throw new Error('Swift simulator tests failed.')
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) testIosControl({ required: process.env.SWIFT_TESTS_REQUIRED === '1' })
