import type { KeyboardEvent, Ref } from 'react'

import { ArrowLeftIcon, ArrowRightIcon, CrossIcon } from '../../components/Icons'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { ToolPaneBar } from '../ui/tool-pane'
import { Text } from './Settings'

/**
 * The find bar: a query, a count, the way between matches and the way out.
 *
 * It sits in the flow under whatever heads the thing being searched, never
 * floating over it, because a floating bar covers the very text it just found.
 * Enter walks forward, ⇧Enter back and Escape closes — the three keys every
 * find bar has taught people — so the pattern answers them and the screen only
 * says what each one does to its own content. The browser pane and a
 * conversation wear the same bar; what they look for is theirs.
 *
 * The count reads `n/total` when the ordinal is known. A capped count gets a
 * trailing plus sign. Empty queries and missing matches have their own states.
 */
export const FindBar = ({
  label,
  query,
  onQueryChange,
  position,
  total,
  capped = false,
  onStep,
  onClose,
  onKeyDownCapture,
  inputRef,
}: {
  /** What is searched, as the field's name and placeholder: "Find in page". */
  label: string
  query: string
  onQueryChange: (query: string) => void
  /** The current match, counted from one, or null when its ordinal is unknown. */
  position: number | null
  /** Null while what is searched is still being read: the bar says so instead of a count. */
  total: number | null
  capped?: boolean
  /** Walk to the next (`true`) or the previous (`false`) match. */
  onStep: (forward: boolean) => void
  onClose: () => void
  onKeyDownCapture?: (event: KeyboardEvent<HTMLDivElement>) => void
  inputRef?: Ref<HTMLInputElement>
}) => (
  <ToolPaneBar
    variant="find"
    onKeyDownCapture={onKeyDownCapture}
    onKeyDown={(event) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }}
  >
    <Input
      ref={inputRef}
      variant="chrome"
      className="mx-1 min-w-0 flex-1"
      value={query}
      placeholder={label}
      spellCheck={false}
      autoComplete="off"
      aria-label={label}
      onChange={(event) => onQueryChange(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          onStep(!event.shiftKey)
        }
      }}
    />
    <Text role="muted" ink="muted" align="end" numeric className="min-w-16 flex-none" aria-live="polite" data-find-count>
      {query === '' ? '' : total === null ? 'Searching…' : total === 0 ? 'No results' : `${position === null ? '' : `${position}/`}${total}${capped ? '+' : ''}`}
    </Text>
    <Button variant="ghost" size="icon-sm" type="button" onClick={() => onStep(false)} disabled={!total} title="Previous match" aria-label="Previous match">
      <ArrowLeftIcon />
    </Button>
    <Button variant="ghost" size="icon-sm" type="button" onClick={() => onStep(true)} disabled={!total} title="Next match" aria-label="Next match">
      <ArrowRightIcon />
    </Button>
    <Button variant="ghost" size="icon-sm" type="button" onClick={onClose} title="Close find" aria-label="Close find">
      <CrossIcon />
    </Button>
  </ToolPaneBar>
)
