import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { previewStore } from '../preview/harness'
import { StoreProvider } from '../state/context'
import { registerView, ViewHost } from './views'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it('keeps what is beside a tool that cannot be drawn, and draws another tool by itself', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const tool = { label: 'Tool', icon: () => null, mounts: ['right'], defaultMount: 'right' } as const
  registerView({ ...tool, kind: 'git', component: () => { throw new TypeError('no') } })
  registerView({ ...tool, kind: 'changes', component: () => <p>Two files</p> })
  const box = document.createElement('div'), root = createRoot(box, { onCaughtError: () => {} })
  const show = (kind: 'git' | 'changes') => act(() => root.render(<StoreProvider store={previewStore()}><p>Beside</p><ViewHost view={{ kind } as never} /></StoreProvider>))
  show('git')
  expect(box.textContent).toBe('BesideThis part couldn’t be shown.Try again')
  show('changes')
  expect(box.textContent).toBe('BesideTwo files')
  act(() => root.unmount())
  vi.restoreAllMocks()
})
