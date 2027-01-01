import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { sessionKey, type AgentItem, type ToolCallItem, type ToolResultContent } from '@harnessdesk/protocol'

import { PaneProvider, StoreProvider } from '../state/context'
import { emptySnapshot, type AppStore } from '../state/store'
import { ItemView } from './Items'
import itemsCss from './Items.module.css?raw'

/**
 * An opened tool step.
 *
 * The rule the box has to keep: it shows what the row could not, never what
 * the row already said. Everything an adapter hands us arrives shaped for a
 * markdown renderer that a transcript row is not — backticked names, JSON
 * encoding around plain output — and none of that spelling belongs on screen.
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
  delete window.harnessdesk
})

const call = (fields: {
  tool: string
  args?: unknown
  result?: readonly ToolResultContent[]
}): ToolCallItem =>
  ({
    id: 't1',
    type: 'toolCall',
    source: { kind: 'builtin' },
    status: 'completed',
    args: fields.args ?? {},
    result: fields.result,
    tool: fields.tool,
  }) as unknown as ToolCallItem

// useSyncExternalStore compares snapshots by identity, so this has to be the
// same object every read or the render never settles.
const snapshot = emptySnapshot()

const renderStep = (item: AgentItem): void => {
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
  } as unknown as AppStore
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <ItemView item={item} root="/w" />
      </StoreProvider>,
    )
  })
}

/** Render the step and open it, the way a reader would. */
const open = (item: AgentItem): void => {
  renderStep(item)
  const header = container.querySelector('button')
  if (!header) throw new Error('no step header')
  act(() => {
    header.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

it.each([
  { tool: 'record_review', source: { kind: 'dynamic' } },
  { tool: 'record_review', source: { kind: 'mcp', server: 'harnessdesk' } },
  { tool: 'record_review (harnessdesk MCP Server)', source: { kind: 'builtin' } },
] satisfies Pick<ToolCallItem, 'source' | 'tool'>[])('keeps a $source.kind plugin call folded from start to completion', ({ tool, source }) => {
  const item = { ...call({ tool, args: { verdict: 'approve' } }), source }
  renderStep({ ...item, status: 'inProgress' })
  expect(container.querySelector('button')?.getAttribute('aria-expanded')).toBe('false')
  renderStep({ ...item, result: [{ type: 'json', value: { recorded: true } }] })
  expect(container.querySelector('[data-slot="list-row-detail"]')).toBeNull()

  open({ ...item, result: [{ type: 'json', value: { recorded: true } }] })
  expect(container.textContent).toContain('approve')
  expect(container.textContent).toContain('recorded')
})

// CSS module class names arrive hashed here exactly as they do in a real
// build, so the few screen-owned structures are matched rather than compared.
const byClass = (name: string): Element[] => [
  ...container.querySelectorAll(`[class*="_${name}_"]`),
]

const title = (): string => container.querySelector('button')?.textContent ?? ''
const wire = (): string | null => container.querySelector('[data-role="wire-name"]')?.textContent ?? null
const outputs = (): string[] => [
  ...container.querySelectorAll('[data-slot="code-block-body"]'),
].map((el) => el.textContent ?? '')
const diffText = (): string[] =>
  [...container.querySelectorAll('td[class*="_code_"] > [class*="_codeLine_"]')].map((line) =>
    // Changed words add inline spans; read all code after the leading diff marker.
    [...line.childNodes].slice(1).map(node => node.textContent ?? '').join(''))

describe('an opened tool step', () => {
  it('does not offer to open a step with nothing under it', () => {
    open(call({ tool: 'read', args: { file_path: '/workspace/README.md' }, result: [{ type: 'json', value: { output: '', isError: false } }] }))
    expect(container.textContent).toContain('README.md')
    expect(container.querySelector('button[aria-expanded]')).toBeNull()
    expect(container.querySelector('[data-slot="list-row-detail"]')).toBeNull()
  })

  it("shows a plan write's plan, not the agent's echo of it", () => {
    open(call({ tool: 'todo_write', args: { todos: [{ content: 'Read', status: 'completed' }] }, result: [{ type: 'text', text: 'Updated todo list: 0 pending, 0 in progress, 1 completed.' }] }))
    expect(container.textContent).toContain('Read')
    expect(container.textContent).not.toContain('Updated todo list')
  })

  /*
   * `planOf` answers `null` for "not a plan" and `[]` for "a plan write that
   * left nothing in it" (every step cancelled, or the plan cleared
   * outright) — and `[]` is truthy in JavaScript, so the args view's own
   * `if (argTodos)` used to open a `Checklist` card with no rows in it for
   * exactly this call, rather than saying what happened.
   */
  it('says the plan was cleared rather than opening an empty checklist', () => {
    open(call({ tool: 'todo_write', args: { todos: [] } }))
    expect(container.textContent).toContain('Cleared the plan')
    expect(container.querySelector('[data-slot="checklist"]')).toBeNull()
  })

  it('draws nothing for a result with nothing in it, in any shape', () => {
    open(call({ tool: 'README.md', args: { file_path: 'README.md' }, result: [{ type: 'json', value: { output: '', isError: false } }] }))
    expect(container.querySelectorAll('[data-slot="code-block"]')).toHaveLength(0)
    act(() => root.unmount())
    root = createRoot(container)
    open(call({ tool: 'lookup', result: [{ type: 'text', text: '  ' }, { type: 'json', value: '' }] }))
    expect(container.querySelectorAll('[data-slot="code-block"]')).toHaveLength(0)
  })

  it('does not draw a JSON record that only repeats a text result', () => {
    open(call({
      tool: 'search_files',
      result: [
        { type: 'text', text: '3 matches in 2 files' },
        { type: 'json', value: { text: '3 matches in 2 files' } },
      ],
    }))

    expect(outputs()).toEqual(['3 matches in 2 files'])
    expect(container.textContent).not.toContain('"text":')
  })

  it('draws a JSON record beside text when it carries additional information', () => {
    open(call({
      tool: 'search_files',
      result: [
        { type: 'text', text: '3 matches' },
        { type: 'json', value: { text: '3 matches', files: ['a', 'b'] } },
      ],
    }))

    expect(outputs()).toHaveLength(2)
    expect(outputs()[0]).toBe('3 matches')
    expect(outputs()[1]).toContain('"files"')
    expect(outputs()[1]).toContain('"a"')
  })

  it.each([
    ['a string', 'ok'],
    ['an output record', { output: 'ok', isError: false }],
  ])('draws shell result text once beside %s JSON', (_shape, value) => {
    open(call({
      tool: 'ls -a',
      args: { command: 'ls -a', description: 'List entries' },
      result: [
        { type: 'text', text: 'ok' },
        { type: 'json', value },
      ],
    }))

    expect(outputs()).toEqual(['ok'])
  })

  it("puts a shell call's {output} inside its own command plate, saying so when there was none", () => {
    open(call({ tool: 'ls -a', args: { command: 'ls -a', description: 'List' }, result: [{ type: 'json', value: { output: '.\n..', isError: false } }] }))
    expect(container.querySelectorAll('[data-slot="code-block"]')).toHaveLength(1)
    expect(outputs()).toEqual(['.\n..'])
    act(() => root.unmount())
    root = createRoot(container)
    open(call({ tool: 'ls -a', args: { command: 'ls -a', description: 'List' }, result: [{ type: 'json', value: { output: '', isError: false } }] }))
    expect(container.querySelectorAll('[data-slot="code-block"]')).toHaveLength(1)
    expect(outputs()).toEqual(['(no output)'])
  })

  it("reads whitespace-only shell output as none, and leaves a running call's output unset", () => {
    open(call({ tool: 'ls -a', args: { command: 'ls -a', description: 'List' }, result: [{ type: 'json', value: { output: '  \n', isError: false } }] }))
    expect(outputs()).toEqual(['(no output)'])
    act(() => root.unmount())
    root = createRoot(container)
    open({ ...call({ tool: 'ls -a', args: { command: 'ls -a', description: 'List' }, result: [{ type: 'json', value: { output: '', isError: false } }] }), status: 'inProgress' } as AgentItem)
    expect(outputs().filter((text) => text.trim() === '')).toEqual([])
  })

  it('keeps an expanded body inside its row surface instead of drawing a second card', () => {
    open(call({ tool: 'search_files', args: { query: 'row surface' } }))

    const row = byClass('row')[0]
    const body = container.querySelector('[data-slot="list-row-detail"]')
    // The row itself is the shared `Card variant="plate" spacing="flush"`
    // surface: this is a dense conversation row, not a section's boxed
    // content, so the row's own header rung (30px) and the body's own inset
    // supply the only spacing — not a Tailwind utility repeated at the call
    // site.
    expect(row?.getAttribute('data-slot')).toBe('card')
    expect(row?.getAttribute('data-variant')).toBe('plate')
    expect(row?.getAttribute('data-spacing')).toBe('flush')
    expect(row?.className).toContain('gap-0')
    expect(row?.className).toContain('py-0')
    expect(body?.getAttribute('data-slot')).not.toBe('card')
    // The step body is the shared `ListRowDetail`, not a bare div of the
    // row's own: `inset="title"` is the step that lands under the header's
    // icon and title, the same part a list uses to hang a row's own detail
    // under it.
    expect(body?.getAttribute('data-inset')).toBe('title')
  })

  it('keeps a command body aligned the same way any other step body is, through the shared list-row-detail part', () => {
    open({
      id: 'command-1',
      type: 'command',
      command: 'pnpm test',
      cwd: '/w',
      origin: 'agent',
      actions: [{ type: 'unknown', command: 'pnpm test' }],
      status: 'completed',
      output: 'all clear',
    } as unknown as AgentItem)

    const body = container.querySelector('[data-slot="list-row-detail"]')
    expect(body).toBeTruthy()
    expect(body?.getAttribute('data-inset')).toBe('title')
    // A command's body draws its own plate (`CodeBlock`). `inset="title"`
    // carries no end padding of its own, so the plate's right edge is
    // already the row's — nothing here needs to cancel a padded box a step
    // further in.
    // In a bordered card every body keeps the card's inner edge, plate or not.
    expect(body?.className).toMatch(/(?:^|\s)pe-\(--hd-space-3\)/)
    // Retired along with the CSS class it lived in: the shared part now
    // owns the alignment every step body used to redraw its own margin for.
    expect(itemsCss).not.toMatch(/\.rowBody\b/)
  })

  it('keeps an argument panel and a text result at the same end edge as a bare plate, the card\'s own', () => {
    // The defect this guards: an opened step's body that is not a plate
    // (arguments, a result) used to add its own end padding, so it sat
    // short of the row's right edge while a command's plate reached it.
    open(call({
      tool: 'search_files',
      args: { query: 'row surface' },
      result: [{ type: 'text', text: 'no matches' }],
    }))

    const body = container.querySelector('[data-slot="list-row-detail"]')
    expect(body?.getAttribute('data-inset')).toBe('title')
    // In a bordered card every body keeps the card's inner edge, plate or not.
    expect(body?.className).toMatch(/(?:^|\s)pe-\(--hd-space-3\)/)
  })

  it('draws a two-line Write with one marker, not a second + in the file text', () => {
    open(call({
      tool: 'Write /w/src/new.ts',
      args: { file_path: '/w/src/new.ts', content: 'export const one = 1\nexport const two = 2' },
    }))

    expect(byClass('marker').map(marker => marker.textContent)).toEqual(['+', '+'])
    expect(diffText()).toEqual(['export const one = 1', 'export const two = 2'])
  })

  it('folds a written (new) file to its row, counts and all, until opened', () => {
    render(call({
      tool: 'Write /w/src/new.ts',
      args: { file_path: '/w/src/new.ts', content: 'export const one = 1\nexport const two = 2' },
    }))
    const header = () => container.querySelector<HTMLButtonElement>('button[aria-expanded]')!
    expect(header().getAttribute('aria-expanded')).toBe('false')
    expect(diffText()).toEqual([])
    expect(container.querySelector('[data-slot="change-stats"]')?.textContent).toContain('+2')
    act(() => header().click())
    expect(diffText()).toEqual(['export const one = 1', 'export const two = 2'])
  })

  it('opens an edit to an existing file on its diff, as before', () => {
    const header = () => container.querySelector<HTMLButtonElement>('button[aria-expanded]')!
    render(call({
      tool: 'Edit',
      args: { file_path: '/w/src/app.ts', old_string: 'const oldName = true', new_string: 'const newName = true' },
    }))
    expect(header().getAttribute('aria-expanded')).toBe('true')
    expect(container.textContent).toContain('const newName = true')
  })

  it('draws a successful file edit as its diff, without raw arguments or the model-facing reply', () => {
    const item = call({
      tool: 'Edit',
      args: {
        file_path: '/w/src/app.ts',
        old_string: 'const oldName = true',
        new_string: 'const newName = true',
        replace_all: false,
      },
      result: [{ type: 'text', text: 'The file /w/src/app.ts has been updated successfully.' }],
    })
    render(item)

    expect(container.querySelector('table')).not.toBeNull()
    expect(container.textContent).toContain('const oldName = true')
    expect(container.textContent).toContain('const newName = true')
    expect(container.textContent).not.toContain('replace_all')
    expect(container.textContent).not.toContain('updated successfully')
    expect(diffText()).toEqual(['const oldName = true', 'const newName = true'])
  })

  it('draws every replacement in a MultiEdit without leaking diff markers into its text', () => {
    render(call({
      tool: 'MultiEdit /w/src/app.ts',
      args: {
        file_path: '/w/src/app.ts',
        edits: [
          { old_string: 'const one = 1', new_string: 'const one = 2' },
          { old_string: 'const two = 2', new_string: 'const two = 3' },
        ],
      },
    }))

    expect(diffText()).toEqual([
      'const one = 1',
      'const one = 2',
      'const two = 2',
      'const two = 3',
    ])
  })

  it('draws notebook source instead of fabricating a blank addition', () => {
    render(call({
      tool: 'NotebookEdit /w/notebook.ipynb',
      args: { notebook_path: '/w/notebook.ipynb', new_source: 'print("ready")' },
    }))

    expect(diffText()).toEqual(['print("ready")'])
  })

  it.each([
    ['empty', []],
    ['partial', [{ old_string: 'const one = 1' }]],
  ])('keeps raw arguments for an %s MultiEdit payload', (_name, edits) => {
    open(call({
      tool: 'MultiEdit /w/src/app.ts',
      args: { file_path: '/w/src/app.ts', edits },
    }))

    expect(container.querySelector('table')).toBeNull()
    expect(container.textContent).toContain('edits')
    expect(container.textContent).toContain(JSON.stringify(edits, null, 1))
  })

  it('marks a completed tool call carrying an error as failed in its row', () => {
    render({
      ...call({ tool: 'fetch_page', args: { url: 'https://example.test' } }),
      error: 'connection refused',
    } as ToolCallItem)

    expect(title()).toContain('failed')
  })

  it('keeps a failed file edit error instead of replacing it with a diff', () => {
    const item = {
      ...call({
        tool: 'Edit',
        args: { file_path: '/w/src/app.ts', old_string: 'old', new_string: 'new' },
      }),
      status: 'failed',
      error: 'The text to replace was not found.',
    } as ToolCallItem
    render(item)

    expect(outputs()).toEqual(['The text to replace was not found.'])
    expect(container.querySelector('table')).toBeNull()
  })

  it('shows the command without the backticks the adapter wrapped it in', () => {
    open(call({ tool: '`ps -p 511 -o pid,ppid,etime`' }))
    expect(title()).toContain('ps -p 511 -o pid,ppid,etime')
    expect(title()).not.toContain('`')
  })

  it('holds a shell command and its output in one code block', () => {
    open(call({
      tool: 'Bash',
      args: { command: 'pnpm test' },
      result: [{ type: 'text', text: 'Tests 12 passed' }],
    }))

    const blocks = container.querySelectorAll('[data-slot="code-block"]')
    expect(blocks).toHaveLength(1)
    expect(blocks[0]?.querySelector('[data-slot="code-block-command"]')?.textContent).toContain('$pnpm test')
    expect(blocks[0]?.querySelector('[data-slot="code-block-body"]')?.textContent).toBe('Tests 12 passed')
  })

  it('does not draw an empty output body for a shell call with no result parts', () => {
    open(call({ tool: 'Bash', args: { command: 'pnpm test' }, result: [] }))

    expect(container.querySelectorAll('[data-slot="code-block"]')).toHaveLength(1)
    expect(container.querySelector('[data-slot="code-block-body"]')).toBeNull()
  })

  it('does not repeat the title as a wire name', () => {
    open(call({ tool: '`ps -p 511 -o pid,ppid,etime`', args: { description: 'Inspect 511' } }))
    expect(wire()).toBe(null)
  })

  it('still names the tool when the name is one a permission rule can match', () => {
    open(call({ tool: 'search_files' }))
    expect(title()).toContain('Search files')
    expect(wire()).toBe('search_files')
  })

  it.each([
    ['search_text', { pattern: 'retry' }],
    ['read_file', { path: 'src/retry.ts' }],
  ])('keeps the name a permission rule matches when the sentence is a search or a read: %s', (tool, args) => {
    open(call({ tool, args }))
    expect(wire()).toBe(tool)
  })

  it.each(['claim_work', 'complete_claim', 'claim_next'])(
    'keeps a board worker tool name exact, for a person copying it into a permission rule: %s',
    (tool) => {
      open(call({ tool, args: { intent: 'card-482' } }))
      expect(wire()).toBe(tool)
      // The card id an agent has to echo back verbatim, not reformatted or
      // truncated by the panel that shows it.
      expect(container.querySelector('[data-role="arguments"] dd')?.textContent).toBe('card-482')
    },
  )

  it('reads a JSON string result as output, not as its own source code', () => {
    const shell = 'PID  TIME\n511  "01:20"\n'
    open(call({ tool: 'Bash', result: [{ type: 'json', value: shell }] }))
    expect(outputs()).toEqual([shell])
  })

  it('renders a JSON object result as output, the same plate as a text result', () => {
    open(call({ tool: 'Bash', result: [{ type: 'json', value: { ok: true } }] }))
    expect(outputs()).toEqual(['{\n  "ok": true\n}'])
  })

  it('unwraps a JSON content array into the same output plate as a text result', () => {
    // Claude Code's Agent/Task tool answers this way: without the unwrap a
    // person sees the array's own `"type": "text"` punctuation.
    open(call({ tool: 'Task', result: [{ type: 'json', value: [{ type: 'text', text: 'Sub-agent finished.' }] }] }))
    expect(outputs()).toEqual(['Sub-agent finished.'])
    expect(container.textContent).not.toContain('"type"')
  })

  it('unwraps a JSON content array of an image block through the image path', () => {
    open(call({
      tool: 'Task',
      result: [{ type: 'json', value: [{ type: 'image', url: 'data:image/png;base64,iVBORw0KGgo=', mimeType: 'image/png' }] }],
    }))
    expect(container.querySelectorAll('img[src="data:image/png;base64,iVBORw0KGgo="]').length).toBe(1)
  })

  it('unwraps a {content: [...]} wrapper the same way as a bare content array', () => {
    open(call({ tool: 'Task', result: [{ type: 'json', value: { content: [{ type: 'text', text: 'Wrapped reply.' }] } }] }))
    expect(outputs()).toEqual(['Wrapped reply.'])
  })

  it('falls back to plain JSON for a content array carrying a block it does not know', () => {
    open(call({
      tool: 'Task',
      result: [{ type: 'json', value: [{ type: 'text', text: 'part one' }, { type: 'tool_reference', id: 'ref-1' }] }],
    }))
    expect(outputs()).toEqual([JSON.stringify([{ type: 'text', text: 'part one' }, { type: 'tool_reference', id: 'ref-1' }], null, 2)])
  })

  it("draws a runtime's own command record as a command plate, with a failing exit code shown", () => {
    open(call({
      tool: 'run_command',
      // Its arguments name the command again, and the absolute folder it ran in.
      args: { CommandLine: 'pnpm test', Cwd: '/abs/work' },
      result: [{
        type: 'json',
        value: {
          commandLine: 'pnpm test',
          workingDir: '/w',
          exitCode: 1,
          exit_code: 1,
          combinedOutput: 'Tests 1 failed',
          formatted_output: 'Tests 1 failed (formatted)',
        },
      }],
    }))
    const blocks = container.querySelectorAll('[data-slot="code-block"]')
    expect(blocks).toHaveLength(1)
    expect(blocks[0]?.querySelector('[data-slot="code-block-command"]')?.textContent).toContain('$pnpm test')
    expect(blocks[0]?.querySelector('[data-slot="code-block-body"]')?.textContent).toBe('Tests 1 failed')
    expect(blocks[0]?.querySelector('[data-slot="code-block-exit"]')?.textContent).toBe('Exit code 1')
    expect(container.textContent).not.toContain('/w')
    expect(container.querySelector('[data-role="arguments"]')).toBeNull()
  })

  it("draws a runtime's own {output, isError} pair as output", () => {
    open(call({ tool: 'run_query', result: [{ type: 'json', value: { output: 'no rows', isError: false } }] }))
    expect(outputs()).toEqual(['no rows'])
  })

  it("draws a runtime's own {output, isError} pair as output even when it reports an error", () => {
    open(call({ tool: 'run_query', result: [{ type: 'json', value: { output: 'connection refused', isError: true } }] }))
    expect(outputs()).toEqual(['connection refused'])
  })

  it('names a result part it cannot draw as an image, instead of drawing a broken one', () => {
    // #79: a PDF went into an <img>.
    open(call({ tool: 'browser_page', result: [{ type: 'image', url: 'data:application/pdf;base64,JVBERi0xLjcK', mimeType: 'application/pdf' }] }))
    expect(container.querySelectorAll('img[src^="data:application/pdf"]').length).toBe(0)
    expect(outputs()).toEqual(["application/pdf, 1 KB: can't be shown here."])
  })

  it('names a link that declares a type an <img> cannot draw, whatever the link', () => {
    // Round 1 of #187: an https link went into an <img> whatever its declared type.
    open(call({ tool: 'browser_page', result: [{ type: 'image', url: 'https://example.test/report.pdf', mimeType: 'application/pdf' }] }))
    expect(container.querySelectorAll('img[src="https://example.test/report.pdf"]').length).toBe(0)
    expect(outputs()).toEqual(["application/pdf: can't be shown here."])
  })

  it('names an image that fails to draw, rather than leaving a broken one (review of #187, round 2)', () => {
    open(call({ tool: 'browser_page', result: [{ type: 'image', url: 'https://example.test/gone.png' }] }))
    const img = container.querySelector<HTMLImageElement>('img[src="https://example.test/gone.png"]')
    expect(img).not.toBeNull()
    act(() => {
      img!.dispatchEvent(new Event('error'))
    })
    expect(container.querySelectorAll('img[src="https://example.test/gone.png"]').length).toBe(0)
    expect(outputs()).toEqual(["A file: can't be shown here."])
  })

  it('draws a result part that is an image', () => {
    open(call({ tool: 'browser_screenshot', result: [{ type: 'image', url: 'data:image/png;base64,iVBORw0KGgo=', mimeType: 'image/png' }] }))
    expect(container.querySelectorAll('img[src="data:image/png;base64,iVBORw0KGgo="]').length).toBe(1)
  })
})

/** Render without opening anything — a user bubble has nothing to open. */
const render = (item: AgentItem): void => {
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
  } as unknown as AppStore
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <ItemView item={item} root="/w" />
      </StoreProvider>,
    )
  })
}

describe('a user bubble', () => {
  const said = (text: string): AgentItem =>
    ({ id: 'u1', type: 'userMessage', content: [{ type: 'text', text }] }) as unknown as AgentItem

  const bubble = (): string => container.querySelector('[data-slot="bubble"]')?.textContent ?? ''

  /** One rule for a quotation: every markdown mark stays exactly as written. */
  it('leaves markdown and line breaks exactly as typed', () => {
    const typed = '# not a heading\n- run `echo hi`\n**not bold**'
    render(said(typed))
    expect(bubble()).toBe(typed)
    expect(container.querySelector('h1')).toBeNull()
    expect(byClass('bubbleCode')).toEqual([])
    expect(container.textContent).not.toContain('Show all')
  })

  it('makes an https URL an external link named by its host and path', () => {
    const opened = vi.fn()
    window.harnessdesk = { openExternal: opened } as unknown as NonNullable<Window['harnessdesk']>
    const url = 'https://docs.example.com/guides/setup?mode=desktop#install'

    render(said(`Read ${url} before changing it.`))

    const link = container.querySelector<HTMLAnchorElement>('a')
    expect(link?.textContent).toBe('docs.example.com/guides/setup')
    expect(link?.getAttribute('href')).toBe(url)
    act(() => link?.click())
    expect(opened).toHaveBeenCalledWith(url)
  })

  it('opens the Lightbox from an attached image thumbnail', async () => {
    const item = {
      id: 'u2',
      type: 'userMessage',
      content: [{ type: 'image', url: 'data:image/png;base64,AA==', name: 'shot.png' }],
    } as unknown as AgentItem
    render(item)
    const thumb = container.querySelector<HTMLButtonElement>('button[aria-label="View shot.png"]')
    expect(thumb).not.toBeNull()
    await act(async () => {
      thumb!.click()
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
    expect(document.querySelector('[data-lightbox]')).not.toBeNull()
  })

  it('offers expansion only when twelve rendered lines do not hold the message', () => {
    const scrollHeight = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(300)
    const clientHeight = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(252)
    try {
      render(said(Array.from({ length: 14 }, (_, index) => `line ${index + 1}`).join('\n')))
      expect(container.querySelector('button')?.textContent).toBe('Show all')
      act(() => container.querySelector('button')?.click())
      expect(container.querySelector('button')?.textContent).toBe('Show less')
    } finally {
      scrollHeight.mockRestore()
      clientHeight.mockRestore()
    }
  })
})

/**
 * A failed dynamic tool call.
 *
 * The step draws a call's error *in place of* its result, so what reaches the
 * screen is whatever the adapter put in `error`. #241 made that the reason the
 * call came with rather than the constant "Tool reported failure"; the mapping
 * is pinned in `packages/adapter-codex`, and this is the same claim at the
 * layer a person actually reads it (#273). The row marks the failure; the
 * full output stays behind the person's click.
 */
describe('a failed dynamic tool call', () => {
  const failed = (fields: { error?: string; result?: readonly ToolResultContent[] }): ToolCallItem =>
    ({
      id: 't2',
      type: 'toolCall',
      source: { kind: 'dynamic', namespace: 'reports' },
      status: 'failed',
      args: { url: 'http://reports.test/q4' },
      tool: 'browser_open',
      ...fields,
    }) as unknown as ToolCallItem

  const reason = 'The browser could not open http://reports.test/q4: the host did not answer.'

  it('marks the failed step on one closed line and opens its output only on click', () => {
    render(failed({ error: reason }))
    expect(title()).toContain('failed')
    expect(outputs()).toEqual([])

    act(() => container.querySelector('button')?.click())
    expect(outputs()).toEqual([reason])
  })

  it('shows the reason it came with, not the constant', () => {
    open(failed({ error: reason, result: [{ type: 'text', text: reason }] }))
    expect(outputs()).toEqual([reason])
    expect(container.textContent).not.toContain('Tool reported failure')
    // The controls, true whatever the box says: the step is the failed call it
    // was, named by the tool a permission rule would match, with one body block.
    expect(wire()).toBe('browser_open')
    expect(outputs()).toHaveLength(1)
  })

  it('keeps a reason that arrived in several parts on the several lines it was joined into', () => {
    // What `failureOf` produces from a failure whose reason came as two text parts (#245).
    const joined = 'The hook refused this call.\nEdit the hook to allow it.'
    open(failed({ error: joined }))
    expect(outputs()).toEqual([joined])
  })

  it('draws the reason in place of the result, not beside it', () => {
    open(failed({ error: reason, result: [{ type: 'text', text: 'half the page' }] }))
    expect(outputs()).toEqual([reason])
    expect(container.textContent).not.toContain('half the page')
  })
})

/**
 * DeepSeek Harness's tool vocabulary, as both of its ACP servers send it.
 *
 * Its own server names a call by the tool — `read`, `bash`, `todo_write` —
 * and the bridge titles a read by its path; the adapter puts the verb back
 * (`Read README.md`). Each has to read as the sentence and the glyph every
 * other agent's call gets, with no identifier and no argument row under it.
 */
describe("DeepSeek Harness's tool calls", () => {
  const glyph = (): string => container.querySelector('button svg')?.getAttribute('class') ?? ''

  it('reads a file read as "Read <file>" with the file glyph, from either server', () => {
    for (const item of [
      call({ tool: 'read', args: { file_path: '/w/README.md' } }),
      call({ tool: 'Read README.md', args: { file_path: 'README.md' } }),
    ]) {
      open(item)
      expect(title()).toContain('Read README.md')
      expect(glyph()).toContain('lucide-file')
      expect(wire()).toBe(null)
      expect(container.querySelector('[data-role="arguments"]')).toBeNull()
    }
  })

  it('reads a shell call with the command glyph and no identifier', () => {
    open(call({ tool: 'bash', args: { command: 'ls -a', description: 'List all entries in workspace' } }))
    expect(title()).toContain('List all entries in workspace')
    expect(glyph()).toContain('lucide-square-terminal')
    expect(wire()).toBe(null)
  })

  it('reads a todo_write as the plan it set, with the plan glyph', () => {
    open(call({
      tool: 'todo_write',
      args: { todos: [{ content: 'Run ls -a', status: 'completed' }, { content: 'Read README.md', status: 'in_progress' }] },
    }))
    expect(title()).toContain('Updated the plan')
    expect(title()).not.toContain('task list')
    expect(glyph()).toContain('lucide-list-todo')
    expect(wire()).toBe(null)
    // The plan itself is the body, as a list — not a `todos` argument row.
    expect(container.textContent).toContain('Run ls -a')
  })
})

it.each([
  ['claim_work', 'harnessdesk', 'Pick up a task'],
  ['check_conflicts', 'harnessdesk', 'Check who is editing these files'],
  ['mcp__tracker__do_thing', 'tracker', 'Do thing'],
])('names the server of %s and keeps the tool identifier in details', (tool, server, label) => {
  const item = { ...call({ tool }), source: { kind: 'mcp' as const, server } }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><ItemView item={item} root="/w" /></StoreProvider>))
  const header = container.querySelector<HTMLButtonElement>('button')!
  expect(header.textContent).toContain(`${server} · ${label}`)
  expect(header.title).toBe(`${server} · ${label}`)
  expect(container.querySelector('[data-role="wire-name"]')).toBeNull()
  act(() => header.click())
  expect(container.querySelector('[data-role="wire-name"]')?.textContent).toContain(tool)
})

describe('ask_agent', () => {
  // The asked agent's name is the desk's own for that runtime, never a brand in code.
  const asking = { ...emptySnapshot(), runtimes: [{ id: 'second', presentation: { name: 'Second Opinion' } }] } as unknown as ReturnType<typeof emptySnapshot>
  const render = (item: AgentItem): HTMLButtonElement => {
    const store = { subscribe: () => () => {}, getSnapshot: () => asking } as unknown as AppStore
    act(() => root.render(<StoreProvider store={store}><ItemView item={item} root="/w" /></StoreProvider>))
    return container.querySelector<HTMLButtonElement>('button')!
  }

  it('reads Asked and the agent’s own name, never the wire name, the server or the runtime id', () => {
    const header = render(call({
      tool: 'mcp__harnessdesk__ask_agent',
      args: { agent: 'second', question: 'Is the retry loop in fetchPage bounded?', context: 'src/net/fetch.ts, lines 40-80.' },
      result: [{ type: 'text', text: 'Yes: it stops after three attempts.' }],
    }))
    expect(header.textContent).toContain('Asked Second Opinion')
    expect(header.textContent).not.toMatch(/harnessdesk|ask_agent/)
    act(() => header.click())
    const body = container.textContent ?? ''
    expect(body).not.toMatch(/mcp__|ask_agent|harnessdesk/)
    expect(body).not.toMatch(/\bsecond\b/)
    expect(body).not.toMatch(/\bagent\b:?/)
    const labels = [...container.querySelectorAll('[data-role="ask"] [data-slot="key-value-row"]')].map((row) => row.textContent)
    expect(labels).toEqual([
      'QuestionIs the retry loop in fetchPage bounded?',
      'Contextsrc/net/fetch.ts, lines 40-80.',
      'AnswerYes: it stops after three attempts.',
    ])
  })

  it('the question and the answer are agent text: through sanitizeText — terminal control gone, markup inert', () => {
    const header = render(call({
      tool: 'mcp__harnessdesk__ask_agent',
      args: { agent: 'second', question: 'Is this safe? \u001b[31m<b>x</b>', context: null },
      result: [{ type: 'text', text: 'Looks safe. <img src=x onerror="window.pwned=1"> <script>window.pwned=2</script>' }],
    }))
    act(() => header.click())
    expect(container.textContent).toContain('Is this safe? <b>x</b>')
    expect(container.textContent).toContain('<img src=x onerror="window.pwned=1">')
    expect(container.textContent).not.toContain('\u001b')
    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('script')).toBeNull()
    expect(container.querySelector('[data-role="ask"] b')).toBeNull()
    expect((window as { pwned?: unknown }).pwned).toBeUndefined()
  })

  it('while it runs reads Asking, and an agent the desk no longer knows is “another agent”', () => {
    const running = { ...call({ tool: 'ask_agent', args: { agent: 'second', question: 'q' } }), status: 'inProgress' } as unknown as AgentItem
    expect(render(running).textContent).toContain('Asking Second Opinion')
    const gone = call({ tool: 'ask_agent', args: { agent: 'retired', question: 'q' } })
    expect(render(gone).textContent).toContain('Asked another agent')
  })

  it('its mark says what it is — one question asked of another agent — never a sub-agent of this conversation', () => {
    const header = render(call({ tool: 'ask_agent', args: { agent: 'second', question: 'q' }, result: [{ type: 'text', text: 'a' }] }))
    const titles = [...header.querySelectorAll('[title]')].map((one) => one.getAttribute('title'))
    expect(titles).toContain('Asked another agent one question')
    expect(titles).not.toContain('Sub-agent of this conversation')
  })
})

it('names a saved screenshot and offers to reveal the host picture', () => {
  open(call({ tool: 'browser_screenshot', result: [
    { type: 'text', text: 'Saved picture ' + 'a'.repeat(64) + '-12345678-1234-1234-1234-123456789abc menu /tmp/menu.png' },
    { type: 'image', url: 'data:image/png;base64,AAAA', mimeType: 'image/png' },
  ] }))
  expect(container.querySelector('img')).toBeTruthy()
  expect(container.textContent).toContain('menu')
  expect(container.textContent).toContain('Show in Finder')
})

it('keeps raw question arguments off the transcript while that tool call is asking', () => {
  const key = sessionKey('agent-a' as never, 'session-1')
  const item = { ...call({ tool: 'AskUserQuestion', args: { questions: [{ question: 'Format the unit price?' }] } }), status: 'inProgress' as const }
  const waiting = {
    ...snapshot,
    approvals: [{ key, approval: { type: 'userInput', itemId: item.id } }],
  }
  const store = { subscribe: () => () => {}, getSnapshot: () => waiting } as unknown as AppStore
  act(() => root.render(
    <StoreProvider store={store}>
      <PaneProvider scope={{ paneId: 'pane-1' as never, view: { kind: 'conversation', session: key }, sessionKey: key }}>
        <ItemView item={item} />
      </PaneProvider>
    </StoreProvider>,
  ))
  const row = container.querySelector('button')
  if (row?.getAttribute('aria-expanded') === 'false') act(() => row.click())
  expect(container.textContent).not.toContain('Format the unit price?')
})
