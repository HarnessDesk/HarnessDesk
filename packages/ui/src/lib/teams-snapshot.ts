/** Window adapter only: the portable selectors themselves read plain data. */
import type { InsightReport } from '@harnessdesk/protocol'
import type { AppSnapshot } from '../state/snapshot'
import { goalRunOf } from './goal-run'
import { teamSeats, hasConversation } from './team-seats'
import { teamOverview, teamOverviewInputOf, teamTotals, runTimelineOf } from '@harnessdesk/client/views'
import { clientSnapshot } from './client-snapshot'
import type { TeamListInput } from './teams-list'
import { readinessOfRuntime } from './readiness'
import { strandedCards } from './stranded'

export const teamsInput = (snapshot: AppSnapshot, reports: ReadonlyMap<string,InsightReport> = new Map(), now: number = Date.now()): TeamListInput[] => {
 // One copy of the held facts for every Team: built per Team, it made the list quadratic.
 const held=clientSnapshot(snapshot)
 const readiness=new Map<string,ReturnType<typeof readinessOfRuntime>>()
 const ready=(info:AppSnapshot['runtimes'][number])=>readiness.get(info.id) ?? readiness.set(info.id,readinessOfRuntime(info,snapshot,now)).get(info.id)!
 return [...snapshot.teams.values()].map(team => {
 const goal=snapshot.goals.get(team.id) ?? null
 const execution=goalRunOf(team.id,goal,snapshot.flowExecutions)
 const input = teamOverviewInputOf(held, team.id, {
  runtimes: snapshot.runtimes.map(one => ({ id: one.id, name: one.presentation.name, metered: one.capabilities.metered })),
  seats:teamSeats(goal,team,execution).filter(hasConversation).map(seat=>({record:seat.record,name:seat.name,
   runtime:snapshot.runtimes.find(one=>one.id===seat.record.session.runtime) ?? null,
   session:snapshot.sessions.get(seat.key) ?? null,
   paused:snapshot.queues.get(seat.key)?.status === 'paused',
   unreadSince:snapshot.inbox.find(one=>!one.read && one.from?.runtime===seat.record.session.runtime && one.from?.sessionId===seat.record.session.sessionId)?.at ?? null,
   approvals:snapshot.approvals.filter(one=>one.key===seat.key).map(one=>one.approval)})),
  run:execution?{execution,startedAt:execution.startedAt ?? null}:null,
  findingRun:execution?snapshot.findingRuns.get(execution.id):null,
  publicationOn:goal?.goal.findingPublication !== false,
  report:reports.get(team.id) ?? null,
 })
 // The page has no peer list, so only a cause the window can see (a signed-out
 // agent, a closed seat) says a card is stuck; an overdue lease alone may be thinking.
 const stranded=goal?.activity==='needs-you'?strandedCards(team.intents.filter(card=>!input.leftBehind?.has(card.id)),now,{runtimes:snapshot.runtimes,readiness:ready,
  seats:[...goal.members,...(goal.pastMembers ?? [])]},null):[]
 return {team,goal,execution,sessions:snapshot.sessions,...(input.leftBehind?.size?{leftBehind:input.leftBehind}:{}),pendingConsent:held.pendingConsent,overview:teamOverview(input),total:teamTotals(input),...(stranded.length?{stranded}:{}),
  stopping: execution?.state === 'stopped' && runTimelineOf(held, execution, { sessions: snapshot.sessions }).rows.some(row => row.status === 'Stopping')}
 })
}
