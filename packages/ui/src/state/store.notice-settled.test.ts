import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  runtimeId,
  sessionId,
  sessionKey,
  type HostMethodName,
  type PluginInstance,
  type Session,
  type SessionSummary,
  type WireNotification,
  type WorkspaceEntry,
  type WorktreeMergeAsked,
} from '@harnessdesk/protocol'

import { AppStore, worktreeNotice, worktreeReviewNotice } from './store'
import type { TransportEvents } from '../lib/transport'

/**
 * A notice about one thing goes when that thing is settled, however it was settled, and does not follow the person to a
 * page it has nothing to do with. What they can still act on stays.
 *
 * `shown` is what `Notices` does with the queue: it draws each one and empties it. So everything after it asks whether
 * a toast already on screen was taken down, which only the withdrawal listener can do.
 */

const AGENT = runtimeId('codex')
const OTHER_AGENT = runtimeId('claude-code')
const REPO: WorkspaceEntry = { path: '/repo', realPath: '/repo', folderIdentity: '1:1:1', name: 'repo', lastOpenedAt: 2 }
const OTHER: WorkspaceEntry = { path: '/other', realPath: '/other', folderIdentity: '1:2:1', name: 'other', lastOpenedAt: 1 }
const CHANGED = 'The project folder changed or is no longer available. Open the intended folder again.'
const UNVERIFIED = 'The managed worktree could not be verified. Review it before reopening.'
const ID = sessionId('s-1')
const KEY = sessionKey(AGENT, ID)

const conversation = (id = 's-1', cwd = REPO.path): Session => ({
  id: sessionId(id), runtime: AGENT, cwd, title: null, status: { type: 'idle' }, createdAt: 0, updatedAt: 0, turns: [], itemsLoaded: true,
}) as unknown as Session
const row = (id = 's-1', patch: Partial<SessionSummary> = {}): SessionSummary => ({
  runtime: AGENT, id: sessionId(id), title: id, cwd: REPO.path, preview: null, status: { type: 'notLoaded' }, createdAt: 1, updatedAt: 2, ...patch,
}) as SessionSummary

let store: AppStore
let answers: Partial<Record<HostMethodName, unknown>>
let refused: Partial<Record<HostMethodName, Error>>
let gone: string[]

const refusal = (message: string, code?: string): Error => Object.assign(new Error(message), code ? { code } : {})
const handlers = () => (store.transport as unknown as { handlers: TransportEvents }).handlers
const notify = (notification: unknown) => handlers().onNotification(notification as WireNotification)
const settled = () => new Promise(resolve => setTimeout(resolve, 0))
/** Draws what is queued, as `Notices` does, and keeps a warning or an error in the inbox under its subject. */
const shown = () => {
  const drawn = [...store.getSnapshot().notices]
  for (const notice of drawn) {
    if (notice.level !== 'info' && notice.subject && !notice.action) {
      store.keep({ id: notice.subject, kind: `toast:${notice.level}`, tone: 'warning', title: notice.message, at: 1 })
    }
    store.dismissNotice(notice.id)
  }
  return drawn
}
/** The subject of the one toast just drawn that says `words`. */
const subjectOf = (words: string | RegExp): string => {
  const said = shown().filter(notice => typeof words === 'string' ? notice.message.includes(words) : words.test(notice.message))
  expect(said).toHaveLength(1)
  expect(said[0]!.subject).toBeTruthy()
  return said[0]!.subject!
}
const kept = () => store.getSnapshot().inbox.map(entry => entry.id)
const elsewhere = () => store.openDestination({ kind: 'library', section: 'changes' })

beforeEach(async () => {
  store = new AppStore('ws://localhost:0/')
  gone = []
  store.onNoticeWithdrawn(subject => gone.push(subject))
  answers = {
    'runtime/sessionDefaults': [],
    'workspace/open': (params: { path: string }) => (params.path === OTHER.path ? OTHER : REPO),
    'workspace/recent': [REPO, OTHER],
    'workspace/verifyFolder': true,
    'worktree/list': [],
    'session/index': { data: [], nextCursor: null },
  }
  refused = {}
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: never) => {
    if (refused[method]) throw refused[method]
    const answer = answers[method]
    return typeof answer === 'function' ? answer(params) : (answer ?? null)
  }) as never)
  await store.selectRuntime(AGENT)
  await store.openWorkspace(REPO.path)
  shown()
})
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

describe('a refusal about the project folder', () => {
  const SUB: WorkspaceEntry = { path: '/repo/sub', realPath: '/repo/sub', folderIdentity: '1:3:1', name: 'sub', lastOpenedAt: 3 }
  let blocked: Set<string>
  beforeEach(() => {
    blocked = new Set()
    answers['workspace/open'] = ({ path }: { path: string }) => {
      if (blocked.has(path)) throw refusal(CHANGED)
      return [OTHER, SUB].find(one => one.path === path) ?? REPO
    }
  })
  /** Refused as the folder is opened: a refusal that says which folder it is about. */
  const refusedOpen = async (path = OTHER.path) => {
    blocked.add(path)
    await store.openWorkspace(path)
    blocked.delete(path)
    return subjectOf(CHANGED)
  }
  const comeBack = async () => { window.dispatchEvent(new Event('focus')); await settled() }

  it('goes when that folder is opened again, with its copy in the inbox', async () => {
    const subject = await refusedOpen()
    expect(kept()).toContain(subject)

    await store.openWorkspace(OTHER.path, { chosen: true })

    expect(gone).toContain(subject)
    expect(kept()).not.toContain(subject)
  })

  it('leaves the screen with its page and stays in the inbox until that folder is opened', async () => {
    const subject = await refusedOpen()

    elsewhere()

    expect(gone).toContain(subject)
    expect(kept()).toContain(subject)
    await store.openWorkspace(OTHER.path, { chosen: true })
    expect(kept()).not.toContain(subject)
  })

  it('does not follow the person into another project', async () => {
    const subject = await refusedOpen()

    await store.openWorkspace(SUB.path)

    expect(gone).toContain(subject)
    expect(kept()).toContain(subject)
  })

  it('goes when the window is come back to and another window has opened the folder', async () => {
    const subject = await refusedOpen()

    answers['workspace/verifyFolder'] = false
    await comeBack()
    expect(gone).not.toContain(subject)

    answers['workspace/verifyFolder'] = true
    await comeBack()
    expect(gone).toContain(subject)
    expect(kept()).not.toContain(subject)
  })

  it('goes when a folder that could not be verified can be', async () => {
    answers['workspace/verifyFolder'] = false
    await store.startSessionIn(REPO.path)
    const subject = subjectOf('could not be verified')

    answers['workspace/verifyFolder'] = true
    await store.startSessionIn(REPO.path)

    expect(gone).toContain(subject)
  })

  it('is not settled by the folder around it, such as the page’s own project being opened again', async () => {
    blocked.add(SUB.path)
    await store.reopenWorkspaceInPlace(SUB.path)
    const subject = subjectOf(CHANGED)
    await settled()
    await store.openWorkspace(REPO.path)
    await comeBack()
    expect(gone).not.toContain(subject)

    blocked.delete(SUB.path)
    await store.reopenWorkspaceInPlace(SUB.path)
    expect(gone).toContain(subject)
  })

  it('that names no folder of its own is settled by none', async () => {
    store.notice('error', '/a is outside every folder and repository opened here. Open it first.')
    store.notice('error', '/b is outside every folder and repository opened here. Open it first.')
    expect(shown().map(notice => notice.subject)).toEqual([undefined, undefined])

    await store.openWorkspace(OTHER.path)

    expect(gone).toEqual([])
  })

  it('said about something else is not filed under the current project', async () => {
    store.notice('error', `The sites could not be saved. ${CHANGED}`)
    expect(shown().map(notice => notice.subject)).toEqual([undefined])

    await store.openWorkspace(REPO.path, { chosen: true })
    await comeBack()

    expect(gone).toEqual([])
  })

  const elsewhereOnly = async (subject: string) => {
    await store.openWorkspace(REPO.path, { chosen: true })
    await comeBack()
    expect(gone).not.toContain(subject)
  }

  it('over a conversation’s own folder, met forking it, goes only when a fork goes through', async () => {
    refused['session/fork'] = refusal(CHANGED)
    await store.forkSession(KEY)
    const subject = subjectOf(CHANGED)
    await elsewhereOnly(subject)

    delete refused['session/fork']
    answers['session/fork'] = conversation('s-copy')
    await store.forkSession(KEY)

    expect(gone).toContain(subject)
    expect(kept()).not.toContain(subject)
  })

  it('over a conversation’s own folder, met sending to it, goes only when a message gets through', async () => {
    refused['turn/queue'] = refusal(CHANGED)
    expect(await store.queue([{ type: 'text', text: 'Go on' }], KEY)).toBe(false)
    const subject = subjectOf(CHANGED)
    await elsewhereOnly(subject)

    delete refused['turn/queue']
    expect(await store.queue([{ type: 'text', text: 'Go on' }], KEY)).toBe(true)

    expect(gone).toContain(subject)
    expect(kept()).not.toContain(subject)
  })

  it('over a conversation’s own folder, met following it, goes only when that folder is opened for it', async () => {
    const blockedAt = (path: string) => ({ path: asked }: { path: string }) => {
      if (asked === path) throw refusal(CHANGED)
      return asked === OTHER.path ? OTHER : REPO
    }
    const open = answers['workspace/open']
    answers['workspace/open'] = blockedAt(OTHER.path)
    answers['session/read'] = conversation('s-1', OTHER.path)
    answers['session/resume'] = conversation('s-1', OTHER.path)
    await store.openSession(ID, { runtime: AGENT })
    const subject = subjectOf(CHANGED)

    // Whatever stands at that path now verifies; it need not be the conversation's own folder.
    await comeBack()
    expect(gone).not.toContain(subject)

    answers['workspace/open'] = open
    await store.openWorkspace(REPO.path)
    await store.openSession(ID, { runtime: AGENT })

    expect(gone).toContain(subject)
    expect(kept()).not.toContain(subject)
  })

  it('met opening a conversation goes when the conversation opens, not when the project does', async () => {
    refused['session/read'] = refusal(CHANGED)
    refused['session/resume'] = refusal(CHANGED)
    await store.openSession(ID, { runtime: AGENT })
    const subject = subjectOf(CHANGED)
    await elsewhereOnly(subject)

    delete refused['session/read']
    delete refused['session/resume']
    answers['session/read'] = conversation()
    answers['session/resume'] = conversation()
    await store.openSession(ID, { runtime: AGENT })

    expect(gone).toContain(subject)
    expect(kept()).not.toContain(subject)
  })
})

describe('a refusal about a worktree', () => {
  const TREE = '/state/worktrees/repo-1a/parser'
  const AGAIN = 'The worktree changed. Review it again before removing it.'
  const NO_BRANCH = `The worktree at ${TREE} has 2 commits that no branch has, so nothing was deleted. Make a branch or a tag for them first.`

  it('asking for another review goes when the worktree is removed', async () => {
    refused['worktree/remove'] = refusal(AGAIN, 'worktreeChanged')
    expect(await store.removeWorktree(TREE, false, 'first')).toBe('changed')
    const subject = subjectOf('Review it again')
    expect(subject).toBe(worktreeReviewNotice(TREE))

    delete refused['worktree/remove']
    answers['worktree/remove'] = { branch: 'harnessdesk/parser' }
    expect(await store.removeWorktree(TREE, false, 'second')).toBe(true)

    expect(gone).toContain(subject)
    expect(kept()).not.toContain(subject)
  })

  it('that names what to do first is handed to the dialog, stays on another page, and goes with the worktree', async () => {
    refused['worktree/remove'] = refusal(NO_BRANCH)
    expect(await store.removeWorktree(TREE, false, 'first')).toEqual({ refused: NO_BRANCH })
    const subject = subjectOf('no branch')
    expect(subject).toBe(worktreeNotice(TREE))

    elsewhere()
    expect(gone).not.toContain(subject)

    delete refused['worktree/remove']
    answers['worktree/remove'] = { branch: 'harnessdesk/parser' }
    await store.removeWorktree(TREE, false, 'second')
    expect(gone).toContain(subject)
    expect(kept()).not.toContain(subject)
  })

  it('asking for another review goes when the worktree is brought home', async () => {
    refused['worktree/bringHome'] = refusal('The worktree changed, so nothing moved. Review it again before bringing it back.', 'worktreeChanged')
    expect(await store.bringWorktreeHome(TREE)).toBe('changed')
    const subject = subjectOf('Review it again')

    delete refused['worktree/bringHome']
    answers['worktree/bringHome'] = { root: REPO.path, branch: 'harnessdesk/parser', from: 'main' }
    expect(await store.bringWorktreeHome(TREE)).toBeNull()

    expect(gone).toContain(subject)
  })
})

describe('a refusal to open a conversation', () => {
  const refuseBoth = (error: Error) => { refused['session/read'] = error; refused['session/resume'] = error }
  const answerBoth = () => {
    delete refused['session/read']
    delete refused['session/resume']
    answers['session/read'] = conversation()
    answers['session/resume'] = conversation()
  }

  it('goes when the worktree that could not be verified can be', async () => {
    refuseBoth(refusal(UNVERIFIED))
    await store.openSession(ID, { runtime: AGENT })
    const subject = subjectOf(UNVERIFIED)

    answerBoth()
    await store.openSession(ID, { runtime: AGENT })

    expect(gone).toContain(subject)
    expect(kept()).not.toContain(subject)
  })

  it('does not follow the person to another conversation', async () => {
    refuseBoth(refusal(UNVERIFIED))
    await store.openSession(ID, { runtime: AGENT })
    const subject = subjectOf(UNVERIFIED)

    answerBoth()
    answers['session/read'] = conversation('s-2')
    answers['session/resume'] = conversation('s-2')
    await store.openSession(sessionId('s-2'), { runtime: AGENT })

    expect(gone).toContain(subject)
    expect(kept()).toContain(subject)
  })

  const held = async () => {
    answers['session/read'] = conversation()
    refused['session/resume'] = refusal('Another window has this conversation.', 'sessionBusy')
    await store.openSession(ID, { runtime: AGENT })
    return subjectOf('Another window')
  }

  it('about one held elsewhere goes when it opens, though its toast is already up', async () => {
    const subject = await held()
    answerBoth()
    await store.openSession(ID, { runtime: AGENT })
    expect(gone).toContain(subject)
  })

  it('about one held elsewhere goes when a message gets through', async () => {
    const subject = await held()
    expect(await store.queue([{ type: 'text', text: 'Go on' }], KEY)).toBe(true)
    expect(gone).toContain(subject)
  })

  it('about one refused in the background is not taken down by going to it', async () => {
    answers['session/read'] = conversation('s-2')
    answers['session/resume'] = conversation('s-2')
    await store.openSession(sessionId('s-2'), { runtime: AGENT })
    answers['session/read'] = conversation()
    refused['session/resume'] = refusal('Another window has this conversation.', 'sessionBusy')
    await store.openSession(ID, { runtime: AGENT, reveal: false })
    const subject = subjectOf('Another window')

    await store.openSession(ID, { runtime: AGENT })

    expect(gone).not.toContain(subject)
  })

  it('about one held elsewhere steps off for a visit elsewhere, and is back with its conversation', async () => {
    const subject = await held()

    elsewhere()
    expect(gone).toContain(subject)
    expect(shown()).toEqual([])
    store.returnToWork()
    await settled()

    const back = shown()
    expect(back.map(notice => [notice.subject, notice.action?.label])).toEqual([[subject, 'Continue in a copy']])
  })

  it('about one held elsewhere is not taken down while its own conversation is opened again', async () => {
    const subject = await held()

    await store.openSession(ID, { runtime: AGENT })

    expect(gone).not.toContain(subject)
    expect(subjectOf('Another window')).toBe(subject)
  })

  it('about one held elsewhere does not come back once the conversation has opened', async () => {
    await held()
    elsewhere()
    answerBoth()
    const said = vi.spyOn(store, 'resultNotice')
    await store.openSession(ID, { runtime: AGENT })
    await settled()
    // Not even for the moment it takes to open: it is no longer so.
    expect(said).not.toHaveBeenCalled()

    elsewhere()
    store.returnToWork()
    await settled()

    expect(shown()).toEqual([])
  })

  it('offering a copy that carries the refused message stays where it is', async () => {
    const subject = await held()
    refused['turn/queue'] = refusal('Another window has this conversation.', 'sessionBusy')
    await store.queue([{ type: 'text', text: 'Go on' }], KEY)
    expect(subjectOf('Another window')).toBe(subject)

    elsewhere()

    expect(gone).not.toContain(subject)
  })

  it('about an archived one goes when another window unarchives it', async () => {
    answers['session/read'] = conversation()
    refused['session/resume'] = refusal('This conversation is archived.', 'sessionArchived')
    await store.openSession(ID, { runtime: AGENT })
    const subject = subjectOf('is archived')

    notify({ method: 'session/indexChanged', params: { upserted: [row('s-1', { archived: false })], removed: [] } })

    expect(gone).toContain(subject)
  })

  it('about one held elsewhere goes when the conversation is deleted', async () => {
    const subject = await held()
    notify({ method: 'session/removed', params: { runtime: AGENT, sessionId: ID, deleted: true } })
    expect(gone).toContain(subject)
  })
})

describe('a warning about options a draft could not load', () => {
  const failing = async () => {
    refused['runtime/sessionDefaults'] = refusal('No route.')
    store.newDraft()
    await store.loadDraftOptions({ fresh: true })
    return subjectOf('options')
  }

  it('goes when they load', async () => {
    const subject = await failing()
    delete refused['runtime/sessionDefaults']
    await store.loadDraftOptions({ fresh: true })
    expect(gone).toContain(subject)
    expect(kept()).not.toContain(subject)
  })

  it('leaves with its agent, though its toast is already up', async () => {
    const subject = await failing()
    delete refused['runtime/sessionDefaults']
    answers['runtime/sessionDefaults'] = () => new Promise(() => {})
    void store.selectRuntime(OTHER_AGENT)
    expect(gone).toContain(subject)
  })

  it('leaves with its page', async () => {
    const subject = await failing()
    elsewhere()
    expect(gone).toContain(subject)
    expect(kept()).toContain(subject)
  })
})

describe('a notice about archived or removed conversations', () => {
  it('about a removal goes when another window undoes it', async () => {
    answers['session/remove'] = { undoUntil: Date.now() + 60_000 }
    await store.removeSession(ID, AGENT)
    const subject = subjectOf('Removed from HarnessDesk')

    notify({ method: 'session/indexChanged', params: { upserted: [row()], removed: [] } })

    expect(gone).toContain(subject)
  })

  it('about an archive goes when another window deletes the conversation', async () => {
    await store.archiveSession(ID, AGENT, 'Greeting')
    const subject = subjectOf('Archived')

    notify({ method: 'session/removed', params: { runtime: AGENT, sessionId: ID, deleted: true } })

    expect(gone).toContain(subject)
  })

  const running = { runtime: AGENT, sessionId: 's-1', title: 'Greeting', running: 'It is still working.', runs: { kind: 'working' } }

  it('about a Stop that failed stays when what it could not stop ends by itself: its Restore is still the way back', async () => {
    vi.useFakeTimers()
    let rows: unknown[] = [running]
    answers['session/archivedRunning'] = () => rows
    answers['session/archive'] = () => { throw new Error('The agent did not answer.') }
    handlers().onStatus('open')
    shown()
    await store.stopArchived({ runtime: AGENT, sessionId: ID, title: 'Greeting' })
    await vi.advanceTimersByTimeAsync(0)
    const subject = subjectOf('could not be stopped')
    expect(gone).not.toContain(subject)

    rows = []
    await vi.advanceTimersByTimeAsync(6_000)

    expect(gone).not.toContain(subject)
  })

  it('about two keeps its Restore when the next Stop is for one of them alone', async () => {
    answers['session/archive'] = ({ sessionId: id, stop }: { sessionId: string; stop?: boolean }) => {
      if (!stop) return { running: 'It is still working.' }
      if (id === 's-2') throw new Error('The agent did not answer.')
      return null
    }
    await store.archiveSessions([row('s-1'), row('s-2')])
    shown().find(notice => notice.stop)!.stop!.run()
    await settled()
    const subject = subjectOf('could not be stopped')

    await new Promise(resolve => setTimeout(resolve, 2))
    await store.stopArchived({ runtime: AGENT, sessionId: sessionId('s-2'), title: 's-2' })

    expect(gone).not.toContain(subject)
  })

  it('about a Stop that failed gives way to the next Stop of the same one', async () => {
    answers['session/archive'] = () => { throw new Error('The agent did not answer.') }
    await store.stopArchived({ runtime: AGENT, sessionId: ID, title: 'Greeting' })
    const subject = subjectOf('could not be stopped')

    delete answers['session/archive']
    await new Promise(resolve => setTimeout(resolve, 2))
    await store.stopArchived({ runtime: AGENT, sessionId: ID, title: 'Greeting' })

    expect(gone).toContain(subject)
  })
})

it('a warning that a plugin did not start goes when the plugin is turned off', async () => {
  const plugin = (enabled: boolean) => ({ identity: { id: 'p', name: 'Fixture' }, state: { type: enabled ? 'failed' : 'disposed', message: 'No.' }, enabled }) as unknown as PluginInstance
  answers['plugin/list'] = [plugin(true)]
  await store.loadPlugins()
  store.pluginStartWarning('p', 'Fixture installed, but not started. No.')
  const subject = subjectOf('not started')

  answers['plugin/list'] = [plugin(false)]
  await store.loadPlugins()

  expect(gone).toContain(subject)
  expect(kept()).not.toContain(subject)
})

describe('a notice that a conversation needs a look', () => {
  const merge: WorktreeMergeAsked = { path: '/trees/parser', base: 'main', branch: 'harnessdesk/parser', phase: 'stopped', at: 2, reason: 'Not merged into main.' }
  const hear = (next: WorktreeMergeAsked | null) => notify({ method: 'worktree/mergeAsked', params: { runtime: AGENT, sessionId: ID, merge: next } })

  it('takes down nothing where nothing was said', () => {
    // A toaster told to take down an id it has not seen can swallow the toast said next under it.
    hear({ ...merge, phase: 'waiting' })
    expect(gone).toEqual([])
  })

  it('about a stopped merge goes when another window answers it', () => {
    hear(merge)
    const subject = subjectOf('Not merged')
    hear(null)
    expect(gone).toContain(subject)
  })

  it('about a stopped merge goes when the conversation is opened some other way', async () => {
    hear(merge)
    const subject = subjectOf('Not merged')
    answers['session/read'] = conversation()
    answers['session/resume'] = conversation()
    await store.openSession(ID, { runtime: AGENT })
    expect(gone).toContain(subject)
  })

  const unconfirmed = async () => {
    Object.assign(store.getSnapshot(), { failedStarts: [{ id: 'a', session: KEY, delivery: 'unconfirmed' }] })
    answers['session/read'] = conversation()
    answers['session/resume'] = conversation()
    await store.retryFailedStart('a')
    await settled()
    return subjectOf('could not confirm')
  }

  it('about a message that may not have arrived stays until the agent answers it', async () => {
    const subject = await unconfirmed()
    expect(gone).not.toContain(subject)
    elsewhere()
    expect(gone).not.toContain(subject)

    const sent = { id: 'i-1', type: 'userMessage', content: [{ type: 'text', text: 'Fix it' }] }
    handlers().onEvent(AGENT, { type: 'turn/started', sessionId: ID, turn: { id: 't-1', status: 'inProgress', items: [sent] } } as never)
    // The desk's own copy can show the message whether or not the agent has it.
    expect(gone).not.toContain(subject)

    handlers().onEvent(AGENT, { type: 'item/completed', sessionId: ID, turnId: 't-1', item: { id: 'i-2', type: 'assistantMessage', text: 'On it.' } } as never)
    expect(gone).toContain(subject)
  })
})

describe('a notice that a draft could not read Git', () => {
  const failing = async () => {
    Object.assign(store.getSnapshot(), { workspace: { ...REPO, repo: null, git: null } })
    refused['git/status'] = refusal('Git could not confirm which repository this folder belongs to. Try again.')
    store.newDraft()
    expect(await store.queue([{ type: 'text', text: 'Read this folder' }])).toBe(false)
    const [said] = shown().filter(notice => /Git/.test(notice.message))
    return said!
  }

  it('steps off with its draft’s page, and is back with it', async () => {
    const said = await failing()

    elsewhere()
    expect(gone).toContain(said.subject)
    store.returnToWork()
    await settled()

    expect(shown().map(notice => [notice.subject, notice.action?.label])).toEqual([[said.subject, 'Use Local']])
  })

  it('does not come back once Use Local was pressed, even where the draft is as it was', async () => {
    const said = await failing()
    said.action!.run()
    // Unset again, as choosing the project anew leaves it: the draft is the one the toast was about.
    Object.assign(store.getSnapshot(), { draftPlace: null })

    elsewhere()
    store.returnToWork()
    await settled()

    expect(shown()).toEqual([])
  })
})
