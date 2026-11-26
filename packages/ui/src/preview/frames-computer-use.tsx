import { computerApprovalFixture } from './computer-fixture'
import { useMemo } from 'react'
import { sessionId, sessionKey, type Session, type RuntimeId } from '@harnessdesk/protocol'
import { ComputerSettingsSection } from '../components/ComputerSettings'
import { Approvals } from '../components/Approvals'
import { PaneProvider, StoreProvider } from '../state/context'
import { useTheme } from '../state/theme'
import { previewStore } from './harness'
import { previewSession } from './sidebar-fixture'
import { Frame } from './main'


const runtime = previewSession.runtime as RuntimeId
const key = sessionKey(runtime, sessionId('computer-preview'))
const ComputerApprovalFrame = ({ tier }: { tier: 'View only' | 'Click only' | 'Full' }) => {
  const store = useMemo(() => {
    const session = { ...previewSession, id: sessionId('computer-preview'), runtime, title: 'Native app access', turns: [], itemsLoaded: true } as unknown as Session
    return previewStore({ sessions: new Map([[key, session]]), activeSessionKey: key, approvals: [{ key, approval: computerApprovalFixture(tier) }] })
  }, [tier])
  return <Frame id={`computer-approval-${tier.toLowerCase().replace(' ', '-')}`} title={`Computer use approval · ${tier}`}>
    <div className="relative min-h-96"><StoreProvider store={store}><PaneProvider scope={{ paneId: `computer-${tier}` as never, view: { kind: 'conversation', session: key }, sessionKey: key }}><Approvals placement="docked" gatewayOnly /></PaneProvider></StoreProvider></div>
  </Frame>
}
const ComputerFrames = () => {
  useTheme()
  return <main className="grid gap-4 p-4">
    <Frame id="settings-computer" title="Settings › Computer use"><div className="p-4"><ComputerSettingsSection /></div></Frame>
    {(['View only', 'Click only', 'Full'] as const).map(tier => <ComputerApprovalFrame key={tier} tier={tier} />)}
  </main>
}
/** ?computer-use&theme=light and ?computer-use&theme=dark use the real settings and approval components. */
export const ComputerUseFrames = () => {
  const store = useMemo(() => previewStore({ theme: new URLSearchParams(window.location.search).get('theme') === 'dark' ? 'dark' : 'light' }), [])
  return <StoreProvider store={store}><ComputerFrames /></StoreProvider>
}
