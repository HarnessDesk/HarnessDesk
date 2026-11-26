import type { ComputerAction, ComputerFrame, HarnessContext, HarnessPlugin } from '@harnessdesk/cordis-host'

const string = { type: 'string', minLength: 1, maxLength: 512, description: 'App name or bundle id, at most 512 UTF-8 bytes.' }
const query = { type: 'string', maxLength: 1024, description: 'Accessibility outline filter, at most 1024 UTF-8 bytes.' }
const coordinate = { type: 'number', minimum: 0, maximum: 100000 }
const ref = { type: 'string', pattern: '^ref_[0-9]+$', maxLength: 64 }
const modifiers = { type: 'array', maxItems: 4, uniqueItems: true, items: { type: 'string', enum: ['command','shift','option','control'] } }
const point = { type: 'object', properties: { x: coordinate, y: coordinate }, required: ['x','y'], additionalProperties: false }
const schema = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false })
const frameResult = (frame: ComputerFrame) => [
  { type: 'text' as const, text: `${frame.app} · ${frame.width} × ${frame.height} pixels · scale ${frame.scale}. Coordinates use these screenshot pixels.` },
  { type: 'image' as const, url: frame.url, mimeType: 'image/png' },
]
/** Only capability calls: app consent, input bounds, tiers and native IO belong to the host. */
export const computerPlugin: HarnessPlugin = {
  manifest: {
    id: 'computer', name: 'Computer',
    description: 'See and operate native Mac apps with per-app access and Esc to stop.',
    namespaceDescription: 'Use these tools for native Mac apps only. Use the browser tools for every web page. Computer use requires the person to enable it and approve each app; respect view-only and click-only refusals.',
    permissions: { computer: true },
  },
  plugin: {
    name: 'computer', inject: ['tools','computer'],
    apply(ctx: HarnessContext) {
      ctx.tools.register({ name: 'computer_apps', title: 'List Mac apps', description: 'List running and launchable native Mac apps with bundle ids. Web pages belong to the browser tools.', inputSchema: schema({}), execute: () => ctx.computer.apps() })
      ctx.tools.register({ name: 'computer_open', title: 'Open a Mac app', description: 'Open or activate an approved native Mac app by name or bundle id, then return its screenshot.', inputSchema: schema({ app: string },['app']), execute: async (args: { app: string }) => frameResult(await ctx.computer.open(args.app)) })
      ctx.tools.register({ name: 'computer_screenshot', title: 'Screenshot a Mac app', description: 'Screenshot an approved native Mac app. Specify app: whole-display capture is refused to preserve per-app access.', inputSchema: schema({ app: string }, ['app']), execute: async (args: { app: string }) => frameResult(await ctx.computer.screenshot(args.app)) })
      ctx.tools.register({ name: 'computer_read', title: 'Read a Mac app', description: 'Read a bounded accessibility outline with ref_N handles. Secure fields report only secret filled or empty; never enter passwords.', inputSchema: schema({ app: string, query },['app']), execute: (args: { app: string; query?: string }) => ctx.computer.read(args.app,args.query) })
      const actions = [
        { name: 'computer_click', kind: 'click', title: 'Click a Mac app', description: 'Click an accessibility ref_N, or x,y in the last screenshot pixels. Supports double-click and right-click. Returns a fresh app screenshot.', properties: { ref, x: coordinate, y: coordinate, button: { type:'string',enum:['left','right'] }, count: { type:'integer',minimum:1,maximum:2 }, modifiers }, required: [], oneOf: [{ required: ['ref'], not: { anyOf: [{required:['x']},{required:['y']}] } },{ required:['x','y'],not:{required:['ref']} }] },
        { name: 'computer_type', kind: 'type', title: 'Type in a Mac app', description: 'Type text into an approved full-access native app, optionally targeting a ref_N. Secure fields are refused. Returns a fresh app screenshot.', properties: { text: { type:'string',minLength:1,maxLength:16384,description:'Text containing 1 to 16384 UTF-8 bytes.' }, ref }, required: ['text'] },
        { name: 'computer_key', kind: 'key', title: 'Press a Mac key', description: 'Press a key with optional command, shift, option or control modifiers in an approved full-access app. Returns a fresh app screenshot.', properties: { key: { type:'string',minLength:1,maxLength:32,description:'A supported key name, at most 32 UTF-8 bytes.' }, modifiers, count: { type:'integer',minimum:1,maximum:100 } }, required:['key'] },
        { name: 'computer_scroll', kind: 'scroll', title: 'Scroll a Mac app', description: 'Scroll an approved native app by bounded deltaX,deltaY, optionally at x,y screenshot pixels. Returns a fresh app screenshot.', properties: { deltaX: { type:'number',minimum:-10000,maximum:10000 }, deltaY: { type:'number',minimum:-10000,maximum:10000 }, x:coordinate,y:coordinate }, required:['deltaX','deltaY'] },
        { name: 'computer_drag', kind: 'drag', title: 'Drag in a Mac app', description: 'Drag from one screenshot-pixel point to another in an approved native app. Returns a fresh app screenshot.', properties: { from:point,to:point }, required:['from','to'] },
      ]
      for(const action of actions) ctx.tools.register({
        name:action.name,title:action.title,description:action.description,
        inputSchema: { ...schema({ app:string,...action.properties },['app',...action.required]), ...(action.oneOf ? { oneOf:action.oneOf } : {}) },
        execute: async (args: Record<string,unknown>) => {
          const { app,...values }=args
          return frameResult(await ctx.computer.interact(app as string,{ kind:action.kind,...values } as ComputerAction))
        },
      })
    },
  },
}
