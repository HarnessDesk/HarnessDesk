import { flowModel, stepName } from './flow-model'
import { flowOverlay, type FlowStepState } from './flow-overlay'
import { teamListRow, type TeamListInput, type TeamListRow, type TeamsPrefs } from './teams-list'

export type TeamBoardColumn = 'needs-you' | 'working' | 'ready'
export interface TeamPathSegment { readonly id:string; readonly label:string; readonly state:Exclude<FlowStepState,'working'>|'current' }

/** Every Team has one destination; wrapped receipts live below Ready to wrap. */
export const teamBoardColumn = (row: TeamListRow, runState?: NonNullable<TeamListInput['execution']>['state'], goalState?: NonNullable<TeamListInput['goal']>['goal']['state']): TeamBoardColumn => {
 if (row.state === 'wrapped') return 'ready'
 if (row.state === 'stopping' || row.state === 'wrapping' || goalState === 'wrapping') return 'working'
 if (row.ready) return 'ready'
 if (row.state === 'needs-you' || row.state === 'stopped' || runState === 'stopped') return 'needs-you'
 return 'working'
}

/** Board presentation uses the same held facts as the Team's Overview and Flow. */
export const teamBoardItem = (input: TeamListInput, prefs?: TeamsPrefs) => {
 const row=teamListRow(input,prefs), column=teamBoardColumn(row,input.execution?.state,input.goal?.goal.state)
 const title=row.sentence.split(/(?<=[.!?])\s+|\n/)[0]?.trim() || row.sentence
 const run=input.overview.run
 const working=row.seats.find(seat=>seat.state==='working' && seat.doing)
 const request=input.overview.needsYou[0]
 // A reason can contain a whole runtime refusal. Its kind earns a short status;
 // the complete explanation remains separate, searchable and available in detail.
 const status=request?.kind==='approval'?'Approval requested':request?.kind==='question'?'Answer requested':request?.kind==='card'?'Task needs your decision'
  : row.seats.some(seat=>seat.state==='needs-you')?'Seat needs attention'
   : run?.needsYou && run.findingRun?.reason?'Review needs attention'
    : input.execution?.state==='stopped'?'Run stopped'
     : input.execution?.state==='stalled' || input.execution?.end?.kind==='unrouted' || input.execution?.keptAnswer?'Run needs attention'
      : 'Needs your attention'
 const summary=column==='needs-you' ? (input.execution?.state==='stopped' && row.state!=='needs-you' ? input.execution.reason ?? 'Run stopped' : row.detail ?? 'Open the Team to answer')
  : row.state==='wrapped' ? 'Receipt kept'
   : input.goal?.goal.state==='wrapping' || row.state==='wrapping' ? 'Wrapping'
    : row.ready ? row.detail ?? (input.execution?'Run complete':'Work complete')
     : row.state==='stopping' ? 'Stopping'
      : working ? [!input.execution && run?.role ? stepName(run.role) : null,run?.round ? `round ${run.round}` : null,
        `${working.name} · ${working.doing!.replace(/\S+\/(?=[^/\s]+(?:\s|$))/g,'')}`].filter(Boolean).join(' · ')
       : row.detail ?? 'Waiting for work'
 let path:TeamPathSegment[]=[]
 if(input.execution){
  const model=flowModel(input.execution.document.flow)
  const overlay=flowOverlay({execution:input.execution,model,cards:input.team.intents,
   waitingSeats:new Set(row.seats.filter(seat=>seat.state==='needs-you').map(seat=>seat.seat))})
  path=model.steps.map(step=>{
   const state=overlay.steps.get(step.id)?.state
   return {id:step.id,label:step.name,state:state==='working'?'current':state ?? 'future'}
  })
 }
 return {row,column,title,summary,status,path,createdAt:input.goal?.goal.createdAt ?? input.execution?.startedAt ?? null}
}
