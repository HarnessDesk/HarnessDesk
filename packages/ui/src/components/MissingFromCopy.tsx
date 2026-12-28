import type { SessionKey } from '@harnessdesk/protocol'
import { Banner, CopyButton, ReadingMeasure } from '../design'
import { useSnapshot, useStore } from '../state/context'

/** Says that a chat came back without part of what this window showed, and hands over the words of it heard here. */
export const MissingFromCopy = ({ sessionKey }: { sessionKey: SessionKey }) => {
  const store = useStore(), words = useSnapshot().missingFromCopy?.get(sessionKey)
  if (words === undefined) return null
  return <ReadingMeasure><Banner role="status" onDismiss={() => store.dismissMissingFromCopy(sessionKey)}
    actions={words && <CopyButton text={words} label="Copy missing text" caption="Copy missing text" action="secondary" onError={() => store.notice('warning', 'The missing text could not be copied.')} />}>
    Part of what this window showed earlier is not in the saved conversation.
  </Banner></ReadingMeasure>
}
