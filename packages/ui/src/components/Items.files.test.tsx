import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { NOT_RUN_BESIDE_DECLINE, itemId, turnId, type AgentItem, type FileChangeItem, type Turn } from '@harnessdesk/protocol'

import { summariseTurn } from '../lib/turn-summary'
import { describeTurnWork } from '../lib/turn-view'
import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppStore } from '../state/store'
import { ItemView } from './Items'
import { TaskLog } from './TaskRow'

/**
 * The `+N −M` beside a changed file, read off the rendered row.
 *
 * `countDrawn` is tested on its own in `editor/diff.test.ts`. What this pins is
 * that the row asks it the question the view under it answers: an added file
 * that arrives as its content is drawn as all additions, so its counts have
 * no removals, whatever its lines start with. Review of #133 found the row
 * still counting such a file by the diff rule, where a YAML front-matter
 * `---` read as a removed line.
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

// useSyncExternalStore compares snapshots by identity, so this has to be the
// same object every read or the render never settles.
const snapshot = emptySnapshot()

const show = (changes: FileChangeItem['changes'], status = 'completed'): void => {
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
  const item = { id: 'f1', type: 'fileChange', status, changes } as unknown as AgentItem
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <ItemView item={item} root="/w" />
      </StoreProvider>,
    )
  })
}

const texts = (tone: string): string[] =>
  [...container.querySelectorAll(`[data-slot="change-stats"] [data-tone="${tone}"]`)].map((el) => el.textContent ?? '')

describe('the counts beside a changed file', () => {
  it('an added file that arrives as its content has no removals, front matter and all', () => {
    show([{ path: '/w/posts/hello.md', kind: { type: 'add' }, diff: '---\ntitle: Hello\n---\nBody\n' }])
    expect(texts('success')).toEqual(['+4'])
    expect(texts('danger')).toEqual(['−0'])
    expect(container.textContent?.match(/hello\.md/g)).toHaveLength(1)
  })

  it('an added file that arrives as a real diff is counted as one', () => {
    show([
      { path: '/w/a.txt', kind: { type: 'add' }, diff: '--- /dev/null\n+++ b/a.txt\n@@ -0,0 +1,2 @@\n+a\n+b\n' },
    ])
    expect(texts('success')).toEqual(['+2'])
    expect(texts('danger')).toEqual(['−0'])
    expect(container.textContent).not.toContain('Hunk 1 of')
  })

  it('an added file whose text contains @@ is still counted as its content', () => {
    show([{ path: '/w/notes.md', kind: { type: 'add' }, diff: 'ping @@ops\n- item one\n' }])
    expect(texts('success')).toEqual(['+2'])
    expect(texts('danger')).toEqual(['−0'])
  })

  it('a deleted file that arrives as its content counts its lines as removed', () => {
    show([{ path: '/w/old.md', kind: { type: 'delete' }, diff: '# Old\n\n- gone\n' }])
    expect(texts('success')).toEqual(['+0'])
    expect(texts('danger')).toEqual(['−3'])
    // And drawn as what it counts: three removal rows, no additions.
    expect(container.querySelectorAll('tr[class*="_remove_"]')).toHaveLength(3)
    expect(container.querySelectorAll('tr[class*="_add_"]')).toHaveLength(0)
  })

  it('a modified file is counted by the diff rule, a removed --- included', () => {
    show([{ path: '/w/b.md', kind: { type: 'update' }, diff: '@@ -1,2 +1,2 @@\n----\n+title\n same\n' }])
    expect(texts('success')).toEqual(['+1'])
    expect(texts('danger')).toEqual(['−1'])
  })

  it('keeps one compact file header per file when a step changes several', () => {
    show([
      { path: '/w/src/a.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-old\n+new' },
      { path: '/w/src/b.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-old\n+new' },
    ])
    act(() => container.querySelector<HTMLButtonElement>('button')?.click())

    expect(container.textContent).toContain('src/a.ts')
    expect(container.textContent).toContain('src/b.ts')
    expect(container.querySelectorAll('[class*="_fileHeader_"]')).toHaveLength(2)
  })
})

describe('an edit still in flight', () => {
  it('draws nothing while it names no file yet, never "Edited 0 files +0 −0"', () => {
    show([], 'inProgress')
    expect(container.textContent).toBe('')
  })

  it('a finished change that names no path keeps its row, without a count of zero', () => {
    show([])
    expect(container.textContent).not.toMatch(/\b0 files\b/)
    expect(container.textContent).toContain('files')
    expect(container.querySelector('[data-slot="change-stats"]')).toBeNull()
  })

  it('names its file beside the spinner, with no "+0 −0" until counts exist', () => {
    show([{ path: '/w/styles.css', kind: { type: 'update' }, diff: '' }], 'inProgress')
    expect(container.textContent).toContain('styles.css')
    expect(container.querySelector('[data-slot="change-stats"]')).toBeNull()
    show([{ path: '/w/styles.css', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-a\n+b\n' }], 'inProgress')
    expect(texts('success')).toEqual(['+1'])
  })
})

describe('which change opens on its diff', () => {
  const header = () => container.querySelector<HTMLButtonElement>('button[aria-expanded]')!
  const diffLines = () => container.querySelectorAll('table tr').length

  it('a created file starts folded to its row: name, its count, a chevron', () => {
    show([{ path: '/w/web/index.html', kind: { type: 'add' }, diff: '<!doctype html>\n<title>Shop</title>\n<main></main>\n' }])
    expect(header().getAttribute('aria-expanded')).toBe('false')
    expect(container.textContent).toContain('index.html')
    expect(texts('success')).toEqual(['+3'])
    expect(container.querySelector('[data-slot="disclosure-chevron"]')).not.toBeNull()
    expect(diffLines()).toBe(0)
    act(() => header().click())
    expect(container.textContent).toContain('<title>Shop</title>')
  })

  it('an edit to an existing file still opens on its diff', () => {
    show([{ path: '/w/src/app.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-const a = 1\n+const a = 2\n' }])
    expect(header().getAttribute('aria-expanded')).toBe('true')
    expect(container.textContent).toContain('const a = 2')
  })
})

describe('a write tool call still in flight', () => {
  const showCall = (status: string, content: string): void => {
    const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
    const item = { id: 't1', type: 'toolCall', tool: 'Write', status, source: { kind: 'builtin' }, args: { file_path: '/w/styles.css', content } } as unknown as AgentItem
    act(() => {
      root.render(
        <StoreProvider store={store}>
          <ItemView item={item} root="/w" />
        </StoreProvider>,
      )
    })
  }

  it('shows no "+0 −0" while its content has not arrived, and its counts once they have', () => {
    showCall('inProgress', '')
    expect(container.textContent).toContain('styles.css')
    expect(container.querySelector('[data-slot="change-stats"]')).toBeNull()
    showCall('completed', 'body { color: red }\n')
    expect(texts('success')).toEqual(['+1'])
  })
})

describe('a write waiting for an answer (#2355)', () => {
  const showWith = (status: string, waiting: boolean): void => {
    const waitingSnapshot = { ...emptySnapshot(), activeSessionKey: 'rt:s' as never }
    if (waiting) {
      waitingSnapshot.approvals = [{ key: 'rt:s', approval: { itemId: 'f1' } }] as unknown as typeof waitingSnapshot.approvals
    }
    const store = { subscribe: () => () => {}, getSnapshot: () => waitingSnapshot } as unknown as AppStore
    const item = { id: 'f1', type: 'fileChange', status, changes: [{ path: '/w/NOTE.txt', kind: { type: 'add' }, diff: 'hi\n' }] } as unknown as AgentItem
    act(() => {
      root.render(
        <StoreProvider store={store}>
          <ItemView item={item} root="/w" />
        </StoreProvider>,
      )
    })
  }

  it('reads as proposed, with no count, until it is answered', () => {
    showWith('inProgress', true)
    expect(container.textContent).toContain('Wants to create NOTE.txt')
    expect(container.textContent).not.toContain('Created')
    expect(container.querySelector('[data-slot="change-stats"]')).toBeNull()
  })

  it('reads as declined when the person refused', () => {
    showWith('declined', false)
    expect(container.textContent).toContain('Declined to create NOTE.txt')
    expect(container.querySelector('[data-slot="change-stats"]')).toBeNull()
  })

  it('reads as created once it succeeded', () => {
    showWith('completed', false)
    expect(container.textContent).toContain('Created NOTE.txt')
  })
})

describe('a command the person declined (#2440)', () => {
  const command = 'curl -sI https://example.com'
  const failed: AgentItem = { id: itemId('first'), type: 'command', command, cwd: '/w', origin: 'agent', actions: [], status: 'failed', exitCode: 1 }
  const declined: AgentItem = { ...failed, id: itemId('retry'), status: 'declined', exitCode: null }
  const shell: AgentItem = { id: itemId('shell'), type: 'toolCall', tool: 'shell', source: { kind: 'builtin' }, args: { command }, status: 'declined' }

  it.each([declined, shell])('counts only the failed attempt when the retry is a $type', (retry) => {
    const turn: Turn = { id: turnId('turn'), status: 'interrupted', items: [failed, retry] }
    expect(describeTurnWork(turn, turn.items, 0)).toMatchObject({ receipt: 'ran 1 command', failed: 1, declined: 1 })
    expect(summariseTurn(turn, '/w')).toMatchObject({ commands: 1, failures: [command] })
  })

  it('names the refusal once for a shell tool too', () => {
    const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
    act(() => root.render(<StoreProvider store={store}><ItemView item={shell} root="/w" /></StoreProvider>))
    expect(container.querySelector('button')?.textContent).toBe(`Declined ${command}`)
  })

  it.each([
    { ...declined, output: NOT_RUN_BESIDE_DECLINE } as AgentItem,
    { ...shell, result: [{ type: 'text', text: NOT_RUN_BESIDE_DECLINE }] } as AgentItem,
  ])('says a $type dropped beside a declined request was not run, never that it was declined', (item) => {
    const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
    act(() => root.render(<StoreProvider store={store}><ItemView item={item} root="/w" /></StoreProvider>))
    const row = container.querySelector('button')!
    expect(row.textContent).toBe(`Not run: ${command}`)
    act(() => row.click())
    expect(container.textContent).toContain('Not run, because you declined the request beside it.')
  })

  const show = (status: string): void => {
    const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
    const item = { id: 'c1', type: 'command', status, command: 'curl -sI https://example.com', cwd: '/w', origin: 'agent', actions: [{ type: 'unknown', command: 'curl -sI https://example.com' }], exitCode: null } as unknown as AgentItem
    act(() => {
      root.render(
        <StoreProvider store={store}>
          <ItemView item={item} root="/w" />
        </StoreProvider>,
      )
    })
  }

  it('reads as declined, never as run', () => {
    show('declined')
    expect(container.querySelector('button')?.textContent).toBe(`Declined ${command}`)
    expect(container.textContent).not.toMatch(/\bRan\b/)
  })

  it('still reads as run once it ran', () => {
    show('completed')
    expect(container.textContent).not.toContain('Declined')
  })
})

describe('a finished command in Background tasks (#2440)', () => {
  const task = { id: 'process', kind: 'command', label: 'Check headers', command: 'curl -sI https://example.com', state: 'failed', stoppable: false } as const

  it('reports missing output when the transcript command exited without a log', () => {
    act(() => root.render(<TaskLog task={{ ...task, itemId: itemId('first'), exitCode: 1 }} />))
    expect(container.textContent).toContain('Its output was never found.')
    expect(container.textContent).not.toContain('Fetching')
  })

  it('stops waiting for a delayed log even without a further update', () => {
    vi.useFakeTimers()
    try {
      act(() => root.render(<TaskLog task={task} />))
      expect(container.textContent).toContain('Fetching what it printed')
      act(() => { vi.advanceTimersByTime(16_000) })
      expect(container.textContent).toContain('Its output was never found.')
      act(() => root.render(<TaskLog task={{ ...task, output: 'late output' }} />))
      expect(container.querySelector('[data-slot="code-block-body"]')?.textContent).toBe('late output')
    } finally {
      vi.useRealTimers()
    }
  })
})
