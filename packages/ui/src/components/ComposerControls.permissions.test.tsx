import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HOST_APPROVALS_OPTION_ID, hostApprovalsOption, runtimeId, type ConfigOption, type RuntimeInfo } from '@harnessdesk/protocol'
import { permissionVariants } from '../preview/composer-permissions-fixture'
import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppStore } from '../state/store'
import { ModeControl, PermissionControl } from './ComposerControls'

vi.mock('../design', async (original) => ({ ...(await original<typeof import('../design')>()), Dialog: () => null }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let container: HTMLDivElement
let root: Root
beforeEach(() => { container = document.createElement('div'); document.body.append(container); root = createRoot(container) })
afterEach(() => { act(() => root.unmount()); container.remove() })
const permissionMode = {
  id: 'mode', label: 'Unrelated label', description: 'Unrelated description', category: '_permissions', type: 'select',
  currentValue: 'manual', collaboration: { planValue: 'planning', actValue: 'manual' },
  choices: [{ value: 'manual', label: 'Manual' }, { value: 'edit', label: 'Accept edits' }, { value: 'planning', label: 'Plan' }],
} as ConfigOption
const draw = (option: ConfigOption, optionNotes = false) => {
  const state = { ...emptySnapshot(), activeRuntime: runtimeId('test'),
    runtimes: [{ id: runtimeId('test'), presentation: { name: 'Agent' }, capabilities: { optionNotes } } as unknown as RuntimeInfo], draftOptions: [option] }
  const setOption = vi.fn(async (_id: string, value: string | boolean) => { state.draftOptions = [{ ...option, currentValue: value } as ConfigOption]; render() })
  const store = { getSnapshot: () => state, subscribe: () => () => {}, setOption } as unknown as AppStore
  const render = () => act(() => root.render(<StoreProvider store={store}><PermissionControl /><ModeControl /></StoreProvider>))
  render()
  return setOption
}
/** A row's name, without the chip a risky level wears beside it. */
const labelOf = (row: HTMLElement): string | undefined => {
  const label = row.querySelector('[data-menu-label]')
  return label ? [...label.childNodes].filter(node => !(node instanceof Element && node.hasAttribute('data-menu-badge'))).map(node => node.textContent).join('').trim() : row.textContent?.trim()
}
const choose = async (track: string, label: string) => {
  act(() => container.querySelector<HTMLButtonElement>(`[data-composer-track="${track}"] button`)!.click())
  // A risky level reads as its name and its chip in `textContent`, so the row is found by its name.
  const row = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(row => labelOf(row) === label)!
  expect(row).toBeDefined()
  await act(async () => row.click())
}
it.each([true, false])('shows adapter option notes only with the capability (enabled=%s)', enabled => {
  const setOption = draw({ ...permissionMode, notes: ['calendar / create_event: You'] } as ConfigOption, enabled)
  act(() => container.querySelector<HTMLButtonElement>('[data-composer-track="permissions"] button')!.click())
  expect(document.body.textContent?.includes('calendar / create_event: You')).toBe(enabled)
  expect(setOption).not.toHaveBeenCalled()
})
it('splits adapter-declared permission modes into one Permissions slot and a collaboration control', () => {
  draw(permissionMode)
  expect(container.querySelector('[title="This runtime has no permission setting"]')).toBeNull()
  const permissions = container.querySelector('[data-composer-track="permissions"] button')!
  expect(permissions.getAttribute('aria-label')).toContain('Permissions')
  expect(container.querySelector('[data-composer-track="mode"]')?.textContent).toContain('Act')
  act(() => (permissions as HTMLButtonElement).click())
  // The menu says it is Permissions, whatever the agent calls the setting.
  expect([...document.querySelectorAll('[data-menu-group]')].map(group => group.textContent)).toEqual(['Permissions'])
  expect([...document.querySelectorAll('[role="menuitemradio"]')].map(row => row.textContent?.trim())).toEqual(['Manual', 'Accept edits'])
})
it('keeps a permission pick visible in the draft and sends the existing option id and values', async () => {
  const setOption = draw(permissionMode)
  await choose('permissions', 'Accept edits')
  expect(setOption).toHaveBeenLastCalledWith('mode', 'edit')
  expect(container.querySelector('[data-composer-track="permissions"] button')?.textContent).toContain('Accept edits')
  await choose('mode', 'Plan')
  expect(setOption).toHaveBeenLastCalledWith('mode', 'planning')
  expect(container.querySelector('[data-composer-track="mode"] button')?.textContent).toContain('Plan')
})
it('shows no collaboration control when the agent declares only permissions', () => {
  const { collaboration: _split, ...option } = permissionMode as ConfigOption & { collaboration: unknown }
  draw(option)
  expect(container.querySelector('[data-composer-track="mode"]')).toBeNull()
})
it('shows the declared acting permissions while planning without an unavailable warning', async () => {
  const setOption = draw({ ...permissionMode, currentValue: 'planning' } as ConfigOption)
  expect(container.querySelector('[data-composer-track="mode"] button')?.textContent).toContain('Plan')
  expect(container.querySelector('[data-composer-track="permissions"] button')?.textContent).toContain('Manual')
  act(() => container.querySelector<HTMLButtonElement>('[data-composer-track="permissions"] button')!.click())
  expect(document.body.textContent).not.toContain('Unavailable')
  expect(document.body.textContent).not.toContain('This current value is no longer offered.')
  const manual = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(row => row.textContent?.trim() === 'Manual')!
  expect(manual.getAttribute('aria-checked')).toBe('true')
  await act(async () => manual.click())
  expect(setOption).toHaveBeenLastCalledWith('mode', 'manual')
  expect(container.querySelector('[data-composer-track="mode"] button')?.textContent).toContain('Act')
})
it('keeps an unavailable permission value visible instead of calling it planning', () => {
  draw({ ...permissionMode, currentValue: 'retired' } as ConfigOption)
  expect(container.querySelector('[data-composer-track="permissions"] button')?.textContent).toContain('retired — Unavailable')
})
const claudeModes = {
  id: 'mode', label: 'Mode', category: '_permissions', type: 'select', currentValue: 'auto',
  collaboration: { planValue: 'plan', actValue: 'auto' },
  choices: [
    { value: 'default', label: 'Manual', description: 'Asks before every edit and command.' },
    { value: 'acceptEdits', label: 'Accept edits', description: 'Edits files without asking; commands still ask.' },
    { value: 'plan', label: 'Plan', description: 'Plans without changing anything.' },
    { value: 'auto', label: 'Auto', description: 'Claude decides which actions need your approval.', risk: 'elevated' },
    { value: 'bypassPermissions', label: 'Bypass permissions', description: 'Runs everything without asking.', risk: 'high' },
  ],
} as ConfigOption
const labels = (rows: readonly HTMLElement[]) => rows.map(labelOf)
const hints = (rows: readonly HTMLElement[]) => rows.map(row => row.querySelector('[data-menu-hint]')?.textContent ?? null)
const badges = (rows: readonly HTMLElement[]) => rows.map(row => row.querySelector('[data-menu-badge]')?.textContent ?? null)
// Blind test round 18: a chip reading "Auto" did not say it was the permission setting, and the menu named
// each level without saying what it lets through. The chip opens on "Permissions:" and carries the level's
// line. In the menu each level says it on hover, which is also its accessible description, and the widest
// wear a Risky chip: with a sentence under every level the menu ran past the window (2026-12-20).
it('names the setting and the current mode on the chip, and says on hover what each mode allows', () => {
  draw(claudeModes)
  const chip = container.querySelector<HTMLButtonElement>('[data-composer-track="permissions"] button')!
  expect(chip.textContent).toContain('Auto')
  expect(chip.getAttribute('aria-label')).toBe('Permissions: Auto')
  expect(chip.title.startsWith('Permissions: Auto — Claude decides which actions need your approval.')).toBe(true)
  act(() => chip.click())
  const rows = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
  expect(labels(rows)).toEqual(['Manual', 'Accept edits', 'Auto', 'Bypass permissions'])
  expect(hints(rows)).toEqual([null, null, null, null])
  expect(badges(rows)).toEqual([null, null, null, 'Risky'])
  expect(rows.map(row => row.title)).toEqual([
    'Asks before every edit and command.',
    'Edits files without asking; commands still ask.',
    'Claude decides which actions need your approval.',
    'Runs everything without asking.',
  ])
})
// The adapter marks Bypass high risk in Claude's list, as it does Full access in Codex's, and the chip says so with the tone and
// the shield that is off. It marks Auto elevated, as Codex marks its automatic reviewers: the warn tone, and the shield with the
// alert on it. Accepting edits is not marked, so it stays calm with Manual.
it.each([
  ['bypassPermissions', 'alert', '.lucide-shield-off'], ['auto', 'warn', '.lucide-shield-alert'],
  ['acceptEdits', 'calm', null], ['default', 'calm', null],
] as const)('draws Claude’s Permissions chip on %s in the %s tone', (value, tone, shield) => {
  draw({ ...claudeModes, currentValue: value } as ConfigOption)
  const chip = container.querySelector('[data-composer-track="permissions"] button')!
  expect(chip.getAttribute('data-tone')).toBe(tone)
  for (const glyph of ['.lucide-shield-off', '.lucide-shield-alert']) expect(chip.querySelector(glyph) !== null, glyph).toBe(glyph === shield)
})
// The preview draws a Claude list of its own, so a frame of it shows what the adapter's marks do to the chip.
it('draws the preview’s Claude list with Auto in the warn tone and Bypass permissions in the alert tone', () => {
  const list = permissionVariants.find(variant => variant.name === 'Claude Code')!.options[0]!
  for (const [value, tone] of [['auto', 'warn'], ['bypassPermissions', 'alert'], ['acceptEdits', 'calm']] as const) {
    draw({ ...list, currentValue: value } as ConfigOption)
    expect(container.querySelector('[data-composer-track="permissions"] button')?.getAttribute('data-tone'), value).toBe(tone)
  }
})
it('turns Claude’s Permissions chip warn on Auto and alert when Bypass permissions is chosen, and calm again when each is left', async () => {
  const setOption = draw(claudeModes)
  const toneOf = () => container.querySelector('[data-composer-track="permissions"] button')?.getAttribute('data-tone')
  expect(toneOf()).toBe('warn')
  await choose('permissions', 'Bypass permissions')
  expect(setOption).toHaveBeenLastCalledWith('mode', 'bypassPermissions')
  expect(toneOf()).toBe('alert')
  await choose('permissions', 'Manual')
  expect(toneOf()).toBe('calm')
  await choose('permissions', 'Auto')
  expect(setOption).toHaveBeenLastCalledWith('mode', 'auto')
  expect(toneOf()).toBe('warn')
  await choose('permissions', 'Accept edits')
  expect(toneOf()).toBe('calm')
})
it('lists every level of a permission list that is not mode-shaped, each with its line on hover', () => {
  draw({ ...claudeModes, collaboration: undefined } as ConfigOption)
  act(() => container.querySelector<HTMLButtonElement>('[data-composer-track="permissions"] button')!.click())
  const rows = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
  expect(labels(rows)).toEqual(['Manual', 'Accept edits', 'Plan', 'Auto', 'Bypass permissions'])
  expect(hints(rows)[2]).toBeNull()
  expect(rows[2]?.title).toBe('Plans without changing anything.')
})
it('does not hang a permission level\'s sentence on Act or Plan', () => {
  draw(claudeModes)
  act(() => container.querySelector<HTMLButtonElement>('[data-composer-track="mode"] button')!.click())
  expect([...document.querySelectorAll('[role="menuitemradio"]')].map(row => row.textContent)).toEqual(['Act', 'Plan'])
})
it('offers the host approvals control in place of the missing-setting placeholder for an agent with none of its own', async () => {
  const setOption = draw(hostApprovalsOption('ask'))
  expect(container.querySelector('[title="This runtime has no permission setting"]')).toBeNull()
  const trigger = container.querySelector<HTMLButtonElement>('[data-composer-track="permissions"] button')!
  expect(trigger.textContent).toContain('Ask me')
  act(() => trigger.click())
  const rows = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
  expect(rows).toHaveLength(2)
  expect(labels(rows).map(one => one?.trim())).toEqual(['Ask me', 'Allow without asking'])
  expect(rows[1]?.closest('[title]')?.getAttribute('title')).toBe('Allows each request once. Questions still come to you.')
  const allow = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(row => row.textContent?.includes('Allow without asking'))!
  await act(async () => allow.click())
  expect(setOption).toHaveBeenLastCalledWith(HOST_APPROVALS_OPTION_ID, 'allow')
  expect(container.querySelector('[data-composer-track="permissions"] button')?.textContent).toContain('Allow without asking')
  // No collaboration control is invented for it.
  expect(container.querySelector('[data-composer-track="mode"]')).toBeNull()
})
it('shows the project’s remembered Approvals choice on the draft, and only on the host’s own control', () => {
  const render = (option: ConfigOption) => {
    const state = { ...emptySnapshot(), activeRuntime: runtimeId('test'), draftApprovals: 'allow' as const,
      runtimes: [{ id: runtimeId('test'), presentation: { name: 'Agent' }, capabilities: {} } as unknown as RuntimeInfo], draftOptions: [option] }
    const store = { getSnapshot: () => state, subscribe: () => () => {}, setOption: vi.fn() } as unknown as AppStore
    act(() => root.render(<StoreProvider store={store}><PermissionControl /><ModeControl /></StoreProvider>))
    return container.querySelector('[data-composer-track="permissions"] button')?.textContent
  }
  expect(render(hostApprovalsOption('ask'))).toContain('Allow without asking')
  // An agent's own permission control is never moved by it.
  expect(render(permissionMode)).toContain('Manual')
})
it('gives every permission choice the description its agent wrote, on hover, as its accessible description', () => {
  draw({ id: 'approvalsReviewer', label: 'Reviewed by', category: '_permissions', type: 'select', currentValue: 'user',
    choices: [{ value: 'user', label: 'You', description: 'Every approval request comes to you, in this window.' },
      { value: 'guardian_subagent', label: 'Guardian sub-agent', description: 'A second agent reads each approval request and answers it in your place.', risk: 'elevated' }] } as ConfigOption)
  act(() => container.querySelector<HTMLButtonElement>('[data-composer-track="permissions"] button')!.click())
  const guardian = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(row => row.querySelector('[data-menu-label]')?.textContent?.trim() === 'Guardian sub-agent')!
  expect(guardian.closest('[title]')?.getAttribute('title')).toBe('A second agent reads each approval request and answers it in your place.')
  // A keyboard or screen-reader user reaches the same sentence: the row is named by its content, and with
  // nothing else describing it, its title is its accessible description (the e2e spec reads it as such).
  expect(guardian.getAttribute('aria-label')).toBeNull()
  expect(guardian.getAttribute('aria-describedby')).toBeNull()
  expect(guardian.querySelector('[data-menu-hint]')).toBeNull()
  // A lesser widening is not marked: Risky is for the widest levels only.
  expect(guardian.querySelector('[data-menu-badge]')).toBeNull()
})
it('marks the widest levels Risky and says only whom the setting is for above them', () => {
  const sandbox = { id: 'permissions', label: 'Permissions', category: '_permissions', type: 'select', currentValue: 'workspace',
    choices: [{ value: 'read-only', label: 'Read only', description: 'Can read the project but not change it.' },
      { value: 'workspace', label: 'Workspace write', description: 'Can edit files inside the project.' },
      { value: 'full', label: 'Full access', description: 'No sandbox. Use with care.', risk: 'high' },
      { value: 'ci', label: 'ci', group: 'Profiles', description: 'A profile from your configuration.' }] } as ConfigOption
  draw(sandbox)
  act(() => container.querySelector<HTMLButtonElement>('[data-composer-track="permissions"] button')!.click())
  const rows = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
  expect(labels(rows)).toEqual(['Read only', 'Workspace write', 'Full access', 'ci'])
  expect(badges(rows)).toEqual([null, null, 'Risky', null])
  expect(hints(rows)).toEqual([null, null, null, null])
  expect(rows[2]?.title).toBe('No sandbox. Use with care.')
  expect([...document.querySelectorAll('[role="menu"] [data-menu-note]')].map(note => note.textContent)).toEqual(['For this chat and new chats with this agent.'])
})
it('names the permission the person moved off its recommendation, not the first one listed', async () => {
  const sandbox = { id: 'permissions', label: 'Sandbox', category: '_permissions', type: 'select', currentValue: ':workspace', recommendedValue: ':workspace',
    choices: [{ value: ':workspace', label: 'Workspace write' }, { value: ':read-only', label: 'Read only' }] } as ConfigOption
  const approvals = { id: 'approvals', label: 'Approvals', category: '_permissions', type: 'select', currentValue: 'on-request', recommendedValue: 'on-request',
    choices: [{ value: 'untrusted', label: 'Ask for everything' }, { value: 'on-request', label: 'Agent decides' }] } as ConfigOption
  const state = { ...emptySnapshot(), activeRuntime: runtimeId('test'),
    runtimes: [{ id: runtimeId('test'), presentation: { name: 'Agent' }, capabilities: {} } as unknown as RuntimeInfo], draftOptions: [sandbox, approvals] }
  const setOption = vi.fn(async (id: string, value: string | boolean) => {
    state.draftOptions = state.draftOptions.map(option => option.id === id ? { ...option, currentValue: value } as ConfigOption : option); render()
  })
  const store = { getSnapshot: () => state, subscribe: () => () => {}, setOption } as unknown as AppStore
  const render = () => act(() => root.render(<StoreProvider store={store}><PermissionControl /></StoreProvider>))
  render()
  const chip = () => container.querySelector('[data-composer-track="permissions"] button')!
  expect(chip().textContent).toContain('Workspace write')
  await choose('permissions', 'Ask for everything')
  expect(setOption).toHaveBeenLastCalledWith('approvals', 'untrusted')
  expect(chip().textContent).toContain('Ask for everything')
  expect(chip().getAttribute('aria-label')).toBe('Permissions: Ask for everything')
})
