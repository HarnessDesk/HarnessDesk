import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppStore } from '../state/store'
import { ResetDialog } from './GitDialogs'

/**
 * A hard reset replaces files Git does not track, which no list of changes
 * ever showed. The host refuses the first ask and names them; the same dialog
 * then asks for those, and only a second press sends the person's yes. That
 * button stands where the first one was, so the press has to be meant for it.
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
let now: number
/** Time enough to have read the question. */
const wait = (ms = 1000): void => { now += ms }

beforeEach(() => {
  now = 1_000_000
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
})

const refusal = (names: string, seen: string, files = names.split(', ')): Error =>
  Object.assign(new Error(`Files in app would be overwritten: ${names}.`), { code: 'ignoredFilesInTheWay', data: { seen, files } })

const mount = (...answers: (Error | null)[]) => {
  const request = vi.fn(async (_method: string, _params: unknown) => {
    const answer = answers.shift() ?? null
    if (answer) throw answer
    return null
  })
  const onDone = vi.fn()
  const snapshot = emptySnapshot()
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, transport: { request }, notice: vi.fn() } as unknown as AppStore
  act(() => root.render(
    <StoreProvider store={store}>
      <ResetDialog root="/repo/app" to="aaaa1111111" subject="Settings" branch="main" onDone={onDone} />
    </StoreProvider>,
  ))
  const button = (label: string): HTMLButtonElement | undefined =>
    [...document.querySelectorAll('button')].find((one) => one.textContent?.startsWith(label)) as HTMLButtonElement | undefined
  const press = async (label: string): Promise<void> => {
    const found = button(label)
    if (!found) throw new Error(`no button reads "${label}"`)
    await act(async () => { found.click() })
  }
  /** Enter on a button as a browser has it: the key goes down, again and again while held, and each presses unless refused. */
  const enter = async (label: string, repeat = false): Promise<void> => {
    const found = button(label)
    if (!found) throw new Error(`no button reads "${label}"`)
    await act(async () => {
      if (found.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, repeat }))) found.click()
    })
  }
  return { request, onDone, button, press, enter }
}

it('takes the second yes also when the clock of the computer was set back while the question stood', async () => {
  const { request, onDone, button, press } = mount(refusal('.env', 'first'))
  await press('Hard')
  await press('Reset')
  expect(button('Overwrite and reset')).toBeDefined()
  const day = Date.now() - 86_400_000
  vi.spyOn(Date, 'now').mockImplementation(() => day)
  wait()
  await press('Overwrite and reset')
  expect(request).toHaveBeenCalledTimes(2)
  expect(onDone).toHaveBeenCalled()
})

it('names the files a hard reset would replace, and replaces them on a second yes', async () => {
  const { request, onDone, button, press } = mount(refusal('.env', 'first'))
  await press('Hard')
  await press('Reset and discard')
  expect(request).toHaveBeenLastCalledWith('git/reset', { root: '/repo/app', to: 'aaaa1111111', mode: 'hard' })
  expect(document.body.textContent).toContain('Files in app would be overwritten: .env.')
  expect(onDone).not.toHaveBeenCalled()
  expect(button('Reset and discard')).toBeUndefined()

  wait()
  await press('Overwrite and reset')
  expect(request).toHaveBeenLastCalledWith('git/reset', { root: '/repo/app', to: 'aaaa1111111', mode: 'hard', overwriteIgnored: 'first' })
  expect(onDone).toHaveBeenCalledWith(true)
})

it('takes no yes from a press that came as the question did', async () => {
  const { request, onDone, press, enter } = mount(refusal('.env', 'first'))
  await press('Hard')
  await press('Reset and discard')
  await press('Overwrite and reset')
  wait(400)
  await press('Overwrite and reset')
  await enter('Overwrite and reset')
  expect(request).toHaveBeenCalledTimes(1)
  expect(onDone).not.toHaveBeenCalled()

  wait()
  await press('Overwrite and reset')
  expect(request).toHaveBeenCalledTimes(2)
  expect(request).toHaveBeenLastCalledWith('git/reset', { root: '/repo/app', to: 'aaaa1111111', mode: 'hard', overwriteIgnored: 'first' })
})

it('takes no yes from a key held down since before the question', async () => {
  const { request, press, enter } = mount(refusal('.env', 'first'))
  await press('Hard')
  await enter('Reset and discard')
  wait()
  await enter('Overwrite and reset', true)
  wait()
  await enter('Overwrite and reset', true)
  expect(request).toHaveBeenCalledTimes(1)

  await enter('Overwrite and reset')
  expect(request).toHaveBeenLastCalledWith('git/reset', { root: '/repo/app', to: 'aaaa1111111', mode: 'hard', overwriteIgnored: 'first' })
})

it('starts the wait again when it asks about other files', async () => {
  const { request, press } = mount(refusal('.env', 'first'), refusal('.env, site.key', 'second'))
  await press('Hard')
  await press('Reset and discard')
  wait()
  await press('Overwrite and reset')
  await press('Overwrite and reset')
  expect(request).toHaveBeenCalledTimes(2)
  wait()
  await press('Overwrite and reset')
  expect(request).toHaveBeenLastCalledWith('git/reset', { root: '/repo/app', to: 'aaaa1111111', mode: 'hard', overwriteIgnored: 'second' })
})

it('asks again when the files changed, and forgets the question when another mode is picked', async () => {
  const { request, button, press } = mount(refusal('.env', 'first'), refusal('.env, site.key', 'second'))
  await press('Hard')
  await press('Reset and discard')
  wait()
  await press('Overwrite and reset')
  expect(document.body.textContent).toContain('.env, site.key')

  await press('Mixed')
  expect(document.body.textContent).not.toContain('would be overwritten')
  await press('Hard')
  expect(button('Overwrite and reset')).toBeUndefined()
  await press('Reset and discard')
  expect(request).toHaveBeenLastCalledWith('git/reset', { root: '/repo/app', to: 'aaaa1111111', mode: 'hard' })
})

it('lists every file when there are more than the sentence names', async () => {
  const files = Array.from({ length: 8 }, (_, n) => `conf/${n}.key`)
  const { press } = mount(refusal(`${files.slice(0, 5).join(', ')} and 3 more`, 'first', files), refusal('.env', 'second'))
  await press('Hard')
  await press('Reset and discard')
  const list = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Files that would be overwritten"]')
  expect(list?.value.split('\n')).toEqual(files)
  expect(list?.readOnly).toBe(true)

  wait()
  await press('Overwrite and reset')
  expect(document.querySelector('textarea')).toBeNull()
})

it('leaves the button as it is after any other refusal', async () => {
  const { button, press } = mount(new Error('Could not reset: index.lock exists.'))
  await press('Hard')
  await press('Reset and discard')
  expect(document.body.textContent).toContain('index.lock')
  expect(button('Reset and discard')).toBeDefined()
})
