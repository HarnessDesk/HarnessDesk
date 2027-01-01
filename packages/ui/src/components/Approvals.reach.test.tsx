import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { sessionKey, type Approval, type RuntimeId, type RuntimeInfo, type Session, type SessionSummary } from '@harnessdesk/protocol'

import { approvalDoor } from '../lib/needs-you'
import { requestReach } from '../lib/request-reach'
import { PaneProvider, StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { Approvals } from './Approvals'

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

const RUNTIME = 'agent-a' as unknown as RuntimeId
const SESSION = 'session-1'
const KEY = sessionKey(RUNTIME, SESSION)
const HOME = '/Users/jane'
const MAIN = '/Users/jane/code/widgets'
const TREE = '/Users/jane/trees/widgets-fix'

const info = { id: RUNTIME, name: 'Agent A', capabilities: {}, presentation: { name: 'Agent A' } } as unknown as RuntimeInfo
const PANE = 'pane-1' as never

const session = (over: Partial<Session> = {}): Session => ({ id: SESSION, runtime: RUNTIME, cwd: TREE, turns: [], ...over }) as unknown as Session
const row = (over: Partial<SessionSummary>): SessionSummary =>
  ({ id: SESSION, runtime: RUNTIME, cwd: TREE, repo: { root: MAIN, worktree: true }, ...over }) as unknown as SessionSummary

/** What the host lists for the conversation's folder: every checkout of its repository. */
let checkouts: readonly string[] | null
const checkoutsOf = vi.fn(async (_folder: string) => checkouts)
beforeEach(() => { checkouts = [MAIN, TREE]; checkoutsOf.mockClear() })

const snapshotOf = (approval: Approval, extra: Partial<AppSnapshot> = {}): AppSnapshot => ({
  ...emptySnapshot(),
  home: HOME,
  sessions: new Map([[KEY, session()]]),
  history: [row({})],
  status: 'open',
  activeRuntime: RUNTIME,
  runtimes: [info],
  approvals: [{ key: KEY, approval }],
  layout: { ...emptySnapshot().layout, focused: PANE },
  workbench: { ...emptySnapshot().workbench, main: { ...emptySnapshot().workbench.main, focused: PANE }, focus: null },
  ...extra,
})

const mount = async (approval: Approval, extra: Partial<AppSnapshot> = {}): Promise<string> => {
  const snapshot = snapshotOf(approval, extra)
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, respondToApproval: vi.fn(async () => undefined), checkoutsOf } as unknown as AppStore
  // A window has one store for its life: each mount here has its own tree.
  act(() => root.unmount())
  root = createRoot(container)
  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        <PaneProvider scope={{ paneId: PANE, view: { kind: 'conversation', session: KEY }, sessionKey: KEY }}>
          <Approvals />
        </PaneProvider>
      </StoreProvider>,
    )
  })
  return document.body.textContent ?? ''
}

const ask = (approval: Partial<Approval> & Pick<Approval, 'type'>): Approval =>
  ({ id: 'ask-1', sessionId: SESSION, requestedAt: 1, options: [{ id: 'allow', label: 'Allow', intent: 'approve' }], ...approval }) as Approval

const command = (line: string, cwd = TREE): Approval => ask({ type: 'command', command: line, cwd, actions: [] } as never)

/** The entries under one of the card's two list labels. */
const listed = (label: string): string[] => {
  const name = [...document.querySelectorAll('[data-slot="approval-permission-list"]')]
    .find(list => list.previousElementSibling?.textContent === label)
  return name ? [...name.querySelectorAll('li')].map(item => item.textContent ?? '') : []
}

describe('an approval that reaches past the project', () => {
  it('names a path outside itself, from the home folder', async () => {
    await mount(command('cat ../../outside/notes.txt'))
    expect(listed('Outside the project')).toEqual(['~/outside/notes.txt'])
  })

  it('names the host of an address, and never its password', async () => {
    const text = await mount(command('curl https://jane:hunter2@example.com/a'))
    expect(listed('Network')).toEqual(['example.com'])
    expect(listed('Network').join()).not.toContain('hunter2')
    expect(text).toContain('Network')
  })

  it('counts every checkout of the conversation\u2019s repository and its linked folders, however little the sidebar lists', async () => {
    await mount(command(`cat ${MAIN}/a ${TREE}/b /Users/jane/trees/other/c /Users/jane/linked/d`), {
      sessions: new Map([[KEY, session({ settings: { cwd: TREE, model: 'm', projectRoots: ['/Users/jane/linked'] } })]]),
      history: [], workspaces: [], worktrees: [],
    })
    expect(listed('Outside the project')).toEqual(['~/trees/other/c'])
    checkouts = [MAIN, TREE, '/Users/jane/trees/other']
    await mount({ ...command(`cat /Users/jane/trees/other/c`), id: 'ask-2' as never })
    expect(listed('Outside the project')).toEqual([])
    expect(checkoutsOf).toHaveBeenCalledWith(TREE)
  })

  it('takes nothing about the project from the folder open in front', async () => {
    checkouts = [MAIN]
    await mount(command('cat /Users/jane/other/a'), {
      workspace: { path: '/Users/jane/other', name: 'other', lastOpenedAt: 1 } as never,
      worktrees: [{ path: '/Users/jane/other', isMain: true }, { path: TREE, isMain: false }] as never,
    })
    expect(listed('Outside the project')).toEqual(['~/other/a'])
  })

  it('marks no path while the project is not known, and still names the host', async () => {
    checkouts = null
    const text = await mount(command('cat /etc/hosts && curl https://example.com', '/Users/jane/elsewhere'))
    expect(listed('Outside the project')).toEqual([])
    expect(listed('Network')).toEqual(['example.com'])
    expect(text).not.toMatch(/outside/i)
  })

  it('takes a folder in no repository as the whole project', async () => {
    checkouts = []
    await mount(command(`cat ${TREE}/a ${MAIN}/b`), { history: [] })
    expect(listed('Outside the project')).toEqual(['~/code/widgets/b'])
  })

  it('knows no project when the host lists no checkout of a conversation its record puts in git', async () => {
    checkouts = []
    for (const extra of [
      { sessions: new Map([[KEY, session({ git: { branch: 'fix' } as never })]]), history: [] },
      { history: [row({ repo: null, worktree: { path: TREE, branch: 'fix', state: 'present' } })] },
      { history: [row({ repo: null, git: { branch: 'fix' } as never })] },
    ]) {
      await mount(command(`cat ${MAIN}/a /opt/b`), extra)
      expect(listed('Outside the project')).toEqual([])
    }
  })

  it('waits for the answer to each request\u2019s own question, and marks no path when it fails', async () => {
    const LATER = '/Users/jane/trees/later'
    await mount(command(`cat ${LATER}/a /opt/b`))
    expect(listed('Outside the project')).toEqual(['~/trees/later/a', '/opt/b'])
    // The next request: nothing is said from the answer before, which did not hold a checkout made since.
    let answer: (folders: readonly string[]) => void = () => {}
    checkoutsOf.mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
    await mount({ ...command(`cat ${LATER}/a /opt/b`), id: 'ask-2' as never })
    expect(listed('Outside the project')).toEqual([])
    await act(async () => answer([MAIN, TREE, LATER]))
    expect(listed('Outside the project')).toEqual(['/opt/b'])
    checkouts = null
    await mount({ ...command('cat /opt/b'), id: 'ask-3' as never })
    expect(listed('Outside the project')).toEqual([])
    expect(checkoutsOf).toHaveBeenCalledTimes(3)
  })

  it('reads a request once, not again with every update of the conversation', () => {
    const approval = ask({ type: 'permission', summary: 'Read notes', itemId: 'call-1' } as never)
    const args = { file_path: '/opt/a' }
    const at = (status: string, text: string) => snapshotOf(approval, {
      sessions: new Map([[KEY, session({ turns: [{ id: 't', items: [
        { id: 'call-1', type: 'toolCall', tool: 'Read a', source: { kind: 'builtin' }, args, status },
        { id: 'm', type: 'assistantMessage', text },
      ] }] as never })]]),
    })
    const project = [MAIN, TREE]
    const first = requestReach(at('inProgress', 'a'), KEY, approval, project)
    expect(first.outside).toEqual(['/opt/a'])
    expect(requestReach(at('completed', 'ab'), KEY, approval, project)).toBe(first)
    expect(requestReach(at('completed', 'ab'), KEY, approval, [MAIN, TREE, '/opt'])).not.toBe(first)
  })

  it('reads an entry the agent sent with a scheme as every other address', async () => {
    const text = await mount(ask({ type: 'permission', summary: 'Wider access', network: [
      'https://evil.example.net\\@example.com', 'jane:12\\ab@example.com', 'https://jane:pa/ss@example.org', 'wss://jane:hunter2@example.org', 'wss://live.example.org', 'https://api.example.com/v1',
    ] } as never))
    expect(listed('Network')).toEqual(['address', 'address', 'address', 'address', 'wss://live.example.org', 'api.example.com'])
    expect(text).not.toContain('hunter2')
    expect(listed('Network')).not.toContain('example.com')
  })

  it('shows every host and every folder, also the ones the agent sent', async () => {
    const hosts = Array.from({ length: 9 }, (_, at) => `h${at}.example.com`)
    const paths = Array.from({ length: 9 }, (_, at) => `/opt/x${at}`)
    await mount(ask({ type: 'permission', summary: 'Wider access', network: hosts, filesystem: paths } as never))
    expect(listed('Network')).toEqual(hosts)
    expect(listed('Outside the project')).toEqual(paths)
    await mount(command(`cat ${paths.join(' ')} && curl ${hosts.join(' ')}`))
    expect(listed('Outside the project')).toEqual(paths)
    expect(listed('Network')).toEqual(hosts)
  })

  it('shows only the host of a network entry the agent sent with a user or a password', async () => {
    const text = await mount(ask({ type: 'permission', summary: 'Wider access', network: ['jane:hunter2@example.com', 'https://jane:pa/ss@example.org/x', 'tok@example.net:8443'] } as never))
    expect(listed('Network')).toEqual(['example.com', 'address', 'example.net'])
    expect(text).not.toContain('hunter2')
  })

  it('says nothing about a request it cannot read, and nothing about staying inside', async () => {
    const text = await mount(command('cat notes.txt'))
    expect(document.querySelector('[data-slot="approval-permission-list"]')).toBeNull()
    expect(text).not.toMatch(/inside|outside|network/i)
  })

  it('marks a command folder outside where the folder is named, once', async () => {
    await mount(command('ls', '/Users/jane/elsewhere'))
    const meta = document.querySelector('[data-slot="approval-meta"][data-kind="folder"]')
    expect(meta?.textContent).toBe('outside the project, in~/elsewhere')
    expect(listed('Outside the project')).toEqual([])
  })

  it('says a command runs outside also for a permission request that does not carry its line', async () => {
    const approval = ask({ type: 'permission', asks: 'command', summary: 'Run a long command', cwd: '/Users/jane/elsewhere' } as never)
    await mount(approval)
    expect(document.querySelector('[data-slot="approval-meta"][data-kind="folder"]')?.textContent).toBe('outside the project, in~/elsewhere')
  })

  it('reads a file tool\u2019s path from the row the request belongs to', async () => {
    await mount(ask({ type: 'permission', summary: 'Read ../../outside/notes.txt', itemId: 'call-1' } as never), {
      sessions: new Map([[KEY, session({ turns: [{ id: 't', items: [{ id: 'call-1', type: 'toolCall', tool: 'Read notes.txt', source: { kind: 'builtin' }, args: { file_path: '../../outside/notes.txt' }, status: 'inProgress' }] }] as never })]]),
    })
    expect(listed('Outside the project')).toEqual(['~/outside/notes.txt'])
  })

  it('names the files of a file change', async () => {
    await mount(ask({ type: 'fileChange', changes: [{ path: '/opt/x/a.txt', kind: { type: 'add' }, diff: '' }] } as never))
    expect(listed('Outside the project')).toEqual(['/opt/x/a.txt'])
  })

  it('says a path or a host the agent sent once, and moves an outside one under its own label', async () => {
    await mount(ask({
      type: 'permission', summary: 'Wider access',
      filesystem: ['/opt/x', `${TREE}/out`, 'all files'], network: ['example.com:8443', 'Network access'],
    } as never))
    expect(listed('Filesystem')).toEqual([`${TREE}/out`, 'all files'])
    expect(listed('Outside the project')).toEqual(['/opt/x'])
    expect(listed('Network')).toEqual(['example.com:8443', 'Network access'])
  })

  it('says what may be done with each place a wider grant names', async () => {
    await mount(ask({
      type: 'permission', summary: 'Wider access', filesystem: ['/opt/x', `${TREE}/out`, 'the project'],
      access: [{ path: '/opt/x', may: 'read' }, { path: '/opt/x', may: 'write' }, { path: `${TREE}/out`, may: 'none' }, { path: 'the project', may: 'read' }],
    } as never))
    expect(listed('Filesystem')).toEqual([`${TREE}/out (no access)`, 'the project (read)'])
    expect(listed('Outside the project')).toEqual(['/opt/x (read and write)'])
  })

  it('names both ends of a move, and a folder a change also opens', async () => {
    const text = await mount(ask({ type: 'fileChange', grantRoot: '/opt/shared', changes: [
      { path: 'src/foo.ts', kind: { type: 'update', movePath: 'other.ts' }, diff: '@@ -1 +1 @@\n-a\n+b\n' }, { path: 'src/a.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-a\n+b\n' },
    ] } as never))
    expect(text).toContain('src/foo.ts → other.ts')
    expect(listed('Write anywhere in, for this session')).toEqual(['/opt/shared'])
  })

  it('does not repeat a host the agent sent when the line names it too', async () => {
    await mount(ask({ type: 'permission', asks: 'command', summary: 'Run', command: 'curl https://example.com', cwd: TREE, network: ['example.com'] } as never))
    expect(listed('Network')).toEqual(['example.com'])
  })

  it('shows control and direction characters of a hostile path as escapes', async () => {
    await mount(command('cat "/tmp/a\u202eb\u0007/c"'))
    const [shown] = listed('Outside the project')
    expect(shown).not.toMatch(/[\u202e\u0007]/)
    expect(shown).toContain('/tmp/a')
  })

  it('marks nothing when the conversation\u2019s folder is not known', async () => {
    await mount(command('cat /etc/hosts'), { sessions: new Map(), history: [] })
    expect(listed('Outside the project')).toEqual([])
  })

  it('gives the Needs-you row the same marks as the card', async () => {
    const project = [MAIN, TREE]
    const line = command('rm -rf /Users/jane/elsewhere && curl https://example.com', '/Users/jane/elsewhere')
    const asked = ask({ type: 'permission', asks: 'command', summary: 'Run', command: 'rm -rf /Users/jane/elsewhere && curl https://example.com', cwd: '/Users/jane/elsewhere' } as never)
    for (const approval of [line, asked]) {
      await mount(approval)
      const onCard = { outside: listed('Outside the project'), network: listed('Network'), folder: document.querySelector('[data-slot="approval-meta"][data-kind="folder"]')?.textContent }
      const detail = approvalDoor(approval, null, requestReach(snapshotOf(approval), KEY, approval, project)).detail
      expect(detail.lists).toEqual([{ label: 'Outside the project', items: onCard.outside }, { label: 'Network', items: onCard.network }])
      expect(onCard.folder).toBe('outside the project, in~/elsewhere')
      expect(detail).toMatchObject({ folder: '/Users/jane/elsewhere', folderOutside: true })
    }
  })
})


it.each(['permission', 'fileChange'] as const)('shows the offered %s diff with both project-relative and full outside paths', async (type) => {
  const inside = `${TREE}/public/index.html`
  const outside = '/opt/shared/layout.html'
  const diff = '@@ -1 +1 @@\n-<span>Price</span>\n+<span>Unit price</span>\n'
  await mount(ask({
    type, summary: `Edit ${inside}`,
    facts: [{ label: 'File 1', value: inside }, { label: 'File 2', value: outside }],
    changes: [inside, outside].map(path => ({ path, kind: { type: 'update' }, diff })),
  } as never))
  const paths = [...container.querySelectorAll('[data-slot="approval-file-path"]')]
  expect(paths.map(node => [node.textContent, node.getAttribute('title')])).toEqual([
    ['public/index.html', inside], [outside, outside],
  ])
  expect(container.querySelector('[data-slot="approval-card"]')?.textContent).toContain('<span>Unit price</span>')
  expect(container.querySelector('button[aria-label="Allow once"]')).not.toBeNull()
})

it.each([
  ['permission', [{ path: `${TREE}/public/index.html`, kind: { type: 'update' }, diff: '' }], 'The agent did not send the changes for this file.'],
  ['fileChange', [], 'The agent did not say which files would change.'],
] as const)('lets the desk decide an incomplete %s edit', async (type, changes, notice) => {
  const path = `${TREE}/public/index.html`
  const text = await mount(ask({
    type, summary: 'Edit public/index.html', facts: [{ label: 'File', value: path }],
    changes,
    options: [
      { id: 'allow', label: 'Allow', intent: 'approve' },
      { id: 'session', label: 'Allow for this session', intent: 'approveAlways' },
      { id: 'no', label: 'Deny', intent: 'deny' },
    ],
  } as never))
  expect.soft(text).toContain(notice)
  for (const label of ['Allow once', 'Allow for this session']) {
    const yes = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
    expect.soft(yes?.disabled).toBe(false)
    expect.soft(yes?.dataset.variant).toBe('secondary')
    expect.soft(yes?.querySelector('[data-slot="keycap"]')).toBeNull()
  }
  expect(container.querySelector('button[aria-label="Decline"]')).not.toBeNull()
})

describe('a change is always shown', () => {
  /* How the person reads diffs elsewhere is not what they are asked here. */
  const hidden = { diffPrefs: { wrap: true, highlightWords: false, hideWhitespace: true, showFiles: true, groupByFolder: false } } as Partial<AppSnapshot>
  const edit = (diff: string, kind: object = { type: 'update' }) => ask({ type: 'fileChange', changes: [{ path: `${TREE}/src/cart.ts`, kind, diff }] } as never)
  const rows = () => [...container.querySelectorAll('tr')].map(row => row.querySelector('td:last-child')!.textContent)

  it.each([
    ['a space taken out', '@@ -1 +1 @@\n-a b\n+ab', ['−a·b', '+ab']],
    ['a space added', '@@ -1 +1 @@\n-a b\n+a  b', ['−a·b', '+a··b']],
    ['a space at the end', '@@ -1 +1 @@\n-total\n+total ', ['−total', '+total·']],
    ['tabs for spaces', '@@ -1 +1 @@\n-  total\n+\ttotal', ['−··total', '+→\ttotal']],
    ['other line ends', '@@ -1,2 +1,2 @@\n-one\r\n-two\r\n+one\n+two', ['−one‹CR›', '−two‹CR›', '+one', '+two']],
    ['the end of the last line alone', '@@ -1 +1 @@\n-one\n\\ No newline at end of file\n+one\n', ['−one', '\\ No newline at end of file', '+one']],
    ['spaces on an empty line', '@@ -1 +1 @@\n-\n+   ', ['−', '+···']],
  ])('draws %s, and names it', async (_what, diff, drawn) => {
    await mount(edit(diff), hidden)
    expect(rows()).toEqual(drawn)
    expect(container.querySelector<HTMLButtonElement>('button[aria-label="Allow once"]')?.dataset['variant']).toBe('default')
  })

  it('leaves the line ends of a file that keeps them unsaid, and its other spaces as they are', async () => {
    await mount(edit('@@ -1,2 +1,2 @@\n const a = 1\r\n-const b = 2\r\n+const b = 3\r'), hidden)
    expect(rows()).toEqual(['const a = 1', '−const b = 2', '+const b = 3'])
  })

  it.each([
    ['an added file', '@@ -0,0 +0,0 @@', { type: 'add' }],
    ['an edit under a second heading alone', '--- a/x\n+++ b/x\n@@ -1,0 +1,0 @@', { type: 'delete' }],
  ])('says so where nothing of it can be drawn (%s)', async (_what, diff, kind) => {
    await mount(edit(diff, kind))
    expect(container.textContent).toContain('This change can’t be shown here.')
    const yes = container.querySelector<HTMLButtonElement>('button[aria-label="Allow once"]')!
    expect(yes.dataset['variant']).toBe('secondary')
    expect(yes.querySelector('[data-slot="keycap"]')).toBeNull()
    expect(yes.disabled).toBe(false)
  })
})

it('shows all of the command an input goes to', async () => {
  const line = 'node scripts/create.mjs --name storefront \\\n  --template cart'
  await mount(ask({ type: 'command', kind: 'stdin', command: line, input: 'y\n', cwd: TREE, actions: [] } as never))
  const to = [...container.querySelectorAll('[data-slot="approval-meta"]')].find(node => node.textContent?.startsWith('to'))!
  expect(to.hasAttribute('data-wrap')).toBe(true)
  expect(to.lastElementChild!.textContent).toBe(line)
})

describe('what is missing is said at the top', () => {
  const file = (name: string, diff = '@@ -1 +1 @@\n-a\n+b') => ({ path: `${TREE}/src/${name}.ts`, kind: { type: 'update' }, diff })
  const first = () => container.querySelector('[data-part="decision-evidence"] [data-slot="approval-reason"]')?.textContent
  const yes = () => container.querySelector<HTMLButtonElement>('button[aria-label="Allow once"]')!
  const quiet = () => {
    expect(yes().dataset['variant']).toBe('secondary')
    expect(yes().querySelector('[data-slot="keycap"]')).toBeNull()
    expect(yes().disabled).toBe(false)
  }

  it('names the one file of several whose change was not sent', async () => {
    await mount(ask({ type: 'fileChange', changes: [file('one'), file('two'), file('three', '')] } as never))
    expect(first()).toBe('The agent did not send the changes for src/three.ts.')
    quiet()
  })

  it('counts them where there are more', async () => {
    await mount(ask({ type: 'permission', summary: 'Edit files', changes: [file('one', ''), file('two'), file('three', '')] } as never))
    expect(first()).toBe('The agent did not send the changes for 2 of 3 files.')
    quiet()
  })

  it('says it beside the file alone where there is only that one', async () => {
    const text = await mount(ask({ type: 'fileChange', changes: [file('one', '')] } as never))
    expect(text.split('The agent did not send the changes for').length).toBe(2)
    quiet()
  })

  it('says of a command that is too long to show that it was sent', async () => {
    const text = await mount(ask({ type: 'permission', asks: 'command', summary: 'Run the generated script', cwd: TREE, commandTooLong: true } as never))
    expect(first()).toBe('The command is too long to show here.')
    expect(text).not.toContain('did not send')
    quiet()
  })

  it('still says of one that did not come that it did not', async () => {
    await mount(ask({ type: 'permission', asks: 'command', summary: 'Run it', cwd: TREE, unsaid: 'command' } as never))
    expect(first()).toBe('The agent did not send the command.')
    quiet()
  })
})
