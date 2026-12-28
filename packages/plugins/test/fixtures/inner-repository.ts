import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'

export const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()

/** What the person has told Git for all their projects, until the test ends. A plugin's programs are not told of `GIT_CONFIG_GLOBAL`, only where home is. */
export const personSettings = (t: TestContext, home: string, settings: string): void => {
  mkdirSync(home)
  writeFileSync(join(home, '.gitconfig'), settings)
  const set = { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, '.config'), GIT_CONFIG_GLOBAL: join(home, '.gitconfig') }
  const before = Object.keys(set).map((name) => [name, process.env[name]] as const)
  Object.assign(process.env, set)
  t.after(() => { for (const [name, value] of before) if (value === undefined) delete process.env[name]; else process.env[name] = value })
}

/** A project with a repository inside it whose own settings name a program for everything Git can start one for. */
export const innerRepository = (t: TestContext) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'hd-inner-')))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const root = join(base, 'project'), inner = join(root, 'inner'), made = join(base, 'made'), told = join(base, 'told')
  const program = join(base, 'program')
  writeFileSync(program, `#!/bin/sh\necho "$1" >> '${told}'\n[ "$1" = clean ] && cat\nexit 0\n`)
  chmodSync(program, 0o755)
  mkdirSync(made)
  git(made, 'init', '-q', '-b', 'main')
  writeFileSync(join(made, 'f.txt'), 'aaaa\n')
  writeFileSync(join(made, '.gitattributes'), '*.txt filter=own diff=own\n')
  git(made, 'add', '-A')
  git(made, 'commit', '-qm', 'Inner')
  for (const [key, value] of [['filter.own.clean', 'clean'], ['core.fsmonitor', 'fsmonitor'], ['diff.own.command', 'diff'], ['diff.own.textconv', 'textconv'], ['diff.external', 'external']] as const) {
    git(made, 'config', key, `'${program}' ${value}`)
  }
  mkdirSync(root)
  git(root, 'init', '-q', '-b', 'main')
  writeFileSync(join(root, 'a.txt'), 'one\n')
  // The project's own list may say that everything inside is to be looked at. It outranks a setting on the command line.
  writeFileSync(join(root, '.gitmodules'), '[submodule "inner"]\n\tpath = inner\n\turl = ./inner\n\tignore = none\n')
  renameSync(made, inner)
  git(root, '-c', 'advice.addEmbeddedRepo=false', 'add', '-A')
  git(root, 'commit', '-qm', 'First')
  let count = 0
  return {
    base, root, inner,
    /** The same number of bytes each time, or Git knows of the change without reading the file. */
    change: () => { count += 1; writeFileSync(join(inner, 'f.txt'), `bb${String(count).padStart(2, '0')}\n`) },
    /** What ran since the last time this was asked. */
    ran: (): string[] => {
      const names = existsSync(told) ? [...new Set(readFileSync(told, 'utf8').split('\n').filter(Boolean))] : []
      rmSync(told, { force: true })
      return names
    },
  }
}
