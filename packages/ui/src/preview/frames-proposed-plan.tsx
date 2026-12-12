import { ConversationFrame } from './ConversationFrame'
import { useMemo } from 'react'
import { itemId, type AgentItem } from '@harnessdesk/protocol'
import { Conversation } from '../components/Conversation'
import { PaneProvider, StoreProvider } from '../state/context'
import { useTheme } from '../state/theme'
import { Frame } from './main'
import { previewStore } from './harness'
import { SIDE_BY_SIDE_KEYS, sideBySideStore } from './side-by-side-fixture'

/** A plan-mode turn as an agent returns it: its plan is the agent's own Markdown. */
const ITEMS: AgentItem[] = [
  { id: itemId('ask'), type: 'userMessage', content: [{ type: 'text', text: "Plan how to change the page title in index.html to 'Corner Shop — Today'." }] },
  { id: itemId('look'), type: 'assistantMessage', phase: 'commentary', text: 'I’ll read the current title, then write the plan without changing files.' },
  {
    id: itemId('plan'), type: 'plan',
    text: `# Update page title

## Summary

Change the document title in \`index.html\` from \`Corner Shop\` to \`Corner Shop — Today\`.

## Implementation

- Edit the existing \`<title>\` element in \`index.html\`.
- Keep the surrounding markup, metadata and stylesheet link as they are.

## Test plan

- Confirm \`index.html\` contains exactly \`<title>Corner Shop — Today</title>\`.
- Review the diff: only the title text changed.`,
  },
]

const PlanFrames = () => {
  useTheme()
  return <main className="p-4 grid gap-4">
    <Frame id="proposed-plan" title="A proposed plan, as the agent wrote it">
      <div className="h-[820px]">
        <PaneProvider scope={{ paneId: 'plan-preview' as never, view: { kind: 'conversation', session: SIDE_BY_SIDE_KEYS[0]! }, sessionKey: SIDE_BY_SIDE_KEYS[0]! }}>
          <ConversationFrame><Conversation onChooseProject={() => {}} onSignIn={() => {}} onOpenUsage={() => {}} onOpenRuntimes={() => {}} /></ConversationFrame>
        </PaneProvider>
      </div>
    </Frame>
  </main>
}

/** The real conversation surface with a plan-mode turn, placeholder identities only. */
export const ProposedPlanFrames = () => {
  const store = useMemo(() => {
    const snapshot = sideBySideStore({ noGoal: true }).getSnapshot()
    const sessions = new Map([...snapshot.sessions].map(([key, session]) => [key, {
      ...session, status: { type: 'active' as const },
      turns: [{ id: `${session.id}-plan` as never, status: 'inProgress' as const, items: ITEMS }],
    }]))
    const theme = new URLSearchParams(window.location.search).get('theme') === 'dark' ? 'dark' : 'light'
    return previewStore({ ...snapshot, sessions, theme })
  }, [])
  return <StoreProvider store={store}><PlanFrames /></StoreProvider>
}
