import { codeSpans, type Unavailable } from '../lib/health'
import { useShell } from '../panels/views'
import { useStore } from '../state/context'
import { Button, CodeText, CopyButton, InlineParts } from '../design'
import { Prose } from './Prose'

/** What is left after the last command when it says nothing: the sentence's own full stop. */
const ONLY_A_STOP = /^[.\s]*$/

/**
 * What to do about a runtime that cannot start, each command set as code with
 * its own Copy: two ways to install are two commands, and one Copy for the
 * sentence would put the word between them on the clipboard as well. A command
 * and its Copy stay on one line, and the sentence's full stop is left out
 * after the last one, where it would stand alone behind the button.
 */
export const Remedy = ({ text }: { text: string }) => {
  const store = useStore()
  const spans = codeSpans(text)
  return (
    <>
      {spans.map((span, index) => span.code ? (
        <InlineParts key={index} wrap={false} className="max-w-full gap-1 align-baseline">
          <CodeText as="code">{span.text}</CodeText>
          <CopyButton text={span.text} label={`Copy ${span.text}`}
            onError={() => store.notice('warning', 'Could not copy to the clipboard.')} />
        </InlineParts>
      ) : index === spans.length - 1 && index > 0 && ONLY_A_STOP.test(span.text)
        ? null
        : <span key={index}>{span.text}</span>)}
    </>
  )
}

/**
 * Why a runtime cannot start and what to do about it, for a row whose chip
 * already names the state. Not installed is the whole of what happened, so
 * with a way to install it the row says only that way and keeps the host's
 * sentence on hover; a runtime that is there and fails says what went wrong
 * first, because its chip cannot.
 */
export const HealthWords = ({ health }: { health: Unavailable }) => {
  const remediation = health.remediation?.trim()
  if (health.reason === 'notInstalled' && remediation) return <span title={health.message}><Remedy text={remediation} /></span>
  return <><Prose text={health.message} />{remediation && <>{' '}<Remedy text={remediation} /></>}</>
}

/**
 * The way to every other runtime, for the pages a person meets before one
 * works. It says what the link opens. It used to ask "Another runtime program
 * on this Mac?", which reads as a door for people who have installed a second
 * one, and a person with none had no reason to press it.
 */
export const MoreRuntimes = ({ onOpenRuntimes }: { onOpenRuntimes: () => void }) => {
  const shell = useShell()
  return (
    <>
      See every runtime you can add, and how to install it:{' '}
      <Button type="button" variant="link" size="inline-link" onClick={shell.openAddRuntime ?? onOpenRuntimes}>Add a runtime…</Button>
    </>
  )
}
