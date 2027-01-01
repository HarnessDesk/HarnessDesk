import { memo, useImperativeHandle, type ReactNode, type Ref, type RefObject } from 'react'
import type { Session, SessionKey, Turn } from '@harnessdesk/protocol'

import { FaultBoundary, TurnBlock, TurnDivider, TurnFrame, TurnsWaiting } from '../design'
import { LayoutReadsContext, useLayoutReads } from '../lib/layout-reads'
import { carryOnAtBoundary, hasTurnFiles, splitTurn } from '../lib/turn-view'
import { spokenTurn, type TurnFacts } from '../lib/turn-words'
import { FindQueryContext } from '../lib/transcript-find'
import { TurnUnseenContext, useConversationHistory, type ConversationHistoryHandle, type RestingTurn } from '../lib/use-conversation-history'
import { Still } from '../state/context'
import { ItemView } from './Items'
import { MissingFromCopy } from './MissingFromCopy'
import { FoldedNotes } from './StepGroup'
import { TurnFiles } from './TurnFiles'
import { TurnTail } from './TurnTail'
import { TurnWork } from './TurnWork'

interface TurnProps {
  readonly turn: Turn
  /** The turn before it: a second failure of one kind says so, and a carry-on marker is its own rule. */
  readonly before: Turn | undefined
  readonly last: boolean
  readonly session: Session
  readonly sessionKey: SessionKey | null
  readonly streaming: boolean
  readonly docked: boolean
  readonly onChooseModel?: () => void
  /** What a turn that rests is read out with; it never changes how one is drawn. */
  readonly facts: TurnFacts
}

const sameTurn = (was: TurnProps, now: TurnProps): boolean =>
  was.turn === now.turn && was.before === now.before && was.last === now.last && was.sessionKey === now.sessionKey &&
  was.streaming === now.streaming && was.docked === now.docked && was.onChooseModel === now.onChooseModel &&
  was.session.cwd === now.session.cwd && (!now.last || was.session === now.session)

/**
 * The prompt, the work folded under how long it took, the answer, then what
 * changed on disk: the order a reader wants, which is not the order the events
 * arrived in.
 *
 * Only the last turn reads the session's own state, its usage and whether it
 * can go on, so an answer being written redraws that one turn and not all the
 * turns above it.
 */
const TurnContent = memo(function TurnContent({ turn, before, session, streaming, docked, onChooseModel }: TurnProps) {
  const view = splitTurn(turn)
  const streamingId = streaming ? (turn.items[turn.items.length - 1]?.id ?? null) : null
  return (
    <>
      {/* A carry-on marker at the boundary is itself the rule. */}
      {before && !carryOnAtBoundary(before, turn) && <TurnDivider />}
      {/* The two halves are marked separately because the rail on the
          left has a dash for each, and a dash that previews the answer
          has to land on the answer rather than on the top of the turn
          that contains it. */}
      {view.prompt.length > 0 && (
        <div data-turn={turn.id} data-part="prompt">
          {view.prompt.map((item) => (
            <ItemView key={item.id} item={item} root={session.cwd} sentAt={turn.startedAt ?? undefined} />
          ))}
        </div>
      )}
      <TurnWork turn={turn} work={view.work} root={session.cwd} streamingItemId={streamingId} commandStrip={docked} />
      {view.answer.length > 0 && (
        <div data-turn={turn.id} data-part="answer">
          {view.answer.map((item) => (
            <ItemView key={item.id} item={item} root={session.cwd} streaming={streamingId === item.id} turnInProgress={turn.status === 'inProgress'} />
          ))}
        </div>
      )}
      <FoldedNotes items={view.trailing} root={session.cwd}>
        {(item) => <ItemView key={item.id} item={item} root={session.cwd} />}
      </FoldedNotes>
      {hasTurnFiles(view.changes, turn) && <TurnFiles turn={turn} changes={view.changes} root={session.cwd} />}
      {turn.status !== 'inProgress' && (
        <TurnTail
          turn={turn}
          session={session}
          onChooseModel={onChooseModel}
          answer={view.answer
            .map((item) => (item.type === 'assistantMessage' ? item.text : ''))
            .join('\n\n')}
        />
      )}
      {view.closing.map((item) => (
        <ItemView key={item.id} item={item} root={session.cwd} />
      ))}
    </>
  )
}, sameTurn)

const TranscriptTurn = memo(function TranscriptTurn({ resting, unseen, query, ...content }: TurnProps & {
  /** Its height while it is far out of sight; see `lib/use-conversation-history.ts`. */
  readonly resting: number | undefined
  readonly unseen: boolean
  readonly query: string
}) {
  const { turn, sessionKey } = content
  return (
    <FaultBoundary part="turn" subject={turn.id} content={turn}>
      <TurnUnseenContext.Provider value={unseen}><FindQueryContext.Provider value={query}>
        <TurnFrame turn={turn.id} segment={sessionKey} resting={resting} spoken={resting === undefined ? undefined : spokenTurn(turn, content.facts)}>
          <Still still={resting !== undefined}><TurnContent {...content} /></Still>
        </TurnFrame>
        {sessionKey && <MissingFromCopy sessionKey={sessionKey} turn={turn.id} />}
      </FindQueryContext.Provider></TurnUnseenContext.Provider>
    </FaultBoundary>
  )
}, (was, now) => was.resting === now.resting && was.unseen === now.unseen && was.query === now.query && sameTurn(was, now))

const sameList = (was: readonly unknown[], now: readonly unknown[]): boolean =>
  was.length === now.length && was.every((one, index) => one === now[index])

interface BlockProps extends Omit<TurnProps, 'turn' | 'last' | 'streaming'> {
  readonly block: number
  readonly turns: readonly Turn[]
  /** For each of them how it rests, or nothing while it is awake. */
  readonly resting: readonly (RestingTurn | undefined)[]
  /** The chat's last turn and the one whose words are arriving, where they stand in this block. */
  readonly last: string | undefined
  readonly streaming: string | undefined
  readonly query: string
}

/**
 * Turns that stand together. React asks each child of a list whether it has
 * changed, with every word of an answer: some sixty blocks, and not each of
 * two thousand turns.
 */
const TranscriptBlock = memo(function TranscriptBlock({ block, turns, resting, before, last, streaming, query, ...shared }: BlockProps) {
  const parts: ReactNode[] = []
  let run: { from: string; count: number; height: number } | null = null
  // One empty box for turns that wait, one after the other.
  const close = () => {
    if (run) parts.push(<TurnsWaiting key={`waiting:${run.from}`} run={run} />)
    run = null
  }
  for (const [index, turn] of turns.entries()) {
    const rest = resting[index]
    if (rest && !rest.drawn) {
      run ??= { from: turn.id, count: 0, height: 0 }
      run.count += 1
      run.height += rest.height
      continue
    }
    close()
    parts.push(<TranscriptTurn key={turn.id} turn={turn} before={turns[index - 1] ?? before} last={turn.id === last} streaming={turn.id === streaming} {...shared}
      resting={rest?.height} unseen={rest !== undefined && !rest.seen} query={rest ? '' : query} />)
  }
  close()
  const whole = resting.every(rest => rest !== undefined)
    ? { from: turns[0]!.id, count: turns.length, height: resting.reduce((sum, rest) => sum + rest!.height, 0) } : null
  return <TurnBlock block={block} resting={whole}>{parts}</TurnBlock>
}, (was, now) => was.block === now.block && was.before === now.before && was.last === now.last && was.streaming === now.streaming &&
  was.query === now.query && was.sessionKey === now.sessionKey && was.docked === now.docked && was.onChooseModel === now.onChooseModel &&
  was.session.cwd === now.session.cwd && (now.last === undefined || was.session === now.session) &&
  sameList(was.turns, now.turns) && sameList(was.resting, now.resting))

/** The turns of a conversation, a long one's drawn as they are wanted. */
export const TranscriptTurns = ({ session, sessionKey, facts, query, streamingTurn, docked, onChooseModel, scroll, pinned, follow, busy, start, ref }: {
  readonly session: Session
  readonly sessionKey: SessionKey | null
  readonly facts: TurnFacts
  /**
   * What a find looks for. A turn that rests is counted, not read from the screen: it is not told, and its folds stay
   * shut, or a common word would open them all.
   */
  readonly query: string
  /** The turn whose last words are arriving this second. */
  readonly streamingTurn: string | undefined
  readonly docked: boolean
  readonly onChooseModel?: () => void
  readonly scroll: RefObject<HTMLDivElement | null>
  readonly pinned: RefObject<boolean>
  readonly follow: RefObject<() => void>
  readonly busy: boolean
  readonly start?: string
  readonly ref: Ref<ConversationHistoryHandle>
}) => {
  const { turns } = session
  const { resting, blocks, handle } = useConversationHistory({ turns, scroll, pinned, follow, streaming: busy, start })
  useImperativeHandle(ref, () => handle, [handle])
  const reads = useLayoutReads()
  const rows: ReactNode[] = []
  for (let from = 0; from < turns.length;) {
    const block = blocks.get(turns[from]!.id)!
    let to = from + 1
    while (to < turns.length && blocks.get(turns[to]!.id) === block) to++
    const own = turns.slice(from, to), rests = own.map(turn => resting.get(turn.id))
    rows.push(<TranscriptBlock key={block} block={block} turns={own} resting={rests} before={turns[from - 1]} last={to === turns.length ? own.at(-1)!.id : undefined}
      streaming={own.some(turn => turn.id === streamingTurn) ? streamingTurn : undefined} query={rests.every(Boolean) ? '' : query}
      session={session} sessionKey={sessionKey} facts={facts} docked={docked} onChooseModel={onChooseModel} />)
    from = to
  }
  return <LayoutReadsContext.Provider value={reads}>{rows}</LayoutReadsContext.Provider>
}
