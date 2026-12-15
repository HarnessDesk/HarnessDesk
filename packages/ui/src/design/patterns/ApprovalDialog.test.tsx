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
    const surface = document.querySelector<HTMLElement>('[data-slot="dialog-popup"]')
    expect(surface).not.toBeNull()
    expect(document.activeElement).toBe(surface)
    expect(document.querySelector('[aria-label="Choose the safe answer"]')).toBeNull()
    expect(document.querySelectorAll('button')).toHaveLength(2)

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
      { id: 'deny', label: 'Deny', shortcut: 3, placement: 'safe', tone: 'destructive', onSelect: vi.fn() },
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
    expect(document.querySelector('[role="dialog"], [data-slot="dialog-popup"], [data-slot="dialog-overlay"]')).toBeNull()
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

  it('keeps the overlay a dialog: the session view’s surface does not change', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    await act(() => root.render(
      <ApprovalDialog title="Permission" icon={null} focused focusKey="k" actions={actions}>Review.</ApprovalDialog>,
    ))
    expect(document.querySelector('[data-slot="approval-dialog-scope"]')).not.toBeNull()
    expect(document.querySelector('[data-slot="dialog-popup"]')).not.toBeNull()
    expect(document.querySelector('[data-slot="approval-card"]')).toBeNull()
    const scrim = document.querySelector('[data-slot="dialog-overlay"]')!
    expect(scrim.classList.contains('fixed'), 'a tile approval cannot cover the desk or shared composer').toBe(false)
    expect(scrim.classList.contains('absolute')).toBe(true)
    await act(() => root.unmount())
  })
})

it('assigns the overlay its modal edge and the docked approval its card edge', async () => {
  const { default: sheet } = await import('./ApprovalDialog.module.css?raw')
  const block = (selector: string) => new RegExp(`\\.${selector} \\{([^}]*)\\}`).exec(sheet)?.[1] ?? ''
  expect(block('scope')).toContain('--approval-edge-inset: var(--hd-inset-dialog)')
  expect((await import('./DecisionCard.tsx?raw')).default).toContain('p-(--hd-inset-card)')
  expect(block('dialog')).toContain('padding: var(--approval-edge-inset)')
  expect(block('dialog')).toContain('max-height: min(72vh, 720px, 100%)')
})

it('leaves the conversation readable and the menus above it (#2358)', async () => {
  const { default: sheet } = await import('./ApprovalDialog.module.css?raw')
  const block = (selector: string) => new RegExp(`\\.${selector} \\{([^}]*)\\}`).exec(sheet)?.[1] ?? ''
  // Under the menus, so the Inbox opened over a waiting request is not behind it.
  expect(block('scope')).toContain('z-index: var(--hd-z-drawer)')
  // No blur and no pointer on the scrim: the transcript behind stays legible and scrolls.
  expect(block('backdrop')).not.toContain('backdrop-filter')
  expect(block('backdrop')).toContain('pointer-events: none')
  expect(/\.viewport \{[^}]*pointer-events: none/.test(sheet)).toBe(true)
  expect(block('dialog')).toContain('pointer-events: auto')
})

it('keeps an inline chat request in its stream and wraps all choices before they can be clipped', async () => {
  const { default: sheet } = await import('./ApprovalDialog.module.css?raw')
  const block = (selector: string) => new RegExp(`\\.${selector} \\{([^}]*)\\}`).exec(sheet)?.[1] ?? ''
  expect(block('docked')).not.toContain('max-height:')
  expect((await import('./DecisionCard.tsx?raw')).default).toContain('flex flex-wrap items-center')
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

// Blind test S35: a long command scrolled the whole request, Allow and Cancel
// went out of view, and Allow wrapped alone onto a second row. Only the
// evidence scrolls now; the answers stay under it, on one row, equal widths.
it('scrolls a long request inside its evidence and keeps the answers in view on one row', async () => {
  const { default: sheet } = await import('./ApprovalDialog.module.css?raw')
  const rule = (selector: string) => sheet.split(`${selector} {`)[1]?.split('}')[0] ?? ''
  expect(rule('\n.dialog')).toContain('overflow: hidden')
  expect(rule('\n.dialog')).not.toContain('overflow-y: auto')
  expect(rule(".dialog [data-part='decision-evidence']")).toContain('overflow-y: auto')
  expect(rule(".dialog [data-part='decision-evidence']")).toContain('min-height: 0')
  expect(rule(".dialog [data-part='decision-actions']")).toContain('flex: none')
  expect(rule(".dialog [data-part='decision-actions']")).toContain('flex-wrap: nowrap')
  expect(rule('.dialog .action')).toContain('flex: 1 1 0')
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
it('draws every answer alike when a grant of access has no default answer', async () => {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(() => root.render(
    <ApprovalDialog title="Allow access?" icon={null} focused focusKey="k" actions={actions} emphasis="even">Review.</ApprovalDialog>,
  ))
  const buttons = [...document.querySelectorAll<HTMLButtonElement>('[data-part="decision-actions"] button')]
  expect(buttons).toHaveLength(2)
  expect(buttons.every(button => button.dataset.variant === 'outline')).toBe(true)
  expect(buttons.some(button => button.hasAttribute('data-filled'))).toBe(false)
  await act(() => root.unmount())
})
