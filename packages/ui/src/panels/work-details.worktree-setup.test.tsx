/**
 * Run setup and a first message ask for the same worktree, so the card cannot
 * be pressed while a chat is starting: from Send until the chat has begun, or
 * the start has failed or was stopped.
 */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { runtimeId } from '@harnessdesk/protocol'
import { StoreProvider } from '../state/context'
import { AppStore } from '../state/store'
import { ConversationDetails } from './work-details'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const roots: ReturnType<typeof createRoot>[] = []
afterEach(() => { for (const root of roots.splice(0)) act(() => root.unmount()); document.body.replaceChildren(); vi.restoreAllMocks() })

// The store tells the screen once a frame, so an answer is on it only after one.
const settle = async (): Promise<void> => act(async () => {
  for (let turn = 0; turn < 12; turn++) await new Promise((done) => setTimeout(done, 0))
  await new Promise((done) => requestAnimationFrame(done))
  await new Promise((done) => setTimeout(done, 0))
})
const WORDS = [{ type: 'text', text: 'Fix the parser' }] as const

/** A draft with its setup card on screen, on a desk that holds the questions named in `holding`. */
const drafting = async (draft: 'armed' | 'automatic' = 'armed') => {
  const store = new AppStore('ws://localhost:0/'), runtime = runtimeId('alpha')
  const holding = new Set<string>()
  const held: { method: string; answer(): void; refuse(message: string): void }[] = []
  const trees: string[] = []
  const request = vi.spyOn(store.transport, 'request').mockImplementation(((method: string, params: { name?: string; path?: string; worktree?: string; options?: { cwd?: string } }) => {
    const answer = (): unknown => {
      const automatic = draft === 'automatic' && params.path === '/project'
      if (method === 'workspace/open') return { path: params.path, name: 'project', lastOpenedAt: 1,
        ...(automatic ? { git: { branch: 'main', sha: 'a'.repeat(40) }, repo: { root: '/project', worktree: false } } : { git: null }) }
      if (method === 'workspace/commands/read') return { run: null, setup: 'pnpm install' }
      if (method === 'runtime/sessionDefaults' || method === 'workspace/recent') return []
      if (method === 'worktree/list') return [{ path: '/project', branch: 'main', isMain: true }, ...trees.map((path) => ({ path, branch: path.slice(1), isMain: false }))]
      // A stopped start takes its worktree back.
      if (method === 'session/startRecovery/takeBack') { if (params.worktree) trees.splice(trees.indexOf(params.worktree), 1); return { chatGone: true, kept: null } }
      // As the host does it: a name already taken gets a number after it.
      if (method === 'worktree/create') { const path = `/trees/${params.name}${trees.includes(`/trees/${params.name}`) ? '-2' : ''}`; trees.push(path); return { path, branch: `harnessdesk/${params.name}`, isMain: false } }
      if (method === 'terminal/open') return { terminalId: `pty-${trees.length}`, runtime }
      if (method === 'session/create') return { runtime, id: 'chat-1', cwd: params.options?.cwd, status: { type: 'idle' }, turns: [], createdAt: 0, updatedAt: 0 }
      if (method === 'turn/queue') return { queuedId: null, sent: true }
      return null
    }
    if (!holding.has(method)) return Promise.resolve().then(answer)
    return new Promise((resolve, reject) => held.push({ method, answer: () => resolve(answer()), refuse: (message) => reject(new Error(message)) }))
  }) as never)
  await store.selectRuntime(runtime); await store.openWorkspace('/project'); store.setWindowSize(1280, 800)
  if (draft === 'armed') await store.armWorktree('/project', 'feature')
  else store.newDraft()
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container); roots.push(root)
  await act(async () => root.render(<StoreProvider store={store}><ConversationDetails session={null} /></StoreProvider>))
  await settle()
  const button = () => [...container.querySelectorAll('button')].find((one) => one.textContent === 'Run setup' || one.textContent === 'Starting…')!
  const press = async () => { await act(async () => button().click()); await settle() }
  const reply = async (method: string, refusal?: string) => {
    const one = held.splice(held.findIndex((entry) => entry.method === method), 1)[0]!
    await act(async () => { if (refusal) one.refuse(refusal); else one.answer() })
    await settle()
  }
  const asked = (method: string) => request.mock.calls.filter(([one]) => one === method).map(([, params]) => params as Record<string, unknown>)
  const send = async () => {
    let sent!: Promise<boolean>
    await act(async () => { sent = store.queue(WORDS) })
    await settle()
    return { sent, stop: async () => { await act(async () => store.stopStart([...store.getSnapshot().draftsStarting.keys()][0]!)); await settle() } }
  }
  return { store, holding, held, asked, button, press, reply, send, card: () => container.textContent }
}

it('cannot be pressed from Send until the chat has begun, and says nothing new meanwhile', async () => {
  for (const draft of ['armed', 'automatic'] as const) {
    const page = await drafting(draft)
    expect(page.button().disabled, draft).toBe(false)
    page.holding.add('session/startRecovery/begin').add('worktree/create').add('session/create')
    const { sent } = await page.send()
    for (const stage of ['session/startRecovery/begin', 'worktree/create', 'session/create']) {
      expect(page.button().disabled, `${draft}: waiting on ${stage}`).toBe(true)
      expect(page.button().textContent).toBe('Run setup')
      await page.press()
      // The store refuses it as well: nothing else may ask for a second worktree while this one is coming.
      expect(await page.store.runWorktreeSetup('pnpm install')).toBe(false)
      expect(page.asked('terminal/open'), `${draft}: ${stage}`).toEqual([])
      await page.reply(stage)
    }
    expect(await sent, draft).toBe(true)
    expect(page.asked('worktree/create'), draft).toHaveLength(1)
    expect(page.store.getSnapshot().draftsStarting.size).toBe(0)
    act(() => roots.pop()!.unmount()); document.body.replaceChildren()
  }
})

it('can be pressed again once the worktree could not be made, and runs in the place the draft points at', async () => {
  const page = await drafting()
  page.holding.add('worktree/create')
  const { sent } = await page.send()
  await page.reply('worktree/create', 'No space left on the disk.')
  expect(await sent).toBe(false)
  expect(page.button().disabled).toBe(false)
  page.holding.clear()
  await page.press()
  expect(page.asked('terminal/open')).toEqual([expect.objectContaining({ cwd: '/trees/feature', command: 'pnpm install' })])
  expect(page.store.getSnapshot().draftPlace).toMatchObject({ kind: 'existing', path: '/trees/feature' })
})

it('can be pressed again once the chat could not be made, and runs in the worktree the draft now points at', async () => {
  const page = await drafting()
  page.holding.add('session/create')
  const { sent } = await page.send()
  await page.reply('session/create', 'The agent would not start.')
  expect(await sent).toBe(false)
  expect(page.button().disabled).toBe(false)
  await page.press()
  expect(page.asked('worktree/create')).toHaveLength(1)
  expect(page.asked('terminal/open')).toEqual([expect.objectContaining({ cwd: '/trees/feature' })])
})

it('can be pressed again after Stop, and runs in the place the draft then points at', async () => {
  for (const [draft, stage] of [['armed', 'worktree/create'], ['armed', 'session/create'], ['automatic', 'worktree/create']] as const) {
    const page = await drafting(draft)
    page.holding.add(stage)
    const { sent, stop } = await page.send()
    await stop()
    expect(await sent, `${draft} ${stage}`).toBe(false)
    expect(page.button().disabled, `${draft} ${stage}`).toBe(false)
    page.holding.clear()
    await page.reply(stage)
    await page.press()
    const place = page.store.getSnapshot().draftPlace
    expect(place?.kind, `${draft} ${stage}`).toBe('existing')
    expect(page.asked('terminal/open'), `${draft} ${stage}`).toEqual([expect.objectContaining({ cwd: (place as { path: string }).path })])
    act(() => roots.pop()!.unmount()); document.body.replaceChildren()
  }
})
