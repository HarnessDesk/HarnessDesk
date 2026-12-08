import assert from 'node:assert/strict'
import { test } from 'node:test'

import { runtimeId, sessionId, type Session, type SessionSettings } from '@harnessdesk/protocol'

import { SessionRegistry, type SessionRecord } from '../src/registry.js'
import { RootsJudge } from '../src/roots-judge.js'

/**
 * The host judges which of a conversation's extra folders it gave the conversation itself. That asks the disk, so the
 * answer lands later than the settings it is about, and the conversation may have moved on by then. These pin when the
 * disk is asked, when an answer is dropped for having been overtaken, and when the windows holding the conversation are
 * told, with no disk at all: each question is answered by hand, when the test chooses.
 */

const RUNTIME = runtimeId('fake')
const ID = sessionId('s-1')

const WITH_API = ['/w', '/api']
const WITH_NOTES = ['/w', '/notes']
const ALONE = ['/w']

const settingsOf = (workspaceRoots: readonly string[], cwd = '/w'): SessionSettings => ({ cwd, model: 'm', workspaceRoots })
const sessionOf = (workspaceRoots: readonly string[], cwd = '/w'): Session => ({
  id: ID,
  runtime: RUNTIME,
  cwd,
  status: { type: 'idle' },
  createdAt: 0,
  updatedAt: 0,
  turns: [],
  itemsLoaded: true,
  settings: settingsOf(workspaceRoots, cwd),
})

interface Question {
  readonly roots: readonly string[]
  readonly cwd: string
  answer(projectRoots: readonly string[]): void
  fail(error: Error): void
}

/** A registry whose conversations are judged as the host judges them, and whose every question waits to be answered. */
const desk = ({ windowGone = false } = {}) => {
  const registry = new SessionRegistry()
  const asked: Question[] = []
  const told: SessionSettings[] = []
  const failed: unknown[] = []
  const state = { stopped: false }
  const judge = new RootsJudge({
    registry,
    given: (roots, cwd) => new Promise<readonly string[]>((resolve, reject) => {
      asked.push({ roots, cwd, answer: resolve, fail: reject })
    }),
    tell: record => {
      if (windowGone) throw new Error('the window is gone')
      const current = record.session.settings
      if (current) told.push(current)
    },
    stopped: () => state.stopped,
    failed: error => { failed.push(error) },
  })
  registry.onBodyChanged(record => judge.judge(record))
  return {
    registry,
    asked,
    told,
    failed,
    state,
    judge,
    open: (roots: readonly string[], cwd = '/w'): SessionRecord => registry.upsert(sessionOf(roots, cwd), null),
    /** A runtime announcing the conversation's folders again, as they now are. */
    move: (roots: readonly string[]) => { registry.apply(RUNTIME, { type: 'session/settings', sessionId: ID, settings: settingsOf(roots) }) },
    said: (record: SessionRecord) => record.session.settings?.projectRoots,
  }
}

/** Lets what an answer set going finish. */
const landed = () => new Promise<void>(resolve => setImmediate(resolve))

test('a conversation with extra folders is judged for them, and the answer is laid over its settings and told to the windows', async () => {
  const { asked, told, open, said } = desk()
  const record = open(WITH_API)
  assert.equal(asked.length, 1)
  assert.deepEqual(asked[0]?.roots, WITH_API)
  assert.equal(asked[0]?.cwd, '/w')
  // Until the disk has answered, the conversation says nothing of them.
  assert.equal(said(record), undefined)
  assert.equal(told.length, 0)
  asked[0]?.answer(['/api'])
  await landed()
  assert.deepEqual(said(record), ['/api'])
  assert.equal(told.length, 1)
  assert.deepEqual(told[0]?.projectRoots, ['/api'])
})

test('the working folder under another spelling is judged like any other extra folder, as a window counts it as one', async () => {
  const { asked, open, said } = desk()
  // The system folders on macOS are reached under two names that are one place, which the host counts as the working
  // folder and a window, which compares what it is told, does not.
  const record = open(['/tmp/w', '/private/tmp/w'], '/tmp/w')
  assert.equal(asked.length, 1)
  assert.equal(asked[0]?.cwd, '/tmp/w')
  asked[0]?.answer(['/private/tmp/w'])
  await landed()
  assert.deepEqual(said(record), ['/private/tmp/w'])
})

test('a conversation with no extra folder is not judged', () => {
  const { asked, judge, open, said } = desk()
  const record = open(ALONE)
  judge.judge(record)
  judge.judge(record, true)
  assert.equal(asked.length, 0)
  assert.equal(said(record), undefined)
})

test('folders already judged, or being judged, are not asked of again', async () => {
  const { asked, told, move, open } = desk()
  open(WITH_API)
  // The body changing while the first question is out is not a reason to ask it twice.
  move(WITH_API)
  assert.equal(asked.length, 1)
  asked[0]?.answer(['/api'])
  await landed()
  move(WITH_API)
  assert.equal(asked.length, 1)
  assert.equal(told.length, 1)
})

test('asking again is asked of the disk whatever was judged, and what the answer gives is laid again whether or not it differs', async () => {
  const { asked, told, judge, open, said } = desk()
  const record = open(WITH_API)
  asked[0]?.answer(['/api'])
  await landed()
  assert.equal(told.length, 1)
  // The project's links may have changed: the folders are the same, and are asked of once more. What was judged is taken
  // off, and told so, until the answer is in, and the same answer is laid again and told as any other.
  judge.judge(record, true)
  assert.equal(asked.length, 2)
  assert.equal(told.length, 2)
  asked[1]?.answer(['/api'])
  await landed()
  assert.deepEqual(said(record), ['/api'])
  assert.equal(told.length, 3)
  judge.judge(record, true)
  assert.equal(asked.length, 3)
  asked[2]?.answer([])
  await landed()
  assert.deepEqual(said(record), [])
  assert.equal(told.length, 5)
  assert.deepEqual(told[4]?.projectRoots, [])
})

test('what was judged is taken off the conversation, and the windows told so, while its folders are asked of once more', async () => {
  const { asked, told, judge, open, said } = desk()
  const record = open(WITH_API)
  asked[0]?.answer(['/api'])
  await landed()
  assert.deepEqual(said(record), ['/api'])
  assert.equal(told.length, 1)
  // The project's links may have changed, and what they now allow may be less than what was judged: until the disk has
  // said, the conversation says nothing of its folders, to a reader here and to the windows alike.
  judge.judge(record, true)
  assert.equal(asked.length, 2)
  assert.equal(said(record), undefined)
  assert.equal(record.rootsJudged, null)
  assert.equal(told.length, 2)
  assert.equal(told[1]?.projectRoots, undefined)
  // Asked again while that question is out, there is nothing more to take off, and nothing more to tell.
  judge.judge(record, true)
  assert.equal(asked.length, 3)
  assert.equal(told.length, 2)
  asked[2]?.answer([])
  await landed()
  assert.deepEqual(said(record), [])
  assert.equal(told.length, 3)
  assert.deepEqual(told[2]?.projectRoots, [])
})

test('a window that cannot be told what was taken off is reported, and the folders are still asked of again', async () => {
  const { asked, failed, judge, open, said } = desk({ windowGone: true })
  const record = open(WITH_API)
  asked[0]?.answer(['/api'])
  await landed()
  assert.equal(failed.length, 1)
  judge.judge(record, true)
  assert.equal(failed.length, 2)
  assert.equal(said(record), undefined)
  assert.equal(asked.length, 2)
})

test('an answer overtaken by a newer question is dropped, whichever lands first', async () => {
  const { asked, told, judge, open, said } = desk()
  const record = open(WITH_API)
  judge.judge(record, true)
  assert.equal(asked.length, 2)
  asked[1]?.answer(['/api'])
  await landed()
  assert.deepEqual(said(record), ['/api'])
  // What the earlier question found may predate whatever made the later one necessary.
  asked[0]?.answer([])
  await landed()
  assert.deepEqual(said(record), ['/api'])
  assert.equal(told.length, 1)
})

test('an answer landing before the newer question\'s own is dropped too', async () => {
  const { asked, told, judge, open, said } = desk()
  const record = open(WITH_API)
  judge.judge(record, true)
  asked[0]?.answer([])
  await landed()
  assert.equal(said(record), undefined)
  assert.equal(told.length, 0)
  asked[1]?.answer(['/api'])
  await landed()
  assert.deepEqual(said(record), ['/api'])
  assert.equal(told.length, 1)
})

test('an answer is laid only on the conversation it was asked of', async () => {
  const { asked, registry, told, open, said } = desk()
  const gone = open(WITH_API)
  registry.delete(RUNTIME, ID)
  const reopened = open(WITH_API)
  assert.notEqual(reopened, gone)
  assert.equal(asked.length, 2)
  // The question asked of a conversation that is gone has nobody to tell.
  asked[0]?.answer(['/notes'])
  await landed()
  assert.equal(told.length, 0)
  assert.equal(said(reopened), undefined)
  assert.equal(said(gone), undefined)
  asked[1]?.answer(['/api'])
  await landed()
  assert.deepEqual(said(reopened), ['/api'])
  assert.equal(told.length, 1)
})

test('an answer for a conversation that is gone is not told to anyone', async () => {
  const { asked, registry, told, open } = desk()
  open(WITH_API)
  registry.delete(RUNTIME, ID)
  asked[0]?.answer(['/api'])
  await landed()
  assert.equal(told.length, 0)
})

test('a host that has stopped asks nothing, and tells nothing of what it was asked', async () => {
  const stopped = desk()
  stopped.state.stopped = true
  const record = stopped.open(WITH_API)
  stopped.judge.judge(record, true)
  assert.equal(stopped.asked.length, 0)

  const stopping = desk()
  const other = stopping.open(WITH_API)
  stopping.state.stopped = true
  stopping.asked[0]?.answer(['/api'])
  await landed()
  assert.equal(stopping.told.length, 0)
  assert.equal(stopping.said(other), undefined)
})

test('a question that failed is reported, and is asked again when the folders next change', async () => {
  const { asked, failed, told, move, open, said } = desk()
  const record = open(WITH_API)
  asked[0]?.fail(new Error('the disk would not say'))
  await landed()
  assert.equal(failed.length, 1)
  assert.equal(told.length, 0)
  move(WITH_API)
  assert.equal(asked.length, 2)
  asked[1]?.answer(['/api'])
  await landed()
  assert.deepEqual(said(record), ['/api'])
})

test('a window that cannot be told is reported, and what was judged stands', async () => {
  const { asked, failed, open, said } = desk({ windowGone: true })
  const record = open(WITH_API)
  asked[0]?.answer(['/api'])
  await landed()
  assert.equal(failed.length, 1)
  assert.deepEqual(said(record), ['/api'])
})

test('folders the conversation goes on to are judged on their own, and the earlier answer is not laid over them', async () => {
  const { asked, told, move, open, said } = desk()
  const record = open(WITH_API)
  move(WITH_NOTES)
  assert.equal(asked.length, 2)
  assert.deepEqual(asked[1]?.roots, WITH_NOTES)
  asked[0]?.answer(['/api'])
  await landed()
  assert.equal(said(record), undefined)
  assert.equal(told.length, 0)
  asked[1]?.answer(['/notes'])
  await landed()
  assert.deepEqual(said(record), ['/notes'])
  assert.equal(told.length, 1)
})

test('an answer about other folders than the conversation has again is not kept over what is judged of them', async () => {
  const { asked, told, move, open, said } = desk()
  const record = open(WITH_API)
  asked[0]?.answer(['/api'])
  await landed()
  assert.equal(told.length, 1)
  move(WITH_NOTES)
  assert.equal(said(record), undefined)
  assert.equal(asked.length, 2)
  // Back to the folders already judged: that judgement stands again, and nothing new is asked for them.
  move(WITH_API)
  assert.deepEqual(said(record), ['/api'])
  assert.equal(asked.length, 2)
  // The question about the other folders lands now, and is of nothing the conversation has.
  asked[1]?.answer(['/notes'])
  await landed()
  assert.deepEqual(said(record), ['/api'])
  assert.deepEqual(record.rootsJudged?.projectRoots, ['/api'])
  assert.equal(told.length, 1)
})

test('an answer arriving once the conversation has no extra folder is not kept, and the folders are asked of afresh when they come back', async () => {
  const { asked, told, move, open, said } = desk()
  const record = open(WITH_API)
  move(ALONE)
  asked[0]?.answer(['/api'])
  await landed()
  assert.equal(told.length, 0)
  assert.equal(record.rootsJudged, null)
  move(WITH_API)
  assert.equal(asked.length, 2)
  asked[1]?.answer(['/api'])
  await landed()
  assert.deepEqual(said(record), ['/api'])
  assert.equal(told.length, 1)
})

test('a conversation left with no extra folder keeps what was judged until the project\'s links may have changed', async () => {
  const { asked, judge, move, open, said } = desk()
  const record = open(WITH_API)
  asked[0]?.answer(['/api'])
  await landed()
  move(ALONE)
  assert.equal(said(record), undefined)
  // Nothing has changed the links: the same folders again are the same judgement.
  move(WITH_API)
  assert.deepEqual(said(record), ['/api'])
  assert.equal(asked.length, 1)
  // Once they may have, what was judged of folders it no longer has is not laid over them when they come back.
  move(ALONE)
  judge.judge(record, true)
  assert.equal(record.rootsJudged, null)
  assert.equal(asked.length, 1)
  move(WITH_API)
  assert.equal(said(record), undefined)
  assert.equal(asked.length, 2)
})

test('a question under way when the folders are gone is not taken for the one asked when they come back', async () => {
  const { asked, judge, told, move, open, said } = desk()
  const record = open(WITH_API)
  move(ALONE)
  // The links may have changed since that question was asked.
  judge.judge(record, true)
  move(WITH_API)
  assert.equal(asked.length, 2)
  asked[0]?.answer(['/api'])
  await landed()
  assert.equal(said(record), undefined)
  assert.equal(told.length, 0)
  asked[1]?.answer([])
  await landed()
  assert.deepEqual(said(record), [])
  assert.equal(told.length, 1)
})

test('a folder judged the host\'s own is remembered as given when the links change and it is no longer one', async () => {
  const { asked, judge, open, said } = desk()
  const record = open(WITH_API)
  asked[0]?.answer(['/api'])
  await landed()
  assert.deepEqual(record.rootsGiven, ['/api'])
  // The repository was unlinked: asked again, the folder is no longer the project's, though the host gave it.
  judge.judge(record, true)
  assert.equal(said(record), undefined)
  asked[1]?.answer([])
  await landed()
  assert.deepEqual(said(record), [])
  assert.deepEqual(record.rootsGiven, ['/api'])
})

test('what an answer says that a later question has overtaken is not remembered as given', async () => {
  const { asked, judge, open } = desk()
  const record = open(WITH_API)
  // The links may have changed while the first question was out, so it is asked again and the first answer is let go.
  judge.judge(record, true)
  asked[0]?.answer(['/api'])
  await landed()
  assert.deepEqual(record.rootsGiven, [])
  asked[1]?.answer([])
  await landed()
  assert.deepEqual(record.rootsGiven, [])
})
