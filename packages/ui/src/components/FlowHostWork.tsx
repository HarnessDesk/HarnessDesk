import { useEffect, useState } from 'react'
import type { FlowExecution, FlowStepEvent, PendingConsentAnswer, PendingConsentView } from '@harnessdesk/protocol'
import { ActionError, Dialog, FlowConsentFacts, FlowOutputFacts, Note, Text } from '../design'
import { useSnapshot, useStore } from '../state/context'
import { PluginIcon } from './Icons'
import { JobRow } from './PluginJobs'

const Pending = ({ row, onDone }: { row: PendingConsentView; onDone?: () => void }) => {
  const store = useStore()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const answer = async (input: PendingConsentAnswer) => {
    setBusy(true)
    setError(false)
    try { await store.answerPendingConsent(input); onDone?.() }
    catch { setError(true) }
    finally { setBusy(false) }
  }
  return <>
    <FlowConsentFacts fact={row} pending={row} answer={answer} busy={busy} />
    {error && <ActionError>The answer could not be confirmed. Review the current request.</ActionError>}
  </>
}

export const FlowConsentDialog = ({ id, onClose }: { id: string; onClose: () => void }) => {
  const store = useStore()
  const { pendingConsent } = useSnapshot()
  const [read, setRead] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    void store.refreshPendingConsent().then(() => { if (live) setRead(id) })
    return () => { live = false }
  }, [store, id])
  const row = pendingConsent?.find(item => item.id === id)
  return <Dialog title="Review Flow step" onClose={onClose}>
    {read !== id ? <Note>Reading the request…</Note> : row ? <Pending row={row} onDone={onClose} />
      : <Note>{pendingConsent ? 'This request is no longer pending.' : 'The request could not be read.'}</Note>}
  </Dialog>
}

export const FlowHostWork = ({ execution, card }: { execution: FlowExecution; card: number }) => {
  const store = useStore()
  const { pendingConsent, pluginJobs } = useSnapshot()
  const events = execution.steps?.filter(event => event.run === execution.id && event.card === card)
  const start = events?.slice().reverse().find(event => event.phase === 'started')
  const end = events?.slice().reverse().find((event): event is Extract<FlowStepEvent, { phase: 'terminal' }> =>
    event.phase === 'terminal' && (!start || event.operation === start.operation))
  const request = execution.state === 'running' && pendingConsent?.find(item =>
    item.run === execution.id && item.card === card && item.id === start?.consentId && item.role === start.role)
  const job = start?.jobId && pluginJobs?.find(item => item.startedBy === 'flow' && item.id === start.jobId &&
    item.flow?.run === execution.id && item.flow.operation === start.operation && item.flow.card === card && item.flow.role === start.role)
  useEffect(() => {
    if (start?.consentId && !end) void store.refreshPendingConsent?.()
    if (start?.jobId) void store.refreshJobs?.()
  }, [store, start?.consentId, start?.jobId, end?.operation])
  return <div className="grid min-w-0 gap-2 whitespace-normal">
    {job ? <JobRow job={job} now={Date.now()} /> : start?.jobId && <Text><PluginIcon size={16} /> Job · {start.jobId}</Text>}
    {request && !end ? <Pending row={request} /> : start?.consent && <FlowConsentFacts fact={start.consent} />}
    {end && <FlowOutputFacts output={end.output} />}
  </div>
}
