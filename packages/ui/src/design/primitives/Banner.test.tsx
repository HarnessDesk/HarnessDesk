import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'

import { Banner, BannerAction, BannerStack } from './Banner'

const host = document.createElement('div')
document.body.append(host)
const root = createRoot(host)
afterEach(async () => { await act(() => root.render(null)) })

it('renders nothing when there is no message', async () => {
  await act(() => root.render(<Banner title="" onDismiss={vi.fn()} />))
  expect(host.innerHTML).toBe('')
})

it('uses a success tile and accepts a mark in its footprint', async () => {
  await act(() => root.render(<Banner tone="success" title="Saved" mark={<span>Alpha</span>} />))
  expect(host.querySelector('[data-slot="icon-tile"][data-tone="success"]')?.textContent).toBe('Alpha')
  expect(host.querySelector('[data-slot="icon-tile"]')?.getAttribute('data-shape')).toBe('face')
})

it('gets compact floating presentation from its host and ignores the legacy size prop', async () => {
  await act(() => root.render(<Banner compact title="Saved" />))
  expect(host.querySelector('[data-compact]')).toBeNull()
  await act(() => root.render(<BannerStack><Banner title="Saved" /></BannerStack>))
  expect(host.querySelector('[data-compact][data-floating]')).not.toBeNull()
})

it('counts fragment actions, stacks three, and demotes additional primary actions', async () => {
  await act(() => root.render(<Banner title="Choose" actions={<>
    <BannerAction>First</BannerAction><BannerAction>Second</BannerAction><BannerAction>Third</BannerAction>
  </>} />))
  expect(host.querySelector('[data-stack]')).not.toBeNull()
  expect(host.querySelectorAll('button[data-variant="default"]')).toHaveLength(1)
  expect(host.querySelectorAll('button[data-variant="secondary"]')).toHaveLength(2)
})

it('puts a component’s own set of buttons under the copy when they would take more than half the card', async () => {
  const Answers = () => <><button type="button">Yes, a different kind</button><button type="button">No, the same kind</button></>
  const width = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.tagName === 'BUTTON' ? 180 : 0
  })
  const card = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.getAttribute('data-slot') === 'alert' ? 600 : 0
  })
  try {
    await act(() => root.render(<Banner title="This flow will not run yet" actions={<Answers />}>The checkout changed.</Banner>))
    expect(host.querySelector('[data-stack]')).not.toBeNull()
    width.mockImplementation(function (this: HTMLElement) { return this.tagName === 'BUTTON' ? 80 : 0 })
    await act(() => root.render(null))
    await act(() => root.render(<Banner title="This flow will not run yet" actions={<Answers />}>The checkout changed.</Banner>))
    expect(host.querySelector('[data-stack]')).toBeNull()
  } finally {
    width.mockRestore()
    card.mockRestore()
  }
})

it('omits empty title and detail nodes as well as an empty shell', async () => {
  await act(() => root.render(<Banner title={null}>Saved.</Banner>))
  expect(host.querySelector('[data-slot="alert-title"]')).toBeNull()
  await act(() => root.render(<Banner title="Saved">   </Banner>))
  expect(host.querySelector('[data-slot="alert-description"]')).toBeNull()
  await act(() => root.render(<Banner title="   ">{false}</Banner>))
  expect(host.innerHTML).toBe('')
})

it('opts into a stacked notice while keeping ordinary notices unchanged', async () => {
  await act(() => root.render(<Banner layout="stack" title="Finish in your browser" actions={<><BannerAction>Open the page again</BannerAction><BannerAction variant="secondary">Cancel</BannerAction></>}>Match this code.</Banner>))
  expect(host.querySelector('[data-slot="alert"]')?.getAttribute('data-layout')).toBe('stack')
  expect(host.querySelector('[data-slot="alert-title"]')?.textContent).toBe('Finish in your browser')
  expect(host.querySelector('[data-slot="alert-description"]')?.textContent).toBe('Match this code.')
  await act(() => root.render(<Banner title="Saved">Done</Banner>))
  expect(host.querySelector('[data-slot="alert"]')?.hasAttribute('data-layout')).toBe(false)
})
