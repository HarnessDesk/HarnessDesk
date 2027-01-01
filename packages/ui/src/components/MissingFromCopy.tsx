import type { SessionKey, TurnId } from '@harnessdesk/protocol'
import { Banner, CopyButton, ReadingMeasure } from '../design'
import { useSnapshot, useSnapshotSelector, useStore } from '../state/context'

const SENTENCE = 'Part of what this window showed earlier is not in the saved conversation.'

/** Stands after `turn` when that was the last one of a chat that came back without part of what this window showed. */
export const MissingFromCopy = ({ sessionKey, turn }: { sessionKey: SessionKey; turn: TurnId }) => {
  const store = useStore()
  // Every turn asks, and one of them is told: the others hear nothing of the snapshots in between.
  const missing = useSnapshotSelector(snapshot => {
    const one = snapshot.missingFromCopy?.get(sessionKey)
    return one?.after === turn ? one : undefined
  })
  if (!missing) return null
  return <ReadingMeasure><Banner onDismiss={() => store.dismissMissingFromCopy(sessionKey)}
    actions={missing.words && <CopyButton text={missing.words} label="Copy what this window has" caption="Copy what this window has" action="secondary" onError={() => store.notice('warning', 'The text could not be copied.')} />}>
    {SENTENCE}
  </Banner></ReadingMeasure>
}

/** Says it aloud. It is there, empty, before a chat is: a region that arrives with its text is not announced. */
export const MissingFromCopyStatus = ({ sessionKey }: { sessionKey: SessionKey | null | undefined }) => {
  const { missingFromCopy } = useSnapshot()
  return <span className="sr-only" role="status" data-missing-from-copy>{sessionKey && missingFromCopy?.has(sessionKey) ? SENTENCE : ''}</span>
}
