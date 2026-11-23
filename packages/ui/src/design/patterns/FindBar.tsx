import type { Ref } from 'react'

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
 * The count reads `n/total`, "No results" for a query nothing matches, and
 * nothing at all before there is a query. It is a polite live region.
 */
export const FindBar = ({
  label,
  query,
  onQueryChange,
  position,
  total,
  onStep,
  onClose,
  inputRef,
}: {
  /** What is searched, as the field's name and placeholder: "Find in page". */
  label: string
  query: string
  onQueryChange: (query: string) => void
  /** The current match, counted from one. */
  position: number
  total: number
  /** Walk to the next (`true`) or the previous (`false`) match. */
  onStep: (forward: boolean) => void
  onClose: () => void
  inputRef?: Ref<HTMLInputElement>
}) => (
  <ToolPaneBar variant="find">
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
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          onClose()
        } else if (event.key === 'Enter') {
          event.preventDefault()
          onStep(!event.shiftKey)
        }
      }}
    />
    <Text role="muted" ink="muted" align="end" numeric className="min-w-16 flex-none" aria-live="polite" data-find-count>
      {query === '' ? '' : total === 0 ? 'No results' : `${position}/${total}`}
    </Text>
    <Button variant="ghost" type="button" onClick={() => onStep(false)} disabled={total === 0} title="Previous match" aria-label="Previous match">
      <ArrowLeftIcon size={14} />
    </Button>
    <Button variant="ghost" type="button" onClick={() => onStep(true)} disabled={total === 0} title="Next match" aria-label="Next match">
      <ArrowRightIcon size={14} />
    </Button>
    <Button variant="ghost" type="button" onClick={onClose} title="Close find" aria-label="Close find">
      <CrossIcon size={14} />
    </Button>
  </ToolPaneBar>
)
