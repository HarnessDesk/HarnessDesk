import { act, useEffect, useRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { ComposerFacts, ComposerSend, ComposerShell, ComposerText, ComposerTools } from '../design'
import { restingWords, STOP_SETTLE_MS, useComposerPrompt, useComposerRest, useStopPress } from './use-composer-rest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLElement, root: Root
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove() })

const stop = vi.fn()
const Box = ({ chat = 'one', may = true, keep }: { chat?: string; may?: boolean; keep?: string }) => {
  const [text, setText] = useState(''), [menu, setMenu] = useState(false)
  // As the app does: another chat's words come after it is first drawn.
  useEffect(() => { if (keep !== undefined) setText(keep) }, [chat])
  const rest = useComposerRest({ may, holds: text.length > 0, chat })
  return <div data-slot="conversation-shell"><ComposerShell {...rest.shell} facts={<ComposerFacts>Plan</ComposerFacts>}>
    <ComposerText value={text} onChange={event => setText(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') { setText(''); rest.sent() } }} />
    <ComposerTools><button aria-label="Model" aria-expanded={menu} onClick={() => setMenu(was => !was)} /><ComposerSend aria-label="Stop" onClick={stop} /></ComposerTools>
  </ComposerShell></div>
}
const box = () => host.querySelector<HTMLElement>('[data-slot="composer"]')!
const field = () => host.querySelector('textarea')!
const rests = () => box().hasAttribute('data-resting')
const type = (text: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field(), text)
  field().dispatchEvent(new Event('input', { bubbles: true }))
})
const settle = () => act(async () => { await new Promise(done => setTimeout(done, 5)) })
const draw = (props: Parameters<typeof Box>[0] = {}) => act(() => root.render(<Box {...props} />))

test('a box nobody writes in is one line, and a press on it opens it and puts the keyboard in it', () => {
  draw()
  expect(rests()).toBe(true)
  expect(host.querySelector('[data-slot="composer-facts"]')?.textContent).toBe('Plan')
  expect(host.querySelector('[data-slot="conversation-shell"]')?.hasAttribute('data-box-rests')).toBe(true)
  act(() => field().click())
  expect(rests()).toBe(false)
  expect(host.querySelector('[data-slot="composer-facts"]')).toBeNull()
  expect(host.querySelector('[data-slot="conversation-shell"]')?.hasAttribute('data-box-rests')).toBe(false)
  expect(document.activeElement).toBe(field())
})

test('its facts open it by key as well, and its coin does what it does without opening it', () => {
  draw()
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="Stop"]')!.click())
  expect(stop).toHaveBeenCalledOnce()
  expect(rests()).toBe(true)
  act(() => host.querySelector<HTMLButtonElement>('[data-slot="composer-facts"]')!.click())
  expect(rests()).toBe(false)
  expect(document.activeElement).toBe(field())
})

test('the keyboard alone does not open it; the first letter does, in the same field', () => {
  draw()
  const was = field()
  act(() => was.focus())
  expect(rests()).toBe(true)
  type('2')
  expect(rests()).toBe(false)
  expect(field()).toBe(was)
  expect(was.value).toBe('2')
})

test('emptied by the person it stays open under their hands; once sent it rests and keeps the keyboard', async () => {
  draw()
  act(() => field().focus())
  type('Keep the filter')
  type('')
  expect(rests()).toBe(false)
  type('Keep the filter')
  act(() => { field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
  expect(field().value).toBe('')
  expect(rests()).toBe(true)
  expect(document.activeElement).toBe(field())
})

test('it rests again once the person is somewhere else, and not while they are in a menu of its own', async () => {
  draw()
  act(() => field().click())
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="Model"]')!.click())
  act(() => field().blur())
  await settle()
  expect(rests()).toBe(false)
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="Model"]')!.click())
  act(() => { document.dispatchEvent(new Event('pointerup', { bubbles: true })) })
  await settle()
  expect(rests()).toBe(true)
})

test('it keeps its height while a pointer is down, and while what stands over it is being used', async () => {
  act(() => root.render(<><div data-slot="conversation-dock"><button aria-label="Stop storefront" /><Box /></div><p>The chat.</p></>))
  const down = (on: Element) => act(() => { on.dispatchEvent(new Event('pointerdown', { bubbles: true })); field().blur() })
  const up = (on: Element) => act(() => { on.dispatchEvent(new Event('pointerup', { bubbles: true })) })
  act(() => field().click())
  const over = host.querySelector('[aria-label="Stop storefront"]')!, chat = host.querySelector('p')!
  down(over); await settle()
  expect(rests()).toBe(false)
  up(over); await settle()
  expect(rests()).toBe(false)
  down(chat); await settle()
  expect(rests()).toBe(false)
  up(chat); await settle()
  expect(rests()).toBe(true)
})

test('words stay open wherever the person goes, another chat starts at rest, and a new chat’s box never rests', async () => {
  draw()
  type('Half a sentence')
  act(() => field().blur())
  await settle()
  expect(rests()).toBe(false)
  type('')
  draw({ chat: 'two' })
  await settle()
  expect(rests()).toBe(true)
  // The words of the chat that is left are still there in the first drawing of the next one.
  type('Half a sentence')
  draw({ chat: 'one', keep: '' })
  await settle()
  expect(field().value).toBe('')
  expect(rests()).toBe(true)
  // One that has words of its own is open, and stays so when they are taken out again.
  draw({ chat: 'two', keep: 'Another half' })
  expect(rests()).toBe(false)
  type('')
  expect(rests()).toBe(false)
  draw({ chat: 'one', keep: '' })
  draw({ chat: 'two' })
  // Left open and empty, and come back to: it rests.
  act(() => field().click())
  draw({ chat: 'one' })
  expect(rests()).toBe(true)
  draw({ chat: 'two' })
  expect(rests()).toBe(true)
  draw({ chat: 'two', may: false })
  expect(rests()).toBe(false)
})

test('the hints come with the open box, and go again where they do not fit', () => {
  const words = 'Type a reply — / for commands, @ for files'
  let room = 700
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ font: '', measureText: (text: string) => ({ width: text.length * 7 }) } as never)
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => room)
  let looks = () => {}
  vi.stubGlobal('ResizeObserver', class { constructor(callback: () => void) { looks = callback } observe() {} disconnect() {} })
  const Prompt = ({ resting }: { resting: boolean }) => {
    const box = useRef<HTMLTextAreaElement>(null)
    return <textarea ref={box} placeholder={useComposerPrompt(box, words, resting)} />
  }
  try {
    act(() => root.render(<Prompt resting />))
    expect(field().placeholder).toBe('Type a reply')
    act(() => root.render(<Prompt resting={false} />))
    expect(field().placeholder).toBe(words)
    room = 200
    act(() => looks())
    expect(field().placeholder).toBe('Type a reply')
  } finally { vi.restoreAllMocks(); vi.unstubAllGlobals() }
})

test('at rest it asks in short, without the hints about how to type', () => {
  expect(restingWords('Type a reply — / for commands, @ for files')).toBe('Type a reply')
  expect(restingWords('Message the Team')).toBe('Message the Team')
})

test('the second half of a double press on Send opens nothing and leaves the keyboard in the words', () => {
  draw()
  act(() => field().click())
  type('Go')
  act(() => { field().focus(); field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
  expect(rests()).toBe(true)
  const press = (type: string, detail: number) => { const event = new MouseEvent(type, { bubbles: true, cancelable: true, detail }); act(() => { box().dispatchEvent(event) }); return event }
  expect(press('mousedown', 2).defaultPrevented).toBe(true)
  press('click', 2)
  expect(rests()).toBe(true)
  expect(press('mousedown', 1).defaultPrevented).toBe(false)
  press('click', 1)
  expect(rests()).toBe(false)
})

test('a Stop that takes Send’s place is not pressed by what was meant for Send, and does not take the keyboard', () => {
  vi.useFakeTimers()
  const pressed = vi.fn()
  const Coin = ({ shown, chat = 'one' }: { shown: boolean; chat?: string }) => { const stop = useStopPress(shown, pressed, chat); return shown ? <button {...stop}>Stop</button> : null }
  const show = (props: Parameters<typeof Coin>[0]) => act(() => root.render(<Coin {...props} />))
  const press = (detail: number) => {
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true, detail }), on = host.querySelector('button')!
    act(() => { on.dispatchEvent(down); on.dispatchEvent(new MouseEvent('click', { bubbles: true, detail })) })
    return down.defaultPrevented
  }
  show({ shown: false }); show({ shown: true })
  expect(press(1)).toBe(true)
  expect(pressed).not.toHaveBeenCalled()
  vi.advanceTimersByTime(STOP_SETTLE_MS)
  expect(press(2)).toBe(true)
  expect(pressed).not.toHaveBeenCalled()
  expect(press(1)).toBe(false)
  expect(pressed).toHaveBeenCalledOnce()
  // Another chat's stood already.
  show({ shown: false }); show({ shown: true, chat: 'two' })
  press(1)
  expect(pressed).toHaveBeenCalledTimes(2)
  vi.useRealTimers()
})

test('the air a box opens into is that of an empty one, whatever was just sent', () => {
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(700)
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.hasAttribute('data-resting') ? 44 : 84 + (Number.parseFloat(this.querySelector('textarea')!.style.height) || 0)
  })
  draw()
  act(() => field().click())
  type('Nine lines')
  field().style.height = '158px'
  act(() => { field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
  expect(rests()).toBe(true)
  expect(host.querySelector<HTMLElement>('[data-slot="conversation-shell"]')!.style.getPropertyValue('--box-air')).toBe('40px')
  expect(field().style.height).toBe('')
  vi.restoreAllMocks()
})
