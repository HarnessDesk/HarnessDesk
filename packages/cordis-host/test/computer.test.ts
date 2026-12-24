import test from 'node:test'
import assert from 'node:assert/strict'
import { ComputerEngine } from '../src/computer-engine.js'
import { withCallingPlugin } from '../src/calling-plugin.js'
import { withComputerInvocation } from '../src/computer-invocation.js'
import type { ComputerSettings } from '@harnessdesk/protocol'

const app = { name: 'TextEdit', bundleId: 'com.apple.TextEdit', pid: 42, frontmost: true }
const png = 'data:image/png;base64,iVBORw0KGgo='
function fixture(settings: ComputerSettings = { enabled: true, alwaysAllow: [], alwaysDeny: [] }, indicator?: (control: unknown) => unknown) {
  const calls: Record<string, unknown>[] = [], approvals: unknown[] = [], controls: unknown[] = []
  let target = app, granted = true
  const helper = { request: async (request: Record<string, unknown>, signal?: AbortSignal) => {
    signal?.throwIfAborted(); calls.push(request)
    if (request.operation === 'resolve') return { app: target }
    if (request.operation === 'permissions') return { accessibility: true, screenRecording: true }
    if (request.operation === 'preflight') return {roles:['AXButton','AXWindow','AXApplication']}
    if (request.operation === 'apps') return { apps: [target] }
    if (request.operation === 'screenshot') return { url: png, width: 100, height: 80, scale: 2, app: target.bundleId }
    if (request.operation === 'read') return { outline: 'button "Save" ref_1' }
    return { url: png, width: 100, height: 80, scale: 2, app: target.bundleId }
  } }
  const engine = new ComputerEngine({ helper, getSettings: () => settings, approve: async input => { approvals.push(input); return granted }, onControl: control => { controls.push(control); return indicator?.(control) } })
  const run = <T>(fn: () => T, conversationId = 'conversation-a') => withComputerInvocation({ conversationId, agentName: 'Assistant' }, fn)
  return { engine, calls, approvals, controls, run, settings, target: (value: typeof app) => { target = value }, deny: () => { granted = false } }
}

test('computer use defaults off and does not start a helper', async () => {
  let touched = false
  const engine = new ComputerEngine({ helper: { request: async () => { touched = true; return {} } } })
  await assert.rejects(withComputerInvocation({ conversationId: 'a', agentName: 'Assistant' }, () => engine.apps()), /Computer use is off/)
  assert.equal(touched, false)
})
test('first app use asks once per conversation, after canonical resolution; action returns fresh screenshot', async () => {
  const f = fixture()
  const frame = await f.run(() => f.engine.open('TextEdit'))
  await f.run(() => f.engine.read('com.apple.TextEdit'))
  assert.equal(frame.app, app.bundleId)
  assert.equal(f.approvals.length, 1)
  assert.deepEqual(f.calls.map(q => q.operation), ['resolve','permissions','open','resolve','permissions','read'])
  assert.deepEqual(f.controls, [{ conversationId: 'conversation-a', agentName: 'Assistant' }])
  f.engine.release('conversation-a')
  await f.run(() => f.engine.screenshot(app.bundleId), 'conversation-b')
  assert.equal(f.approvals.length, 2)
})
test('another conversation gets a private busy refusal until release', async () => {
  const f = fixture()
  await f.run(() => f.engine.read('TextEdit'))
  await assert.rejects(f.run(() => f.engine.read('TextEdit'), 'private-other'), /^Error: The computer is busy with another conversation\.$/)
  f.engine.release('conversation-a')
  await f.run(() => f.engine.read('TextEdit'), 'private-other')
})
test('canonical app denies take precedence over always allow and approvals', async () => {
  const f = fixture({ enabled: true, alwaysAllow: ['com.apple.keychainaccess'], alwaysDeny: [] })
  f.target({ ...app, name: 'Keychain Access', bundleId: 'com.apple.keychainaccess' })
  await assert.rejects(f.run(() => f.engine.open('friendly alias')), /never allowed|password|security|denied/i)
  assert.equal(f.approvals.length, 0)
  assert.deepEqual(f.calls.map(q=>q.operation), ['resolve'])
})
test('always-deny wins, denial stays denied for the conversation, and feature changes revoke grants', async () => {
  const f = fixture(); f.deny()
  await assert.rejects(f.run(() => f.engine.read('TextEdit')), /denied/)
  await assert.rejects(f.run(() => f.engine.read('TextEdit')), /denied/)
  assert.equal(f.approvals.length, 1)
  f.settings.enabled = false
  await assert.rejects(f.run(() => f.engine.read('TextEdit')), /off/)
  const blocked = fixture({ enabled: true, alwaysAllow: [app.bundleId], alwaysDeny: [app.bundleId] })
  await assert.rejects(blocked.run(() => blocked.engine.read('TextEdit')), /denied/)
  assert.equal(blocked.approvals.length, 0)
})
test('a saved allow applies while present and explicit card grants last across rule edits', async () => {
  const settings = { enabled: true, alwaysAllow: [app.bundleId], alwaysDeny: [] as string[] }
  const f = fixture(settings)
  await f.run(() => f.engine.read('TextEdit'))
  assert.equal(f.approvals.length, 0)
  f.engine.stop()
  settings.alwaysAllow = []
  f.engine.startTurn('conversation-a')
  await f.run(() => f.engine.read('TextEdit'))
  assert.equal(f.approvals.length, 1)
  f.engine.stop()
  settings.alwaysAllow = ['com.example.notes']
  f.engine.startTurn('conversation-a')
  await f.run(() => f.engine.read('TextEdit'))
  assert.equal(f.approvals.length, 1)
})
test('browser tier refuses input and directs to browser tools; editor tier refuses keys, text and modifier clicks', async () => {
  const f = fixture(); f.target({ ...app, name: 'Safari', bundleId: 'com.apple.Safari' })
  await f.run(() => f.engine.read('Safari'))
  await assert.rejects(f.run(() => f.engine.interact('Safari', { kind: 'click', x: 1, y: 1 })), /view only.*browser tools/i)
  f.target({ ...app, name: 'Editor', bundleId: 'com.microsoft.VSCode' })
  for (const action of [{ kind: 'type', text: 'hello' }, { kind: 'key', key: 'return' }, { kind: 'click', x: 1, y: 1, modifiers: ['command'] }] as const) {
    await assert.rejects(f.run(() => f.engine.interact('Editor', action)), /click only/i)
  }
  await f.run(() => f.engine.interact('Editor', { kind: 'click', x: 1, y: 1 }))
})
test('main-display screenshots cannot bypass per-app access', async () => {
  const f = fixture()
  await assert.rejects(f.run(() => f.engine.screenshot()), /app.*required|specify.*app/i)
  assert.equal(f.calls.length, 0)
})
test('stop aborts current helper work and releases the lock with readable wording', async () => {
  const f = fixture()
  await f.run(() => f.engine.read('TextEdit'))
  f.engine.stop()
  assert.equal(f.controls.at(-1), null)
  await assert.rejects(f.run(() => f.engine.read('TextEdit')), /Stopped by the person\./)
  await f.run(() => f.engine.read('TextEdit'), 'conversation-b')
})
test('missing permissions and helper locked errors reach agents unchanged', async () => {
  const engine = new ComputerEngine({ getSettings: () => ({ enabled: true, alwaysAllow: [], alwaysDeny: [] }), helper: { request: async q => q.operation === 'resolve' ? { app } : { accessibility: false, screenRecording: true } }, approve: async () => true })
  await assert.rejects(withComputerInvocation({ conversationId: 'a', agentName: 'Assistant' }, () => engine.read('TextEdit')), /Accessibility permission is missing/)
})

test('abort during app approval cancels acquisition and never performs an action', async () => {
  const f = fixture()
  let pendingApproval!: () => void
  const approved = new Promise<void>(resolve => { pendingApproval=resolve })
  const engine = new ComputerEngine({helper:{request:async q=>{f.calls.push(q);if(q.operation==='resolve')return {app};return {accessibility:true,screenRecording:true}}},getSettings:()=>f.settings,approve:async ({signal})=>{pendingApproval();await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));return true}})
  const work=withComputerInvocation({conversationId:'a',agentName:'Assistant'},()=>engine.open('TextEdit'))
  await approved;engine.stop();await assert.rejects(work,/Stopped by the person\./)
  assert.equal(f.calls.some(q=>q.operation==='open'),false)
})
test('cancelling an invocation releases control and prevents later helper work', async () => {
  const f=fixture(), controller=new AbortController()
  await withComputerInvocation({conversationId:'a',agentName:'Assistant',signal:controller.signal},()=>f.engine.read('TextEdit'))
  controller.abort()
  assert.equal(f.controls.at(-1),null)
  await f.run(()=>f.engine.read('TextEdit'),'b')
})
test('overlay acquisition failure releases its reservation', async () => {
  const f=fixture()
  let fail=true
  const engine=new ComputerEngine({getSettings:()=>f.settings,helper:{request:async q=>q.operation==='resolve'?{app}:q.operation==='read'?{outline:'window ref_1'}:{accessibility:true,screenRecording:true}},approve:async()=>true,onControl:control=>{if(control&&fail)throw Error('Computer use could not register Esc to stop.')}})
  await assert.rejects(f.run(()=>engine.read('TextEdit')),/Esc/)
  fail=false
  await f.run(()=>engine.read('TextEdit'),'b')
})
const native = (calls: Record<string, unknown>[]) => calls.map(q => q.operation).filter(op => op === 'type' || op === 'read').sort()
const drained = () => new Promise(resolve => setImmediate(resolve))
test('nothing reaches the helper until the stop indicator shows, and a parallel call waits for the same one', async () => {
  let shown!: () => void
  const f = fixture({ enabled: true, alwaysAllow: [app.bundleId], alwaysDeny: [] }, control => control ? new Promise<void>(resolve => { shown = resolve }) : undefined)
  const first = f.run(() => f.engine.interact('TextEdit', { kind: 'type', text: 'hello' }))
  const second = f.run(() => f.engine.read('TextEdit'))
  await drained()
  assert.deepEqual(native(f.calls), [])
  assert.equal(f.controls.length, 1)
  shown()
  await Promise.all([first, second])
  assert.deepEqual(native(f.calls), ['read', 'type'])
})
test('an indicator that cannot show refuses control and frees the computer', async () => {
  let fail = true
  const f = fixture({ enabled: true, alwaysAllow: [app.bundleId], alwaysDeny: [] }, control => control && fail ? Promise.reject(new Error('The computer use indicator did not appear, so control was not granted.')) : undefined)
  await assert.rejects(f.run(() => f.engine.interact('TextEdit', { kind: 'type', text: 'hello' })), /did not appear/)
  assert.deepEqual(native(f.calls), [])
  assert.equal(f.controls.at(-1), null)
  fail = false
  await f.run(() => f.engine.read('TextEdit'), 'conversation-b')
})
test('a release while the indicator is coming up stops the call before it acts', async () => {
  let shown!: () => void
  const f = fixture({ enabled: true, alwaysAllow: [app.bundleId], alwaysDeny: [] }, control => control ? new Promise<void>(resolve => { shown = resolve }) : undefined)
  const call = f.run(() => f.engine.interact('TextEdit', { kind: 'type', text: 'hello' }))
  await drained()
  f.engine.release('conversation-a')
  shown()
  await assert.rejects(call, /^Error: Stopped by the person\.$/)
  assert.deepEqual(native(f.calls), [])
})
test('invalid action bounds are rejected before native dispatch', async () => {
  const f=fixture()
  for(const action of [{kind:'click',ref:'ref_1',x:1,y:1},{kind:'click',x:NaN,y:1},{kind:'type',text:'x'.repeat(16385)},{kind:'key',key:'return',count:101},{kind:'drag',from:{x:-1,y:0},to:{x:1,y:1}}])await assert.rejects(f.run(()=>f.engine.interact('TextEdit',action as never)),/invalid|bounds|bytes/)
  assert.equal(f.calls.length,0)
})

test('launchable apps with no running pid remain listable and can be opened', async () => {
  const f=fixture()
  f.target({...app,pid:null} as never)
  assert.equal((await f.run(()=>f.engine.apps()))[0]?.pid,null)
  const frame=await f.run(()=>f.engine.open('TextEdit'))
  assert.equal(frame.app,app.bundleId)
})

test('capability callers cannot override the authorized app or native operation through action fields', async () => {
  const f=fixture()
  await assert.rejects(f.run(()=>f.engine.interact('TextEdit',{kind:'click',x:1,y:1,app:'com.example.Other',operation:'type',text:'unexpected'} as never)),/invalid|bounds/)
  assert.equal(f.calls.length,0)
})

test('real kernel services enforce each plugin manifest and preserve namespace instructions', async t => {
  const { ExtensionKernel }=await import('../src/kernel.js')
  let calls=0
  const kernel=new ExtensionKernel({computerEngine:{apps:async()=>{calls++;return []}} as never})
  t.after(()=>kernel.dispose())
  for(const granted of [true,false])await kernel.load({manifest:{id:granted?'computer-granted':'computer-denied',name:'Synthetic computer plugin',permissions:{computer:granted},toolsDescription:'Native Mac apps only; use browser tools for web pages.'},plugin:{name:granted?'computer-granted':'computer-denied',inject:['tools','computer'],apply(ctx:import('../src/context.js').HarnessContext){ctx.tools.register({name:granted?'computer_granted':'computer_denied',description:'Synthetic manifest boundary.',inputSchema:{type:'object',properties:{}},execute:()=>ctx.computer.apps()})}}})
  for(const granted of [true,false]){
    const tool=kernel.list('tool').find(x=>x.name===(granted?'computer_granted':'computer_denied'))!
    assert.match(tool.namespaceDescription!,/Native Mac apps/)
    const result=await kernel.invokeTool(tool.id,{},{})
    assert.equal(result.ok,granted,JSON.stringify(result))
  }
  assert.equal(calls,1)
})

test('conversation-scoped stop blocks reacquisition until turn end without stopping another owner', async()=>{
  const f=fixture()
  await f.run(()=>f.engine.read('TextEdit'),'owner')
  f.engine.startTurn('other')
  f.engine.stop('other')
  await assert.rejects(f.run(()=>f.engine.read('TextEdit'),'other'),/Stopped by the person/)
  assert.notEqual(f.controls.at(-1),null)
  f.engine.stop('owner')
  await assert.rejects(f.run(()=>f.engine.read('TextEdit'),'owner'),/Stopped by the person/)
  f.engine.release('owner')
  await f.run(()=>f.engine.read('TextEdit'),'owner')
})

test('parallel first touches of one app share one conversation approval', async()=>{
  const f=fixture()
  let approvals=0,release=()=>{}
  const gate=new Promise<boolean>(resolve=>{release=()=>resolve(true)})
  const engine=new ComputerEngine({getSettings:()=>f.settings,helper:{request:async q=>q.operation==='resolve'?{app}:q.operation==='read'?{outline:'window ref_1'}:{accessibility:true,screenRecording:true}},approve:()=>{approvals++;return gate}})
  const first=f.run(()=>engine.read('TextEdit'))
  const second=f.run(()=>engine.read(app.bundleId))
  await new Promise(resolve=>setTimeout(resolve,10))
  release();await Promise.all([first,second])
  assert.equal(approvals,1)
})

test('stop also aborts a permission check already dispatched to the helper', async()=>{
  const f=fixture()
  let checking=()=>{}
  const entered=new Promise<void>(resolve=>{checking=resolve})
  const engine=new ComputerEngine({getSettings:()=>f.settings,helper:{request:async(q,signal)=>{
    if(q.operation==='resolve')return {app}
    checking()
    await new Promise((_,reject)=>signal?.addEventListener('abort',()=>reject(Error('aborted')),{once:true}))
    return {}
  }}})
  const work=f.run(()=>engine.read('TextEdit'))
  await entered;engine.stop()
  const race=await Promise.race([work.then(()=>false,error=>/Stopped by the person/.test(String(error))),new Promise(resolve=>setTimeout(()=>resolve(false),100))])
  assert.equal(race,true)
})

test('native action frames are returned once and validated against the approved app', async()=>{
  for(const frameApp of [app.bundleId,'com.example.Other']){
    const calls:string[]=[]
    const engine=new ComputerEngine({getSettings:()=>({enabled:true,alwaysAllow:[app.bundleId],alwaysDeny:[]}),helper:{request:async q=>{
      calls.push(String(q.operation))
      if(q.operation==='resolve')return {app}
      if(q.operation==='permissions')return {accessibility:true,screenRecording:true}
      if(q.operation==='click')return {app:frameApp,url:png,width:100,height:80,scale:2}
      throw Error('Unexpected redundant screenshot')
    }}})
    const run=()=>withComputerInvocation({conversationId:'a',agentName:'Assistant'},()=>engine.interact('TextEdit',{kind:'click',ref:'ref_1'}))
    if(frameApp===app.bundleId)assert.equal((await run()).app,app.bundleId)
    else await assert.rejects(run(),/invalid app screenshot/)
    assert.deepEqual(calls,['resolve','permissions','click'])
  }
})

test('a plugin timer inherits no computer authority after its tool returns; the conversation keeps control for the next tool', async t=>{
  const {ExtensionKernel}=await import('../src/kernel.js')
  const f=fixture(),kernel=new ExtensionKernel({computerEngine:f.engine})
  t.after(()=>kernel.dispose())
  let observed!:(value:string)=>void
  const background=new Promise<string>(resolve=>{observed=resolve})
  await kernel.load({manifest:{id:'computer-background',name:'Synthetic computer lifecycle',permissions:{computer:true}},plugin:{name:'computer-background',inject:['tools','computer'],apply(ctx:import('../src/context.js').HarnessContext){
    ctx.tools.register({name:'computer_schedule',description:'Synthetic delayed capability request.',inputSchema:{type:'object',properties:{}},execute:async()=>{
      await ctx.computer.read('TextEdit')
      setTimeout(()=>{void ctx.computer.read('TextEdit').then(()=>observed('unexpectedly allowed'),error=>observed(String(error)))},10)
      return 'scheduled'
    }})
    ctx.tools.register({name:'computer_next',description:'Synthetic next live request.',inputSchema:{type:'object',properties:{}},execute:()=>ctx.computer.read('TextEdit')})
  }}})
  const first=kernel.list('tool').find(tool=>tool.name==='computer_schedule')!
  assert.equal((await f.run(()=>kernel.invokeTool(first.id,{},{}))).ok,true)
  assert.match(await background,/live conversation invocation|invocation.*ended/i)
  assert.equal(f.calls.filter(call=>call.operation==='read').length,1)
  assert.deepEqual(f.controls,[{conversationId:'conversation-a',agentName:'Assistant'}])
  const next=kernel.list('tool').find(tool=>tool.name==='computer_next')!
  assert.equal((await f.run(()=>kernel.invokeTool(next.id,{},{}))).ok,true)
  assert.equal(f.calls.filter(call=>call.operation==='read').length,2)
  assert.equal(f.controls.length,1,'per-call authority expiry does not release conversation control')
})

test('cancellation of a pending approval does not become a lasting denial on the next turn',async()=>{
  const f=fixture()
  let entered=()=>{},approvals=0
  const pending=new Promise<void>(resolve=>{entered=resolve})
  const engine=new ComputerEngine({getSettings:()=>f.settings,helper:{request:async q=>q.operation==='resolve'?{app}:q.operation==='read'?{outline:'window ref_1'}:{accessibility:true,screenRecording:true}},approve:async({signal})=>{
    if(++approvals===1){entered();return new Promise<boolean>(resolve=>signal.addEventListener('abort',()=>resolve(false),{once:true}))}
    return true
  }})
  const first=f.run(()=>engine.read('TextEdit'))
  await pending;engine.stop('conversation-a')
  await assert.rejects(first,/Stopped by the person/)
  engine.release('conversation-a')
  await f.run(()=>engine.read('TextEdit'))
  assert.equal(approvals,2)
})

test('per-call expiry aborts unawaited native work while retaining the conversation lease',async()=>{
  const f=fixture()
  let entered=()=>{},observed!:(value:string)=>void
  const dispatched=new Promise<void>(resolve=>{entered=resolve})
  const stoppedWork=new Promise<string>(resolve=>{observed=resolve})
  const engine=new ComputerEngine({getSettings:()=>({enabled:true,alwaysAllow:[app.bundleId],alwaysDeny:[]}),onControl:control=>f.controls.push(control),helper:{request:async(q,signal)=>{
    if(q.operation==='resolve')return {app}
    if(q.operation==='permissions')return {accessibility:true,screenRecording:true}
    entered()
    return new Promise((_,reject)=>signal?.addEventListener('abort',()=>reject(Error('input aborted')),{once:true}))
  }}})
  await f.run(async()=>{
    void engine.interact('TextEdit',{kind:'click',ref:'ref_1'}).then(()=>observed('unexpectedly completed'),error=>observed(String(error)))
    await dispatched
  })
  assert.match(await stoppedWork,/live conversation invocation|Stopped by the person/)
  assert.deepEqual(f.controls,[{conversationId:'conversation-a',agentName:'Assistant'}])
  engine.release('conversation-a')
})

test('an aborted in-flight action reports person-stop even when host liveness changed first',async()=>{
  let live=true,entered=()=>{}
  const pending=new Promise<void>(resolve=>{entered=resolve})
  const engine=new ComputerEngine({getSettings:()=>({enabled:true,alwaysAllow:[app.bundleId],alwaysDeny:[]}),helper:{request:async(q,signal)=>{
    if(q.operation==='resolve')return {app}
    if(q.operation==='permissions')return {accessibility:true,screenRecording:true}
    entered()
    return new Promise((_,reject)=>signal?.addEventListener('abort',()=>reject(Error('native stopped')),{once:true}))
  }}})
  const work=withComputerInvocation({conversationId:'a',agentName:'Assistant',isActive:()=>live},()=>engine.read('TextEdit'))
  await pending
  live=false;engine.stop('a')
  await assert.rejects(work,{message:'Stopped by the person.'})
})

test('idle stop does not poison a later turn; a started turn can be stopped before its first tool',async()=>{
  const f=fixture()
  f.engine.stop('conversation-a')
  await f.run(()=>f.engine.apps())
  f.engine.startTurn('conversation-b')
  f.engine.stop('conversation-b')
  await assert.rejects(f.run(()=>f.engine.read('TextEdit'),'conversation-b'),/Stopped by the person/)
  f.engine.startTurn('conversation-b')
  await f.run(()=>f.engine.read('TextEdit'),'conversation-b')
})
test('app inventory and refused preflight do not claim control or block another conversation',async()=>{
  const f=fixture()
  await f.run(()=>f.engine.apps())
  assert.deepEqual(f.controls,[])
  f.deny()
  await assert.rejects(f.run(()=>f.engine.read('TextEdit')),/denied/)
  assert.deepEqual(f.controls,[])
  f.settings.alwaysAllow=[app.bundleId]
  await f.run(()=>f.engine.read('TextEdit'),'conversation-b')
  assert.equal(f.controls.length,1)
})
test('view-only app activation remains available without permitting page input',async()=>{
  const f=fixture();f.target({...app,bundleId:'com.apple.Safari',name:'Safari'})
  assert.equal((await f.run(()=>f.engine.open('Safari'))).app,'com.apple.Safari')
  await assert.rejects(f.run(()=>f.engine.interact('Safari',{kind:'click',x:1,y:1})),/view only/)
})
test('click-only apps refuse right clicks, drags and executable menu refs',async()=>{
  const f=fixture();f.target({...app,bundleId:'com.apple.Terminal',name:'Terminal'})
  for(const action of [{kind:'click',x:1,y:1,button:'right'},{kind:'drag',from:{x:1,y:1},to:{x:2,y:2}}])await assert.rejects(f.run(()=>f.engine.interact('Terminal',action as never)),/click only|read.*app/i)
  assert.equal(f.controls.length,0)
  const engine=new ComputerEngine({getSettings:()=>f.settings,approve:async()=>true,helper:{request:async q=>q.operation==='resolve'?{app:{...app,bundleId:'com.apple.Terminal'}}:q.operation==='preflight'?{roles:(q.action as {ref?:string}).ref==='ref_3'?['AXButton','AXApplication']:['AXMenuItem']}:q.operation==='read'?{outline:'menubaritem "Shell" ref_1\n  menuitem "Run Command" ref_2\n  button "New tab" ref_3'}:q.operation==='permissions'?{accessibility:true,screenRecording:true}:{app:'com.apple.Terminal',url:png,width:100,height:80,scale:2}}})
  await f.run(()=>engine.read('Terminal'))
  await assert.rejects(f.run(()=>engine.interact('Terminal',{kind:'click',ref:'ref_1'})),/menu|click only/i)
  await assert.rejects(f.run(()=>engine.interact('Terminal',{kind:'click',ref:'ref_2'})),/menu|click only/i)
  await f.run(()=>engine.interact('Terminal',{kind:'click',ref:'ref_3'}))
})
test('an unanswered app approval is retryable and distinct from an explicit denial',async()=>{
  const f=fixture();let approvals=0
  const engine=new ComputerEngine({getSettings:()=>f.settings,helper:{request:async q=>q.operation==='resolve'?{app}:q.operation==='permissions'?{accessibility:true,screenRecording:true}:{outline:'window ref_1'}},approve:async()=>{approvals++;return approvals===1?'unanswered':'allowed'}})
  await assert.rejects(f.run(()=>engine.read('TextEdit')),/approval.*(unanswered|timed out)|no answer/i)
  assert.equal(f.controls.length,0)
  await f.run(()=>engine.read('TextEdit'))
  assert.equal(approvals,2)
})
test('an approval nobody answers stops at the bound, withdraws the question and can be asked again',async()=>{
  const f=fixture();let approvals=0;let withdrawn=false
  const engine=new ComputerEngine({approvalMs:20,getSettings:()=>f.settings,helper:{request:async q=>q.operation==='resolve'?{app}:q.operation==='permissions'?{accessibility:true,screenRecording:true}:{outline:'window ref_1'}},approve:({signal})=>{
    approvals++
    if(approvals>1)return Promise.resolve('allowed')
    // A host card that would wait far longer than the bound.
    return new Promise(resolve=>{signal.addEventListener('abort',()=>{withdrawn=true},{once:true});setTimeout(()=>resolve('allowed'),5_000).unref()})
  }})
  const started=Date.now()
  await assert.rejects(f.run(()=>engine.read('TextEdit')),/approval.*(unanswered|timed out)/i)
  assert.ok(Date.now()-started<2_000)
  assert.equal(withdrawn,true)
  assert.equal(f.controls.length,0)
  await f.run(()=>engine.read('TextEdit'))
  assert.equal(approvals,2)
})
test('app names, queries and text use the same UTF8 byte bounds as native control',async()=>{
  const f=fixture()
  await assert.rejects(f.run(()=>f.engine.open('é'.repeat(257))),/512.*bytes/)
  await assert.rejects(f.run(()=>f.engine.read('TextEdit','é'.repeat(513))),/1024.*bytes/)
  await assert.rejects(f.run(()=>f.engine.interact('TextEdit',{kind:'type',text:'😀'.repeat(4097)})),/16384.*bytes/)
  await assert.rejects(f.run(()=>f.engine.interact('TextEdit',{kind:'type',text:''})),/bytes/)
  assert.equal(f.calls.length,0)
  await f.run(()=>f.engine.interact('TextEdit',{kind:'type',text:'😀'.repeat(4096)}))
})

test('policy, tier, locked desktop and missing permissions all refuse before ownership',async()=>{
  for(const failure of ['policy','tier','locked','permission'] as const){
    const controls:unknown[]=[],target=failure==='policy'?{...app,bundleId:'com.apple.keychainaccess'}:failure==='tier'?{...app,bundleId:'com.apple.Safari'}:app
    const engine=new ComputerEngine({getSettings:()=>({enabled:true,alwaysAllow:[target.bundleId],alwaysDeny:[]}),onControl:control=>controls.push(control),helper:{request:async q=>{
      if(q.operation==='resolve'){if(failure==='locked')throw Error('The screen is locked.');return {app:target}}
      if(q.operation==='permissions')return {accessibility:failure!=='permission',screenRecording:true}
      throw Error('Unexpected native action')
    }}})
    const run=()=>withComputerInvocation({conversationId:'a',agentName:'Assistant'},()=>failure==='tier'?engine.interact('Safari',{kind:'click',x:1,y:1}):engine.read('TextEdit'))
    await assert.rejects(run(),/never allowed|view only|locked|permission is missing/)
    assert.deepEqual(controls,[],failure)
  }
})
test('click-tier preflight refuses menu descendants by ref and pixel before ownership',async()=>{
  for(const action of [{kind:'click',ref:'ref_1'},{kind:'click',x:1,y:1}] as const){
    const controls:unknown[]=[]
    const engine=new ComputerEngine({getSettings:()=>({enabled:true,alwaysAllow:['com.apple.Terminal'],alwaysDeny:[]}),onControl:control=>controls.push(control),helper:{request:async q=>q.operation==='resolve'?{app:{...app,bundleId:'com.apple.Terminal'}}:q.operation==='preflight'?{roles:['AXStaticText','AXMenuBarItem']}:{accessibility:true,screenRecording:true}}})
    await assert.rejects(withComputerInvocation({conversationId:'a',agentName:'Assistant'},()=>engine.interact('Terminal',action)),/menu/i)
    assert.deepEqual(controls,[])
  }
})
test('an incomplete menu ancestry check fails closed before ownership',async()=>{
  const controls:unknown[]=[]
  const engine=new ComputerEngine({getSettings:()=>({enabled:true,alwaysAllow:['com.apple.Terminal'],alwaysDeny:[]}),onControl:control=>controls.push(control),helper:{request:async q=>q.operation==='resolve'?{app:{...app,bundleId:'com.apple.Terminal'}}:q.operation==='preflight'?{roles:['AXStaticText','AXGroup']}:{accessibility:true,screenRecording:true}}})
  await assert.rejects(withComputerInvocation({conversationId:'a',agentName:'Assistant'},()=>engine.interact('Terminal',{kind:'click',x:1,y:1})),/complete.*ancestry/)
  assert.deepEqual(controls,[])
})
test('a native refusal after a new acquisition releases that reservation',async()=>{
  const controls:unknown[]=[]
  const engine=new ComputerEngine({getSettings:()=>({enabled:true,alwaysAllow:[app.bundleId],alwaysDeny:[]}),onControl:control=>controls.push(control),helper:{request:async q=>{
    if(q.operation==='resolve')return {app}
    if(q.operation==='permissions')return {accessibility:true,screenRecording:true}
    throw Error('The screen is locked.')
  }}})
  await assert.rejects(withComputerInvocation({conversationId:'a',agentName:'Assistant'},()=>engine.read('TextEdit')),/locked/)
  assert.deepEqual(controls,[{conversationId:'a',agentName:'Assistant'},null])
})
test('host and native consume the exact same canonical app policy resource',async()=>{
  const {readFileSync}=await import('node:fs')
  const source=new URL('../../native/mac-control/Sources/MacControlCore/Resources/app-policy.json',import.meta.url)
  const bundled=new URL('../src/computer-policy.json',import.meta.url)
  assert.deepEqual(JSON.parse(readFileSync(bundled,'utf8')),JSON.parse(readFileSync(source,'utf8')))
})

/** One plugin's call to another's tool, inside a conversation. */
const forPlugin = <T>(run: () => Promise<T>, signal?: AbortSignal): Promise<T> =>
  withCallingPlugin({ id: 'release', name: 'Release' }, run, { called: { id: 'word-count', name: 'Word count' }, ...(signal ? { signal } : {}) })

test('a call one plugin makes to another is asked about whatever was allowed before, and its yes is for that call alone', async () => {
  const f = fixture({ enabled: true, alwaysAllow: [app.bundleId], alwaysDeny: [] })
  // Always allowed: an agent is not asked.
  await f.run(() => f.engine.read('TextEdit'))
  assert.equal(f.approvals.length, 0)
  await f.run(() => forPlugin(async () => {
    await f.engine.read('TextEdit')
    await f.engine.read('TextEdit')
    assert.equal(f.approvals.length, 1, 'once for the one call')
  }))
  await f.run(() => forPlugin(() => f.engine.read('TextEdit')))
  assert.equal(f.approvals.length, 2, 'and again for the next one')

  // What the conversation was allowed on a card is not the plugin's either, nor the other way round.
  const g = fixture()
  await g.run(() => g.engine.read('TextEdit'))
  await g.run(() => forPlugin(() => g.engine.read('TextEdit')))
  assert.equal(g.approvals.length, 2)
  const h = fixture()
  await h.run(() => forPlugin(() => h.engine.read('TextEdit')))
  await h.run(() => h.engine.read('TextEdit'))
  assert.equal(h.approvals.length, 2)
})

test('a no about an app holds for calls plugins make later, and a no to one of those leaves the agent to be asked', async () => {
  const f = fixture()
  f.deny()
  await assert.rejects(f.run(() => forPlugin(() => f.engine.read('TextEdit'))), /denied for this conversation/)
  await assert.rejects(f.run(() => forPlugin(() => f.engine.read('TextEdit'))), /denied for this conversation/)
  assert.equal(f.approvals.length, 1, 'the second call did not ask again')
  await assert.rejects(f.run(() => f.engine.read('TextEdit')), /denied for this conversation/)
  assert.equal(f.approvals.length, 2, 'the agent was asked about itself')
  // The agent's no is a plugin's too.
  const g = fixture()
  g.deny()
  await assert.rejects(g.run(() => g.engine.read('TextEdit')), /denied for this conversation/)
  await assert.rejects(g.run(() => forPlugin(() => g.engine.read('TextEdit'))), /denied for this conversation/)
  assert.equal(g.approvals.length, 1)
  // And the person's list of apps nothing may use needs no question.
  const never = fixture({ enabled: true, alwaysAllow: [], alwaysDeny: [app.bundleId] })
  await assert.rejects(never.run(() => forPlugin(() => never.engine.read('TextEdit'))), /denied/)
  assert.equal(never.approvals.length, 0)
})
