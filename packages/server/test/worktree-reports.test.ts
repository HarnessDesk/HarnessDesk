import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { describe, test } from 'node:test'

import { clearLanes, lookAtLanes, type LeftoversPort } from '../src/goals/leftovers.js'
import { worktreeContents, WorktreeHeldError } from '../src/worktree-contents.js'
import { WorktreeAsideError } from '../src/worktree-removal.js'
import { create, remove } from '../src/worktree.js'
import { DATA, hashed, LAST_RUN, LEFT, PAGE, REPORT, RESULTS, SHELL } from './fixtures/playwright-report.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { exists, fixture, git, PACKAGES, put } from './fixtures/tidy-desk.js'
import { tempDir } from './scratch.js'

/* A test report nobody needs goes to the Trash with its worktree, and nothing anybody wrote is taken for one. */

const bin = () => {
  const root = realpathSync(tempDir('hd-trash-')), moved: string[] = []
  return { root, moved, trash: async (path: string): Promise<void> => { moved.push(path); renameSync(path, join(root, basename(path))) } }
}
/** A project whose `output/` Git ignores, and a worktree of ours with these files. */
const checkout = async (files: Readonly<Record<string, string>>, ignored = 'output/\n.env\n') => {
  const base = realpathSync(tempDir('hd-reports-')), repo = join(base, 'repo'), stateDir = join(base, 'home')
  mkdirSync(repo)
  git(repo, 'init', '-q', '-b', 'main')
  await put(repo, { '.gitignore': ignored, 'package.json': '{}' })
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'Start')
  const { path, branch } = await create(repo, { name: 'work', stateDir })
  await put(path, files)
  return { repo, stateDir, path, branch: branch! }
}
const look = (path: string) => worktreeContents(path, { trash: true })

describe('what counts as a test report', { concurrency: 2 }, () => {
  test('the two files of the real case do, and an empty folder beside them changes nothing', async () => {
    const { path } = await checkout(LEFT)
    for (const empty of [`${RESULTS}/empty`, `${REPORT}/data`]) mkdirSync(join(path, empty))
    const read = await look(path)
    assert.deepEqual([read.holds, read.reports, read.output, read.own], ['output', ['output/'], [], []])
    const asked = await worktreeContents(path)
    assert.deepEqual([asked.holds, asked.own], ['own', ['output/']], 'where there is no Trash to put it in, it is the person’s as before')
  })

  test('a failed run’s list does, with the ids of its tests', async () => {
    const id = 'bf424c5643774ce7b5da-3b4f78c364806e29ed4d'
    const { path } = await checkout({ 'output/.last-run.json': JSON.stringify({ status: 'failed', failedTests: [id] }, undefined, 2) })
    assert.deepEqual((await look(path)).reports, ['output/'])
  })

  const NOTE = `${REPORT}/notes.md`, INDEX = `${REPORT}/index.html`, RUN = `${RESULTS}/.last-run.json`
  const PICTURE = `${REPORT}/data/${hashed('picture', '.png')}`
  for (const [what, files, named] of [
    ['a note beside the report', { [NOTE]: 'mine' }, NOTE],
    ['a note in a folder above it', { 'output/notes.md': 'mine' }, 'output/notes.md'],
    ['a page without the mark', { [INDEX]: '<!doctype html><title>Playwright Test Report</title>' }, INDEX],
    ['the page before its data was written', { [INDEX]: SHELL }, INDEX],
    ['a note in the page’s own code', { [INDEX]: PAGE.replace('<script type="module">', '<script type="module">/* mine */') }, INDEX],
    ['a note after its data', { [INDEX]: `${PAGE}\n<!-- mine -->` }, INDEX],
    ['a note in place of its data', { [INDEX]: SHELL + DATA.replace(/base64,.*</, 'base64,bWluZQ==<') }, INDEX],
    ['a picture in the report’s data, under the hash of its content', { [PICTURE]: 'picture' }, PICTURE],
    ['a file in data with a name of its own', { [`${REPORT}/data/plan.md`]: 'mine' }, `${REPORT}/data/plan.md`],
    ['a list with something added', { [RUN]: JSON.stringify({ status: 'passed', failedTests: [], note: 'mine' }, undefined, 2) }, RUN],
    ['a list with words for a test', { [RUN]: JSON.stringify({ status: 'failed', failedTests: ['look at this'] }, undefined, 2) }, RUN],
    ['a list somebody put in order', { [RUN]: `${LAST_RUN}\n` }, RUN],
    ['a picture a test attached', { [`${RESULTS}/a-test/before.png`]: 'picture' }, `${RESULTS}/a-test/before.png`],
    ['settings', { 'output/.env': 'KEY=one' }, 'output/.env'],
    ['a database', { [`${RESULTS}/app.sqlite`]: 'rows' }, `${RESULTS}/app.sqlite`],
  ] as const) test(`${what} keeps it all, and is named`, async () => {
    const { path } = await checkout({ ...LEFT, ...files })
    const read = await look(path)
    assert.deepEqual([read.holds, read.reports ?? [], read.own], ['own', [], [named]])
  })

  test('links and repositories keep it all', async () => {
    const linked = await checkout(LEFT)
    symlinkSync(join(linked.repo, 'package.json'), join(linked.path, REPORT, 'linked.json'))
    assert.deepEqual((await look(linked.path)).own, [`${REPORT}/linked.json`])
    const folder = await checkout(LEFT)
    symlinkSync(folder.repo, join(folder.path, REPORT, 'data'))
    assert.deepEqual((await look(folder.path)).own, [`${REPORT}/data`])
    const whole = await checkout({}, 'output\n'), elsewhere = await checkout(LEFT)
    symlinkSync(join(elsewhere.path, 'output'), join(whole.path, 'output'))
    assert.deepEqual((await look(whole.path)).own, ['output'])
    const nested = await checkout(LEFT)
    mkdirSync(join(nested.path, REPORT, 'data/clone'), { recursive: true })
    git(join(nested.path, REPORT, 'data/clone'), 'init', '-q')
    const read = await look(nested.path)
    assert.deepEqual([read.own, read.repository], [[`${REPORT}/data/clone/`], true])
    const beside = await checkout(LEFT)
    mkdirSync(join(beside.path, 'output/clone'))
    git(join(beside.path, 'output/clone'), 'init', '-q')
    assert.deepEqual(await look(beside.path).then(({ own, repository }) => [own, repository]), [['output/clone/'], true])
    const around = await checkout(LEFT)
    git(join(around.path, 'output/playwright'), 'init', '-q')
    assert.deepEqual((await look(around.path)).own, ['output/'], 'a report inside somebody’s repository is theirs')
  })

  test('a tracked file inside the ignored folder keeps it all', async () => {
    for (const kept of [`${RESULTS}/kept.txt`, `${REPORT}/kept.txt`, 'output/kept.txt']) {
      const { path } = await checkout({ ...LEFT, [kept]: 'tracked' })
      git(path, 'add', '-f', kept); git(path, 'commit', '-qm', 'Keep')
      const read = await look(path)
      assert.deepEqual([read.holds, read.reports ?? []], ['own', []], kept)
    }
  })

  test('a report Git does not ignore is work', async () => {
    const { path } = await checkout(LEFT, '.env\n')
    const read = await look(path)
    assert.deepEqual([read.holds, read.changed, read.reports ?? []], ['own', ['output/'], []])
  })

  test('one that cannot be read stays, and that is said', async t => {
    if (process.getuid?.() === 0) return t.skip('root reads everything')
    const { path } = await checkout(LEFT)
    chmodSync(join(path, REPORT, 'index.html'), 0)
    const read = await look(path)
    assert.deepEqual([read.holds, read.reason], ['unknown', `${REPORT}/index.html could not be read`])
  })
})

describe('the way to the Trash', { concurrency: 2 }, () => {
  test('a file added between the look and the removal keeps it all, and nothing went', async () => {
    const { path, stateDir } = await checkout(LEFT), { trash, moved } = bin()
    await assert.rejects(remove(path, { stateDir, onlyOutput: true, trash, judged: async () => { writeFileSync(join(path, REPORT, 'notes.md'), 'mine') } }),
      (error: unknown) => error instanceof WorktreeHeldError && error.message === `The worktree was kept, because it holds ${REPORT}/notes.md.`)
    assert.deepEqual(moved, [])
    assert.equal(readFileSync(join(path, REPORT, 'index.html'), 'utf8'), PAGE)
  })

  test('a Trash that refuses, or says it took what is still there, leaves everything', async () => {
    for (const [trash, why] of [
      [async () => { throw new Error('No Trash on this disk.') }, 'No Trash on this disk'], [async () => {}, 'it is still there'],
    ] as const) {
      const { path, repo, branch, stateDir } = await checkout({ ...LEFT, ...{ 'package.json': '{}' } })
      await assert.rejects(remove(path, { stateDir, onlyOutput: true, trash }),
        { message: `The worktree was kept, because its test report (output/) could not be moved to the Trash: ${why}.` })
      for (const [file, text] of Object.entries(LEFT)) assert.equal(readFileSync(join(path, file), 'utf8'), text)
      assert.equal(git(path, 'symbolic-ref', '--short', 'HEAD'), branch)
      assert.match(git(repo, 'worktree', 'list'), new RegExp(basename(path)))
      assert.equal(git(path, 'status', '--porcelain'), '')
    }
  })

  test('a Trash that takes the first report and refuses the second says where the first is', async () => {
    const { path, stateDir } = await checkout({ 'playwright-report/index.html': PAGE, 'test-results/.last-run.json': LAST_RUN }, 'playwright-report/\ntest-results/\n')
    const { root, trash } = bin()
    await assert.rejects(remove(path, { stateDir, onlyOutput: true, trash: async at => { if (at.endsWith('test-results')) throw new Error('Full.'); await trash(at) } }),
      { message: 'The worktree was kept, because its test report (test-results/) could not be moved to the Trash: Full. playwright-report/ is in the Trash.' })
    assert.equal(readFileSync(join(root, 'playwright-report/index.html'), 'utf8'), PAGE)
    assert.equal(readFileSync(join(path, 'test-results/.last-run.json'), 'utf8'), LAST_RUN)
  })

  test('a report made again while the Trash took it is not called one it refused', async () => {
    const { path, stateDir } = await checkout(LEFT), { root, trash } = bin()
    await assert.rejects(remove(path, { stateDir, onlyOutput: true, trash: async at => { await trash(at); mkdirSync(at); writeFileSync(join(at, 'late.log'), 'a line') } }),
      { message: 'The worktree was kept, because its test report (output/) is in the Trash, and a new output/ stands there.' })
    assert.equal(readFileSync(join(root, REPORT, 'index.html'), 'utf8'), PAGE)
    assert.equal(readFileSync(join(path, 'output/late.log'), 'utf8'), 'a line')
  })

  test('a folder that cannot go back says what is in it, and what the Trash has', async () => {
    const { path, stateDir } = await checkout(LEFT), { trash, moved } = bin()
    await assert.rejects(remove(path, { stateDir, onlyOutput: true, trash, assertUnused: () => { if (moved.length) { mkdirSync(path); writeFileSync(join(path, 'other.txt'), 'other'); throw new Error('A conversation uses it.') } } }),
      (error: unknown) => {
        assert.ok(error instanceof WorktreeAsideError)
        assert.equal(existsSync(join(error.folder, 'package.json')), true)
        assert.doesNotMatch(error.message, /All its files/)
        assert.ok(error.message.endsWith(` Its files are in ${error.folder}. output/ is in the Trash.`), error.message)
        return true
      })
  })

  test('what goes wrong after the Trash took it says so too', async () => {
    const { path, stateDir } = await checkout(LEFT), { trash, moved } = bin()
    await assert.rejects(remove(path, { stateDir, onlyOutput: true, trash, assertUnused: () => { if (moved.length) throw new Error('A conversation uses it.') } }),
      { message: 'The worktree was kept, because it could not be removed: A conversation uses it. output/ is in the Trash.' })
    assert.equal(existsSync(join(path, 'package.json')), true)
  })
})

test('Archive puts the report in the Trash and says so, and Undo brings the worktree back without it', async t => {
  const { root, trash } = bin(), { host, open, state } = await fixture(t, undefined, trash)
  const { tree, chat } = await open('Tested', LEFT)
  assert.deepEqual(await host.call('session/archive', { ...chat, archived: true }), {
    went: 'Its worktree was removed; the branch stays. Its test report (output/) is in the Trash.',
    worktree: { folder: 'removed', branch: tree.branch, reports: ['output/'] } })
  assert.equal(await exists(tree.path), false)
  for (const [file, text] of Object.entries(LEFT)) assert.equal(readFileSync(join(root, file), 'utf8'), text)
  assert.equal(await state(chat), 'removed')
  await host.call('session/archive', { ...chat, archived: false })
  assert.equal(await exists(join(tree.path, 'tracked.txt')), true)
})

test('with packages both are said, and without a Trash the worktree stays', async t => {
  await t.test('both', async t => {
    const { trash, moved } = bin(), { host, open } = await fixture(t, undefined, trash)
    const { chat } = await open('Both', { ...PACKAGES, ...LEFT })
    assert.equal((await host.call('session/archive', { ...chat, archived: true }))?.went,
      'Its worktree was removed with its packages and build output; the branch stays. Its test report (output/) is in the Trash.')
    assert.deepEqual(moved.map(path => basename(path)), ['output'], 'packages are deleted, as before')
  })
  await t.test('no Trash', async t => {
    const { host, open } = await fixture(t), { tree, chat } = await open('Tested', LEFT)
    assert.match((await host.call('session/archive', { ...chat, archived: true }))?.warning ?? '', /because it holds output\/\./)
    assert.equal(await exists(join(tree.path, REPORT, 'index.html')), true)
  })
})

for (const verb of ['archive', 'delete'] as const) test(`a phone and a browser are not shown what went to the Trash, so ${verb} from there leaves the report`, async t => {
  const { trash, moved } = bin(), { host, open, state } = await fixture(t, new FakeRuntime({ capabilities: { archiveHistory: false, deleteHistory: 'trash' } }), trash)
  const { tree, chat } = await open('Tested', LEFT), id = `${chat.runtime}:${chat.sessionId}`
  const answer = verb === 'archive' ? await host.call('workspace/session/archive', { id, archived: true }) : await host.call('workspace/session/delete', { id })
  assert.match((answer as { warning?: string } | null)?.warning ?? '', /worktree was kept, because it holds output\/\./)
  assert.deepEqual(moved, [])
  assert.equal(readFileSync(join(tree.path, REPORT, 'index.html'), 'utf8'), PAGE)
  if (verb === 'delete') return
  assert.equal(await state(chat), 'kept')
  assert.deepEqual((await host.call('session/keptWorktreeReview', chat)).reports, ['output/'], 'Archive on the computer offers it')
  const plain = await open('Packages', PACKAGES)
  await host.call('workspace/session/archive', { id: `${plain.chat.runtime}:${plain.chat.sessionId}`, archived: true })
  assert.equal(await exists(plain.tree.path), false, 'packages go from there as before')
})

test('a worktree that stays names the report the Trash took before it refused the next', async t => {
  const { trash } = bin(), { host, open, repo } = await fixture(t, undefined, async path => { if (path.endsWith('test-results')) throw new Error('Full.'); await trash(path) })
  await put(repo, { '.gitignore': 'playwright-report/\ntest-results/\n' })
  git(repo, 'commit', '-qam', 'Ignore')
  const { tree, chat } = await open('Tested', { 'playwright-report/index.html': PAGE, 'test-results/.last-run.json': LAST_RUN })
  assert.deepEqual((await host.call('session/archive', { ...chat, archived: true }))?.worktree, { folder: 'stays', branch: tree.branch, reports: ['playwright-report/'] })
})

test('a refusal is what Archive says, and the batch names the report before it takes it', async t => {
  let full = true
  const { root, trash } = bin(), { host, open, state } = await fixture(t, undefined, async path => { if (full) throw new Error('No Trash on this disk.'); await trash(path) })
  const { tree, chat } = await open('Tested', LEFT)
  assert.equal((await host.call('session/archive', { ...chat, archived: true }))?.warning,
    'The session’s worktree was kept, because its test report (output/) could not be moved to the Trash: No Trash on this disk. Check it in Archive on the computer before deleting it.')
  assert.equal(await state(chat), 'kept')
  const review = await host.call('session/keptWorktreeReview', chat)
  assert.deepEqual([review.own, review.reports], [[], ['output/']])
  full = false
  await put(tree.path, { [`${RESULTS}/.last-run.json`]: LAST_RUN.replace('passed', 'failed') })
  await assert.rejects(host.call('session/discardIgnoredWorktree', { ...chat, stamp: review.stamp! }), /Review it again/, 'a report that changed is not the one that was shown')
  const { stamp } = await host.call('session/keptWorktreeReview', chat)
  await host.call('session/discardIgnoredWorktree', { ...chat, stamp: stamp! })
  assert.equal(await exists(tree.path), false)
  assert.equal(await exists(join(root, REPORT, 'index.html')), true)
})

test('a wrap names the report of a lane before it goes, and keeps the lane without a Trash', async () => {
  const { repo, stateDir, path, branch } = await checkout(LEFT), { trash } = bin()
  const lane = { id: 'a', goal: 'g1', seat: 'seat-a', cwd: path, branch, ports: { start: 30000, end: 30019 }, browserProfile: null, state: 'retained', createdAt: 1 } as const
  const port: LeftoversPort = { stateDir, trash: true, keepsWorktrees: () => false, dropBranches: async () => new Set() }
  const before = await lookAtLanes(repo, [lane], ['main'], port)
  assert.deepEqual([before.reports, before.kept.filter(({ what }) => what === 'worktree')], [['output/'], []])
  const without = await lookAtLanes(repo, [lane], ['main'], { ...port, trash: false })
  assert.deepEqual([without.reports, without.kept.filter(({ what }) => what === 'worktree').map(({ why }) => why)], [undefined, ['files that are nowhere else']])
  await remove(path, { stateDir, onlyOutput: true, trash })
  assert.deepEqual((await clearLanes(repo, [lane], { into: ['main'], branches: before.branches }, port)).filter(({ what }) => what === 'worktree'), [])
  assert.equal(existsSync(dirname(join(path, 'package.json'))), false)
})
