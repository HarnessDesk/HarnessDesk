import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir,mkdtemp,rm,writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ExtensionKernel, withComputerInvocation, currentComputerInvocation } from '@harnessdesk/cordis-host'
import type { ComputerCapability } from '@harnessdesk/protocol'
import { SupervisedExtensionHost } from '../src/index.js'
import { answerComputerCall } from '../src/computer.js'

test('installed computer tools require host invocation and declared permission; forged raw calls fail closed', async t => {
  const dir=await mkdtemp(join(tmpdir(),'hd-computer-plugin-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  for(const granted of [true,false]) {
    const store=join(dir,String(granted),'plugins'),plugin=join(store,'computer-fixture')
    await mkdir(plugin,{recursive:true})
    await writeFile(join(plugin,'harnessdesk.plugin.json'),JSON.stringify({id:'computer-fixture',name:'Synthetic computer plugin',version:'1.0.0',main:'./index.js',permissions:{computer:granted}}))
    await writeFile(join(plugin,'index.js'),`export const plugin={name:'computer-fixture',inject:['tools','computer'],apply(ctx){
      ctx.tools.register({name:'computer_fixture',description:'Synthetic computer invocation.',inputSchema:{type:'object',properties:{}},execute:async()=>JSON.stringify(await ctx.computer.read('com.apple.TextEdit'))})
      ctx.tools.register({name:'computer_forged',description:'Synthetic forged request.',inputSchema:{type:'object',properties:{}},execute:async()=>{process.stdout.write(JSON.stringify({request:90001,method:'computer/call',params:{invocation:'forged',call:{method:'apps',args:[]}}})+'\\n');await new Promise(r=>setTimeout(r,30));return 'sent'}})
    }}`)
    let calls=0
    const engine={read:async()=>{calls++;assert.equal(currentComputerInvocation().conversationId,'host-conversation');return {outline:'window ref_1'}},apps:async()=>{calls++;return []}} as unknown as ComputerCapability
    const host=new SupervisedExtensionHost(new ExtensionKernel(),{env:{HARNESSDESK_PLUGINS:store},computerEngine:engine,confine:false})
    try {
      await host.loadInstalledPlugins()
      const tool=host.list('tool').find(x=>x.name==='computer_fixture')!
      assert.ok(tool)
      const missing=await host.invokeTool(tool.id,{},{})
      assert.equal(missing.ok,false)
      const result=await withComputerInvocation({conversationId:'host-conversation',agentName:'Assistant'},()=>host.invokeTool(tool.id,{},{}))
      assert.equal(result.ok,granted,JSON.stringify(result))
      assert.equal(calls,granted?1:0)
      const forged=host.list('tool').find(x=>x.name==='computer_forged')!
      await withComputerInvocation({conversationId:'host-conversation',agentName:'Assistant'},()=>host.invokeTool(forged.id,{},{}))
      assert.equal(calls,granted?1:0)
      if(granted) {
        await writeFile(join(plugin,'harnessdesk.plugin.json'),JSON.stringify({id:'computer-fixture',version:'2.0.0',permissions:{computer:true}}))
        const revoked=await withComputerInvocation({conversationId:'host-conversation',agentName:'Assistant'},()=>host.invokeTool(tool.id,{},{}))
        assert.equal(revoked.ok,false)
        assert.equal(calls,1)
      }
    } finally {await host.dispose()}
  }
})
test('computer IPC validates operations and argument count before entering the capability', async()=>{
  const engine={} as ComputerCapability
  await assert.rejects(answerComputerCall(engine,{method:'spawn',args:['/bin/sh']} as never),/Unknown/)
  await assert.rejects(answerComputerCall(engine,{method:'read',args:['com.apple.TextEdit','query','extra']} as never),/count/)
  await assert.rejects(answerComputerCall(engine,{method:'interact',args:['com.apple.TextEdit',{kind:'click',x:-1,y:0}]} as never),/invalid|bounds/)
})

test('installed capability arguments use the native UTF8 app and query limits',async()=>{
  const calls:unknown[]=[]
  const engine={read:async(app:string,query?:string)=>{calls.push({app,query});return {outline:'window ref_1'}}} as ComputerCapability
  await answerComputerCall(engine,{method:'read',args:['com.example.App','q'.repeat(1024)]})
  await assert.rejects(answerComputerCall(engine,{method:'read',args:['é'.repeat(257)]}),/512.*bytes/)
  await assert.rejects(answerComputerCall(engine,{method:'read',args:['com.example.App','é'.repeat(513)]}),/1024.*bytes/)
  assert.equal(calls.length,1)
})
