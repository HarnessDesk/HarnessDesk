import assert from 'node:assert/strict'
import { test } from 'node:test'

import type * as Host from '@harnessdesk/cordis-host'

import type { HarnessContext, HarnessPluginModule, PluginApiVersion, PluginManifestFile } from '../index.js'

/*
 * Compiling this file is most of the test. The package's one declaration file
 * is checked in full here (the package turns `skipLibCheck` off), and a plugin
 * typed against it, as an author outside this repository types one, has to
 * compile. `pnpm plugin-api --check` holds each line of it to the report.
 */

const sample: HarnessPluginModule<{ greeting: string }> = {
  name: 'sample',
  inject: ['tools', 'fs', 'shell'],
  apply(ctx: HarnessContext, config) {
    ctx.tools.register({
      name: 'sample_read',
      description: 'Reads a file and the commit it is at.',
      inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
      async execute(args) {
        const { path } = args as { path: string }
        const text = await ctx.fs.read(path)
        const head = await ctx.shell.run('git', ['rev-parse', 'HEAD'])
        return { ok: true, content: `${config.greeting}: ${text} at ${head.stdout.trim()}` }
      },
    })
    ctx.jobs.define('render', {
      title: 'Render',
      async run(_input, job) {
        job.log(`rendering in ${job.workDir}`)
        const made = await job.artifacts.put({ name: 'out.txt', kind: 'document', bytes: new TextEncoder().encode('done') })
        return { reference: made.reference }
      },
    })
  },
}

const manifest: PluginManifestFile = {
  id: 'sample', name: 'Sample', version: '1.0.0', main: './index.js',
  engines: { harnessdesk: '^1.3' },
  permissions: { workspace: { read: true }, shell: true },
  proposedApi: ['jobs', 'consent'],
  actions: [{ id: 'publish', sentence: 'Publish {build}', undoable: false }],
}

// A manifest carries no ids, so it is the host's type exactly, both ways.
const toHost: Host.PluginManifestFile = manifest
const fromHost: PluginManifestFile = toHost

// The version is a literal type, `major.minor.patch`, so a range can be checked against it.
const versioned: PluginApiVersion extends `${number}.${number}.${number}` ? true : false = true

test('a plugin and its manifest type against the package', () => {
  assert.equal(sample.name, fromHost.id)
  assert.equal(versioned, true)
})
