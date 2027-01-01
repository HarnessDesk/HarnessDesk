import { WAITING_LEDGER, approvalId, itemId, runtimeId, sessionId, sessionKey, turnId, type ApprovalDecision, type FlowExecution, type GoalView, type HostParams, type InsightAmounts, type InsightMetric, type InsightReport, type Intent, type SeatRecord, type Session } from '@harnessdesk/protocol'
import { teamOverview, type TeamOverviewInput } from '../lib/team-overview'
import { PREVIEW_GOAL } from './goal-fixture'
import { PREVIEW_PLAY } from './browser-work-fixture'
import { PREVIEW_FINDINGS, PREVIEW_WAITING_FINDINGS } from './findings-fixture'
import { goalInsightsFrom, previewStore } from './harness'

export const OVERVIEW_STATES = ['running','needs-you','unread','idle','stalled','no-run','no-seats','done','done-open','unchecked','comparison','narrow'] as const
export type OverviewScene = typeof OVERVIEW_STATES[number]
export const OVERVIEW_RUN_REASONS = {
 'waiting-findings': 'Review the new regression or security finding before continuing.',
 'unreadable-ledger': `Rule after:review: ${WAITING_LEDGER}`,
 'waiting-evidence': 'Rule after-review: Waiting for CI to go green at this revision.',
 'findings-and-posting': 'Rule after-review: Waiting for 3 open blocking findings to be confirmed resolved.',
 'stopped-unknown': 'The Run stopped; its ending time was not recorded.',
 unrouted: '"Review the change" (#2) answered revise; no rule continues from it, so this waits for you',
} as const
const at = Date.now() - 120_000
const ids = ['Alpha','Beta','Gamma','Delta']
const record = (n: number): SeatRecord => ({ id:`seat-${n}`,session:{runtime:'codex',sessionId:`overview-${n}`},role:n?'reviewer':'writer',openedAt:at,closed:null,agent:{name:ids[n]},seatLabel:ids[n] } as SeatRecord)
/* What the desk recorded of each Seat's turns, naming no model: the time it worked, and since when it is working. */
const ran = (n:number,completed:boolean,working:boolean):SeatRecord['ran'] => ({on:[{model:null,effort:null}],workedMs:completed?[12000,14000,2000][n]!:45000,...(working?{runningSince:at}:{})})
const card = (n:number,done=false):Intent => ({id:n+1,title:n?'Review the change':'Retry the checkout call',state:done?'done':'claimed',role:n?'reviewer':'writer',files:[],dependsOn:[],createdAt:at,updatedAt:at,claim:done?null:{runtime:runtimeId('codex'),sessionId:`overview-${n}`,at}})
export const overviewRun = (state: FlowExecution['state']='running'):FlowExecution => ({version:2,id:'overview-run',goal:'overview-team',state,reason:state==='stalled'?'Choose the target before this Run can continue':null,legacyRun:null,operations:[],rounds:[{n:1,role:'writer',cards:[1],seats:['seat-0'],state:'closed',cause:'seed',evidence:[]},{n:2,role:'reviewer',cards:[2,3],seats:['seat-1','seat-2'],state:'running',cause:'after:1:to-review',evidence:[]}],document:{format:'agents',flow:{version:2,name:'Build and review',inputs:[],roles:[{id:'writer',kind:'agent',uses:['implementer'],seats:[],isolate:false,grant:'edit',independentOf:[]},{id:'reviewer',kind:'agent',uses:['code-reviewer'],seats:[],isolate:false,grant:'read',independentOf:[]},{id:'competitor',kind:'agent',uses:['competitor'],seats:[],isolate:false,grant:'edit',independentOf:[]},{id:'judge',kind:'agent',uses:['judge'],seats:[],isolate:false,grant:'read',independentOf:[]}],rules:[{id:'to-review',on:'writer',then:{role:'reviewer',title:'Review the change'}},{id:'after-review',on:'reviewer',then:{role:'writer',title:'Continue the work'}},{id:'after:review',on:'reviewer',then:{role:'writer',title:'Continue the work'}},{id:'to-compare',on:'reviewer',then:{role:'competitor',title:'Build another version'}},{id:'to-referee',on:'competitor',then:{role:'judge',title:'Compare the changes'}}],seed:{role:'writer',title:'Retry the checkout call'},messaging:'board-only',wait:240}}})
const session = (n:number,working=false):Session => ({runtime:runtimeId('codex'),id:sessionId(`overview-${n}`),title:`${n?'Reviewer':'Writer'} conversation`,cwd:'/work/storefront',createdAt:at,updatedAt:at,status:{type:working?'active':'idle'},itemsLoaded:true,turns:working?[{id:turnId('working'),startedAt:at,status:'inProgress',items:[{id:itemId('edit'),type:'fileChange',status:'inProgress',changes:[{path:'src/checkout/a-very-long-directory-name/another-long-directory-name/another-long-directory-name/yet-another-directory-with-a-long-name/retry-request-with-a-budget-and-backoff.ts',kind:{type:'update',movePath:null},diff:''}]}]}]:[] } as unknown as Session)
const metric = (value:number,unit:InsightMetric['unit']='count'):InsightMetric => ({value,unit,quality:'exact',coverage:'complete',basis:unit==='usd'?'vendorMetered':'observed',missing:[],sourceIds:[]})
const amounts=(n:number):InsightAmounts=>({usd:metric(n===0?0.64:0.21,'usd'),turns:metric(n===0?58:38),tokens:metric(1000,'tokens'),activeMs:metric(120000,'milliseconds')})
export const overviewReport = ():InsightReport => ({id:'overview-report',goal:'overview-team',generatedAt:at,totals:amounts(0),breakdowns:[{dimension:'seat',rows:[0,1,2].map(n=>({key:`seat-${n}`,seat:`seat-${n}`,goal:'overview-team',label:ids[n]!,session:record(n).session,message:null,note:null,elapsedMs:metric(0,'milliseconds'),amounts:amounts(n)})),unattributed:amounts(0),reason:null}],seats:[],goals:[],query:{root:'/work/storefront',from:at-60000,to:at},receipt:null,elapsedMs:metric(120000,'milliseconds'),sources:[],recordedSpend:[],provenance:{state:'available',note:''},gaps:[]})
export const overviewInput = (scene:OverviewScene):TeamOverviewInput => {
 const completed=scene==='done'||scene==='done-open'||scene==='unchecked'||scene==='comparison'
 const baseRun=overviewRun(completed?'settled':scene==='stalled'?'stalled':'running')
 const run=scene==='no-run'||scene==='unchecked'?null:scene==='comparison'?{...baseRun,state:'running' as const,reason:'Rule to-referee: Waiting for 3 open blocking findings to be confirmed resolved.',rounds:[{n:1,role:'competitor',cards:[1,2],seats:['seat-0','seat-1'],state:'closed' as const,cause:'seed',evidence:[]},{n:3,role:'judge',cards:[3],seats:['seat-2'],state:'waiting-evidence' as const,cause:'compare',evidence:[]}]}:baseRun
 const mixed=scene==='running'||scene==='narrow'
 return {team:'overview-team',seats:scene==='no-seats'?[]:(completed?[0,1,2]:[0,1,2,3]).map(n=>({record:{...record(n),...(scene==='comparison'?{role:n===2?'judge':'competitor'}:{}),ran:ran(n,completed,!completed&&(mixed||scene==='needs-you')&&n===0)},name:scene==='comparison'?['Model A · High','Model B · Medium','Judge'][n]!:ids[n]!,runtime:{capabilities:{metered:n!==2}},session:completed?{...session(n),turns:[{id:turnId('done'),status:'completed',startedAt:at,completedAt:at+[12000,14000,2000][n]!,items:[]}]}:session(n,(mixed||scene==='needs-you')&&n===0),unreadSince:(mixed||scene==='unread')&&n===2?at:null,approvals:(mixed||scene==='needs-you')&&n===1?[{id:approvalId('overview-approval'),sessionId:sessionId(`overview-${n}`),requestedAt:at,type:'permission',summary:'Beta asks to edit the checkout file before retrying the payment; choose whether to keep the original payment method so this review can continue.',options:[
   { id: 'deny', label: 'Deny', intent: 'deny' },
   { id: 'session', label: 'Allow for this session', intent: 'approveAlways' },
   { id: 'once', label: 'Allow', intent: 'approve' },
 ]}]:[]})),signals:completed?[0,1,2].map(n=>({id:`completed-${n}`,kind:'signal',at,signal:'completed',intent:n+1,title:card(n).title,by:{kind:'agent',runtime:runtimeId('codex'),sessionId:`overview-${n}`,title:ids[n]!}})):[],cards:completed?[0,1,2].map(n=>scene==='comparison'?{...card(n,true),role:n===2?'judge':'competitor',title:n===2?'Choose the comparison result':'Build the requested change'}:card(n,true)):mixed||scene==='needs-you'?[card(0),card(1)]:[],run:run?{execution:run,startedAt:null}:null,report:scene==='comparison'?null:overviewReport()}
}
export const overviewModel = (scene:OverviewScene) => teamOverview(overviewInput(scene))

/** Membership shape measured on the host rig, with the older list emptied to cover #1278. */
/* The writer's account ran out mid-run and the desk asks where its work goes: the question is on Work, over the Agents table. */
const STUCK_INCIDENT = {
 incidentId:'overview-stuck',runtime:runtimeId('codex'),sessionId:sessionId('overview-0'),owner:'seat',state:'asked',cause:'credits',
 from:{name:'Alpha',account:'account 1'},openedAt:at,resetsAt:at+3*60*60_000,
 choices:{target:{runtime:runtimeId('claude'),name:'Beta',mode:'handoff',tier:0},wait:true},
 others:[{runtime:runtimeId('cursor'),name:'Gamma',mode:'handoff',tier:1}],alwaysScope:'desk',
} as const satisfies import('@harnessdesk/protocol').CarryOnIncidentView
export const overviewTeamStore = (scene: 'unchecked' | 'done' | 'running' | 'needs-you' | 'stalled' | 'no-run' | 'unstaffed' | 'seat-stuck' | keyof typeof OVERVIEW_RUN_REASONS = 'done') => {
 const stuck=scene==='seat-stuck'
 const deciding=scene==='waiting-findings'
 const unstaffed=scene==='unstaffed'
 const evidenceWait=scene==='waiting-evidence'||scene==='findings-and-posting'||scene==='unreadable-ledger'
 const input=overviewInput(unstaffed?'no-seats':deciding?'done':evidenceWait?'idle':scene==='stopped-unknown'||stuck?'running':scene==='unrouted'?'done':scene)
 const seats=input.seats.slice(0,2).map(one=>one.record as SeatRecord)
 const board={...PREVIEW_GOAL.board,id:'overview-team',name:'Retry the checkout call',root:'/work/storefront',members:[],intents:unstaffed?[{...card(0),state:'open' as const,role:null,claim:null}]:scene==='unchecked'?Array.from({length:141},(_,n)=>({...input.cards[0]!,id:n+1,state:'done' as const,claim:null})):input.cards.slice(0,2),channel:input.signals!.slice(0,2),nicknames:{}}
 const goal:GoalView={...PREVIEW_GOAL,...(scene==='unchecked'?{uncheckedDone:141,readyAt:at}:{}),goal:{...PREVIEW_GOAL.goal,id:board.id,sentence:board.name,root:board.root,cwd:board.root,origin:{kind:'person'}},board,members:seats,activity:unstaffed?'working':scene==='done'||scene==='unchecked'?'ready-to-wrap':null}
 const baseRun=overviewRun(scene==='done'||scene==='unrouted'?'settled':scene==='stopped-unknown'?'stopped':scene==='stalled'?'stalled':'running')
 const run:FlowExecution=evidenceWait
  ? {...baseRun,...(scene==='findings-and-posting' ? {findings:{version:1 as const,budget:{rounds:3,withoutProgress:2},closedRounds:[],idleRounds:0,progress:[],series:[],stopped:null,extraRound:null,overrides:[],lastDecision:null}} : {}),reason:OVERVIEW_RUN_REASONS[scene],pendingReleaseNote:'Waiting for a Seat to finish before releasing its checkout.',rounds:baseRun.rounds.map(round=>round.n===2?{...round,state:'waiting-evidence'}:round)}
  : deciding ? { ...baseRun, state: 'stalled', end: { kind: 'stalled' }, reason: OVERVIEW_RUN_REASONS['waiting-findings'],
      rounds: baseRun.rounds.map(round => ({
        ...round, state: 'closed', ...(round.n === 2 ? { cards: [2], seats: ['seat-1'] } : {}),
      })) }
    : scene==='stopped-unknown'?{...baseRun,reason:OVERVIEW_RUN_REASONS[scene],currentEndedAt:null}
    : scene==='unrouted'?{...baseRun,reason:OVERVIEW_RUN_REASONS[scene],end:{kind:'unrouted',card:2,outcome:'revise'}}:baseRun
 const sessions=new Map(input.seats.slice(0,2).map(one=>[sessionKey(one.record.session.runtime,one.record.session.sessionId),one.session!]))
 const approvals=scene==='needs-you'?input.seats.flatMap(one=>one.approvals.map(approval=>({key:sessionKey(one.record.session.runtime,one.record.session.sessionId),approval}))):[]
 let findingRun:import('@harnessdesk/protocol').FindingRunView={...(scene === 'findings-and-posting' ? { play: PREVIEW_PLAY } : {}),run:run.id,goal:board.id,round:2,finished:1,total:1,embargoed:false,open:3,blocking:3,reason:'This review is waiting to be posted.',ceilingStop:false,stamp:'preview-posting',publication:'local',rounds:[{round:2,state:'local',reason:'This review is waiting to be posted.',pr:7,cards:[2]}],reviewersFinished:1,reviewersTotal:1,pendingExceptions:[],repair:null,boundPr:{repo:'acme/storefront',pr:7},unbound:null,undecidable:null}
 const ledger = (deciding ? PREVIEW_WAITING_FINDINGS : PREVIEW_FINDINGS.filter(one => ['finding-open-1', 'finding-security-1', 'finding-carried-1'].includes(one.id))).map(one => ({ ...one, ownerGoal: board.id, origin: { ...one.origin, goal: board.id, run: run.id, round: 2, card: 2, seat: 'seat-1' } }))
 if (deciding) findingRun = {
   ...findingRun, finished: 2, total: 3, publication: 'local', reason: run.reason, rounds: [],
   open: ledger.length, blocking: 0, waitingFindings: ledger, pendingExceptions: ledger.map(one => one.id),
 }
 const seededFindings = deciding || scene==='running'||scene==='findings-and-posting'
 const findings = { filter: 'all' as const, rows: ledger, totals: { all: 3, open: 3, blocking: 3 }, next: null, problem: null, loading: false, loadingMore: false, error: null, stale: false }
 const requestedTheme = new URLSearchParams(location.search).get('theme')
 const base=previewStore({theme:requestedTheme==='light'||requestedTheme==='dark'?requestedTheme:'system',findings:seededFindings?new Map([[board.id,findings]]):new Map(),teams:new Map([[board.id,board]]),goals:new Map([[board.id,goal]]),flowExecutions:unstaffed||scene==='no-run'||scene==='unchecked'?new Map():new Map([[run.id,run]]),findingRuns:seededFindings?new Map([[run.id,findingRun]]):new Map(),sessions,history:[...sessions.values()],inbox:[],approvals,...(stuck?{seatCarryOn:new Map([[sessionKey(runtimeId('codex'),'overview-0'),STUCK_INCIDENT]])}:{}),workspace:{path:board.root,name:'Storefront',lastOpenedAt:at},workspaces:[{path:board.root,name:'Storefront',lastOpenedAt:at}],listPrefs:{...previewStore().getSnapshot().listPrefs,collapsed:[],pinned:[]}})
 if (scene === 'unchecked' && new URLSearchParams(location.search).has('team-overview-wrap')) {
   base.patch({ flowExecutions: new Map([[run.id, run]]) })
 }
 if (deciding) Object.assign(base, { decideFindingRun: async ({ action, stamp }: HostParams<'finding/decide'>) => {
   if (stamp !== findingRun.stamp || action.kind !== 'decide-findings') throw new Error('Read the findings again.')
   const answered = new Set([...action.back, ...action.dismiss])
   const waitingFindings = (findingRun.waitingFindings ?? []).filter(one => !answered.has(one.id))
   findingRun = {
     ...findingRun, stamp: `preview-${waitingFindings.length}`, waitingFindings,
     pendingExceptions: waitingFindings.map(one => one.id), reason: waitingFindings.length ? run.reason : null,
   }
   base.patch({ findingRuns: new Map([[run.id, findingRun]]) })
   if (!waitingFindings.length) {
     const writing = { ...board, intents: [...board.intents, { ...card(0), id: 3, title: 'Repair the checkout retry' }] }
     base.patch({
       flowExecutions: new Map([[run.id, {
         ...baseRun, state: 'running', reason: null,
         rounds: [...run.rounds, { n: 3, role: 'writer', cards: [3], seats: ['seat-0'], state: 'running', cause: 'after:2:after-review', evidence: [] }],
       }]]),
       teams: new Map([[board.id, writing]]),
       goals: new Map([[board.id, { ...goal, board: writing }]]),
       sessions: new Map(sessions).set(sessionKey(runtimeId('codex'), 'overview-0'), session(0, true)),
     })
   }
   return findingRun
 } })
 const loadFindings = base.loadFindings
 if (scene === 'needs-you') Object.assign(base, {
   respondToApproval: async (key: string, id: string, decision: ApprovalDecision) => {
     window.dispatchEvent(new CustomEvent('preview:approval', { detail: decision }))
     base.patch({ approvals: base.getSnapshot().approvals.filter(one => one.key !== key || one.approval.id !== id) })
     return { ok: true as const }
   },
 })
 if (seededFindings) Object.assign(base, { loadFindings: async (requestedGoal: string, filter: 'all' | 'open' | 'blocking' = 'all') => {
   if (requestedGoal !== board.id) return loadFindings(requestedGoal, filter)
   if (base.getSnapshot().findings.get(board.id)?.filter === filter) return
   base.patch({ findings: new Map(base.getSnapshot().findings).set(board.id, { ...findings, filter }) })
 } })
 return new Proxy(base,{get(target,key){if(key==='teamPeers')return async()=>[];if(key==='readGoalInsight')return async()=>overviewReport();if(key==='readGoalInsights')return goalInsightsFrom(async()=>overviewReport());return Reflect.get(target,key)}})
}
