import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ArtifactFacts, CapabilityContribution, UiBlock } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppStore } from '../state/store'
import { installPanelComponent } from './PanelBlocks'
import { resolveComponent } from './registry'

/**
 * The `image` and `video` blocks and a panel's job buttons, through the DOM.
 *
 * What has to hold: a block names an artifact, never an address, and the
 * window reads it from the desk on the panel's own plugin's behalf — in
 * pieces, into a `blob:` address it lets go of when the block goes. A
 * reference the desk will not answer for that plugin shows a sentence, not a
 * broken picture. A job button starts the job through the desk, for the
 * panel's plugin; a command button still runs its command.
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

const OWNER = 'acme.builds#1'

const facts = (id: string, kind: ArtifactFacts['kind'], size: number, extra: Partial<ArtifactFacts> = {}): ArtifactFacts => ({
  id,
  reference: `artifact:${id}`,
  kind,
  name: kind === 'image' ? 'home.png' : 'promo.mp4',
  mimeType: kind === 'image' ? 'image/png' : 'video/mp4',
  size,
  sha256: '0'.repeat(64),
  plugin: 'acme.builds',
  createdAt: 0,
  retention: { keep: 10 },
  ...extra,
})

/** The desk's side: what it keeps, answered in the ranges asked for. */
const kept = new Map<string, ArtifactFacts>()
const readArtifact = vi.fn(async (owner: string, reference: string, offset: number, length: number) => {
  const found = kept.get(reference)
  if (!found || owner !== OWNER) throw new Error(`No artifact ${reference}.`)
  const count = Math.max(0, Math.min(length, found.size - offset))
  return { facts: found, offset, data: btoa('x'.repeat(count)) }
})
const startJob = vi.fn()
const runCommand = vi.fn()
const created: Blob[] = []
const revoked: string[] = []

beforeEach(() => {
  ;(window as { matchMedia?: unknown }).matchMedia = (query: string) =>
    ({ media: query, matches: false, addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList
  URL.createObjectURL = (blob: Blob) => { created.push(blob as Blob); return `blob:desk/${created.length}` }
  URL.revokeObjectURL = (url: string) => { revoked.push(url) }
  created.length = 0
  revoked.length = 0
  kept.clear()
  readArtifact.mockClear()
  startJob.mockReset()
  runCommand.mockReset()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  installPanelComponent()
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const mount = async (blocks: readonly UiBlock[]): Promise<void> => {
  const snapshot = emptySnapshot()
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, readArtifact, startJob, runCommand, setListPrefs: vi.fn() } as unknown as AppStore
  const contribution = {
    kind: 'ui', id: 'p', owner: OWNER, pluginId: 'acme.builds', slot: 'sidebar.panel', label: 'Builds', order: 0, component: 'hd.panel',
    data: { title: 'Builds', blocks },
  } as unknown as CapabilityContribution
  const Panel = resolveComponent('hd.panel')!
  await act(async () => { root.render(<StoreProvider store={store}><Panel contribution={contribution} /></StoreProvider>) })
  // Each read is a promise; let the chain of them settle.
  for (let index = 0; index < 20; index++) await act(async () => { await Promise.resolve() })
}

describe('image', () => {
  it('reads the picture from the desk for the panel\'s plugin and shows it from a blob address', async () => {
    kept.set('artifact:img00001', facts('img00001', 'image', 3 * 1024 * 1024))
    await mount([{ type: 'image', artifact: 'artifact:img00001', alt: 'The home screen' }])
    const image = container.querySelector('img')!
    expect(image.getAttribute('src')).toBe('blob:desk/1')
    expect(image.getAttribute('alt')).toBe('The home screen')
    expect(created[0]!.type).toBe('image/png')
    expect(created[0]!.size).toBe(3 * 1024 * 1024)
    // The facts first, then the bytes two megabytes at a time.
    expect(readArtifact.mock.calls.map((call) => [call[0], call[2], call[3]])).toEqual([
      [OWNER, 0, 0],
      [OWNER, 0, 2 * 1024 * 1024],
      [OWNER, 2 * 1024 * 1024, 2 * 1024 * 1024],
    ])
    expect(container.textContent).toContain('home.png · 3.0 MB')
  })

  it('lets go of the address when the block goes', async () => {
    kept.set('artifact:img00001', facts('img00001', 'image', 10))
    await mount([{ type: 'image', artifact: 'artifact:img00001' }])
    expect(revoked).toEqual([])
    act(() => root.unmount())
    expect(revoked).toEqual(['blob:desk/1'])
    root = createRoot(container)
  })

  it('shows a sentence, not a broken picture, for an artifact the desk will not read for this plugin', async () => {
    await mount([{ type: 'image', artifact: 'artifact:other001' }])
    expect(container.querySelector('img')).toBeNull()
    expect(container.textContent).toContain('not kept any more, or this plugin did not make it')
  })

  it('shows nothing of a video named by an image block', async () => {
    kept.set('artifact:vid00001', facts('vid00001', 'video', 10))
    await mount([{ type: 'image', artifact: 'artifact:vid00001' }])
    expect(container.querySelector('img, video')).toBeNull()
    expect(created).toEqual([])
  })
})

describe('video', () => {
  it('plays a small video in place with the platform\'s controls', async () => {
    kept.set('artifact:vid00001', facts('vid00001', 'video', 1024))
    await mount([{ type: 'video', artifact: 'artifact:vid00001', caption: 'The launch film' }])
    const video = container.querySelector('video')!
    expect(video.getAttribute('src')).toBe('blob:desk/1')
    expect(video.hasAttribute('controls')).toBe(true)
    expect(container.textContent).toContain('The launch film')
  })

  it('waits for a click before loading a large one', async () => {
    kept.set('artifact:vid00002', facts('vid00002', 'video', 20 * 1024 * 1024))
    await mount([{ type: 'video', artifact: 'artifact:vid00002' }])
    expect(container.querySelector('video')).toBeNull()
    expect(readArtifact).toHaveBeenCalledTimes(1)
    expect(container.textContent).toContain('promo.mp4 · 20.0 MB')
    const show = [...container.querySelectorAll('button')].find((element) => element.textContent === 'Show the video')!
    await act(async () => { show.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    for (let index = 0; index < 30; index++) await act(async () => { await Promise.resolve() })
    expect(container.querySelector('video')?.getAttribute('src')).toBe('blob:desk/1')
    expect(created[0]!.size).toBe(20 * 1024 * 1024)
  })
})

describe('job buttons', () => {
  it('start a job through the desk for the panel\'s plugin, beside a command button that still runs its command', async () => {
    await mount([{
      type: 'actions',
      actions: [
        { label: 'Archive', job: 'archive', input: { scheme: 'App' } },
        { label: 'Refresh', command: 'acme.refresh' },
      ],
    }])
    const buttons = [...container.querySelectorAll('button')]
    act(() => { buttons.find((element) => element.textContent === 'Archive')!.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(startJob).toHaveBeenCalledWith(OWNER, 'archive', { scheme: 'App' })
    expect(runCommand).not.toHaveBeenCalled()
    act(() => { buttons.find((element) => element.textContent === 'Refresh')!.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(runCommand).toHaveBeenCalledWith('acme.refresh', '', OWNER, expect.any(Function))
  })
})
