import { useEffect, useState } from 'react'

import type { AgentEntry, FlowSeat, SeatPlan } from '@harnessdesk/protocol'

import { ActionError, Button, ChoiceList, Dialog, FormStack, Note, Row, Rows, Text } from '../design'
import { agentName, firstReason, inForce, markFor, matchesAgentDefinition, seatTaken } from '../lib/agents'
import { isRecord, RECORD_REASON } from '../lib/team-record'
import { useSnapshot, useStore } from '../state/context'
import { RuntimeMark } from './RuntimeBrandIcons'
import { AgentIcon } from './Icons'
import { automaticOf, TeamSeatControls, type AutomaticSeat } from './FlowStart'
import styles from './AddMember.module.css'

/** Goal membership has one door: seat an Agent and persist its Seat before its order. */
type AddMemberProps = {
  readonly room: string
  readonly root: string
  readonly onClose: () => void
}

export const AddMember = (props: AddMemberProps) => <MemberPicker key={JSON.stringify([props.room, props.root])} {...props} />

const MemberPicker = ({ room, root, onClose }: AddMemberProps) => {
  const store = useStore()
  const snapshot = useSnapshot()
  const goal = snapshot.goals.get(room)
  /* A Run that ends wraps its Team, even under a person who is choosing an Agent to seat: a wrapped Team keeps the
     Seats it had and takes no new one, and this was opened while it still did (#1317). */
  const record = isRecord(goal)
  const [roster, setRoster] = useState<readonly AgentEntry[] | null>(null)
  const [plans, setPlans] = useState<ReadonlyMap<string, SeatPlan> | null>(null)
  const [plansProblem, setPlansProblem] = useState<string | null>(null)
  const [picked, setPicked] = useState<AgentEntry | null>(null)
  const [configured, setConfigured] = useState<FlowSeat>()
  const [refresh, setRefresh] = useState(0)
  const [rosterProblem, setRosterProblem] = useState<string | null>(null)
  const [rosterAtSubmit, setRosterAtSubmit] = useState<readonly AgentEntry[] | null>(null)
  const [problem, setProblem] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    store.agentsIn(root).then(
      (list) => { if (live) setRoster(inForce(list)) },
      error => { if (live) setRosterProblem(error instanceof Error ? error.message : 'Could not read this project’s Agents.') },
    )
    store.plansIn(root).then(
      (list) => { if (live) setPlans(new Map(list.map((plan) => [plan.id, plan]))) },
      (error: unknown) => {
        if (!live) return
        setPlansProblem(error instanceof Error ? error.message : String(error))
        setPlans(new Map())
      },
    )
    return () => { live = false }
  }, [store, root, refresh])

  const planFor = (entry: AgentEntry) => {
    const plan = plans?.get(entry.id)
    return plan && matchesAgentDefinition(entry, plan.identity) ? plan : undefined
  }
  const refusal = (entry: AgentEntry): string | null => {
    const plan = planFor(entry)
    return plan && !seatTaken(plan) ? firstReason(plan) : null
  }
  const selectable = (entry: AgentEntry): boolean => refusal(entry) === null
  const busy = rosterAtSubmit !== null
  const displayedRoster = rosterAtSubmit ?? roster
  const selected = picked
    ? displayedRoster?.find(entry => entry.id === picked.id && matchesAgentDefinition(entry, picked))
    : displayedRoster?.find(entry => selectable(entry) && seatTaken(planFor(entry)) !== null) ?? displayedRoster?.find(selectable)
  const selectedPlan = selected ? planFor(selected) : undefined
  const automatic: AutomaticSeat = selectedPlan ? automaticOf(selectedPlan) : { state: plans === null ? 'checking' : 'unknown' }
  // Why Automatic takes nothing, or why that is not known, said under the row while nobody has picked.
  const automaticWhy = configured ? undefined
    : selectedPlan ? firstReason(selectedPlan, snapshot.runtimes) ?? undefined
      : plans === null ? undefined : plansProblem ? `Could not check what Automatic takes: ${plansProblem}` : 'The check has no answer for this agent as it is now.'
  const refreshRoster = () => {
    setRosterProblem(null)
    setRoster(null)
    setPlans(null)
    setPlansProblem(null)
    setRefresh(value => value + 1)
  }
  const seat = async (): Promise<void> => {
    if (!goal || !roster || !selected?.digest || busy || record) return
    // A late plan can offer a different default, or a new roster can reuse the submitted ID.
    setPicked(selected)
    setRosterAtSubmit(roster)
    setProblem(null)
    try {
      await store.seatGoal({ goal: room, agent: selected.id, expected: { path: selected.path, origin: selected.origin, digest: selected.digest },
        ...(configured ? { seats: [configured] } : {}) })
      onClose()
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'The Goal would not seat that Agent.')
      refreshRoster()
    } finally {
      setRosterAtSubmit(null)
    }
  }

  return (
    <Dialog
      title="Seat an Agent in this Goal"
      size="md"
      onClose={onClose}
      footer={(
        <>
          <Button variant="default" disabled={busy || !goal || record || !selected?.digest} title={record ? RECORD_REASON : undefined} onClick={() => void seat()}>
            {busy ? 'Seating…' : 'Seat Agent'}
          </Button>
          <Button variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
        </>
      )}
    >
      <FormStack>
        {!goal ? <ActionError>This Goal is no longer available. Read the project again.</ActionError> : null}
        {record ? <Note>{RECORD_REASON}</Note> : null}
        <div className={styles.field}>
          <Text role="row">Its Agents, and the seat each would take here</Text>
          {!busy && rosterProblem !== null ? <div>
            <ActionError>{rosterProblem}</ActionError>
            <Button variant="ghost" size="sm" onClick={refreshRoster}>Refresh Agents</Button>
          </div> : displayedRoster === null ? <Text role="muted">Reading this project’s Agents…</Text> : (
            <ChoiceList
              label="Its Agents, and the seat each would take here"
              value={selected?.id ?? null}
              disabled={busy || record}
              onChange={id => {
                setPicked(displayedRoster.find(entry => entry.id === id) ?? null)
                setConfigured(undefined)
                setProblem(null)
              }}
              options={displayedRoster.map((entry) => {
                const plan = planFor(entry)
                const overridden = selected?.id === entry.id && configured !== undefined
                const taken = overridden ? null : seatTaken(plan)
                const reason = overridden ? null : refusal(entry)
                const name = agentName(entry)
                return (
                  {
                    value: entry.id,
                    title: name,
                    ...(reason ? { description: <Text role="meta" tone="warning">{`Can't seat here · ${reason}`}</Text> } : {}),
                    refused: Boolean(reason),
                    icon: taken ? <RuntimeMark runtime={markFor(taken, snapshot.runtimes)} size={14} /> : <AgentIcon size={14} />,
                    trailing: taken ? <Text role="meta">{taken.label}</Text> : reason || overridden ? undefined : <Text role="meta">{plans === null ? 'Checking…' : 'Seat unconfirmed'}</Text>,
                  }
                )
              })}
            />
          )}
        </div>
        {selected && <Rows><Row layout="aligned-control" title="Seat setup" desc={automaticWhy} control={<TeamSeatControls key={selected.id} manual label={agentName(selected)} root={root}
          seat={configured} automatic={automatic}
          disabled={busy || record} onChange={seat => { setPicked(selected); setConfigured(seat); setProblem(null) }} />} /></Rows>}
        {problem ? <ActionError>{problem}</ActionError> : null}
      </FormStack>
    </Dialog>
  )
}
