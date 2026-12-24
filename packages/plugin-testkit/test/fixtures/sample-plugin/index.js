/** One of each thing a plugin does, for the test kit's own tests. */

const text = (value) => ({ ok: true, content: [{ type: 'text', text: value }] })

export const plugin = {
  name: 'sample',
  inject: ['tools', 'fs', 'shell', 'http', 'ui', 'hooks', 'agents', 'commands'],
  apply(ctx) {
    const panel = (status) => ctx.ui.register({
      slot: 'sidebar.panel',
      label: 'Sample',
      component: 'hd.panel',
      data: {
        title: 'Sample',
        blocks: [
          { type: 'markdown', text: status },
          { type: 'actions', actions: [
            { label: 'Clear', command: 'clear' },
            { label: 'Publish', command: 'publish', argument: 'the cut' },
            { label: 'Draw', job: 'draw', input: { prompt: 'a lighthouse' } },
          ] },
        ],
      },
    })
    let unregister = panel('Not read yet')
    const show = (status) => {
      unregister()
      unregister = panel(status)
    }

    // One a person runs without being asked again, one that is a step of its own, and one its page may not ask for.
    ctx.commands.register({ name: 'clear', description: 'Clears the panel.', run: () => show('Nothing') })
    ctx.commands.register({
      name: 'publish',
      description: 'Publishes a build.',
      action: 'publish',
      run: (argument) => {
        show(`Published ${argument}`)
        void ctx.app.post('published', { build: argument })
      },
    })

    ctx.tools.register({
      name: 'sample_status',
      description: 'Reads the notes, the commit and the builder version, and shows them in the panel.',
      inputSchema: { type: 'object', properties: {} },
      async execute() {
        const notes = (await ctx.fs.read('notes.txt')).trim()
        const head = (await ctx.shell.run('git', ['rev-parse', '--short', 'HEAD'])).stdout.trim()
        const builder = await ctx.shell.run('builder', ['--version'])
        if (builder.exitCode !== 0) return { ok: false, error: `builder failed: ${builder.stderr.trim()}` }
        const status = `${notes} at ${head}, ${builder.stdout.trim()}`
        show(status)
        return text(status)
      },
    })

    ctx.tools.register({
      name: 'sample_write',
      description: 'Writes a file, which this plugin never asked to do.',
      inputSchema: { type: 'object', properties: {} },
      execute: async () => {
        await ctx.fs.write('notes.txt', 'changed')
        return text('written')
      },
    })

    ctx.tools.register({
      name: 'sample_fetch',
      description: 'Reaches a host this plugin never named.',
      inputSchema: { type: 'object', properties: {} },
      execute: async () => text(String((await ctx.http.fetch('https://acme.dev/')).status)),
    })

    ctx.tools.register({
      name: 'sample_publish',
      description: 'Publishes a build: a step that waits for the person.',
      inputSchema: { type: 'object', properties: { build: { type: 'string' } }, required: ['build'] },
      action: 'publish',
      execute: (args, _scope, consent) => text(`published ${args.build} (${consent?.mode ?? 'no say'})`),
    })

    ctx.tools.register({
      name: 'sample_ask',
      description: 'Asks another agent to review the notes.',
      inputSchema: { type: 'object', properties: {} },
      execute: async (_args, scope) => {
        const answer = await ctx.agents.ask({ agent: 'reviewer', question: 'Review notes.txt', context: null }, scope)
        return text(`${answer.agentName} says: ${answer.text}`)
      },
    })

    ctx.tools.register({
      name: 'sample_count',
      description: 'Counts how often it was asked, over every run of the plugin.',
      inputSchema: { type: 'object', properties: {} },
      execute: async () => {
        const count = ((await ctx.store.get('count')) ?? 0) + 1
        await ctx.store.set('count', count)
        return text(`asked ${count}`)
      },
    })

    ctx.hooks.register({
      event: 'preToolUse',
      match: ['sample_publish'],
      handle: (invocation) => invocation.arguments?.build === '0' ? { decision: 'deny', reason: 'Build 0 is never published.' } : undefined,
    })

    ctx.jobs.define('render', {
      title: 'Render',
      async run(input, job) {
        job.log(`rendering ${input.name}`)
        const run = await ctx.shell.run('builder', ['render', String(input.name)])
        if (run.exitCode !== 0) throw new Error(run.stderr.trim())
        const made = await job.artifacts.put({ name: `${input.name}.txt`, bytes: new TextEncoder().encode(run.stdout) })
        return { reference: made.reference }
      },
    })

    // A long program: in the job's own folder, with a setting of its own, and heard while it runs.
    ctx.jobs.define('export', {
      title: 'Export',
      async run(input, job) {
        const run = await ctx.programs.run('builder', ['export', String(input.name)], {
          cwd: job.workDir,
          env: { QUALITY: String(input.quality) },
          onOutput: (text) => job.log(text.trim()),
        })
        if (run.exitCode !== 0) throw new Error(run.stderr.trim())
        return { bytes: run.stdout.length }
      },
    })

    // Bytes from a service: fetched, and kept as they came.
    ctx.jobs.define('fetch', {
      title: 'Fetch',
      async run(input, job) {
        const answer = await ctx.binary.fetch(input.url, { method: 'POST', body: new Uint8Array(input.bytes), maxBytes: input.most })
        const made = await job.artifacts.put({ name: 'answer.bin', bytes: answer.bytes })
        return { status: answer.status, type: answer.headers['content-type'], reference: made.reference }
      },
    })

    // A service that takes a key: the host adds it, and the plugin never has it.
    const draw = async (prompt, artifacts) => {
      const answer = await ctx.binary.fetch('https://images.acme.dev/v1/draw', { method: 'POST', body: JSON.stringify({ prompt }), auth: { secret: 'images' } })
      if (answer.status !== 200) throw new Error(`the service answered ${answer.status}`)
      return (await artifacts.put({ name: 'drawing.png', mimeType: 'image/png', bytes: answer.bytes })).reference
    }
    ctx.jobs.define('draw', {
      title: 'Draw',
      run: async (input, job) => ({ reference: await draw(String(input.prompt), job.artifacts) }),
    })
    // The same, for its own page.
    ctx.app.onMessage('draw', async ({ prompt }) => {
      const { set } = await ctx.secrets.describe('images')
      if (!set) throw new Error('Enter the Images API key first.')
      return { reference: await draw(prompt, ctx.artifacts) }
    })

    // Bytes the plugin makes itself: into the job's own folder, then kept.
    ctx.jobs.define('pack', {
      title: 'Pack',
      async run(input, job) {
        const path = `${job.workDir}/out/${input.name}.bin`
        await ctx.fs.write(path, new Uint8Array(input.bytes), { folders: true })
        const { byteLength } = await ctx.files.read(path)
        const made = await job.artifacts.put({ name: `${input.name}.bin`, path })
        return { reference: made.reference, byteLength }
      },
    })
  },
}
