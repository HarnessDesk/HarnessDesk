import { beforeEach, describe, expect, it, vi } from 'vitest'
import { runtimeId, sessionKey } from '@harnessdesk/protocol'
import { newSessionDraftKey } from './drafts'
import { AppStore } from './store'

/**
 * A worktree made for a draft stays with that draft: with the words in its
 * box, not with the page that happened to be showing them.
 */

const WORDS = [{ type: 'text', text: 'Fix the parser' }] as const
const settle = async (): Promise<void> => { for (let turn = 0; turn < 12; turn++) await new Promise((done) => setTimeout(done, 0)) }

interface Tree { path: string; branch: string; head: string; isMain: false }

const desk = async (kept: Record<string, unknown> = {}) => {
  const store = new AppStore('ws://localhost:0/'), runtime = runtimeId('alpha')
  const trees: Tree[] = [], preferences: Record<string, unknown> = { ...kept }
  /** What the desk says of a draft's worktree. */
  const answers = { takeable: true, kept: null as string | null, failing: false, windowsGone: false, takenName: null as string | null }
  let chats = 0
  /** Questions the desk does not answer until the test lets it. */
  const hold = new Set<string>()
  const held: { method: string; answer(): void; refuse(message: string): void }[] = []
  const answer = async (method: string, params: any): Promise<unknown> => {
    if (method === 'workspace/open') return { path: params.path, name: 'project', lastOpenedAt: 1,
      git: { branch: 'main', sha: 'a'.repeat(40) }, repo: { root: params.path, worktree: false } }
    if (method === 'workspace/recent') return []
    if (method === 'runtime/sessionDefaults' || method === 'worktree/list') return []
    if (method === 'app/state/get') return preferences
    if (method === 'app/state/set') return Object.assign(preferences, params.patch), null
    if (method === 'worktree/create') {
      const tree: Tree = { path: `/trees/${trees.length + 1}`, branch: `harnessdesk/${params.name}`, head: 'b'.repeat(40), isMain: false }
      trees.push(tree)
      return tree
    }
    if (method === 'worktree/draftState') {
      if (answers.failing) throw new Error('Git was busy.')
      return { takeable: answers.takeable, stateId: 'as-set-up' }
    }
    if (method === 'worktree/draftDrop') return { kept: answers.kept }
    if (method === 'terminal/open') return { terminalId: `setup-${trees.length}`, runtime }
    if (method === 'session/create') return { runtime, id: `chat-${++chats}`, cwd: params.options.cwd, status: { type: 'idle' }, turns: [], createdAt: 0, updatedAt: 0 }
    if (method === 'turn/queue') return { queuedId: null, sent: true }
    if (method === 'app/window') return { gone: answers.windowsGone ? params.ask ?? [] : [], ...(params.window === answers.takenName ? { taken: true } : {}) }
    if (method === 'session/startRecovery/takeBack') return { chatGone: true, kept: null }
    return null
  }
  const request = vi.spyOn(store.transport, 'request').mockImplementation(((method: string, params: any) => {
    if (!hold.has(method)) return answer(method, params)
    return new Promise((resolve, reject) => held.push({ method,
      answer: () => resolve(answer(method, params)), refuse: (message) => reject(new Error(message)) }))
  }) as never)
  /** Answers what is held of one method, and holds it no longer. */
  const letGo = async (method: string): Promise<void> => {
    hold.delete(method)
    for (const one of held.filter((entry) => entry.method === method)) { held.splice(held.indexOf(one), 1); one.answer() }
    await settle()
  }
  await store.selectRuntime(runtime); await store.openWorkspace('/project'); store.setWindowSize(1280, 800)
  store.newDraft()
  const asked = (method: string) => request.mock.calls.filter(([one]) => one === method).map(([, params]) => params as any)
  const type = (text: string) => store.drafts.setLive(newSessionDraftKey(store.getSnapshot()), { text, attachments: [] })
  const send = async () => { const sent = await store.queue(WORDS); await settle(); return sent }
  const startedIn = () => asked('session/create').map((params) => params.options.cwd)
  const said = () => store.getSnapshot().notices.map((one) => one.message)
  return { store, runtime, answers, preferences, asked, type, send, startedIn, said, hold, held, letGo }
}

/** Another chat is read, and then New session is pressed again. */
const lookElsewhere = async (store: AppStore): Promise<void> => {
  const runtime = store.getSnapshot().activeRuntime!
  const key = sessionKey(runtime, 'elsewhere' as never)
  const sessions = new Map(store.getSnapshot().sessions)
  sessions.set(key, { runtime, id: 'elsewhere', cwd: '/project', status: { type: 'idle' }, turns: [], createdAt: 0, updatedAt: 0 } as never)
  await store.openSession('elsewhere' as never, { runtime })
  await settle()
  store.newDraft()
  await settle()
}

beforeEach(() => { sessionStorage.clear() })

describe('a worktree made for a draft', () => {
  const ready = async (kept?: Record<string, unknown>) => {
    const world = await desk(kept)
    world.type('Fix the parser')
    expect(await world.store.runWorktreeSetup('pnpm install')).toBe(true)
    await settle()
    return world
  }

  it('is the one the draft starts in when it is sent after New session was opened again', async () => {
    const { store, asked, send, startedIn } = await ready()
    await lookElsewhere(store)
    expect(store.getSnapshot().draftPlace).toMatchObject({ kind: 'existing', path: '/trees/1' })
    expect(await send()).toBe(true)
    expect(asked('worktree/create')).toHaveLength(1)
    expect(startedIn()).toEqual(['/trees/1'])
    expect(asked('worktree/draftDrop')).toEqual([])
  })

  it('is still the draft’s after the window was opened again', async () => {
    const first = await ready()
    const { store, asked, send, startedIn } = await desk(first.preferences)
    await store.loadPreferences()
    await settle()
    expect(store.getSnapshot().draftPlace).toMatchObject({ kind: 'existing', path: '/trees/1' })
    expect(await send()).toBe(true)
    expect(asked('worktree/create')).toEqual([])
    expect(startedIn()).toEqual(['/trees/1'])
    expect(store.getSnapshot().draftsStarting.size).toBe(0)
  })

  it('is not taken when somebody changed it: a new one is made, and the person is told the old one stays', async () => {
    const { store, answers, asked, send, startedIn, said } = await ready()
    answers.takeable = false
    answers.kept = 'The worktree made for your draft was kept at /trees/1, because it holds notes.txt.'
    await lookElsewhere(store)
    expect(await send()).toBe(true)
    expect(startedIn()).toEqual(['/trees/2'])
    expect(asked('worktree/draftDrop')).toEqual([expect.objectContaining({ path: '/trees/1', root: '/project' })])
    expect(said()).toContain(answers.kept)
  })

  it('is not taken by another agent', async () => {
    const { store, asked, send, startedIn } = await ready()
    await lookElsewhere(store)
    await store.selectRuntime(runtimeId('beta'))
    await settle()
    expect(store.getSnapshot().draftPlace).toMatchObject({ kind: 'worktree', root: '/project' })
    expect(await send()).toBe(true)
    expect(startedIn()).toEqual(['/trees/2'])
    expect(asked('worktree/draftDrop')).toEqual([expect.objectContaining({ path: '/trees/1' })])
  })

  it('goes when the draft is sent from another starting branch', async () => {
    const { store, asked, send, startedIn } = await ready()
    store.startDraftIn({ kind: 'worktree', root: '/project', name: 'other', base: 'release' })
    await lookElsewhere(store)
    expect(await send()).toBe(true)
    expect(startedIn()).toEqual(['/trees/2'])
    expect(asked('worktree/draftDrop')).toEqual([expect.objectContaining({ path: '/trees/1' })])
  })

  it('goes when the draft is sent in the folder itself', async () => {
    const { store, asked, send, startedIn } = await ready()
    store.startDraftIn(null)
    expect(await send()).toBe(true)
    expect(startedIn()).toEqual(['/project'])
    expect(asked('worktree/draftDrop')).toEqual([expect.objectContaining({ path: '/trees/1' })])
  })

  it('goes when the draft is sent in another project', async () => {
    const { store, asked, send, startedIn } = await ready()
    await store.openWorkspace('/other', { preserveDraft: true })
    await settle()
    expect(await send()).toBe(true)
    expect(startedIn()).toEqual(['/trees/2'])
    expect(asked('worktree/draftDrop')).toEqual([expect.objectContaining({ path: '/trees/1' })])
  })

  it('goes when the draft is thrown away', async () => {
    const { store, asked, type } = await ready()
    type('')
    await lookElsewhere(store)
    expect(asked('worktree/draftDrop')).toEqual([expect.objectContaining({ path: '/trees/1' })])
    expect(store.getSnapshot().draftPlace).toBeNull()
  })

  it('is left alone when the desk cannot say whether it was changed, and a new one is made', async () => {
    const { store, answers, asked, send, startedIn } = await ready()
    answers.failing = true
    await lookElsewhere(store)
    expect(await send()).toBe(true)
    expect(startedIn()).toEqual(['/trees/2'])
    expect(asked('worktree/draftDrop')).toEqual([expect.objectContaining({ path: '/trees/1' })])
  })

  it('is not thrown away after a restart for words the window has not been given back yet', async () => {
    const first = await ready()
    sessionStorage.clear()
    const { store, answers, asked } = await desk(first.preferences)
    answers.windowsGone = true
    await store.loadPreferences()
    await lookElsewhere(store)
    expect(asked('worktree/draftDrop')).toEqual([])
  })

  it('stays while an empty draft that never had words is looked away from', async () => {
    const world = await desk()
    expect(await world.store.runWorktreeSetup('pnpm install')).toBe(true)
    await settle()
    await lookElsewhere(world.store)
    expect(world.asked('worktree/draftDrop')).toEqual([])
    expect(world.store.getSnapshot().draftPlace).toMatchObject({ kind: 'existing', path: '/trees/1' })
  })

  describe('from the press of Send', () => {
    const second = async (world: Awaited<ReturnType<typeof desk>>) => {
      world.store.newDraft()
      await settle()
      const shown = world.store.getSnapshot().draftPlace
      world.type('Fix the lexer')
      const sent = world.store.queue([{ type: 'text', text: 'Fix the lexer' }])
      await settle()
      return { shown, sent }
    }

    it('is that start’s alone: a second draft sent while the agent starts has its own', async () => {
      const world = await ready()
      world.hold.add('session/create')
      const first = world.store.queue(WORDS)
      await settle()
      const { shown, sent } = await second(world)
      expect(shown).toBeNull()
      await world.letGo('session/create')
      expect(await first).toBe(true)
      expect(await sent).toBe(true)
      expect(world.startedIn()).toEqual(['/trees/1', '/trees/2'])
      expect(world.asked('worktree/draftDrop')).toEqual([])
    })

    it('is that start’s alone for a plain new worktree too, without Run setup', async () => {
      const world = await desk()
      world.type('Fix the parser')
      world.hold.add('session/create')
      const first = world.store.queue(WORDS)
      await settle()
      const { sent } = await second(world)
      await world.letGo('session/create')
      expect(await first).toBe(true)
      expect(await sent).toBe(true)
      expect(world.startedIn()).toEqual(['/trees/1', '/trees/2'])
      expect(world.asked('worktree/draftDrop')).toEqual([])
    })

    it('leaves the worktree a second draft set up meanwhile when the first chat starts', async () => {
      const world = await ready()
      world.hold.add('session/create')
      const first = world.store.queue(WORDS)
      await settle()
      world.store.newDraft()
      world.type('Fix the lexer')
      expect(await world.store.runWorktreeSetup('pnpm install')).toBe(true)
      await world.letGo('session/create')
      expect(await first).toBe(true)
      expect(world.asked('worktree/draftDrop')).toEqual([])
      expect(await world.send()).toBe(true)
      expect(world.startedIn()).toEqual(['/trees/1', '/trees/2'])
    })

    it('goes back to the draft when the agent does not start', async () => {
      const world = await ready()
      world.hold.add('session/create')
      const first = world.store.queue(WORDS)
      await settle()
      world.hold.delete('session/create')
      world.held.splice(0).forEach((one) => one.refuse('The agent is not signed in.'))
      expect(await first).toBe(false)
      await settle()
      expect(await world.send()).toBe(true)
      expect(world.asked('worktree/create')).toHaveLength(1)
      expect(world.startedIn().at(-1)).toBe('/trees/1')
    })

    it('is taken again after Stop, once the stopped start’s chat is gone', async () => {
      const world = await ready()
      world.hold.add('session/create')
      world.hold.add('session/startRecovery/takeBack')
      const first = world.store.queue(WORDS)
      await settle()
      world.store.stopStart([...world.store.getSnapshot().draftsStarting.keys()][0]!)
      expect(await first).toBe(false)
      await world.letGo('session/create')
      const again = world.store.queue(WORDS)
      await settle()
      // Only the first Send has asked: the second waits for the stopped one's chat to go.
      expect(world.asked('worktree/draftState')).toHaveLength(1)
      await world.letGo('session/startRecovery/takeBack')
      expect(await again).toBe(true)
      expect(world.asked('worktree/create')).toHaveLength(1)
      expect(world.startedIn().at(-1)).toBe('/trees/1')
    })
  })

  it('is asked about with the setup command, the one thing that may still be at work there', async () => {
    const { store, asked, send } = await ready()
    await lookElsewhere(store)
    expect(await send()).toBe(true)
    expect(asked('worktree/draftState').at(-1)).toMatchObject({ path: '/trees/1', setup: 'pnpm install' })
  })

  describe('and another window', () => {
    /** The same desk, seen from a window that did not make the worktree. */
    const other = async (gone = false) => {
      const first = await ready()
      sessionStorage.clear()
      const world = await desk(first.preferences)
      world.answers.windowsGone = gone
      await world.store.loadPreferences()
      await settle()
      return { first, ...world }
    }

    it('is left alone while its window is there: not shown, not taken, not removed', async () => {
      const world = await other()
      expect(world.store.getSnapshot().draftPlace).toBeNull()
      world.type('Words of my own')
      await lookElsewhere(world.store)
      world.type('')
      await lookElsewhere(world.store)
      world.store.startDraftIn(null)
      expect(await world.send()).toBe(true)
      expect(world.asked('worktree/draftState')).toEqual([])
      expect(world.asked('worktree/draftDrop')).toEqual([])
    })

    it('does not write over what the first one kept for the same project', async () => {
      const world = await other()
      expect(await world.store.runWorktreeSetup('pnpm install')).toBe(true)
      await settle()
      expect(Object.keys(world.preferences['draftWorktrees'] as object)).toHaveLength(2)
    })

    it('holds up no Send while the desk has not said whether that window is gone: a new one is made', async () => {
      const first = await ready()
      sessionStorage.clear()
      const world = await desk(first.preferences)
      world.type('Fix the parser')
      world.hold.add('app/window')
      await world.store.loadPreferences()
      await settle()
      expect(await world.send()).toBe(true)
      expect(world.asked('worktree/create')).toHaveLength(1)
      expect(world.asked('worktree/draftDrop')).toEqual([])
    })

    it('asks again when a draft comes back, and takes what the record says by then', async () => {
      const world = await other()
      expect(world.store.getSnapshot().draftPlace).toBeNull()
      // The other window made another one before it went.
      const kept = world.preferences['draftWorktrees'] as Record<string, Record<string, unknown>>
      for (const tree of Object.values(kept)) tree['path'] = '/trees/later'
      world.answers.windowsGone = true
      await lookElsewhere(world.store)
      expect(world.store.getSnapshot().draftPlace).toMatchObject({ kind: 'existing', path: '/trees/later' })
      expect(await world.send()).toBe(true)
      expect(world.startedIn()).toEqual(['/trees/later'])
    })

    it('is not a duplicated tab’s: the copy takes a name of its own and leaves the first its worktree', async () => {
      const first = await ready()
      const name = sessionStorage.getItem('harnessdesk:window')!
      // A duplicated tab starts with a copy of this one's storage, its name included.
      const copy = await desk(first.preferences)
      copy.answers.takenName = name
      await copy.store.loadPreferences()
      await settle()
      expect(sessionStorage.getItem('harnessdesk:window')).not.toBe(name)
      expect(copy.store.getSnapshot().draftPlace).toBeNull()
      expect(await copy.send()).toBe(true)
      expect(copy.asked('worktree/create')).toHaveLength(1)
      expect(copy.asked('worktree/draftState')).toEqual([])
      expect(copy.asked('worktree/draftDrop')).toEqual([])
      // Each page says which it is, so a link that comes back is not taken for a copy.
      expect(copy.asked('app/window').at(-1).page).not.toBe(first.asked('app/window')[0]?.page)
    })

    it('takes it up once its window is gone for good', async () => {
      const world = await other(true)
      expect(world.store.getSnapshot().draftPlace).toMatchObject({ kind: 'existing', path: '/trees/1' })
      expect(await world.send()).toBe(true)
      expect(world.asked('worktree/create')).toEqual([])
      expect(world.startedIn()).toEqual(['/trees/1'])
    })
  })
})
