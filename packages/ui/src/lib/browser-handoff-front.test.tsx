import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { sessionBrowserProfile, sessionKey, type Approval, type RuntimeId } from '@harnessdesk/protocol'

import type { DesktopBridge } from './desktop'
import type { AppSnapshot } from '../state/store'
import { useFrontBrowserHandoffs } from './browser-handoff-front'

/** A hand-off brings its page forward once, and only where the page is: the in-app pane. */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  ;(window as { harnessdesk?: Partial<DesktopBridge> }).harnessdesk = { platform: 'darwin', browserReady: () => {} } as Partial<DesktopBridge> as DesktopBridge
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  delete (window as { harnessdesk?: DesktopBridge }).harnessdesk
})

const RUNTIME = 'agent-a' as unknown as RuntimeId
const KEY = sessionKey(RUNTIME, 'session-1')
const handoff = (id: string) => ({
  key: KEY,
  approval: { id, sessionId: 'session-1', requestedAt: 0, type: 'permission', summary: 'Agent A needs you', reason: 'Sign in', browser: { kind: 'handoff', reason: 'Sign in' }, options: [] } as unknown as Approval,
})

const Probe = (props: { approvals: AppSnapshot['approvals']; placement: AppSnapshot['browserPrefs']['placement']; focus: (profile: string, options?: { force?: boolean }) => void }) => {
  useFrontBrowserHandoffs(props.approvals, props.placement, { focusDrivenBrowserTab: props.focus })
  return null
}

it('brings the conversation\'s page forward once per hand-off in the in-app pane', () => {
  const focus = vi.fn()
  const store = { focusDrivenBrowserTab: focus }
  const Stable = (props: { approvals: AppSnapshot['approvals'] }) => {
    useFrontBrowserHandoffs(props.approvals, 'pane', store)
    return null
  }
  const first = [handoff('one')]
  act(() => root.render(<Stable approvals={first} />))
  act(() => root.render(<Stable approvals={[...first]} />))
  expect(focus).toHaveBeenCalledTimes(1)
  expect(focus).toHaveBeenCalledWith(sessionBrowserProfile(RUNTIME, 'session-1'), { force: true })
  act(() => root.render(<Stable approvals={[handoff('one'), handoff('two')]} />))
  expect(focus).toHaveBeenCalledTimes(2)
})

it('leaves the pane where it is when the page is in the person\'s own browser or a separate window', () => {
  for (const placement of ['system', 'window'] as const) {
    const focus = vi.fn()
    act(() => root.render(<Probe approvals={[handoff(`held-${placement}`)]} placement={placement} focus={focus} />))
    expect(focus).not.toHaveBeenCalled()
  }
})

it('brings nothing forward without the in-app browser', () => {
  delete (window as { harnessdesk?: DesktopBridge }).harnessdesk
  const focus = vi.fn()
  act(() => root.render(<Probe approvals={[handoff('web')]} placement="pane" focus={focus} />))
  expect(focus).not.toHaveBeenCalled()
})
