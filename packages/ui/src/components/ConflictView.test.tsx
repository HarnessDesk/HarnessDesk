import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppStore } from '../state/store'
import { ConflictView } from './ConflictView'

/**
 * The conflict view (#2340): each block git left, named by side, settled by
 * Keep current / Keep incoming / Keep both through the editor's own write
 * (`file/save`, against the hash it read), stepped through with previous and
 * next, and — with no markers left — marked resolved.
 */

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const SHA = 'c'.repeat(40)
const THREE = [
  'top',
  '<<<<<<< HEAD', 'one mine', '=======', 'one theirs', `>>>>>>> ${SHA}`,
  'middle',
  '<<<<<<< HEAD', 'two mine', '=======', 'two theirs', `>>>>>>> ${SHA}`,
  '<<<<<<< HEAD', 'three mine', '||||||| base', 'three base', '=======', 'three theirs', `>>>>>>> ${SHA}`,
  'end', '',
].join('\n')

const mounted: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const undo of mounted.splice(0)) await undo()
})

const open = async (content: string, save?: (params: { content: string; expectedHash: string }) => unknown, markerSize = 7) => {
  let disk = { content, hash: 'h0' }
  let writes = 0
  const request = vi.fn(async (method: string, params?: unknown) => {
    if (method === 'git/conflictMarkerSize') return { size: markerSize }
    if (method === 'workspace/readFile') return { kind: 'text', content: disk.content, hash: disk.hash, truncated: false }
    if (method === 'file/save') {
      const asked = params as { content: string; expectedHash: string }
      const answer = save?.(asked)
      if (answer) return answer
      writes += 1
      disk = { content: asked.content, hash: `h${writes}` }
      return { saved: true, hash: disk.hash }
    }
    throw new Error(`unscripted ${method}`)
  })
  const store = { subscribe: () => () => {}, getSnapshot: () => emptySnapshot(), notice: vi.fn(), transport: { request } } as unknown as AppStore
  const onResolved = vi.fn()
  const onWritten = vi.fn()
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(
    <StoreProvider store={store}>
      <ConflictView path="/repo/src/a.ts" repository={{ root: '/repo/src', path: 'src/a.ts' }} branch="main" mergeMessage="Merge branch 'feature' into main" onResolved={onResolved} onWritten={onWritten} />
    </StoreProvider>,
  ))
  mounted.push(async () => { await act(async () => root.unmount()); host.remove() })
  const buttons = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].filter((item) => item.textContent === label || item.getAttribute('aria-label') === label)
  const click = async (button: HTMLButtonElement | undefined) => {
    expect(button).toBeTruthy()
    await act(async () => button!.click())
  }
  const saved = () => request.mock.calls.filter(([method]) => method === 'file/save').map(([, params]) => params as { content: string; expectedHash: string; path: string })
  const current = () => host.querySelector('[data-current]')?.getAttribute('aria-label')
  return { host, buttons, click, saved, current, store, request, onResolved, onWritten, disk: () => disk.content }
}

describe('ConflictView', () => {
  it('shows each block with its sides named by branch, a diff3 base, and the count', async () => {
    const view = await open(THREE)
    expect(view.host.querySelectorAll('section')).toHaveLength(3)
    // HEAD is the branch checked out; the pinned commit id is named by the merge message.
    expect(view.host.textContent).toContain('Current · main')
    expect(view.host.textContent).toContain('Incoming · feature')
    expect(view.host.textContent).not.toContain(SHA)
    expect(view.host.querySelectorAll('[data-side="base"]')).toHaveLength(1)
    expect(view.host.textContent).toContain('three base')
    expect(view.host.textContent).toContain('1 of 3 conflicts')
    expect(view.host.textContent).not.toContain('<<<<<<<')
  })

  it('steps to the next and previous conflict, and stops at either end', async () => {
    const view = await open(THREE)
    const [previous] = view.buttons('Previous conflict')
    const [next] = view.buttons('Next conflict')
    expect(previous!.disabled).toBe(true)
    expect(view.current()).toBe('Conflict 1, line 2')
    await view.click(next)
    expect(view.host.textContent).toContain('2 of 3 conflicts')
    expect(view.current()).toBe('Conflict 2, line 8')
    await view.click(next)
    expect(next!.disabled).toBe(true)
    expect(view.current()).toBe('Conflict 3, line 13')
    await view.click(previous)
    expect(view.host.textContent).toContain('2 of 3 conflicts')
  })

  it('keeps current, incoming or both, writing through the save the editor uses against the hash it read', async () => {
    const view = await open(THREE)
    await view.click(view.buttons('Keep incoming')[0])
    expect(view.saved()[0]).toMatchObject({ path: '/repo/src/a.ts', expectedHash: 'h0' })
    expect(view.disk().startsWith('top\none theirs\nmiddle\n<<<<<<< HEAD\n')).toBe(true)
    expect(view.onWritten).toHaveBeenCalledTimes(1)
    expect(view.host.querySelectorAll('section')).toHaveLength(2)
    expect(view.host.textContent).toContain('1 of 2 conflicts')

    // The next write names the hash the last one returned.
    await view.click(view.buttons('Keep both')[0])
    expect(view.saved()[1]!.expectedHash).toBe('h1')
    expect(view.disk()).toContain('middle\ntwo mine\ntwo theirs\n')

    // A diff3 block keeps the side, never its base.
    await view.click(view.buttons('Keep current')[0])
    expect(view.disk()).toBe('top\none theirs\nmiddle\ntwo mine\ntwo theirs\nthree mine\nend\n')
  })

  it('offers to mark the file resolved once no markers are left, which stages it', async () => {
    const view = await open('a\n<<<<<<< HEAD\nmine\n=======\ntheirs\n>>>>>>> feature\n')
    expect(view.buttons('Mark resolved')).toHaveLength(0)
    await view.click(view.buttons('Keep current')[0])
    expect(view.host.textContent).toContain('No conflicts are left in this file.')
    await view.click(view.buttons('Mark resolved')[0])
    expect(view.onResolved).toHaveBeenCalledTimes(1)
  })

  it("reads markers at the size git gives the file, and never calls one written at another size resolved", async () => {
    const ten = (char: string) => char.repeat(10)
    const text = ['top', `${ten('<')} HEAD`, 'mine', `${ten('|')} base`, 'base', ten('='), 'theirs', `${ten('>')} feature`, 'end', ''].join('\n')
    const view = await open(text, undefined, 10)
    expect(view.request).toHaveBeenCalledWith('git/conflictMarkerSize', { root: '/repo/src', path: 'src/a.ts' })
    expect(view.host.querySelectorAll('section')).toHaveLength(1)
    expect(view.buttons('Mark resolved')).toHaveLength(0)
    await view.click(view.buttons('Keep incoming')[0])
    expect(view.disk()).toBe('top\ntheirs\nend\n')
  })

  it('writes nothing over a file that changed on disk, and shows it as it is now', async () => {
    const now = 'a\n<<<<<<< HEAD\nnewer\n=======\ntheirs\n>>>>>>> feature\n'
    const view = await open(THREE, () => ({ saved: false, conflict: { content: now, hash: 'other' } }))
    await view.click(view.buttons('Keep current')[0])
    expect(view.store.notice).toHaveBeenCalledWith('warning', expect.stringContaining('changed on disk'))
    expect(view.host.querySelectorAll('section')).toHaveLength(1)
    expect(view.host.textContent).toContain('newer')
    expect(view.onWritten).not.toHaveBeenCalled()
  })
})
