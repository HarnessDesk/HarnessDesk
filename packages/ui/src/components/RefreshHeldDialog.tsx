import { ConfirmDialog } from '../design'
import { sanitizeText } from '../lib/sanitize'
import { useSnapshot, useStore } from '../state/context'

/** A pressed refresh met background work, which may never say that it is over: whether to restart the agent all the same. */
export const RefreshHeldDialog = () => {
  const store = useStore()
  const { refreshHeld: held, runtimes } = useSnapshot()
  if (!held) return null
  const name = runtimes.find((one) => one.id === held.runtime)?.presentation.name ?? 'the agent'
  return <ConfirmDialog title={`Restart ${name} now?`} confirmLabel="Restart anyway" cancelLabel="Keep it running"
    onConfirm={() => store.answerRefreshHeld(true)} onCancel={() => store.answerRefreshHeld(false)}>
    <p>{sanitizeText(held.reason)}</p>
    <p>Restarting ends that work.</p>
  </ConfirmDialog>
}
