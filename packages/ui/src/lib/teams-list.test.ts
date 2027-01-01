import { describe, expect, it } from 'vitest'
import { overviewInput, overviewRun } from '../preview/team-overview-fixture'
import { teamOverview } from './team-overview'
import { teamsList, teamListRow, readTeamsPrefs, type TeamListInput } from './teams-list'
import { PREVIEW_GOAL } from '../preview/goal-fixture'
import type { FindingRunView } from '@harnessdesk/protocol'

const input = (id: string, scene: Parameters<typeof overviewInput>[0] = 'idle', since = 100): { -readonly [K in keyof TeamListInput]: TeamListInput[K] } => {
 const facts = overviewInput(scene)
 const team = { ...PREVIEW_GOAL.board, id, root: '/work/storefront', name: id, updatedAt: since, intents: facts.cards }
 const execution = { ...overviewRun(scene === 'done' ? 'settled' : 'running'), goal: id, id: `${id}-run`, reason: null, startedAt: since, endedAt: scene === 'done' ? since : null }
 const model = teamOverview({ ...facts, team: id, run: { execution, startedAt: since }, report: null })
 return { team, goal: null, execution, overview: model }
}

describe('Teams list', () => {
 it('groups by project and sorts attention before unread, working and idle, longest waiting first', () => {
  const idle = input('idle'); idle.overview.seats = []
  const working = input('working'); working.overview.seats = [{ ...working.overview.seats[0]!, state: 'working', since: 40 }]
  const unread = input('unread'); unread.overview.seats = [{ ...unread.overview.seats[0]!, state: 'unread', since: 60 }]
  const newer = input('new'); newer.overview.needsYou = [{ kind: 'card', seat: null, card: 1, summary: 'Choose a target', since: 30 }]
  const older = input('old'); older.overview.needsYou = [{ kind: 'card', seat: null, card: 1, summary: 'Approve', since: 20 }]
  const other = input('other'); other.team = { ...other.team, root: '/work/other' }
  const list = teamsList([idle, working, unread, newer, older, other])
  expect(list.active.find(group => group.project === '/work/storefront')?.rows.map(row => row.id)).toEqual(['old','new','unread','working','idle'])
  expect(list.counts).toEqual({ active: 6, 'needs-you': 2, settled: 0 })
 })
 it('folds quiet settled Teams into Ready to wrap but keeps a settled Team with a question active', () => {
  const done = input('done','done'); const waiting = input('waiting','done')
  waiting.overview.needsYou = [{kind:'question',seat:null,card:null,summary:'Keep this?',since:50}]
  const list = teamsList([done, waiting])
  expect(list.active.flatMap(group => group.rows.map(row => row.id))).toEqual(['waiting'])
  expect(list.ready.flatMap(group => group.rows.map(row => row.id))).toEqual(['done'])
  expect(list.settled.flatMap(group => group.rows.map(row => row.id))).toEqual(['done'])
 })
 it('names the write-and-review round a working Team is on, not the engine round (#2322)', () => {
  const working = input('working'); working.overview.seats = [{ ...working.overview.seats[0]!, state: 'working', since: 40 }]
  const document = working.execution!.document
  if (document.format !== 'agents') throw new Error('an agents Flow')
  working.execution = { ...working.execution!, document: { ...document, flow: { ...document.flow,
    rules: [{ id: 'review-it', on: 'writer', then: { role: 'reviewer', title: 'Review the change' } }, ...document.flow.rules] } } }
  // Its writer wrote in engine round 1 and its review runs in engine round 2: both are the first round.
  expect(teamListRow(working).detail).toMatch(/^Round 1 · Reviewer · /)
 })
 it('keeps the final repair in the third review round in the Teams list', () => {
  const working = input('working'); working.overview.seats = [{ ...working.overview.seats[0]!, state: 'working', since: 40 }]
  const document = working.execution!.document
  if (document.format !== 'agents') throw new Error('an agents Flow')
  working.execution = { ...working.execution!, document: { ...document, flow: { ...document.flow,
    rules: [{ id: 'review-it', on: 'writer', then: { role: 'reviewer', title: 'Review the change' } }, ...document.flow.rules] } },
    findings: { version: 1, budget: { rounds: 7, withoutProgress: 2 }, closedRounds: [], idleRounds: 0, progress: [], series: [], stopped: null, extraRound: null, overrides: [], lastDecision: null },
    rounds: ['writer','reviewer','writer','reviewer','writer','reviewer','writer'].map((role, i) => ({
      n: i + 1, role, cards: [i + 1], seats: [], evidence: [], cause: 'rule', state: i === 6 ? 'running' : 'closed',
    })) }
  working.overview.run = { ...working.overview.run!, round: 7, role: 'writer' }
  expect(teamListRow(working).detail).toMatch(/^Round 3 · Writer · /)
 })
 it('a stalled or unrouted Run needs the person without making its seats blocked', () => {
  const stalled = input('stalled'); stalled.execution = {...stalled.execution!,state:'stalled',reason:'Choose a target'}
  const unrouted = input('unrouted','done'); unrouted.execution = {...unrouted.execution!,end:{kind:'unrouted',card:1,outcome:'revise'},reason:'No rule continues'}
  for (const one of [stalled,unrouted]) {
   expect(teamListRow(one).state).toBe('needs-you')
   expect(teamListRow(one).ready).toBe(false)
  }
  expect(teamListRow(stalled).detail).toBe('Choose a target')
  // The Run's own story, the same words its Work view and Run card use.
  expect(teamListRow(unrouted).detail).toMatch(/^The .+ step answered “revise”, and the Flow has no next step for that answer\.\nRun again from the first step/)
 })
 it('Hide only folds the current settled revision out of Active, never out of Settled; a change revives it', () => {
  const done = input('done','done'); const token = teamListRow(done).change
  expect(teamsList([done],{hidden:{done:token}}).ready).toEqual([])
  expect(teamsList([done],{hidden:{done:token}}).counts.settled).toBe(1)
  done.team = {...done.team,updatedAt:200}
  expect(teamsList([done],{hidden:{done:token}}).ready[0]?.rows).toHaveLength(1)
 })
 it('news compares host times and ignores report refreshes, metadata and the clock', () => {
  const one = input('one', 'done')
  one.goal={...PREVIEW_GOAL,goal:{...PREVIEW_GOAL.goal,id:'one'},activity:'ready-to-wrap',...{lastSeenAt:100,readyAt:100}}
  expect(teamListRow(one).unread).toBe(false)
  one.overview.run!.total.turns = 55
  one.team={...one.team,updatedAt:300}
  expect(teamListRow(one).unread).toBe(false)
  one.goal={...one.goal,...{readyAt:101}}
  expect(teamListRow(one).unread).toBe(true)
 })
 it('a wrapped Team stays read when its review is loaded later, since its row follows none', () => {
  const review: FindingRunView = { run: 'run', goal: 'team', round: 2, finished: 2, total: 3, embargoed: false, open: 1, blocking: 1,
   reason: 'Posting stopped.', ceilingStop: false, stamp: 'read-1', publication: 'partial', rounds: [], reviewersFinished: null,
   reviewersTotal: null, pendingExceptions: [], repair: null, boundPr: null, unbound: null, undecidable: null }
  const wrapped = input('wrapped','done'); wrapped.goal = {...PREVIEW_GOAL,goal:{...PREVIEW_GOAL.goal,id:'wrapped',state:'wrapped'}}
  const open = input('open','done')
  for (const one of [wrapped,open]) one.overview.run = {...one.overview.run!,findingRun:{...review,run:one.execution!.id,goal:one.team.id},publicationOn:true}
  expect(teamListRow(wrapped,{hidden:{}}).unread).toBe(false)
  expect(teamListRow(open,{hidden:{}}).unread).toBe(true)
 })
 it('wrap records are settled and manual ready Goals fold; an idle Team remains active', () => {
  const manual=input('manual'); manual.execution=null; manual.overview.run=null; manual.goal={...PREVIEW_GOAL,goal:{...PREVIEW_GOAL.goal,id:'manual'},activity:'ready-to-wrap'}
  const wrapped=input('wrapped'); wrapped.goal={...PREVIEW_GOAL,goal:{...PREVIEW_GOAL.goal,id:'wrapped',state:'wrapped'},activity:null}
  expect(teamListRow(manual).ready).toBe(true)
  expect(teamListRow(wrapped)).toMatchObject({state:'wrapped',active:false,ready:false})
  const wrapping={...manual,goal:{...manual.goal!,goal:{...manual.goal!.goal,state:'wrapping' as const}}}
  expect(teamListRow(wrapping)).toMatchObject({state:'wrapping',active:true,ready:false})
  expect(teamListRow(input('idle'))).toMatchObject({state:'idle',active:true})
 })
 it('unknown time and cost remain unknown, and preference parsing refuses malformed records', () => {
  const one=input('one'); one.execution={...one.execution!,startedAt:undefined}; one.overview.seats=[]
  expect(teamListRow(one).since).toBeNull()
  expect(teamListRow(one).total).toEqual({money:null,turns:null})
  expect(readTeamsPrefs({hidden:[],seen:{ok:'revision',bad:3}})).toEqual({hidden:{}})
 })
})

it('a settled Run cannot hide unfinished follow-up work or an unwrapped Goal dependency',()=>{
 const one=input('follow-up','done')
 one.goal={...PREVIEW_GOAL,goal:{...PREVIEW_GOAL.goal,id:'follow-up'},activity:'working',waitingOn:[{id:'dependency',sentence:'Finish the source change'}]}
 expect(teamListRow(one)).toMatchObject({active:true,ready:false,detail:'After Finish the source change'})
 one.goal={...one.goal,waitingOn:[]}
 one.team={...one.team,intents:[{...one.team.intents[0]!,state:'open'}]}
 expect(teamListRow(one).ready).toBe(false)
})
it('a card left by a Run that a newer Run continues does not keep a finished Team going (#2953)',()=>{
 const one=input('again','done')
 one.goal={...PREVIEW_GOAL,goal:{...PREVIEW_GOAL.goal,id:'again'},activity:'ready-to-wrap',waitingOn:[]}
 const left={...one.team.intents[0]!,id:90,state:'claimed' as const,claim:{runtime:one.overview.seats[0]!.seat as never,sessionId:'gone',at:1}}
 one.team={...one.team,intents:[...one.team.intents,left]}
 expect(teamListRow(one).ready).toBe(false)
 one.leftBehind=new Set([90])
 expect(teamListRow(one)).toMatchObject({ready:true,state:'settled'})
})
it('a Seat whose only card a newer Run left behind is not working on it (#2953)',()=>{
 const facts=overviewInput('running')
 const held=facts.cards.filter(card=>card.state==='claimed')
 expect(held.length).toBeGreaterThan(0)
 const idle={...facts,seats:facts.seats.map(seat=>({...seat,session:null,activity:null,approvals:[],unreadSince:null}))}
 expect(teamOverview(idle).seats.some(seat=>seat.state==='working')).toBe(true)
 expect(teamOverview({...idle,leftBehind:new Set(held.map(card=>card.id))}).seats.some(seat=>seat.state==='working')).toBe(false)
})
it('idle age remains unknown when only a Run start is known, and manual Teams keep recorded totals',()=>{
 const one=input('manual');one.overview.seats=[]
 expect(teamListRow(one).since).toBeNull()
 one.execution=null;one.overview.run=null;one.total={money:1.25,turns:12}
 expect(teamListRow(one).total).toEqual({money:1.25,turns:12})
})
it('time in attention uses the oldest matching observed wait, not the first Seat by card number',()=>{
 const one=input('waiting');const seat=one.overview.seats[0]!
 one.overview.seats=[{...seat,state:'needs-you',since:100,reason:'Wait'},{...seat,seat:'second',state:'needs-you',since:20,reason:'Choose'}]
 expect(teamListRow(one).since).toBe(20)
})
it('a follow-up approval uses its request time rather than an earlier Run end',()=>{
 const one=input('follow-up','done');one.execution={...one.execution!,endedAt:10}
 one.overview.needsYou=[{kind:'approval',seat:null,card:null,summary:'Approve the follow-up',since:100}]
 expect(teamListRow(one).since).toBe(100)
})

it('the window adapter preserves known Team totals when no Flow has run',async()=>{
 const {overviewTeamStore,overviewReport}=await import('../preview/team-overview-fixture')
 const {teamsInput}=await import('./teams-snapshot')
 const snapshot={...overviewTeamStore().getSnapshot(),flowExecutions:new Map()}
 const reports=new Map([['overview-team',overviewReport()]])
 expect(teamListRow(teamsInput(snapshot,reports)[0]!).total.turns).toBe(58)
})

it('settled rows show the recorded Run end reason or no second line, never live round counts',()=>{
 const one=input('done','done')
 expect(teamListRow(one)).toMatchObject({state:'settled',detail:null})
 one.execution={...one.execution!,reason:'Review accepted the change.'}
 expect(teamListRow(one).detail).toBe('Review accepted the change.')
})

it.each(['local','partial','uncertain'] as const)('publication %s only needs the person once the shared read is present', publication => {
 const one = input('publication', 'done')
 const view = { run: one.execution!.id, goal: one.execution!.goal, publication, open: 1, blocking: 1,
  rounds: [{ round: 1, state: publication, reason: null, pr: 7, cards: [1] }], boundPr: {repo:'acme/widgets',pr:7}, reason:'The review needs a posting decision.' } as unknown as import('@harnessdesk/protocol').FindingRunView
 const facts = { ...overviewInput('done'), team: one.team.id, run: {execution:one.execution!,startedAt:100} }
 expect(teamListRow(one).state).toBe('settled')
 one.overview = teamOverview({...facts,findingRun:view,publicationOn:true})
 expect(teamListRow(one).state).toBe('needs-you')
 expect(teamListRow(one).detail).toBe(view.reason)
 if(publication==='local') {
  one.overview = teamOverview({...facts,findingRun:view,publicationOn:false})
  expect(teamListRow(one).state).toBe('settled')
 }
})
it('does not make a new Run Needs you because an earlier Run left Goal findings open', () => {
 const one = input('new-run', 'done')
 const findingRun = { run: one.execution!.id, goal: one.team.id, publication: 'local', open: 1, blocking: 1, total: 3,
  rounds: [{round:1,state:'none',reason:null,pr:null,cards:[1]}],boundPr:{repo:'acme/widgets',pr:7} } as unknown as import('@harnessdesk/protocol').FindingRunView
 one.overview=teamOverview({...overviewInput('done'),team:one.team.id,run:{execution:one.execution!,startedAt:100},findingRun})
 expect(one.overview.run?.needsYou).toBe(false)
 expect(teamListRow(one).state).toBe('settled')
})

it('completed and stopped Runs need no person, and a stopped Run is not Ready to wrap (#1548)',()=>{
 const complete=input('complete','done');complete.execution={...complete.execution!,end:{kind:'complete'}}
 const stopped=input('stopped','done');stopped.execution={...stopped.execution!,state:'stopped',end:{kind:'stopped',by:'person'}}
 stopped.goal={...PREVIEW_GOAL,goal:{...PREVIEW_GOAL.goal,id:'stopped'},activity:'ready-to-wrap',waitingOn:[]}
 const list=teamsList([complete,stopped])
 expect(list.counts['needs-you']).toBe(0)
 expect(teamListRow(complete)).toMatchObject({state:'settled',ready:true})
 expect(teamListRow(stopped)).toMatchObject({state:'stopped',ready:false})
})


it('stopped Runs distinguish an original turn finishing from claimed work', () => {
 const one = input('stopped', 'running')
 one.execution = { ...one.execution!, state: 'stopped', currentEndedAt: 300, endedAt: 300, end: { kind: 'stopped', by: 'person' } }
 one.overview.seats = [{ ...one.overview.seats[0]!, state: 'working' }]
 one.overview.needsYou = []
 Object.assign(one, { stopping: true })
 expect(teamListRow(one).state).toBe('stopping')
 Object.assign(one, { stopping: false })
 expect(teamListRow(one).state).toBe('stopped')
})


it('141 unchecked done cards are ready news, and opening the Team clears news on every window', () => {
 const one = input('unchecked', 'done')
 one.execution = null
 one.overview = {run:null,needsYou:[],seats:[]}
 one.team = {...one.team,updatedAt:100,intents:Array.from({length:141},(_,n)=>({...one.team.intents[0]!,id:n+1,state:'done' as const}))}
 one.goal = {...PREVIEW_GOAL,goal:{...PREVIEW_GOAL.goal,id:one.team.id},activity:'ready-to-wrap',board:one.team,waitingOn:[],...{readyAt:100,lastSeenAt:0}}
 expect(teamListRow(one)).toMatchObject({state:'settled',unread:true})
 one.goal = {...one.goal,...{lastSeenAt:100}}
 expect(teamListRow(one)).toMatchObject({state:'settled',unread:false})
 one.overview.seats = [{seat:'writer',name:'Writer',role:null,card:null,round:null,state:'unread',done:false,reason:null,doing:null,since:101,cost:null}]
 expect(teamListRow(one).unread).toBe(true)
 one.goal = {...one.goal,...{lastSeenAt:101}}
 expect(teamListRow(one).unread).toBe(false)
 one.execution = {...input('ended','done').execution!,state:'stopped',endedAt:102}
 expect(teamListRow(one).unread).toBe(true)
})
