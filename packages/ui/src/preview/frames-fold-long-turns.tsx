import { useMemo } from 'react'
import { runtimeId, sessionKey, type AgentItem, type Session, type SessionId, type SessionKey, type Turn } from '@harnessdesk/protocol'

import { Conversation } from '../components/Conversation'
import { PaneProvider, StoreProvider } from '../state/context'
import { useTheme } from '../state/theme'
import { ConversationFrame } from './ConversationFrame'
import { previewPrimaryRuntime, previewStore } from './harness'
import { Frame } from './main'
import { previewSession } from './sidebar-fixture'

/**
 * A long finished turn of described steps, folded; the same turn opened; and
 * a short one standing — on the real transcript.
 *
 * `?fold-long-turns` draws a build-and-debug turn on a small cart app whose
 * every shell call carries the sentence the agent wrote for it. Past a few
 * such sentences a finished turn folds to its count, like a templated one;
 * a turn of one to a few still stands, one line per sentence. The second
 * frame is the first turn again, for the shooter to open.
 */
const RUNTIME = runtimeId('codex')
const CWD = '/workspace/corner-shop'

const user = (id: string, text: string): AgentItem => ({ id: id as never, type: 'userMessage', content: [{ type: 'text', text }] })
const answer = (id: string, text: string): AgentItem => ({ id: id as never, type: 'assistantMessage', phase: 'final', text })
const said = (id: string, text: string): AgentItem => ({ id: id as never, type: 'assistantMessage', text })
const shell = (id: string, command: string, description: string, output: string, exitCode = 0): AgentItem =>
  ({
    id: id as never, type: 'toolCall', tool: 'Bash', source: { kind: 'builtin' }, status: 'completed',
    args: { command, description },
    result: [{ type: 'json', value: { commandLine: command, combinedOutput: output, exitCode } }],
  }) as AgentItem
const read = (id: string, path: string): AgentItem =>
  ({ id: id as never, type: 'toolCall', tool: 'Read', source: { kind: 'builtin' }, status: 'completed', args: { file_path: `${CWD}/${path}` } }) as AgentItem
const edit = (id: string, path: string, before: string, after: string): AgentItem =>
  ({
    id: id as never, type: 'toolCall', tool: 'Edit', source: { kind: 'builtin' }, status: 'completed',
    args: { file_path: `${CWD}/${path}`, old_string: before, new_string: after },
  }) as AgentItem

const LONG_ASK = 'The cart total is wrong when a coupon and a sale item are in the cart together. Fix it and make sure the tests pass.'
const LONG_ANSWER =
  'Fixed. The coupon was taken off before sale prices were applied, so a sale item was discounted twice. `cartTotal` in `src/cart.js` now prices each line first and takes the coupon off the subtotal; a new case in `test/cart.test.js` covers a coupon with a sale item, and the whole suite passes.'

const longTurn = (id: string): Turn => ({
  id: id as never,
  status: 'completed',
  durationMs: 134_000,
  items: [
    user(`${id}-u`, LONG_ASK),
    said(`${id}-n1`, 'I’ll run the tests first to see the failure.'),
    shell(`${id}-s1`, 'npm test', 'Run the tests', '✗ cart › coupon with a sale item\n  expected 18.00, received 16.20\n\n11 passing, 1 failing', 1),
    read(`${id}-r1`, 'src/cart.js'),
    shell(`${id}-s2`, 'grep -n "coupon" src/cart.js', 'Find where the coupon is applied', '14:  const coupon = applyCoupon(items, code)\n22:  return subtotal(coupon)'),
    read(`${id}-r2`, 'test/cart.test.js'),
    shell(`${id}-s3`, 'node -e "console.log(require(\'./src/cart\').cartTotal(sample, \'SAVE10\'))"', 'Check the total for the failing case', '16.2'),
    edit(`${id}-e1`, 'src/cart.js', 'const coupon = applyCoupon(items, code)', 'const lines = items.map(salePrice)'),
    shell(`${id}-s4`, 'npm test -- test/cart.test.js', 'Run the cart tests', '12 passing'),
    edit(`${id}-e2`, 'test/cart.test.js', "it('applies a coupon')", "it('applies a coupon after sale prices')"),
    shell(`${id}-s5`, 'npm test', 'Run the whole suite', '13 passing'),
    shell(`${id}-s6`, 'npm run lint', 'Check the lint rules', 'No problems found'),
    shell(`${id}-s7`, 'git diff --stat', 'Review the change', ' src/cart.js       | 6 +++---\n test/cart.test.js | 9 +++++++++'),
    answer(`${id}-a`, LONG_ANSWER),
  ],
})

const shortTurn = (id: string): Turn => ({
  id: id as never,
  status: 'completed',
  durationMs: 11_000,
  items: [
    user(`${id}-u`, 'Do the cart tests still pass on a clean checkout?'),
    shell(`${id}-s1`, 'npm ci', 'Install from the lockfile', 'added 142 packages'),
    shell(`${id}-s2`, 'npm test -- test/cart.test.js', 'Run the cart tests', '13 passing'),
    answer(`${id}-a`, 'Yes — all 13 cart tests pass after a clean install.'),
  ],
})

const SCENES = {
  folded: { key: sessionKey(RUNTIME, 'fold-long-folded' as SessionId), turns: [longTurn('fl-folded')] },
  opened: { key: sessionKey(RUNTIME, 'fold-long-opened' as SessionId), turns: [longTurn('fl-opened')] },
  short: { key: sessionKey(RUNTIME, 'fold-long-short' as SessionId), turns: [shortTurn('fl-short')] },
} as const

const foldStore = (theme: 'light' | 'dark') => {
  const base = previewSession as unknown as Session
  const sessions = new Map(previewStore().getSnapshot().sessions)
  for (const [name, scene] of Object.entries(SCENES)) {
    sessions.set(scene.key, {
      ...base, id: `fold-long-${name}` as SessionId, runtime: RUNTIME, title: 'Fix the cart total', cwd: CWD, goal: null,
      status: { type: 'idle' }, itemsLoaded: true, turns: scene.turns,
    })
  }
  return previewStore({ sessions: sessions as never, runtimes: [previewPrimaryRuntime()], theme })
}

const Pane = ({ id, scene }: { id: string; scene: SessionKey }) => (
  <PaneProvider scope={{ paneId: id as never, view: { kind: 'conversation', session: scene }, sessionKey: scene }}>
    <ConversationFrame><Conversation onChooseProject={() => {}} onSignIn={() => {}} onOpenUsage={() => {}} onOpenRuntimes={() => {}} /></ConversationFrame>
  </PaneProvider>
)

const FoldLongTurnPanes = () => {
  useTheme()
  return <main className="grid gap-4 p-4">
    <Frame id="fold-long-folded" title="A long finished turn of described steps — folded to its count">
      <div className="h-[460px]"><Pane id="fold-long-folded-pane" scene={SCENES.folded.key} /></div>
    </Frame>
    <Frame id="fold-long-opened" title="The same turn — opened, every sentence as it stood">
      <div className="h-[1000px]"><Pane id="fold-long-opened-pane" scene={SCENES.opened.key} /></div>
    </Frame>
    <Frame id="fold-long-short" title="A short turn of two described steps — standing">
      <div className="h-[520px]"><Pane id="fold-long-short-pane" scene={SCENES.short.key} /></div>
    </Frame>
  </main>
}

export const FoldLongTurnFrames = () => {
  const store = useMemo(() => foldStore(new URLSearchParams(window.location.search).get('theme') === 'dark' ? 'dark' : 'light'), [])
  return <StoreProvider store={store}><FoldLongTurnPanes /></StoreProvider>
}
