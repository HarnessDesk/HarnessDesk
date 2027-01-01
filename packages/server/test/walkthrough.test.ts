import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { itemId, runtimeId, sessionId, turnId, typedUserText, type Turn, type WalkthroughFile, type WalkthroughView, type Session } from '@harnessdesk/protocol'

import { FAKE_RUNTIME_ID } from './fixtures/fake-runtime.js'
import { Client, start, stop as stopHarness } from './fixtures/harness.js'
import { Walkthroughs, captureSessionChange, captureWalkthrough, checkWalkthroughReply, walkthroughView } from '../src/walkthrough.js'

const files: readonly WalkthroughFile[] = [
  { part: 'committed', path: 'new name.ts', origin: 'old name.ts', status: 'renamed', diff:
    'diff --git a/old name.ts b/new name.ts\nrename from old name.ts\nrename to new name.ts\n@@ -2,2 +4,3 @@\n same\n-old\n+new\n+extra\n@@ -10 +12 @@\n-elsewhere\n+another\n' },
  { part: 'working', path: 'gone.ts', status: 'deleted', diff:
    'diff --git a/gone.ts b/gone.ts\ndeleted file mode 100644\n@@ -1,2 +0,0 @@\n-first\n-second\n' },
  { part: 'working', path: 'image.dat', status: 'modified', diff:
    'diff --git a/image.dat b/image.dat\nBinary files a/image.dat and b/image.dat differ\n' },
  { part: 'working', path: 'unread.ts', status: 'untracked', diff: '' },
]
const newName = { part: 'committed', path: 'new name.ts', side: 'after', start: 5, end: 5 } as const
const gone = { part: 'working', path: 'gone.ts', side: 'before', start: 1, end: 2 } as const
const reply = (stops: unknown) => 'The walkthrough is ready in Review.\n\n```walkthrough\n' + JSON.stringify(stops) + '\n```'
const stop = (places: unknown[], title = 'Start here') => ({ title, text: 'This explains the edit.', places })

test('checks every range on its own side and patch, and leaves uncovered ranges and file-only changes visible', () => {
  const checked = checkWalkthroughReply(reply([
    stop([newName, { ...newName, path: 'old name.ts' }, { ...newName, path: '../other.ts' }, { ...newName, part: 'working' },
      { ...newName, start: 6, end: 12 }, { ...newName, side: 'before' }, { ...gone, start: 0 }, { ...gone, end: 99 }]),
    stop([{ ...gone, side: 'after' }, { ...gone, path: 'image.dat' }], 'Drop this stop'),
    stop([gone], 'Then read the removal'),
  ]), files)
  assert.ok(checked)
  assert.equal(checked.omitted, 9)
  const view = walkthroughView({ change: 'current', files }, { change: 'current', ...checked })
  assert.deepEqual(view.result?.stops.map(entry => entry.title), ['Start here', 'Then read the removal'])
  assert.deepEqual(view.result?.stops.flatMap(entry => entry.places.map(({ available, ...place }) => ({ ...place, available }))),
    [{ ...newName, available: true }, { ...gone, available: true }])
  assert.deepEqual(view.uncovered.map(({ path, side, start, end }) => [path, side, start, end]), [
    // The old line 3 was replaced by the covered line 5, so it is part of that explanation.
    ['new name.ts', 'after', 6, 6],
    ['new name.ts', 'before', 10, 10], ['new name.ts', 'after', 12, 12],
    ['image.dat', undefined, undefined, undefined], ['unread.ts', undefined, undefined, undefined],
  ])
})

test('added lines that are blank are not listed as left out, except inside a run that says something', () => {
  const file: WalkthroughFile = { part: 'working', path: 'style.css', status: 'modified', diff:
    'diff --git a/style.css b/style.css\n@@ -1,3 +1,9 @@\n top\n+.new {}\n+\n middle\n+  \n end\n+.a {}\n+\n+.b {}\n' }
  const covered = { part: 'working', path: 'style.css', side: 'after', start: 2, end: 2 } as const
  const checked = checkWalkthroughReply(reply([stop([covered])]), [file])
  assert.ok(checked)
  const view = walkthroughView({ change: 'current', files: [file] }, { change: 'current', ...checked })
  assert.deepEqual(view.uncovered.map(({ side, start, end }) => [side, start, end]), [['after', 7, 9]])
})

test('a repository with no commit yet and longer object names has a change too', async t => {
  const root = await mkdtemp(join(tmpdir(), 'hd-session-change-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  execFileSync('git', ['init', '-q', '--object-format=sha256'], { cwd: root })
  await writeFile(join(root, 'a.txt'), 'one\n')
  execFileSync('git', ['add', '-A'], { cwd: root })
  assert.deepEqual((await captureSessionChange(root, async () => null)).files.map(file => file.path), ['a.txt'])
})

test('a session’s change is one comparison a file, with what is staged in it', async t => {
  const root = await mkdtemp(join(tmpdir(), 'hd-session-change-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', ...args], { cwd: root, encoding: 'utf8' }).trim()
  git('init', '-q')
  await writeFile(join(root, 'a.txt'), 'one\n')
  // Before any commit, what is there is all new.
  git('add', '-A')
  assert.deepEqual((await captureSessionChange(root, async () => null)).files.map(file => file.path), ['a.txt'])
  git('commit', '-qm', 'base')
  const base = git('rev-parse', 'HEAD')
  await writeFile(join(root, 'a.txt'), 'one\ntwo\n')
  git('commit', '-qam', 'work')
  await writeFile(join(root, 'a.txt'), 'one\nthree\n')
  await writeFile(join(root, 'staged.txt'), 'new\n')
  git('add', '-A')
  await writeFile(join(root, 'loose.txt'), 'new\n')
  const { files } = await captureSessionChange(root, async () => base)
  assert.deepEqual(files.map(file => file.path).sort(), ['a.txt', 'loose.txt', 'staged.txt'])
  const a = files.find(file => file.path === 'a.txt')!.diff
  assert.match(a, /^\+three$/m)
  assert.doesNotMatch(a, /two/, 'a line that came and went is no change')
})

test('a walkthrough of what is not committed has each file once, what is staged included', async t => {
  const root = await mkdtemp(join(tmpdir(), 'hd-walkthrough-staged-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', ...args], { cwd: root, encoding: 'utf8' }).trim()
  git('init', '-q')
  await writeFile(join(root, 'a.txt'), 'one\n')
  git('add', '-A')
  git('commit', '-qm', 'base')
  await writeFile(join(root, 'a.txt'), 'two\n')
  await writeFile(join(root, 'staged.txt'), 'new\n')
  await writeFile(join(root, 'undone.txt'), 'new\n')
  git('add', '-A')
  await writeFile(join(root, 'a.txt'), 'three\n')
  await rm(join(root, 'undone.txt'))
  const { files } = await captureWalkthrough(root, false, async () => null)
  assert.deepEqual(files.map(file => [file.part, file.path]), [['working', 'a.txt'], ['working', 'staged.txt']])
  assert.match(files[0]!.diff, /^-one$/m)
  assert.match(files[0]!.diff, /^\+three$/m)
  assert.deepEqual((await captureWalkthrough(root, true, async () => null)).files.map(file => file.path), ['a.txt', 'staged.txt', 'undone.txt'])
})

test('a malformed stop rejects the whole reply and stale text keeps only unchanged locations clickable', () => {
  assert.equal(checkWalkthroughReply(reply([stop([newName]), { title: 'Incomplete' }]), files), null)
  assert.equal(checkWalkthroughReply('The answer has no fenced payload.', files), null)
  assert.equal(checkWalkthroughReply(reply([stop([{ ...newName, start: 90, end: 91 }])]), files), null,
    'a reply with no usable stop must not replace an earlier walkthrough')
  assert.equal(checkWalkthroughReply(reply([stop([newName])]) + '\n' + reply([stop([gone])]), files), null)
  const checked = checkWalkthroughReply(reply([stop([newName, gone])]), files)
  assert.ok(checked)
  const changed = files.map(file => file.path === 'new name.ts' ? { ...file, diff: file.diff.replace('+new\n', '+rewritten\n') } : file)
  const view = walkthroughView({ change: 'new', files: changed }, { change: 'old', ...checked })
  assert.equal(view.result?.outOfDate, true)
  assert.deepEqual(view.result?.stops[0]?.places.map(place => place.available), [false, true])
})

test('settles only the accepted turn and reopens a saved result after restart', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'walkthrough-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const address = { runtime: runtimeId('agent'), sessionId: sessionId('chat'), staged: false }
  const snapshot = { change: 'current', files }
  const walkthroughs = new Walkthroughs(directory)
  const launch = walkthroughs.begin(address, snapshot)
  assert.throws(() => walkthroughs.begin(address, snapshot))
  launch.waiting('queued-item')
  assert.equal((await walkthroughs.read(address, snapshot)).queuedId, 'queued-item')
  launch.started()
  launch.accepted('turn')
  const completed = (id: string): Turn => ({ id: turnId(id), status: 'completed', items: [
    { id: itemId('reply'), type: 'assistantMessage', text: reply([stop([newName])]) },
  ] })
  await walkthroughs.complete(address, completed('other'))
  assert.equal((await walkthroughs.read(address, snapshot)).state, 'writing')
  await walkthroughs.complete(address, completed('turn'))
  const reopened = new Walkthroughs(directory)
  assert.equal((await reopened.read(address, snapshot)).result?.stops[0]?.title, 'Start here')
  const retry = reopened.begin(address, snapshot)
  retry.waiting('cancelled')
  retry.removed()
  assert.equal((await reopened.read(address, snapshot)).state, 'idle')
  assert.equal((await reopened.read(address, snapshot)).result?.stops.length, 1)
})

test('Review queues one immutable request in the original conversation and cancels just that request', async t => {
  const rig = await start({ catalogRefreshMs: 0 })
  const client = await Client.connect(rig.server)
  t.after(async () => { client.close(); await stopHarness(rig) })
  const project = join(rig.stateDir, 'project')
  await mkdir(project)
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', ...args],
    { cwd: project, stdio: 'pipe' })
  git('init', '-q', '-b', 'main')
  const path = join(project, 'edit.txt')
  await writeFile(path, 'old\n')
  git('add', 'edit.txt')
  git('commit', '-qm', 'Start')
  const session = await client.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: project } }) as Session
  const address = { runtime: FAKE_RUNTIME_ID, sessionId: session.id, staged: false }
  const read = async () => await client.call('walkthrough/read', address) as WalkthroughView
  const live = rig.runtime.sessions.get(session.id)!
  const record = rig.host.registry.get(FAKE_RUNTIME_ID, session.id)!
  await client.call('turn/send', { ...address, input: [{ type: 'text', text: 'Make the change.' }] })
  await writeFile(path, 'new\n')
  const before = await read()
  assert.ok(before.change)
  assert.equal(record.session.turns.length, 1)
  assert.equal(record.queue.messages.length, 0)
  await assert.rejects(client.call('walkthrough/write', { ...address, change: 'outdated' }), /change moved/i)

  const waiting = await client.call('walkthrough/write', { ...address, change: before.change }) as WalkthroughView
  assert.equal(waiting.state, 'queued')
  assert.ok(waiting.queuedId)
  assert.equal(record.queue.messages[0]?.fixed, true)
  await assert.rejects(client.call('turn/queue/update', { ...address, id: waiting.queuedId,
    input: [{ type: 'text', text: 'Different request' }] }), /cannot be edited/i)
  await assert.rejects(client.call('turn/queue/now', { ...address, id: waiting.queuedId }), /waits until/i)
  await client.call('walkthrough/cancel', { ...address, id: waiting.queuedId })
  assert.equal(record.queue.messages.length, 0)
  assert.equal((await read()).state, 'idle')

  await client.call('walkthrough/write', { ...address, change: before.change })
  live.finish('Done.')
  await client.until(() => record.session.turns.length === 2 && live.busy)
  const request = record.session.turns[1]?.items.find(item => item.type === 'userMessage')
  assert.equal(request?.type === 'userMessage' && typedUserText(request.content), 'Write a walkthrough of this change.')
  live.finish(reply([stop([{ part: 'working', path: 'edit.txt', side: 'after', start: 1, end: 1 }])]))
  for (let i = 0; i < 5 && (await read()).state === 'writing'; i++) await new Promise(resolve => setTimeout(resolve, 20))
  const written = await read()
  assert.equal(written.result?.stops[0]?.places[0]?.available, true)
  assert.equal(written.result?.outOfDate, false)
  assert.equal(rig.runtime.sessions.size, 1)
  await writeFile(path, 'now different\n')
  const changed = await read()
  assert.equal(changed.result?.outOfDate, true)
  assert.equal(changed.result?.stops[0]?.places[0]?.available, false)
})

test('a new binary stays file-only and changing its contents changes the comparison', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'walkthrough-binary-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: directory })
  const path = join(directory, 'image.dat')
  const read = () => captureWalkthrough(directory, false, async () => null)
  await writeFile(path, Buffer.from([0, 1, 2]))
  const first = await read()
  await writeFile(path, Buffer.from([0, 1, 3]))
  const second = await read()
  assert.notEqual(first.change, second.change)
  assert.match(second.files[0]?.diff ?? '', /Binary files/)
  const checked = checkWalkthroughReply(reply([stop([{ part: 'working', path: 'image.dat', side: 'after', start: 1, end: 1 }])]), second.files)
  assert.equal(checked, null, 'a binary has no lines to cite')
})
