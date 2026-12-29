import { Button, DisclosureChevron, Separator, Spinner, Text, TurnItem } from '../design'
import { useRef, useState, type ReactNode } from 'react'

import type { AgentItem } from '@harnessdesk/protocol'

import { describeGroup, foldNotes, isInspectionVerb, toolCallVerb } from '../lib/group-items'
import { useSettledHold } from '../lib/fold-hold'
import { effectiveItemStatus } from '../lib/turn-view'
import { useFindReveal } from '../lib/transcript-find'
import { surfaceFor } from '../lib/notice-policy'
import { useSnapshot } from '../state/context'
import { InfoIcon, ToolIcon } from './Icons'
import { ItemView } from './Items'
import styles from './Items.module.css'
import own from './StepGroup.module.css'

/**
 * A collapsed burst of agent steps.
 *
 * Read and search output stays folded while it arrives. Other work opens
 * while it runs and folds when it ends. A group with a failure stays open,
 * as does a group the person scrolled back to read (`useSettledHold`). Only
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
   * Open while a step with live output runs. A card that says the running
   * step itself in its header (the browser's) stays folded.
   */
  openWhileRunning?: boolean
}) => {
  const [open, setOpen] = useState(false)
  const [pinned, setPinned] = useState(false)

  // Routine inspection stays behind the count. Follow other live steps until
  // the person chooses a posture for the group.
  const autoOpen = running && openWhileRunning && items.some((item) =>
    'status' in item && item.status === 'inProgress' &&
    (item.type !== 'toolCall' || !isInspectionVerb(toolCallVerb(item))),
  )
  // A find in the conversation opens the group that holds its match.
  const revealed = useFindReveal(items)
  // A command that just failed is what the person was watching for: its group
  // does not close over the output (blind test, 2026-12-15: a failed pip
  // install folded away and the view jumped).
  const box = useRef<HTMLDivElement>(null)
  const failed = items.some((item) => effectiveItemStatus(item) === 'failed')
  const { held, bodyRef } = useSettledHold(box, autoOpen, { auto: !pinned, keep: failed })
  // On a fresh read too: a turn reopened later shows the failure it summarises
  // where it happened, not folded into a count (blind test, 2026-12-15).
  const expanded = revealed || (pinned ? open : autoOpen || held || (failed && (!running || openWhileRunning)))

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
            <div ref={bodyRef} className={own.body} data-register={register}>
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

/**
 * A transcript's items, with notes that follow each other as one of these
 * folds (`foldNotes`): their words and how many, the notes themselves a click
 * away. `children` draws every item that stands by itself.
 */
export const FoldedNotes = ({ items, root, children }: {
  items: readonly AgentItem[]
  root?: string
  children: (item: AgentItem) => ReactNode
}) => {
  const { noticePolicy } = useSnapshot()
  // A note the person turned off draws nothing, so it is counted on no line.
  const shown = items.filter((item) => item.type !== 'notice' || !item.fold || !item.kind || surfaceFor(noticePolicy, item.kind) !== null)
  return foldNotes(shown).map((node) => {
    if (node.kind !== 'group') return node.kind === 'item' ? children(node.item) : null
    const first = node.items[0]
    const count = node.items.reduce((sum, item) => sum + (item.type === 'notice' ? item.count ?? 1 : 1), 0)
    return (
      <StepGroup
        key={node.id}
        items={node.items}
        running={false}
        root={root}
        register="light"
        mark={<InfoIcon size={12} />}
        // In the ink of the notes it stands for, not louder than they are.
        summary={<Text as="span" role="muted" ink="muted">{`${first?.type === 'notice' ? first.fold : ''} ×${count}`}</Text>}
      />
    )
  })
}
