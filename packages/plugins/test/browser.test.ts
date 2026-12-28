import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'

import { KEY_NAMES, namedKey } from '@harnessdesk/cordis-host'

import { browserPlugin } from '../src/browser.js'

/**
 * The tool surface over a browser service that is faked here, so what is
 * pinned is the plugin's own behaviour: which calls it makes and what it
 * says back, not what a browser does.
 */
const withBrowser = (browser: Record<string, unknown>) => {
  const tools = new Map<string, { execute: (args: unknown) => Promise<unknown>; description?: string; title?: string; inputSchema?: { properties: Record<string, unknown> } }>()
  const ctx = {
    tools: {
      register: (tool: { name: string; title?: string; description?: string; execute: (args: unknown) => Promise<unknown> }) =>
        tools.set(tool.name, tool),
    },
    context: { register: () => {} },
    browser,
  }
  browserPlugin.plugin.apply(ctx as never)
  return tools
}

test('both picture tools advertise ids or names in their descriptions and schemas', () => {
  const tools = withBrowser({})
  for (const name of ['picture_compare', 'report_play_finding']) {
    const tool = tools.get(name)!
    const pictures = tool.inputSchema!.properties['pictures'] as { description?: string }
    assert.match(tool.description ?? '', /ids or names/)
    assert.match(pictures.description ?? '', /ids or names/)
  }
})

test('browser tools publish short human titles beside their descriptions', () => {
  const tools = withBrowser({})
  assert.deepEqual(
    [...tools].map(([name, tool]) => [name, tool.title]),
    [
      ['browser_open', 'Open a page'],
      ['browser_screenshot', 'Screenshot'],
      ['browser_read_page', 'Read the page'],
      ['browser_click', 'Click'],
      ['browser_pointer', 'Pointer'],
      ['browser_key', 'Press a key'],
      ['browser_type', 'Type'],
      ['browser_steps', 'Run browser steps'],
      ['browser_fill', 'Fill a form'],
      ['browser_page', 'The page itself'],
      ['browser_console', 'Read the console'],
      ['browser_network', 'Read network activity'],
      ['browser_evaluate', 'Run page script'],
      ['browser_cdp', 'Use browser protocol'],
      ['browser_sign_in', 'Use a saved sign-in'],
      ['browser_handoff', 'Hand the browser to the person'],
      ['browser_close', 'Close the browser'],
      ['picture_compare', 'Compare pictures'],
      ['report_play_finding', 'Report a play finding'],
    ],
  )
})

test('a page handed to the default browser is reported as such, and never screenshotted', async () => {
  let looked = 0
  const tools = withBrowser({
    open: async (url: string) => ({ url, title: '', handedOff: true as const }),
    screenshot: async () => {
      looked += 1
      throw new Error('the setting refuses this')
    },
    page: async () => ({ url: 'x', title: 'x' }),
  })
  const parts = (await tools.get('browser_open')!.execute({ url: 'http://a.test/' })) as { type: string; text?: string }[]
  assert.equal(looked, 0, 'a page nobody can look at is not looked at')
  assert.equal(parts.length, 1)
  assert.match(parts[0]!.text ?? '', /default browser/)
  assert.match(parts[0]!.text ?? '', /Settings → Browser → Pages open/)
})

test('a page opened where it can be seen comes back with a screenshot', async () => {
  const tools = withBrowser({
    open: async (url: string) => ({ url, title: 'A page' }),
    screenshot: async () => 'data:image/png;base64,AAAA',
    page: async () => ({ url: 'http://a.test/', title: 'A page' }),
  })
  const parts = (await tools.get('browser_open')!.execute({ url: 'http://a.test/' })) as { type: string; text?: string }[]
  assert.deepEqual(parts.map((part) => part.type), ['text', 'image'])
  assert.match(parts[0]!.text ?? '', /Opened — A page/)
})

test('a missing picture after a page action still reports the action', async () => {
  const tools = withBrowser({
    open: async (url: string) => ({ url, title: 'A page' }),
    fill: async () => ({ filled: true }),
    history: async () => {},
    upload: async () => {},
    signIn: async () => ({ site: 'example.com', username: 'dev@example.com', filled: ['username'] }),
    screenshot: async () => { throw new Error('The page could not draw.') },
  })
  for (const [name, args, note] of [
    ['browser_open', { url: 'https://example.com/' }, 'Opened'],
    ['browser_fill', { ref: 'ref_1', value: 'fixture' }, 'Filled ref_1 — {"filled":true}'],
    ['browser_page', { action: 'reload' }, 'Reloaded'],
    ['browser_page', { action: 'upload', ref: 'ref_1', files: ['/fixture'] }, 'Handed 1 file(s) to ref_1'],
    ['browser_sign_in', { username: 'dev@example.com' }, 'Filled username on example.com as dev@example.com'],
  ] as const) {
    assert.deepEqual(await tools.get(name)!.execute(args), [{ type: 'text', text: `${note}\nThe screenshot could not be taken.` }])
  }
  await assert.rejects(tools.get('browser_screenshot')!.execute({}), /The page could not draw/)
})

test('page emulation exposes touch and density and describes the settled page size and fit', async () => {
  const calls: unknown[] = []
  const tools = withBrowser({
    emulate: async (options: Record<string, unknown>) => {
      calls.push(options)
      return options['reset']
        ? { width: 768, height: 1024, scale: 1 }
        : { width: 916, height: 576, scale: 0.43, screenshot: 'data:image/png;base64,AAAA' }
    },
    screenshot: async () => 'data:image/png;base64,AAAA',
    page: async () => ({ url: 'http://a.test/', title: 'A page' }),
  })
  const tool = tools.get('browser_page')!
  const result = await tool.execute({ action: 'emulate', width: 916, deviceScaleFactor: 2, touch: false })
  assert.deepEqual(calls, [{ width: 916, deviceScaleFactor: 2, touch: false, screenshot: true }])
  assert.deepEqual(tool.inputSchema?.properties['touch'], { type: 'boolean', description: 'emulate: enable touch input.' })
  assert.deepEqual(result, [
    { type: 'text', text: 'The page is now 916 x 576, shown at 43% in the pane. Screenshots and clicks use the full size.' },
    { type: 'image', url: 'data:image/png;base64,AAAA', mimeType: 'image/png' },
  ])
  assert.deepEqual(await tool.execute({ action: 'emulate', reset: true, shot: 'none' }), [{ type: 'text', text: 'The page is now 768 x 1024.' }])
})

test('page emulation names the screenshot pixels a click is aimed in when they are not the page pixels', async () => {
  const header = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
  const size = Buffer.alloc(16)
  size.writeUInt32BE(1832, 0)
  size.writeUInt32BE(1152, 4)
  const shot = `data:image/png;base64,${Buffer.concat([header, size]).toString('base64')}`
  const tools = withBrowser({ emulate: async () => ({ width: 916, height: 576, scale: 0.43, screenshot: shot }) })
  const [text] = (await tools.get('browser_page')!.execute({ action: 'emulate', width: 916, height: 576 })) as { text?: string }[]
  assert.equal(text!.text, 'The page is now 916 x 576, shown at 43% in the pane. Screenshots are 1832 x 1152; aim x and y in those pixels.')
})

test('the tool surface redacts where a page is read for you, and not where you asked for a value', async () => {
  // Codex 5.3's review of #71 asked for this at the tool level: the page
  // helpers are tested in cordis-host, but nothing pinned what an *agent*
  // gets back, which is the thing that lands in a transcript.
  const calls: string[] = []
  const tools = withBrowser({
    readPage: async () => '- textbox "Password" [ref_1] secret filled',
    fill: async (ref: string, value: string) => {
      calls.push(`fill:${ref}:${value}`)
      return { role: 'textbox', name: 'Password', secret: true, filled: true }
    },
    type: async (text: string) => {
      calls.push(`type:${text}`)
    },
    evaluate: async (expression: string) => {
      calls.push(`evaluate:${expression}`)
      return 'hunter2'
    },
    screenshot: async () => 'data:image/png;base64,AAAA',
    page: async () => ({ url: 'http://a.test/', title: 'Sign in' }),
  })

  const read = await tools.get('browser_read_page')!.execute({})
  assert.equal(read, '- textbox "Password" [ref_1] secret filled')

  // The write still happens in full — signing in is the point — and the
  // report back carries the bit, not the password.
  const filled = (await tools.get('browser_fill')!.execute({ ref: 'ref_1', value: 'hunter2' })) as { text?: string }[]
  assert.ok(calls.includes('fill:ref_1:hunter2'), 'the value reached the page')
  assert.match(filled[0]!.text ?? '', /"secret":true/)
  assert.doesNotMatch(filled[0]!.text ?? '', /hunter2/, 'browser_fill echoes its return value verbatim')

  await tools.get('browser_type')!.execute({ text: 'hunter2', ref: 'ref_1' })
  const typed = (await tools.get('browser_type')!.execute({ text: 'hunter2' })) as { text?: string }[]
  assert.doesNotMatch(typed[0]!.text ?? '', /hunter2/, 'typing reports that it typed, not what')

  // And the escape hatch is deliberately *not* guarded: an expression the
  // agent wrote returns what it asked for. Pinned so that stays a decision
  // rather than drifting into a half-guard nobody can rely on.
  const evaluated = await tools.get('browser_evaluate')!.execute({
    expression: 'document.querySelector("input[type=password]").value',
  })
  assert.equal(evaluated, '"hunter2"')
  assert.match(
    tools.get('browser_evaluate')!.description ?? '',
    /unredacted/,
    'and the description says so, so it is a choice the caller makes knowingly',
  )
})

test('browser_key offers the agent exactly the keys the browser will take', () => {
  // A description is what an agent reads before the first press and an error
  // message is what it reads after the first failure, so the two are one
  // promise made twice. Both used to name `space` and neither could press
  // it, which left the retry — read the message, use the name it gives —
  // looping on the same word. The description is still written by hand —
  // this is what holds it to the keys `ctx.browser` has.
  const description = withBrowser({}).get('browser_key')!.description ?? ''
  const offered = /use (.+), or a single character\./.exec(description)?.[1]?.split(', ') ?? []
  assert.ok(
    offered.length >= 10 && offered.includes('Enter'),
    `no key list parsed out of ${JSON.stringify(description)}`,
  )
  for (const name of offered) {
    assert.ok(namedKey(name), `browser_key offers ${JSON.stringify(name)} and ctx.browser has no such key`)
  }
  assert.deepEqual([...offered].sort(), [...KEY_NAMES].sort(), 'a key the tool never mentions is a key nobody presses')
})

test('a page saved as a PDF comes back as a sentence naming the file, not as an image', async () => {
  // #51: the PDF was an image part, which no model reads, and the transcript drew it as a broken image (#79).
  const tools = withBrowser({
    page: async () => ({ url: 'http://a.test/', title: 'Quarterly report' }),
    savePdf: async (options: { name?: string }) => ({ path: `/tmp/hd-pdf-x/${options.name}.pdf`, bytes: 12_345 }),
    pdf: async () => {
      throw new Error('a data URL is not how a page is saved')
    },
  })
  const parts = (await tools.get('browser_page')!.execute({ action: 'pdf' })) as { type: string; text?: string }[]
  assert.deepEqual(parts.map((part) => part.type), ['text'])
  assert.equal(
    parts[0]!.text,
    "Saved Quarterly report as a PDF (12.1kB) at '/tmp/hd-pdf-x/Quarterly report.pdf'. It's removed when the Browser plugin is turned off or HarnessDesk quits, so copy it somewhere to keep it.",
  )
})

test('the path in the sentence is a literal to a shell, whatever the page called itself (review of #187, round 2)', async () => {
  // In double quotes a backtick in the title ran as a command and a $ expanded.
  const title = "Fix `whoami` in $HOME's plan"
  const tools = withBrowser({
    page: async () => ({ url: 'http://a.test/', title }),
    savePdf: async (options: { name?: string }) => ({ path: `/tmp/hd-pdf-x/${options.name}.pdf`, bytes: 1_000 }),
    pdf: async () => {
      throw new Error('a data URL is not how a page is saved')
    },
  })
  const parts = (await tools.get('browser_page')!.execute({ action: 'pdf' })) as { type: string; text?: string }[]
  const quoted = /at ('(?:[^']|'\\'')*')\. It/.exec(parts[0]!.text ?? '')?.[1]
  assert.ok(quoted, parts[0]!.text ?? 'browser tool returned no text')
  assert.equal(spawnSync('/bin/sh', ['-c', `printf %s ${quoted}`], { encoding: 'utf8' }).stdout, `/tmp/hd-pdf-x/${title}.pdf`)
})


test('browser_open tells the agent where the person sees a local dev server', () => {
  const description = withBrowser({}).get('browser_open')!.description!
  assert.match(description, /HarnessDesk.*Browser pane/)
  assert.match(description, /local dev server/)
  assert.match(description, /console/)
})

test('every interaction with a picture accepts full, small and none', () => {
  const tools = withBrowser({})
  for (const name of ['open', 'screenshot', 'click', 'key', 'type', 'pointer', 'steps', 'fill', 'page']) {
    const properties = tools.get('browser_' + name)?.inputSchema?.properties
    assert.deepEqual((properties?.shot as { enum?: string[] })?.enum, ['full', 'small', 'none'], name)
  }
})

test('sign-in passes only the username and reports kinds and the resulting page', async () => {
  const tools = withBrowser({
    signIn: async (...args: unknown[]) => {
      assert.deepEqual(args, ['jane@acme.dev'])
      return { site: 'staging.acme.dev', username: args[0], filled: ['username', 'password'], password: 'fake password' }
    },
    page: async () => ({ title: 'Home', url: 'https://staging.acme.dev/' }),
  })
  const result = await tools.get('browser_sign_in')!.execute({ username: 'jane@acme.dev', site: 'example.com', shot: 'none' })
  assert.match(JSON.stringify(result), /username, password.*staging.acme.dev.*jane@acme.dev.*Home/)
  assert.doesNotMatch(JSON.stringify(result), /fake password/)
})
