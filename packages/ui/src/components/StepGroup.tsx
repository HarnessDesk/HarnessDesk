import { Button, DisclosureChevron, Separator, Spinner, Text, TurnItem } from '../design'
import { useState, type ReactNode } from 'react'

import type { AgentItem } from '@harnessdesk/protocol'

import { describeGroup } from '../lib/group-items'
import { useFindReveal } from '../lib/transcript-find'
import { ToolIcon } from './Icons'
import { ItemView } from './Items'
import styles from './Items.module.css'
import own from './StepGroup.module.css'

/**
 * A collapsed burst of agent steps.
 *
 * Open while the work is happening, so the user can watch; collapsed once it
 * finishes, so scrollback reads as a conversation rather than a log. Only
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
  const expanded = revealed || (pinned ? open : running && openWhileRunning)

  return (
    <TurnItem register={register} className={styles.item}>
      <div className={styles.group}>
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
