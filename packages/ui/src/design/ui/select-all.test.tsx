import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it } from 'vitest'
import { Input } from './input'
import { Textarea } from './textarea'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it('⌘A selects the whole field, after the caller’s own handler, and leaves ⌃A to the platform', async () => {
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  const seen: string[] = []
  try {
    await act(async () => root.render(<>
      <Textarea aria-label="Task" defaultValue="Write the handoff" onKeyDown={event => { seen.push(event.key) }} />
      <Input aria-label="Name" defaultValue="Storefront" />
      <Input aria-label="Held" defaultValue="Storefront" onKeyDown={event => event.preventDefault()} />
    </>))
    const press = (field: HTMLInputElement | HTMLTextAreaElement, keys: KeyboardEventInit) => {
      field.setSelectionRange(3, 3)
      const event = new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true, ...keys })
      act(() => { field.dispatchEvent(event) })
      return [field.selectionStart, field.selectionEnd]
    }
    const task = host.querySelector('textarea')!
    const [name, held] = [...host.querySelectorAll('input')]
    expect(press(task, { metaKey: true })).toEqual([0, 17])
    expect(seen).toEqual(['a'])
    expect(press(name!, { metaKey: true })).toEqual([0, 10])
    expect(press(name!, { ctrlKey: true })).toEqual([3, 3])
    expect(press(held!, { metaKey: true })).toEqual([3, 3])
  } finally { await act(async () => root.unmount()); host.remove() }
})
