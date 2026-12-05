import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it } from 'vitest'
import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppStore } from '../state/store'
import { GeneralSection, KeepAgentsRunningRow } from './SettingsYou'

const render = (node: React.ReactNode, keepAgentsRunning = false) => renderToStaticMarkup(
  <StoreProvider store={{ getSnapshot: () => ({ ...emptySnapshot(), keepAgentsRunning }), subscribe: () => () => {} } as unknown as AppStore}>{node}</StoreProvider>)

afterEach(() => { delete (window as { harnessdesk?: unknown }).harnessdesk })

it('offers the switch only in the macOS desktop app', () => {
  expect(render(<GeneralSection rows={null} />)).not.toContain('Keep agents running')
  ;(window as { harnessdesk?: unknown }).harnessdesk = { platform: 'darwin' }
  expect(render(<GeneralSection rows={null} />)).toContain('Keep agents running after HarnessDesk quits')
})

it('says what quitting does and that a sleeping Mac runs nothing', () => {
  const off = render(<KeepAgentsRunningRow />)
  expect(off).toContain('stays in the menu bar until they finish, then quits')
  expect(off).toContain('Nothing runs while your Mac sleeps')
  expect(off).toContain('aria-checked="false"')
  expect(render(<KeepAgentsRunningRow />, true)).toContain('aria-checked="true"')
})
