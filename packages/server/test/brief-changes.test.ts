import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'

import { SessionIndex } from '../src/session-index.js'
import { readTaskStart, sinceStart } from '../src/task-start.js'
import { halt, start, type Harness } from './fixtures/harness.js'
import { TunedFake } from './fixtures/tuned-runtime.js'

/** A task's changes are the ones made since it began. What lay changed in the folder before is the person's, and is not told as the task's. */

async function rig(t: TestContext) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'hd-brief-changes-')))
  const home = join(base, 'home'), work = join(base, 'work')
  await mkdir(join(work, 'draft'), { recursive: true }); await mkdir(home)
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', ...args], { cwd: work, stdio: 'pipe', encoding: 'utf8' })
  const write = (path: string, text: string) => writeFile(join(work, path), text)
  for (const name of ['clean', 'mine', 'both', 'undone']) await write(`${name}.txt`, 'first\n')
  git('init', '-q', '-b', 'main'); git('add', '.'); git('commit', '-qm', 'First')
  const agents: TunedFake[] = []
  let on: Harness | null = null
  const up = async () => {
    const agent = new TunedFake()
    agents.push(agent)
    on = await start({ catalogRefreshMs: 0 }, home, agent)
    return { host: on.host, agent }
  }
  const down = async () => { const was = on; on = null; if (was) await halt(was) }
  t.after(async () => { await down(); await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) })
  const desk = await up()
  const begin = async (more: object = {}) => {
    const { run } = await desk.host.call('brief/start', { brief: 'Change it', cwd: work, mode: 'read', ...more } as never) as { run: string }
    return { run, done: () => desk.agent.opened.at(-1)!.session.answer('Done.') }
  }
  /** What the person had lying there. */
  const mess = async () => {
    await write('notes.txt', 'the person’s\n'); await write('draft/plan.md', 'one\n'); await write('temp.txt', 'temp\n')
    await write('mine.txt', 'first\nthe person’s\n'); await write('both.txt', 'first\nthe person’s\n'); await write('undone.txt', 'the person’s\n')
    await write('staged.txt', 'staged\n'); git('add', 'staged.txt')
    await symlink('clean.txt', join(work, 'link'))
  }
  return { desk, up, down, work, git, write, begin, mess }
}
const names = (changes: { files: readonly { path: string }[] }) => changes.files.map(file => file.path).sort()

test('a task’s changes leave out what already lay there, and name what both changed without showing it', async t => {
  const { desk, up, down, work, git, write, begin, mess } = await rig(t)
  await mess()
  const { run, done } = await begin()
  const nothing = await desk.host.call('brief/changes', { run })
  assert.deepEqual(nothing, { run, files: [] }, 'nothing is the task’s while it has done nothing')
  await write('made.txt', 'made\n'); await write('clean.txt', 'first\nthe task’s\n')
  await write('committed.txt', 'committed\n'); git('add', 'committed.txt'); git('commit', '-qm', 'The task’s', '--', 'committed.txt')
  await write('draft/plan.md', 'one\ntwo\n'); await write('both.txt', 'first\nthe person’s\nthe task’s\n')
  await rm(join(work, 'temp.txt')); git('checkout', '-q', '--', 'undone.txt')
  done()
  const expected = { files: ['clean.txt', 'committed.txt', 'made.txt'], earlier: ['both.txt', 'draft/plan.md', 'temp.txt', 'undone.txt'] }
  const changes = await desk.host.call('brief/changes', { run })
  assert.deepEqual({ files: names(changes), earlier: changes.earlier }, expected)
  assert.equal(changes.files.find(file => file.path === 'clean.txt')?.diff, '@@ -1 +1,2 @@\n first\n+the task’s')
  assert.doesNotMatch(JSON.stringify(changes), /the person’s/)
  assert.equal(changes.truncated, undefined)
  // What lay there is still known when the desk was closed in between.
  await down()
  const again = await up()
  const later = await again.host.call('brief/changes', { run })
  assert.deepEqual({ files: names(later), earlier: later.earlier }, expected)
})

test('a file the task moved is known by what lay there before, and what the person had in it is not told as the task’s', async t => {
  const { desk, work, git, write, begin, mess } = await rig(t)
  const long = Array.from({ length: 30 }, (_, line) => `line ${line}\n`).join('')
  await write('long.txt', long); await write('plain.txt', long.replaceAll('line', 'word'))
  git('add', '.'); git('commit', '-qm', 'Long ones')
  await mess()
  await write('long.txt', `${long}the person’s\n`)
  const { run, done } = await begin()
  git('mv', 'long.txt', 'moved.txt'); git('mv', 'plain.txt', 'plain-moved.txt')
  await rename(join(work, 'notes.txt'), join(work, 'draft', 'notes.txt'))
  await write('made.txt', 'made\n')
  done()
  const changes = await desk.host.call('brief/changes', { run })
  assert.doesNotMatch(JSON.stringify(changes.files), /the person’s/)
  assert.deepEqual({ files: names(changes), earlier: changes.earlier }, { files: ['made.txt', 'plain-moved.txt'], earlier: ['draft/notes.txt', 'long.txt', 'moved.txt', 'notes.txt'] })
})

test('a message that goes on with a task does not begin it anew', async t => {
  const { desk, write, begin, mess } = await rig(t)
  await mess()
  const first = await begin()
  await write('made.txt', 'made\n')
  first.done()
  await desk.host.call('brief/start', { brief: 'And this', continue: first.run } as never)
  desk.agent.opened.at(-1)!.session.answer('Done too.')
  assert.deepEqual(names(await desk.host.call('brief/changes', { run: first.run })), ['made.txt'])
})

test('of a task from before this was kept, a file Git has not seen is named and not shown, unless it was made since', async t => {
  t.mock.method(SessionIndex.prototype, 'rememberTaskStart', () => {})
  const { desk, write, begin, mess } = await rig(t)
  await mess()
  await new Promise(resolve => setTimeout(resolve, 30))
  // The scripted agent does not say when it opened a conversation; a real one does.
  const { run, done } = await begin()
  await new Promise(resolve => setTimeout(resolve, 30))
  await write('made.txt', 'made\n')
  done()
  const changes = await desk.host.call('brief/changes', { run })
  assert.ok(changes.earlier?.includes('notes.txt') && changes.earlier.includes('draft/plan.md'), JSON.stringify(changes))
  assert.ok(names(changes).includes('made.txt') && !names(changes).includes('notes.txt'), JSON.stringify(names(changes)))
})

test('a long file is known by its place and times, and a link by where it leads', async t => {
  const { work, git, write } = await rig(t)
  await write('long.bin', 'x'.repeat(1024 * 1024 + 1)); await write('long-too.bin', 'y'.repeat(1024 * 1024 + 1))
  await symlink('clean.txt', join(work, 'link'))
  const began = await readTaskStart(work)
  assert.match(began!.files['long.bin']!, /^long /)
  await write('long-too.bin', 'z'.repeat(1024 * 1024 + 1))
  await rm(join(work, 'link')); await symlink('mine.txt', join(work, 'link'))
  const files = git('ls-files', '--others', '--exclude-standard').trim().split('\n').map(path => ({ path, diff: 'new file mode 100644\n--- /dev/null\n' }))
  assert.deepEqual(await sinceStart(work, files, began, Date.now()), { changed: [], earlier: ['link', 'long-too.bin'] })
  assert.equal(await readTaskStart(join(work, '..')), null, 'a folder outside Git has nothing to mark')
})
