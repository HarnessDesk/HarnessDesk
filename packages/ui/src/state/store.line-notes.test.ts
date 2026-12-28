import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'

import { runtimeId, sessionId, sessionKey, type HostMethodName, type SessionSummary } from '@harnessdesk/protocol'

import { parseDiff, type DiffLine } from '../editor/diff'
import { quoteDiffLines } from '../editor/quote'
import { lineNotes } from '../lib/line-notes'
import type { TransportEvents } from '../lib/transport'
import { AppStore } from './store'

const runtime = runtimeId('reviewer')
const first = sessionId('review-notes')
const second = sessionId('other-review-notes')
const path = 'review.txt'
let sandbox: string
let worktree: string
let quotes: [string, string]

beforeAll(() => {
  sandbox = mkdtempSync(join(tmpdir(), 'review-notes-'))
  worktree = join(sandbox, 'review')
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' })
  git(sandbox, 'init', '-q')
  writeFileSync(join(sandbox, path), 'before\n')
  git(sandbox, 'add', path)
  git(sandbox, '-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Add review fixture')
  git(sandbox, 'worktree', 'add', '-q', '--detach', worktree)
  writeFileSync(join(worktree, path), 'first change\nsecond change\n')
  const lines = parseDiff(git(worktree, 'diff', '--no-ext-diff', '--', path))
    .filter((line): line is DiffLine & { kind: 'add' } => line.kind === 'add')
  quotes = [quoteDiffLines(path, lines.slice(0, 1))!, quoteDiffLines(path, lines.slice(1, 2))!]
  expect(quotes).toEqual([
    'review.txt:1\n```diff\n+first change\n```\n',
    'review.txt:2\n```diff\n+second change\n```\n',
  ])
})

afterEach(() => {
  lineNotes.clear(sessionKey(runtime, first))
  lineNotes.clear(sessionKey(runtime, second))
})

afterAll(() => {
  if (sandbox) rmSync(sandbox, { recursive: true, force: true })
})

const row = (id = first): SessionSummary => ({ id, runtime, cwd: worktree, status: { type: 'notLoaded' }, createdAt: 0, updatedAt: 0 })

const addNotes = (id = first) => {
  const key = sessionKey(runtime, id)
  lineNotes.add(key, quotes[0], 'Keep the existing explanation.')
  lineNotes.add(key, quotes[1], 'Add an example here.')
  return lineNotes.of(key)
}

const desk = () => {
  const store = new AppStore('ws://localhost:0/')
  const { handlers } = store.transport as unknown as { handlers: TransportEvents }
  const removed = (deleted = false) => handlers.onNotification({
    method: 'session/removed', params: { runtime, sessionId: first, deleted },
  })
  const index = (upserted: SessionSummary[]) => handlers.onNotification({
    method: 'session/indexChanged', params: { upserted, removed: [] },
  })
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: {
    sessionId: typeof first
    archived?: boolean
    removed?: boolean
  }) => {
    if (method === 'session/archive') index([{ ...row(params.sessionId), archived: params.archived }])
    if (method === 'session/remove' && params.removed) {
      removed()
      return { undoUntil: Date.now() + 8_000 }
    }
    if (method === 'session/remove' && params.removed === false) {
      index([row()])
      return { undoUntil: null }
    }
    return null
  }) as never)
  return { store, removed, index }
}

const undo = (store: AppStore, method: HostMethodName, count = 1) => {
  const notices = store.getSnapshot().notices
  expect(notices).toHaveLength(1)
  expect(notices[0]?.action?.label).toBe('Undo')
  notices[0]?.action?.run()
  return vi.waitFor(() => {
    const calls = vi.mocked(store.transport.request).mock.calls.filter(([called]) => called === method)
    expect(calls).toHaveLength(count * 2)
    const restored = calls.slice(count).map(([, params]) => params)
    const setting = method === 'session/archive' ? { archived: false } : { removed: false }
    expect(restored).toEqual((count === 1 ? [first] : [first, second]).map(sessionId => ({ runtime, sessionId, ...setting })))
  })
}

it('keeps both unsent diff notes and their quoted lines after undoing Archive', async () => {
  const { store } = desk()
  const notes = addNotes()
  await store.archiveSession(first, runtime)
  await undo(store, 'session/archive')
  expect(lineNotes.of(sessionKey(runtime, first))).toEqual(notes)
})

it('keeps each conversation’s unsent diff notes when undoing a bulk Archive', async () => {
  const { store } = desk()
  const notes = addNotes()
  const other = addNotes(second)
  await store.archiveSessions([row(), row(second)])
  await undo(store, 'session/archive', 2)
  expect(lineNotes.of(sessionKey(runtime, first))).toEqual(notes)
  expect(lineNotes.of(sessionKey(runtime, second))).toEqual(other)
})

it('keeps unsent diff notes when restoring from Archive later', async () => {
  const { store } = desk()
  const notes = addNotes()
  await store.archiveSession(first, runtime)
  expect(await store.unarchiveSession(first, runtime)).toBe(true)
  expect(lineNotes.of(sessionKey(runtime, first))).toEqual(notes)
})

it('keeps both unsent diff notes and their quoted lines after undoing Remove', async () => {
  const { store } = desk()
  const notes = addNotes()
  await store.removeSession(first, runtime)
  await undo(store, 'session/remove')
  expect(lineNotes.of(sessionKey(runtime, first))).toEqual(notes)
})

it('keeps unsent diff notes when another window removes and restores the conversation', () => {
  const { removed, index } = desk()
  const notes = addNotes()
  removed()
  index([row()])
  expect(lineNotes.of(sessionKey(runtime, first))).toEqual(notes)
})

it('releases the notes of a permanently deleted conversation', () => {
  const { removed } = desk()
  addNotes()
  const other = addNotes(second)
  removed(true)
  expect(lineNotes.of(sessionKey(runtime, first))).toEqual([])
  expect(lineNotes.of(sessionKey(runtime, second))).toEqual(other)
})
