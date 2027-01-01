import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { overviewModel } from '../preview/team-overview-fixture'
import { TeamOverview } from './TeamOverview'
import { RunView } from './RunView'
import { runTimeline } from '../lib/run-timeline'
import { runFixture } from '../preview/run-view-fixture'
import type { SeatRow } from '../lib/team-overview'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const box=document.createElement('div');document.body.append(box);const root=createRoot(box)
beforeEach(()=>{vi.spyOn(HTMLElement.prototype,'getBoundingClientRect').mockReturnValue({width:1000} as DOMRect)})
afterEach(()=>{ act(()=>root.render(null));vi.restoreAllMocks(); vi.useRealTimers() })
const row=(name:string,patch:Partial<SeatRow>={}):SeatRow=>({seat:name,name,role:'writer',card:null,round:null,state:'idle',done:false,reason:null,doing:null,since:null,durationMs:null,cost:null,...patch})
const render=(seats:SeatRow[])=>act(()=>root.render(<TeamOverview runRules={[{id:'after-review'},{id:'to-referee'}]} model={{run:null,needsYou:[],seats}} metered={new Map(seats.map(one => [one.seat, false]))} />))
it('leaves terminal Run recovery to the unified Flow warning without another generic Pending door', () => {
 const fixture=runFixture('stopped')
 const timeline=runTimeline(fixture)
 const attention=[{kind:'run' as const,title:'Review the Run',reason:null}]
 const model={...overviewModel('running'),needsYou:[],seats:[]}
 act(()=>root.render(<TeamOverview compact pendingInChat timeline={timeline} model={model} attention={attention} onRun={vi.fn()} />))
 expect(box.textContent).not.toContain('Review the Run')
 expect(box.textContent).not.toContain('Pending')
 act(()=>root.render(<TeamOverview pendingInChat timeline={timeline} model={model} attention={attention} onRun={vi.fn()} />))
 expect(box.textContent).toContain('Review the Run')
})
it.each([
 ['complete',true,false], ['stopped',true,false], ['settled',true,false], ['budget-rounds',true,false],
 ['running',true,true], ['stalled',true,true], ['settled',false,true],
] as const)('keeps one %s reason with compact=%s and retains pending-release facts', (scene,compact,includeReason) => {
 const fixture=runFixture(scene)
 // The mounted legacy stalled specimen has no explicit ending record.
 const timeline=runTimeline(scene==='stalled'?{...fixture,execution:{...fixture.execution,end:null}}:fixture)
 const statusLine=vi.fn((_now:number,withReason:boolean)=><>
  {withReason&&<span>Recorded Run reason</span>}
  <span>Waiting for a Seat to finish before releasing its checkout.</span>
 </>)
 const model={...overviewModel('running'),needsYou:[],seats:[]}
 act(()=>root.render(<TeamOverview compact={compact} pendingInChat timeline={timeline} model={model} attention={[]} statusLine={statusLine} />))
 expect(statusLine.mock.calls.at(-1)?.[1]).toBe(includeReason)
 expect(box.textContent).toContain('Waiting for a Seat to finish before releasing its checkout.')
 expect(box.textContent?.includes('Recorded Run reason')).toBe(includeReason)
})

it.each([600,1000])('keeps an unlinked Seat’s reason visible without a conversation action at %spx',width=>{
 const previous=globalThis.ResizeObserver
 globalThis.ResizeObserver=class {
  constructor(private callback:ResizeObserverCallback){}
  observe(target:Element){this.callback([{target,contentRect:{width}} as ResizeObserverEntry],this as unknown as ResizeObserver)}
  unobserve(){}
  disconnect(){}
 } as unknown as typeof ResizeObserver
 try {
  const onOpen=vi.fn()
  act(()=>root.render(<TeamOverview runRules={[{id:'after-review'},{id:'to-referee'}]} model={{run:null,needsYou:[],seats:[row('Gamma',{role:null,reason:'Conversation not kept'})]}} unavailable={new Set(['Gamma'])} onOpen={onOpen}/>))
  const seat=box.querySelector('[data-seat="Gamma"]')!
  expect(seat.textContent).toContain('Conversation not kept')
  expect(box.querySelectorAll('th')).toHaveLength(width<800?0:6)
  expect(seat.querySelector('button')).toBeNull()
  expect(seat.hasAttribute('tabindex')).toBe(false)
  act(()=>{(seat as HTMLElement).click();seat.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))})
  expect(onOpen).not.toHaveBeenCalled()
  act(()=>root.render(<TeamOverview runRules={[{id:'after-review'},{id:'to-referee'}]} model={{run:null,needsYou:[],seats:[row('Gamma',{role:null,reason:'Conversation not kept'}),row('Alpha',{state:'working',doing:'Reading a file'})]}} unavailable={new Set(['Gamma'])} onOpen={onOpen}/>))
  expect(box.querySelector('[data-seat="Gamma"]')!.textContent!.split('Conversation not kept')).toHaveLength(2)
 } finally {globalThis.ResizeObserver=previous}
})
it('uses the ended Run card state and fixed time for the current step and its Seat',()=>{
 const fixture=runFixture('running')
 const timeline=runTimeline({...fixture,execution:{...fixture.execution,state:'stopped',endedAt:fixture.cards[3]!.claim!.at+60_000,currentEndedAt:fixture.cards[3]!.claim!.at+60_000}})
 const summary=overviewModel('running')
 const seat=row('Alpha',{seat:'seat-0',card:{id:4,title:'Answer the review'},state:'working',since:fixture.cards[3]!.claim!.at,doing:'Editing the retry'})
 act(()=>root.render(<TeamOverview runRules={[{id:'after-review'},{id:'to-referee'}]} model={{...summary,needsYou:[],seats:[seat],run:{...summary.run!,state:'stopped',round:4}}} timeline={timeline} />))
 expect(box.querySelector('[data-slot="run-current-step"]')?.textContent).toContain('Stopped')
 expect(box.querySelector('[data-slot="run-current-step"]')?.textContent).toContain('1m')
 expect(box.querySelector('[data-seat="seat-0"]')?.textContent).toContain('Stopped')
 expect(box.textContent).not.toMatch(/Working|so far|Editing the retry/)
 expect(box.querySelector('[data-slot="seat-state"] [data-slot="chip"]')).toBeNull()
})
it.each(['start','end'] as const)('keeps a stopped duration unknown when its %s is missing as time advances',missing=>{
 vi.useFakeTimers();vi.setSystemTime(Date.UTC(2026,9,4))
 const fixture=runFixture('running')
 const execution={...fixture.execution,state:'stopped' as const,currentEndedAt:missing==='end'?null:Date.now()-10_000}
 const cards=fixture.cards.map(card=>card.id===4&&missing==='start'?{...card,claim:null}:card)
 const timeline=runTimeline({...fixture,execution,cards,signals:[]})
 const summary=overviewModel('running')
 const seat=row('Alpha',{card:{id:4,title:'Answer the review'},state:'working',since:Date.now()-60_000})
 act(()=>root.render(<TeamOverview runRules={[{id:'after-review'},{id:'to-referee'}]} model={{...summary,needsYou:[],seats:[seat],run:{...summary.run!,state:'stopped',round:4}}} timeline={timeline}/>))
 const time=()=>[...box.querySelectorAll('[data-seat="Alpha"] td[data-align="end"]')].at(-1)?.textContent
 expect(time()).toBe('—')
 act(()=>vi.advanceTimersByTime(120_000))
 expect(time()).toBe('—')
})
it('keeps Stop run… out of the Overview body in every Run state',()=>{
 const onStop=vi.fn()
 act(()=>root.render(<TeamOverview runRules={[{id:'after-review'},{id:'to-referee'}]} model={overviewModel('running')} onStop={onStop} />))
 const stop=[...box.querySelectorAll<HTMLButtonElement>('[aria-label="Run"] button')].find(one=>one.textContent==='Stop run…')
 expect(stop).toBeUndefined()
 expect(onStop).not.toHaveBeenCalled()
 act(()=>root.render(<TeamOverview runRules={[{id:'after-review'},{id:'to-referee'}]} model={overviewModel('done')} onStop={onStop} />))
 expect(box.textContent).not.toContain('Stop run…')
})
it('shows precedence order, empty cards and the unit explanation',()=>{
 render([row('Wait',{state:'needs-you'}),row('News',{state:'unread'}),row('Work',{state:'working',cost:{unit:'turns',value:4,estimated:false}}),row('Idle')])
 expect([...box.querySelectorAll('[data-seat]')].map(e=>e.getAttribute('data-seat'))).toEqual(['Wait','News','Work','Idle'])
 expect(box.textContent).toContain('4 turns')
 expect(box.querySelector('[data-slot="seat-cost"][title*="not metered"]')).not.toBeNull()
 expect(box.querySelector('[data-slot="seat-card"]')?.textContent).toBe('—')
})
it('folds three done Seats and keeps an Idle Seat visible',()=>{
 render([row('Idle'),...['A','B','C'].map(name=>row(name,{done:true}))])
 expect(box.textContent).toContain('3 done')
 const disclosure=box.querySelector('button[aria-expanded]') as HTMLButtonElement
 expect(box.querySelectorAll('[data-seat]')).toHaveLength(1)
 act(()=>disclosure.click())
 expect(box.querySelectorAll('[data-seat]')).toHaveLength(4)
 expect(box.querySelectorAll('[data-slot="seat-state"][data-resting]')).toHaveLength(4)
})
it('keeps the done disclosure in the inset section header with its shared action style',()=>{
 render([row('Done',{done:true})])
 const section=box.querySelector('[aria-label="Seats"]')!
 const action=section.querySelector('[data-slot="section-head"] [data-slot="section-action"] button')!
 expect(action?.getAttribute('data-variant')).toBe('outline')
 expect(action?.getAttribute('aria-expanded')).toBe('false')
})
it('renders agent text without executable markup',()=>{
 render([row('<img src=x onerror="alert(1)">')])
 expect(box.querySelector('img')).toBeNull()
})
it('uses the wrapping sentence slot for attention text',()=>{
 const summary='Choose whether the checkout retry should keep the original payment method before this review can continue.'
 act(()=>root.render(<TeamOverview runRules={[{id:'after-review'},{id:'to-referee'}]} model={{run:null,seats:[],needsYou:[{kind:'question',seat:null,card:null,summary,since:1}]}} />))
 const sentence=box.querySelector('[aria-label="Needs you"] [data-slot="list-row-subtitle"]')
 expect(sentence?.textContent).toBe(summary)
 expect(sentence?.hasAttribute('data-wrap-subtitle')).toBe(true)
})
it.each([
 {runReason:'This review is waiting to be posted.',copies:1,statusLine:undefined},
 {runReason:'The Run ended without a next step.',copies:1,statusLine:undefined},
 {runReason:'This review is waiting to be posted.',copies:1,statusLine:()=> <span>Agents are idle</span>},
])('keeps publication reason once alongside $runReason',({runReason,copies,statusLine})=>{
 const publicationReason='This review is waiting to be posted.'
 const findingRun={run:'run',goal:'team',publication:'local',reason:publicationReason,boundPr:{repo:'acme/widgets',pr:7},
  rounds:[{round:3,state:'local',reason:publicationReason,pr:7,cards:[3]}]} as unknown as import('@harnessdesk/protocol').FindingRunView
 act(()=>root.render(<TeamOverview runRules={[{id:'after-review'},{id:'to-referee'}]} runReason={runReason} statusLine={statusLine} model={{seats:[],needsYou:[],run:{run:'run',state:'settled',round:3,role:'reviewer',startedAt:null,reviewRounds:null,total:{money:null,turns:null},findingRun,publicationOn:true,needsYou:true}}}/>))
 expect(box.textContent?.split(publicationReason).length).toBe(copies+1)
 expect(box.textContent).toContain(runReason)
})

it('omits empty Now and Cost, keeps the name flexible, and aligns figures to the end',()=>{
 render([row('Alpha',{round:1})])
 expect([...box.querySelectorAll('th')].map(one=>one.textContent)).toEqual(['Agent','Card','Round','State','Time','Open conversation'])
 expect(box.querySelector('th')?.className).not.toContain('w-36')
 expect([...box.querySelectorAll('th[data-align="end"]')].map(one=>one.textContent)).toEqual(['Round','Time'])
 expect(box.querySelectorAll('td[data-align="end"]')).toHaveLength(2)
})
it('keeps completed time fixed when the clock advances and opens the whole row',()=>{
 const onOpen=vi.fn()
 vi.useFakeTimers();vi.setSystemTime(100_000)
 const model={run:null,needsYou:[],seats:[row('Alpha',{done:true,durationMs:60_000,since:1})]}
 act(()=>root.render(<TeamOverview runRules={[{id:'after-review'},{id:'to-referee'}]} model={model} defaultExpanded onOpen={onOpen}/>))
 const seat=box.querySelector('[data-seat="Alpha"]')!
 expect(seat.textContent).toContain('1m')
 act(()=>vi.advanceTimersByTime(120_000))
 expect(seat.textContent).toContain('1m')
 act(()=>seat.dispatchEvent(new MouseEvent('click',{bubbles:true})))
 expect(onOpen).toHaveBeenCalledWith('Alpha')
 expect(seat.querySelector('button')?.getAttribute('aria-label')).toBe('Open Alpha')
 vi.useRealTimers()
})
it('shows an evidence wait once with a Findings action and no engine id',()=>{
 const summary=overviewModel('idle');const onFindings=vi.fn()
 act(()=>root.render(<TeamOverview runRules={[{id:'after-review'},{id:'to-referee'}]} model={{...summary,run:{...summary.run!,needsYou:true,waitingEvidence:true,waitingFindings:true}}} runReason="Rule to-referee: Waiting for 3 open blocking findings to be confirmed resolved." onFindings={onFindings}/>))
 expect(box.textContent).not.toContain('to-referee')
 expect(box.querySelector('[aria-label="Needs you"]')?.textContent).not.toContain('You or the reviewer')
 const action=[...box.querySelectorAll<HTMLButtonElement>('button')].find(one=>one.textContent==='Open findings')!
 expect(action.title).toBe('You or the reviewer can resolve this wait in Findings.')
 act(()=>action.click());expect(onFindings).toHaveBeenCalledOnce()
 expect(box.querySelector('[aria-label="Run"]')?.textContent).toContain('Needs you')
})
it('does not repeat a waiting approval sentence in the activity cell',()=>{
 const model=overviewModel('needs-you')
 act(()=>root.render(<TeamOverview runRules={[{id:'after-review'},{id:'to-referee'}]} model={model}/>))
 const waiting=box.querySelector('[data-seat="seat-1"]')!
 expect(waiting.querySelector('[data-slot="seat-doing"]')).toBeNull()
 expect(box.querySelector('[aria-label="Needs you"]')?.textContent).toContain('choose whether to keep the original payment method')
})

it('keeps the no-agent sentence inline on the section content edge',()=>{
 render([])
 const empty=box.querySelector('[aria-label="Seats"] [data-slot="empty-state"]')!
 expect(empty?.getAttribute('data-variant')).toBe('inline')
 expect(empty?.className).toContain('text-left')
 expect(empty?.querySelector('h3,svg')).toBeNull()
})

it('does not invent an evidence wait for an ordinary running Run',()=>{
 act(()=>root.render(<TeamOverview runRules={[{id:'after-review'},{id:'to-referee'}]} model={overviewModel('idle')}/>))
 expect(box.textContent).not.toContain('waiting for its evidence')
})
it('puts a publication wait only in its actionable Findings row',()=>{
 const reason='This review is waiting to be posted.'
 const summary=overviewModel('idle')
 const findingRun={run:summary.run!.run,goal:'overview-team',publication:'local',reason,boundPr:{repo:'acme/widgets',pr:7},rounds:[{round:3,state:'local',reason,pr:7,cards:[3]}]} as unknown as import('@harnessdesk/protocol').FindingRunView
 act(()=>root.render(<TeamOverview runRules={[{id:'after-review'},{id:'to-referee'}]} model={{...summary,run:{...summary.run!,needsYou:true,findingRun}}} statusLine={()=> <span>Agents are idle</span>} onFindings={()=>{}}/>))
 expect(box.textContent?.split(reason)).toHaveLength(2)
 expect(box.querySelector('[aria-label="Needs you"]')?.textContent).toContain(reason)
})
it('keeps distinct execution and posting reasons with the Findings action',()=>{
 const reason='This review is waiting to be posted.'
 const runReason='The Run ended without a next step.'
 const summary=overviewModel('done')
 const findingRun={run:summary.run!.run,goal:'overview-team',publication:'local',reason,boundPr:{repo:'acme/widgets',pr:7},rounds:[{round:3,state:'local',reason,pr:7,cards:[3]}]} as unknown as import('@harnessdesk/protocol').FindingRunView
 act(()=>root.render(<TeamOverview runRules={[{id:'after-review'},{id:'to-referee'}]} model={{...summary,run:{...summary.run!,needsYou:true,findingRun}}} runReason={runReason} onFindings={()=>{}}/>))
 for(const sentence of [reason,runReason])expect(box.textContent?.split(sentence)).toHaveLength(2)
 expect(box.querySelector('[aria-label="Needs you"]')?.textContent).toContain(reason)
})
it('preserves the supplied live line and its actions during a findings wait',()=>{
 const statusLine=vi.fn(()=> <span>Waiting for a Seat to finish before releasing its checkout.<button>Open trigger</button></span>)
 act(()=>root.render(<TeamOverview runRules={[{id:'after-review'},{id:'to-referee'}]} model={overviewModel('comparison')} runReason="Rule after-review: Waiting for 3 open blocking findings to be confirmed resolved." statusLine={statusLine} onFindings={()=>{}}/>))
 expect(box.textContent).toContain('Waiting for a Seat to finish before releasing its checkout.')
 expect([...box.querySelectorAll('button')].some(one=>one.textContent==='Open trigger')).toBe(true)
 expect(statusLine).toHaveBeenCalled()
 const findings=[...box.querySelectorAll('button')].find(one=>one.textContent==='Open findings')!
 expect(findings.getAttribute('title')).toBe('You or the reviewer can resolve this wait in Findings.')
 expect(box.textContent).not.toContain('You or the reviewer can resolve this wait in Findings.')
})
it.each(['Waiting for its evidence.','Waiting for a passing check at this revision.','Waiting for CI to go green at this revision.','Waiting for a structured review at this revision.','Waiting for the pull request to reach that state.','Waiting for an observed diff at this revision.','Waiting for card #7: findings-check has not passed.'])('keeps the evidence wait %s neutral with its reason in Run',reason=>{
 const summary=overviewModel('idle');const onRun=vi.fn();const onFindings=vi.fn()
 act(()=>root.render(<TeamOverview runRules={[{id:'after-review'},{id:'to-referee'}]} model={{...summary,run:{...summary.run!,needsYou:false,waitingEvidence:true}}} runReason={`Rule after-review: ${reason}`} onRun={onRun} onFindings={onFindings}/>))
 expect(box.querySelector('[aria-label="Needs you"]')).toBeNull()
 const strip=box.querySelector('[aria-label="Run"]')!
 expect(strip.textContent).toContain(reason)
 expect([...strip.querySelectorAll('[data-slot="chip"]')].map(one=>[one.textContent,one.getAttribute('data-tone')])).toContainEqual(['Waiting','neutral'])
 expect(box.textContent?.split(reason)).toHaveLength(2)
 expect(box.textContent).not.toContain('Open findings')
})
it('does not infer a live evidence wait from an ended Run’s older rule reason',()=>{
 const summary=overviewModel('done')
 act(()=>root.render(<TeamOverview runRules={[{id:'after-review'},{id:'to-referee'}]} model={summary} runReason="Rule after-review: Waiting for its evidence." onFindings={()=>{}}/>))
 expect(box.querySelector('[aria-label="Needs you"]')).toBeNull()
})

it('keeps a blocked Seat’s reason in Now when nobody is working',()=>{
 render([row('Alpha',{state:'needs-you',reason:'Choose a target',card:{id:1,title:'Build the change'}})])
 expect([...box.querySelectorAll('th')].map(one=>one.textContent)).toContain('Now')
 expect(box.querySelector('[data-seat="Alpha"] [data-slot="seat-doing"]')?.textContent).toBe('Choose a target')
})

it('keeps neutral Waiting beside a supplied live line and delegates its reason once',()=>{
 const summary=overviewModel('idle')
 const statusLine=vi.fn((_now:number,includeReason?:boolean)=><span>Agents are idle{includeReason && ' · Waiting for CI to go green at this revision.'}</span>)
 act(()=>root.render(<TeamOverview runRules={[{id:'after-review'},{id:'to-referee'}]} model={{...summary,run:{...summary.run!,waitingEvidence:true}}} runReason="Rule after-review: Waiting for CI to go green at this revision." statusLine={statusLine}/>))
 expect(box.querySelector('[aria-label="Run"] [data-slot="chip"]')?.textContent).toBe('Waiting')
 expect(box.textContent?.split('Waiting for CI to go green at this revision.')).toHaveLength(2)
 expect(statusLine).toHaveBeenLastCalledWith(expect.any(Number),true)
})

it('explains unavailable Run usage',()=>{
 const summary=overviewModel('idle')
 act(()=>root.render(<TeamOverview runRules={[{id:'after-review'},{id:'to-referee'}]} model={{...summary,run:{...summary.run!,total:{money:null,turns:null}}}}/>))
 expect(box.querySelector('[aria-label="Run"] [title="Recorded usage is unavailable"]')).not.toBeNull()
})

it('keeps the ready Team Wrap action outlined',()=>{
 act(()=>root.render(<TeamOverview model={{run:null,needsYou:[],seats:[]}} onWrap={()=>{}} />))
 expect(box.querySelector('[data-slot="list-row-trail"] button')?.getAttribute('data-variant')).toBe('outline')
})

it('wraps the Agent work sentence in compact rows while names still truncate',()=>{
 vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockReturnValue({width:320} as DOMRect)
 render([row('Alpha',{state:'working',doing:'Edited the checkout error message and checked the retry budget before sending the review.'})])
 const work=box.querySelector('[data-slot="seat-doing"]')!
 expect(work.classList.contains('truncate')).toBe(false)
 expect(work.closest('[data-slot="list-row-subtitle"]')?.hasAttribute('data-wrap-subtitle')).toBe(true)
 expect(box.querySelector('[data-role="subject"]')?.classList.contains('truncate')).toBe(true)
})

it.each(['packages/checkout/very-long-retry-budget-handler.ts', 'packages/checkout with spaces/very long handler.ts'])('keeps an edited path %s on one line in compact Agent rows',pathName=>{
 vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockReturnValue({width:320} as DOMRect)
 const path=`Edited ${pathName}`
 render([row('Alpha',{state:'working',doing:path})])
 const work=box.querySelector('[data-slot="seat-doing"]')!
 expect(work.classList.contains('truncate')).toBe(true)
 expect(work.querySelector('[data-slot="middle-truncate"] .sr-only')?.textContent).toBe(path)
})

it('wraps a compact Agent role line as well as its work sentence',()=>{
 vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockReturnValue({width:320} as DOMRect)
 render([row('Beta',{role:'Reviewer'})])
 const subtitle=box.querySelector('[data-slot="list-row-subtitle"]')!
 expect(subtitle.textContent).toBe('Reviewer')
 expect(subtitle.hasAttribute('data-wrap-subtitle')).toBe(true)
})

it('puts compact Agent facts on the name line so its second line has room to read',()=>{
 vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockReturnValue({width:320} as DOMRect)
 render([row('Alpha',{state:'working',doing:'Edited the retry message.'})])
 expect(box.querySelector('[data-slot="list-row-heading-facts"]')?.textContent).toContain('Working')
 expect(box.querySelector('[data-slot="list-row-trail"]')?.textContent??'').not.toContain('Working')
})

it('calls the frozen Flow budget Rounds, including its agent and person steps', () => {
 const model = overviewModel('done')
 act(() => root.render(<TeamOverview model={{ ...model, run: { ...model.run!, reviewRounds: { used: 4, of: 4 } } }} />))
 expect(box.textContent).toContain('Completed rounds 4 of 4')
 expect(box.textContent).not.toContain('Reviews 4 of 4')
})

it('chooses Agents layout from the allocation inside the reading inset at the unchanged 800 boundary', () => {
 let resize!:ResizeObserverCallback, measured:Element|null=null
 vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function(this:HTMLElement) {
  return {width:this.matches('[aria-label="Seats"]')?752:800} as DOMRect
 })
 const observer={observe:(_target:Element)=>{},unobserve:()=>{},disconnect:()=>{}}
 vi.stubGlobal('ResizeObserver',class {
  constructor(private callback:ResizeObserverCallback){}
  observe=(target:Element)=>{if(target.matches('[aria-label="Seats"]')) { measured=target; resize=this.callback }}
  unobserve=observer.unobserve
  disconnect=observer.disconnect
 })
 try {
  const onOpen=vi.fn()
  const seats=[row('Alpha',{card:{id:1,title:'Fix signup'},state:'working',doing:'Reading the retry',cost:{value:2,unit:'turns',estimated:false}}),row('Beta',{card:{id:2,title:'Review signup'},state:'working',doing:'Reviewing the retry'})]
  act(()=>root.render(<TeamOverview model={{run:null,needsYou:[],seats}} onOpen={onOpen}/>))
  expect(box.querySelector('[data-slot="team-overview"]')?.getAttribute('data-layout')).toBe('narrow')
  expect(box.querySelector('[data-slot="table"]')).toBeNull()
  expect(measured).toBe(box.querySelector('[aria-label="Seats"]'))
  act(()=>box.querySelector<HTMLButtonElement>('[aria-label="Open Alpha"]')!.click())
  expect(onOpen).toHaveBeenCalledWith('Alpha')
  act(()=>resize([{target:measured!,contentRect:{width:800}} as ResizeObserverEntry],observer as unknown as ResizeObserver))
  expect(box.querySelector('[data-slot="team-overview"]')?.getAttribute('data-layout')).toBe('table')
  expect([...box.querySelectorAll('th')].map(one=>one.textContent)).toEqual(['Agent','Card','Round','State','Now','Time','Cost','Open conversation'])
  expect(box.querySelector('[data-seat="Alpha"]')?.textContent).toContain('#1 · Fix signup')
  expect(box.querySelector('[data-seat="Beta"]')?.textContent).toContain('#2 · Review signup')
  act(()=>box.querySelector<HTMLButtonElement>('[aria-label="Open Beta"]')!.click())
  expect(onOpen).toHaveBeenCalledWith('Beta')
 } finally {vi.unstubAllGlobals()}
})

it('owns its centred wide Page and a single gutter', () => {
 render([])
 const page=box.querySelector('[data-slot="team-overview"] > [data-slot="page"]')
 expect(page).not.toBeNull()
 expect(page?.getAttribute('data-width')).toBe('wide')
 expect(page?.querySelector('[data-inset="reading"]')).toBeNull()
})

it('summarises comparison attempts and the recorded referee pick without counting routing rounds', async () => {
 const { teamWordsFixture } = await import('../preview/team-words-fixture')
 const { input, model } = teamWordsFixture()
 act(() => root.render(<TeamOverview model={model} timeline={runTimeline(input)} />))
 expect(box.textContent).toContain('2 attempts · Referee picked')
 expect(box.textContent).not.toMatch(/Completed rounds|Round 4/)
 const noPick = { ...input, evidence: { ...input.evidence!, cards: input.evidence!.cards.filter(card => card.card < 5) } }
 act(() => root.render(<TeamOverview model={model} timeline={runTimeline(noPick)} />))
 expect(box.textContent).toContain('2 attempts')
 expect(box.textContent).not.toContain('Referee picked')
})


it('unchecked cards have a quiet count and Board action without adding attention rows', async () => {
 const board=vi.fn()
 const props={uncheckedDone:141,onBoard:board}
 act(()=>root.render(<TeamOverview model={{run:null,needsYou:[],seats:[]}} {...props} />))
 expect(box.textContent).toContain('141 cards finished without a check')
 const link=[...box.querySelectorAll('button')].find(one=>one.textContent==='Open Board')!
 expect(link).toBeTruthy()
 act(()=>link.click())
 expect(board).toHaveBeenCalledOnce()
 expect(box.querySelector('[aria-label="Needs you"]')).toBeNull()
})

it('Overview counts the exact attention rows it renders, including Run and Board waits', async () => {
 const {overviewAttention}=await import('../lib/overview-attention')
 const model=overviewModel('needs-you')
 const attention=overviewAttention(model,{needsYou:true})
 act(()=>root.render(<TeamOverview model={model} attention={attention} onBoard={()=>{}} onRun={()=>{}} onFindings={()=>{}} />))
 expect(box.querySelectorAll('[aria-label="Needs you"] [data-slot="list-row"]')).toHaveLength(attention.length)
 expect(attention.length).toBeGreaterThan(0)
})


it('keeps unchecked news and both actions in one row after Needs you', () => {
 const model=overviewModel('needs-you')
 act(()=>root.render(<TeamOverview model={model} uncheckedDone={1} onBoard={()=>{}} onWrap={()=>{}} />))
 const needs=box.querySelector('[aria-label="Needs you"]')!
 const summary=box.querySelector('[data-unchecked-done]')!
 expect(needs.compareDocumentPosition(summary) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
 expect(summary.textContent).toBe('1 card finished without a checkOpen BoardWrap')
 const trail=summary.querySelector('[data-slot="list-row-trail"]')!
 expect([...trail.querySelectorAll('button')].map(one=>one.textContent)).toEqual(['Open Board','Wrap'])
 expect(box.querySelector('[data-slot="overview-header"]')).toBeNull()
})


it('says a commit is not reviewed yet where Wrap would stand, and one press asks for the review', async () => {
 const model=overviewModel('running'), wrap=vi.fn(), card=vi.fn(), ask=vi.fn(async()=>{}), tell=vi.fn(async()=>{})
 const show=(state:'waiting'|'reading'|'sent-back'|'unheard')=>act(()=>root.render(<TeamOverview model={model} uncheckedDone={1} onBoard={()=>{}} onBoardCard={card} onWrap={wrap} review={{state,card:4,by:state==='unheard'?'Implementer':'Code reviewer'}} onAskReview={ask} onTellFix={tell} />))
 const row=()=>box.querySelector('[data-review]')!
 const buttons=()=>[...row().querySelectorAll('button')].map(one=>one.textContent)
 show('waiting')
 expect(row().textContent).toContain('Not reviewed yet')
 expect(box.textContent).not.toContain('finished without a check')
 expect(buttons()).toEqual(['Open task','Ask for the review'])
 await act(async()=>row().querySelectorAll('button')[1]!.click())
 expect(ask).toHaveBeenCalledOnce()
 act(()=>row().querySelectorAll('button')[0]!.click())
 expect(card).toHaveBeenCalledWith(4)
 show('reading')
 expect(row().textContent).toContain('Code reviewer has the review')
 expect(buttons()).toEqual(['Open task'])
 show('unheard')
 expect(row().textContent).toContain('Implementer hasn’t heard of the review yet')
 expect(buttons()).toEqual(['Open task','Tell Implementer'])
 await act(async()=>row().querySelectorAll('button')[1]!.click())
 expect(tell).toHaveBeenCalledExactlyOnceWith(4)
 expect(ask).toHaveBeenCalledOnce()
 // Its reviews are over: the person decides, and may wrap.
 show('sent-back')
 expect(row().textContent).toContain('Code reviewer still asks for changes')
 expect(buttons()).toEqual(['Open task','Wrap'])
})

it('says on the row why the review could not be asked for', async () => {
 const ask=vi.fn(async()=>{throw new Error('There is nothing waiting for a review on this Team.')})
 act(()=>root.render(<TeamOverview model={overviewModel('running')} review={{state:'waiting',card:4,by:'Code reviewer'}} onAskReview={ask} />))
 await act(async()=>box.querySelector<HTMLButtonElement>('[data-review] button')!.click())
 expect(box.querySelector('[data-review]')!.textContent).toContain('There is nothing waiting for a review on this Team.')
})

it('lets the completed unified Run own the only Wrap while retaining unchecked card news', () => {
 const fixture=runFixture('complete'), timeline=runTimeline(fixture), wrap=vi.fn(), board=vi.fn()
 act(()=>root.render(<RunView unified number={1} stepsInput={fixture} execution={fixture.execution} model={timeline} selectedRow={null} onSelect={vi.fn()} onWrap={wrap}
   introduction={<TeamOverview compact timeline={timeline} model={{run:null,needsYou:[],seats:[]}} onWrap={wrap} uncheckedDone={1} onBoard={board} />} />))
 const wraps=[...box.querySelectorAll<HTMLButtonElement>('button')].filter(one=>one.textContent==='Wrap')
 expect(wraps).toHaveLength(1)
 expect(box.querySelector('[data-unchecked-done]')?.textContent).toBe('1 card finished without a checkOpen Board')
 act(()=>wraps[0]!.click())
 expect(wrap).toHaveBeenCalledOnce()
})

// 12-12 tester finding: a Team whose only wait was a claim nobody worked on said only "Review the Board".
it('a claim nobody is working on gets its own Pending row that says why and opens its card', async () => {
 const {overviewAttention}=await import('../lib/overview-attention')
 const model={run:null,needsYou:[],seats:[]}
 const attention=overviewAttention(model,{needsYou:true,stranded:[{card:1,title:'Tally the lines',since:1,cause:'signed-out',agent:'Example Agent'}]})
 const onBoardCard=vi.fn(), onBoard=vi.fn()
 act(()=>root.render(<TeamOverview model={model} attention={attention} onBoard={onBoard} onBoardCard={onBoardCard} />))
 const needs=box.querySelector('[aria-label="Needs you"]')!
 expect(needs.textContent).not.toContain('Review the Board')
 expect(needs.textContent).toContain('#1 Tally the lines')
 expect(needs.textContent).toContain('Example Agent is signed out on this Mac, so nobody is working on it. Take it back to give it to another agent.')
 const open=[...needs.querySelectorAll('button')].find(one=>one.textContent==='Open task')!
 act(()=>open.click())
 expect(onBoardCard).toHaveBeenCalledWith(1)
 expect(onBoard).not.toHaveBeenCalled()
})

it.each([true, false])('the decision line says that its review read an older version, compact=%s', compact => {
 const item = { kind: 'card' as const, seat: null, card: 6, summary: 'Merge into main', since: 1 }
 const show = (olderReview?: { approved: string; at: string }) => act(() => root.render(<TeamOverview compact={compact} pendingInChat
  model={{ run: null, needsYou: [{ ...item, ...(olderReview ? { olderReview } : {}) }], seats: [] }} />))
 show()
 expect(box.textContent).toContain('A decision is waiting')
 expect(box.textContent).not.toContain('Older version reviewed')
 show({ approved: 'a'.repeat(40), at: 'b'.repeat(40) })
 const said = [...box.querySelectorAll('[data-slot="chip"]')].find(one => one.textContent === 'Older version reviewed')!
 expect(said.getAttribute('data-tone')).toBe('warning')
})

it('counts a working Seat’s clock without the time it had no connection', () => {
  const now = Date.UTC(2026, 11, 30, 12)
  vi.useFakeTimers()
  vi.setSystemTime(now)
  render([row('Gamma', { state: 'working', since: now - 60_000, ran: { on: [], workedMs: 0, runningSince: now - 6 * 60_000 }, connectionGaps: [{ wentAt: now - 5 * 60_000, backAt: now - 60_000 }] })])
  expect(box.querySelector('[data-seat="Gamma"]')!.textContent).toContain('2m')
  expect(box.querySelector('[data-seat="Gamma"]')!.textContent).not.toContain('6m')
})

it('says whose review approved the finished cards, and that one has moved on since', () => {
  const model = overviewModel('running')
  act(() => root.render(<TeamOverview model={model} reviewed={{ approved: 2, by: ['Code reviewer'], since: 0 }} onBoard={() => {}} onWrap={() => {}} />))
  expect(box.textContent).toContain('2 cards approved by Code reviewer')
  expect(box.textContent).not.toContain('without a check')
  expect([...box.querySelectorAll('button')].map((one) => one.textContent)).not.toContain('Open Board')
  act(() => root.render(<TeamOverview model={model} reviewed={{ approved: 1, by: ['Code reviewer'], since: 1 }} uncheckedDone={1} onBoard={() => {}} />))
  expect(box.textContent).toContain('1 card not fully reviewed · 1 card finished without a check')
})

it('says work sent back with nobody on it, once', () => {
  const model = overviewModel('running')
  const show = (sentBack: number, review?: { state: 'sent-back'; card: number; by: string }, since = 0) =>
    act(() => root.render(<TeamOverview model={model} reviewed={{ approved: 0, by: [], since, sentBack }} review={review} onBoard={() => {}} onWrap={() => {}} />))
  show(1)
  expect(box.textContent).toContain('1 card sent back, nobody on it')
  expect(box.textContent).not.toContain('not fully reviewed')
  show(2)
  expect(box.textContent).toContain('2 cards sent back, nobody on them')
  // The standing line already says it, by name; what it does not say is kept.
  show(1, { state: 'sent-back', card: 2, by: 'Code reviewer' }, 1)
  expect(box.textContent).toContain('Code reviewer still asks for changes · 1 card not fully reviewed')
  expect(box.textContent).not.toContain('sent back')
})
