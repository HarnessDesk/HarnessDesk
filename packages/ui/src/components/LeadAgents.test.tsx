import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { createLeadFixtureStore } from '../preview/frames-lead'
import { leadContract } from '../preview/lead-fixture'
import { leadAgentView, type LeadAgentScene } from '../preview/lead-agent-fixture'
import { DestinationPageScope } from '../panels/destination-page'
import { ShellProvider } from '../panels/views'
import { StoreProvider } from '../state/context'
import { LeadPage } from './LeadPage'
import { LeadSettingsSection } from './LeadSettings'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const clean: (() => void)[] = []
afterEach(() => { clean.splice(0).forEach(fn => fn()) })
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
const mount = async (scene: LeadAgentScene | 'key-locked' | 'settings-key-locked', answer?: (method: string, params: any) => unknown) => {
  const store = createLeadFixtureStore(scene), box = document.createElement('div'); document.body.append(box)
  const calls: { method: string; params: any }[] = [], request = store.transport.request.bind(store.transport), signIn = vi.fn()
  store.transport.request = (async (method: string, params: unknown) => { calls.push({ method, params }); return answer?.(method, params) ?? request(method as never, params as never) }) as typeof store.transport.request
  const root = createRoot(box)
  await act(async () => root.render(<StoreProvider store={store}><ShellProvider actions={{ chooseProject: () => {}, signIn, openUsage: () => {}, openRuntimes: () => {}, openAgents: () => {}, reviewImports: () => {} }}>
    <DestinationPageScope owner="lead" active>{scene.startsWith('settings-') ? <LeadSettingsSection /> : <LeadPage focus={null} />}</DestinationPageScope></ShellProvider></StoreProvider>))
  await settle()
  clean.push(() => { act(() => root.unmount()); box.remove() })
  const sent = (method: string) => calls.filter(call => call.method === method).map(call => call.params)
  return { box, store, sent, signIn }
}
const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(node => (node.getAttribute('aria-label') ?? node.textContent) === name)
const press = async (name: string) => { await act(async () => button(name)!.click()); await settle() }
const row = (box: Element, id: string) => box.querySelector(`[data-proof-line="${id}"]`)!

it('opens with no key asked for: what it is, what to do, and which agent runs it beside Send', async () => {
  const { box } = await mount('agent-home')
  const greeting = box.querySelector('[data-slot="lead-greeting"]')!
  expect(greeting.textContent).toContain("Hi, I'm Dex")
  expect(greeting.textContent).toContain('Tell me what you want done.')
  expect(greeting.querySelector('button')).toBeNull()
  expect(box.querySelector('input[type="password"]')).toBeNull()
  expect(box.querySelector('[data-composer-track="agent"]')!.textContent).toBe('AlphaLarge')
})

it('with every agent signed out it offers the sign-ins, a key last, and no agent to pick', async () => {
  const { box, signIn } = await mount('agent-needed')
  const greeting = box.querySelector('[data-slot="lead-greeting"]')!
  expect(greeting.textContent).toContain('Dex needs an agent')
  expect([...greeting.querySelectorAll('button')].map(node => node.textContent)).toEqual(['Sign in to Alpha', 'Sign in to Beta', 'Use an API key…'])
  expect(box.querySelector('[data-composer-track="agent"]')).toBeNull()
  await press('Sign in to Alpha')
  expect(signIn).toHaveBeenCalledWith('alpha')
})

it('choosing another agent is one press; one that cannot be kept to managing says why it cannot be chosen', async () => {
  const { box, sent } = await mount('agent-home')
  await act(async () => box.querySelector<HTMLButtonElement>('[data-composer-track="agent"] button')!.click()); await settle()
  const item = (name: string) => [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find(node => node.textContent?.startsWith(name))!
  expect(item('Gamma').getAttribute('aria-disabled') ?? String((item('Gamma') as HTMLButtonElement).disabled)).toBe('true')
  expect(document.body.textContent).toContain("Can't be kept from reading your files")
  await act(async () => item('Beta').click()); await settle()
  expect(sent('lead/agent/choose')).toEqual([{ use: { kind: 'agent', agent: 'beta' } }])
  expect(box.querySelector('[data-composer-track="agent"]')!.textContent).toContain('Beta')
})

it('asks about working alone once, under the jobs it handed out; either answer is kept and the question goes', async () => {
  for (const [answer, on] of [['Allow Alpha', true], ['Only when I write', false]] as const) {
    const { box, sent } = await mount('agent-first-wake')
    expect([...box.querySelectorAll('[data-lead-job]')].map(node => node.getAttribute('data-lead-job'))).toEqual(['work-1', 'work-2'])
    expect(box.querySelector('[data-lead-away-question]')!.textContent).toContain("Let Alpha work when you're away?")
    await press(answer)
    expect(sent('lead/agent/away')).toEqual([{ agent: 'alpha', on }])
    expect(box.querySelector('[data-lead-away-question]')).toBeNull()
    clean.splice(0).forEach(fn => fn())
  }
})

it('asks about working alone only once the reply has ended, and a press meant for what stood there is no answer', async () => {
  const { box, store, sent } = await mount('agent-first-wake'), question = () => box.querySelector('[data-lead-away-question]')
  const read = await store.transport.request('lead/thread/read', {}), thread = read.thread!
  const going = async (inFlight: boolean, id = 'asked-again') => {
    const revision = store.lead.state.revision + 1
    const messages = [...thread.messages, { version: 1, id, revision, role: 'user', text: 'And the coupons.' }, ...inFlight ? [] : [{ version: 1, id: `${id}-reply`, revision: revision + 1, role: 'assistant', text: 'Both are under way.' }]]
    await act(async () => { store.lead.changed({ method: 'lead/changed', params: { ...read, revision: revision + 1, requestInFlight: inFlight, thread: { ...thread, messages } } } as never) }); await settle()
  }
  const point = async (name: string) => { await act(async () => { button(name)!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })) }); await settle() }
  await point('Allow Alpha')
  expect(sent('lead/agent/away'), 'pressed as it came up').toEqual([])
  // Once here it stays, also while the next reply is being written.
  await going(true)
  expect(button('Stop')).toBeDefined()
  expect(question()).not.toBeNull()
  // The card has been painted; then a second passes on the clock that presses are told on.
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 60)) })
  const later1 = vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 1000)
  try { await point('Only when I write') } finally { later1.mockRestore() }
  expect(sent('lead/agent/away')).toEqual([{ agent: 'alpha', on: false }])
  clean.splice(0).forEach(fn => fn())

  let busy = true, jobs: unknown
  const later = await mount('agent-first-wake', method => method === 'lead/work/list' ? jobs : method === 'lead/thread/read' && busy
    ? { ...read, requestInFlight: true, thread: { ...thread, messages: [...thread.messages, { version: 1, id: 'asked', revision: read.revision, role: 'user', text: 'And the coupons.' }] } } : undefined)
  expect(later.box.querySelector('[data-slot="lead-working"]')).not.toBeNull()
  expect(later.box.querySelector('[data-lead-away-question]'), 'not under a reply being written').toBeNull()
  busy = false
  await act(async () => { later.store.lead.changed({ method: 'lead/changed', params: { ...read, revision: later.store.lead.state.revision + 1, requestInFlight: false } } as never) }); await settle()
  const asked = () => later.box.querySelector('[data-lead-away-question]')
  expect(asked()).not.toBeNull()

  // The work ends, and a new job starts under the next reply: it waits again.
  const work = later.store.lead.state.work!
  const board = async (items: typeof work.items, inFlight: boolean) => {
    await act(async () => {
      later.store.lead.changed({ method: 'lead/changed', params: { ...read, revision: later.store.lead.state.revision + 1, requestInFlight: inFlight } } as never)
      later.store.lead.changed({ method: 'lead/work/changed', params: jobs = { ...work, items } } as never)
    }); await settle()
  }
  await board([], false)
  expect(asked()).toBeNull()
  await board(work.items, true)
  expect(asked(), 'not under the next reply either').toBeNull()
  await board(work.items, false)
  expect(asked()).not.toBeNull()
})

it('says when it is back and offers another agent; taking the offer goes on with what was open', async () => {
  const { box, sent } = await mount('agent-out')
  const notices = box.querySelector('[data-slot="composer-notices"]')!
  expect(notices.textContent).toMatch(/Dex is back at .+ Buttons still work\./)
  expect(notices.querySelectorAll('[data-notice-kind]').length, 'one notice, not two').toBe(1)
  // Everything the person decides is the desk's own work: it does not wait for the agent.
  expect(button('Check it: An expired coupon says why')!.disabled).toBe(false)
  await press('Use Beta')
  expect(sent('lead/agent/choose')).toEqual([{ next: { kind: 'agent', agent: 'beta' } }])
  expect(sent('lead/resume')).toHaveLength(1)
})

it('says in the conversation who stands in and until when', async () => {
  const { box } = await mount('agent-stand-in')
  expect(box.querySelector('[data-lead-stand-in]')!.textContent).toMatch(/^Dex now runs on Beta until /)
  expect(box.querySelector('[data-composer-track="agent"]')!.textContent).toBe('BetaSmall')
})

it('reads finished work back line by line: how many are shown, and what to do about each that is not', async () => {
  const { box, sent } = await mount('work-proof')
  const card = box.querySelector('[data-lead-proof="work-1"]')!
  expect(card.textContent).toMatch(/^Add coupons to checkout2 of 5 shown/)
  expect([...card.querySelectorAll('[data-proof-line]')].map(node => node.getAttribute('data-proof'))).toEqual(['shown', 'shown', 'missing', 'opinion', 'missing'])
  expect(row(box, 'line-1').querySelector('button'), 'what is shown asks for nothing').toBeNull()
  // What only a person can see offers no machine check.
  expect([...row(box, 'line-5').querySelectorAll('button')].map(node => node.textContent)).toEqual(['I checked it', 'Not needed'])
  await press('Check it: An expired coupon says why')
  expect(sent('lead/work/check')).toEqual([{ id: 'work-1', line: 'line-3', asked: true }])
  expect(row(box, 'line-3').getAttribute('data-proof')).toBe('shown')
  await press('I checked it: The coupon field looks right on a phone')
  expect(sent('lead/work/judge'), 'with the files the page showed').toEqual([{ id: 'work-1', line: 'line-5', say: 'checked', version: 'a1b2c3d4e5f6' }])
  expect(row(box, 'line-5').textContent).toContain('You checked it')
})

it('a command this computer has not run is shown first, and nothing runs until the person says so', async () => {
  const unseen = { check: { name: 'coupons', run: 'pnpm coupons' }, previous: null, cwd: '/workspace/storefront', file: '/workspace/storefront/.harnessdesk/checks.yml', digest: 'd'.repeat(64) }
  const { box, sent } = await mount('work-proof', (method, params) => {
    if (method === 'lead/work/check') return { card: {}, unapproved: [params.line] }
    if (method === 'lead/work/approve' && !params.seen) throw { code: 'checkUnseen', data: unseen }
    return undefined
  })
  await press('Check it: An expired coupon says why')
  expect(sent('lead/work/approve')).toEqual([{ id: 'work-1', line: 'line-3' }])
  const dialog = document.querySelector('[role="alertdialog"], [role="dialog"]')!
  expect(dialog.textContent).toContain('pnpm coupons')
  expect(row(box, 'line-3').getAttribute('data-proof')).toBe('missing')
  // The press that runs it is live only after a moment, and carries the exact command that was read.
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 650)) })
  await press('Run coupons')
  expect(sent('lead/work/approve').at(-1)).toEqual({ id: 'work-1', line: 'line-3', seen: 'pnpm coupons', digest: unseen.digest, folder: unseen.cwd })
  expect(row(box, 'line-3').getAttribute('data-proof')).toBe('shown')
})

it('a line another agent said yes to stays the person\'s to settle, and is not the one asked for loudly', async () => {
  const { box, sent } = await mount('work-proof')
  expect(row(box, 'line-4').textContent).toContain('Beta: yes')
  expect([...row(box, 'line-4').querySelectorAll('button')].map(node => node.textContent)).toEqual(expect.arrayContaining(['I checked it', 'Not needed']))
  await press('Not needed: The total never goes below zero')
  expect(sent('lead/work/judge')).toEqual([{ id: 'work-1', line: 'line-4', say: 'not-needed', version: 'a1b2c3d4e5f6' }])
  expect(row(box, 'line-4').getAttribute('data-proof')).toBe('waived')
})

it('signed out in the middle of a conversation: the sign-in is offered there, and a choice made in another window is read', async () => {
  const out = { ...leadAgentView('agent-needed'), use: { kind: 'agent' as const, agent: 'alpha' }, current: 'alpha' }
  let gone = false
  const { box, store, sent, signIn } = await mount('work-proof', method => gone && method === 'lead/agent/read' ? out : undefined)
  expect(button('Sign in to Alpha')).toBeUndefined()
  gone = true
  const reads = sent('lead/agent/read').length
  await act(async () => store.lead.changed({ method: 'lead/agent/changed', params: {} })); await settle()
  expect(sent('lead/agent/read').length).toBe(reads + 1)
  expect([...box.querySelectorAll('[data-notice-kind]')].filter(node => node.textContent?.includes('Alpha is signed out.'))).toHaveLength(1)
  expect(box.querySelector('[data-lead-proof="work-1"]'), 'what was there stays').not.toBeNull()
  await press('Sign in to Alpha')
  expect(signIn).toHaveBeenCalledWith('alpha')
})

it('of two readings of who runs it the one asked for last stands', async () => {
  const out = { ...leadAgentView('agent-needed'), use: { kind: 'agent' as const, agent: 'alpha' }, current: 'alpha' }, held: ((view: unknown) => void)[] = []
  let slow = false
  const { store } = await mount('work-proof', method => slow && method === 'lead/agent/read' ? new Promise(resolve => { held.push(resolve) }) : undefined)
  slow = true
  await act(async () => { store.lead.changed({ method: 'lead/agent/changed', params: {} }); store.lead.changed({ method: 'lead/agent/changed', params: {} }) })
  expect(held).toHaveLength(2)
  await act(async () => held[1]!(out)); await settle()
  await act(async () => held[0]!(leadAgentView('agent-home'))); await settle()
  expect(store.lead.state.agent?.agents.find(agent => agent.id === 'alpha')?.problem).toBe('signed-out')
})

it('signing in, or having room again, is read here at once: nobody has to say anything first', async () => {
  let view: unknown = { ...leadAgentView('agent-needed'), use: { kind: 'agent', agent: 'alpha' }, current: 'alpha' }
  const { store, sent } = await mount('work-proof', method => method === 'lead/agent/read' ? view : undefined), patch = (partial: object) => act(async () => { Object.assign(store.getSnapshot(), partial); store.setDraftRoute(null) })
  const runtime = store.getSnapshot().runtimes[0]!.id, report = (over: object) => ({ runtime, account: null, plan: null, lanes: [], credits: null, spend: null, reached: null, source: 'agent', fetchedAt: 1, staleAfterMs: 1, error: null, ...over })
  await patch({ usage: [report({ error: { message: 'Signed out', needsSignIn: true } })] }); await settle()
  expect(button('Sign in to Alpha')).toBeDefined()
  view = leadAgentView('agent-home')
  const reads = sent('lead/agent/read').length
  await patch({ usage: [report({})] }); await settle()
  expect(sent('lead/agent/read').length).toBe(reads + 1)
  expect(button('Sign in to Alpha')).toBeUndefined()
  await patch({ usage: [report({ fetchedAt: 2 })] }); await settle()
  expect(sent('lead/agent/read').length, 'another reading of the same is nothing new').toBe(reads + 1)
})

it('finished work nobody looked at says so, with a press that asks for the check', async () => {
  const { box, sent } = await mount('work-unchecked')
  const card = box.querySelector('[data-lead-proof="work-1"]')!
  expect(card.textContent).toMatch(/^Add coupons to checkoutNot checked/)
  expect(card.textContent).not.toMatch(/\bdone\b|finished/i)
  await press('Ask Dex to check it')
  expect(sent('lead/thread/send').map(params => params.text)).toEqual(['Check “Add coupons to checkout” against what I asked for, line by line.'])
})

it('settings: who runs it, who takes over, and who may work alone, each kept as it is chosen', async () => {
  const { box, sent } = await mount('settings-agents')
  const select = (name: string) => box.querySelector<HTMLSelectElement>(`select[aria-label="${name}"]`)!
  const pick = async (name: string, value: string) => { await act(async () => { select(name).value = value; select(name).dispatchEvent(new Event('change', { bubbles: true })) }); await settle() }
  expect([select('Runs on').value, select('When it runs out').value]).toEqual(['alpha', 'beta'])
  expect([...select('Runs on').options].filter(option => option.disabled).map(option => option.textContent)).toEqual(['Gamma'])
  await pick('When it runs out', ':wait')
  await pick('Runs on', 'beta')
  expect(sent('lead/agent/choose')).toEqual([{ next: { kind: 'wait' } }, { use: { kind: 'agent', agent: 'beta' } }])
  const away = box.querySelector<HTMLElement>('[role="switch"][aria-label="Alpha works when I\'m away"]')!
  await act(async () => away.click()); await settle()
  expect(sent('lead/agent/away')).toEqual([{ agent: 'alpha', on: false }])
  expect(box.querySelector('[aria-label="Beta works when I\'m away"]'), 'one the desk does not offer for this has no switch').toBeNull()
  // Asking for a key opens its row; nothing is chosen until there is one.
  await pick('Runs on', ':key')
  expect(box.querySelector('input[aria-label="Provider key"]')).not.toBeNull()
  expect(sent('lead/agent/choose')).toHaveLength(2)
})

it('settings: on an agent with no key stored there is no key to remove, though the status says one is configured', async () => {
  const { box, store } = await mount('settings-agents')
  expect(store.lead.state.settings!.key.configured).toBe(true)
  expect(box.querySelector('section[aria-label="API key"]')).toBeNull()
  expect(button('Remove')).toBeUndefined()
})

it('settings: on an agent, a saved key this computer cannot read is not called Configured, and nothing waits on it', async () => {
  // The status on an agent says a key is configured and reads, so only the agents' view can tell the truth of it.
  const { box, store } = await mount('settings-agents-key-unreadable')
  expect(store.lead.state.settings!.key.unreadable).toBeUndefined()
  const key = [...box.querySelectorAll('section[aria-label="API key"] [data-slot="row"]')].find(one => one.textContent?.startsWith('Key'))!
  expect(key.textContent).toContain("Can't be read on this computer")
  expect(key.textContent).not.toContain('Configured')
  // The Lead runs on the agent: nothing it sends waits on this key.
  expect(key.textContent).not.toContain('Nothing is sent')
  expect(button('Enter again…')).toBeDefined()
  expect(button('Remove')).toBeDefined()
})

it('settings: set to run on a key that is gone, they offer to add one', async () => {
  const { box } = await mount('settings-agents', method => method === 'lead/agent/read' ? { ...leadAgentView('settings-agents'), use: { kind: 'key' }, runs: 'key', keyStored: false, current: null, model: null } : undefined)
  expect(box.textContent).toContain('Not set')
  expect(button('Remove')).toBeUndefined()
  await press('Add…')
  expect(box.querySelector('input[aria-label="Provider key"]')).not.toBeNull()
})

it('settings: with nothing chosen a stored key answers, so the key is what they show, and nobody is offered to take over', async () => {
  const { box } = await mount('settings-agents', method => method === 'lead/agent/read' ? { ...leadAgentView('settings-agents'), use: { kind: 'auto' }, runs: 'key', keyStored: true, current: null, model: null } : undefined)
  expect(box.querySelector<HTMLSelectElement>('select[aria-label="Runs on"]')!.value).toBe(':key')
  expect(box.querySelector('select[aria-label="When it runs out"]')).toBeNull()
})

it('settings: another entry of the same agent has its own switch and can be chosen, but is never offered to take over', async () => {
  const both = leadAgentView('settings-agents'), agents = [...both.agents, { id: 'alpha-work', name: 'Alpha at work', manages: true, same: true as const, away: 'off' as const }]
  const { box, sent } = await mount('settings-agents', method => method === 'lead/agent/read' ? { ...both, agents } : undefined)
  const values = (name: string) => [...box.querySelector<HTMLSelectElement>(`select[aria-label="${name}"]`)!.options].map(option => option.value)
  expect(values('Runs on')).toContain('alpha-work')
  expect(values('When it runs out')).not.toContain('alpha-work')
  await act(async () => box.querySelector<HTMLElement>('[role="switch"][aria-label="Alpha at work works when I\'m away"]')!.click()); await settle()
  expect(sent('lead/agent/away')).toEqual([{ agent: 'alpha-work', on: true }])
})

const KEY_LOCKED = "The computer's keychain did not release the key. Unlock the computer and try again."
const alerts = (box: Element) => [...box.querySelectorAll('[role="alert"]')].map(node => node.textContent)
/** Long enough for a read that asks again to have asked many times. */
const quiet = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 300)) })
const reads = (sent: (method: string) => unknown[]) => ['lead/thread/read', 'lead/settings/read', 'lead/agent/read'].map(method => sent(method).length)

it('with the keystore locked, Dex’s page says so and still offers what runs it; an agent brings the page in by itself', async () => {
  const { box, sent } = await mount('key-locked')
  expect(alerts(box)).toEqual([KEY_LOCKED])
  const runs = () => box.querySelector('[data-composer-track="agent"]')
  expect(runs()?.textContent).toBe('API key')
  // Nothing of the thread has been checked, so none of it is here and nothing can be added to it.
  expect(box.textContent).not.toContain(leadContract.goal)
  expect(button('Send')!.disabled).toBe(true)
  const asked = reads(sent)
  await quiet()
  expect(reads(sent)).toEqual(asked)
  const choose = async (name: string) => {
    await act(async () => runs()!.querySelector('button')!.click()); await settle()
    await act(async () => [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find(node => node.textContent?.startsWith(name))!.click()); await settle()
  }
  await choose('Alpha')
  expect(sent('lead/agent/choose')).toEqual([{ use: { kind: 'agent', agent: 'alpha' } }])
  expect(box.textContent).toContain(leadContract.goal)
  expect(alerts(box)).toEqual([])
  expect(runs()!.textContent).toContain('Alpha')
  // Back to the key while the keystore is still locked: the choice goes through, and what was checked stays.
  await choose('API key')
  expect(sent('lead/agent/choose').at(-1)).toEqual({ use: { kind: 'key' } })
  expect(runs()!.textContent).toBe('API key')
})

it('with the keystore locked, Settings says so beside Runs on; an agent brings the settings in by themselves', async () => {
  const { box, sent } = await mount('settings-key-locked')
  expect(alerts(box)).toEqual([KEY_LOCKED])
  const runs = () => box.querySelector<HTMLSelectElement>('select[aria-label="Runs on"]')
  expect(runs()?.value).toBe(':key')
  expect(box.textContent).not.toContain('Who runs your desk')
  const asked = reads(sent)
  await quiet()
  expect(reads(sent)).toEqual(asked)
  await act(async () => { runs()!.value = 'alpha'; runs()!.dispatchEvent(new Event('change', { bubbles: true })) }); await settle()
  expect(sent('lead/agent/choose')).toEqual([{ use: { kind: 'agent', agent: 'alpha' } }])
  expect(box.textContent).toContain('Who runs your desk')
  expect(alerts(box)).toEqual([])
  expect(runs()!.value).toBe('alpha')
})

it.each(['key-locked', 'settings-key-locked'] as const)('a choice that fails on %s is said beside the key, not in its place', async scene => {
  const { box } = await mount(scene, method => method === 'lead/agent/choose' ? Promise.reject(Object.assign(new Error('gone'), { code: 'lead-agent-missing' })) : undefined)
  if (scene === 'settings-key-locked') {
    const runs = box.querySelector<HTMLSelectElement>('select[aria-label="Runs on"]')!
    await act(async () => { runs.value = 'alpha'; runs.dispatchEvent(new Event('change', { bubbles: true })) }); await settle()
  } else {
    await act(async () => box.querySelector<HTMLButtonElement>('[data-composer-track="agent"] button')!.click()); await settle()
    await act(async () => [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find(node => node.textContent?.startsWith('Alpha'))!.click()); await settle()
  }
  expect(alerts(box)).toContain(KEY_LOCKED)
  expect(box.textContent).toContain('No signed-in agent here can run the Lead.')
})
