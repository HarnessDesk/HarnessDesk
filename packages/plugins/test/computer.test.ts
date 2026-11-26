import test from 'node:test'
import assert from 'node:assert/strict'
import { computerPlugin } from '../src/computer.js'
interface Tool { name: string; description: string; inputSchema: { properties: Record<string, unknown>; additionalProperties: boolean; required?: string[]; oneOf?: unknown[] }; execute(args: Record<string, unknown>): Promise<unknown> }
function fixture() {
  const calls: unknown[][] = [], tools = new Map<string, Tool>()
  const frame = { app: 'com.apple.TextEdit', url: 'data:image/png;base64,iVBORw0KGgo=', width: 100, height: 80, scale: 2 }
  const record = (name: string, result: unknown) => async (...args: unknown[]) => { calls.push([name, ...args]); return result }
  computerPlugin.plugin.apply({ tools: { register: (tool: Tool) => tools.set(tool.name,tool) }, computer: { apps: record('apps', []), open: record('open', frame), screenshot: record('screenshot', frame), read: record('read', { outline: 'button "Save" ref_1' }), interact: record('interact',frame) } } as never)
  return { tools, calls, run: (name: string,args: Record<string,unknown> = {}) => tools.get(name)!.execute(args) }
}
test('Computer declares only computer permission and claims native apps in its namespace', () => {
  assert.deepEqual(computerPlugin.manifest.permissions, { computer: true })
  assert.match(computerPlugin.manifest.namespaceDescription!, /native Mac apps/)
  assert.match(computerPlugin.manifest.namespaceDescription!, /browser tools/)
})
test('all nine bounded tools use only the capability', async () => {
  const f=fixture()
  assert.equal(f.tools.size,9)
  for(const tool of f.tools.values()) assert.equal(tool.inputSchema.additionalProperties,false)
  await f.run('computer_apps')
  await f.run('computer_open',{app:'TextEdit'})
  await f.run('computer_read',{app:'TextEdit',query:'Save'})
  await f.run('computer_click',{app:'TextEdit',ref:'ref_1'})
  await f.run('computer_type',{app:'TextEdit',text:'synthetic'})
  await f.run('computer_key',{app:'TextEdit',key:'return'})
  await f.run('computer_scroll',{app:'TextEdit',deltaX:0,deltaY:10})
  await f.run('computer_drag',{app:'TextEdit',from:{x:0,y:0},to:{x:1,y:1}})
  const result=await f.run('computer_screenshot',{app:'TextEdit'})
  assert.deepEqual(f.calls[3],['interact','TextEdit',{kind:'click',ref:'ref_1'}])
  assert.match(JSON.stringify(result),/image\/png/)
})
test('click schema admits exactly one ref or pixel target', () => {
  const schema=fixture().tools.get('computer_click')!.inputSchema
  assert.equal(schema.oneOf?.length,2)
  assert.match(JSON.stringify(schema),/ref_\[0-9\]/)
})

test('screenshot schema requires an app and describes its capture boundary', () => {
  const tool = fixture().tools.get('computer_screenshot')!
  assert.deepEqual(tool.inputSchema.required, ['app'])
  assert.match(tool.description, /whole-display capture is refused/)
})
test('UTF-8 byte bounds are described alongside coarse string schema limits', () => {
  const tools = fixture().tools
  const query = tools.get('computer_read')!.inputSchema.properties.query as { maxLength: number; description?: string }
  assert.equal(query.maxLength, 1024)
  assert.match(query.description ?? '', /1024 UTF-8 bytes/)
  const app = tools.get('computer_read')!.inputSchema.properties.app as { description?: string }
  assert.match(app.description ?? '', /512 UTF-8 bytes/)
  const text = tools.get('computer_type')!.inputSchema.properties.text as { description?: string }
  assert.match(text.description ?? '', /16384 UTF-8 bytes/)
  const key = tools.get('computer_key')!.inputSchema.properties.key as { description?: string }
  assert.match(key.description ?? '', /32 UTF-8 bytes/)
})
