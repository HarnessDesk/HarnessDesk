import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  ApprovalCode,
  ApprovalDialog,
  ApprovalFilePath,
  ApprovalMeta,
  ApprovalPermissionList,
  ApprovalQuestionText,
  ApprovalReason,
  type ApprovalDialogAction,
} from './ApprovalDialog'

const actions: readonly ApprovalDialogAction[] = [
  {
    id: 'deny',
    label: 'Deny',
    shortcut: 1,
    placement: 'safe',
    onSelect: vi.fn(),
  },
  {
    id: 'allow',
    label: 'Allow',
    shortcut: 2,
    placement: 'proceed',
    onSelect: vi.fn(),
  },
]

afterEach(() => {
  document.body.innerHTML = ''
})

describe('ApprovalDialog', () => {
  it('has no hidden dismiss control and re-enters focus for the next queued approval', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)

    const render = (focusKey: string) => act(() => root.render(
      <ApprovalDialog title="Permission" icon={null} focused focusKey={focusKey} actions={actions}>
        Review this request.
      </ApprovalDialog>,
    ))

    await render('first')
    const surface = document.querySelector<HTMLElement>('[data-slot="approval-card"]')
    expect(surface).not.toBeNull()
    expect(document.activeElement).toBe(surface)
    expect(document.querySelector('[aria-label="Choose the safe answer"]')).toBeNull()
    expect(surface?.querySelectorAll('button')).toHaveLength(2)

    const outside = document.createElement('button')
    document.body.append(outside)
    outside.focus()
    await render('second')
    expect(document.activeElement).toBe(surface)

    await act(() => root.unmount())
  })

  it('owns the readable anatomy inside an approval', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)

    await act(() => root.render(
      <>
        <ApprovalReason>Needed to finish the task.</ApprovalReason>
        <ApprovalCode>pnpm verify</ApprovalCode>
        <ApprovalMeta label="in">/workspace</ApprovalMeta>
        <ApprovalFilePath>src/app.ts</ApprovalFilePath>
        <ApprovalPermissionList><li>/tmp/report</li></ApprovalPermissionList>
        <ApprovalQuestionText>Which environment?</ApprovalQuestionText>
      </>,
    ))

    expect(host.querySelector('[data-slot="approval-reason"]')?.tagName).toBe('P')
    expect(host.querySelector('[data-slot="approval-code"]')?.tagName).toBe('PRE')
    expect(host.querySelector('[data-slot="approval-meta"]')?.textContent).toBe('in/workspace')
    expect(host.querySelector('[data-slot="approval-file-path"]')?.textContent).toBe('src/app.ts')
    expect(host.querySelector('[data-slot="approval-permission-list"]')?.tagName).toBe('UL')
    expect(host.querySelector('[data-slot="approval-question"]')?.tagName).toBe('P')

    await act(() => root.unmount())
  })

  it('docked, is a card in normal flow: no portal, no scrim, not a dialog, one filled act', async () => {
    const host = document.createElement('div')
    const before = document.createElement('p')
    before.textContent = 'The thread above'
    host.append(before)
    document.body.append(host)
    const slot = document.createElement('div')
    host.append(slot)
    const root = createRoot(slot)
    const three: readonly ApprovalDialogAction[] = [
      { id: 'deny', label: 'Deny', shortcut: 3, placement: 'safe', onSelect: vi.fn() },
      { id: 'session', label: 'Allow for this session', shortcut: 2, placement: 'proceed', onSelect: vi.fn() },
      { id: 'allow', label: 'Allow', shortcut: 1, placement: 'proceed', onSelect: vi.fn() },
    ]

    await act(() => root.render(
      <ApprovalDialog title="Run this command?" icon={null} focused focusKey="a1" actions={three} placement="docked">
        <ApprovalCode>ls -la</ApprovalCode>
        <ApprovalMeta label="in" kind="folder" title="/work/widgets">widgets</ApprovalMeta>
      </ApprovalDialog>,
    ))

    const card = slot.querySelector<HTMLElement>('[data-slot="approval-card"]')
    expect(card, 'drawn in place, inside its own slot').not.toBeNull()
    expect(card?.parentElement).toBe(slot)
    expect(card?.getAttribute('role')).toBeNull()
    expect(card?.getAttribute('aria-labelledby')).toBe(card?.querySelector('h2')?.id)
    expect(document.querySelector('[role="dialog"], [data-slot="dialog-overlay"]')).toBeNull()
    expect(before.closest('[inert], [aria-hidden="true"]')).toBeNull()
    // It takes the focus an approval always takes, so its numbers answer.
    expect(document.activeElement).toBe(card)
    const buttons = [...card!.querySelectorAll('button')]
    expect(buttons.map((one) => one.textContent)).toEqual(['Deny3', 'Allow for this session2', 'Allow1'])
    expect(buttons.filter((one) => one.hasAttribute('data-filled')).map((one) => one.textContent)).toEqual(['Allow1'])
    expect(buttons.some((one) => one.getAttribute('data-variant') === 'destructive')).toBe(false)
    // A folder is a place, set in the interface's type; only the command is code.
    expect(card!.querySelector('[data-slot="approval-meta"]')?.getAttribute('data-kind')).toBe('folder')

    await act(() => root.unmount())
  })

  it('draws the conversation request as a visible card without a dialog layer', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    await act(() => root.render(
      <ApprovalDialog title="Permission" icon={null} focused focusKey="k" actions={actions}>Review.</ApprovalDialog>,
    ))
    expect(host.querySelector('[data-chat-request]')).toBe(document.activeElement)
    expect(host.querySelector('[role="dialog"], [data-slot="dialog-overlay"]')).toBeNull()
    await act(() => root.unmount())
  })
})

describe('a request folded to its one line, and told of', () => {
  const draw = async (node: React.ReactNode) => {
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    await act(() => root.render(node))
    return { host, render: (next: React.ReactNode) => act(() => root.render(next)), end: () => act(() => root.unmount()) }
  }
  const request = (key: string, rest: Partial<React.ComponentProps<typeof ApprovalDialog>> = {}) => (
    <ApprovalDialog title="Run this command?" subject="pnpm test" icon={<i data-warning="" />} focused={false} focusKey={key} chat="agent s1" actions={actions} {...rest}>Review.</ApprovalDialog>
  )
  const told = () => [...document.querySelectorAll('[data-slot="announcer"] > *')].map(one => one.textContent)
  const pass = (ms = 400) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)) })

  it('keeps its warning mark at the front, and Review is the one thing to do', async () => {
    const { host, end } = await draw(request('fold 1'))
    const review = host.querySelector<HTMLButtonElement>('[data-slot="approval-review"]')!
    expect(review.dataset['variant']).toBe('default')
    expect(review.parentElement!.firstElementChild!.querySelector('[data-warning]')).not.toBeNull()
    await end()
  })

  it('tells a screen reader of a request once, and of the next one', async () => {
    const words = document.body.appendChild(document.createElement('textarea'))
    words.focus()
    const { render, end } = await draw(request('tell 1'))
    await pass()
    expect(told()).toEqual(['Run this command? pnpm test'])
    // Nothing new for the same request: drawn again, or with its queue counted anew.
    await render(request('tell 1', { queue: '1 of 2' }))
    await pass()
    expect(told()).toEqual(['Run this command? pnpm test'])
    await render(request('tell 2', { subject: 'pnpm build' }))
    await pass()
    expect(told()).toEqual(['Run this command? pnpm test', 'Run this command? pnpm build'])
    await end()
    const again = await draw(request('tell 1'))
    await pass()
    expect(told()).toHaveLength(2)
    await again.end()
  })

  it('tells of the next request where the focus stays on the card of one that was withdrawn, once', async () => {
    const { host, render, end } = await draw(request('stay 1', { focused: true }))
    await pass()
    const card = host.querySelector('[data-slot="approval-card"]')
    expect(document.activeElement).toBe(card)
    const before = told().length
    await render(request('stay 2', { focused: true, subject: 'pnpm build' }))
    await pass()
    expect(document.activeElement).toBe(card)
    expect(told().slice(before)).toEqual(['Run this command? pnpm build'])
    // From one of its buttons the focus comes to the card anew, and reads it.
    await act(async () => host.querySelector<HTMLButtonElement>('[data-part="decision-actions"] button')!.focus())
    await render(request('stay 3', { focused: true, subject: 'pnpm lint' }))
    await pass()
    expect(document.activeElement).toBe(card)
    expect(told().slice(before)).toEqual(['Run this command? pnpm build'])
    await end()
  })

  it('says nothing beside the focus, which reads the card itself', async () => {
    const { end } = await draw(request('tell 3', { focused: true }))
    await pass()
    expect(document.activeElement?.getAttribute('data-slot')).toBe('approval-card')
    expect(told()).toEqual([])
    await end()
  })
})

it('keeps a Team request in its stream and wraps all choices before they can be clipped', async () => {
  const { default: sheet } = await import('./ApprovalDialog.module.css?raw')
  const block = (selector: string) => new RegExp(`\\.${selector} \\{([^}]*)\\}`).exec(sheet)?.[1] ?? ''
  expect(block('docked')).not.toContain('max-height:')
  expect((await import('./DecisionCard.tsx?raw')).default).toMatch(/flex (min-w-0 )?flex-wrap items-center/)
  expect(sheet).toContain(".meta[data-kind='person'] .metaValue")
  expect(sheet).toContain('font-family: inherit')
})

// Blind test round 9, G5: a long file path wrapped inside a word ("Fi / le").
// A wrapped value offers a break after each separator, the label never wraps,
// and the CSS breaks inside a segment only when one is wider than the line.
it('wraps a labelled path after its separators, never inside a word', async () => {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(<ApprovalMeta label="File" wrap>/Users/jane/projects/lantern-drift/README.md</ApprovalMeta>))
  const value = host.querySelector('[data-slot="approval-meta"] span:last-child')!
  expect(value.textContent).toBe('/Users/jane/projects/lantern-drift/README.md')
  expect(value.querySelectorAll('wbr')).toHaveLength(5)
  expect(value.innerHTML).toContain('lantern-drift/<wbr>README.md')
  const css = (await import('./ApprovalDialog.module.css?raw')).default
  expect(css).toMatch(/\.metaLabel \{[^}]*white-space: nowrap/)
  expect(css).toMatch(/\.meta\[data-wrap\] \.metaValue \{[^}]*overflow-wrap: break-word/)
  await act(async () => root.unmount())
  host.remove()
})

it('scrolls a long request inside its evidence and keeps the answers in view', async () => {
  const { default: sheet } = await import('./ApprovalDialog.module.css?raw')
  const rule = (selector: string) => sheet.split(`${selector} {`)[1]?.split('}')[0] ?? ''
  expect(rule('\n.conversation')).not.toContain('overflow-y: auto')
  expect(rule(".conversation [data-part='decision-evidence']")).toContain('overflow-y: auto')
  expect(rule(".conversation [data-part='decision-evidence']")).toContain('min-block-size: 0')
  expect(rule('\n.code')).toContain('max-height:')
  expect(rule('\n.code')).toContain('overflow-y: auto')

  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(() => root.render(
    <ApprovalDialog title="Run this command?" icon={null} focused focusKey="k" actions={actions}>
      <ApprovalCode>{Array.from({ length: 80 }, (_, line) => `echo ${line}`).join('\n')}</ApprovalCode>
    </ApprovalDialog>,
  ))
  const evidence = document.querySelector('[data-part="decision-evidence"]')!
  const answers = document.querySelector('[data-part="decision-actions"]')!
  expect(evidence.contains(answers), 'the answers are not part of what scrolls').toBe(false)
  expect(evidence.parentElement).toBe(answers.parentElement)
  await act(() => root.unmount())
})

// Blind test K13: a grant of access drew a bright one-time Allow that
// outweighed Don't allow. `emphasis="even"` fills no answer.
it.each(['conversation', 'docked'] as const)('keeps refusals and grants in their own groups in the %s approval', async (placement) => {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(() => root.render(
    <ApprovalDialog title="Allow access?" icon={null} focused focusKey="k" actions={actions} emphasis="even" placement={placement}>Review.</ApprovalDialog>,
  ))
  const buttons = [...document.querySelectorAll<HTMLButtonElement>('[data-part="decision-actions"] button')]
  expect(buttons).toHaveLength(2)
  expect(buttons[0]!.parentElement).not.toBe(buttons[1]!.parentElement)
  expect(buttons.every(button => button.dataset.variant === 'secondary')).toBe(true)
  expect(buttons.some(button => button.hasAttribute('data-filled'))).toBe(false)
  await act(() => root.unmount())
})
