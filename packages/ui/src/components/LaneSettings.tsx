import { useDestinationActive } from '../panels/destination-page'
import { useEffect, useId, useRef, useState } from 'react'

import { DEFAULT_LANE_PREFERENCES, lanePreferences, seatRunsWords, type LanePreferences, type LaneUse, type ListedLane } from '@harnessdesk/protocol'

import { Button, Note, Row, RowInput, Rows, Switch } from '../design'
import { goalName } from '../lib/goals'
import { compactTeamSeatName, teamSeats } from '../lib/team-seats'
import { useSnapshot, useStore } from '../state/context'

type Field = keyof LanePreferences

const STILL: Record<LaneUse, string> = {
  seat: 'a member is still seated there',
  busy: 'a conversation there is still working',
  running: 'something still runs in its folder',
  chat: 'a chat there was given them',
  listening: 'a server still listens',
  unanswered: 'its ports could not be checked',
}

/**
 * Workspaces › Lanes: the machine's port range for lanes, and whether each
 * retained lane keeps a browser profile of its own.
 *
 * Every value applies as it is changed, like every other Settings control —
 * a port when its field is left or Enter is pressed, the switch as it is
 * flipped. A value the host would refuse stays in its field, marked, with the
 * reason under the card and read with the field, so it can be mended rather
 * than retyped. Each field keeps its own reason: mending one does not clear
 * another's, and Escape in a field clears its own.
 */
export const LaneSettings = ({ root }: { readonly root?: string }) => {
  const destinationActive = useDestinationActive()

  const store = useStore()
  const snapshot = useSnapshot()
  const stored = snapshot.lanePreferences ?? DEFAULT_LANE_PREFERENCES
  const [problems, setProblems] = useState<Partial<Record<Field, string>>>({})
  const noteId = useId()

  /*
   * What was last asked for, not what was last drawn. Two quick edits — a
   * port, then the switch before the host has answered the port — each send
   * the whole preferences, and built on the drawn value the second would send
   * the first field's old value back. While nothing is in flight this is the
   * stored value; while something is, it is the newest request.
   */
  const requested = useRef<LanePreferences>(stored)
  const inFlight = useRef(0)
  /** Which request last set each field, so a failure undoes only what it alone set. */
  const setBy = useRef<Partial<Record<Field, number>>>({})
  const sequence = useRef(0)
  if (inFlight.current === 0) requested.current = stored

  useEffect(() => {
    if (!destinationActive) return
 void store.loadLanePreferences() }, [destinationActive, store])

  const settle = (field: Field, text: string | null): void =>
    setProblems((was) => {
      if (text === null) {
        if (!(field in was)) return was
        const { [field]: _gone, ...rest } = was
        return rest
      }
      return { ...was, [field]: text }
    })

  const apply = async (field: Field, next: Partial<Record<Field, unknown>>): Promise<void> => {
    let preferences: LanePreferences
    try {
      preferences = lanePreferences({ ...requested.current, ...next })
    } catch (error) {
      settle(field, error instanceof Error ? error.message : 'That lane default is not valid.')
      return
    }
    settle(field, null)
    const before = requested.current
    const carried = Object.keys(next) as Field[]
    const mine = ++sequence.current
    for (const one of carried) setBy.current[one] = mine
    requested.current = preferences
    inFlight.current += 1
    try { await store.saveLanePreferences(preferences) }
    catch (error) {
      /* Undo only the fields this request carried, and only those no later
         request has set since: a quick second edit survives the first
         one's failure. */
      const undone = carried.filter((one) => setBy.current[one] === mine)
      requested.current = { ...requested.current, ...Object.fromEntries(undone.map((one) => [one, before[one]])) }
      settle(field, error instanceof Error ? error.message : 'The desk did not save lane defaults.')
    } finally {
      inFlight.current -= 1
    }
  }
  const [refused, setRefused] = useState<string | null>(null)
  const release = async (lane: ListedLane): Promise<void> => {
    setRefused(null)
    try { await store.releaseLane(lane.id) }
    catch (error) { setRefused(error instanceof Error ? error.message : 'The desk did not release those ports.') }
  }
  /* A lane is its member's, so it is called by the member's and the Team's name. Its branch is the desk's own
     bookkeeping, and names a row only where nothing says whose it was. */
  const nameOf = (lane: ListedLane): string => {
    const goal = snapshot.goals.get(lane.goal)
    if (!goal) return lane.branch
    const seats = teamSeats(goal, snapshot.teams.get(lane.goal) ?? goal.board, null, 'seat')
    const seat = seats.find((one) => one.record.id === lane.seat)
    // One who left before the wrap is not on the receipt, and is still remembered as a past member.
    const past = goal.pastMembers?.find((one) => one.id === lane.seat)
    const member = seat ? compactTeamSeatName(seat, seats, goal) : past ? past.agent?.name ?? seatRunsWords(past) : null
    return member ? `${member} · ${goalName(goal.goal)}` : goalName(goal.goal)
  }
  const keptBecause = (lane: ListedLane): string => {
    const state = snapshot.goals.get(lane.goal)?.goal.state
    const why = lane.use ? STILL[lane.use] : state === 'open' ? 'the Team is still open' : null
    return `Ports ${lane.ports.start}–${lane.ports.end}${why ? ` · ${why}` : ''}`
  }
  const described = (field: Field) => (problems[field] ? { 'aria-describedby': `${noteId}-${field}` } : {})
  const retained = snapshot.lanes.filter((lane) => {
    if (lane.state !== 'retained') return false
    const goal = snapshot.goals.get(lane.goal)
    return root === undefined || goal === undefined || goal.goal.root === root
  })

  return (
    <>
      <Rows>
        <Row
          title="Starting port"
          desc="The first port the first lane takes."
          control={(
            <RowInput
              type="number"
              min={1024}
              max={65535}
              inputMode="numeric"
              aria-label="Starting port"
              {...described('start')}
              value={String(stored.start)}
              invalid={'start' in problems}
              onCommit={(next) => void apply('start', { start: Number(next) })}
              onRestore={() => settle('start', null)}
            />
          )}
        />
        <Row
          title="Ports per lane"
          desc="Each lane reserves this many, one after another."
          control={(
            <RowInput
              type="number"
              min={1}
              max={1000}
              inputMode="numeric"
              aria-label="Ports per lane"
              {...described('width')}
              value={String(stored.width)}
              invalid={'width' in problems}
              onCommit={(next) => void apply('width', { width: Number(next) })}
              onRestore={() => settle('width', null)}
            />
          )}
        />
        <Row
          title="Legacy lane browser profiles"
          desc="Reserve profiles for older lane integrations. Each session always has its own browser cookies and storage."
          control={(
            <Switch
              checked={stored.browserProfile}
              onCheckedChange={(checked) => void apply('browserProfile', { browserProfile: checked })}
              aria-label="Legacy lane browser profiles"
              {...described('browserProfile')}
            />
          )}
        />
      </Rows>
      {(['start', 'width', 'browserProfile'] as const).map((field) =>
        problems[field] ? <Note key={field} id={`${noteId}-${field}`} tone="bad">{problems[field]}</Note> : null,
      )}
      {retained.length > 0 ? (
        <Rows aria-label="Retained lanes">
          {retained.map((lane) => (
            <Row
              key={lane.id}
              kind="record"
              title={nameOf(lane)}
              tooltip={lane.cwd}
              desc={keptBecause(lane)}
              control={<Button variant="outline" size="sm" onClick={() => void release(lane)}>Release ports</Button>}
            />
          ))}
        </Rows>
      ) : null}
      {refused !== null && retained.length > 0 ? <Note tone="bad">{refused}</Note> : null}
    </>
  )
}
