import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runtimeId, type AgentEvent, type ConfigOption } from '@harnessdesk/protocol'

import { StoreProvider, useSnapshot } from '../state/context'
import { AppStore } from '../state/store'
import { startKey } from './agent-default'
import type { TransportEvents } from './transport'
import { useAskAgentStart } from './use-agent-start'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const agent = runtimeId('alpha')
const options: ConfigOption[] = [{ id: 'model', label: 'Model', category: 'model', type: 'select', currentValue: 'small', choices: [{ value: 'small', label: 'Small' }] }]

let container: HTMLDivElement
let root: Root
let store: AppStore
/** Each unanswered read, oldest first. */
let reads: (() => void)[]
let asked: number

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  store = new AppStore('ws://localhost:0/')
  reads = []
  asked = 0
  vi.spyOn(store.transport, 'request').mockImplementation(((method: string, params: { fresh?: boolean }) => {
    if (method !== 'runtime/sessionDefaults' || !params.fresh) return Promise.resolve(null)
    asked++
    return new Promise(resolve => { reads.push(() => resolve(options)) })
  }) as never)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const Page = ({ open }: { readonly open: boolean }) => {
  useAskAgentStart(agent, '/project', open)
  return <p>{useSnapshot().startModels[startKey(agent, '/project')]?.model ?? 'not known'}</p>
}
/** Runs one step and lets what it changes reach the page: the store tells it within 32 ms (`coalesce`). */
const step = (run: () => void): Promise<void> => act(async () => { run(); await new Promise(resolve => setTimeout(resolve, 45)) })
const show = (open: boolean): Promise<void> => step(() => root.render(<StoreProvider store={store}><Page open={open} /></StoreProvider>))
const send = (event: object): Promise<void> => step(() =>
  (store.transport as unknown as { handlers: TransportEvents }).handlers.onEvent(agent, { runtime: agent, ...event } as AgentEvent))
const answer = (): Promise<void> => step(() => reads.shift()!())

it('has the answer after the first opening when waking the agent changes its catalogue before it answers', async () => {
  await show(true)
  await send({ type: 'catalog/changed' })
  await answer()
  expect(container.textContent).toBe('small')
  expect(asked).toBe(1)
})

it('asks again when the catalogue changes after the answer, and keeps that one', async () => {
  await show(true)
  await answer()
  await send({ type: 'catalog/changed' })
  expect(asked).toBe(2)
  await answer()
  expect(container.textContent).toBe('small')
})

it('asks once more at most for one opening, whatever the agent sends after each read', async () => {
  await show(true)
  for (let turn = 0; turn < 4 && reads.length; turn++) {
    await answer()
    await send({ type: 'catalog/changed' })
  }
  expect(asked).toBe(2)
  // The next opening may ask again.
  await show(false)
  await show(true)
  expect(asked).toBe(3)
})

it('asks again when the account changes while the answer is on its way, and drops that answer', async () => {
  await show(true)
  await send({ type: 'account/changed' })
  expect(asked).toBe(2)
  await answer()
  expect(container.textContent).toBe('not known')
  await answer()
  expect(container.textContent).toBe('small')
})

it('asks nothing while it is closed', async () => {
  await show(false)
  await send({ type: 'catalog/changed' })
  expect(asked).toBe(0)
})
