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

const mount = (approval: Approval, extra: Partial<AppSnapshot> = {}): string => {
  const snapshot = snapshotOf(approval, extra)
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, respondToApproval: vi.fn(async () => undefined) } as unknown as AppStore
  act(() => {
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
  it('names the folder of a path outside, from the home folder', () => {
    mount(command('cat ../../outside/notes.txt'))
    expect(listed('Outside the project')).toEqual(['~/outside'])
  })

  it('names the host of an address, and never its password', () => {
    const text = mount(command('curl https://jane:hunter2@example.com/a'))
    expect(listed('Network')).toEqual(['example.com'])
    expect(listed('Network').join()).not.toContain('hunter2')
    expect(text).toContain('Network')
  })

  it('counts the main checkout, its other worktrees and linked folders as the project', () => {
    mount(command(`cat ${MAIN}/a ${TREE}/b /Users/jane/trees/other/c /Users/jane/linked/d`), {
      sessions: new Map([[KEY, session({ settings: { cwd: TREE, model: 'm', projectRoots: ['/Users/jane/linked'] } })]]),
      history: [row({}), row({ id: 'two' as never, cwd: '/Users/jane/trees/other' })],
    })
    expect(listed('Outside the project')).toEqual([])
  })

  it('says nothing about a request it cannot read, and nothing about staying inside', () => {
    const text = mount(command('cat notes.txt'))
    expect(document.querySelector('[data-slot="approval-permission-list"]')).toBeNull()
    expect(text).not.toMatch(/inside|outside|network/i)
  })

  it('marks a command folder outside where the folder is named, once', () => {
    mount(command('ls', '/Users/jane/elsewhere'))
    const meta = document.querySelector('[data-slot="approval-meta"][data-kind="folder"]')
    expect(meta?.textContent).toBe('outside the project, in~/elsewhere')
    expect(listed('Outside the project')).toEqual([])
  })

  it('reads a file tool\u2019s path from the row the request belongs to', () => {
    mount(ask({ type: 'permission', summary: 'Read ../../outside/notes.txt', itemId: 'call-1' } as never), {
      sessions: new Map([[KEY, session({ turns: [{ id: 't', items: [{ id: 'call-1', type: 'toolCall', tool: 'Read notes', args: { file_path: '../../outside/notes.txt' }, status: 'inProgress' }] }] as never })]]),
    })
    expect(listed('Outside the project')).toEqual(['~/outside'])
  })

  it('names the folders of a file change', () => {
    mount(ask({ type: 'fileChange', changes: [{ path: '/opt/x/a.txt', kind: { type: 'add' }, diff: '' }] } as never))
    expect(listed('Outside the project')).toEqual(['/opt/x'])
  })

  it('says a path or a host the agent sent once, and moves an outside one under its own label', () => {
    mount(ask({
      type: 'permission', summary: 'Wider access',
      filesystem: ['/opt/x', `${TREE}/out`, 'all files'], network: ['example.com:8443', 'Network access'],
    } as never))
    expect(listed('Filesystem')).toEqual([`${TREE}/out`, 'all files'])
    expect(listed('Outside the project')).toEqual(['/opt/x'])
    expect(listed('Network')).toEqual(['example.com:8443', 'Network access'])
  })

  it('does not repeat a host the agent sent when the line names it too', () => {
    mount(ask({ type: 'permission', asks: 'command', summary: 'Run', command: 'curl https://example.com', cwd: TREE, network: ['example.com'] } as never))
    expect(listed('Network')).toEqual(['example.com'])
  })

  it('shows control and direction characters of a hostile path as escapes', () => {
    mount(command('cat "/tmp/a\u202eb\u0007/c"'))
    const [shown] = listed('Outside the project')
    expect(shown).not.toMatch(/[\u202e\u0007]/)
    expect(shown).toContain('/tmp/a')
  })

  it('names the first few of many, and counts the rest', () => {
    mount(command(`cat ${Array.from({ length: 9 }, (_, at) => `/opt/x${at}/a`).join(' ')}`))
    expect(listed('Outside the project')).toHaveLength(7)
    expect(listed('Outside the project').at(-1)).toBe('and 3 more')
  })

  it('marks nothing when the conversation\u2019s folder is not known', () => {
    mount(command('cat /etc/hosts'), { sessions: new Map(), history: [] })
    expect(listed('Outside the project')).toEqual([])
  })

  it('gives the Needs-you row the same marks', () => {
    const approval = command('curl -o /opt/x/a https://example.com', '/Users/jane/elsewhere')
    const detail = approvalDoor(approval, null, requestReach(snapshotOf(approval), KEY, approval)).detail
    expect(detail.lists).toEqual([{ label: 'Outside the project', items: ['/opt/x'] }, { label: 'Network', items: ['example.com'] }])
    expect(detail.folderOutside).toBe(true)
  })
})
