import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { ExtensionKernel } from '@harnessdesk/cordis-host'

import { withoutProjectFilters } from '../src/git-read.js'
import { checkpointPlugin, gitPlugin } from '../src/index.js'
import { git, personSettings } from './fixtures/inner-repository.js'

/** A filter is a program Git passes a file through. The desk's Git tools use the ones a person set up for all their projects, and none a project set up for itself. */

const SCOPE = { runtime: 'codex', sessionId: 'one' } as never

/** A project whose `.dat` files go through the filter `own`, which it sets up itself in `where`, and the person too if `persons`. */
const project = async (t: TestContext, where: 'local' | 'included' | 'worktree', persons: string) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'hd-filter-')))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const root = join(base, 'project'), told = join(base, 'told'), program = join(base, 'program')
  writeFileSync(program, `#!/bin/sh\necho "$1" >> '${told}'\ntr a-z A-Z\n`)
  chmodSync(program, 0o755)
  personSettings(t, join(base, 'home'), persons.replaceAll('PROGRAM', `'${program}' person`))
  mkdirSync(root)
  git(root, 'init', '-q', '-b', 'main')
  writeFileSync(join(root, '.gitattributes'), '*.dat filter=own\n')
  writeFileSync(join(root, 'a.txt'), 'one\n')
  writeFileSync(join(root, 'a.dat'), 'AAAA\n')
  // Git reads a file again that is as new as its own list.
  utimesSync(join(root, 'a.dat'), 1, 1)
  git(root, 'add', '-A')
  git(root, 'commit', '-qm', 'First')
  const theirs = join(base, 'theirs')
  if (where === 'included') git(root, 'config', 'include.path', theirs)
  if (where === 'worktree') git(root, 'config', 'extensions.worktreeConfig', 'true')
  const at = where === 'included' ? ['--file', theirs] : where === 'worktree' ? ['--worktree'] : []
  for (const variable of ['clean', 'smudge']) git(root, 'config', ...at, `filter.own.${variable}`, `'${program}' project`)
  git(root, 'config', ...at, 'filter.own.required', 'true')
  rmSync(told, { force: true })

  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  kernel.setWorkspace({ root, branch: 'main' })
  for (const plugin of [gitPlugin, checkpointPlugin]) await kernel.load(plugin)
  await new Promise((resolve) => setTimeout(resolve, 60))
  let count = 0
  return {
    root, kernel,
    /** The same number of bytes each time, or Git knows of the change without reading the file. */
    change: () => { count += 1; writeFileSync(join(root, 'a.dat'), `b${String(count).padStart(3, '0')}\n`) },
    ran: (): string[] => {
      const names = existsSync(told) ? [...new Set(readFileSync(told, 'utf8').split('\n').filter(Boolean))] : []
      rmSync(told, { force: true })
      return names
    },
    call: async (name: string, args: unknown = {}): Promise<string> => {
      const said = await kernel.invokeTool(kernel.list('tool').find((one) => one.name === name)!.id, args, SCOPE)
      return said.ok && said.content[0]?.type === 'text' ? said.content[0].text : `!${said.ok ? '' : said.error}`
    },
  }
}
const shaOf = (said: string): string => /Checkpoint ([0-9a-f]{12}) recorded/.exec(said)?.[1] ?? assert.fail(said)

for (const where of ['local', 'included', 'worktree'] as const) test(`no Git tool uses a filter that only the project set up (${where})`, async (t) => {
  const w = await project(t, where, '')
  writeFileSync(join(w.root, 'a.txt'), 'two\n')
  assert.equal(git(w.root, 'show', `${shaOf(await w.call('create_checkpoint'))}:a.txt`), 'two', 'a filter no changed file needs is in nobody’s way')
  assert.deepEqual(w.ran(), [])

  w.change()
  git(w.root, 'status', '--short')
  assert.deepEqual(w.ran(), ['project'], 'a plain status does use it, so this project shows what it is meant to')

  for (const [name, args] of [['git_status', {}], ['git_diff', {}], ['git_diff', { path: 'a.dat' }], ['git_log', {}]] as const) {
    w.change()
    assert.match(await w.call(name, args), name === 'git_log' ? /First/ : /a\.dat/)
    assert.deepEqual(w.ran(), [], `${name} ${JSON.stringify(args)}`)
  }
  w.change()
  assert.ok((await w.kernel.resolveContext(SCOPE)).length > 0)
  assert.deepEqual(w.ran(), [], 'what every turn is told of the branch and its changes')

  // A file kept without its filter would come back as another file.
  assert.equal(await w.call('create_checkpoint'),
    '!No checkpoint was taken: Git could not pass a changed file through its filter. A filter that only the project’s own settings name is not used here: set it up for all your projects (for Git LFS, git lfs install).')
  assert.deepEqual(w.ran(), [])
})

test('a filter the person set up for all their projects is used, whatever the project says of it', async (t) => {
  const w = await project(t, 'local', '[filter "own"]\n\tclean = "PROGRAM"\n\trequired\n')
  for (const name of ['git_status', 'git_diff']) {
    w.change()
    assert.match(await w.call(name), /a\.dat/)
    assert.deepEqual(w.ran(), ['person'], name)
  }
  // What Git keeps of this file is what the filter makes of it: nothing changed.
  writeFileSync(join(w.root, 'a.dat'), 'aaaa\n')
  assert.doesNotMatch(await w.call('git_status'), /a\.dat/)
  w.change()
  const sha = shaOf(await w.call('create_checkpoint'))
  assert.match(git(w.root, 'show', `${sha}:a.dat`), /^B\d{3}$/)
  assert.deepEqual(w.ran(), ['person'])
})

test('a project’s filter is said again in the person’s words, or as nothing', () => {
  const said = (keeps: boolean, ...settings: readonly (readonly [string, string])[]): readonly string[] =>
    withoutProjectFilters(settings.map(([scope, setting]) => `${scope}\0${setting}\0`).join(''), keeps).filter((one) => one !== '-c')
  assert.deepEqual(said(false), [])
  assert.deepEqual(said(true, ['system', 'filter.lfs.clean\ngit-lfs clean -- %f'], ['global', 'filter.lfs.required\ntrue']), [])
  assert.deepEqual(said(true, ['local', 'filter.a.b.clean\ncat'], ['local', 'filter.a.b.process\ncat']), ['filter.a.b.clean=', 'filter.a.b.process=', 'filter.a.b.required=true'])
  assert.deepEqual(said(false, ['local', 'filter.a.b.clean\ncat']), ['filter.a.b.clean=', 'filter.a.b.required=false'])
  // The last word of the person counts, and one without a value is a yes.
  assert.deepEqual(said(true, ['system', 'filter.a.clean\none'], ['global', 'filter.a.clean\ntwo'], ['global', 'filter.a.required'], ['worktree', 'filter.a.clean\ncat']),
    ['filter.a.clean=two', 'filter.a.required=true'])
  assert.deepEqual(said(true, ['global', 'filter.a.clean\ntwo'], ['local', 'filter.a.required\ntrue']), ['filter.a.required=false'])
  // Git goes by `process` before `clean`, and cannot be told that there is none.
  assert.deepEqual(said(true, ['global', 'filter.a.clean\ntwo'], ['local', 'filter.a.process\ncat']), ['filter.a.process=', 'filter.a.required=true'])
  // Where Git would have kept the file as it is anyway, nothing is lost by keeping it so.
  assert.deepEqual(said(true, ['local', 'filter.a.smudge\ncat']), ['filter.a.smudge=', 'filter.a.required=false'])
  // Where Git would have refused the file, it still does.
  assert.deepEqual(said(true, ['local', 'filter.a.smudge\ncat'], ['local', 'filter.a.required\ntrue']), ['filter.a.smudge=', 'filter.a.required=true'])
  assert.deepEqual(said(true, ['global', 'filter.a.required\ntrue'], ['local', 'filter.a.smudge\ncat']), ['filter.a.smudge=', 'filter.a.required=true'])
  assert.deepEqual(said(true, ['local', 'filter.a.required\nfalse']), ['filter.a.required=false'])
  assert.deepEqual(said(true, ['local', 'filter.a.clean\n']), ['filter.a.clean=', 'filter.a.required=false'])
  assert.throws(() => said(false, ['local', 'filter.a=b.clean\ncat']), /this project has a filter named a=b, which cannot be left out/)
})
