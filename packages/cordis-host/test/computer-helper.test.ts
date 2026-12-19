import test from 'node:test'
import assert from 'node:assert/strict'
import type {SpawnOptions} from 'node:child_process'
import { ComputerHelper } from '../src/computer-helper.js'
const script = "const lines=require('node:readline').createInterface({input:process.stdin});lines.on('line',line=>{const q=JSON.parse(line);console.log(JSON.stringify({protocolVersion:1,id:q.id,result:{operation:q.operation,app:q.app}}))})"
test('fake helper stdio uses bounded versioned requests without shell interpretation', async () => {
  const helper = new ComputerHelper({ executable: process.execPath, args: ['-e',script] })
  try { assert.deepEqual(await helper.request({operation:'resolve',app:'com.example.App'}),{operation:'resolve',app:'com.example.App'}) }
  finally {helper.dispose()}
})
test('helper rejects malformed replies, wrong versions, and unowned ids', async () => {
  for(const reply of ['not JSON','{"protocolVersion":2,"id":"1","result":{}}','{"protocolVersion":1,"id":"other","result":{}}']) {
    const helper=new ComputerHelper({executable:process.execPath,args:['-e',`process.stdin.once('data',()=>console.log(${JSON.stringify(reply)}))`]})
    try {await assert.rejects(helper.request({operation:'apps'}),/malformed|protocol/)} finally {helper.dispose()}
  }
})
test('helper propagates locked screen and permission errors in words', async () => {
  for(const message of ['The screen is locked. Unlock this Mac before using computer tools.','Screen Recording permission is missing.']) {
    const helper=new ComputerHelper({executable:process.execPath,args:['-e',`process.stdin.once('data',d=>{const q=JSON.parse(d);console.log(JSON.stringify({protocolVersion:1,id:q.id,error:{code:'refused',message:${JSON.stringify(message)}}}))})`]})
    try {await assert.rejects(helper.request({operation:'screenshot',app:'com.example.App'}),{message})} finally {helper.dispose()}
  }
})
test('abort stops only the owned helper and returns the person-stop wording', async () => {
  const helper=new ComputerHelper({executable:process.execPath,args:['-e','process.stdin.resume()']})
  const controller=new AbortController()
  const work=helper.request({operation:'type',app:'com.example.App',text:'synthetic'},controller.signal)
  await new Promise(resolve=>setTimeout(resolve,30));controller.abort()
  await assert.rejects(work,{message:'Stopped by the person.'})
  helper.dispose()
})
test('helper deadline and request limits fail closed', async () => {
  const helper=new ComputerHelper({executable:process.execPath,args:['-e','process.stdin.resume()'],timeoutMs:30})
  try {
    await assert.rejects(helper.request({operation:'type',text:'x'.repeat(128*1024)}),/limit|100000.*bytes/)
    await assert.rejects(helper.request({operation:'apps'}),/timed out.*killed.*stopped/)
  } finally {helper.dispose()}
})

test('native request line bound is 100000 UTF8 bytes before the newline',async()=>{
  const helper=new ComputerHelper({executable:process.execPath,args:['-e',script]})
  try{await assert.rejects(helper.request({operation:'read',app:'com.example.App',query:'é'.repeat(50000)}),/100000.*bytes|limit/)}finally{helper.dispose()}
})

test('open read and screenshots have thirty seconds; other helper operations keep fifteen',async()=>{
  const {computerHelperTimeoutMs}=await import('../src/computer-helper.js')
  for(const operation of ['open','read','screenshot'])assert.equal(computerHelperTimeoutMs(operation),30000)
  for(const operation of ['apps','resolve','click','drag','type','key','permissions'])assert.equal(computerHelperTimeoutMs(operation),15000)
})
test('only a helper generation interrupted mid-drag triggers releaseInput on restart',async()=>{
  const {spawn}=await import('node:child_process')
  for(const operation of ['drag','read']){
    let spawns=0
    const helper=new ComputerHelper({executable:process.execPath,spawn:((executable:string,_args:readonly string[],options:SpawnOptions)=>{
      spawns++
      const source=spawns===1?"process.stdin.once('data',()=>process.exit(0))":"const seen=[];require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const q=JSON.parse(line);seen.push(q.operation);console.log(JSON.stringify({protocolVersion:1,id:q.id,result:q.operation==='releaseInput'?{released:true}:{seen}}))})"
      return spawn(executable,['-e',source],options)
    }) as unknown as typeof spawn})
    try{
      await assert.rejects(helper.request({operation,app:'com.example.App'}),/stopped/)
      assert.deepEqual((await helper.request({operation:'apps'})).seen,operation==='drag'?['releaseInput','apps']:['apps'])
    }finally{helper.dispose()}
  }
})

test('replacement waits for the old drag helper to finish releasing input before recovery',async()=>{
  const [{EventEmitter},{PassThrough},{spawn}]=await Promise.all([import('node:events'),import('node:stream'),import('node:child_process')])
  type Child=import('node:child_process').ChildProcessWithoutNullStreams
  const child=()=>Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),kill:(_signal?:string)=>true,exitCode:null as number|null,signalCode:null as string|null})
  const old=child(),next=child()
  let released=false,spawnedBeforeRelease=false,spawns=0,entered=()=>{}
  const dispatched=new Promise<void>(resolve=>{entered=resolve})
  old.stdin.once('data',()=>entered())
  old.kill=signal=>{if(signal==='SIGTERM')setTimeout(()=>{released=true;old.signalCode='SIGTERM';old.emit('exit',null,'SIGTERM')},60);return true}
  next.stdin.on('data',data=>{const q=JSON.parse(String(data));next.stdout.emit('data',Buffer.from(JSON.stringify({protocolVersion:1,id:q.id,result:q.operation==='releaseInput'?{released:true}:{ok:true}})+'\n'))})
  const helper=new ComputerHelper({executable:process.execPath,spawn:(()=>{if(++spawns===1)return old as unknown as Child;spawnedBeforeRelease=!released;return next as unknown as Child}) as unknown as typeof spawn})
  const controller=new AbortController()
  const drag=helper.request({operation:'drag',app:'com.example.App'},controller.signal)
  await dispatched;controller.abort();await assert.rejects(drag,/Stopped by the person/)
  assert.deepEqual(await helper.request({operation:'apps'}),{ok:true})
  assert.equal(spawnedBeforeRelease,false)
  helper.dispose()
})

test('locked recovery retains its release flag and never sends the requested operation before acknowledgement',async()=>{
  const {spawn}=await import('node:child_process')
  let spawns=0
  const helper=new ComputerHelper({executable:process.execPath,spawn:((executable:string,_args:readonly string[],options:SpawnOptions)=>{
    const source=++spawns===1?"process.stdin.once('data',()=>process.exit(0))":"const seen=[];let locked=true;require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const q=JSON.parse(line);seen.push(q.operation);if(q.operation==='releaseInput'&&locked){locked=false;console.log(JSON.stringify({protocolVersion:1,id:q.id,error:{message:'The screen is locked.'}}))}else console.log(JSON.stringify({protocolVersion:1,id:q.id,result:q.operation==='releaseInput'?{released:true}:{seen}}))})"
    return spawn(executable,['-e',source],options)
  }) as unknown as typeof spawn})
  try{
    await assert.rejects(helper.request({operation:'drag',app:'com.example.App'}),/stopped/)
    await assert.rejects(helper.request({operation:'apps'}),/locked/)
    assert.deepEqual((await helper.request({operation:'apps'})).seen,['releaseInput','releaseInput','apps'])
  }finally{helper.dispose()}
})

test('off macOS there is no helper, and computer use names the macOS floor rather than a broken install', async () => {
  const missing='/nonexistent/hd-mac-control'
  for(const platform of ['win32','linux']) {
    const helper=new ComputerHelper({executable:missing,platform,release:'10.0.26100'})
    try {await assert.rejects(helper.request({operation:'permissions'}),{message:'Computer use needs macOS 14 or later.'})} finally {helper.dispose()}
  }
  const mac=new ComputerHelper({executable:missing,platform:'darwin',release:'25.0.0'})
  try {await assert.rejects(mac.request({operation:'permissions'}),/This Mac needs the bundled native control helper/)} finally {mac.dispose()}
})

test('below macOS 14 the helper is never started and computer use says why', async () => {
  let spawned=0
  const spawn=(()=>{spawned++;throw new Error('must not spawn')}) as never
  for(const release of ['22.6.0','21.1.0','']) {
    const helper=new ComputerHelper({executable:process.execPath,args:['-e',script],spawn,platform:'darwin',release})
    try {await assert.rejects(helper.request({operation:'permissions'}),{message:'Computer use needs macOS 14 or later.'})} finally {helper.dispose()}
  }
  assert.equal(spawned,0)
  const current=new ComputerHelper({executable:process.execPath,args:['-e',script],platform:'darwin',release:'23.0.0'})
  try {assert.deepEqual(await current.request({operation:'apps'}),{operation:'apps'})} finally {current.dispose()}
})
