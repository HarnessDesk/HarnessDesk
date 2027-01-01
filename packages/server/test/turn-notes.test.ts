import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { appendFile, rename, rm, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { itemId, type AgentItem, type BackgroundTask, type TurnId } from '@harnessdesk/protocol'

import { until } from './fixtures/evidence-desk.js'
import { REFUSES, failingGit } from './fixtures/failing-git.js'
import { gitIn, replacedChat } from './fixtures/replaced-folder.js'
import { tempDir } from './scratch.js'

/**
 * What a turn's card is told about the commits of its work. It is worked out
 * once, when the turn has ended, and read from then on. A real repository, a
 * real host, and an agent played by hand.
 */

type Chat = Awaited<ReturnType<typeof replacedChat>>

const HOUR_AGO = new Date(Date.now() - 3_600_000)

/** A file written by the person before the turn, as its time on disk says. */
const earlier = async (chat: Chat, file: string, text: string): Promise<void> => {
  await writeFile(join(chat.path, file), text)
  await utimes(join(chat.path, file), HOUR_AGO, HOUR_AGO)
}

/** What the desk wrote down as already changed when this turn started; null while it is still reading. */
const beforeOf = (chat: Chat, turn: TurnId): string | null => {
  const db = new DatabaseSync(join(chat.stateDir, 'sessions.sqlite'))
  db.exec('PRAGMA busy_timeout = 2000')
  try {
    return (db.prepare('SELECT before FROM turn_work WHERE turn=?').get(String(turn))?.before as string | null | undefined) ?? null
  } catch {
    return null
  } finally { db.close() }
}

/** The person's next message, once the desk has read what it was handed. */
const say = async (chat: Chat, text: string): Promise<TurnId> => {
  await chat.say(text)
  const turn = chat.host.registry.get(chat.at.runtime, chat.at.sessionId)!.session.turns.at(-1)!.id
  await until(async () => beforeOf(chat, turn), 'the files already changed to be read')
  await sleep(20)
  return turn
}
/** A moment between what one does and what the next does, as their times on disk tell them apart. */
const finish = async (chat: Chat): Promise<void> => {
  await sleep(20)
  chat.live().finish()
  await sleep(20)
}

const completed = (chat: Chat, turn: TurnId, item: unknown): void => {
  chat.runtime.emit({ type: 'item/completed', sessionId: chat.at.sessionId, turnId: turn, item: item as AgentItem })
}

let ids = 0
/** The agent's edit tool writing a file. */
const edited = async (chat: Chat, turn: TurnId, file: string, text: string): Promise<void> => {
  const path = join(chat.path, file)
  await writeFile(path, text)
  completed(chat, turn, {
    id: itemId(`f-${ids++}`), type: 'fileChange', status: 'completed', origin: 'agent', completedAt: Date.now(),
    changes: [{ path, kind: { type: 'add' }, diff: text }],
  })
}

const ran = (chat: Chat, turn: TurnId, command: string, output = '', startedAt = Date.now()): void => {
  completed(chat, turn, {
    id: itemId(`c-${ids++}`), type: 'command', command, cwd: chat.path, origin: 'agent', status: 'completed', actions: [], output, exitCode: 0,
    startedAt, completedAt: Date.now(), durationMs: 1,
  })
}

const committed = (chat: Chat, turn: TurnId, ...files: string[]): string => {
  gitIn(chat.path, 'add', ...files)
  const started = Date.now()
  const printed = gitIn(chat.path, 'commit', '-m', `Add ${files.join(' ')}`)
  ran(chat, turn, `git commit -m "Add ${files.join(' ')}"`, printed, started)
  return gitIn(chat.path, 'rev-parse', 'HEAD')
}

const commitsOf = (chat: Chat, turn: TurnId) => chat.host.call('session/turnCommit', { ...chat.at, turnId: String(turn) })
const answered = (chat: Chat, turn: TurnId) =>
  until(async () => { const answer = await commitsOf(chat, turn); return answer.sha ? answer : null }, 'the turn to be worked out', 15_000)

const task = (chat: Chat, state: BackgroundTask['state'], more: Partial<BackgroundTask> = {}): void => {
  chat.runtime.tasks.put(chat.at.sessionId, [{ id: 'bg', label: 'still going', kind: 'agent', state, stoppable: true, ...more }])
}

test('the answer is worked out when the turn ends, and is only read after that, by the window and the phone', async t => {
  const chat = await replacedChat(t)
  const told: string[] = []
  chat.host.addBroadcaster(notification => { if (notification.method === 'session/turnCommitted') told.push(notification.params.turnId) })
  await earlier(chat, 'notes.txt', 'the person’s own words\n')
  await earlier(chat, 'draft.txt', 'a draft nobody committed\n')
  const turn = await say(chat, 'write the report and commit it')
  await edited(chat, turn, 'report.txt', 'totals\n')
  await writeFile(join(chat.path, 'generated.txt'), 'by a command\n')
  ran(chat, turn, 'python3 build.py')
  const sha = committed(chat, turn, 'report.txt', 'generated.txt', 'notes.txt')
  await finish(chat)
  // notes.txt was the person's; draft.txt was not committed; what a command wrote is no warning.
  const answer = { sha, commits: [sha], before: ['notes.txt'], reverted: false }
  assert.deepEqual(await answered(chat, turn), answer)
  assert.deepEqual(told, [String(turn)])

  // Nothing asks Git again: with the repository out of reach the answer is the same, and so is the phone's.
  await rm(join(chat.path, 'report.txt'))
  await rename(join(chat.path, '.git'), join(chat.path, '.git-away'))
  assert.deepEqual(await commitsOf(chat, turn), answer)
  const thread = await chat.host.call('workspace/thread/read', { id: `${chat.at.runtime}:${chat.at.sessionId}` })
  const changes = thread.turns.findLast(one => one.type === 'changes')
  assert.deepEqual(changes?.type === 'changes' ? changes.notes?.map(note => note.text) : null, ['In the commit, changed before this turn: notes.txt'])
})

test('it waits for the turn’s background work, and not for a server', async t => {
  const chat = await replacedChat(t)
  const turn = await say(chat, 'write the report and commit it')
  await edited(chat, turn, 'report.txt', 'totals\n')
  committed(chat, turn, 'report.txt')
  task(chat, 'running')
  await finish(chat)
  await sleep(1000)
  assert.equal((await commitsOf(chat, turn)).sha, null)
  task(chat, 'completed')
  await answered(chat, turn)

  const next = await say(chat, 'and the table')
  await edited(chat, next, 'table.txt', 'rows\n')
  committed(chat, next, 'table.txt')
  task(chat, 'running', { kind: 'command', server: { name: 'web', url: null } })
  await finish(chat)
  await answered(chat, next)
})

test('a message that comes before the background work is done has the turn worked out then', async t => {
  const chat = await replacedChat(t)
  const turn = await say(chat, 'write the report and commit it')
  await edited(chat, turn, 'report.txt', 'totals\n')
  const sha = committed(chat, turn, 'report.txt')
  task(chat, 'running')
  await finish(chat)
  await say(chat, 'thank you')
  assert.equal((await answered(chat, turn)).sha, sha)
})

test('a file changed again after its commit is left out, however it was changed', async t => {
  const chat = await replacedChat(t)
  const turn = await say(chat, 'write the report, commit it, then tidy it')
  await edited(chat, turn, 'report.txt', 'totals\n')
  const sha = committed(chat, turn, 'report.txt')
  await appendFile(join(chat.path, 'report.txt'), 'tidied\n')
  ran(chat, turn, 'echo tidied >> report.txt')
  await finish(chat)
  assert.deepEqual(await answered(chat, turn), { sha, commits: [sha], uncommitted: ['report.txt'], reverted: false })
})

test('what anybody does after the turn has ended is not the turn’s', async t => {
  const chat = await replacedChat(t)
  const turn = await say(chat, 'write the report and commit it')
  await edited(chat, turn, 'report.txt', 'totals\n')
  await writeFile(join(chat.path, 'generated.txt'), 'by a command\n')
  ran(chat, turn, 'echo "by a command" > generated.txt')
  const sha = committed(chat, turn, 'report.txt', 'generated.txt')
  // Still waiting on background work when the person deletes one file and writes in the other.
  task(chat, 'running')
  await finish(chat)
  await rm(join(chat.path, 'generated.txt'))
  await appendFile(join(chat.path, 'report.txt'), 'the person\n')
  task(chat, 'completed')
  assert.deepEqual(await answered(chat, turn), { sha, commits: [sha], reverted: false })
})

test('a file that could never be committed is not called left out', async t => {
  const chat = await replacedChat(t)
  await writeFile(join(chat.path, '.gitignore'), '*.env\n')
  gitIn(chat.path, 'add', '.gitignore')
  gitIn(chat.path, 'commit', '-q', '-m', 'ignore settings')
  const turn = await say(chat, 'write the settings and the report, commit the report')
  await edited(chat, turn, 'local.env', 'PORT=1\n')
  await edited(chat, turn, join('..', `${tempDir('hd-outside-').split('/').pop()}.txt`), 'a note\n')
  await edited(chat, turn, 'report.txt', 'totals\n')
  const sha = committed(chat, turn, 'report.txt')
  await finish(chat)
  assert.deepEqual(await answered(chat, turn), { sha, commits: [sha], reverted: false })
})

test('the chat’s own earlier work is not said to be changed before the turn', async t => {
  const chat = await replacedChat(t)
  const first = await say(chat, 'write a draft and build')
  await edited(chat, first, 'draft.txt', 'a draft\n')
  await writeFile(join(chat.path, 'built.txt'), 'by a script that names nothing\n')
  ran(chat, first, 'python3 build.py')
  await finish(chat)
  const second = await say(chat, 'now commit it')
  await edited(chat, second, 'report.txt', 'totals\n')
  const sha = committed(chat, second, 'report.txt', 'draft.txt', 'built.txt')
  await finish(chat)
  assert.deepEqual(await answered(chat, second), { sha, commits: [sha], reverted: false })
})

test('what the person wrote stays theirs, after the chat’s turn or under it', async t => {
  const chat = await replacedChat(t)
  await earlier(chat, 'notes.txt', 'the person’s own words\n')
  const first = await say(chat, 'add to the notes and write a draft')
  await edited(chat, first, 'notes.txt', 'the person’s own words\nand the agent’s\n')
  await edited(chat, first, 'draft.txt', 'a draft\n')
  await finish(chat)
  // The person goes on with the draft before the next message.
  await appendFile(join(chat.path, 'draft.txt'), 'the person\n')
  await sleep(20)
  const second = await say(chat, 'now commit it')
  await edited(chat, second, 'report.txt', 'totals\n')
  const sha = committed(chat, second, 'report.txt', 'draft.txt', 'notes.txt')
  await finish(chat)
  assert.deepEqual(await answered(chat, second), { sha, commits: [sha], before: ['draft.txt', 'notes.txt'], reverted: false })
})

/** What the desk keeps of a turn's commits, as written; null while it has never looked. */
const keptRow = (chat: Chat, turn: TurnId, run = 'SELECT answer FROM turn_work WHERE turn=?', ...values: [string?]): Record<string, unknown> | null => {
  const db = new DatabaseSync(join(chat.stateDir, 'sessions.sqlite'))
  db.exec('PRAGMA busy_timeout = 2000')
  try {
    const statement = db.prepare(run)
    const row = values[0] === undefined ? statement.get(String(turn)) : statement.get(values[0], String(turn))
    return typeof row?.answer === 'string' ? JSON.parse(row.answer) as Record<string, unknown> : null
  } finally { db.close() }
}
/** The turn's end is over: what it came to is kept, a commit or none. */
const settled = (chat: Chat, turn: TurnId) => until(async () => keptRow(chat, turn), 'the turn’s end to be kept', 15_000)
/** A window reading the card until it says this: each read lets the desk look again in the background. */
const reads = (chat: Chat, turn: TurnId, says: (answer: Awaited<ReturnType<typeof commitsOf>>) => boolean, what: string) =>
  until(async () => { const answer = await commitsOf(chat, turn); return says(answer) ? answer : null }, what, 15_000)
const head = (chat: Chat): string => gitIn(chat.path, 'rev-parse', 'HEAD')

test('a commit made after the turn, by the next one or by the person, turns its card to Committed', async t => {
  const chat = await replacedChat(t)
  const wrote = await say(chat, 'do it')
  await edited(chat, wrote, 'report.txt', 'totals\n')
  await finish(chat)
  await settled(chat, wrote)
  assert.equal((await commitsOf(chat, wrote)).sha, null)
  // "Now commit it": the turn that commits edits nothing, and has no card.
  const second = await say(chat, 'now commit it')
  const sha = committed(chat, second, 'report.txt')
  await finish(chat)
  assert.deepEqual(await reads(chat, wrote, answer => answer.sha !== null, 'the card to say Committed'), { sha, commits: [sha], reverted: false })

  const table = await say(chat, 'add the table')
  await edited(chat, table, 'table.txt', 'rows\n')
  await finish(chat)
  await settled(chat, table)
  gitIn(chat.path, 'add', 'table.txt')
  gitIn(chat.path, 'commit', '-q', '-m', 'the person’s own commit')
  assert.equal((await reads(chat, table, answer => answer.sha !== null, 'the person’s commit to be found')).sha, head(chat))
})

test('a turn with no answer kept, from before this or left waiting, is looked at when a window reads it', async t => {
  const chat = await replacedChat(t)
  await earlier(chat, 'notes.txt', 'the person’s own words\n')
  const turn = await say(chat, 'write the report and commit it')
  await edited(chat, turn, 'report.txt', 'totals\n')
  await writeFile(join(chat.path, 'left.txt'), 'left\n')
  ran(chat, turn, 'echo left > left.txt')
  const sha = committed(chat, turn, 'report.txt', 'notes.txt')
  await finish(chat)
  const atItsEnd = await answered(chat, turn)
  assert.deepEqual([atItsEnd.before, atItsEnd.uncommitted], [['notes.txt'], ['left.txt']])

  // The reads above each asked for a look: let those finish.
  await sleep(600)
  // As a chat from before the update has it, or a desk that closed while the turn still waited.
  keptRow(chat, turn, 'DELETE FROM turn_work WHERE turn=?')
  const told: string[] = []
  chat.host.addBroadcaster(notification => { if (notification.method === 'session/turnCommitted') told.push(notification.params.turnId) })
  // A phone reading the chat looks at nothing.
  await chat.host.call('workspace/thread/read', { id: `${chat.at.runtime}:${chat.at.sessionId}` })
  await sleep(600)
  assert.equal(keptRow(chat, turn), null)
  assert.equal(told.length, 0)
  // A window does, in the background: Committed, and no sentence, since only the turn's own end can say one.
  assert.deepEqual(await reads(chat, turn, answer => answer.sha !== null, 'the old turn to be found'), { sha, commits: [sha], reverted: false })
  assert.ok(told.includes(String(turn)))
})

test('a turn without a commit is looked at again only once HEAD has moved', async t => {
  const chat = await replacedChat(t)
  const turn = await say(chat, 'write the report and commit it')
  await edited(chat, turn, 'report.txt', 'totals\n')
  committed(chat, turn, 'report.txt')
  await finish(chat)
  await answered(chat, turn)
  // Said to have been read at this HEAD with nothing to show: it is not read again here.
  keptRow(chat, turn, 'UPDATE turn_work SET answer=? WHERE turn=?', JSON.stringify({ sha: null, head: head(chat) }))
  await commitsOf(chat, turn)
  await sleep(600)
  assert.equal((await commitsOf(chat, turn)).sha, null)
})

test('a commit that is no longer in HEAD is looked for again', async t => {
  const chat = await replacedChat(t)
  const turn = await say(chat, 'write the report and commit it')
  await edited(chat, turn, 'report.txt', 'totals\n')
  await writeFile(join(chat.path, 'left.txt'), 'left\n')
  ran(chat, turn, 'echo left > left.txt')
  const sha = committed(chat, turn, 'report.txt')
  await finish(chat)
  const atItsEnd = await answered(chat, turn)

  // Another branch without it, and back: the card follows, with what the turn's end said.
  gitIn(chat.path, 'checkout', '-q', '-b', 'other', 'HEAD~1')
  await reads(chat, turn, answer => answer.sha === null, 'the commit to be seen as gone')
  gitIn(chat.path, 'checkout', '-q', 'main')
  assert.deepEqual(await reads(chat, turn, answer => answer.sha !== null, 'the commit to be seen again'), atItsEnd)

  gitIn(chat.path, 'commit', '-q', '--amend', '-m', 'Add the report, said better')
  const amended = head(chat)
  assert.notEqual(amended, sha)
  // The amended commit is another one: it holds the edit, and nothing is said about it.
  assert.deepEqual(await reads(chat, turn, answer => answer.sha === amended, 'the amended commit to be found'), { sha: amended, commits: [amended], reverted: false })

  gitIn(chat.path, 'reset', '-q', '--soft', 'HEAD~1')
  await reads(chat, turn, answer => answer.sha === null, 'the reset to be seen')
})

test('a commit of the file in the second the turn began is not taken for one made after it', async t => {
  const chat = await replacedChat(t)
  await writeFile(join(chat.path, 'notes.txt'), 'committed just before\n')
  // Early in a second, so that the commit and the turn's start fall within it.
  await sleep(1000 - (Date.now() % 1000) + 5)
  gitIn(chat.path, 'commit', '-q', '-a', '-m', 'just before')
  await earlier(chat, 'notes.txt', 'the person’s own words\n')
  const turn = await say(chat, 'commit it all')
  await edited(chat, turn, 'report.txt', 'totals\n')
  committed(chat, turn, 'report.txt', 'notes.txt')
  await finish(chat)
  assert.deepEqual((await answered(chat, turn)).before, ['notes.txt'])
})

test('a commit of a turn still held by background work is seen at once, and the turn’s end adds its sentences', async t => {
  const chat = await replacedChat(t)
  const turn = await say(chat, 'write the report, commit it, start the server')
  await edited(chat, turn, 'report.txt', 'totals\n')
  await writeFile(join(chat.path, 'left.txt'), 'left\n')
  ran(chat, turn, 'echo left > left.txt')
  const sha = committed(chat, turn, 'report.txt')
  // A command of the agent's own that stays running, as a development server does.
  task(chat, 'running', { kind: 'command' })
  await finish(chat)
  assert.deepEqual(await reads(chat, turn, answer => answer.sha !== null, 'the commit of a waiting turn'), { sha, commits: [sha], reverted: false })
  task(chat, 'completed', { kind: 'command' })
  assert.deepEqual(await reads(chat, turn, answer => answer.uncommitted !== undefined, 'the turn’s end'), { sha, commits: [sha], uncommitted: ['left.txt'], reverted: false })
})

test('a turn without a commit is searched only from where HEAD was last looked at', async t => {
  const chat = await replacedChat(t)
  const turn = await say(chat, 'do it')
  await edited(chat, turn, 'report.txt', 'totals\n')
  await finish(chat)
  await settled(chat, turn)
  gitIn(chat.path, 'add', 'report.txt')
  gitIn(chat.path, 'commit', '-q', '-m', 'the person’s own commit')
  const sha = head(chat)
  const lookedAt = (where: string) => keptRow(chat, turn, 'UPDATE turn_work SET answer=? WHERE turn=?', JSON.stringify({ sha: null, head: where }))
  // As though a look had already found nothing with that commit in HEAD: what comes after it holds nothing new.
  lookedAt(sha)
  gitIn(chat.path, 'commit', '-q', '--allow-empty', '-m', 'other work')
  await commitsOf(chat, turn)
  // The look is over once the turn is kept as read at the new HEAD: and it found nothing there.
  await until(async () => keptRow(chat, turn)?.head === head(chat) || null, 'the look at the new HEAD', 15_000)
  assert.equal(keptRow(chat, turn)?.sha, null)
  // Where what was last looked at is not behind HEAD, the whole history is searched.
  lookedAt('0'.repeat(40))
  assert.equal((await reads(chat, turn, answer => answer.sha !== null, 'the whole history to be searched')).sha, sha)
})

for (const [command, says] of [
  ['log', 'the proof'],
  ['status', 'what is left out'],
] as const) {
  test(`a Git that fails at the turn’s end loses nothing for good: ${says}`, { skip: process.platform === 'win32' }, async t => {
    const chat = await replacedChat(t)
    const turn = await say(chat, 'write the report and commit it')
    await edited(chat, turn, 'report.txt', 'totals\n')
    await writeFile(join(chat.path, 'left.txt'), 'left\n')
    ran(chat, turn, 'echo left > left.txt')
    const sha = committed(chat, turn, 'report.txt')
    const tried = join(chat.home, 'git-tried')
    const restore = await failingGit(t, command, `echo tried >> '${tried}'; ${REFUSES}`)
    await finish(chat)
    if (command === 'log') {
      // Not proven and not disproven: nothing is kept, and a look meanwhile keeps nothing either.
      await until(async () => existsSync(tried) || null, 'the history to be asked for', 15_000)
      await sleep(1500)
      assert.equal(keptRow(chat, turn), null)
      await commitsOf(chat, turn)
      await sleep(1500)
      assert.equal(keptRow(chat, turn), null)
    } else {
      // The commit is kept though what is left out could not be listed.
      await settled(chat, turn)
      assert.deepEqual(await commitsOf(chat, turn), { sha, commits: [sha], reverted: false })
      await sleep(1500)
    }
    await restore()
    // HEAD has not moved: the turn's end is still owed, and is worked out at the next look, sentences and all.
    assert.deepEqual(await reads(chat, turn, answer => answer.uncommitted !== undefined, 'the turn to be worked out again'), { sha, commits: [sha], uncommitted: ['left.txt'], reverted: false })
  })
}
