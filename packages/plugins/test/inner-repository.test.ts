import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { ExtensionKernel, setForgeEngine, type ForgeEngine } from '@harnessdesk/cordis-host'

import { checkpointPlugin, gitPlugin } from '../src/index.js'
import { git, innerRepository, personSettings } from './fixtures/inner-repository.js'

/** A repository inside the project is its own: the desk's Git tools say which commit it is on, and look no further. */

const kernelFor = async (t: TestContext, root: string, plugin: typeof gitPlugin): Promise<{ readonly kernel: ExtensionKernel; readonly run: (name: string, args?: unknown) => Promise<string> }> => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  kernel.setWorkspace({ root, branch: 'main' })
  await kernel.load(plugin)
  await new Promise((resolve) => setTimeout(resolve, 60))
  return {
    kernel,
    run: async (name, args = {}) => {
      const tool = kernel.list('tool').find((one) => one.name === name)
      assert.ok(tool, name)
      const said = await kernel.invokeTool(tool.id, args, { runtime: 'codex', sessionId: 'one' } as never)
      return said.ok && said.content[0]?.type === 'text' ? said.content[0].text : `!${said.ok ? '' : said.error}`
    },
  }
}

test('the Git tools never look for changes inside a repository in the project', async (t) => {
  const w = innerRepository(t)
  // The person's own settings may ask Git to show what changed inside.
  personSettings(t, join(w.base, 'home'), '[diff]\n\tsubmodule = diff\n[submodule]\n\trecurse = true\n[status]\n\tsubmoduleSummary = true\n')
  setForgeEngine({
    repository: async () => 'acme/widgets', publicationAllowed: async () => ({ ok: true }), seat: async () => null, record: async () => [],
  } as unknown as ForgeEngine)
  t.after(() => setForgeEngine(null))

  w.change()
  git(w.root, 'status', '--short')
  assert.ok(w.ran().includes('clean'), 'a plain status does look inside, so this project shows what it is meant to')

  const { kernel, run } = await kernelFor(t, w.root, gitPlugin)
  for (const [name, args] of [['git_status', {}], ['git_diff', {}], ['git_diff', { staged: true }], ['git_diff', { path: 'inner' }], ['git_log', {}], ['pr_create', { title: 'A', body: 'B' }]] as const) {
    w.change()
    await run(name, args)
    assert.deepEqual(w.ran(), [], `${name} ${JSON.stringify(args)}`)
  }
  w.change()
  assert.ok((await kernel.resolveContext({ runtime: 'codex', sessionId: 'one' } as never)).length > 0)
  assert.deepEqual(w.ran(), [], 'what every turn is told of the branch and its changes')

  // What it does say: the inner repository is on another commit, and the project's own changes.
  writeFileSync(join(w.root, 'a.txt'), 'two\n')
  assert.match(await run('git_status'), /^ ?M a\.txt$/m)
  assert.doesNotMatch(await run('git_status'), /inner/)
  git(w.inner, '-c', 'filter.own.clean=', '-c', 'core.fsmonitor=false', 'commit', '-qam', 'Moved')
  w.ran()
  assert.match(await run('git_status'), /^ ?M inner$/m)
  assert.match(await run('git_diff'), /^\+Subproject commit [0-9a-f]{40}$/m)
  assert.deepEqual(w.ran(), [])
})

test('a checkpoint of a project with a repository inside holds the project’s own files and never looks in there', async (t) => {
  const w = innerRepository(t)
  const { run } = await kernelFor(t, w.root, checkpointPlugin)
  const at = git(w.root, 'rev-parse', 'HEAD:inner')
  const shaOf = (said: string): string => /Checkpoint ([0-9a-f]{12}) recorded/.exec(said)?.[1] ?? assert.fail(said)

  w.change()
  assert.equal(shaOf(await run('create_checkpoint')), git(w.root, 'rev-parse', '--short=12', 'HEAD'), 'nothing of the project changed')
  assert.deepEqual(w.ran(), [])

  writeFileSync(join(w.root, 'a.txt'), 'two\n')
  writeFileSync(join(w.root, 'new.txt'), 'staged\n')
  git(w.root, 'add', 'new.txt')
  writeFileSync(join(w.root, 'new.txt'), 'and changed again\n')
  const status = git(w.root, 'status', '--porcelain', '--ignore-submodules=dirty')
  w.change()
  const sha = shaOf(await run('create_checkpoint', { note: 'before' }))
  assert.deepEqual(w.ran(), [])
  assert.equal(git(w.root, 'show', `${sha}:a.txt`), 'two')
  assert.equal(git(w.root, 'show', `${sha}:new.txt`), 'and changed again')
  assert.equal(git(w.root, 'rev-parse', `${sha}:inner`), at, 'the inner repository stays at the commit the project has for it')
  assert.equal(git(w.root, 'rev-parse', `${sha}^`), git(w.root, 'rev-parse', 'HEAD'))
  assert.equal(git(w.root, 'status', '--porcelain', '--ignore-submodules=dirty'), status, 'what is staged stays as it was')

  // The way back that the desk names works on it.
  writeFileSync(join(w.root, 'a.txt'), 'broken\n')
  git(w.root, 'restore', '--source', sha, '--', 'a.txt')
  assert.equal(readFileSync(join(w.root, 'a.txt'), 'utf8'), 'two\n')
})

test('a checkpoint holds the changes there are, or says that none was taken', async (t) => {
  const { root } = innerRepository(t)
  git(root, 'rm', '-qf', '--cached', 'inner')
  git(root, 'commit', '-qm', 'Without it')
  const { run } = await kernelFor(t, root, checkpointPlugin)
  const heldBy = async (path: string): Promise<string> => git(root, 'show', `${/Checkpoint ([0-9a-f]{12}) recorded/.exec(await run('create_checkpoint'))?.[1]}:${path}`)
  writeFileSync(join(root, 'a.txt'), 'two\n')
  assert.equal(await heldBy('a.txt'), 'two')

  // A file Git knows by name only is no reason to go without the others.
  writeFileSync(join(root, 'named.txt'), 'named\n')
  git(root, 'add', '-N', 'named.txt')
  assert.equal(await heldBy('a.txt'), 'two')

  git(root, 'add', '-A', '--', 'a.txt', 'named.txt')
  git(root, 'commit', '-qm', 'Ours')
  git(root, 'checkout', '-qb', 'other', 'HEAD^')
  writeFileSync(join(root, 'a.txt'), 'theirs\n')
  git(root, 'commit', '-qam', 'Theirs')
  assert.throws(() => git(root, 'merge', '-q', 'main'))
  assert.equal(await run('create_checkpoint'), '!No checkpoint was taken: this merge still has conflicts.')
  // Also where the desk is opened in a folder of the project that has none itself.
  mkdirSync(join(root, 'sub'), { recursive: true })
  const below = await kernelFor(t, join(root, 'sub'), checkpointPlugin)
  assert.equal(await below.run('create_checkpoint'), '!No checkpoint was taken: this merge still has conflicts.')

  // Two at once share what they write to, and each is taken.
  git(root, 'merge', '--abort')
  writeFileSync(join(root, 'a.txt'), 'three\n')
  for (const said of await Promise.all(Array.from({ length: 4 }, () => run('create_checkpoint')))) {
    assert.equal(git(root, 'show', `${/Checkpoint ([0-9a-f]{12}) recorded/.exec(said)?.[1] ?? assert.fail(said)}:a.txt`), 'three')
  }

  // Another Git command holds what is staged. That is no conflict.
  writeFileSync(join(root, '.git', 'index.lock'), '')
  assert.match(await run('create_checkpoint'), /^!No checkpoint was taken: Git could not read what is staged\. Another Git command may be at work/)
})
