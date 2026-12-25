import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { runtimeId } from '@harnessdesk/protocol'
import type {
  Library,
  LibraryEntry,
  LibraryIntent,
  LibraryOpResult,
  LibraryPlan,
  ReachState,
} from '@harnessdesk/protocol'

import { libraryWriteToasts } from './LibraryWriteToast'
vi.mock('./LibraryWriteToast', () => ({ libraryWriteToasts: vi.fn() }))
import { StoreProvider } from '../state/context'
import type { AppStore } from '../state/store'
import { ShellProvider } from '../panels/views'
import {
  AuthorDialog,
  ImportDialog,
  PlanDialog,
  ResolveDialog,
  type LibraryColumn,
} from './LibraryActions'

/** The home every `~/…` path in these fixtures hangs off; the page prints them back with the tilde. */
const HOME = '/home/u'

/**
 * The library's verbs.
 *
 * What is under test is the two-step contract, not the markup: nothing is
 * asked of the host but a plan until the person confirms, the confirmation
 * sends back exactly the ops that were previewed, and refusals are shown
 * with their reasons rather than filtered out of the list. The flows that
 * gather input (import, resolve, author) are tested on what they *emit* —
 * intents — because everything after that is the host's word, not theirs.
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const columns: readonly LibraryColumn[] = [
  { id: runtimeId('one'), label: 'First Agent' },
  { id: runtimeId('two'), label: 'Second Agent' },
]

const storeWith = (
  request: (method: string, params: unknown) => Promise<unknown>,
): AppStore =>
  ({
    subscribe: () => () => {},
    getSnapshot: () => ({}),
    transport: { request },
    openDestination: vi.fn(),
  }) as unknown as AppStore

const render = async (store: AppStore, node: React.ReactNode): Promise<void> => {
  await act(async () => {
    root.render(<StoreProvider store={store}>{node}</StoreProvider>)
  })
}

const click = async (button: Element | null | undefined): Promise<void> => {
  expect(button, 'expected a button to click').toBeTruthy()
  await act(async () => {
    ;(button as HTMLButtonElement).click()
  })
}

const buttonNamed = (text: string): HTMLButtonElement | undefined =>
  [...document.body.querySelectorAll('button')].find((one) => one.textContent?.includes(text))

/** A checkbox by its accessible name: the words of the label that names it. */
const checkboxNamed = (name: string): HTMLElement | undefined =>
  [...document.body.querySelectorAll<HTMLElement>('[role="checkbox"]')].find(
    (node) =>
      (node.getAttribute('aria-labelledby') ?? '')
        .split(' ')
        .map((id) => document.getElementById(id)?.textContent ?? '')
        .join(' ') === name && !node.hasAttribute('aria-label'),
  )

const plan = (ops: LibraryPlan['ops']): LibraryPlan => ({ plannedAt: 1, ops })

it('previews before it applies, and applies exactly what was previewed', async () => {
  const ops: LibraryPlan['ops'] = [
    {
      id: 'op-1',
      kind: 'skill',
      name: 'commit',
      action: 'create',
      targetPath: '/home/u/.claude/skills/commit',
      targetRuntime: runtimeId('two'),
      preview: '--- /dev/null\n+++ x\n@@ -0,0 +1,1 @@\n+Body',
      content: 'Body',
      guardDigest: null,
      backup: false,
    },
    {
      id: 'op-2',
      kind: 'skill',
      name: 'commit',
      action: 'refuse',
      targetPath: '/home/u/.codex/skills/commit',
      reason: 'A different copy already sits here.',
      guardDigest: null,
      backup: false,
    },
  ]
  const calls: { method: string; params: unknown }[] = []
  const results: readonly LibraryOpResult[] = [
    { id: 'op-1', outcome: 'done' },
    { id: 'op-2', outcome: 'skipped', detail: 'refused' },
  ]
  const store = storeWith(async (method, params) => {
    calls.push({ method, params })
    if (method === 'library/plan') return plan(ops)
    if (method === 'library/apply') return results
    throw new Error(`unexpected ${method}`)
  })
  const applied = vi.fn()
  const intents: readonly LibraryIntent[] = [
    { kind: 'installSkill', name: 'commit', sourcePath: '/s', targetRuntime: runtimeId('two') },
  ]
  await render(
    store,
    <PlanDialog title="Install commit" intents={intents} columns={columns} onClose={() => {}} onApplied={applied} />,
  )

  // The refusal is on screen with its reason, and only one change is offered.
  expect(document.body.textContent).toContain('A different copy already sits here.')
  expect(document.body.textContent).toContain('1 change, previewed below')
  expect(calls.map((one) => one.method)).toEqual(['library/plan'])

  expect(document.body.textContent).toContain(ops[0]!.targetPath)
  buttonNamed('Apply 1 change')!.focus()
  await click(buttonNamed('Apply 1 change'))
  expect(document.activeElement).toBe(buttonNamed('Close'))
  expect(calls.map((one) => one.method)).toEqual(['library/plan', 'library/apply'])
  expect((calls[1]?.params as { ops: unknown }).ops).toEqual(ops)
  expect(applied).toHaveBeenCalledOnce()
  expect(libraryWriteToasts).toHaveBeenLastCalledWith(ops, results, expect.any(Function), expect.any(Function))
  vi.mocked(libraryWriteToasts).mock.calls.at(-1)![2]()
  expect(store.openDestination).toHaveBeenCalledWith({ kind: 'library', section: 'changes' })
  expect(document.body.querySelector('[data-testid="apply-summary"]')?.textContent).toContain(
    '1 change made, 1 skipped. Installed for Second Agent.',
  )
})

it('says that importing needs a second runtime, with the way to add one, where there is only one (#2933)', async () => {
  const library: Library = { generatedAt: 1, home: HOME, runtimes: [runtimeId('one')], locations: [], entries: [], gaps: [] }
  const onClose = vi.fn(), openAddRuntime = vi.fn()
  await render(storeWith(async () => null), (
    <ShellProvider actions={{ chooseProject: () => {}, signIn: () => {}, openUsage: () => {}, openRuntimes: () => {}, openAddRuntime, openAgents: () => {}, reviewImports: () => {} }}>
      <ImportDialog library={library} columns={columns.slice(0, 1)} onClose={onClose} onPlan={() => {}} />
    </ShellProvider>
  ))
  expect(document.body.textContent).toContain('Importing needs two runtimes, and only First Agent is added.')
  expect(document.body.querySelector('[role="radiogroup"]'), 'nothing to choose is not offered').toBeNull()
  expect(buttonNamed('Preview')).toBeUndefined()
  await click(buttonNamed('Add a runtime'))
  expect(onClose).toHaveBeenCalledOnce()
  expect(openAddRuntime).toHaveBeenCalledOnce()
})

it('puts the import explanation in the dialog head and gives agent marks their own title-line gap', async () => {
  const columns: readonly LibraryColumn[] = [
    { id: runtimeId('one'), label: 'Agent One', info: { id: 'agent-one', presentation: { name: 'Agent One' } } },
    { id: runtimeId('two'), label: 'Agent Two', info: { id: 'agent-two', presentation: { name: 'Agent Two' } } },
  ]
  const library: Library = {
    generatedAt: 1,
    home: HOME,
    runtimes: columns.map(column => column.id),
    locations: [],
    entries: [],
    gaps: [],
  }
  await render(storeWith(async () => null), <ImportDialog library={library} columns={columns} onClose={() => {}} onPlan={() => {}} />)

  const head = document.body.querySelector('[data-slot="dialog-head"]')!
  expect(head.querySelector('[data-slot="dialog-description"]')?.textContent).toBe(
    'Choose a source and destination runtime. Nothing changes until you confirm the preview.',
  )
  const firstChoice = document.body.querySelector('[role="radiogroup"] [role="radio"] [data-slot="choice-title"]') as HTMLElement
  expect(firstChoice.firstElementChild?.className).toContain('items-center')
  expect(firstChoice.firstElementChild?.className).toContain('gap-2')
  expect(firstChoice.querySelector('svg')).toBeTruthy()
  expect(firstChoice.textContent).toContain('Agent One')
  const body = document.body.querySelector('[data-slot="modal-dialog-body"]')!
  const search = body.querySelector('[aria-label="Search imports"]')!
  expect(body.querySelector('input')).toBe(search)
  expect(body.firstElementChild?.contains(search)).toBe(true)
  expect(body.textContent).not.toContain('Nothing changes until a preview is confirmed.')
})

it('a failed op wears its reason after apply; the batch reports per op', async () => {
  const ops: LibraryPlan['ops'] = [
    {
      id: 'op-1',
      kind: 'skill',
      name: 'a',
      action: 'create',
      targetPath: '/t/a',
      content: 'x',
      guardDigest: null,
      backup: false,
    },
    {
      id: 'op-2',
      kind: 'skill',
      name: 'b',
      action: 'create',
      targetPath: '/t/b',
      content: 'x',
      guardDigest: null,
      backup: false,
    },
  ]
  const store = storeWith(async (method) => {
    if (method === 'library/plan') return plan(ops)
    return [
      { id: 'op-1', outcome: 'failed', detail: 'The target changed since the preview.' },
      { id: 'op-2', outcome: 'done' },
    ]
  })
  await render(
    store,
    <PlanDialog title="Install" intents={[]} columns={columns} onClose={() => {}} onApplied={() => {}} />,
  )
  await click(buttonNamed('Apply 2 changes'))
  expect(document.body.textContent).toContain('The target changed since the preview.')
  expect(document.body.querySelector('[role="alert"]')?.textContent).toContain(
    'The target changed since the preview.',
  )
  expect(document.body.querySelector('[data-testid="apply-summary"]')?.textContent).toContain(
    '1 change made, 1 failed.',
  )
})

it('marks each operation in its name\u2019s role: a pending ring to run, a check once done, the warning ink when it fails', async () => {
  const op = (id: string, name: string): LibraryPlan['ops'][number] => ({
    id, kind: 'skill', name, action: 'create', targetPath: `/t/${name}`, content: 'x', guardDigest: null, backup: false,
  })
  const store = storeWith(async (method) => {
    if (method === 'library/plan') return plan([op('op-1', 'a'), op('op-2', 'b')])
    return [
      { id: 'op-1', outcome: 'done' },
      { id: 'op-2', outcome: 'failed', detail: 'The target changed since the preview.' },
    ]
  })
  await render(store, <PlanDialog title="Install" intents={[]} columns={columns} onClose={() => {}} onApplied={() => {}} />)
  const marks = (): HTMLElement[] => [...document.body.querySelectorAll<HTMLElement>('[role="listitem"] [data-mark]')]
  expect(marks().map((mark) => mark.dataset['role'])).toEqual(['row', 'row'])
  expect(marks().map((mark) => mark.querySelector('svg')?.classList.contains('lucide-circle'))).toEqual([true, true])
  expect(marks().map((mark) => mark.dataset['tone'] ?? mark.dataset['ink'])).toEqual(['muted', 'muted'])

  await click(buttonNamed('Apply 2 changes'))
  const [done, failed] = marks()
  expect(done?.dataset['tone']).toBe('success')
  expect(done?.querySelector('svg')?.classList.contains('lucide-check')).toBe(true)
  expect(failed?.dataset['tone']).toBe('warning')
  expect(failed?.querySelector('svg')?.classList.contains('lucide-x')).toBe(true)
})

const entryWith = (
  name: string,
  states: readonly ReachState[],
  over: Partial<LibraryEntry> = {},
): LibraryEntry => ({
  kind: 'skill',
  name,
  title: null,
  description: null,
  copies: [
    {
      path: `/home/u/.codex/skills/${name}`,
      scope: 'user',
      readBy: [runtimeId('one')],
      hollow: false,
      digest: 'abc',
      readOnly: false,
    },
  ],
  reach: states.map((state, index) => ({
    runtime: runtimeId(index === 0 ? 'one' : 'two'),
    state,
    basis: 'scanned' as const,
  })),
  ...over,
})

const libraryWith = (entries: readonly LibraryEntry[]): Library => ({
  generatedAt: 1,
  home: HOME,
  runtimes: [runtimeId('one'), runtimeId('two')],
  // A location row per agent and kind, as a real scan always carries: the
  // import dialog only offers targets the table knows how to write to.
  locations: (['one', 'two'] as const).flatMap((id) =>
    (['skill', 'mcp'] as const).map((kind) => ({
      runtime: runtimeId(id),
      kind,
      path: kind === 'skill' ? `/home/u/.${id}/skills` : `/home/u/.${id}.json`,
      scope: 'user' as const,
      scanned: true,
      exists: true,
      readOnly: false,
    })),
  ),
  entries: [...entries],
  gaps: [],
})

it('import offers what the source loads and the target lacks, as intents', async () => {
  const value = libraryWith([
    entryWith('carried', ['reaches', 'absent']),
    entryWith('everywhere', ['reaches', 'reaches']),
    entryWith('stranded', ['reaches', 'unscanned']),
  ])
  const onPlan = vi.fn()
  await render(
    storeWith(async () => ({})),
    <ImportDialog library={value} columns={columns} onClose={() => {}} onPlan={onPlan} />,
  )

  await click(
    [...document.body.querySelectorAll('[role="radio"]')].find((one) => one.textContent === 'First Agent'),
  )
  const intoSecond = [...document.body.querySelectorAll('[role="radio"]')].filter(
    (one) => one.textContent === 'Second Agent',
  )
  await click(intoSecond[intoSecond.length - 1])

  // What already reaches everywhere is not a candidate.
  expect(document.body.textContent).toContain('carried')
  expect(document.body.textContent).toContain('stranded')
  expect(document.body.textContent).not.toContain('everywhere')

  await click(buttonNamed('Preview 2 imports'))
  expect(onPlan).toHaveBeenCalledOnce()
  const intents = onPlan.mock.calls[0]?.[1] as readonly LibraryIntent[]
  expect(intents).toEqual([
    {
      kind: 'installSkill',
      name: 'carried',
      sourcePath: '/home/u/.codex/skills/carried',
      targetRuntime: runtimeId('two'),
    },
    {
      kind: 'installSkill',
      name: 'stranded',
      sourcePath: '/home/u/.codex/skills/stranded',
      targetRuntime: runtimeId('two'),
    },
  ])
})

it('a deselected candidate stays home', async () => {
  const value = libraryWith([
    entryWith('carried', ['reaches', 'absent']),
    entryWith('stranded', ['reaches', 'absent']),
  ])
  const onPlan = vi.fn()
  await render(
    storeWith(async () => ({})),
    <ImportDialog library={value} columns={columns} onClose={() => {}} onPlan={onPlan} />,
  )
  await click(
    [...document.body.querySelectorAll('[role="radio"]')].find((one) => one.textContent === 'First Agent'),
  )
  const intoSecond = [...document.body.querySelectorAll('[role="radio"]')].filter(
    (one) => one.textContent === 'Second Agent',
  )
  await click(intoSecond[intoSecond.length - 1])
  // A checkbox: these rows are items picked out of a list, not settings that
  // take effect where they stand.
  await click(checkboxNamed('carried'))
  await click(buttonNamed('Preview 1 import'))
  const intents = onPlan.mock.calls[0]?.[1] as readonly LibraryIntent[]
  expect(intents.map((one) => one.name)).toEqual(['stranded'])
})

it('resolving makes the person pick the winner, then syncs the rest', async () => {
  const entry = entryWith('split', ['differs', 'reaches'], {
    copies: [
      {
        path: '/home/u/.codex/skills/split',
        scope: 'user',
        readBy: [runtimeId('one')],
        hollow: false,
        digest: 'aaa',
        readOnly: false,
      },
      {
        path: '/home/u/.claude/skills/split',
        scope: 'user',
        readBy: [runtimeId('two')],
        hollow: false,
        digest: 'bbb',
        readOnly: false,
      },
      {
        path: '/home/u/.agents/skills/split',
        scope: 'user',
        readBy: [],
        hollow: true,
        digest: null,
        readOnly: false,
      },
    ],
  })
  const onPlan = vi.fn()
  await render(
    storeWith(async () => ({})),
    <ResolveDialog entry={entry} columns={columns} onClose={() => {}} onPlan={onPlan} />,
  )

  const preview = buttonNamed('Preview the resolution')
  expect(preview?.disabled, 'no winner picked yet').toBe(true)

  await click(
    [...document.body.querySelectorAll('[role="radio"]')].find((one) =>
      one.textContent?.includes('/home/u/.codex/skills/split'),
    ),
  )
  await click(buttonNamed('Preview the resolution'))
  const intents = onPlan.mock.calls[0]?.[1] as readonly LibraryIntent[]
  expect(intents).toEqual([
    {
      kind: 'syncSkill',
      name: 'split',
      sourcePath: '/home/u/.codex/skills/split',
      targetPaths: ['/home/u/.claude/skills/split'],
    },
    { kind: 'removeCopy', name: 'split', path: '/home/u/.agents/skills/split' },
  ])
})

it('authoring composes the frontmatter and refuses a name that cannot be a directory', async () => {
  const onPlan = vi.fn()
  await render(
    storeWith(async () => ({})),
    <AuthorDialog columns={columns} onClose={() => {}} onPlan={onPlan} />,
  )
  const inputs = [...document.body.querySelectorAll('input')]
  const textarea = document.body.querySelector('textarea')

  await act(async () => {
    const setInput = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    const setArea = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
    setInput?.call(inputs[0], 'Release Notes')
    inputs[0]?.dispatchEvent(new Event('input', { bubbles: true }))
    setInput?.call(inputs[1], 'Writes the release notes')
    inputs[1]?.dispatchEvent(new Event('input', { bubbles: true }))
    setArea?.call(textarea, 'Read the changelog, write the notes.')
    textarea?.dispatchEvent(new Event('input', { bubbles: true }))
  })
  // Several agents at once, so a checkbox per agent: visible before it is
  // ticked, and nothing is installed until the preview is confirmed.
  // Each is named by its label's visible words — the agent's name — in the
  // group its legend names; a role query by name finds it.
  await click(checkboxNamed('Second Agent'))
  // The agents are one group, announced by its legend.
  const group = [...document.body.querySelectorAll('[role="group"]')].find(
    (one) => document.getElementById(one.getAttribute('aria-labelledby') ?? '')?.textContent === 'Install for',
  )
  expect(group, 'Install for should be a fieldset named by its legend').toBeTruthy()
  expect(group?.querySelectorAll('[data-slot="checkbox"]').length).toBe(columns.length)
  await click(buttonNamed('Preview the install'))

  expect(onPlan).toHaveBeenCalledOnce()
  const intents = onPlan.mock.calls[0]?.[1] as readonly LibraryIntent[]
  expect(intents).toEqual([
    {
      kind: 'authorSkill',
      name: 'release-notes',
      content:
        '---\nname: release-notes\ndescription: Writes the release notes\n---\n\nRead the changelog, write the notes.\n',
      targetRuntimes: [runtimeId('two')],
    },
  ])
})

it('the import direction can be reversed on a machine with exactly two agents', async () => {
  /*
   * The deadlock this fixes. Each picker used to grey out whatever the other
   * one held, which reads as "not that one" and works — until there are only
   * two agents. Then From holds A with B greyed, To holds B with A greyed,
   * pressing the one already chosen is ignored (that is what stops a stray
   * click emptying a picker), and no press anywhere reverses the direction.
   * Somebody with Claude and Cursor could import one way and never the other.
   */
  const value = libraryWith([entryWith('carried', ['reaches', 'absent'])])
  const onPlan = vi.fn()
  await render(
    storeWith(async () => ({})),
    <ImportDialog library={value} columns={columns} onClose={() => {}} onPlan={onPlan} />,
  )
  const picks = () => [...document.body.querySelectorAll('[role="radio"]')]
  const side = (name: string, which: 0 | 1): Element => {
    const hit = picks().filter((one) => one.textContent === name)[which]
    expect(hit, `no ${which === 0 ? 'From' : 'To'} option named ${name}`).toBeTruthy()
    return hit as Element
  }
  const from = (name: string) => side(name, 0)
  const into = (name: string) => side(name, 1)

  await click(from('First Agent'))
  await click(into('Second Agent'))
  expect(buttonNamed('Preview 1 import')).toBeTruthy()

  // Nothing is disabled — every option in both pickers is pressable.
  expect(picks().every((one) => !(one as HTMLButtonElement).disabled)).toBe(true)

  // Press the agent the other side is holding: the pair reverses rather than
  // colliding, which is the plainest way to say "the other direction".
  await click(from('Second Agent'))
  expect(from('Second Agent').getAttribute('aria-checked')).toBe('true')
  expect(into('First Agent').getAttribute('aria-checked')).toBe('true')

  // And it is a real direction, not just two highlights: the plan now goes
  // the other way. The copy has to belong to the *source* — an import from
  // Second Agent carries the copy Second Agent reads, never some other
  // agent's copy of the same name.
  const reversed = libraryWith([
    entryWith('carried', ['absent', 'reaches'], {
      copies: [
        {
          path: '/home/u/.claude/skills/carried',
          scope: 'user',
          readBy: [runtimeId('two')],
          hollow: false,
          digest: 'abc',
          readOnly: false,
        },
      ],
    }),
  ])
  await render(
    storeWith(async () => ({})),
    <ImportDialog library={reversed} columns={columns} onClose={() => {}} onPlan={onPlan} />,
  )
  await click(
    [...document.body.querySelectorAll('[role="radio"]')].filter(
      (one) => one.textContent === 'Second Agent',
    )[0],
  )
  await click(
    [...document.body.querySelectorAll('[role="radio"]')].filter(
      (one) => one.textContent === 'First Agent',
    )[1],
  )
  // Every candidate is included until somebody says otherwise, so there is
  // nothing to tick — press the confirm.
  await click(buttonNamed('Preview 1 import'))
  const intents = onPlan.mock.calls[0]?.[1] as readonly LibraryIntent[]
  expect(
    intents.map((one) => ('targetRuntime' in one ? one.targetRuntime : null)),
  ).toEqual([runtimeId('one')])
})



it('E6 import composes dialog slots without a title icon and gives search a glyph', async () => {
  await render(storeWith(async () => ({})), <ImportDialog library={libraryWith([])} columns={columns} onClose={() => {}} onPlan={() => {}} />)
  const dialog = document.body.querySelector('[role="dialog"]')!
  const head = dialog.querySelector('[data-slot="dialog-head"]')!
  expect(head.querySelector('h2 svg')).toBeNull()
  expect(head.querySelectorAll('svg')).toHaveLength(1) // Close only.
  expect(head.querySelector('[aria-label="Close"]')).not.toBeNull()
  const body = dialog.querySelector('[data-slot="modal-dialog-body"]')!
  expect(body.querySelector('[aria-label="Search imports"]')).not.toBeNull()
  expect(body.querySelector('[data-slot="search"] svg')).not.toBeNull()
  expect(body.querySelector('[aria-label="Import from"]')).not.toBeNull()
  expect(body.querySelector('[aria-label="Import into"]')).not.toBeNull()
  expect(dialog.querySelector('[data-slot="dialog-subhead"]')).toBeNull()
  expect([...dialog.querySelectorAll('[data-slot="dialog-footer"] button')].map(button => button.textContent)).toEqual(['Preview', 'Cancel'])
})


const updateOp = (over: Partial<LibraryPlan['ops'][number]> = {}): LibraryPlan['ops'][number] => ({
  id: 'update', kind: 'skill', name: 'code-review', action: 'update', targetPath: '/home/jane/.alpha/skills/code-review', targetRuntime: runtimeId('one'),
  sourcePath: '/home/jane/.harnessdesk/library/sources/review', origin: { url: 'https://github.com/acme-dev/skills', ref: 'main', commit: 'abcdef1234', path: 'review', bundle: 'bundle' },
  replaceBundle: true, guardDigest: 'old', backup: false,
  preview: '--- SKILL.md\n+++ SKILL.md\n@@ -1 +1 @@\n-Old definition\n+New definition',
  files: [
    { path: 'SKILL.md', bytes: 120, runnable: false, binary: false, reason: null, change: 'changed' },
    { path: 'scripts/check.sh', bytes: 42, runnable: true, binary: false, reason: 'starts with #!', change: 'added' },
    { path: 'scripts/old.sh', bytes: 30, runnable: true, binary: false, reason: 'starts with #!', change: 'removed' },
  ], ...over,
})
const mountUpdatePlan = async (ops: LibraryPlan['ops']) => {
  const applied = vi.fn()
  const request = vi.fn(async (method: string) => method === 'library/plan' ? plan(ops) : method === 'library/source/file' ? { text: '#!/bin/sh\n# New script', truncated: false } : ops.map(op => ({ id: op.id, outcome: 'done' })))
  await render(storeWith(request), <PlanDialog title="Update code-review" intents={[]} columns={columns} onClose={() => {}} onApplied={applied} />)
  return { request, applied }
}
it('reviews Added, Changed and Removed files, reads only incoming bytes and opens the definition diff by default', async () => {
  const { request } = await mountUpdatePlan([updateOp()])
  expect(document.body.textContent).toContain('Changed · 120 B')
  expect(document.body.textContent).toContain('Added · 42 B')
  expect(document.body.textContent).toContain('Removed · 30 B')
  expect(document.body.querySelector('[aria-expanded="true"]')).toBeTruthy()
  expect(document.body.textContent).toContain('New definition')
  expect([...document.body.querySelectorAll('button')].filter(b => b.textContent === 'Read')).toHaveLength(1)
  await click(buttonNamed('Read'))
  expect(request).toHaveBeenCalledWith('library/source/file', { sourcePath: '/home/jane/.harnessdesk/library/sources/review', path: 'scripts/check.sh' })
  expect(document.body.textContent).toContain('# New script')
  expect(document.body.textContent).not.toMatch(/backed up/i)
})
it('shows an edited-copy reason once above the files, verbatim, and backs up only when planned', async () => {
  const reason = 'This copy has been edited since install; the edited copy is backed up before replacement.'
  await mountUpdatePlan([updateOp({ action: 'replace', backup: true, reason })])
  expect(document.body.textContent?.split(reason)).toHaveLength(2)
  const text = document.body.textContent!
  expect(text.indexOf(reason)).toBeLessThan(text.indexOf('SKILL.md'))
  expect(text).toContain('The current copy is backed up before this happens.')
})
it.each(['added', 'changed'] as const)('requires acknowledgement for a %s script and sends it only on operations that need it', async change => {
  const incoming = updateOp({ files: [{ path: 'run.sh', bytes: 20, runnable: true, binary: false, reason: 'starts with #!', change }] })
  const removed = updateOp({ id: 'removed', files: [{ path: 'old.sh', bytes: 20, runnable: true, binary: false, reason: 'starts with #!', change: 'removed' }] })
  const { request } = await mountUpdatePlan([incoming, removed])
  expect(buttonNamed('Apply 2 changes')?.disabled).toBe(true)
  await click(checkboxNamed('I read the file that can run'))
  expect(buttonNamed('Apply 2 changes')?.disabled).toBe(false)
  await click(buttonNamed('Apply 2 changes'))
  expect(request).toHaveBeenCalledWith('library/apply', { ops: [{ ...incoming, acknowledged: true }, removed] })
})
it('a removed script alone needs no acknowledgement, no Read and no backup claim', async () => {
  const op = updateOp({ files: [{ path: 'old.sh', bytes: 20, runnable: true, binary: false, reason: 'starts with #!', change: 'removed' }] })
  const { request } = await mountUpdatePlan([op])
  expect(document.body.querySelector('[role="checkbox"]')).toBeNull()
  expect(buttonNamed('Read')).toBeUndefined()
  expect(buttonNamed('Apply 1 change')?.disabled).toBe(false)
  expect(document.body.textContent).not.toMatch(/backed up/i)
  await click(buttonNamed('Apply 1 change'))
  expect(request).toHaveBeenCalledWith('library/apply', { ops: [op] })
})

it('opens every update definition diff and leaves each independently collapsible', async () => {
  await mountUpdatePlan([updateOp(), updateOp({ id: 'second', name: 'another', preview: '--- SKILL.md\n+++ SKILL.md\n@@ -1 +1 @@\n-Old\n+Second definition' })])
  expect(document.body.querySelectorAll('[aria-expanded="true"]')).toHaveLength(2)
  expect(document.body.textContent).toContain('New definition')
  expect(document.body.textContent).toContain('Second definition')
  await click([...document.body.querySelectorAll('button')].find(b => b.getAttribute('aria-expanded') === 'true'))
  expect(document.body.querySelectorAll('[aria-expanded="true"]')).toHaveLength(1)
})

it('says an update refusal reason once above its file list', async () => {
  const reason = 'The installed copy changed while the update was being planned.'
  await mountUpdatePlan([updateOp({ action: 'refuse', reason })])
  expect(document.body.textContent?.split(reason)).toHaveLength(2)
  expect(document.body.textContent!.indexOf(reason)).toBeLessThan(document.body.textContent!.indexOf('SKILL.md'))
})
