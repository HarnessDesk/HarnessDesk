import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'

import { MountProvider, useMount } from '../panels/mount'
import { ShellProvider, useShell, type ShellActions } from '../panels/views'
import { PaneProvider, Still, StoreProvider, usePane, useSnapshot, useSnapshotSelector } from './context'
import { emptySnapshot, type AppSnapshot, type AppStore } from './store'

/** What drawn things hear of a new snapshot, and of a scope their parent writes anew. */
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove() })

const rig = () => {
  let snapshot = { ...emptySnapshot(), home: 'one' } as unknown as AppSnapshot
  const listeners = new Set<() => void>()
  const store = {
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    getSnapshot: () => snapshot,
  } as unknown as AppStore
  return { store, say: (home: string) => act(() => { snapshot = { ...snapshot, home } as AppSnapshot; for (const listener of [...listeners]) listener() }) }
}

it('hears of no snapshot while it is still, and has the newest once it is not', () => {
  const { store, say } = rig()
  let draws = 0
  const Whole = () => { draws++; return <i>{useSnapshot().home}</i> }
  const Part = () => { draws++; return <b>{useSnapshotSelector(snapshot => snapshot.home)}</b> }
  const show = (still: boolean) => act(() => root.render(<StoreProvider store={store}><Still still={still}><Whole /><Part /></Still></StoreProvider>))
  show(false)
  say('two')
  expect(host.textContent).toBe('twotwo')
  show(true)
  const before = draws
  say('three')
  say('four')
  expect(draws).toBe(before)
  expect(host.textContent).toBe('twotwo')
  show(false)
  expect(host.textContent).toBe('fourfour')
  say('five')
  expect(host.textContent).toBe('fivefive')
})

it('hands down the same scope for as long as it says the same', () => {
  const panes = new Set<unknown>(), mounts = new Set<unknown>()
  const Reader = () => { panes.add(usePane()); mounts.add(useMount()); return null }
  const show = (session: string) => act(() => root.render(
    <PaneProvider scope={{ paneId: 'p' as never, view: { kind: 'conversation', session } as never, sessionKey: session as never }}>
      <MountProvider scope={{ area: 'main', id: 'p', view: { kind: 'conversation', session } as never }}><Reader /></MountProvider>
    </PaneProvider>))
  show('a'); show('a'); show('a')
  expect([panes.size, mounts.size]).toEqual([1, 1])
  show('b')
  expect([panes.size, mounts.size]).toEqual([2, 2])
})

it('hands down lasting shell actions that do what the newest do', () => {
  const did: string[] = [], seen = new Set<ShellActions>()
  const Reader = () => { const shell = useShell(); seen.add(shell); return <button onClick={() => { shell.openRuntimes(); shell.openAgents('dex') }} /> }
  const actions = (name: string): ShellActions => ({
    chooseProject: () => {}, signIn: () => {}, openUsage: () => {}, reviewImports: () => {},
    openRuntimes: () => { did.push(name) }, openAgents: focus => { did.push(`${name} ${focus}`) },
  })
  act(() => root.render(<ShellProvider actions={actions('first')}><Reader /></ShellProvider>))
  act(() => root.render(<ShellProvider actions={actions('second')}><Reader /></ShellProvider>))
  act(() => host.querySelector('button')!.click())
  expect(did).toEqual(['second', 'second dex'])
  expect(seen.size).toBe(1)
  // What a shell does not offer stays absent: callers ask.
  expect([...seen][0]!.openAddRuntime).toBeUndefined()
})
