import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { itemId, type AgentItem, type PlanItem } from '@harnessdesk/protocol'
import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppStore } from '../state/store'
import { ItemView } from './Items'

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
const render = (item: AgentItem) => {
  const snapshot = emptySnapshot()
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><ItemView item={item} /></StoreProvider>))
}

const plan = {
  id: itemId('plan'), type: 'plan',
  text: '# Update page title\n\n## Summary\n\nChange the title in `index.html`.\n\n## Steps\n\n- Edit the `<title>` element.\n- Check the diff.\n\n<script>alert(1)</script>',
} satisfies PlanItem

it('draws a proposed plan as Markdown, not as a checklist of its raw lines (#2441)', () => {
  render(plan)
  expect(container.querySelector('h1')?.textContent).toBe('Update page title')
  expect([...container.querySelectorAll('h2')].map(heading => heading.textContent)).toEqual(['Summary', 'Steps'])
  expect([...container.querySelectorAll('li')].map(step => step.textContent)).toEqual(['Edit the <title> element.', 'Check the diff.'])
  expect(container.querySelector('code')?.textContent).toBe('index.html')
  expect(container.textContent).not.toContain('# Update')
  expect(container.textContent).not.toContain('`')
  expect(container.querySelector('script')).toBeNull()
})
