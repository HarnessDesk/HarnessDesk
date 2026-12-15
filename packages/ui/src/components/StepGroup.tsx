import { Button, DisclosureChevron, Separator, Spinner, Text, TurnItem } from '../design'
import { useRef, useState, type ReactNode } from 'react'

import type { AgentItem } from '@harnessdesk/protocol'

import { describeGroup } from '../lib/group-items'
import { useSettledHold } from '../lib/fold-hold'
import { effectiveItemStatus } from '../lib/turn-view'
import { useFindReveal } from '../lib/transcript-find'
import { ToolIcon } from './Icons'
import { ItemView } from './Items'
import styles from './Items.module.css'
import own from './StepGroup.module.css'

/**
 * A collapsed burst of agent steps.
 *
 * Open while the work is happening, so the user can watch; collapsed once it
 * finishes, so scrollback reads as a conversation rather than a log — except
 * where that would take away what someone is reading: a group whose step
 * failed stands open with its output, watched or read later, and so does one on screen in a
 * transcript the person has scrolled back through (`useSettledHold`). Only
 * steps the app could merely template end up in here — a step the agent
 * described in its own words stands outside, see `groupItems` — so what
 * folds away is "Read 2 files, searched 1 time", and the count is the whole
 * of what those rows had to say.
 */

export const StepGroup = ({
  items,
  running,
  root,
  register,
  mark,
  summary,
  detail,
  tooltip,
  openWhileRunning = true,
}: {
  items: readonly AgentItem[]
  running: boolean
  root?: string
  register?: 'light'
  /** What leads the header; a generic tool glyph unless the caller has better. */
  mark?: ReactNode
  /** The header's words; the group's count of what it did unless given. */
  summary?: ReactNode
  /** A quieter fact after the words: the step running now. */
  detail?: ReactNode
  /** The whole header on hover, when its words are cut. */
  tooltip?: string
  /**
   * Open while the work runs, so the reader can watch it. A card that says
   * the running step itself in its header (the browser's) stays folded.
   */
  openWhileRunning?: boolean
}) => {
  const [open, setOpen] = useState(false)
  const [pinned, setPinned] = useState(false)

  // Follow the run's state until the user expresses a preference: open while
  // it runs, folded the moment it is over. A group mounted mid-run used to
  // stay open for as long as the transcript was, which left the one burst
  // that happened to be on screen when the turn ended standing while every
  // other folded.
  // A find in the conversation opens the group that holds its match.
  const revealed = useFindReveal(items)
  // A command that just failed is what the person was watching for: its group
  // does not close over the output (blind test, 2026-12-15: a failed pip
  // install folded away and the view jumped).
  const box = useRef<HTMLDivElement>(null)
  const failed = items.some((item) => effectiveItemStatus(item) === 'failed')
  const held = useSettledHold(box, running, { auto: openWhileRunning && !pinned, keep: failed })
  // On a fresh read too: a turn reopened later shows the failure it summarises
  // where it happened, not folded into a count (blind test, 2026-12-15).
  const expanded = revealed || (pinned ? open : (running && openWhileRunning) || held || (failed && !running))

  return (
    <TurnItem register={register} className={styles.item}>
      <div ref={box} className={styles.group}>
        <Button
          type="button"
          variant="quiet" size="row" className={styles.groupHeader}
          aria-expanded={expanded}
          onClick={() => {
            setPinned(true)
            setOpen(!expanded)
          }}
        >
          <DisclosureChevron open={expanded} size="sm" />
          {mark ?? <ToolIcon size={13} />}
          <span className={styles.groupSummary} title={tooltip}>
            {summary ?? describeGroup(items)}
            {detail != null && <Text as="span" role="muted" ink="muted"> · {detail}</Text>}
          </span>
          {running && <Spinner size="sm" tone="brand" />}
        </Button>
        {expanded && (
          <>
            {register !== 'light' && <Separator />}
            <div className={own.body} data-register={register}>
              {items.map((item) => (
                <ItemView key={item.id} item={item} root={root} register={register} />
              ))}
            </div>
          </>
        )}
      </div>
    </TurnItem>
  )
}
