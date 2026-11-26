import test from 'node:test'
import assert from 'node:assert/strict'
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
    await assert.rejects(helper.request({operation:'type',text:'x'.repeat(128*1024)}),/limit/)
    await assert.rejects(helper.request({operation:'apps'}),/timed out/)
  } finally {helper.dispose()}
})
