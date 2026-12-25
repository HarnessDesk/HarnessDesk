import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { CLI_ONLY_METHODS, CLIENT_METHODS, LEAD_OWN_CALLS, LEAD_TOOLS, NOT_FOR_LEAD_METHODS } from '@harnessdesk/protocol'
import { StoreProvider } from '../state/context'
import { previewStore } from './harness'
import { LeadSettingsSection } from '../components/LeadSettings'
import { PERMISSION_LABELS } from '../components/lead-permission-labels'
import { LeadFrame, createLeadFixtureStore } from './frames-lead'
import { LEAD_SCENES } from './lead-fixture'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it.each(LEAD_SCENES.filter(scene => scene !== 'app-shell').flatMap(scene => (['light', 'dark'] as const).map(theme => ({ scene, theme }))))('renders $scene in $theme with a synthetic window facade', async ({ scene, theme }) => {
  const url = window.location.href
  window.history.replaceState(null, '', `?lead-synthetic=${scene}&theme=${theme}`)
  const box = document.createElement('div'); document.body.append(box); const root = createRoot(box)
  try {
    await act(async () => root.render(<StoreProvider store={previewStore({ theme: 'light' })}><LeadFrame scene={scene} /></StoreProvider>))
    expect(box.querySelector(`[data-frame-id="lead-${scene}"]`)).not.toBeNull()
    if (scene.startsWith('settings-')) expect(box.textContent).toContain('Provider key')
    else expect(box.querySelector('[data-slot="conversation-shell"]')).not.toBeNull()
    expect(document.body.hasAttribute('data-hd-dark-theme')).toBe(theme === 'dark')
  } finally { act(() => root.unmount()); box.remove(); window.history.replaceState(null, '', url); document.body.removeAttribute('data-hd-dark-theme') }
})

it('opens the matching Runs view from a repeating plan through the real Settings route', async () => {
  const box = document.createElement('div'); document.body.append(box); const root = createRoot(box)
  try {
    await act(async () => root.render(<LeadFrame scene="repeating-plan" />))
    await act(async () => {
      [...box.querySelectorAll('button')].find(node => node.textContent === 'Runs')!.click()
      await new Promise(resolve => requestAnimationFrame(resolve))
    })
    expect(box.querySelector('[data-repeat-runs="repeat-repeat-plan"]')).not.toBeNull()
    expect(box.textContent).toContain('Next run:')
    expect([...box.querySelectorAll('button')].some(node => node.textContent === 'Pause')).toBe(true)
  } finally { act(() => root.unmount()); box.remove() }
})

it.each(['light', 'dark'])('shows the selected Lead in the enabled app shell in %s', async theme => {
  const url = window.location.href; window.history.replaceState(null, '', `?theme=${theme}`)
  const box = document.createElement('div'); document.body.append(box); const root = createRoot(box)
  try {
    await act(async () => root.render(<StoreProvider store={previewStore()}><LeadFrame scene="app-shell" /></StoreProvider>))
    expect(box.querySelector('[data-page-destination="lead"] [data-slot="conversation-shell"]')).not.toBeNull()
    expect(box.querySelector('button[title^="Lead"][aria-current="page"]')).not.toBeNull()
    expect(box.querySelector('[data-slot="top-bar"]')).not.toBeNull()
    expect(document.body.hasAttribute('data-hd-dark-theme')).toBe(theme === 'dark')
  } finally { act(() => root.unmount()); box.remove(); window.history.replaceState(null, '', url); document.body.removeAttribute('data-hd-dark-theme') }
}, 30000)

it('retains an added permission rule when the synthetic settings specimen reopens', async () => {
  const box = document.createElement('div'); document.body.append(box); const root = createRoot(box)
  const store = createLeadFixtureStore('settings-configured')
  const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === name)!
  try {
    await act(async () => root.render(<StoreProvider store={store}><LeadSettingsSection /></StoreProvider>))
    await act(async () => button('Add rule').click()); await act(async () => button('Save permissions').click())
    expect(button('Save permissions').disabled).toBe(true)
    await act(async () => root.render(null)); await act(async () => root.render(<StoreProvider store={store}><LeadSettingsSection /></StoreProvider>))
    expect(document.querySelector<HTMLSelectElement>('[aria-label="Rule 1 effect"]')?.value).toBe('ask')
    expect(document.querySelector<HTMLSelectElement>('[aria-label="Rule 1 method"]')?.value).toBe('flow/start-goal')
  } finally { act(() => root.unmount()); box.remove() }
})

it('offers only methods the Lead can use when adding a permission rule', async () => {
  const box = document.createElement('div'); document.body.append(box); const root = createRoot(box)
  const store = createLeadFixtureStore('settings-configured')
  try {
    await act(async () => root.render(<StoreProvider store={store}><LeadSettingsSection /></StoreProvider>))
    await act(async () => [...box.querySelectorAll('button')].find(node => node.textContent === 'Add rule')!.click())
    const select = box.querySelector<HTMLSelectElement>('[aria-label="Rule 1 method"]')!
    const options = [...select.options].map(option => option.value)
    expect(options).toContain('flow/start-goal')
    expect(options.filter(method => method === 'plugin/api' || method === 'plugin/describe')).toEqual([])
    // The Lead's startup subscription is no tool, but a rule for it still decides whether the Lead can watch the desk.
    expect(options).toContain('client/subscribe')
    const ruleMethods = new Set([...Object.values(LEAD_TOOLS).map(tool => tool.method), ...Object.values(LEAD_OWN_CALLS)])
    expect(options.sort()).toEqual([...ruleMethods].sort())
  } finally { act(() => root.unmount()); box.remove() }
})

it('keeps an unavailable saved permission rule visible, editable and removable', async () => {
  const store = createLeadFixtureStore('settings-configured')
  const { settings, revision } = await store.transport.request('lead/settings/read', {})
  await store.transport.request('lead/settings/update', {
    expectedRevision: revision,
    policy: { ...settings.policy, revision: settings.policy.revision + 1, rules: [
      { id: 'saved-rule', method: 'plugin/describe', effect: 'ask', action: null, project: null },
    ] },
  })
  const box = document.createElement('div'); document.body.append(box); const root = createRoot(box)
  const button = (name: string) => [...box.querySelectorAll('button')].find(node => node.textContent === name)!
  const method = (index: number) => box.querySelector<HTMLSelectElement>(`[aria-label="Rule ${index} method"]`)!
  const effect = () => box.querySelector<HTMLSelectElement>('[aria-label="Rule 1 effect"]')!
  try {
    await act(async () => root.render(<StoreProvider store={store}><LeadSettingsSection /></StoreProvider>))
    const select = method(1)
    expect(select.value).toBe('plugin/describe')
    expect(select.selectedOptions[0]?.textContent).toBe('Read what a plugin may do')
    expect(select.closest('[data-slot="row"]')?.textContent).toContain('Method unavailable')
    expect(select.selectedOptions[0]?.disabled).toBe(true)
    expect(select.disabled).toBe(false)
    await act(async () => {
      effect().value = 'deny'
      effect().dispatchEvent(new Event('change', { bubbles: true }))
    })
    await act(async () => button('Save permissions').click())
    await act(async () => root.render(null))
    await act(async () => root.render(<StoreProvider store={store}><LeadSettingsSection /></StoreProvider>))
    expect(effect().value).toBe('deny')
    expect(method(1).value).toBe('plugin/describe')
    await act(async () => button('Add rule').click())
    expect([...method(2).options].some(option => option.value === 'plugin/describe')).toBe(false)
    await act(async () => button('Remove rule').click())
    expect(method(1).value).toBe('flow/start-goal')
  } finally { act(() => root.unmount()); box.remove() }
})

it('keeps permission labels for every non-CLI client method', () => {
  const methods = Object.keys(CLIENT_METHODS).filter(method => !Object.hasOwn(CLI_ONLY_METHODS, method) && !Object.hasOwn(NOT_FOR_LEAD_METHODS, method))
  expect(Object.keys(PERMISSION_LABELS).sort()).toEqual(methods.sort())
})

it.each(['light', 'dark'])('previews loading without a name and pending-plan decision spacing in %s', async theme => {
  const url = window.location.href; window.history.replaceState(null, '', `?theme=${theme}`)
  const box = document.createElement('div'); document.body.append(box); const root = createRoot(box)
  try {
    await act(async () => root.render(<StoreProvider store={previewStore()}><LeadFrame scene="loading" /></StoreProvider>))
    expect(box.textContent).toContain('Hi there')
    await act(async () => root.render(<StoreProvider store={previewStore()}><LeadFrame scene="pending-plan" /></StoreProvider>))
    const notices = box.querySelector('[data-slot="composer-notices"]')!
    expect(notices.textContent).not.toContain('Review plan')
    expect(notices.textContent).not.toContain('The plan needs your decision')
    expect(notices.textContent).toContain('Approve this plan?')
    expect(notices.querySelector('[data-lead-decision]')).not.toBeNull()
  } finally { act(() => root.unmount()); box.remove(); window.history.replaceState(null, '', url); document.body.removeAttribute('data-hd-dark-theme') }
})


it.each(['light', 'dark'])('previews consent expiry once alongside its decision in %s', async theme => {
  const url = window.location.href; window.history.replaceState(null, '', `?theme=${theme}`)
  const box = document.createElement('div'); document.body.append(box); const root = createRoot(box)
  try {
    await act(async () => root.render(<StoreProvider store={previewStore()}><LeadFrame scene="consent-expired" /></StoreProvider>))
    const notices = box.querySelector('[data-slot="composer-notices"]')!
    expect(notices.textContent?.match(/earlier approval expired at/g)).toHaveLength(1)
    expect(notices.textContent).not.toContain('Review plan')
    expect(notices.textContent).toContain('Approve this plan?')
  } finally { act(() => root.unmount()); box.remove(); window.history.replaceState(null, '', url); document.body.removeAttribute('data-hd-dark-theme') }
})


it.each(['light', 'dark'])('previews a missing plan without an inert action and explains terminal predecessors in %s', async theme => {
  const url = window.location.href; window.history.replaceState(null, '', `?theme=${theme}`)
  const box = document.createElement('div'); document.body.append(box); const root = createRoot(box)
  try {
    await act(async () => root.render(<StoreProvider store={previewStore()}><LeadFrame scene="missing-plan" /></StoreProvider>))
    const notices = box.querySelector('[data-slot="composer-notices"]')!
    expect(notices.textContent).toContain('The plan needs your decision before work continues.')
    expect([...notices.querySelectorAll('button')].filter(node => !node.closest('[data-slot="lead-run-strip"]'))).toEqual([])
    expect(box.querySelector('[data-lead-decision]')).toBeNull()
    await act(async () => root.render(<StoreProvider store={previewStore()}><LeadFrame scene="predecessor-unavailable" /></StoreProvider>))
    expect(box.textContent).toContain("The previous step's result wasn't accepted, so the next step can't start. Message Dex to change the plan, or stop this goal.")
    expect([...box.querySelectorAll('[data-slot="composer-notices"] button')].map(node => node.textContent)).toEqual(['Stop goal'])
    await act(async () => root.render(<StoreProvider store={previewStore()}><LeadFrame scene="predecessor-unverifiable" /></StoreProvider>))
    expect(box.textContent).toContain("HarnessDesk can't confirm what the previous step produced, so the next step won't start. Message Dex to change the plan, or stop this goal.")
    expect([...box.querySelectorAll('[data-slot="composer-notices"] button')].map(node => node.textContent)).toEqual(['Stop goal'])
  } finally { act(() => root.unmount()); box.remove(); window.history.replaceState(null, '', url); document.body.removeAttribute('data-hd-dark-theme') }
})


it.each((['light', 'dark'] as const).flatMap(theme => (['running', 'running-message'] as const).map(scene => ({ theme, scene } as const))))('previews $scene Stop on the run strip, with Send always in the corner, in $theme', async ({ theme, scene }) => {
  const url = window.location.href; window.history.replaceState(null, '', `?theme=${theme}`)
  const box = document.createElement('div'); document.body.append(box); const root = createRoot(box)
  try {
    await act(async () => root.render(<StoreProvider store={previewStore()}><LeadFrame scene={scene} /></StoreProvider>))
    expect(box.querySelector('[data-slot="lead-run-strip"]')?.textContent).toContain('Dex is running 1 goal')
    expect([...box.querySelectorAll('[data-slot="lead-run-strip"] button')].map(node => node.textContent)).toEqual(['Stop goal'])
    expect(box.querySelector('[data-slot="top-bar"]')?.textContent).not.toContain('Stop goal')
    expect(box.querySelectorAll('[data-composer-track="send"] button')).toHaveLength(1)
    if (scene === 'running-message') expect(box.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe('Also check keyboard focus')
  } finally { act(() => root.unmount()); box.remove(); window.history.replaceState(null, '', url); document.body.removeAttribute('data-hd-dark-theme') }
})

it.each(['light', 'dark'])('previews the one quiet line while the Lead plans, while it works, and after Stop in %s', async theme => {
  const url = window.location.href; window.history.replaceState(null, '', `?theme=${theme}`)
  const box = document.createElement('div'); document.body.append(box); const root = createRoot(box)
  const line = () => box.querySelector('[data-slot="lead-live-line"]')
  const frame = (scene: 'planning' | 'running' | 'stopped') => act(async () => root.render(<StoreProvider store={previewStore()}><LeadFrame scene={scene} /></StoreProvider>))
  try {
    await frame('planning')
    expect(box.querySelector('[data-slot="lead-working"]')?.textContent).toContain('Thinking')
    await frame('running')
    expect(line()?.textContent).toBe('Step 1 of 1 · Implement and review · 1 run')
    // Stop through the synthetic facade: what was reported as running is no longer reported, and the thread says why.
    await act(async () => box.querySelector<HTMLButtonElement>('[data-slot="lead-run-strip"] button')!.click())
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find(node => node.textContent === 'Stop goal')!.click())
    await act(async () => {})
    expect(line()?.textContent).toBe('This goal was stopped.')
    expect(box.querySelector('[data-slot="lead-run-strip"]')).toBeNull()
    expect(box.querySelector('[data-composer-track="send"] [aria-busy="true"]')).toBeNull()
    await frame('stopped')
    expect(line()?.textContent).toBe('This goal was stopped.')
    expect(line()?.hasAttribute('data-settled')).toBe(true)
  } finally { act(() => root.unmount()); box.remove(); window.history.replaceState(null, '', url); document.body.removeAttribute('data-hd-dark-theme') }
})

it('greets as Dex with one folder step, a quiet row and a rail line when no folder is open', async () => {
  const box = document.createElement('div'); document.body.append(box); const root = createRoot(box)
  try {
    await act(async () => root.render(<LeadFrame scene="no-folder" />))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    const greeting = box.querySelector('[data-slot="lead-greeting"]')!
    expect(greeting.querySelector('h2')?.textContent).toBe("Hi, I'm Dex")
    expect(greeting.querySelector('[data-slot="lead-avatar"]')?.getAttribute('data-lead')).toBe('dex')
    expect([...greeting.querySelectorAll('button')].map(node => node.textContent)).toEqual(['Open folder…'])
    // The greeting carries the step, so the dock does not repeat it as a warning.
    expect(box.querySelector('[data-slot="composer-notices"] [role="alert"]')).toBeNull()
    expect(box.textContent).not.toContain('Open a folder first, then send your goal.')
    // At rest the row and the bar say nothing beside the name.
    expect(box.querySelector('[data-slot="lead-presence"]')).toBeNull()
    expect(box.querySelector('button[title="Lead"] [data-left-mark]')).toBeNull()
    expect(box.querySelector('button[title="Lead"] [data-slot="lead-avatar"]')?.getAttribute('data-lead')).toBe('dex')
    expect(box.textContent).toContain('Open a folder, then send a goal.')
  } finally { act(() => root.unmount()); box.remove() }
})

it('shows the independent mention assessment budget in Lead settings', async () => {
  const box = document.createElement('div'); document.body.append(box); const root = createRoot(box)
  const store = createLeadFixtureStore('settings-configured')
  try {
    await act(async () => root.render(<StoreProvider store={store}><LeadSettingsSection /></StoreProvider>))
    expect(box.textContent).toContain('Mention assessments')
    expect(box.textContent).toContain('Off')
    const input = box.querySelector<HTMLInputElement>('[aria-label="Mention assessment daily amount"]')!
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '1.25'); input.dispatchEvent(new Event('input', { bubbles: true })) })
    const save = [...box.querySelectorAll('button')].find(node => node.textContent === 'Save daily budget')!
    await act(async () => save.click())
    expect(box.textContent).toContain('$1.250000 per day')
    await act(async () => [...box.querySelectorAll('button')].find(node => node.textContent === 'Turn off')!.click())
    expect(box.textContent).toContain('Off')
  } finally { act(() => root.unmount()); box.remove() }
})

it('explains an unavailable mention budget on an older desk', async () => {
  const box = document.createElement('div'); document.body.append(box); const root = createRoot(box)
  const store = createLeadFixtureStore('settings-configured')
  const original = store.transport.request
  store.transport.request = (async (method: string, params: unknown) => {
    if (method === 'lead/mentionBudget/read') throw new Error('unknown method')
    return (original as (method: string, params: unknown) => Promise<unknown>)(method, params)
  }) as typeof store.transport.request
  try {
    await act(async () => root.render(<StoreProvider store={store}><LeadSettingsSection /></StoreProvider>))
    expect(box.textContent).toContain('Older desk versions do not provide them')
    expect(box.querySelector('[aria-label="Mention assessment daily amount"]')).toBeNull()
  } finally { act(() => root.unmount()); box.remove() }
})


it('refreshes an active mention budget without overwriting an edited amount', async () => {
  vi.useFakeTimers()
  const box = document.createElement('div'); document.body.append(box); const root = createRoot(box)
  const store = createLeadFixtureStore('settings-configured')
  try {
    await act(async () => root.render(<StoreProvider store={store}><LeadSettingsSection /></StoreProvider>))
    const input = box.querySelector<HTMLInputElement>('[aria-label="Mention assessment daily amount"]')!
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '3.25'); input.dispatchEvent(new Event('input', { bubbles: true })) })
    await store.lead.configureMentionBudget(2000000)
    await act(async () => { await vi.advanceTimersByTimeAsync(30000) })
    expect(box.textContent).toContain('$2.000000 per day')
    expect(input.value).toBe('3.25')
  } finally { act(() => root.unmount()); box.remove(); vi.useRealTimers() }
})
