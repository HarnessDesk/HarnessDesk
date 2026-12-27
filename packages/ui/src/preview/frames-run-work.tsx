import { useMemo } from 'react'
import { runtimeId, type FailedStart, type FlowBranchWork } from '@harnessdesk/protocol'
import { FailedStartDialog } from '../components/FailedStartDialog'
import { RunBranchEnding } from '../components/RunBranchEnding'
import { WriterFeedback } from '../components/WriterFeedback'
import { Banner, Button } from '../design'
import { StoreProvider } from '../state/context'
import { previewStore } from './harness'

const WORK: FlowBranchWork = { branch: 'fix/checkout-502', revision: 'a'.repeat(40), destination: 'main', base: 'b'.repeat(40) }

/** A finished Team whose work no branch of the project has yet: where it is, and the two doors to it. Placeholder data only. */
export const BranchEndingExample = () => {
  const store = useMemo(() => {
    const next = previewStore()
    const request = next.transport.request.bind(next.transport)
    next.transport.request = (async (method, params) => method === 'flow/branch-work' ? WORK
      : method === 'flow/branch-work/merge' ? { branch: WORK.destination, commit: 'c'.repeat(40) }
        : request(method, params)) as typeof next.transport.request
    return next
  }, [])
  return <StoreProvider store={store}><RunBranchEnding run="preview-run" root="/workspace/storefront"
    actions={<Button size="sm" variant="outline">Run again…</Button>} fallback={<Banner measure="container">Run complete</Banner>} /></StoreProvider>
}

/** What stays when a first message could not be sent, and when nobody can say whether it was. */
const start = (unconfirmed: boolean): FailedStart => ({
  id: '00000000-0000-4000-8000-000000000001', runtime: runtimeId('alpha'), routeId: null,
  text: 'Retry the checkout call when the payment service answers a 502.',
  input: [{ type: 'text', text: 'Retry the checkout call when the payment service answers a 502.' }],
  place: { cwd: '/workspace/storefront', ...(unconfirmed ? {} : { worktree: 'fix/checkout-502' }) },
  detail: unconfirmed ? 'The agent stopped before it answered.' : 'fatal: a branch named fix/checkout-502 already exists',
  ...(unconfirmed ? { session: 'alpha\u0000preview' as FailedStart['session'], delivery: 'unconfirmed' as const } : {}),
})

/** One dialog at a time, opened as the app opens it. */
export const RunDialogFrame = ({ dialog }: { dialog: string | null }) => dialog === 'send-back'
  ? <WriterFeedback onSend={async () => {}} onClose={() => {}} />
  : <FailedStartDialog start={start(dialog === 'unconfirmed-start')} onClose={() => {}} />
