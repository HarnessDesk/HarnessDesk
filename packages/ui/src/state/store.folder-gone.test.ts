import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  runtimeId,
  sessionId,
  sessionKey,
  type HostMethodName,
  type Session,
} from '@harnessdesk/protocol'

import { AppStore } from './store'

/**
 * A conversation whose folder is no longer on the machine.
 *
 * A known, stable state rather than something that happened: the folder will
 * still be gone at the next launch, and every conversation that ran in it is
 * in the same state. It used to arrive as an error toast per open — and
 * because a review room's three members all ran in one worktree, opening them
 * one after another produced three word-for-word identical toasts over three
 * perfectly readable transcripts, each waiting for its own × (#127).
 *
 * So: no toast, one fact keyed on the folder, and the surfaces read it. The
 * last test here is the one that matters most — an unrelated reopen failure
 * must still toast, or this fix is "swallow all errors" wearing a better name.
 */

const RUNTIME = runtimeId('cursor')
const ID = sessionId('s-1')
const KEY = sessionKey(RUNTIME, ID)
const GONE = '/w/worktrees/open-source-release-plan'

/** What the adapter says, and what the host now passes through undoubled. */
const SAID = `Agent cannot open this conversation: its folder no longer exists (${GONE}).`

const folderGone = (message = SAID): Error =>
  Object.assign(new Error(message), { code: 'sessionFolderGone' })

const session = (id: string, cwd = GONE): Session =>
  ({
    id: sessionId(id),
    runtime: RUNTIME,
    cwd,
    status: { type: 'idle' },
    createdAt: 0,
    updatedAt: 0,
    turns: [],
    itemsLoaded: true,
  }) as Session

let store: AppStore
let answers: Partial<Record<HostMethodName, unknown>>
let refusals: Partial<Record<HostMethodName, Error>>

beforeEach(() => {
  store = new AppStore('ws://localhost:0/')
  answers = { 'runtime/sessionDefaults': [] }
  refusals = {}
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) => {
    const refusal = refusals[method]
    if (refusal) throw refusal
    return answers[method] ?? null
  }) as never)
})

describe('opening a conversation whose folder is gone', () => {
  beforeEach(() => {
    answers['session/read'] = session('s-1')
    refusals['session/resume'] = folderGone()
  })

  it('says nothing in a toast, because nothing just happened', async () => {
    await store.openSession(ID, { runtime: RUNTIME })
    expect(store.getSnapshot().notices).toEqual([])
  })

  it('records the folder, with the refusal in the agent’s own words', async () => {
    await store.openSession(ID, { runtime: RUNTIME })
    expect(store.getSnapshot().foldersGone.get(GONE)).toBe(SAID)
  })

  it('keeps the transcript it already painted', async () => {
    await store.openSession(ID, { runtime: RUNTIME })
    expect(store.getSnapshot().sessions.get(KEY)).toBeDefined()
  })

  it('keeps it on a layout restore too, rather than emptying the pane', async () => {
    // The pane is the only place this transcript still exists — the host read
    // it from its own store because the agent could not. Emptying it on every
    // launch would throw away the copy and say nothing about why.
    await store.openSession(ID, { runtime: RUNTIME, restoring: true })
    expect(store.getSnapshot().sessions.get(KEY)).toBeDefined()
    expect(store.getSnapshot().foldersGone.get(GONE)).toBe(SAID)
  })

  it('is one fact for a room of members that shared the worktree', async () => {
    // The measured case: three Cursor conversations, one deleted worktree,
    // opened one after another. Three toasts before; one entry and none now.
    for (const id of ['s-1', 's-2', 's-3']) {
      answers['session/read'] = session(id)
      await store.openSession(sessionId(id), { runtime: RUNTIME })
    }
    expect(store.getSnapshot().foldersGone.size).toBe(1)
    expect(store.getSnapshot().notices).toEqual([])
  })

  it('forgets the folder once a conversation in it reopens', async () => {
    await store.openSession(ID, { runtime: RUNTIME })
    expect(store.getSnapshot().foldersGone.has(GONE)).toBe(true)

    // A conversation that opened is the only evidence the folder is back.
    delete refusals['session/resume']
    answers['session/resume'] = session('s-1')
    await store.openSession(ID, { runtime: RUNTIME })
    expect(store.getSnapshot().foldersGone.has(GONE)).toBe(false)
  })

  it('keeps a bound refusal on the captured folder until the conversation itself reopens', async () => {
    const alias = '/saved/project'
    const body = { ...session('s-1', alias), folderBinding: { path: GONE, identity: 'first' } }
    const legacy = { ...session('old', alias), folderBinding: null, folderGone: true }
    answers['session/index'] = { data: [legacy, { ...body, folderGone: false }] }
    await store.selectRuntime(RUNTIME)
    await store.loadHistory({ reset: true })
    answers['session/read'] = body
    await store.openSession(ID, { runtime: RUNTIME })
    expect(store.getSnapshot().foldersGone.get(GONE)).toBe(SAID)
    expect(store.getSnapshot().foldersGone.get(alias)).not.toBe(SAID)

    // A runtime can omit the host's folder binding on its successful resume.
    delete refusals['session/resume']
    answers['session/resume'] = { ...session('s-1', alias), folderGone: false }
    refusals['session/resume'] = folderGone()
    await store.openSession(ID, { runtime: RUNTIME })
    delete refusals['session/resume']
    // Reading it beside another resumes nothing, so it proves nothing about the folder.
    await store.openAdjacentSession(ID, RUNTIME)
    expect(store.getSnapshot().foldersGone.has(GONE)).toBe(true)
    await store.openSession(ID, { runtime: RUNTIME })
    expect(store.getSnapshot().foldersGone.has(GONE)).toBe(false)
    expect(store.getSnapshot().foldersGone.has(alias)).toBe(true)
  })
})

describe('listing conversations before anything opens them', () => {
  const LIVE = '/w/live-checkout'

  it('treats a conversation’s saved identity and the current project measurement as one folder after a device renumbering', async () => {
    const row = { ...session('s-1', LIVE), folderBinding: { path: LIVE, identity: '16777233:42:100' }, folderGone: false }
    answers['session/index'] = { data: [row] }
    answers['session/read'] = row
    answers['session/resume'] = row
    answers['workspace/open'] = { path: LIVE, realPath: LIVE, folderIdentity: '16777234:42:100', name: 'Project' }
    await store.selectRuntime(RUNTIME)
    await store.openWorkspace(LIVE)
    await store.loadHistory({ reset: true })
    await store.openSession(ID, { runtime: RUNTIME })
    const opens = vi.mocked(store.transport.request).mock.calls.filter(([method]) => method === 'workspace/open')
    expect(opens).toHaveLength(1)
    expect(store.getSnapshot().boundFolderStates.get(LIVE)?.size).toBe(1)
  })

  it('keeps an unavailable raw folder separate from the verified folder of a conversation opened through it', async () => {
    const alias = '/saved/project'
    const row = { runtime: RUNTIME, cwd: alias, createdAt: 1, updatedAt: 1, status: { type: 'idle' } }
    answers['session/index'] = { data: [
      { ...row, id: sessionId('unbound'), folderBinding: null, folderGone: true },
      { ...row, id: sessionId('selected'), folderBinding: { path: LIVE, identity: 'original' }, availableProjectFolder: LIVE, folderGone: false },
    ] }
    await store.selectRuntime(RUNTIME)
    await store.loadHistory({ reset: true })
    expect(store.getSnapshot().foldersGone.has(alias)).toBe(true)
    expect(store.getSnapshot().foldersGone.has(LIVE)).toBe(false)
  })

  it('can start in the explicitly reopened replacement while the old conversation stays missing', async () => {
    const row = { ...session('old', LIVE), folderBinding: { path: LIVE, identity: 'original' }, folderGone: true }
    answers['session/index'] = { data: [row] }
    await store.selectRuntime(RUNTIME)
    await store.loadHistory({ reset: true })
    answers['workspace/open'] = { path: LIVE, realPath: LIVE, folderIdentity: 'replacement', name: 'Project' }
    await store.openWorkspace(LIVE)
    await store.loadHistory({ reset: true })
    answers['session/create'] = session('new', LIVE)
    await store.newSession({ runtime: RUNTIME, cwd: LIVE })
    expect(store.transport.request).toHaveBeenCalledWith('session/create', expect.objectContaining({
      expectedFolder: { path: LIVE, identity: 'replacement' },
    }))
    expect(store.getSnapshot().boundFolderStates.get(LIVE)?.get('original')).toBeTruthy()
  })

  it('keeps Recents when navigation overtakes cold-start folder verification', async () => {
    const recent = { path: LIVE, realPath: LIVE, folderIdentity: 'current', name: 'Project', lastOpenedAt: 1 }
    let verify!: (value: boolean) => void
    answers['workspace/recent'] = [recent]
    answers['workspace/verifyFolder'] = new Promise<boolean>(resolve => { verify = resolve })
    const loading = store.loadWorkspaces()
    await vi.waitFor(() => expect(store.transport.request).toHaveBeenCalledWith('workspace/verifyFolder', { folder: { path: LIVE, identity: 'current' } }))
    store.openDestination({ kind: 'settings', route: { kind: 'section', section: 'general', focus: null } })
    verify(true)
    await loading
    expect(store.getSnapshot().workspaces).toEqual([recent])
    expect(store.getSnapshot().workspace).toBeNull()
  })

  it('uses the current measurement when restoring and refreshing a remembered replacement', async () => {
    const row = { ...session('old', LIVE), folderBinding: { path: LIVE, identity: 'original' }, folderGone: true }
    answers['session/index'] = { data: [row] }
    answers['workspace/recent'] = [{ path: LIVE, realPath: LIVE, folderIdentity: 'replacement', name: 'Project', lastOpenedAt: 1 }]
    answers['workspace/verifyFolder'] = true
    await store.selectRuntime(RUNTIME)
    await store.loadWorkspaces()
    await store.loadHistory({ reset: true })
    expect(store.getSnapshot().foldersGone.has(LIVE)).toBe(false)
    expect(store.getSnapshot().boundFolderStates.get(LIVE)?.get('original')).toBeTruthy()
    answers['session/create'] = session('new', LIVE)
    await store.newSession({ runtime: RUNTIME, cwd: LIVE })
    expect(store.transport.request).toHaveBeenCalledWith('session/create', expect.objectContaining({ expectedFolder: { path: LIVE, identity: 'replacement' } }))

    answers['workspace/verifyFolder'] = false
    await store.loadWorkspaces()
    await store.loadHistory({ reset: true })
    expect(store.getSnapshot().unavailableWorkspaceFolder).toBe(LIVE)
    expect(store.getSnapshot().boundFolderStates.get(LIVE)?.get('replacement')).toBeTruthy()
    expect(store.getSnapshot().foldersGone.has(LIVE)).toBe(true)
  })

  it.each(['main', 'adjacent'])('keeps the replacement folder available after a %s resume returns a live handle in the old directory', async pane => {
    const old = { ...session('s-1', LIVE), folderBinding: { path: LIVE, identity: 'old' } }
    answers['session/index'] = { data: [{ ...old, folderGone: true }] }
    answers['workspace/open'] = { path: LIVE, realPath: LIVE, folderIdentity: 'replacement', name: 'Project' }
    answers['session/read'] = old
    answers['session/resume'] = { ...old, folderGone: true }
    await store.selectRuntime(RUNTIME)
    await store.openWorkspace(LIVE)
    // The first index page can predate the workspace open. Its next measurement sees the move.
    answers['session/index'] = { data: [{ ...old, folderGone: false }] }
    await store.loadHistory({ reset: true })
    answers['session/index'] = { data: [{ ...old, folderGone: true }] }
    await store.loadHistory({ reset: true })
    expect(store.getSnapshot().boundFolderStates.get(LIVE)?.get('replacement')).toBeNull()
    await store.openSession(ID, { runtime: RUNTIME })
    if (pane === 'adjacent') {
      await store.openWorkspace(LIVE)
      await store.openAdjacentSession(ID, RUNTIME)
    }
    expect(store.getSnapshot().boundFolderStates.get(LIVE)?.get('replacement')).toBeNull()
    expect(store.getSnapshot().retainedFolderSessions.has(KEY)).toBe(true)
    await store.loadHistory({ reset: true })
    expect(store.getSnapshot().foldersGone.has(LIVE)).toBe(false)
    expect(store.getSnapshot().boundFolderStates.get(LIVE)?.get('old')).toBeTruthy()
    answers['session/create'] = session('new', LIVE)
    await store.newSession({ runtime: RUNTIME, cwd: LIVE })
    expect(store.transport.request).toHaveBeenCalledWith('session/create', expect.objectContaining({ expectedFolder: { path: LIVE, identity: 'replacement' } }))
    const handlers = (store.transport as unknown as { handlers: import('../lib/transport').TransportEvents }).handlers
    handlers.onEvent(RUNTIME, { type: 'session/detached', sessionId: ID })
    expect(store.getSnapshot().retainedFolderSessions.has(KEY)).toBe(false)
  })

  it('keeps a bound folder’s last measurement when its next listing has no observation', async () => {
    const bound = { id: sessionId('selected'), runtime: RUNTIME, cwd: '/saved/project', createdAt: 1, updatedAt: 1,
      status: { type: 'idle' }, folderBinding: { path: LIVE, identity: 'original' } }
    answers['session/index'] = { data: [{ ...bound, folderGone: true }] }
    await store.selectRuntime(RUNTIME)
    await store.loadHistory({ reset: true })
    expect(store.getSnapshot().foldersGone.has(LIVE)).toBe(true)
    answers['session/index'] = { data: [bound] }
    await store.loadHistory({ reset: true })
    expect(store.getSnapshot().foldersGone.has(LIVE)).toBe(true)
    answers['session/index'] = { data: [{ ...bound, folderGone: false }] }
    await store.loadHistory({ reset: true })
    expect(store.getSnapshot().foldersGone.has(LIVE)).toBe(false)
  })

  it('marks a folder in foldersGone immediately on listing, before any click', async () => {
    answers['session/index'] = {
      data: [
        {
          id: sessionId('ghost'),
          runtime: RUNTIME,
          cwd: GONE,
          status: { type: 'idle' },
          createdAt: 0,
          updatedAt: 0,
          folderGone: true,
        },
        {
          id: sessionId('alive'),
          runtime: RUNTIME,
          cwd: LIVE,
          status: { type: 'idle' },
          createdAt: 0,
          updatedAt: 0,
        },
      ],
      cursor: null,
    }
    await store.selectRuntime(RUNTIME)
    await store.loadHistory({ reset: true })

    // Marked before any click or openSession call (#294)
    expect(store.getSnapshot().foldersGone.has(GONE)).toBe(true)
    expect(store.getSnapshot().foldersGone.get(GONE)).toContain('folder no longer exists')
    // Control: existing folder is not marked
    expect(store.getSnapshot().foldersGone.has(LIVE)).toBe(false)
  })

  it('forgets the folder when a subsequent listing finds it restored', async () => {
    answers['session/index'] = {
      data: [
        {
          id: sessionId('ghost'),
          runtime: RUNTIME,
          cwd: GONE,
          status: { type: 'idle' },
          createdAt: 0,
          updatedAt: 0,
          folderGone: true,
        },
      ],
      cursor: null,
    }
    await store.selectRuntime(RUNTIME)
    await store.loadHistory({ reset: true })
    expect(store.getSnapshot().foldersGone.has(GONE)).toBe(true)

    // The folder is restored; the next listing reflects that.
    answers['session/index'] = {
      data: [
        {
          id: sessionId('ghost'),
          runtime: RUNTIME,
          cwd: GONE,
          status: { type: 'idle' },
          createdAt: 0,
          updatedAt: 0,
        },
      ],
      cursor: null,
    }
    await store.loadHistory({ reset: true })
    expect(store.getSnapshot().foldersGone.has(GONE)).toBe(false)
  })

  it('preserves an existing refusal sentence when a listing confirms the folder is gone', async () => {
    // A refusal already recorded the agent's exact words.
    answers['session/read'] = session('s-1', GONE)
    refusals['session/resume'] = folderGone(SAID)
    await store.openSession(sessionId('s-1'), { runtime: RUNTIME })
    expect(store.getSnapshot().foldersGone.get(GONE)).toBe(SAID)

    // A later listing confirms the folder is gone; it does not overwrite the agent's sentence.
    answers['session/index'] = {
      data: [
        {
          id: sessionId('s-1'),
          runtime: RUNTIME,
          cwd: GONE,
          status: { type: 'idle' },
          createdAt: 0,
          updatedAt: 0,
          folderGone: true,
        },
      ],
      cursor: null,
    }
    await store.loadHistory({ reset: true })
    expect(store.getSnapshot().foldersGone.get(GONE)).toBe(SAID)
  })
})

/**
 * The colder case: a conversation this desk has never opened, whose folder has
 * also gone. The host has no stored transcript to fall back on, so the read
 * fails with the reopen and nothing is painted — there is no pane to carry the
 * state and no transcript to call read-only.
 *
 * If the runtime is unavailable and the index is all the desk has, that
 * identity stays selected without pretending its preview is a transcript.
 */
describe('when the transcript could not be read either', () => {
  beforeEach(() => {
    refusals['session/resume'] = folderGone()
  })

  it('keeps indexed identities inline without a toast when the runtime is unavailable', async () => {
    /* The sidebar row is where the folder is written down when nothing was
       painted — so the list is loaded the way the app loads it, and only then
       do the reads start failing. */
    answers['session/index'] = {
      data: ['s-1', 's-2', 's-3'].map((id) => ({
        id: sessionId(id),
        runtime: RUNTIME,
        cwd: GONE,
        status: { type: 'idle' },
        createdAt: 0,
        updatedAt: 0,
      })),
      cursor: null,
    }
    await store.selectRuntime(RUNTIME)
    await store.loadHistory({ reset: true })
    expect(store.getSnapshot().history).toHaveLength(3)

    refusals['session/read'] = folderGone()
    for (const id of ['s-1', 's-2', 's-3']) {
      await store.openSession(sessionId(id), { runtime: RUNTIME })
    }

    expect(store.getSnapshot().notices).toEqual([])
    for (const id of ['s-1', 's-2', 's-3']) {
      expect(store.getSnapshot().sessions.get(sessionKey(RUNTIME, sessionId(id)))).toMatchObject({
        id: sessionId(id), runtime: RUNTIME, cwd: GONE, status: { type: 'idle' }, turns: [], itemsLoaded: false,
      })
    }
    // The indexed folder carries the useful reason beside each retained identity.
    expect(store.getSnapshot().foldersGone.get(GONE)).toBe(SAID)
  })
})

describe('every other reason a conversation will not reopen', () => {
  it('still says so, because that one is news', async () => {
    // The control on the change above. A reopen that failed for any other
    // reason is an occurrence, it may pass on a retry, and there is no state
    // on screen that explains it — so it keeps its toast.
    answers['session/read'] = session('s-1', '/w')
    refusals['session/resume'] = new Error('Cursor could not reopen this conversation: Session not found')

    await store.openSession(ID, { runtime: RUNTIME })

    expect(store.getSnapshot().notices.at(-1)?.message).toContain('Session not found')
    expect(store.getSnapshot().foldersGone.size).toBe(0)
  })

  it('is not silenced by a folder that went missing for some other conversation', async () => {
    answers['session/read'] = session('s-1')
    refusals['session/resume'] = folderGone()
    await store.openSession(ID, { runtime: RUNTIME })
    expect(store.getSnapshot().notices).toEqual([])

    // A different conversation, a folder that is fine, an unrelated failure.
    answers['session/read'] = session('s-9', '/w/live')
    refusals['session/resume'] = new Error('Cursor is not running.')
    await store.openSession(sessionId('s-9'), { runtime: RUNTIME })

    expect(store.getSnapshot().notices.at(-1)?.message).toContain('not running')
  })
})

/**
 * The way out, and whether it actually leads anywhere.
 *
 * "Open a copy in another folder" promises the word *another*. It carried the
 * source conversation's folder onto the draft — correct for an ordinary
 * hand-off, where the packet names the folder as ground truth, and exactly
 * wrong here, because that folder is the one the app has just proved is gone.
 * Sending hit the same wall the banner exists to escape.
 */
describe('opening a copy of a conversation whose folder is gone', () => {
  const HOME = '/w/main'

  const openGone = async (workspace = HOME): Promise<void> => {
    answers['session/read'] = session('s-1')
    refusals['session/resume'] = folderGone()
    answers['workspace/recent'] = [{ path: workspace, name: 'main', lastOpenedAt: 1 }]
    answers['worktree/list'] = []
    await store.loadWorkspaces()
    await store.openSession(ID, { runtime: RUNTIME })
  }

  const created = (): unknown[] =>
    vi
      .mocked(store.transport.request)
      .mock.calls.filter(([method]) => method === 'session/create')
      .map(([, params]) => params)

  it('carries the conversation without carrying the folder it died in', async () => {
    await openGone()
    await store.openCopyElsewhere()

    const handoff = store.getSnapshot().draftHandoff
    expect(handoff).toMatchObject({ runtime: RUNTIME, sessionId: ID, carry: 'summary' })
    // Everything except the folder: the packet is the point, the folder is
    // the thing that is gone.
    expect(handoff?.cwd).toBeNull()
  })

  it('starts the copy in the open folder, which is what Work in already says', async () => {
    await openGone()
    await store.openCopyElsewhere()

    answers['session/create'] = session('s-2', HOME)
    await store.send([{ type: 'text', text: 'Pick this up here.' }])

    expect(created()).toHaveLength(1)
    expect(created()[0]).toMatchObject({ runtime: RUNTIME, options: { cwd: HOME } })
  })

  it('never sends the copy back into the folder that is gone', async () => {
    await openGone()
    await store.openCopyElsewhere()

    answers['session/create'] = session('s-2', HOME)
    await store.send([{ type: 'text', text: 'Pick this up here.' }])

    /* The whole point of the button, stated as the thing that must not
       happen — asserted on a session that was actually created, because a
       run that creates nothing would satisfy the negative for the wrong
       reason. */
    expect(created()).toHaveLength(1)
    expect(created()[0]).not.toMatchObject({ options: { cwd: GONE } })
  })

  it('refuses rather than starting in the open folder when that is the gone one', async () => {
    // The folder deleted was the project the window has open, so "the open
    // folder" is the same wall. Nothing is created; the person is asked for
    // another place instead, which is the one thing that can actually help.
    await openGone(GONE)
    await store.openCopyElsewhere()

    await store.send([{ type: 'text', text: 'Pick this up here.' }])

    expect(created()).toHaveLength(0)
    expect(store.getSnapshot().notices.at(-1)?.message).toContain('Choose another place for it')
  })

  it('refuses a draft pointed at the gone folder by a place of its own', async () => {
    /* The other way a folder reaches `newSession`. The refusal above reads
       the *open* folder; the composer's Work in control can point a draft at
       a checkout by path instead — a worktree, or the main checkout (#255) —
       and that path arrives as an explicit `cwd`, past the open folder
       entirely. The open folder here is fine; only the chosen place is gone. */
    await openGone()
    await store.selectRuntime(RUNTIME)
    store.newDraft()
    store.startDraftIn({ kind: 'existing', path: GONE, branch: null })
    /* The shape under test, checked rather than assumed: a draft in front
       with that place on it. Without both, `send` never reaches
       `newSession` and the assertion below would hold for the wrong
       reason. And `session/create` is answered, so a run that got that far
       would succeed — the negative has something to catch. */
    expect(store.getSnapshot().activeRuntime).toBe(RUNTIME)
    expect(store.getSnapshot().activeSessionKey).toBeNull()
    expect(store.getSnapshot().draftPlace).toMatchObject({ kind: 'existing', path: GONE })
    answers['session/create'] = session('s-2', HOME)

    await store.send([{ type: 'text', text: 'Carry on over there.' }])

    expect(created()).toHaveLength(0)
    expect(store.getSnapshot().notices.at(-1)?.message).toContain('Choose another place for it')
  })
})

/* The open folder is whatever was looked at last, and that can be the worktree
   another conversation works in: a copy started there makes two conversations
   write in one checkout. */
describe('where a copy starts, beside other conversations’ worktrees', () => {
  const MAIN = '/w/main'
  const THEIRS = '/w/worktrees/theirs'

  const row = (id: string, cwd: string, ownWorktree: boolean) => ({
    ...session(id, cwd),
    repo: { root: MAIN, worktree: cwd !== MAIN },
    ...(ownWorktree ? { worktree: { path: cwd, branch: `harnessdesk/${id}`, state: 'present' } } : {}),
  })

  const openGone = async (open: string, { own, others = true }: { own: boolean; others?: boolean }): Promise<void> => {
    answers['session/read'] = session('s-1')
    refusals['session/resume'] = folderGone()
    answers['session/index'] = { data: [row('s-1', GONE, own), ...(others ? [row('other', THEIRS, true)] : [])] }
    answers['workspace/recent'] = [{ path: open, name: 'open', lastOpenedAt: 1, repo: { root: MAIN, worktree: open !== MAIN } }]
    answers['worktree/list'] = []
    await store.selectRuntime(RUNTIME)
    await store.loadHistory({ reset: true })
    await store.loadWorkspaces()
    await store.openSession(ID, { runtime: RUNTIME })
  }

  const startedIn = async (): Promise<unknown> => {
    answers['session/create'] = session('s-2', MAIN)
    await store.send([{ type: 'text', text: 'Pick this up here.' }])
    const calls = vi.mocked(store.transport.request).mock.calls.filter(([method]) => method === 'session/create')
    expect(calls).toHaveLength(1)
    return (calls[0]![1] as { options: { cwd?: string } }).options.cwd
  }

  it('starts a conversation that had a worktree of its own in the project’s main folder', async () => {
    await openGone(THEIRS, { own: true })
    await store.openCopyElsewhere()
    expect(await startedIn()).toBe(MAIN)
  })

  it('does not point the copy at a main folder that is gone as well', async () => {
    await openGone('/w/another-project', { own: true, others: false })
    Object.assign(store.getSnapshot(), { foldersGone: new Map([...store.getSnapshot().foldersGone, [MAIN, 'gone']]) })
    await store.openCopyElsewhere()
    expect(await startedIn()).toBe('/w/another-project')
  })

  it('does so from another project’s folder too', async () => {
    await openGone('/w/another-project', { own: true, others: false })
    await store.openCopyElsewhere()
    expect(await startedIn()).toBe(MAIN)
  })

  it('takes the main folder when the open one is another conversation’s worktree', async () => {
    await openGone(THEIRS, { own: false })
    await store.openCopyElsewhere()
    expect(await startedIn()).toBe(MAIN)
  })

  it('knows another conversation’s worktree from the list of checkouts as well', async () => {
    await openGone(THEIRS, { own: false, others: false })
    answers['worktree/list'] = [
      { path: MAIN, branch: 'main', head: null, isMain: true, managed: false },
      { path: THEIRS, branch: 'harnessdesk/theirs', head: null, isMain: false, managed: true,
        chat: { runtime: RUNTIME, sessionId: 'other', title: null, preview: null, createdAt: 1 } },
    ]
    await store.loadWorktrees()
    await store.openCopyElsewhere()
    expect(await startedIn()).toBe(MAIN)
  })

  it('does not leave a draft that already pointed at another conversation’s worktree there', async () => {
    await openGone(MAIN, { own: false })
    store.newDraft()
    store.startDraftIn({ kind: 'existing', path: THEIRS, branch: null }, { remember: false })
    await store.openCopyElsewhere(KEY)
    expect(await startedIn()).toBe(MAIN)
  })

  it('keeps the open folder when that is a worktree no conversation works in', async () => {
    await openGone('/w/worktrees/mine', { own: false, others: false })
    await store.openCopyElsewhere()
    expect(await startedIn()).toBe('/w/worktrees/mine')
  })
})

describe('worktree pane cleanup on Windows-style paths (#638)', () => {
  it('closes panes whose session cwd is inside the removed worktree using Windows separators and casing', async () => {
    const worktreePath = 'C:\\repo\\worktree-feature'
    const childCwd = 'c:\\Repo\\worktree-feature\\src'

    const sessionKeyStr = sessionKey(RUNTIME, ID)
    const mockSession = {
      id: ID,
      runtime: RUNTIME,
      cwd: childCwd,
      status: { type: 'idle' },
      createdAt: 0,
      updatedAt: 0,
      turns: [],
      itemsLoaded: true,
    } as Session

    answers['session/read'] = mockSession
    answers['worktree/list'] = []
    answers['worktree/remove'] = { branch: 'feature' }

    await store.openSession(ID, { runtime: RUNTIME })
    expect(store.getSnapshot().layout.root.kind).toBe('pane')

    const success = await store.removeWorktree(worktreePath, true, 'reviewed')
    expect(success).toBe(true)

    // The pane whose session lived in childCwd should be closed
    const activeKey = store.getSnapshot().activeSessionKey
    expect(activeKey).toBeNull()
  })

  it('closes conversations and updates workspace on bringHome with Windows paths', async () => {
    const mainPath = 'C:\\repo\\main'
    const worktreePath = 'C:\\repo\\worktree-feature'
    const childCwd = 'c:\\Repo\\worktree-feature\\src'

    const mockSession = {
      id: ID,
      runtime: RUNTIME,
      cwd: childCwd,
      status: { type: 'idle' },
      createdAt: 0,
      updatedAt: 0,
      turns: [],
      itemsLoaded: true,
    } as Session

    answers['session/read'] = mockSession
    answers['worktree/list'] = [
      { path: mainPath, branch: 'main', isMain: true },
      { path: worktreePath, branch: 'feature', isMain: false },
    ]
    answers['worktree/bringHome'] = { root: mainPath, branch: 'feature', from: 'main' }
    answers['session/create'] = session('s-2', mainPath)

    await store.loadWorkspaces()
    await store.openSession(ID, { runtime: RUNTIME })
    expect(store.getSnapshot().activeSessionKey).toBe(KEY)

    const result = await store.bringWorktreeHome(worktreePath)
    expect(result).toBeNull()

    // The pane pointed at childCwd should be closed
    const activeKey = store.getSnapshot().activeSessionKey
    expect(activeKey).toBeNull()
  })
})
