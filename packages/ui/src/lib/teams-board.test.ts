import { expect, it } from 'vitest'
import { overviewInput, overviewRun } from '../preview/team-overview-fixture'
import { PREVIEW_GOAL } from '../preview/goal-fixture'
import { teamOverview } from './team-overview'
import { teamListRow, teamsList, type TeamListInput } from './teams-list'
import { teamBoardColumn, teamBoardItem } from './teams-board'

const input = (scene: Parameters<typeof overviewInput>[0] = 'idle'): TeamListInput => {
 const source = overviewInput(scene)
 const facts = {...source,seats:source.seats.map(seat=>scene==='running'?{...seat,approvals:[]}:seat)}
 const execution = overviewRun(scene === 'done' ? 'settled' : scene === 'stalled' ? 'stalled' : 'running')
 return { team: {...PREVIEW_GOAL.board, intents:facts.cards}, goal:null, execution,
  overview:teamOverview({...facts, run:{execution,startedAt:100}}) }
}

it('places every Team state in exactly one column', () => {
 const idle = input()
 const done = input('done')
 const failed = {...input(),goal:{...PREVIEW_GOAL,activity:'needs-you' as const}}
 failed.overview.needsYou = [{kind:'card',seat:null,card:1,summary:'The current check failed.',since:100}]
 const cases: [TeamListInput, string][] = [
  [input('needs-you'), 'needs-you'], [input('running'), 'working'], [idle, 'working'],
  [done, 'ready'],
  [{...done, goal:{...PREVIEW_GOAL,goal:{...PREVIEW_GOAL.goal,state:'wrapped'}}}, 'ready'],
  [{...idle, execution:{...idle.execution!,state:'stopped'}, stopping:true}, 'working'],
  [{...idle, execution:{...idle.execution!,state:'stopped'}}, 'needs-you'],
  [failed, 'needs-you'], [input('stalled'), 'needs-you'],
 ]
 for (const [one, column] of cases) expect(teamBoardColumn(teamListRow(one))).toBe(column)
})

it('keeps a stopped Run in Needs you when its unread messages mask the stopped row state', () => {
 const one=input('unread')
 expect(teamBoardItem({...one,execution:{...one.execution!,state:'stopped'}}).column).toBe('needs-you')
})

it('counts a manual Team with open work and no seats under Needs you', () => {
 const idle = input()
 const one: TeamListInput = { ...idle, goal: { ...PREVIEW_GOAL, members: [], activity: 'working' }, execution: null,
  overview: { ...idle.overview, seats: [], needsYou: [], run: null },
  team: { ...idle.team, members: [], intents: [{ ...overviewInput('running').cards[0]!, state: 'open', claim: null }] } }
 expect(teamBoardItem(one)).toMatchObject({ column: 'needs-you', status: 'Needs a seat', summary: 'Seat an agent' })
 expect(teamsList([one]).counts['needs-you']).toBe(1)
 expect(teamBoardItem({ ...one, team: { ...one.team, intents: [] } }).column).toBe('working')
 expect(teamBoardItem({ ...one, goal: { ...one.goal!, members: [overviewInput('idle').seats[0]!.record as NonNullable<TeamListInput['goal']>['members'][number]] } }).column).toBe('working')
 expect(teamBoardItem({ ...one, team: { ...one.team, members: PREVIEW_GOAL.board.members } }).column).toBe('working')
})

it('keeps wrapping Teams Working with a wrapping summary despite unread output or a stopped Run', () => {
 const one=input('unread')
 for(const state of ['running','stopped'] as const){
  const wrapping={...one,goal:{...PREVIEW_GOAL,goal:{...PREVIEW_GOAL.goal,state:'wrapping' as const}},execution:{...one.execution!,state}}
  expect(teamBoardItem(wrapping)).toMatchObject({column:'working',summary:'Wrapping'})
 }
})

it('uses one complete fallback for quiet and follow-up work', () => {
 const quiet=input()
 expect(teamBoardItem(quiet).summary).toBe(quiet.overview.run ? teamListRow(quiet).detail : 'Waiting for work')
 const done=input('done')
 const followup={...done,team:{...done.team,intents:[{...done.team.intents[0]!,state:'open' as const}]}}
 expect(teamBoardItem(followup).summary).toBe(teamListRow(followup).detail)
})

it('keeps follow-up work Working after its Run settles and never hides ready work', () => {
 const done = input('done')
 const followup = {...done, team:{...done.team,intents:[{...done.team.intents[0]!,state:'open' as const}]}}
 expect(teamBoardColumn(teamListRow(followup))).toBe('working')
 const row = teamListRow(done)
 expect(teamBoardColumn(teamListRow(done,{hidden:{[row.id]:row.change}}))).toBe('ready')
})

it('uses the first sentence as title, retains the whole brief and uses Team age', () => {
 const one = input()
 const item = teamBoardItem({...one,team:{...one.team,name:'Fix checkout. Keep the retry bounded.'},goal:{...PREVIEW_GOAL,goal:{...PREVIEW_GOAL.goal,sentence:'Fix checkout. Keep the retry bounded.',createdAt:42}}})
 expect(item.title).toBe('Fix checkout.')
 expect(item.row.sentence).toBe('Fix checkout. Keep the retry bounded.')
 expect(item.createdAt).toBe(42)
})

it('draws the frozen Flow with completed, current and unreached steps, and none without a Run', () => {
 const source = input('running')
 const one = {...source,team:{...source.team,intents:source.team.intents.map(card=>card.id===1?{...card,state:'done' as const,claim:null}:card)}}
 const item = teamBoardItem(one)
 expect(item.path.length).toBe(one.execution!.document.flow.roles.length)
 expect(item.path.some(step=>step.state==='done')).toBe(true)
 expect(item.path.some(step=>step.state==='current')).toBe(true)
 expect(item.path.some(step=>step.state==='future')).toBe(true)
 expect(teamBoardItem({...one,execution:null}).path).toEqual([])
})

it('shows the current step, round and observed activity instead of a seat count', () => {
 const one = input('running')
 one.overview.seats[0] = {...one.overview.seats[0]!,state:'working',doing:'Running tests'}
 expect(teamBoardItem(one).summary).toContain('Round 1')
 expect(teamBoardItem(one).summary).toContain('Running tests')
 expect(teamBoardItem(input('done')).summary).toBe('Run complete')
})

it('does not invent a completed Run for a ready Team with no Flow', () => {
 const one=input()
 const manual={...one,execution:null,goal:{...PREVIEW_GOAL,activity:'ready-to-wrap' as const},overview:{...one.overview,run:null}}
 expect(teamBoardItem(manual)).toMatchObject({summary:'Work complete',path:[]})
})

it('distinguishes the observed attention kind while retaining the complete reason', () => {
 const waiting=input('needs-you')
 expect(teamBoardItem(waiting)).toMatchObject({status:'Approval requested',summary:teamListRow(waiting).detail})
 const stopped=input()
 const reason='The runtime refused the selected permissions. '.repeat(30)
 expect(teamBoardItem({...stopped,execution:{...stopped.execution!,state:'stopped',reason}})).toMatchObject({status:'Run stopped',summary:reason})
 const stalled=input('stalled')
 expect(teamBoardItem(stalled)).toMatchObject({status:'Run needs attention',summary:stalled.execution!.reason})
})

/*
 * 12-12 tester findings: every Needs you card says what it wants and what
 * opening the Team is for, in its first sentence (the card shows only that).
 */
it('a claim nobody is working on says why and what to do, never the bare fallback', () => {
 const one={...input(),execution:null,goal:{...PREVIEW_GOAL,activity:'needs-you' as const},
  stranded:[{card:1,title:'Tally the lines',since:1,cause:'signed-out' as const,agent:'Example Agent'}]}
 one.overview={...one.overview,run:null,needsYou:[]}
 const item=teamBoardItem(one)
 expect(item.column).toBe('needs-you')
 expect(item.status).toBe('Nobody is working on #1')
 expect(item.summary).toBe('Example Agent is signed out on this Mac, so open the Team to give #1 to another agent.')
 const two=teamBoardItem({...one,stranded:[...one.stranded,{card:3,title:'Round the totals',since:1,cause:'seat-closed' as const,agent:null}]})
 expect(two.status).toBe('Nobody is working on 2 tasks')
 expect(two.summary).toContain('1 more task has nobody on it.')
})

it('a Run that ended on an answer no step follows says the answer, not the card title in quotes', () => {
 const one=input()
 const title='Orbit Runner seat-stop visibility check'
 const ended={...one,goal:{...PREVIEW_GOAL,activity:'needs-you' as const},execution:{...one.execution!,state:'settled' as const,
  end:{kind:'unrouted' as const,card:2,outcome:'needs-changes'},
  reason:`"${title}" (#2) answered needs-changes; no rule continues from it, so this waits for you.`}}
 const item=teamBoardItem(ended)
 expect(item.column).toBe('needs-you')
 // The status is a word or two; the sentence is the one its Work view says. No card number, no host wording.
 expect(item.status).toBe('No next step')
 expect(item.summary).toBe('The Reviewer step answered “needs-changes”, and the Flow has no next step for that answer.\nOpen the Team to run it again or decide the task on the Board.')
 expect(item.summary).not.toContain(title)
 expect(item.summary).not.toContain('#2')
})

it('a Run that stopped without a recorded reason says so instead of echoing the Team', () => {
 const stalled=input('stalled')
 const item=teamBoardItem({...stalled,execution:{...stalled.execution!,reason:null}})
 expect(item).toMatchObject({status:'Run needs attention',summary:'The Run stopped without recording why, so open the Team to see where it stopped.'})
})

it('a Run the person stopped says what is left to do: run it again or wrap it', () => {
 const one=input()
 const left=one.team.intents.filter(card=>card.state!=='done' && card.state!=='abandoned').length
 const stopped={...one,execution:{...one.execution!,state:'stopped' as const,end:{kind:'stopped' as const,by:'person' as const},reason:'You stopped this Run. No further step starts.'}}
 const item=teamBoardItem(stopped)
 expect(item.column).toBe('needs-you')
 expect(item.status).toBe('Stopped by you')
 expect(item.summary.startsWith('Open the Team to run it again, or wrap it when you are done.')).toBe(true)
 expect(item.summary).not.toContain('You stopped this Run')
 if(left) expect(item.summary).toContain(`${left} unfinished`)
 const noted=teamBoardItem({...stopped,execution:{...stopped.execution,reason:'Waiting on the vendor to reply.'}})
 expect(noted.summary).toContain('Your note: Waiting on the vendor to reply.')
 // An assistant's stop is not the person's, so its reason is not called their note (#2902).
 const assistant=teamBoardItem({...stopped,execution:{...stopped.execution,end:{kind:'stopped' as const,by:'person' as const,via:{via:'mcp' as const,client:'Example assistant@2.1.0'}},reason:'Not needed now'}})
 expect(assistant).toMatchObject({status:'Stopped by an assistant',summary:'Not needed now'})
 // A stop the desk made keeps its own reason.
 const desk=teamBoardItem({...stopped,execution:{...stopped.execution,end:{kind:'stopped' as const,by:'desk' as const},reason:'The desk stopped this Run: spend unconfirmed.'}})
 expect(desk).toMatchObject({status:'Stopped by the desk',summary:'The desk stopped this Run: spend unconfirmed.'})
})

it('a plan the person declined reads as their decision on its Ready card, never as the host’s routing note', () => {
 const done=input('done')
 const flow=done.execution!.document.flow
 const execution={...done.execution!,state:'settled' as const,end:{kind:'unrouted' as const,card:3,outcome:'disagree'},
  reason:'"Agree the plan" (#3) answered disagree; no rule continues from it, so this waits for you',
  rounds:[{n:1,role:'writer',cards:[1,2],seats:['seat-0'],state:'closed' as const,cause:'seed',evidence:[]},{n:2,role:'align',cards:[3],seats:[],state:'closed' as const,cause:'rule',evidence:[]}],
  document:{...done.execution!.document,flow:{...flow,roles:[...flow.roles,{id:'align',kind:'person' as const,outcomes:['agreed','disagree']}]}}} as NonNullable<TeamListInput['execution']>
 const item=teamBoardItem({...done,execution})
 expect(item.column).toBe('ready')
 expect(item.summary.startsWith('You answered disagree. The Run stopped at your answer on Align')).toBe(true)
 expect(item.summary).not.toContain('no rule continues')
 // A Run that finished still says so.
 expect(teamBoardItem(done).summary).toBe('Run complete')
})
