import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import type { TestContext } from 'node:test'

/** How the stand-in ends a command it fails: as Git says it cannot, or as one that was stopped for taking too long. */
export const REFUSES = 'exit 128'
export const NEVER_ANSWERS = 'kill -TERM $$'

/**
 * A `git` first on the PATH that does `then` for one command and is the real one for every other, until the returned
 * function puts the PATH back (the test's end does it otherwise). Not on Windows: it is a shell script.
 */
export const failingGit = async (t: TestContext, command: string, then: string): Promise<() => Promise<void>> => {
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
  const shim = await mkdtemp(join(tmpdir(), 'hd-failing-git-'))
  await writeFile(join(shim, 'git'), `#!/bin/sh\nfor arg in "$@"; do [ "$arg" = ${command} ] && { ${then}; }; done\nexec "${real}" "$@"\n`, { mode: 0o755 })
  const path = process.env.PATH
  process.env.PATH = `${shim}${delimiter}${path}`
  const restore = async (): Promise<void> => {
    process.env.PATH = path
    await rm(shim, { recursive: true, force: true })
  }
  t.after(restore)
  return restore
}
