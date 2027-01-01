import { spawnSync } from 'node:child_process'
import type { GitReader } from '@harnessdesk/protocol/git-steer'

/**
 * Asks the real Git, as the command itself will find it: in its folder, with
 * its settings. `GIT_CONFIG` moves what `git config` reads and nothing else
 * Git does, so it is left out, and so is tracing, which would print between
 * the answers.
 */
export const gitReader = (git: string | undefined, environment: NodeJS.ProcessEnv = process.env): GitReader => args => {
  const absent = { code: 127, stdout: '', stderr: '' }
  if (!git) return absent
  const env = Object.fromEntries(Object.entries(environment).filter(([name]) => name !== 'GIT_CONFIG' && !name.startsWith('GIT_TRACE')))
  const done = spawnSync(git, [...args], { encoding: 'utf8', env, timeout: 5000, maxBuffer: 2 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })
  if ((done.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') return absent
  return done.error || done.status === null ? undefined : { code: done.status, stdout: done.stdout, stderr: done.stderr }
}
