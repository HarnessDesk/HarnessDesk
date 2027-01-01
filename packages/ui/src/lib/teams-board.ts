import { flowModel, stepName } from './flow-model'
import { flowOverlay, type FlowStepState } from './flow-overlay'
import { teamRunStory } from './run-story'
import { ownStopReason, runStopper } from '@harnessdesk/client/views'
import { roundWords } from './team-run-facts'
import { teamListRow, teamNeedsSeat, type TeamListInput, type TeamListRow, type TeamsPrefs } from './teams-list'
import { strandedWhy } from './stranded'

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
 const story=input.execution ? teamRunStory(input.execution,input.team.intents,run) : null
 // A reason can contain a whole runtime refusal. Its kind earns a short status;
 // the complete explanation remains separate, searchable and available in detail.
 const execution=input.execution
 const end=execution?.end
 const stranded=input.stranded ?? []
 const needsSeat=teamNeedsSeat(input.goal,input.team,input.execution)
 const fromRun=!request && !row.seats.some(seat=>seat.state==='needs-you') && story?.from==='run' && (story.state==='needs-you' || story.state==='stopped')
 const status=request?.kind==='approval'?'Approval requested':request?.kind==='question'?'Answer requested':request?.kind==='card'?'Task needs your decision'
  : row.seats.some(seat=>seat.state==='needs-you')?'Seat needs attention'
   // The Run's own ending, in the words its Work view and Run card use.
   : fromRun && story?story.unrouted?.status ?? story.title
    : run?.needsYou && run.findingRun?.reason?'Review needs attention'
     : stranded.length?(stranded.length===1?`Nobody is working on #${stranded[0]!.card}`:`Nobody is working on ${stranded.length} tasks`)
      : needsSeat?'Needs a seat':'Needs your attention'
 // Each attention card says what it wants and what opening the Team is for; the
 // card shows its first sentence, so that sentence carries the ask.
 const attention=():string=>{
  if(fromRun && execution?.state==='stopped' && runStopper(end)?.who==='person'){
   const left=input.team.intents.filter(card=>card.state!=='done' && card.state!=='abandoned' && !input.leftBehind?.has(card.id)).length
   const note=ownStopReason(execution.reason)?` Your note: ${execution.reason}`:''
   return `Open the Team to run it again, or wrap it when you are done.${left?` ${left} unfinished ${left===1?'task is':'tasks are'} kept.`:''}${note}`
  }
  if(fromRun && execution?.state==='stopped') return row.state!=='needs-you' ? ownStopReason(execution.reason) ?? 'Open the Team to run it again, or wrap it when you are done.' : row.detail ?? 'Run stopped'
  if(fromRun && story?.unrouted) return `${story.title}\nOpen the Team to run it again or decide the task on the Board.`
  if(fromRun && execution?.state==='stalled' && !execution.reason) return 'The Run stopped without recording why, so open the Team to see where it stopped.'
  if(status.startsWith('Nobody is working')){
   const first=stranded[0]!
   const more=stranded.length-1
   return `${strandedWhy(first.cause,first.agent)}, so open the Team to give #${first.card} to another agent.${more?` ${more} more ${more===1?'task has':'tasks have'} nobody on ${more===1?'it':'them'}.`:''}`
  }
  return row.detail ?? 'Open the Team to see what it is waiting on.'
 }
 const summary=column==='needs-you' ? attention()
  : row.state==='wrapped' ? 'Receipt kept'
   : input.goal?.goal.state==='wrapping' || row.state==='wrapping' ? 'Wrapping'
    : row.ready ? row.detail ?? (input.execution?'Run complete':'Work complete')
     : row.state==='stopping' ? 'Stopping'
      : working ? [!input.execution && run?.role ? stepName(run.role) : null,run?.round ? input.execution ? roundWords(input.execution,run.round) : `Round ${run.round}` : null,
        `${working.name} · ${working.doing!.replace(/\S+\/(?=[^/\s]+(?:\s|$))/g,'')}`].filter(Boolean).join(' · ')
       : row.detail ?? 'Waiting for work'
 let path:TeamPathSegment[]=[]
 if(input.execution){
  const model=flowModel(input.execution.document.flow)
  const overlay=flowOverlay({execution:input.execution,pendingConsent:input.pendingConsent,sessions:input.sessions,model,cards:input.team.intents,
   waitingSeats:new Set(row.seats.filter(seat=>seat.state==='needs-you').map(seat=>seat.seat))})
  path=model.steps.map(step=>{
   const state=overlay.steps.get(step.id)?.state
   return {id:step.id,label:step.name,state:state==='working'?'current':state ?? 'future'}
  })
 }
 // A stop no step follows says what happened in one headline, which the card shows whole. It can quote a line a
 // command printed: text, which read as markup would lose words.
 const headline=column==='needs-you' && fromRun && story?.unrouted ? story.title : null
 return {row,column,title,summary,headline,status,path,createdAt:input.goal?.goal.createdAt ?? input.execution?.startedAt ?? null}
}
