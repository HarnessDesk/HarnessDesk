import { useMemo } from 'react'
import {
  actionPlaceholders,
  actionSentenceText,
  consentDetails,
  fillActionSentenceParts,
  runtimeId,
  sessionKey,
  type AgentItem,
  type Approval,
  type Session,
  type SessionId,
  type SessionKey,
  type Turn,
} from '@harnessdesk/protocol'

import { Approvals } from '../components/Approvals'
import { Conversation } from '../components/Conversation'
import { PaneProvider, StoreProvider } from '../state/context'
import { useTheme } from '../state/theme'
import { ConversationFrame } from './ConversationFrame'
import { previewPrimaryRuntime, previewStore } from './harness'
import { Frame } from './main'
import { previewSession } from './sidebar-fixture'

/**
 * A plugin's step waiting for the person, on the real transcript and the real card.
 *
 * `?plugin-step` draws two: an upload to testing, which may be allowed from now on, and a release to everyone, which
 * cannot be undone and is asked every time. Each card leads with the plugin's sentence, then its facts, whether it can
 * be undone and when an unanswered card becomes a no. The upload's notes are long enough to be cut short, so its card
 * offers the whole value.
 */
const RUNTIME = runtimeId('codex')
const CWD = '/workspace/storefront'
const KEYS = {
  upload: sessionKey(RUNTIME, 'plugin-step-upload' as SessionId),
  release: sessionKey(RUNTIME, 'plugin-step-release' as SessionId),
} as const

const user = (id: string, text: string): AgentItem => ({ id: id as never, type: 'userMessage', content: [{ type: 'text', text }] })
const step = (id: string, tool: string, args: Record<string, string>): AgentItem =>
  ({ id: id as never, type: 'toolCall', tool, source: { kind: 'mcp', server: 'harnessdesk' }, status: 'inProgress', args }) as AgentItem
const turn = (id: string, items: AgentItem[]): Turn => ({ id: id as never, status: 'inProgress', items })

const DEADLINE = 'No answer by Fri, Dec 20, 9:00 AM is a no.'

/** The card's sentence and facts as the host builds them from a declared sentence and the call's values. */
const asked = (template: string, values: Record<string, string>) => {
  const parts = fillActionSentenceParts(template, values)
  return { summary: actionSentenceText(parts), facts: consentDetails(values, actionPlaceholders(template)), parts }
}
// Notes long enough that the card cuts them short and offers the whole of them.
const NOTES = 'Fixes the checkout total when a coupon and a gift card are used together; moves the order history behind the account menu; ' +
  'adds a retry to the receipt email; updates the onboarding copy for new stores; and turns on the faster image loading for the product grid.'
const UPLOAD = asked('Upload build {build} of {app} to testing', { build: '42', app: 'Storefront', group: 'Internal testers', notes: NOTES })
const RELEASE = asked('Release build {build} of {app} to everyone', { build: '42', app: 'Storefront' })
const APPROVALS: { key: SessionKey; approval: Approval }[] = [{
  key: KEYS.upload,
  approval: {
    id: 'plugin-step-upload-ask' as never, sessionId: 'plugin-step-upload' as SessionId, turnId: 'ps-upload' as never, requestedAt: 0, type: 'permission',
    asks: 'action', summary: UPLOAD.summary, facts: UPLOAD.facts,
    reason: `Shipper waits for your say before this step. It can be undone. ${DEADLINE}`,
    step: { plugin: 'Shipper', undoable: true, deadlineAt: Date.UTC(2026, 11, 20, 17), parts: UPLOAD.parts },
    options: [
      { id: 'allow', label: 'Allow once', intent: 'approve' },
      { id: 'standing', label: 'From now on', intent: 'approveAlways', description: 'Goes ahead without asking in this project from now on. Change it in Settings › Lead.' },
      { id: 'refuse', label: 'Refuse', intent: 'deny' },
    ],
  },
}, {
  key: KEYS.release,
  approval: {
    id: 'plugin-step-release-ask' as never, sessionId: 'plugin-step-release' as SessionId, turnId: 'ps-release' as never, requestedAt: 0, type: 'permission',
    asks: 'action', summary: RELEASE.summary, facts: RELEASE.facts,
    reason: `Shipper waits for your say before this step. It cannot be undone. ${DEADLINE}`,
    step: { plugin: 'Shipper', undoable: false, deadlineAt: Date.UTC(2026, 11, 20, 17), parts: RELEASE.parts },
    options: [
      { id: 'allow', label: 'Allow once', intent: 'approve' },
      { id: 'refuse', label: 'Refuse', intent: 'deny' },
    ],
  },
}]

const stepStore = (theme: 'light' | 'dark') => {
  const base = previewSession as unknown as Session
  const sessions = new Map(previewStore().getSnapshot().sessions)
  const conversation = (key: SessionKey, title: string, turns: Turn[]): Session => ({
    ...base, id: key.split('\u0000')[1] as SessionId, runtime: RUNTIME, title, cwd: CWD, goal: null,
    status: { type: 'active' }, itemsLoaded: true, turns,
  })
  sessions.set(KEYS.upload, conversation(KEYS.upload, 'Send the build to testers', [turn('ps-upload', [
    user('ps-u-u', 'Send build 42 to the internal testers.'),
    step('ps-u-s', 'upload', { build: '42', app: 'Storefront' }),
  ])]))
  sessions.set(KEYS.release, conversation(KEYS.release, 'Release the build', [turn('ps-release', [
    user('ps-r-u', 'Testing looks good. Release build 42.'),
    step('ps-r-s', 'release', { build: '42', app: 'Storefront' }),
  ])]))
  return previewStore({ sessions: sessions as never, runtimes: [previewPrimaryRuntime()], approvals: APPROVALS as never, theme })
}

const Pane = ({ id, sessionKey: key }: { id: string; sessionKey: SessionKey }) => (
  <PaneProvider scope={{ paneId: id as never, view: { kind: 'conversation', session: key }, sessionKey: key }}>
    <ConversationFrame>
      <Conversation onChooseProject={() => {}} onSignIn={() => {}} onOpenUsage={() => {}} onOpenRuntimes={() => {}} />
      <Approvals />
    </ConversationFrame>
  </PaneProvider>
)

const PluginStepPanes = () => {
  useTheme()
  return <main className="grid gap-4 p-4">
    <Frame id="plugin-step-upload" title="A plugin step that may be allowed from now on">
      <div className="relative flex h-[560px] min-h-0 flex-col"><Pane id="plugin-step-upload-pane" sessionKey={KEYS.upload} /></div>
    </Frame>
    <Frame id="plugin-step-release" title="A plugin step that is asked every time">
      <div className="relative flex h-[560px] min-h-0 flex-col"><Pane id="plugin-step-release-pane" sessionKey={KEYS.release} /></div>
    </Frame>
  </main>
}

export const PluginStepFrames = () => {
  const store = useMemo(() => stepStore(new URLSearchParams(window.location.search).get('theme') === 'dark' ? 'dark' : 'light'), [])
  return <StoreProvider store={store}><PluginStepPanes /></StoreProvider>
}
