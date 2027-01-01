import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  sessionBrowserProfile,
  runtimeId,
  sessionId,
  sessionKey,
  type HostMethodName,
  type Session,
  type WorkspaceEntry,
} from '@harnessdesk/protocol'

import { panes, sessionOf, browserView, type PaneView } from './layout'
import { draftIdOf } from './snapshot'
import { newSessionDraftKey } from './drafts'
import { toolOf } from './frame-tools'
import { mountedViews, dockViews, emptyWorkbench, navigationFor } from './workbench'
import { AppStore } from './store'
import type { TransportEvents } from '../lib/transport'

/**
 * Where a draft starts, and the way back from a worktree.
 *
 * The property that matters most is the one nobody would notice breaking:
 * choosing a worktree makes nothing. The host cuts it when the first message
 * goes, so a draft pointed at one and then abandoned leaves no branch and no
 * folder behind — and a choice made for one repository never follows the
 * window into another.
 */

const AGENT = runtimeId('codex')
const REPO: WorkspaceEntry = { path: '/repo', name: 'repo', lastOpenedAt: 1, git: { branch: 'main' } }
const OTHER: WorkspaceEntry = { path: '/other', name: 'other', lastOpenedAt: 2, git: { branch: 'main' } }
const TREE = '/state/worktrees/repo-1a2b/parser-fix'
const TREE_WORKSPACE: WorkspaceEntry = { path: TREE, name: 'parser-fix', lastOpenedAt: 3, git: { branch: 'harnessdesk/parser-fix' } }
const LISTED = {
  main: { path: REPO.path, branch: 'main', head: 'a', isMain: true, managed: false },
  tree: { path: TREE, branch: 'harnessdesk/parser-fix', head: 'abc', isMain: false, managed: true },
}
const GONE = `repo could not switch to harnessdesk/parser-fix, and the worktree could not be put back at ${TREE}, so that folder is gone; the branch keeps every commit.`

const conversation = (id: string, cwd: string): Session =>
  ({
    id: sessionId(id),
    runtime: AGENT,
    cwd,
    status: { type: 'idle' },
    createdAt: 0,
    updatedAt: 0,
    itemsLoaded: true,
    turns: [],
  }) as unknown as Session

type Answer = unknown | ((params: never) => unknown)

let store: AppStore
let answers: Partial<Record<HostMethodName, Answer>>
let refused: Partial<Record<HostMethodName, string>>

const calls = (method: HostMethodName): unknown[] =>
  vi
    .mocked(store.transport.request)
    .mock.calls.filter(([name]) => name === method)
    .map(([, params]) => params)

beforeEach(async () => {
  store = new AppStore('ws://localhost:0/')
  answers = {
    'session/startRecovery/claim': { outcome: 'yours', start: null, folderGone: false },
    'runtime/sessionDefaults': [],
    'workspace/open': (params: { path: string }) => (params.path === OTHER.path ? OTHER : REPO),
    'workspace/recent': [REPO, OTHER],
    'worktree/list': [],
  }
  refused = {}
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: never, options?: { onSend?: () => void }) => {
    if (refused[method]) throw new Error(refused[method])
    const answer = answers[method]
    return typeof answer === 'function' ? answer(params, options) : (answer ?? null)
  }) as never)
  await store.selectRuntime(AGENT)
  await store.openWorkspace(REPO.path)
})

it.each(['panel toggle', 'lit tool'] as const)('Activity tasks can be closed by the %s', async (closer) => {
  answers['session/read'] = conversation('status-work', REPO.path)
  await store.openSession(sessionId('status-work'), { runtime: AGENT })
  store.openDetailsTab('tasks')
  const subject = store.workSubject()!
  const before = store.getSnapshot().workbench
  expect(before.frameTools[subject]?.open).toBe(true)
  if (closer === 'panel toggle') store.toggleWorkPanel()
  else {
    const current = before.frameTools[subject]!
    store.chooseWorkTool(current.tool, current.mode, true)
  }
  expect(store.getSnapshot().workbench.frameTools[subject]?.open).toBe(false)
  expect(store.getSnapshot().workbench.right.collapsed).toBe(true)
  expect(dockViews(store.getSnapshot().workbench.right)).toEqual(dockViews(before.right))
})

describe.each(['panel toggle', 'lit tool'] as const)('right panel closure through the %s', (closer) => {
  const views: readonly PaneView[] = [
    { kind: 'run-details' }, { kind: 'agents' },
    { kind: 'changes' }, { kind: 'file', path: '/repo/README.md', runtime: AGENT },
    { kind: 'preview', path: '/repo/preview.html', runtime: AGENT },
    { kind: 'activity' }, { kind: 'trajectory' }, { kind: 'tasks' },
    { kind: 'git', root: REPO.path }, browserView('https://example.com/'),
    { kind: 'plugin', contribution: 'fixture-panel', label: 'Fixture facts', mounts: ['right'] },
  ]
  const close = () => {
    if (closer === 'panel toggle') store.toggleWorkPanel()
    else {
      const current = store.getSnapshot().workbench.frameTools[store.workSubject()!]!
      store.chooseWorkTool(current.tool, current.mode, true)
    }
  }
  const check = () => {
    const subject = store.workSubject()!, before = store.getSnapshot().workbench
    expect(before.frameTools[subject]?.open).toBe(true)
    close()
    expect(store.getSnapshot().workbench.frameTools[subject]?.open).toBe(false)
    expect(store.getSnapshot().workbench.right.collapsed).toBe(true)
    expect(dockViews(store.getSnapshot().workbench.right)).toEqual(dockViews(before.right))
    store.toggleWorkPanel()
    expect(store.getSnapshot().workbench.frameTools[subject]).toEqual(before.frameTools[subject])
  }
  it.each(['changes', 'activity', 'trajectory', 'agents', 'tasks'] as const)('closes openDetailsTab(%s)', async (kind) => {
    answers['session/read'] = conversation('status-work', REPO.path)
    await store.openSession(sessionId('status-work'), { runtime: AGENT })
    store.openDetailsTab(kind)
    check()
  })
  it.each(views.map(view => [view.kind, view] as const))('closes showViewIn(right, %s)', async (_kind, view) => {
    answers['session/read'] = conversation('status-work', REPO.path)
    await store.openSession(sessionId('status-work'), { runtime: AGENT })
    store.showViewIn('right', view)
    expect(store.getSnapshot().workbench.frameTools[store.workSubject()!]?.tool).toBe(toolOf(view.kind))
    check()
  })
  it('keeps the More terminal independent of the tasks panel', async () => {
    answers['session/read'] = conversation('status-work', REPO.path)
    answers['terminal/open'] = { terminalId: 'status-terminal', runtime: AGENT }
    await store.openSession(sessionId('status-work'), { runtime: AGENT })
    store.openDetailsTab('tasks')
    await store.openTerminal()
    const bottom = dockViews(store.getSnapshot().workbench.bottom)
    expect(bottom).toHaveLength(1)
    check()
    expect(dockViews(store.getSnapshot().workbench.bottom)).toEqual(bottom)
  })
})

describe('where a draft starts', () => {
  it('remembers, per project, that the person chose the folder itself over a new worktree', async () => {
    let saved: Record<string, unknown> = {}
    answers['app/state/set'] = (params: { patch: Record<string, unknown> }) => { saved = { ...saved, ...params.patch }; return {} }
    answers['app/state/get'] = () => saved
    store.newDraft()
    expect(store.getSnapshot().draftPlace).toBeNull()
    store.startDraftIn(null)
    await vi.waitFor(() => expect(saved['localDraftFolders']).toEqual([REPO.path]))
    // The next session, and the same project reached again, open the same way.
    store.newDraft()
    expect(store.getSnapshot().draftPlace).toMatchObject({ kind: 'existing', path: REPO.path })
    await store.openWorkspace(OTHER.path)
    expect(store.getSnapshot().draftPlace).toBeNull()
    await store.openWorkspace(REPO.path)
    expect(store.getSnapshot().draftPlace).toMatchObject({ kind: 'existing', path: REPO.path })
    // Choosing a new worktree again forgets it.
    await store.armWorktree(REPO.path, 'session-x')
    await vi.waitFor(() => expect(saved['localDraftFolders']).toEqual([]))
    store.newDraft()
    expect(store.getSnapshot().draftPlace).toBeNull()
  })

  it('writes one project at a time over what the host holds, and never from a caller that did not choose', async () => {
    let saved: Record<string, unknown> = { localDraftFolders: [OTHER.path] }
    answers['app/state/set'] = (params: { patch: Record<string, unknown> }) => { saved = { ...saved, ...params.patch }; return {} }
    answers['app/state/get'] = () => saved
    store.newDraft()
    store.startDraftIn(null, { remember: false })
    await new Promise(done => setTimeout(done, 20))
    expect(saved['localDraftFolders']).toEqual([OTHER.path])
    store.startDraftIn(null)
    await vi.waitFor(() => expect(saved['localDraftFolders']).toEqual([OTHER.path, REPO.path]))
  })

  it('reads the remembered choice back after a restart', async () => {
    answers['app/state/get'] = { localDraftFolders: [REPO.path] }
    await store.loadPreferences()
    expect(store.getSnapshot().draftPlace).toMatchObject({ kind: 'existing', path: REPO.path })
  })

  it('retries a suggested task in the checkout already allocated before a runtime refusal', async () => {
    Object.assign(store.getSnapshot(), { history: [conversation('sender', REPO.path)],
      inbox: [{ id: 'suggested', task: 'Fix another bug', from: { runtime: AGENT, sessionId: 'sender', name: 'Source' } }] })
    answers['git/status'] = { branch: 'main', headSha: 'abc', files: [] }
    answers['worktree/create'] = { path: TREE, branch: 'harnessdesk/suggested-task', head: 'abc', isMain: false, managed: true }
    refused['session/create'] = 'Runtime unavailable'
    await store.startSuggestedTask('suggested')
    delete refused['session/create']
    answers['session/create'] = conversation('suggested-task', TREE)
    await store.startSuggestedTask('suggested')
    expect(calls('worktree/create')).toHaveLength(1)
    expect(calls('session/create').at(-1)).toMatchObject({ options: { cwd: TREE } })
  })

  it.each(['handoff', 'runtime'])('starts as it stood at Send, not with a %s chosen while Git is loading', async (changed) => {
    Object.assign(store.getSnapshot(), { workspace: { ...REPO, git: undefined } })
    let finish!: (status: unknown) => void
    answers['git/status'] = () => new Promise(resolve => { finish = resolve })
    answers['worktree/create'] = { path: TREE, branch: 'harnessdesk/session-fixture', head: 'abc', isMain: false, managed: true }
    answers['session/create'] = conversation('late', TREE)
    store.newDraft()
    const sending = store.queue([{ type: 'text', text: 'Fix this bug here' }])
    Object.assign(store.getSnapshot(), changed === 'handoff'
      ? { draftHandoff: { cwd: '/other-source' } }
      : { activeRuntime: runtimeId('another-runtime') })
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    finish({ branch: 'main', headSha: 'abc', files: [] })
    expect(await sending).toBe(true)
    expect(calls('worktree/create')).toMatchObject([{ root: REPO.path }])
    expect(calls('session/create')).toMatchObject([{ runtime: AGENT, options: { cwd: TREE } }])
  })

  it('gives a suggested independent task its own checkout instead of the sender’s', async () => {
    Object.assign(store.getSnapshot(), { history: [conversation('sender', REPO.path)],
      inbox: [{ id: 'suggested', task: 'Fix another bug', from: { runtime: AGENT, sessionId: 'sender', name: 'Source' } }] })
    answers['git/status'] = { branch: 'main', headSha: 'abc', files: [] }
    answers['worktree/create'] = { path: TREE, branch: 'harnessdesk/suggested-task', head: 'abc', isMain: false, managed: true }
    answers['session/create'] = conversation('suggested-task', TREE)
    await store.startSuggestedTask('suggested')
    expect(calls('worktree/create')).toHaveLength(1)
    expect(calls('session/create')[0]).toMatchObject({ options: { cwd: TREE } })
    expect(store.getSnapshot().inbox[0]?.read).toBe(true)
  })

  it.each([
    { path: '/review-tree', repo: { root: REPO.path, worktree: true }, checkoutRoot: '/review-tree' },
    { path: '/repo/packages/widget', repo: { root: REPO.path, worktree: false }, checkoutRoot: REPO.path },
  ])('keeps the explicitly opened checkout or subfolder $path on first send', async (location) => {
    Object.assign(store.getSnapshot(), { workspace: { ...REPO, ...location } })
    answers['session/create'] = conversation('opened-place', location.path)
    store.newDraft()
    await store.send([{ type: 'text', text: 'Work on the code I opened' }])
    expect(calls('worktree/create')).toHaveLength(0)
    expect(calls('session/create')[0]).toMatchObject({ options: { cwd: location.path } })
  })

  it.each(['older first', 'newer first'])('waits for the newest overlapping Git refresh: %s', async (order) => {
    Object.assign(store.getSnapshot(), { workspace: { ...REPO, git: undefined } })
    const finish: ((status: unknown) => void)[] = []
    answers['git/status'] = () => new Promise(resolve => { finish.push(resolve) })
    answers['worktree/create'] = { ...LISTED.tree }
    answers['session/create'] = conversation('overlap', TREE)
    store.newDraft()
    const sending = store.queue([{ type: 'text', text: 'Fix this bug' }])
    await vi.waitFor(() => expect(finish).toHaveLength(1))
    const newer = store.refreshWorkspaceGit(REPO.path)
    const status = { branch: 'main', headSha: 'abc', files: [] }
    if (order === 'older first') {
      finish[0]!(null)
      await Promise.resolve()
      expect(calls('session/create')).toHaveLength(0)
      finish[1]!(status)
    } else {
      finish[1]!(status)
      await newer
      finish[0]!(null)
    }
    await newer
    expect(await sending).toBe(true)
    expect(calls('worktree/create')).toHaveLength(1)
    expect(calls('session/create')[0]).toMatchObject({ options: { cwd: TREE } })
  })

  it('reads missing Git facts before deciding whether the first message needs isolation', async () => {
    Object.assign(store.getSnapshot(), { workspace: { ...REPO, git: undefined } })
    answers['git/status'] = { branch: 'main', headSha: 'abc', files: [] }
    answers['worktree/create'] = { path: TREE, branch: 'harnessdesk/session-fixture', head: 'abc', isMain: false, managed: true }
    answers['session/create'] = conversation('read-facts', TREE)
    store.newDraft()
    await store.queue([{ type: 'text', text: 'Fix a bug' }])
    expect(calls('git/status')).toHaveLength(1)
    expect(calls('worktree/create')).toHaveLength(1)
    expect(calls('session/create')[0]).toMatchObject({ options: { cwd: TREE } })
  })

  it.each([undefined, null])('refuses unread Git state %s instead of silently starting in a shared checkout', async (git) => {
    Object.assign(store.getSnapshot(), { workspace: { ...REPO, git } })
    refused['git/status'] = 'Repository unavailable'
    store.newDraft()
    expect(await store.queue([{ type: 'text', text: 'Fix a bug' }])).toBe(false)
    expect(calls('session/create')).toHaveLength(0)
  })

  it('sends in the project folder and explains the fallback once when Git is not installed', async () => {
    const plain = { ...REPO, repo: null, git: null }
    answers['workspace/open'] = plain
    answers['workspace/recent'] = [plain]
    answers['git/status'] = () => { throw Object.assign(new Error('Git is not installed.'), { code: 'gitNotInstalled' }) }
    answers['session/create'] = conversation('no-git', plain.path)
    const notice = vi.spyOn(store, 'resultNotice')
    await store.openWorkspace(plain.path)
    store.newDraft()

    expect(await store.queue([{ type: 'text', text: 'Read this folder' }])).toBe(true)
    expect(calls('session/create')[0]).toMatchObject({ options: { cwd: plain.path } })
    expect(calls('worktree/create')).toHaveLength(0)
    await store.refreshWorkspaceGit(plain.path)
    expect(notice.mock.calls).toEqual([['info', 'Git is not installed, so conversations here run in the folder itself.']])
  })

  it('offers an explicit Local start when the draft cannot read its Git state', async () => {
    Object.assign(store.getSnapshot(), { workspace: { ...REPO, repo: null, git: null } })
    refused['git/status'] = 'Git could not confirm which repository this folder belongs to. Try again.'
    answers['session/create'] = conversation('local-after-retry', REPO.path)
    store.newDraft()

    expect(await store.queue([{ type: 'text', text: 'Read this folder' }])).toBe(false)
    const action = store.getSnapshot().notices.at(-1)?.action
    expect(action?.label).toBe('Use Local')
    action?.run()
    expect(await store.queue([{ type: 'text', text: 'Read this folder' }])).toBe(true)
    expect(calls('session/create')[0]).toMatchObject({ options: { cwd: REPO.path } })
    expect(calls('worktree/create')).toHaveLength(0)
  })

  it('gives successive project drafts distinct managed checkouts by default', async () => {
    answers['worktree/create'] = ({ name }: { name: string }) => ({ path: `/state/${name}`, branch: `harnessdesk/${name}`, head: 'abc', isMain: false, managed: true })
    answers['session/create'] = ({ options }: { options: { cwd: string } }) => conversation(options.cwd, options.cwd)
    store.newDraft()
    await store.send([{ type: 'text', text: 'Fix the first bug' }])
    store.newDraft()
    await store.send([{ type: 'text', text: 'Fix the second bug' }])
    const created = calls('worktree/create') as { root: string; name: string; fromDefault?: boolean }[]
    expect(created).toHaveLength(2)
    expect(created[0]).toMatchObject({ root: REPO.path, fromDefault: true })
    expect(created[1]).toMatchObject({ root: REPO.path, fromDefault: true })
    expect(created[0]!.name).not.toBe(created[1]!.name)
    const sessions = calls('session/create') as { options: { cwd: string } }[]
    expect(sessions[0]!.options.cwd).not.toBe(sessions[1]!.options.cwd)
    expect(sessions.every(one => one.options.cwd !== REPO.path)).toBe(true)
  })

  it('opens every conversation a New session send starts, the second as well as the first', async () => {
    // Round 21: the first Send from New session opened its conversation; the
    // second left the person on the empty composer with only a toast.
    answers['worktree/create'] = ({ name }: { name: string }) => ({ path: `/state/${name}`, branch: `harnessdesk/${name}`, head: 'abc', isMain: false, managed: true })
    answers['workspace/open'] = (params: { path: string }) => params.path.startsWith('/state/')
      ? { path: params.path, name: params.path.split('/').at(-1), lastOpenedAt: 4, git: { branch: 'x' } }
      : params.path === OTHER.path ? OTHER : REPO
    answers['session/create'] = ({ options }: { options: { cwd: string } }) => conversation(options.cwd.split('/').at(-1)!, options.cwd)
    for (const text of ['Fix the first bug', 'Fix the second bug', 'Fix the third bug']) {
      store.newDraft()
      expect(await store.queue([{ type: 'text', text }])).toBe(true)
      const snapshot = store.getSnapshot()
      expect(snapshot.activeSessionKey, text).not.toBeNull()
      expect(snapshot.notices.filter(one => one.message.endsWith('started')), text).toEqual([])
    }
  })

  it('names the default worktree after the message that starts it, and keeps a name the person gave', async () => {
    answers['worktree/create'] = ({ name }: { name: string }) => ({ path: `/state/${name}`, branch: `harnessdesk/${name}`, head: 'abc', isMain: false, managed: true })
    answers['session/create'] = ({ options }: { options: { cwd: string } }) => conversation(options.cwd, options.cwd)
    store.newDraft()
    await store.send([{ type: 'text', text: 'Add a README to the project, with install steps' }])
    store.newDraft()
    await store.send([{ type: 'text', text: '修复这个错误' }])
    await store.armWorktree(REPO.path, 'my-own-name')
    await store.send([{ type: 'text', text: 'Fix the third bug' }])
    const names = (calls('worktree/create') as { name: string }[]).map(one => one.name)
    expect(names[0]).toBe('add-readme-install-steps')
    // Nothing the slug can spell keeps the id name.
    expect(names[1]).toMatch(/^session-[0-9a-f-]{36}$/)
    expect(names[2]).toBe('my-own-name')
  })

  it('keeps one named worktree when the agent fails to start and the message is sent again', async () => {
    answers['worktree/create'] = ({ name }: { name: string }) => ({ path: `/state/${name}`, branch: `harnessdesk/${name}`, head: 'abc', isMain: false, managed: true })
    refused['session/create'] = 'Runtime unavailable'
    store.newDraft()
    await store.send([{ type: 'text', text: 'Add a README' }])
    delete refused['session/create']
    answers['session/create'] = ({ options }: { options: { cwd: string } }) => conversation('named-retry', options.cwd)
    await store.send([{ type: 'text', text: 'Something else entirely' }])
    expect((calls('worktree/create') as { name: string }[]).map(one => one.name)).toEqual(['add-readme'])
    expect(calls('session/create').at(-1)).toMatchObject({ options: { cwd: '/state/add-readme' } })
  })

  it('keeps the id name for a message too short to name a worktree', async () => {
    answers['worktree/create'] = ({ name }: { name: string }) => ({ path: `/state/${name}`, branch: `harnessdesk/${name}`, head: 'abc', isMain: false, managed: true })
    answers['session/create'] = ({ options }: { options: { cwd: string } }) => conversation(options.cwd, options.cwd)
    store.newDraft()
    await store.send([{ type: 'text', text: 'ok' }])
    expect((calls('worktree/create') as { name: string }[])[0]?.name).toMatch(/^session-[0-9a-f-]{36}$/)
  })

  it('retains an explicit Local choice without allocating a checkout', async () => {
    answers['session/create'] = conversation('local', REPO.path)
    store.newDraft()
    store.startDraftIn(null)
    await store.send([{ type: 'text', text: 'Work in the shared checkout' }])
    expect(calls('worktree/create')).toHaveLength(0)
    expect(calls('session/create')[0]).toMatchObject({ options: { cwd: REPO.path } })
  })

  it('restores the automatic default when allocation fails before a checkout exists', async () => {
    refused['worktree/create'] = 'Disk unavailable'
    store.newDraft()
    expect(await store.queue([{ type: 'text', text: 'Fix a bug' }])).toBe(false)
    expect(store.getSnapshot().draftPlace).toBeNull()
    expect(calls('session/create')).toHaveLength(0)
    delete refused['worktree/create']
    answers['worktree/create'] = { ...LISTED.tree }
    answers['session/create'] = conversation('allocated-retry', TREE)
    expect(await store.queue([{ type: 'text', text: 'Retry the fix' }])).toBe(true)
    expect(store.getSnapshot().sessions.get(sessionKey(AGENT, 'allocated-retry'))?.cwd).toBe(TREE)
  })

  it('keeps an explicitly armed worktree when its allocation fails', async () => {
    refused['worktree/create'] = 'Disk unavailable'
    await store.armWorktree(REPO.path, 'chosen-worktree', 'main')
    const place = store.getSnapshot().draftPlace
    expect(await store.queue([{ type: 'text', text: 'Fix a bug' }])).toBe(false)
    expect(store.getSnapshot().draftPlace).toBe(place)
  })

  it('does not clear a newer place choice when an automatic allocation fails', async () => {
    let fail!: (error: Error) => void
    answers['worktree/create'] = () => new Promise((_resolve, reject) => { fail = reject })
    store.newDraft()
    const sending = store.queue([{ type: 'text', text: 'Fix a bug' }])
    // The desk has the message, and the draft is prepared, before anything is allocated.
    await vi.waitFor(() => expect(fail).toBeTypeOf('function'))
    store.startDraftIn(null)
    const selected = store.getSnapshot().draftPlace
    fail(new Error('Disk unavailable'))
    expect(await sending).toBe(false)
    expect(store.getSnapshot().draftPlace).toBe(selected)
  })

  it('reuses an automatically created checkout after the runtime fails to start', async () => {
    answers['worktree/create'] = { path: TREE, branch: 'harnessdesk/session-fixture', head: 'abc', isMain: false, managed: true }
    refused['session/create'] = 'Runtime unavailable'
    store.newDraft()
    await store.send([{ type: 'text', text: 'Fix a bug' }])
    expect(store.getSnapshot().failedStarts).toEqual([])
    delete refused['session/create']
    answers['session/create'] = conversation('retry', TREE)
    await store.send([{ type: 'text', text: 'Try again' }])
    expect(calls('worktree/create')).toHaveLength(1)
    expect(calls('session/create').at(-1)).toMatchObject({ options: { cwd: TREE } })
  })

  it('keeps a local first message through reload before the host acknowledges its save', async () => {
    localStorage.clear()
    try {
      let refuse!: (error: Error) => void
      answers['session/create'] = () => new Promise((_, reject) => { refuse = reject })
      let acknowledge!: (value: null) => void
      answers['session/startRecovery/save'] = () => new Promise(resolve => { acknowledge = resolve })
      store.startDraftIn(null)
      const input = [{ type: 'text', text: 'Keep these words' }, { type: 'mention', name: 'notes.txt', path: '/repo/notes.txt' }] as const
      const first = store.queue(input)
      await vi.waitFor(() => expect(refuse).toBeTypeOf('function'))
      store.newDraft()
      refuse(new Error('The connection to HarnessDesk was lost.'))
      expect(await first).toBe(false)
      await vi.waitFor(() => expect(acknowledge).toBeTypeOf('function'))
      expect(store.getSnapshot().notices.map(one => one.message)).not.toContain('First message saved in the Inbox.')
      const reopened = new AppStore('ws://localhost:0/')
      expect(reopened.getSnapshot().failedStarts).toEqual([expect.objectContaining({ input })])
      acknowledge(null)
      await vi.waitFor(() => expect(store.getSnapshot().notices.map(one => one.message)).toContain('First message saved in the Inbox.'))
      expect(new AppStore('ws://localhost:0/').getSnapshot().failedStarts).toEqual([])
    } finally { localStorage.clear() }
  })

  it.each([false, true])('distinguishes a lost link before and after a saved send leaves the socket (sent=%s)', async sent => {
    let refuse!: (error: Error) => void
    answers['session/create'] = () => new Promise((_, reject) => { refuse = reject })
    store.startDraftIn(null)
    const first = store.queue([{ type: 'text', text: 'Send once' }])
    await vi.waitFor(() => expect(refuse).toBeTypeOf('function'))
    store.newDraft()
    refuse(new Error('The agent refused to start'))
    expect(await first).toBe(false)
    answers['session/create'] = conversation('retried', REPO.path)
    const saved = store.getSnapshot().failedStarts[0]!
    const opens = vi.spyOn(store, 'openSession').mockResolvedValue(undefined as never)
    const detail = 'The connection to HarnessDesk was lost.'
    // As the transport says it: a request that went out may have been done, though its answer never came.
    answers['session/startRecovery/send'] = () => { throw Object.assign(new Error(detail), sent ? { unanswered: true } : {}) }

    await store.retryFailedStart(saved.id)
    const key = sessionKey(AGENT, sessionId('retried'))
    if (sent) {
      expect(store.getSnapshot().failedStarts[0]).toMatchObject({ session: key, delivery: 'unconfirmed' })
      expect(opens).toHaveBeenCalledWith(sessionId('retried'), expect.objectContaining({ runtime: AGENT }))
      expect(store.getSnapshot().notices.at(-1)?.message).toContain('could not confirm')
    } else {
      expect(store.getSnapshot().failedStarts[0]).toMatchObject({ session: key, delivery: 'ready', detail })
      expect(opens).not.toHaveBeenCalled()
    }
    answers['session/startRecovery/send'] = { outcome: 'accepted', session: key }
    await store.retryFailedStart(saved.id)
    expect(calls('session/startRecovery/send')).toEqual(Array(sent ? 1 : 2).fill({ id: saved.id, runtime: AGENT, sessionId: 'retried' }))
    expect(calls('session/create')).toHaveLength(2)
    expect(calls('turn/queue')).toHaveLength(0)
  })

  it.each(['The agent refused to start', 'thread/start timed out'])('keeps a background start failure with its original message and allocated worktree (%s)', async (failure) => {
    let finishCheckout!: () => void
    answers['worktree/create'] = () => new Promise(resolve => { finishCheckout = () => resolve(LISTED.tree) })
    const input = [
      { type: 'text', text: 'Fix the parser' },
      { type: 'image', url: 'data:image/png;base64,iVBORw0KGgo=', name: 'Parser output' },
    ] as const
    let refuse!: (error: Error) => void
    answers['session/create'] = (params: { options: { cwd: string } }) => params.options.cwd === TREE
      ? new Promise((_, reject) => { refuse = reject })
      : conversation('second', REPO.path)
    expect(await store.armWorktree(REPO.path, 'parser fix', 'main')).toBe(true)
    const savedByStore = vi.fn()
    const first = store.queue(input, null, undefined, undefined, savedByStore)
    await vi.waitFor(() => expect(calls('worktree/create')).toHaveLength(1))

    store.newDraft()
    store.startDraftIn(null)
    expect(await store.queue([{ type: 'text', text: 'Check the docs' }])).toBe(true)
    finishCheckout()
    await vi.waitFor(() => expect(refuse).toBeTypeOf('function'))
    refuse(new Error(failure))
    expect(await first).toBe(false)
    expect(savedByStore).toHaveBeenCalledOnce()

    const [saved] = store.getSnapshot().failedStarts ?? []
    expect(saved).toMatchObject({ text: 'Fix the parser', input, place: { cwd: TREE } })
    const second = sessionKey(AGENT, sessionId('second'))
    expect(store.getSnapshot().activeSessionKey).toBe(second)

    await store.clearInbox()
    expect(store.getSnapshot().failedStarts).toHaveLength(1)

    answers['session/create'] = conversation('retried', TREE)
    answers['session/startRecovery/send'] = { outcome: 'refused', detail: 'The agent is still unavailable' }
    await store.retryFailedStart(saved!.id)
    expect(store.getSnapshot().failedStarts[0]).toMatchObject({ session: sessionKey(AGENT, sessionId('retried')) })
    answers['session/startRecovery/send'] = { outcome: 'accepted', session: sessionKey(AGENT, sessionId('retried')) }
    await Promise.all([store.retryFailedStart(saved!.id), store.retryFailedStart(saved!.id)])
    expect(calls('worktree/create')).toHaveLength(1)
    expect(calls('session/create')).toHaveLength(3)
    expect(calls('turn/queue')).toHaveLength(1)
    expect(calls('session/create').at(-1)).toMatchObject({ runtime: AGENT, options: { cwd: TREE } })
    expect(calls('session/startRecovery/save')[0]).toMatchObject({ input })
    expect(calls('session/startRecovery/send')).toEqual(Array(2).fill({ id: saved!.id, runtime: AGENT, sessionId: 'retried' }))
    expect(store.getSnapshot().failedStarts).toHaveLength(0)
    expect(store.getSnapshot().activeSessionKey).toBe(second)
  })

  it('cuts the worktree when the first message goes, and starts the conversation in it', async () => {
    answers['worktree/create'] = { path: TREE, branch: 'harnessdesk/parser-fix', head: 'abc', isMain: false, managed: true }
    answers['session/create'] = conversation('s-2', TREE)

    expect(await store.armWorktree(REPO.path, 'parser fix', 'main')).toBe(true)
    expect(store.getSnapshot().draftPlace).toEqual({ kind: 'worktree', root: REPO.path, name: 'parser fix', base: 'main' })
    expect(calls('worktree/create')).toHaveLength(0)

    await store.send([{ type: 'text', text: 'Fix the parser' }])

    expect(calls('worktree/create')).toEqual([{ root: REPO.path, name: 'parser fix', base: 'main', start: expect.any(String) }])
    expect(calls('session/create')[0]).toMatchObject({ runtime: AGENT, options: { cwd: TREE } })
    // The session holds the fact now, and the header says it.
    expect(store.getSnapshot().draftPlace).toBeNull()
  })

  it('shows the first message as starting until its conversation exists, and holds a second send', async () => {
    answers['worktree/create'] = { path: TREE, branch: 'harnessdesk/parser-fix', head: 'abc', isMain: false, managed: true }
    let started!: () => void
    const gate = new Promise<void>(resolve => { started = resolve })
    answers['session/create'] = async () => { await gate; return conversation('s-3', TREE) }
    expect(await store.armWorktree(REPO.path, 'parser fix', 'main')).toBe(true)

    const first = store.queue([{ type: 'text', text: 'Fix the parser' }])
    await vi.waitFor(() => expect(calls('session/create')).toHaveLength(1))
    expect([...store.getSnapshot().draftsStarting.values()]).toMatchObject([{ text: 'Fix the parser', stage: 'agent' }])
    // Pressed again while the first is still making its conversation: nothing new is made.
    expect(await store.queue([{ type: 'text', text: 'Fix the parser' }])).toBe(false)
    expect(calls('worktree/create')).toHaveLength(1)

    started()
    expect(await first).toBe(true)
    expect(store.getSnapshot().draftsStarting.size).toBe(0)
    expect(calls('session/create')).toHaveLength(1)
  })

  it('moves the text and attachments typed during startup into that conversation’s unsent draft', async () => {
    let started!: () => void
    const gate = new Promise<void>(resolve => { started = resolve })
    answers['session/create'] = async () => { await gate; return conversation('first', REPO.path) }
    store.newDraft()
    store.startDraftIn(null)
    const sent = store.queue([{ type: 'text', text: 'Say hello' }])
    await vi.waitFor(() => expect(calls('session/create')).toHaveLength(1))
    const followup = { text: 'What about the tests?', attachments: [{ id: 'file', kind: 'file' as const, name: 'tests.txt', path: '/repo/tests.txt' }] }
    const draftKey = newSessionDraftKey(store.getSnapshot())
    store.drafts.setLive(draftKey, followup)

    started()
    expect(await sent).toBe(true)
    const key = sessionKey(AGENT, sessionId('first'))
    expect(store.getSnapshot().activeSessionKey).toBe(key)
    expect(store.drafts.live(key)).toEqual(followup)
    expect(store.drafts.live(draftKey)).toBeNull()
    expect(calls('turn/queue')).toEqual([
      expect.objectContaining({ sessionId: 'first', input: [{ type: 'text', text: 'Say hello' }] }),
    ])
  })

  it('keeps the first message shown as sent until its conversation has a turn', async () => {
    answers['session/create'] = conversation('first', REPO.path)
    store.startDraftIn(null)
    let taken!: () => void
    answers['turn/queue'] = () => new Promise(resolve => { taken = () => resolve({ queuedId: null, sent: true }) })
    const key = sessionKey(AGENT, sessionId('first'))

    const sent = store.queue([{ type: 'text', text: 'Say hello' }])
    await vi.waitFor(() => expect(calls('turn/queue')).toHaveLength(1))
    // The conversation exists and its agent has not taken the message yet.
    expect(store.getSnapshot().draftsStarting.size).toBe(0)
    expect(store.getSnapshot().firstSends.get(key)).toMatchObject({ text: 'Say hello', stage: 'send' })
    taken()
    expect(await sent).toBe(true)

    const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
    handlers.onEvent(AGENT, { type: 'turn/started', sessionId: sessionId('first'), turn: { id: 'turn-1', status: 'inProgress', items: [] } } as never)
    // The agent opened its turn before the message landed in it. With nothing in the
    // turn the pane showed the empty welcome, and the message seemed lost (mara-47).
    expect(store.getSnapshot().firstSends.get(key)).toMatchObject({ text: 'Say hello', stage: 'send' })
    // Nor does a piece of an answer whose item has not arrived.
    handlers.onEvent(AGENT, { type: 'item/delta', sessionId: sessionId('first'), turnId: 'turn-1', itemId: 'a1',
      delta: { kind: 'assistantText', text: 'Hello' } } as never)
    expect(store.getSnapshot().firstSends.get(key)).toMatchObject({ text: 'Say hello', stage: 'send' })
    handlers.onEvent(AGENT, { type: 'item/started', sessionId: sessionId('first'), turnId: 'turn-1',
      item: { id: 'u1', type: 'userMessage', content: [{ type: 'text', text: 'Say hello' }] } } as never)
    expect(store.getSnapshot().firstSends.has(key)).toBe(false)
  })

  it('shows a message to a conversation that is there while its agent ends the session from before, and no longer', async () => {
    const said = (id: string, status = 'completed') => ({ id, status, items: [{ type: 'userMessage', id: `u-${id}`, content: [{ type: 'text', text: id }] }] })
    const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
    const status = (id: string, value: object) => handlers.onEvent(AGENT, { type: 'session/status', sessionId: sessionId(id), status: value } as never)
    const waiting = () => store.getSnapshot().waitingSends
    for (const end of ['its turn', 'a refusal']) {
      const id = end === 'its turn' ? 'taken' : 'refused', key = sessionKey(AGENT, sessionId(id))
      handlers.onEvent(AGENT, { type: 'session/started', session: { ...conversation(id, REPO.path), turns: [said('before')] } } as never)
      let settle!: (ok: boolean) => void
      answers['turn/queue'] = () => new Promise((resolve, reject) => { settle = ok => ok ? resolve({ queuedId: null, sent: true }) : reject(new Error('No.')) })
      const sent = store.queue([{ type: 'text', text: 'Say hello' }], key)
      await vi.waitFor(() => expect(settle).toBeTypeOf('function'))
      // An ordinary send is on the transcript at once, and is not drawn twice.
      expect(waiting().size).toBe(0)
      status(id, { type: 'idle', endingEarlier: true })
      expect(waiting().get(key)).toMatchObject({ text: 'Say hello' })
      status(id, { type: 'idle' })
      expect(waiting().has(key)).toBe(true)
      if (end === 'its turn') {
        handlers.onEvent(AGENT, { type: 'turn/started', sessionId: sessionId(id), turn: said('now', 'inProgress') } as never)
        expect(waiting().size).toBe(0)
      }
      settle(end === 'its turn')
      expect(await sent).toBe(end === 'its turn')
      expect(waiting().size).toBe(0)
    }
  })

  it('shows a message sent once that wait has begun, and leaves one that is queued to the queue', async () => {
    const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
    const key = sessionKey(AGENT, sessionId('typed'))
    handlers.onEvent(AGENT, { type: 'session/started', session: conversation('typed', REPO.path) } as never)
    // The first key typed opened it, so the wait was said before anything was sent.
    handlers.onEvent(AGENT, { type: 'session/status', sessionId: sessionId('typed'), status: { type: 'idle', endingEarlier: true } } as never)
    let settle!: (sent: boolean) => void
    answers['turn/queue'] = () => new Promise(resolve => { settle = sent => resolve({ queuedId: sent ? null : 'q1', sent }) })
    const sent = store.queue([{ type: 'text', text: 'Say hello' }], key)
    expect(store.getSnapshot().waitingSends.get(key)).toMatchObject({ text: 'Say hello' })
    await vi.waitFor(() => expect(settle).toBeTypeOf('function'))
    settle(false)
    expect(await sent).toBe(true)
    expect(store.getSnapshot().waitingSends.size).toBe(0)
  })

  it.each(['session/closed', 'session/detached'] as const)('drops a message its agent took and then went away from without a word (%s)', async (gone) => {
    const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
    const key = sessionKey(AGENT, sessionId('gone'))
    handlers.onEvent(AGENT, { type: 'session/started', session: conversation('gone', REPO.path) } as never)
    handlers.onEvent(AGENT, { type: 'session/status', sessionId: sessionId('gone'), status: { type: 'idle', endingEarlier: true } } as never)
    answers['turn/queue'] = { queuedId: null, sent: true }
    expect(await store.queue([{ type: 'text', text: 'Say hello' }], key)).toBe(true)
    handlers.onEvent(AGENT, { type: 'session/status', sessionId: sessionId('gone'), status: { type: 'idle' } } as never)
    expect(store.getSnapshot().waitingSends.has(key)).toBe(true)
    handlers.onEvent(AGENT, { type: gone, sessionId: sessionId('gone') } as never)
    expect(store.getSnapshot().waitingSends.size).toBe(0)
  })

  it('keeps what was attached to the first message with it while its session starts', async () => {
    answers['session/create'] = conversation('first', REPO.path)
    store.startDraftIn(null)
    let taken!: () => void
    answers['turn/queue'] = () => new Promise(resolve => { taken = () => resolve({ queuedId: null, sent: true }) })
    const picture = { type: 'image', url: 'data:image/png;base64,iVBORw0KGgo=', name: 'Pasted image' } as const
    const sent = store.queue([picture])
    expect([...store.getSnapshot().draftsStarting.values()]).toMatchObject([{ text: '', attached: [picture] }])
    await vi.waitFor(() => expect(calls('turn/queue')).toHaveLength(1))
    expect(store.getSnapshot().firstSends.get(sessionKey(AGENT, sessionId('first')))).toMatchObject({ text: '', attached: [picture], stage: 'send' })
    taken()
    expect(await sent).toBe(true)
  })

  it('lets a turn that finished without the message in it end the wait (mara-47)', async () => {
    answers['session/create'] = conversation('done', REPO.path)
    answers['turn/queue'] = { queuedId: null, sent: true }
    store.startDraftIn(null)
    expect(await store.queue([{ type: 'text', text: 'Say hello' }])).toBe(true)
    const key = sessionKey(AGENT, sessionId('done'))
    const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
    handlers.onEvent(AGENT, { type: 'turn/started', sessionId: sessionId('done'), turn: { id: 'turn-1', status: 'inProgress', items: [] } } as never)
    expect(store.getSnapshot().firstSends.has(key)).toBe(true)
    handlers.onEvent(AGENT, { type: 'turn/completed', sessionId: sessionId('done'), turn: { id: 'turn-1', status: 'completed', items: [] } } as never)
    expect(store.getSnapshot().firstSends.has(key)).toBe(false)
  })

  it('a first message is no longer shown as on its way once its conversation closes, fails or goes quiet with nothing', async () => {
    const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
    const pending = async (name: string): Promise<ReturnType<typeof sessionKey>> => {
      answers['session/create'] = conversation(name, REPO.path)
      answers['turn/queue'] = { queuedId: null, sent: true }
      store.startDraftIn(null)
      expect(await store.queue([{ type: 'text', text: 'Say hello' }])).toBe(true)
      const key = sessionKey(AGENT, sessionId(name))
      expect(store.getSnapshot().firstSends.has(key)).toBe(true)
      return key
    }
    const closed = await pending('closed')
    handlers.onEvent(AGENT, { type: 'session/closed', sessionId: sessionId('closed') } as never)
    expect(store.getSnapshot().firstSends.has(closed)).toBe(false)

    const failed = await pending('failed')
    handlers.onEvent(AGENT, { type: 'session/status', sessionId: sessionId('failed'), status: { type: 'error', message: 'Stopped' } } as never)
    expect(store.getSnapshot().firstSends.has(failed)).toBe(false)

    const quiet = await pending('quiet')
    handlers.onEvent(AGENT, { type: 'session/status', sessionId: sessionId('quiet'), status: { type: 'idle' } } as never)
    // Still idle from its start: the agent has not taken the message yet.
    expect(store.getSnapshot().firstSends.has(quiet)).toBe(true)
    handlers.onEvent(AGENT, { type: 'session/status', sessionId: sessionId('quiet'), status: { type: 'active' } } as never)
    expect(store.getSnapshot().firstSends.has(quiet)).toBe(true)
    handlers.onEvent(AGENT, { type: 'session/status', sessionId: sessionId('quiet'), status: { type: 'idle' } } as never)
    expect(store.getSnapshot().firstSends.has(quiet)).toBe(false)
  })

  it('a first message the agent refused is no longer shown as on its way', async () => {
    answers['session/create'] = conversation('refused', REPO.path)
    store.startDraftIn(null)
    refused['turn/queue'] = 'The agent is not signed in.'

    expect(await store.queue([{ type: 'text', text: 'Say hello' }])).toBe(false)
    expect(store.getSnapshot().firstSends.size).toBe(0)
  })

  it('lets a new draft opened while the last one is still starting send its own first message', async () => {
    let started!: () => void
    const gate = new Promise<void>(resolve => { started = resolve })
    let made = 0
    answers['session/create'] = async () => {
      made += 1
      if (made === 1) { await gate; return conversation('hello', REPO.path) }
      return conversation('goodbye', REPO.path)
    }
    store.newDraft()
    store.startDraftIn(null)
    const first = store.queue([{ type: 'text', text: 'Say hello' }])
    await vi.waitFor(() => expect(calls('session/create')).toHaveLength(1))

    // "New session" while the first is still making its conversation: a
    // second draft, which is not the one starting.
    store.newDraft()
    store.startDraftIn(null)
    expect(store.getSnapshot().draftsStarting.has(draftIdOf(store.getSnapshot()))).toBe(false)

    // Its first message is taken, not refused and not lost.
    expect(await store.queue([{ type: 'text', text: 'Say goodbye' }])).toBe(true)
    const goodbye = sessionKey(AGENT, sessionId('goodbye'))
    expect(store.getSnapshot().activeSessionKey).toBe(goodbye)

    // The first one finishes in the background and does not take the pane,
    // but says where it went.
    started()
    expect(await first).toBe(true)
    expect(store.getSnapshot().activeSessionKey).toBe(goodbye)
    const notice = store.getSnapshot().notices.at(-1)
    expect(notice).toMatchObject({ level: 'info', message: '“Say hello” started', action: { label: 'Open' } })
    expect(calls('turn/queue')).toEqual([
      expect.objectContaining({ sessionId: 'goodbye', input: [{ type: 'text', text: 'Say goodbye' }] }),
      expect.objectContaining({ sessionId: 'hello', input: [{ type: 'text', text: 'Say hello' }] }),
    ])
  })

  it('turns the “started” toast of a conversation that failed before answering into one that says so', async () => {
    // UX round 12-15: an agent failed its first turn after the person moved
    // on, and a “started” toast sat beside the red error in its conversation.
    let started!: () => void
    const gate = new Promise<void>(resolve => { started = resolve })
    answers['session/create'] = async () => { await gate; return conversation('hello', REPO.path) }
    store.newDraft()
    store.startDraftIn(null)
    const first = store.queue([{ type: 'text', text: 'Say hello' }])
    await vi.waitFor(() => expect(calls('session/create')).toHaveLength(1))
    store.newDraft()
    started()
    expect(await first).toBe(true)
    const said = store.getSnapshot().notices.at(-1)
    expect(said).toMatchObject({ level: 'info', message: '“Say hello” started', subject: `started:${sessionKey(AGENT, sessionId('hello'))}` })

    const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
    handlers.onEvent(AGENT, { type: 'error', sessionId: sessionId('hello'), error: { message: 'The agent exited.' } } as never)
    // The same toast, replaced: it never says “started” beside the failure.
    expect(store.getSnapshot().notices.at(-1)).toMatchObject({ level: 'error', message: '“Say hello” stopped before answering',
      subject: said!.subject, action: { label: 'Open' } })
    // Once: the turn's own end does not say it a second time.
    const count = store.getSnapshot().notices.length
    handlers.onEvent(AGENT, { type: 'turn/completed', sessionId: sessionId('hello'), turn: { id: 't1', status: 'failed', items: [], error: { message: 'The agent exited.' } } } as never)
    expect(store.getSnapshot().notices).toHaveLength(count)
  })

  it('keeps a new draft opened while the last one moves the window to its worktree', async () => {
    // Round 8: the conversation existed and the window was still moving to
    // its worktree when New session was pressed; the move then put the
    // conversation over the new draft, so the press looked ignored and the
    // next message queued behind a busy turn.
    answers['worktree/create'] = { path: TREE, branch: 'harnessdesk/parser-fix', head: 'abc', isMain: false, managed: true }
    answers['session/create'] = conversation('hello', TREE)
    let moved!: () => void
    const gate = new Promise<void>(resolve => { moved = resolve })
    answers['workspace/open'] = async (params: { path: string }) => {
      if (params.path === TREE) { await gate; return TREE_WORKSPACE }
      return params.path === OTHER.path ? OTHER : REPO
    }
    expect(await store.armWorktree(REPO.path, 'parser fix', 'main')).toBe(true)
    const first = store.queue([{ type: 'text', text: 'Say hello' }])
    await vi.waitFor(() => expect(calls('workspace/open').some(one => (one as { path: string }).path === TREE)).toBe(true))

    store.newDraft()
    const fresh = draftIdOf(store.getSnapshot())
    const newer = { text: 'Keep the next draft here', attachments: [] }
    const draftKey = newSessionDraftKey(store.getSnapshot())
    store.drafts.setLive(draftKey, newer)
    moved()
    expect(await first).toBe(true)

    const snapshot = store.getSnapshot()
    expect(snapshot.activeSessionKey).toBeNull()
    expect(draftIdOf(snapshot)).toBe(fresh)
    expect(store.drafts.live(draftKey)).toEqual(newer)
    expect(store.drafts.live(sessionKey(AGENT, sessionId('hello')))).toBeNull()
    expect(snapshot.workspace?.path).toBe(REPO.path)
    expect(snapshot.notices.at(-1)).toMatchObject({ level: 'info', message: '“Say hello” started', action: { label: 'Open' } })
  })

  it('says where a first send went when another page took the screen while its folder opened', async () => {
    // Round 21: a start whose window move was overtaken by a newer navigation
    // neither opened its conversation nor said it had started.
    answers['worktree/create'] = { path: TREE, branch: 'harnessdesk/parser-fix', head: 'abc', isMain: false, managed: true }
    answers['session/create'] = conversation('hello', TREE)
    answers['workspace/open'] = (params: { path: string }) => params.path === TREE ? TREE_WORKSPACE : params.path === OTHER.path ? OTHER : REPO
    let listed!: () => void
    const gate = new Promise<void>(resolve => { listed = resolve })
    let moving = false
    answers['workspace/recent'] = async () => { if (moving) await gate; return [REPO, OTHER] }
    expect(await store.armWorktree(REPO.path, 'parser fix', 'main')).toBe(true)
    moving = true
    const first = store.queue([{ type: 'text', text: 'Say hello' }])
    await vi.waitFor(() => expect(calls('workspace/open').some(one => (one as { path: string }).path === TREE)).toBe(true))
    await Promise.resolve()
    store.openDestination({ kind: 'dashboard', view: 'overview', scope: null })
    listed()
    expect(await first).toBe(true)
    expect(store.getSnapshot().notices.at(-1)).toMatchObject({ level: 'info', message: '“Say hello” started', action: { label: 'Open' } })
  })

  it('treats the draft left after closing a conversation as a fresh draft', async () => {
    answers['session/create'] = conversation('hello', REPO.path)
    store.newDraft()
    store.startDraftIn(null)
    const pane = store.getSnapshot().layout.focused
    const sent = store.getSnapshot().draftIds.get(pane)
    expect(await store.queue([{ type: 'text', text: 'Say hello' }])).toBe(true)
    expect(store.getSnapshot().activeSessionKey).toBe(sessionKey(AGENT, sessionId('hello')))

    // Closing it leaves a draft in the pane: a new one, not the one that was sent.
    store.closePane(pane)
    // Closing a pane is never a stop: the host is asked to let a turn in flight run on (M10).
    expect(calls('session/close')).toContainEqual({ runtime: AGENT, sessionId: sessionId('hello'), keepWorking: true })
    const fresh = store.getSnapshot().draftIds.get(store.getSnapshot().layout.focused)
    expect(fresh).toBeDefined()
    expect(fresh).not.toBe(sent)
  })

  it('reports a first send whose conversation could not be made, and lets the next one try again', async () => {
    answers['session/create'] = async () => { throw new Error('The agent could not start a conversation.') }
    store.startDraftIn({ kind: 'existing', path: TREE, branch: null })

    // A refused send returns false, which is what puts the typed text back in the composer's hands.
    expect(await store.queue([{ type: 'text', text: 'Fix the parser' }])).toBe(false)
    expect(store.getSnapshot().draftsStarting.size).toBe(0)
    expect(store.getSnapshot().notices.at(-1)).toMatchObject({ level: 'error', message: expect.stringContaining('could not start a conversation') })

    answers['session/create'] = conversation('s-4', TREE)
    expect(await store.queue([{ type: 'text', text: 'Fix the parser' }])).toBe(true)
    expect(calls('session/create')).toHaveLength(2)
  })

  it('leaves nothing behind when the draft is abandoned', async () => {
    await store.armWorktree(REPO.path, 'parser fix')
    store.newDraft()
    expect(store.getSnapshot().draftPlace).toBeNull()
    expect(calls('worktree/create')).toHaveLength(0)

    answers['session/create'] = conversation('s-2', REPO.path)
    store.startDraftIn(null)
    await store.send([{ type: 'text', text: 'Something else entirely' }])

    expect(calls('worktree/create')).toHaveLength(0)
    expect(calls('session/create')[0]).toMatchObject({ options: { cwd: REPO.path } })
  })

  it('starts in a worktree that already exists without making another', async () => {
    answers['session/create'] = conversation('s-2', TREE)
    store.startDraftIn({ kind: 'existing', path: TREE, branch: 'harnessdesk/parser-fix' })

    await store.send([{ type: 'text', text: 'Carry on' }])

    expect(calls('worktree/create')).toHaveLength(0)
    expect(calls('session/create')[0]).toMatchObject({ options: { cwd: TREE } })
  })

  it('points the draft in front rather than replacing it', () => {
    // Choosing a place is a decision about the message already being typed;
    // a fresh pane would put the choice on an empty one.
    store.newDraft()
    const before = store.getSnapshot().layout

    store.startDraftIn({ kind: 'existing', path: TREE, branch: null })

    expect(store.getSnapshot().layout).toBe(before)
    expect(store.getSnapshot().draftPlace?.kind).toBe('existing')
  })

  it('forgets a worktree armed for a repository the window has left', async () => {
    await store.armWorktree(REPO.path, 'parser fix')

    await store.openWorkspace(OTHER.path)

    expect(store.getSnapshot().draftPlace).toBeNull()
  })

  it('switches to the project a worktree is armed for, first', async () => {
    expect(await store.armWorktree(OTHER.path, 'spike')).toBe(true)

    expect(store.getSnapshot().workspace?.path).toBe(OTHER.path)
    expect(store.getSnapshot().draftPlace).toMatchObject({ kind: 'worktree', root: OTHER.path, name: 'spike' })
  })

  it('arms nothing when the project could not be opened', async () => {
    refused['workspace/open'] = 'no such folder'

    expect(await store.armWorktree('/gone', 'spike')).toBe(false)

    expect(store.getSnapshot().draftPlace).toBeNull()
  })

  it('keeps a new worktree armed when the host could not make it, so the send can be tried again', async () => {
    refused['worktree/create'] = "fatal: a branch named 'harnessdesk/parser-fix' already exists"
    await store.armWorktree(REPO.path, 'parser fix')

    await store.send([{ type: 'text', text: 'Fix the parser' }])

    expect(calls('session/create')).toHaveLength(0)
    expect(store.getSnapshot().draftPlace).toMatchObject({ kind: 'worktree', root: REPO.path, name: 'parser fix' })
    expect(store.getSnapshot().notices.some((notice) => notice.message.includes('already exists'))).toBe(true)
  })

  it('starts a retry in the worktree the first send made, when the agent could not start there', async () => {
    // The worktree exists once `worktree/create` answers; an agent that then
    // fails to start must not leave the retry to cut a second one beside it.
    answers['worktree/create'] = { path: TREE, branch: 'harnessdesk/parser-fix', head: 'abc', isMain: false, managed: true }
    refused['session/create'] = 'the agent could not start'
    await store.armWorktree(REPO.path, 'parser fix')

    await store.send([{ type: 'text', text: 'Fix the parser' }])
    expect(calls('worktree/create')).toHaveLength(1)

    delete refused['session/create']
    answers['session/create'] = conversation('s-2', TREE)
    await store.send([{ type: 'text', text: 'Fix the parser' }])

    expect(calls('worktree/create')).toHaveLength(1)
    expect(calls('session/create').at(-1)).toMatchObject({ options: { cwd: TREE } })
  })
})

describe('bringing a worktree back', () => {
  const openIn = async (cwd: string): Promise<void> => {
    answers['session/read'] = conversation('s-1', cwd)
    answers['session/resume'] = conversation('s-1', cwd)
    await store.openSession(sessionId('s-1'), { runtime: AGENT })
  }

  it('hands the conversation to a draft in the main checkout, and says what moved', async () => {
    await openIn(TREE)
    answers['worktree/bringHome'] = { branch: 'harnessdesk/parser-fix', from: 'main', root: REPO.path }

    expect(await store.bringWorktreeHome(TREE)).toBeNull()

    const snapshot = store.getSnapshot()
    // Its folder is gone, so it cannot go on where it was: the same agent
    // picks it up in the folder the work now lives in.
    expect(snapshot.activeSessionKey).toBeNull()
    expect(snapshot.draftHandoff).toMatchObject({ runtime: AGENT, sessionId: 's-1', cwd: REPO.path })
    expect(snapshot.notices.at(-1)?.message).toBe(
      'repo switched from main to harnessdesk/parser-fix. The worktree folder is gone; the branch keeps every commit.',
    )
  })

  it("returns git's refusal to the dialog that asked, and moves nothing", async () => {
    await openIn(TREE)
    refused['worktree/bringHome'] = 'repo could not switch to harnessdesk/parser-fix, so the worktree was left where it was.'

    const problem = await store.bringWorktreeHome(TREE)

    expect(problem).toContain('could not switch to harnessdesk/parser-fix')
    expect(store.getSnapshot().activeSessionKey).toBe(sessionKey(AGENT, sessionId('s-1')))
    expect(store.getSnapshot().draftHandoff).toBeNull()
  })

  it('hands commits a switch would leave to whoever asked for it, and says it as a notice to anyone else', async () => {
    const refusal = () => Object.assign(new Error('2 commits here are on no branch. Name a branch to keep them before switching.'), { code: 'commitsLeft', data: { count: 2, at: 'cccc333', leave: 'both' } })
    const onLeft = vi.fn(), before = store.getSnapshot().notices.length
    vi.mocked(store.transport.request).mockRejectedValueOnce(refusal())
    expect(await store.checkoutBranch(REPO.path, 'other', { onLeft })).toBe(false)
    expect(onLeft).toHaveBeenCalledWith({ count: 2, at: 'cccc333', leave: 'both' }, refusal().message)
    expect(store.getSnapshot().notices).toHaveLength(before)

    vi.mocked(store.transport.request).mockRejectedValueOnce(refusal())
    expect(await store.checkoutBranch(REPO.path, 'other')).toBe(false)
    expect(store.getSnapshot().notices.at(-1)?.message).toContain('2 commits here are on no branch')
  })

  it('asks again, and closes nothing, when a file came that the question did not name', async () => {
    await openIn(TREE)
    vi.mocked(store.transport.request).mockRejectedValueOnce(Object.assign(new Error('Git has run.ipynb, but not all that is in it, so nothing was deleted.'), { code: 'worktreeChanged' }))

    expect(await store.bringWorktreeHome(TREE, 'one', 'shown')).toBe('changed')

    expect(store.transport.request).toHaveBeenLastCalledWith('worktree/bringHome', { path: TREE, expect: 'shown', partlyInGit: 'one' })
    expect(store.getSnapshot().activeSessionKey).toBe(sessionKey(AGENT, sessionId('s-1')))
    expect(store.getSnapshot().notices.at(-1)?.message).toContain('Git has run.ipynb')
  })

  it('reads the worktree list again after a refusal, so a folder git could not put back is not offered', async () => {
    await openIn(TREE)
    answers['worktree/list'] = [{ path: TREE, branch: 'harnessdesk/parser-fix', head: 'abc', isMain: false, managed: true }]
    await store.loadWorktrees()
    expect(store.getSnapshot().worktrees.map((entry) => entry.path)).toContain(TREE)
    // Git refused the switch and would not re-add the worktree either, so the
    // host no longer lists it.
    answers['worktree/list'] = []
    refused['worktree/bringHome'] =
      `repo could not switch to harnessdesk/parser-fix, and the worktree could not be put back at ${TREE}, so that folder is gone; the branch keeps every commit.`

    expect(await store.bringWorktreeHome(TREE)).toContain('could not be put back')
    expect(store.getSnapshot().worktrees.map((entry) => entry.path)).not.toContain(TREE)
  })

  it('closes what lived in a folder git could not put back, and says why where it will stay', async () => {
    await openIn(TREE)
    answers['worktree/list'] = [LISTED.main, LISTED.tree]
    await store.loadWorktrees()
    answers['worktree/list'] = [LISTED.main]
    refused['worktree/bringHome'] = GONE

    expect(await store.bringWorktreeHome(TREE)).toBe(GONE)

    // The dialog that asked goes with the pane, so the words stay as a notice.
    expect(panes(store.getSnapshot().layout.root).map(sessionOf)).not.toContain(sessionKey(AGENT, sessionId('s-1')))
    expect(store.getSnapshot().notices.map((notice) => notice.message)).toContain(GONE)
  })

  it('opens the main checkout when the folder git could not put back was the one open', async () => {
    answers['workspace/open'] = (params: { path: string }) =>
      params.path === TREE ? TREE_WORKSPACE : params.path === OTHER.path ? OTHER : REPO
    answers['worktree/list'] = [LISTED.main, LISTED.tree]
    await store.openWorkspace(TREE)
    await store.loadWorktrees()
    // Its folder is gone; the main checkout, which the list is asked of, lists only itself.
    answers['worktree/list'] = [LISTED.main]
    refused['worktree/bringHome'] = GONE

    await store.bringWorktreeHome(TREE)

    expect(store.getSnapshot().workspace?.path).toBe(REPO.path)
  })

  it('opens the main checkout when the worktree it brought home was the folder open', async () => {
    answers['workspace/open'] = (params: { path: string }) =>
      params.path === TREE ? TREE_WORKSPACE : params.path === OTHER.path ? OTHER : REPO
    await store.openWorkspace(TREE)
    await openIn(TREE)
    answers['worktree/bringHome'] = { branch: 'harnessdesk/parser-fix', from: 'main', root: REPO.path }

    expect(await store.bringWorktreeHome(TREE)).toBeNull()

    expect(store.getSnapshot().workspace?.path).toBe(REPO.path)
  })

  it('says what git reported after a switch that did happen', async () => {
    await openIn(TREE)
    const warning = 'repo is on harnessdesk/parser-fix, but git reported a failure after switching: the hook says no'
    answers['worktree/bringHome'] = { branch: 'harnessdesk/parser-fix', from: 'main', root: REPO.path, warning }

    expect(await store.bringWorktreeHome(TREE)).toBeNull()

    expect(store.getSnapshot().notices.map((notice) => notice.message)).toContain(warning)
  })

  it('does not say the folder is gone when it stays', async () => {
    await openIn(TREE)
    const warning = `repo is on harnessdesk/parser-fix, but its worktree stays at ${TREE}, on no branch. Something was saved there meanwhile: notes.md.`
    answers['worktree/bringHome'] = { branch: 'harnessdesk/parser-fix', from: 'main', root: REPO.path, warning, stays: true }

    expect(await store.bringWorktreeHome(TREE)).toBeNull()

    const said = store.getSnapshot().notices.map((notice) => notice.message)
    expect(said).toContain('repo switched from main to harnessdesk/parser-fix.')
    expect(said).toContain(warning)
  })

  it('moves nothing after a refusal when the worktree list cannot be read again', async () => {
    await openIn(TREE)
    answers['worktree/list'] = [LISTED.main, LISTED.tree]
    await store.loadWorktrees()
    // The worktree was put back; it is the listing that fails, not the folder.
    const refusal = 'repo could not switch to harnessdesk/parser-fix, so the worktree was put back from its branch.'
    refused['worktree/list'] = 'fatal: unable to read the worktree list'
    refused['worktree/bringHome'] = refusal

    expect(await store.bringWorktreeHome(TREE)).toBe(refusal)

    expect(panes(store.getSnapshot().layout.root).map(sessionOf)).toContain(sessionKey(AGENT, sessionId('s-1')))
    expect(store.getSnapshot().workspace?.path).toBe(REPO.path)
    expect(store.getSnapshot().notices.map((notice) => notice.message)).not.toContain(refusal)
  })

  it('moves nothing after a refusal when the worktree list comes back empty, which a list that was read never is', async () => {
    await openIn(TREE)
    answers['worktree/list'] = [LISTED.main, LISTED.tree]
    await store.loadWorktrees()
    // A repository that was read lists its main checkout at least; an empty
    // answer is the host failing to resolve it, not the worktree gone.
    const refusal = 'repo could not switch to harnessdesk/parser-fix, so the worktree was put back from its branch.'
    answers['worktree/list'] = []
    refused['worktree/bringHome'] = refusal

    expect(await store.bringWorktreeHome(TREE)).toBe(refusal)

    expect(panes(store.getSnapshot().layout.root).map(sessionOf)).toContain(sessionKey(AGENT, sessionId('s-1')))
    expect(store.getSnapshot().notices.map((notice) => notice.message)).not.toContain(refusal)
  })

  it('says the main checkout is on the branch now when it was on none before', async () => {
    await openIn(TREE)
    answers['worktree/bringHome'] = { branch: 'harnessdesk/parser-fix', from: null, root: REPO.path }

    expect(await store.bringWorktreeHome(TREE)).toBeNull()

    expect(store.getSnapshot().notices.map((notice) => notice.message)).toContain(
      'repo is on harnessdesk/parser-fix now. The worktree folder is gone; the branch keeps every commit.',
    )
  })
})

describe('removing a worktree', () => {
  beforeEach(async () => {
    answers['workspace/open'] = (params: { path: string }) =>
      params.path === TREE ? TREE_WORKSPACE : params.path === OTHER.path ? OTHER : REPO
    answers['worktree/list'] = [LISTED.main, LISTED.tree]
    answers['worktree/remove'] = { branch: 'harnessdesk/parser-fix' }
  })

  it('leaves the draft starting in the main checkout when the removed worktree was the folder open', async () => {
    answers['session/read'] = conversation('s-1', TREE)
    answers['session/resume'] = conversation('s-1', TREE)
    await store.openWorkspace(TREE)
    await store.loadWorktrees()
    await store.openSession(sessionId('s-1'), { runtime: AGENT })
    answers['worktree/list'] = [LISTED.main]

    expect(await store.removeWorktree(TREE, false, 'reviewed')).toBe(true)

    const snapshot = store.getSnapshot()
    expect(snapshot.workspace?.path).toBe(REPO.path)
    expect(panes(snapshot.layout.root).map(sessionOf)).not.toContain(sessionKey(AGENT, sessionId('s-1')))
    expect(snapshot.draftPlace?.kind === 'existing' ? snapshot.draftPlace.path : null).not.toBe(TREE)
  })

  it('points a draft aimed at the removed worktree back at the project', async () => {
    await store.loadWorktrees()
    store.startDraftIn({ kind: 'existing', path: TREE, branch: 'harnessdesk/parser-fix' })
    answers['worktree/list'] = [LISTED.main]

    expect(await store.removeWorktree(TREE, false, 'reviewed')).toBe(true)

    expect(store.getSnapshot().draftPlace).toBeNull()
    expect(store.getSnapshot().workspace?.path).toBe(REPO.path)
  })
})

/**
 * Reopening the app on a layout with a conversation docked.
 *
 * A saved layout is a place for each conversation, and restoring one is not
 * navigation: what was in front comes back in front, what was docked comes
 * back docked, and both are resumed. Resuming used to be the thing that moved
 * them — `openSession` reveals what it opens, main is a slot, and the docked
 * one is resumed last — so the person reopened the app to find a conversation
 * they had docked in the middle and the one they were reading gone from the
 * screen (#257).
 */
describe('restoring a layout with a conversation docked', () => {
  const inFront = sessionKey(AGENT, sessionId('s-1'))
  const docked = sessionKey(AGENT, sessionId('s-2'))
  const idOf = (params: unknown): string => {
    const fields = params as Record<string, unknown>
    return String(fields['sessionId'] ?? fields['id'] ?? '')
  }

  const restore = async (): Promise<void> => {
    const read = (params: unknown) => conversation(idOf(params), REPO.path)
    answers['session/read'] = read
    answers['session/resume'] = read
    answers['app/state/get'] = {
      layouts: {
        [REPO.path]: {
          main: { root: { kind: 'pane', id: 'p1', view: { kind: 'conversation', session: inFront } }, focused: 'p1' },
          right: { views: [{ id: 'v1', view: { kind: 'conversation', session: docked } }], active: 'v1', size: 400 },
        },
      },
    }
    await store.loadPreferences()
    // Both are resumed, the docked one last; the restore has settled when
    // nothing is still loading.
    await vi.waitFor(() => expect(store.getSnapshot().sessions.get(docked)).toBeDefined())
    await vi.waitFor(() => expect(store.getSnapshot().loadingSessions.size).toBe(0))
  }

  it('leaves the conversation that was in front in front', async () => {
    await restore()

    expect(panes(store.getSnapshot().layout.root).map(sessionOf)).toEqual([inFront])
    expect(store.getSnapshot().activeSessionKey).toBe(inFront)
  })

  it('loads a visible idle transcript that sync supplied as unloaded metadata', async () => {
    const transport = store.transport as unknown as { handlers: TransportEvents }
    transport.handlers.onEvent(AGENT, { type: 'session/started', session: {
      ...conversation('s-1', REPO.path), itemsLoaded: false,
    } })
    await restore()
    expect(calls('session/read')).toContainEqual({ runtime: AGENT, sessionId: sessionId('s-1') })
    expect(store.getSnapshot().sessions.get(inFront)?.itemsLoaded).toBe(true)
  })

  it('resumes the docked one where it is, rather than not at all', async () => {
    // The other half of the same fix: a restore that simply skipped docked
    // conversations would leave the one in front alone and bring back a panel
    // with nothing in it, which is the blank docked transcript that made
    // `#resumeVisible` walk the panels in the first place.
    await restore()

    expect(
      mountedViews(store.getSnapshot().workbench).some(
        (entry) => entry.mounted.view.kind === 'conversation' && entry.mounted.view.session === docked,
      ),
    ).toBe(true)
    expect(store.getSnapshot().sessions.get(docked)).toBeDefined()
    expect(JSON.stringify(calls('session/resume'))).toContain('s-2')
  })

  it('keeps a restored docked transcript when its read succeeds but resume is refused', async () => {
    await restore()
    const mounted = mountedViews(store.getSnapshot().workbench)
    vi.mocked(store.transport.request).mockImplementation((async (method: HostMethodName, params: never) => {
      if (method === 'session/resume') throw Object.assign(new Error('The agent is unavailable.'), { code: 'runtimeUnavailable' })
      return method === 'session/read' ? conversation(idOf(params), REPO.path) : null
    }) as never)

    await store.openSession(sessionId('s-2'), { runtime: AGENT, restoring: true, reveal: false })

    expect(mountedViews(store.getSnapshot().workbench)).toEqual(mounted)
    expect(store.getSnapshot().activeSessionKey).toBe(inFront)
    expect(store.getSnapshot().sessions.get(docked)?.itemsLoaded).toBe(true)
  })

  it('takes the panel down when the host removes the docked one, and leaves the one in front', async () => {
    await restore()
    const transport = store.transport as unknown as {
      handlers: { onNotification(notification: unknown): void }
    }

    transport.handlers.onNotification({ method: 'session/removed', params: { runtime: AGENT, sessionId: sessionId('s-2'), deleted: true } })

    expect(
      mountedViews(store.getSnapshot().workbench).some(
        (entry) => entry.mounted.view.kind === 'conversation' && entry.mounted.view.session === docked,
      ),
    ).toBe(false)
    expect(store.getSnapshot().sessions.has(docked)).toBe(false)
    expect(panes(store.getSnapshot().layout.root).map(sessionOf)).toEqual([inFront])
    expect(store.getSnapshot().activeSessionKey).toBe(inFront)
  })
})

/**
 * A conversation docked to a panel is a stored shape the store still restores
 * and resumes, so it goes with its worktree's folder like one in the main
 * area — on a bring-back, and on a refusal that took the folder with it.
 */
describe('a conversation docked from a worktree', () => {
  const inFront = sessionKey(AGENT, sessionId('s-1'))
  const docked = sessionKey(AGENT, sessionId('s-2'))
  const idOf = (params: unknown): string => {
    const fields = params as Record<string, unknown>
    return String(fields['sessionId'] ?? fields['id'] ?? '')
  }
  const seed = async (): Promise<void> => {
    const read = (params: unknown) => conversation(idOf(params), idOf(params) === 's-2' ? TREE : REPO.path)
    answers['session/read'] = read
    answers['session/resume'] = read
    answers['app/state/get'] = {
      layouts: {
        [REPO.path]: {
          main: { root: { kind: 'pane', id: 'p1', view: { kind: 'conversation', session: inFront } }, focused: 'p1' },
          right: { views: [{ id: 'v1', view: { kind: 'conversation', session: docked } }], active: 'v1', size: 400 },
        },
      },
    }
    answers['worktree/list'] = [LISTED.main, LISTED.tree]
    await store.loadPreferences()
    await store.loadWorktrees()
    await vi.waitFor(() => expect(store.getSnapshot().sessions.get(docked)?.cwd).toBe(TREE))
    // The restore resumes each conversation where the layout has it (#257), so
    // the docked one is docked and nowhere else without anything here putting
    // it back: the shape under test, checked rather than assumed.
    expect(panes(store.getSnapshot().layout.root).map(sessionOf)).toEqual([inFront])
  }
  const stillDocked = (): boolean =>
    mountedViews(store.getSnapshot().workbench).some(
      (entry) => entry.mounted.view.kind === 'conversation' && entry.mounted.view.session === docked,
    )

  it('closes it when its worktree is brought home', async () => {
    await seed()
    expect(stillDocked()).toBe(true)
    answers['worktree/bringHome'] = { branch: 'harnessdesk/parser-fix', from: 'main', root: REPO.path }

    expect(await store.bringWorktreeHome(TREE)).toBeNull()

    expect(stillDocked()).toBe(false)
    expect(JSON.stringify(calls('session/close'))).toContain('s-2')
    // A folder that went away ends the conversation outright; only the person's own close lets a turn run on.
    expect(JSON.stringify(calls('session/close'))).not.toContain('keepWorking')
  })

  it('closes it when git could not put its worktree back', async () => {
    await seed()
    expect(stillDocked()).toBe(true)
    answers['worktree/list'] = [LISTED.main]
    refused['worktree/bringHome'] = GONE

    await store.bringWorktreeHome(TREE)

    expect(stillDocked()).toBe(false)
    expect(JSON.stringify(calls('session/close'))).toContain('s-2')
  })
})

/**
 * A draft's choices belong to the draft — the main area's conversation pane —
 * and not to whichever conversation holds the focus. A docked one taking it
 * is not the draft being sent, so an unrelated patch must clear neither the
 * worktree it is armed with nor the hand-off it carries.
 */
describe('a draft beside a docked conversation', () => {
  const docked = sessionKey(AGENT, sessionId('s-2'))

  it('keeps its armed worktree and its hand-off while the docked conversation holds the focus', async () => {
    answers['session/read'] = conversation('s-2', TREE)
    answers['session/resume'] = conversation('s-2', TREE)
    answers['app/state/get'] = {
      layouts: {
        [REPO.path]: {
          main: { root: { kind: 'pane', id: 'p1', view: { kind: 'conversation', session: null } }, focused: 'p1' },
          right: { views: [{ id: 'v1', view: { kind: 'conversation', session: docked } }], active: 'v1', size: 400 },
        },
      },
    }
    await store.loadPreferences()
    await vi.waitFor(() => expect(store.getSnapshot().sessions.get(docked)).toBeDefined())
    await store.handOff(AGENT, 'summary', docked, { cwd: REPO.path })
    expect(await store.armWorktree(REPO.path, 'parser fix')).toBe(true)
    const id = mountedViews(store.getSnapshot().workbench).find(
      (entry) => entry.mounted.view.kind === 'conversation' && entry.mounted.view.session === docked,
    )?.mounted.id
    expect(id).toBeDefined()

    store.focusView(id!)
    expect(store.getSnapshot().activeSessionKey).toBe(docked)
    // The New worktree dialog's own close: a patch that carries neither.
    store.askNewWorktree(null)

    expect(store.getSnapshot().draftPlace).toMatchObject({ kind: 'worktree', root: REPO.path, name: 'parser fix' })
    expect(store.getSnapshot().draftHandoff).toMatchObject({ runtime: AGENT, sessionId: 's-2' })
  })
})

/**
 * Choosing where the draft starts is a decision about the draft — the main
 * area's conversation pane — however the focus sits. A tool pane beside it
 * holding the focus must not turn the choice into a fresh draft, which would
 * throw away the hand-off the draft carries.
 */
describe('a place chosen beside another pane', () => {
  it("keeps the draft's hand-off when a tool pane holds the focus", async () => {
    answers['session/read'] = conversation('s-1', REPO.path)
    answers['session/resume'] = conversation('s-1', REPO.path)
    await store.openSession(sessionId('s-1'), { runtime: AGENT })
    await store.handOff(AGENT, 'summary', sessionKey(AGENT, sessionId('s-1')), { cwd: REPO.path })
    expect(store.getSnapshot().draftHandoff).toMatchObject({ sessionId: 's-1' })
    // Beside the draft, not over it: a file opened into an empty draft pane
    // takes it, and then there is no draft left to keep a hand-off on.
    store.openFile(`${REPO.path}/README.md`, { split: 'row' })
    const kinds = panes(store.getSnapshot().layout.root).map((pane) => pane.view.kind)
    expect(kinds).toEqual(['conversation'])
    expect(panes(store.getSnapshot().layout.root).filter((pane) => pane.view.kind === 'conversation').map(sessionOf)).toEqual([null])
    const file = dockViews(store.getSnapshot().workbench.right).find(one => one.view.kind === 'file')
    expect(file).toBeDefined()
    store.focusView(file!.id)
    expect(store.getSnapshot().workbench.focus).toBe(file!.id)

    store.startDraftIn({ kind: 'existing', path: TREE, branch: 'harnessdesk/parser-fix' })

    expect(store.getSnapshot().draftHandoff).toMatchObject({ sessionId: 's-1' })
    expect(store.getSnapshot().draftPlace).toMatchObject({ kind: 'existing', path: TREE })
  })
})

/**
 * A bring-back reopens the main checkout, which restores that project's saved
 * layout — and a saved layout can show a room in the middle rather than a
 * conversation. The hand-off needs a draft to land on either way.
 */
describe('a bring-back into a main checkout whose saved layout shows a room', () => {
  it('opens a draft for the hand-off to land on', async () => {
    answers['workspace/open'] = (params: { path: string }) =>
      params.path === TREE ? TREE_WORKSPACE : params.path === OTHER.path ? OTHER : REPO
    answers['app/state/get'] = {
      layouts: { [REPO.path]: { main: { root: { kind: 'pane', id: 'p1', view: { kind: 'room', room: 'r1' } }, focused: 'p1' } } },
    }
    await store.loadPreferences()
    await store.openWorkspace(TREE)
    answers['session/read'] = conversation('s-1', TREE)
    answers['session/resume'] = conversation('s-1', TREE)
    await store.openSession(sessionId('s-1'), { runtime: AGENT })
    expect(store.getSnapshot().activeSessionKey).toBe(sessionKey(AGENT, sessionId('s-1')))
    answers['worktree/bringHome'] = { branch: 'harnessdesk/parser-fix', from: 'main', root: REPO.path }

    expect(await store.bringWorktreeHome(TREE)).toBeNull()

    expect(store.getSnapshot().workspace?.path).toBe(REPO.path)
    const draft = panes(store.getSnapshot().layout.root).find(
      (pane) => pane.view.kind === 'conversation' && pane.view.session === null,
    )
    expect(draft).toBeDefined()
    expect(store.getSnapshot().draftHandoff).toMatchObject({ runtime: AGENT, sessionId: 's-1' })
  })
})

it('persisted tool migration retains terminal and browser ids without closing resources', async () => {
  answers['app/state/get'] = { layouts: { [REPO.path]: {
    main: { root: { kind: 'pane', id: 'fixture-main', view: { kind: 'room', room: 'fixture-team' } }, focused: 'fixture-main' },
    sidebar: { views: [{ id: 'fixture-browser', view: { kind: 'browser', profile: 'lane-fixture', tabs: [{ id: 'fixture-tab', url: 'about:blank' }], active: 'fixture-tab', driven: 'fixture-tab' } }], active: 'fixture-browser' },
    right: { views: [{ id: 'fixture-terminal', view: { kind: 'terminal', terminalId: 'fixture-pty', runtime: AGENT, cwd: '/repo' } }], active: 'fixture-terminal' },
  } } }
  await store.loadPreferences()
  const { workbench } = store.getSnapshot()
  expect(dockViews(workbench.right).map(one => one.id)).toEqual(['fixture-browser'])
  expect(dockViews(workbench.bottom).map(one => one.id)).toEqual(['fixture-terminal'])
  expect(workbench.toolOwners['fixture-browser']).toBe('team:fixture-team')
  expect(calls('terminal/close')).toEqual([])
  expect(calls('session/close')).toEqual([])
})


it.each(['sidebar', 'bottom'] as const)('refuses all explicit routes to a restored %s-only plugin while retaining it', async (area) => {
  const view = { kind: 'plugin' as const, contribution: 'fixture-hidden', label: 'Legacy panel', mounts: [area] }
  answers['app/state/get'] = { layouts: { [REPO.path]: {
    main: { root: { kind: 'pane', id: 'plugin-draft', view: { kind: 'conversation', session: null } }, focused: 'plugin-draft' },
    [area]: { views: [{ id: 'hidden-plugin', view }], active: 'hidden-plugin', size: 240 },
  } } }
  await store.loadPreferences()
  const restored = store.getSnapshot().workbench
  expect(dockViews(restored.right).find(one => one.id === 'hidden-plugin')?.view).toEqual(view)
  expect(restored.frameTools['draft:plugin-draft']?.mode).not.toBe('plugin')
  for (const reveal of [() => store.showViewIn('right', view), () => store.revealView('hidden-plugin'),
    () => store.chooseWorkTool('details', 'plugin')]) {
    const before = store.getSnapshot().workbench
    reveal()
    expect(store.getSnapshot().workbench).toBe(before)
    expect(store.getSnapshot().notices.at(-1)?.message).toContain('does not support the fixed right panel')
  }
  expect(calls('session/close')).toEqual([])
})


it('a confirmed removal invalidates a cold hidden subject without relabelling its file cache', async () => {
  const key = sessionKey(AGENT, sessionId('cold-owner'))
  const owner = `session:${key}`
  const file = { kind: 'file' as const, path: '/repo/README.md', runtime: AGENT }
  answers['app/state/get'] = { layouts: { [REPO.path]: {
    main: { root: { kind: 'pane', id: 'current-draft', view: { kind: 'conversation', session: null } }, focused: 'current-draft' },
    right: { views: [{ id: 'cold-file', view: file }], active: 'cold-file', size: 400 },
    toolOwners: { 'cold-file': owner },
    frameSubjects: { [owner]: { paneId: 'cold-main', view: { kind: 'conversation', session: key } } },
    frameTools: { [owner]: { tool: 'files', mode: 'file', open: true } },
  } } }
  await store.loadPreferences()
  expect(store.getSnapshot().sessions.has(key)).toBe(false)
  expect(store.getSnapshot().workbench.frameSubjects[owner]).toBeDefined()
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onNotification({ method: 'session/removed', params: { runtime: AGENT, sessionId: sessionId('cold-owner'), deleted: false } })
  const removed = store.getSnapshot().workbench
  expect(removed.frameSubjects[owner]).toBeUndefined()
  expect(removed.frameTools[owner]).toBeUndefined()
  store.revealView('cold-file')
  expect(store.getSnapshot().workbench).toBe(removed)
  expect(panes(store.getSnapshot().workbench.main.root).map(sessionOf)).toEqual([null])
  expect(store.getSnapshot().workbench.toolOwners['cold-file']).toBe(owner)
  expect(dockViews(store.getSnapshot().workbench.right).find(one => one.id === 'cold-file')?.view).toEqual(file)
  expect(calls('session/close')).toEqual([])
})


describe('explicit reveal of a cold restored resource owner', () => {
  const id = sessionId('cold-resource-owner')
  const key = sessionKey(AGENT, id)
  const owner = `session:${key}`
  const restore = async () => {
    answers['app/state/get'] = { layouts: { [REPO.path]: {
      main: { root: { kind: 'pane', id: 'other-draft', view: { kind: 'conversation', session: null } }, focused: 'other-draft' },
      right: { views: [{ id: 'cold-resource', view: { kind: 'file', path: '/repo/a.ts', runtime: AGENT } }], active: 'cold-resource', size: 400 },
      toolOwners: { 'cold-resource': owner },
      frameSubjects: { [owner]: { paneId: 'owner-pane', view: { kind: 'conversation', session: key } } },
      frameTools: { [owner]: { tool: 'files', mode: 'file', open: true } },
    } } }
    await store.loadPreferences()
    expect(store.getSnapshot().sessions.has(key)).toBe(false)
    expect(calls('session/read')).toEqual([])
    expect(calls('session/resume')).toEqual([])
  }
  it('reads and resumes its conversation once while preserving the revealed file and pane', async () => {
    await restore()
    let finish!: (session: Session) => void
    answers['session/read'] = () => new Promise<Session>(resolve => { finish = resolve })
    answers['session/resume'] = conversation(id, REPO.path)
    const file = dockViews(store.getSnapshot().workbench.right)[0]!
    store.revealView(file.id)
    store.revealView(file.id)
    expect(calls('session/read')).toEqual([{ runtime: AGENT, sessionId: id }])
    expect(store.getSnapshot().loadingSessions.has(key)).toBe(true)
    expect(store.getSnapshot().layout.focused).toBe('owner-pane')
    finish(conversation(id, REPO.path))
    await vi.waitFor(() => expect(store.getSnapshot().loadingSessions.has(key)).toBe(false))
    expect(calls('session/resume')).toEqual([{ runtime: AGENT, sessionId: id, reading: true }])
    expect(store.getSnapshot().sessions.get(key)?.itemsLoaded).toBe(true)
    expect(store.getSnapshot().activeSessionKey).toBe(key)
    expect(dockViews(store.getSnapshot().workbench.right)[0]).toEqual(file)
    expect(store.getSnapshot().workbench.focus).toBe(file.id)
    expect(store.getSnapshot().workbench.frameTools[owner]).toEqual({ tool: 'files', mode: 'file', open: true })
    store.revealView(file.id)
    expect(calls('session/read')).toHaveLength(1)
    expect(calls('session/resume')).toHaveLength(1)
    expect(calls('session/close')).toEqual([])
  })
  it.each(['read', 'resume'] as const)('a confirmed removal during %s prevents its delayed answer restoring the conversation', async stage => {
    await restore()
    let finish!: (session: Session) => void
    const loaded = conversation(id, REPO.path)
    answers['session/read'] = loaded
    answers['session/resume'] = loaded
    answers[`session/${stage}`] = () => new Promise<Session>(resolve => { finish = resolve })
    store.revealView('cold-resource')
    await vi.waitFor(() => expect(calls(`session/${stage}`)).toHaveLength(1))
    const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
    handlers.onNotification({ method: 'session/removed', params: { runtime: AGENT, sessionId: id, deleted: true } })
    finish(loaded)
    await vi.waitFor(() => expect(store.getSnapshot().loadingSessions.has(key)).toBe(false))
    expect(store.getSnapshot().sessions.has(key)).toBe(false)
    expect(store.getSnapshot().activeSessionKey).toBeNull()
    expect(store.getSnapshot().workbench.frameSubjects[owner]).toBeUndefined()
    expect(store.getSnapshot().workbench.toolOwners['cold-resource']).toBe(owner)
    expect(dockViews(store.getSnapshot().workbench.right).map(one => one.id)).toEqual(['cold-resource'])
    if (stage === 'read') expect(calls('session/resume')).toEqual([])
    store.revealView('cold-resource')
    expect(store.getSnapshot().activeSessionKey).toBeNull()
    expect(calls('session/close')).toEqual([])
  })
})


it('an explicit compatible plugin revision updates the retained manifest while preserving its cache id and owner', async () => {
  const legacy = { kind: 'plugin' as const, contribution: 'fixture-revised', label: 'Legacy panel', mounts: ['sidebar'] as const }
  answers['app/state/get'] = { layouts: { [REPO.path]: {
    main: { root: { kind: 'pane', id: 'plugin-owner', view: { kind: 'conversation', session: null } }, focused: 'plugin-owner' },
    sidebar: { views: [{ id: 'revised-cache', view: legacy }], active: 'revised-cache', size: 240 },
  } } }
  await store.loadPreferences()
  const previous = store.getSnapshot().workbench.toolOwners['revised-cache']
  const compatible = { ...legacy, label: 'Revised panel', mounts: ['right'] as const }
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onNotification({ method: 'extension', params: { event: { type: 'contributions/changed', owner: 'fixture' as never, revision: 2, contributions: [{
    kind: 'ui', id: compatible.contribution, owner: 'fixture', slot: 'session.header', label: compatible.label,
    component: 'hd.panel', mounts: ['right'],
  }] as never } } })
  store.showViewIn('right', compatible)
  const current = store.getSnapshot().workbench
  expect(dockViews(current.right)).toEqual([{ id: 'revised-cache', view: compatible }])
  expect(current.toolOwners['revised-cache']).toBe(previous)
  expect(current.frameTools[previous!]).toEqual({ tool: 'details', mode: 'plugin', open: true })
  expect(calls('session/close')).toEqual([])
})


it('a current manifest revision refuses the saved right plugin at admission, reveal and mode selection', async () => {
  const view = { kind: 'plugin' as const, contribution: 'fixture-manifest', label: 'Saved panel', mounts: ['right'] as const }
  store.showViewIn('right', view)
  const before = store.getSnapshot().workbench
  const held = dockViews(before.right)[0]!
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onNotification({ method: 'extension', params: { event: { type: 'contributions/changed', owner: 'fixture' as never, revision: 2, contributions: [{
    kind: 'ui', id: view.contribution, owner: 'fixture', slot: 'session.header', label: view.label,
    component: 'hd.panel', mounts: ['sidebar'],
  }] as never } } })
  expect(store.getSnapshot().contributions).toHaveLength(1)
  for (const reveal of [() => store.showViewIn('right', view), () => store.revealView(held.id),
    () => store.chooseWorkTool('details', 'plugin')]) {
    reveal()
    expect(store.getSnapshot().workbench).toBe(before)
    expect(store.getSnapshot().notices.at(-1)?.message).toContain('does not support the fixed right panel')
  }
  expect(dockViews(store.getSnapshot().workbench.right)).toContainEqual(held)
})

it.each(['settings','review'] as const)('restores per-project %s and history without changing remembered work or docks', async kind => {
  const seed = emptyWorkbench(), b = emptyWorkbench()
  const a = { ...seed, frameTools:{[`draft:${seed.main.focused}`]:{tool:'files' as const,mode:'file' as const,open:true}}, right:{...seed.right,root:{kind:'stack' as const,id:'fixture-right',active:'fixture-file',views:[{id:'fixture-file',view:{kind:'file' as const,path:'/repo/README.md',runtime:AGENT}}]}}, bottom: { ...seed.bottom, root: { kind: 'stack' as const, id: 'fixture-bottom',
    active: 'fixture-terminal', views: [{ id: 'fixture-terminal', view: { kind: 'terminal' as const,
      terminalId: 'fixture-pty', runtime: AGENT, cwd: REPO.path } }] } } }
  const aWork = navigationFor(a.main).current, bWork = navigationFor(b.main).current
  const aPage = kind==='settings' ? { kind: 'settings', route: { kind: 'section', section: 'appearance', focus: null } } as const
    : {kind:'changes-review',root:REPO.path,returnTo:aWork.kind==='work'?aWork.view:{kind:'conversation',session:null}} as const
  const bPage = { kind: 'dashboard', view: 'plans', scope: null } as const
  answers['app/state/get'] = { layouts: {
    [REPO.path]: { ...a, navigation: { current: aPage, back: [aWork], forward: [{ kind: 'agents', id: null }] } },
    [OTHER.path]: { ...b, navigation: { current: bPage, back: [bWork], forward: [] } },
  } }
  await store.loadPreferences()
  await store.openWorkspace(OTHER.path)
  expect(store.getSnapshot().workbench.navigation.current).toEqual(bPage)
  await store.openWorkspace(REPO.path)
  expect(store.getSnapshot().workbench.navigation).toEqual({ current: aPage, back: [aWork], forward: [{ kind: 'agents', id: null }] })
  expect(store.getSnapshot().workbench.main).toEqual(a.main)
  expect(store.getSnapshot().workbench.bottom).toEqual(a.bottom)
  expect(store.getSnapshot().workbench.right).toEqual(a.right)
  expect(store.getSnapshot().workbench.frameTools).toEqual(a.frameTools)
  await store.navigateBack()
  expect(store.getSnapshot().workbench.navigation.current).toEqual(aWork)
  await store.navigateForward()
  expect(store.getSnapshot().workbench.navigation.current).toEqual(aPage)
})

it('restoring a page hydrates remembered conversation without visiting it', async () => {
  const seed = emptyWorkbench()
  const key = sessionKey(AGENT, sessionId('fixture-remembered'))
  const main = { root: { kind: 'pane' as const, id: 'fixture-main', view: { kind: 'conversation' as const, session: key } },
    focused: 'fixture-main', expanded: null }
  const page = { kind: 'dashboard', view: 'plans', scope: null } as const
  const navigation = { current: page, back: [{ kind: 'work' as const, view: main.root.view }], forward: [] }
  answers['app/state/get'] = { layouts: { [REPO.path]: { ...seed, main, navigation } } }
  answers['session/read'] = conversation('fixture-remembered', REPO.path)
  answers['session/resume'] = conversation('fixture-remembered', REPO.path)
  await store.loadPreferences()
  await vi.waitFor(() => expect(store.getSnapshot().sessions.has(key)).toBe(true))
  expect(store.getSnapshot().workbench.navigation).toEqual(navigation)
  expect(store.getSnapshot().layout).toEqual(main)
  expect(calls('session/close')).toEqual([])
})

it('historical tasks callers open the complete Activity body', async () => {
  answers['session/read'] = conversation('activity-work', REPO.path)
  await store.openSession(sessionId('activity-work'), { runtime: AGENT })
  store.openDetailsTab('tasks')
  const subject = store.workSubject()!
  expect(store.getSnapshot().workbench.frameTools[subject]?.mode).toBe('activity')
})


it('Show Terminal uses the chosen project on a page instead of the retained conversation', async () => {
  answers['session/read'] = conversation('old-project', OTHER.path)
  answers['terminal/open'] = { terminalId: 'page-terminal', runtime: AGENT }
  await store.openSession(sessionId('old-project'), { runtime: AGENT })
  store.openDestination({ kind: 'settings', route: { kind: 'project', root: REPO.path } })
  await store.openTerminal()
  expect(calls('terminal/open').at(-1)).toMatchObject({ cwd: REPO.path })
  expect(calls('terminal/open').at(-1)).not.toHaveProperty('sessionId')
  expect(dockViews(store.getSnapshot().workbench.bottom).at(-1)?.view).toMatchObject({ kind: 'terminal', cwd: REPO.path })
})

it.each(['bare layout', 'unowned dock'] as const)('restores a %s browser into its conversation partition after final ownership migration', async shape => {
  const key = sessionKey(AGENT, 'legacy-session')
  const browser = { kind: 'browser', tabs: [{ id: 'legacy-tab', url: 'https://example.com/legacy' }], active: 'legacy-tab', driven: 'legacy-tab' }
  const conversationPane = { kind: 'pane', id: 'legacy-conversation', view: { kind: 'conversation', session: key } }
  const raw = shape === 'bare layout'
    ? { root: { kind: 'split', id: 'legacy-split', direction: 'row', ratio: 0.5, first: conversationPane, second: { kind: 'pane', id: 'legacy-browser', view: browser } }, focused: 'legacy-conversation' }
    : { main: { root: conversationPane, focused: 'legacy-conversation' }, right: { views: [{ id: 'legacy-browser', view: browser }], active: 'legacy-browser' } }
  answers['app/state/get'] = { layouts: { [REPO.path]: raw } }
  answers['session/read'] = conversation('legacy-session', REPO.path)
  await store.loadPreferences()
  const restored = dockViews(store.getSnapshot().workbench.right).find(one => one.view.kind === 'browser')
  expect(restored?.view).toMatchObject({ profile: sessionBrowserProfile(AGENT, 'legacy-session'), tabs: browser.tabs })
  expect(store.getSnapshot().workbench.toolOwners[restored!.id]).toBe(`session:${key}`)
})

it('first-send promotion moves the draft browser into the new session partition and leaves the next draft independent', async () => {
  store.newDraft()
  store.openBrowser('https://example.com/task-a')
  const held = dockViews(store.getSnapshot().workbench.right).find(one => one.view.kind === 'browser')!
  answers['git/status'] = { branch: 'main', headSha: 'abc', files: [] }
  answers['worktree/create'] = { ...LISTED.tree }
  answers['session/create'] = conversation('promoted-browser', TREE)
  await store.send([{ type: 'text', text: 'Start task A' }])
  expect(calls('worktree/create')).toHaveLength(1)
  expect(calls('session/create')).toContainEqual(expect.objectContaining({ options: expect.objectContaining({ cwd: TREE }) }))
  const promoted = dockViews(store.getSnapshot().workbench.right).find(one => one.id === held.id)!
  expect(promoted.view).toMatchObject({ profile: sessionBrowserProfile(AGENT, 'promoted-browser'), tabs: held.view.kind === 'browser' ? held.view.tabs : [] })
  expect(store.getSnapshot().workbench.toolOwners[held.id]).toBe(`session:${sessionKey(AGENT, 'promoted-browser')}`)
  store.newDraft()
  store.openBrowser('https://example.com/task-b')
  const browsers = dockViews(store.getSnapshot().workbench.right).filter(one => one.view.kind === 'browser')
  expect(browsers).toHaveLength(2)
  expect(browsers.find(one => one.id === held.id)?.view).toEqual(promoted.view)
})

it('moves a promoted draft browser out of the source saved layout and keeps other conversations’ panes (#2518)', async () => {
  answers['workspace/open'] = (params: { path: string }) => params.path === TREE ? TREE_WORKSPACE : REPO
  answers['session/read'] = (params: { sessionId: string }) => conversation(params.sessionId, REPO.path)
  answers['session/resume'] = answers['session/read']
  await store.openSession(sessionId('source-work'), { runtime: AGENT })
  store.openBrowser('https://example.com/source')
  const retained = dockViews(store.getSnapshot().workbench.right).find(one => one.view.kind === 'browser')!
  store.newDraft()
  store.openBrowser('https://example.com/promoted')
  const moved = dockViews(store.getSnapshot().workbench.right).find(one => one.id !== retained.id && one.view.kind === 'browser')!
  const draftSubject = store.getSnapshot().workbench.toolOwners[moved.id]!
  answers['git/status'] = { branch: 'main', headSha: 'abc', files: [] }
  answers['worktree/create'] = LISTED.tree
  answers['session/create'] = conversation('promoted', TREE)
  await store.send([{ type: 'text', text: 'Start task' }])
  expect(store.getSnapshot().workspace?.path).toBe(TREE)
  expect(dockViews(store.getSnapshot().workbench.right).find(one => one.id === moved.id)?.view)
    .toMatchObject({ profile: sessionBrowserProfile(AGENT, 'promoted') })

  await store.openSession(sessionId('source-work'), { runtime: AGENT })
  const source = store.getSnapshot().workbench
  expect(dockViews(source.right).map(one => one.id)).toContain(retained.id)
  expect(dockViews(source.right).map(one => one.id)).not.toContain(moved.id)
  expect(source.toolOwners).not.toHaveProperty(moved.id)
  expect(source.frameTools).not.toHaveProperty(draftSubject)
  await vi.waitFor(() => {
    const saved = (calls('app/state/set') as { patch: { layouts?: Record<string, unknown> } }[])
      .filter(call => call.patch.layouts).at(-1)?.patch.layouts
    expect(saved).toBeDefined()
    expect(JSON.stringify(saved?.[REPO.path])).not.toContain('https://example.com/promoted')
    expect(JSON.stringify(saved?.[TREE])).toContain('https://example.com/promoted')
  })
})

it('promotes only the draft’s browsers and terminals into the new worktree (#2566)', async () => {
  answers['workspace/open'] = (params: { path: string }) => params.path === TREE ? TREE_WORKSPACE : REPO
  answers['session/read'] = (params: { sessionId: string }) => conversation(params.sessionId, params.sessionId === 'promoted-tools' ? TREE : REPO.path)
  answers['session/resume'] = answers['session/read']
  await store.openSession(sessionId('source-tools'), { runtime: AGENT })
  store.openBrowser('https://example.com/source-only')
  answers['terminal/open'] = { terminalId: 'source-shell', runtime: AGENT }
  await store.openTerminal()
  const source = store.getSnapshot().workbench
  const sourceSubject = store.workSubject()!
  const sourceResources = mountedViews(source).filter(one => source.toolOwners[one.mounted.id] === sourceSubject)
  expect(sourceResources.map(one => one.mounted.view.kind).sort()).toEqual(['browser', 'terminal'])

  store.newDraft()
  store.openBrowser('https://example.com/draft-only')
  answers['terminal/open'] = { terminalId: 'draft-shell', runtime: AGENT }
  await store.openTerminal()
  const draft = store.getSnapshot().workbench
  const draftSubject = store.workSubject()!
  const draftResources = mountedViews(draft).filter(one => draft.toolOwners[one.mounted.id] === draftSubject)
  expect(draftResources.map(one => one.mounted.view.kind).sort()).toEqual(['browser', 'terminal'])

  answers['git/status'] = { branch: 'main', headSha: 'abc', files: [] }
  answers['worktree/create'] = LISTED.tree
  answers['session/create'] = conversation('promoted-tools', TREE)
  await store.send([{ type: 'text', text: 'Start with my tools' }])
  const promoted = store.getSnapshot().workbench
  expect(store.getSnapshot().workspace?.path).toBe(TREE)
  expect(mountedViews(promoted).map(one => one.mounted.id).sort()).toEqual(draftResources.map(one => one.mounted.id).sort())
  expect(promoted.frameSubjects).not.toHaveProperty(sourceSubject)
  expect(promoted.frameTools).not.toHaveProperty(sourceSubject)
  for (const one of sourceResources) expect(promoted.toolOwners).not.toHaveProperty(one.mounted.id)
  for (const one of draftResources) expect(promoted.toolOwners[one.mounted.id]).toBe(`session:${sessionKey(AGENT, 'promoted-tools')}`)

  await store.openSession(sessionId('source-tools'), { runtime: AGENT })
  expect(mountedViews(store.getSnapshot().workbench).map(one => one.mounted.id).sort())
    .toEqual(sourceResources.map(one => one.mounted.id).sort())
  await store.openSession(sessionId('promoted-tools'), { runtime: AGENT })
  expect(mountedViews(store.getSnapshot().workbench).map(one => one.mounted.id).sort())
    .toEqual(draftResources.map(one => one.mounted.id).sort())
  expect(calls('terminal/close')).toEqual([])
  await vi.waitFor(() => {
    const saved = (calls('app/state/set') as { patch: { layouts?: Record<string, unknown> } }[])
      .filter(call => call.patch.layouts).at(-1)?.patch.layouts
    expect(JSON.stringify(saved?.[TREE])).toContain('draft-shell')
    expect(JSON.stringify(saved?.[TREE])).not.toContain('source-shell')
    expect(JSON.stringify(saved?.[TREE])).not.toContain('https://example.com/source-only')
    expect(JSON.stringify(saved?.[REPO.path])).toContain('source-shell')
    expect(JSON.stringify(saved?.[REPO.path])).not.toContain('draft-shell')
    expect(JSON.stringify(saved?.[REPO.path])).not.toContain('https://example.com/draft-only')
  })
})

describe('the Browser pane of a conversation started in its own worktree (#2328)', () => {
  it('comes back with the conversation after switching away and back', async () => {
    const A = sessionId('worktree-work'), B = sessionId('other-work')
    answers['workspace/open'] = (params: { path: string }) =>
      params.path === TREE ? TREE_WORKSPACE : params.path === OTHER.path ? OTHER : REPO
    answers['git/status'] = { branch: 'main', headSha: 'abc', files: [] }
    answers['worktree/create'] = { path: TREE, branch: 'harnessdesk/parser-fix', head: 'abc', isMain: false, managed: true }
    answers['session/create'] = conversation(String(A), TREE)
    answers['session/read'] = (params: { sessionId: string }) => conversation(params.sessionId, params.sessionId === String(A) ? TREE : OTHER.path)
    answers['session/resume'] = answers['session/read']
    store.newDraft()
    expect(await store.newSession({ isolated: true })).toBe(sessionKey(AGENT, A))
    store.openBrowser('http://localhost:5173/cart', { driven: true, profile: sessionBrowserProfile(AGENT, A) })
    const subject = `session:${sessionKey(AGENT, A)}`
    const opened = dockViews(store.getSnapshot().workbench.right).find(one => one.view.kind === 'browser')!
    expect(opened).toBeDefined()

    await store.openSession(B, { runtime: AGENT })
    await store.openSession(A, { runtime: AGENT })

    const back = dockViews(store.getSnapshot().workbench.right).filter(one => one.view.kind === 'browser')
    expect(back.map(one => one.id)).toEqual([opened.id])
    expect(JSON.stringify(back[0]!.view)).toContain('http://localhost:5173/cart')
    expect(store.getSnapshot().workbench.frameTools[subject]).toMatchObject({ tool: 'browser', open: true })
  })

  it('keeps the saved panes of a worktree that already has a layout, not the draft\'s', async () => {
    const A = sessionId('worktree-second')
    const saved = { kind: 'browser', tabs: [{ id: 'saved-tab', url: 'http://localhost:5173/saved' }], active: 'saved-tab', driven: 'saved-tab' }
    const draftPane = { kind: 'pane', id: 'saved-draft', view: { kind: 'conversation', session: null } }
    answers['app/state/get'] = { layouts: { [TREE]: { main: { root: draftPane, focused: 'saved-draft' },
      right: { views: [{ id: 'saved-browser', view: saved }], active: 'saved-browser' } } } }
    answers['workspace/recent'] = [REPO, OTHER, TREE_WORKSPACE]
    await store.loadWorkspaces()
    await store.loadPreferences()
    answers['workspace/open'] = (params: { path: string }) => params.path === TREE ? TREE_WORKSPACE : REPO
    answers['git/status'] = { branch: 'main', headSha: 'abc', files: [] }
    answers['worktree/create'] = { path: TREE, branch: 'harnessdesk/parser-fix', head: 'abc', isMain: false, managed: true }
    answers['session/create'] = conversation(String(A), TREE)
    answers['session/read'] = conversation(String(A), TREE)
    store.newDraft()
    store.openBrowser('http://localhost:5173/draft')
    expect(await store.newSession({ isolated: true })).toBe(sessionKey(AGENT, A))
    const urls = dockViews(store.getSnapshot().workbench.right).filter(one => one.view.kind === 'browser').map(one => JSON.stringify(one.view))
    expect(urls.some(one => one.includes('/saved'))).toBe(true)
    expect(urls.some(one => one.includes('/draft'))).toBe(false)
  })

  it('gives a folder with no saved layout the default one when no draft is being promoted', async () => {
    const A = sessionId('worktree-third'), B = sessionId('on-screen')
    answers['app/state/get'] = { layouts: { [REPO.path]: {} } }
    await store.loadPreferences()
    answers['workspace/open'] = (params: { path: string }) => params.path === TREE ? TREE_WORKSPACE : REPO
    answers['session/read'] = (params: { sessionId: string }) => conversation(params.sessionId, REPO.path)
    answers['session/resume'] = answers['session/read']
    await store.openSession(B, { runtime: AGENT })
    store.openBrowser('http://localhost:5173/onscreen')
    answers['session/create'] = conversation(String(A), TREE)
    expect(await store.newSession({ cwd: TREE })).toBe(sessionKey(AGENT, A))
    const urls = dockViews(store.getSnapshot().workbench.right).filter(one => one.view.kind === 'browser').map(one => JSON.stringify(one.view))
    expect(urls.some(one => one.includes('/onscreen'))).toBe(false)
  })
})

it('sends Test and the unresolved commit only when the first message goes', async () => {
  answers['session/create'] = conversation('tester', TREE)
  store.startDraftIn({ kind: 'test', root: REPO.path, commit: 'candidate' })
  expect(calls('session/create')).toEqual([])
  await store.send([{ type: 'text', text: 'Test the app' }])
  expect(calls('worktree/create')).toEqual([])
  expect(calls('session/create')[0]).toMatchObject({ mode: 'test', commit: 'candidate', options: { cwd: REPO.path } })
})

/** What a window saved for a folder: these browsers in its right panel, the first in front. */
const withBrowsers = (...views: readonly { id: string; profile: string; url: string }[]) => {
  const seed = emptyWorkbench()
  return { ...seed, right: { ...seed.right, root: { kind: 'stack' as const, id: 'fixture-right', active: views[0]!.id, views: views.map(({ id, profile, url }) =>
    ({ id, view: { kind: 'browser' as const, profile, tabs: [{ id: `${id}-tab`, url }], active: `${id}-tab`, driven: `${id}-tab` } })) } } }
}
const savedLayouts = () => (calls('app/state/set') as { patch: { layouts?: Record<string, unknown> } }[]).filter(call => call.patch.layouts).at(-1)?.patch.layouts

it('archiving a conversation closes the browser it worked in, in this folder and in what is saved for another', async () => {
  const [gone, stays] = ['gone', 'stays'].map(id => sessionBrowserProfile(AGENT, id)) as [string, string]
  answers['app/state/get'] = { layouts: {
    [REPO.path]: withBrowsers({ id: 'one', profile: gone, url: 'http://127.0.0.1:4100/' }, { id: 'two', profile: stays, url: 'http://127.0.0.1:4200/' }),
    [OTHER.path]: withBrowsers({ id: 'three', profile: gone, url: 'http://127.0.0.1:4300/' }, { id: 'four', profile: stays, url: 'http://127.0.0.1:4400/' }),
  } }
  answers['session/archive'] = null
  await store.loadPreferences()
  const open = () => dockViews(store.getSnapshot().workbench.right).map(one => one.id)
  expect(open()).toEqual(['one', 'two'])
  await store.archiveSession(sessionId('gone'), AGENT)
  expect(open()).toEqual(['two'])
  await vi.waitFor(() => expect(JSON.stringify(savedLayouts()?.[OTHER.path])).toContain(':4400'))
  expect(JSON.stringify(savedLayouts())).not.toContain(gone)
  await store.openWorkspace(OTHER.path)
  expect(open()).toEqual(['four'])
})

it('does not bring an archived conversation back when its removed project is opened again', async () => {
  answers['app/state/get'] = { layouts: {} }
  answers['session/archive'] = null
  answers['session/read'] = conversation('gone', REPO.path)
  await store.loadPreferences()
  await store.openSession(sessionId('gone'), { runtime: AGENT })
  const conversations = () => panes(store.getSnapshot().layout.root).flatMap(pane => pane.view.kind === 'conversation' ? [pane.view.session] : [])
  expect(conversations()).toEqual([sessionKey(AGENT, sessionId('gone'))])
  // Removed from the list while another folder is in front.
  await store.openWorkspace(OTHER.path)
  const row = { id: sessionId('gone'), runtime: AGENT, cwd: REPO.path } as never
  expect(await store.archiveSessions([row], () => true, { forgetting: true })).toBe(true)
  await store.forgetWorkspace(REPO.path)
  await store.openWorkspace(REPO.path)
  expect(conversations()).toEqual([null])
  expect(store.getSnapshot().workbench.navigation.current).toMatchObject({ kind: 'work', view: { kind: 'conversation', session: null } })
})

it('keeps a saved layout only for a folder that is still listed', async () => {
  const layout = withBrowsers({ id: 'one', profile: sessionBrowserProfile(AGENT, 'one'), url: 'http://127.0.0.1:4100/' })
  answers['app/state/get'] = { layouts: { [REPO.path]: layout, [OTHER.path]: layout, '/desk/worktrees/removed': layout } }
  answers['workspace/recent'] = [REPO, OTHER]
  await store.loadPreferences()
  expect(savedLayouts()).toBeUndefined()
  await store.loadWorkspaces()
  await vi.waitFor(() => expect(savedLayouts()).toBeDefined())
  expect(Object.keys(savedLayouts()!).sort()).toEqual([OTHER.path, REPO.path].sort())
})

it('closes the browser of a conversation that was archived where this window could not see it', async () => {
  const [gone, stays] = ['gone', 'stays'].map(id => sessionBrowserProfile(AGENT, id)) as [string, string]
  answers['app/state/get'] = { layouts: {
    [REPO.path]: withBrowsers({ id: 'one', profile: gone, url: 'http://127.0.0.1:4100/' }, { id: 'two', profile: stays, url: 'http://127.0.0.1:4200/' }),
    [OTHER.path]: withBrowsers({ id: 'three', profile: gone, url: 'http://127.0.0.1:4300/' }),
  } }
  answers['session/index'] = (params: { archived?: string; cursor?: string }) => params.archived !== 'only' ? { data: [], nextCursor: null }
    : params.cursor ? { data: [{ id: 'gone', runtime: AGENT, archived: true }], nextCursor: null } : { data: [{ id: 'older', runtime: AGENT, archived: true }], nextCursor: 'more' }
  await store.loadWorkspaces()
  await store.loadPreferences()
  await vi.waitFor(() => expect(dockViews(store.getSnapshot().workbench.right).map(one => one.id)).toEqual(['two']))
  await vi.waitFor(() => expect(savedLayouts()).toBeDefined())
  expect(JSON.stringify(savedLayouts())).not.toContain(gone)
  expect(JSON.stringify(savedLayouts())).toContain(stays)
})

it('closes the browser of a conversation archived on another device, also when the window comes back to that conversation', async () => {
  const layout = withBrowsers({ id: 'one', profile: sessionBrowserProfile(AGENT, 'gone'), url: 'http://127.0.0.1:4100/' })
  answers['app/state/get'] = { layouts: { [REPO.path]: { ...layout, main: { root: { kind: 'pane', id: 'main', view: { kind: 'conversation', session: sessionKey(AGENT, sessionId('gone')) } }, focused: 'main', expanded: null } } } }
  answers['session/index'] = (params: { archived?: string }) => ({ data: params.archived === 'only' ? [{ id: 'gone', runtime: AGENT, archived: true }] : [], nextCursor: null })
  answers['session/read'] = conversation('gone', REPO.path)
  await store.loadWorkspaces()
  await store.loadPreferences()
  await vi.waitFor(() => expect(dockViews(store.getSnapshot().workbench.right)).toEqual([]))
})

it('leaves a saved layout of an older version whole when a conversation is archived', async () => {
  const [gone, stays] = ['gone', 'stays'].map(id => sessionBrowserProfile(AGENT, id)) as [string, string]
  const docked = withBrowsers({ id: 'three', profile: gone, url: 'http://127.0.0.1:4300/' })
  // Browsers stood in the middle once; one is moved to its panel when the folder is opened.
  const older = { ...docked, main: { root: { kind: 'pane', id: 'main', view: { kind: 'browser', profile: stays, tabs: [{ id: 't', url: 'http://127.0.0.1:4400/' }], active: 't', driven: 't' } }, focused: 'main', expanded: null } }
  answers['app/state/get'] = { layouts: { [OTHER.path]: older } }
  await store.loadWorkspaces()
  await store.loadPreferences()
  await store.archiveSession(sessionId('gone'), AGENT)
  await store.openWorkspace(OTHER.path)
  expect(JSON.stringify(store.getSnapshot().workbench)).toContain(':4400')
})

it('forgets the layout of the only project when that project was removed', async () => {
  answers['app/state/get'] = { layouts: { '/gone': withBrowsers({ id: 'one', profile: sessionBrowserProfile(AGENT, 'one'), url: 'http://127.0.0.1:4100/' }) } }
  answers['workspace/recent'] = []
  const next = new AppStore('ws://localhost:0/')
  vi.spyOn(next.transport, 'request').mockImplementation(store.transport.request)
  await next.loadPreferences()
  expect(savedLayouts()).toBeUndefined()
  await next.loadWorkspaces()
  await vi.waitFor(() => expect(savedLayouts()).toEqual({}))
})

describe('the checkouts of a folder, as a card asks for them', () => {
  it('answers with the folders the host lists now, and with null when the question fails', async () => {
    answers['worktree/list'] = [LISTED.main, LISTED.tree]
    expect(await store.checkoutsOf(TREE)).toEqual([REPO.path, TREE])
    expect(calls('worktree/list').at(-1)).toEqual({ root: TREE })
    refused['worktree/list'] = 'no'
    expect(await store.checkoutsOf(TREE)).toBeNull()
  })
})
