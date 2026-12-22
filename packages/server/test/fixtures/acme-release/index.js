// A one-file ZIP containing build.txt ("42\n"), with a fixed timestamp.
const archive = new Uint8Array([
  80, 75, 3, 4, 20, 0, 0, 0, 0, 0, 0, 0, 33, 0, 49, 41, 134, 209, 3, 0,
  0, 0, 3, 0, 0, 0, 9, 0, 0, 0, 98, 117, 105, 108, 100, 46, 116, 120, 116, 52,
  50, 10, 80, 75, 1, 2, 20, 3, 20, 0, 0, 0, 0, 0, 0, 0, 33, 0, 49, 41,
  134, 209, 3, 0, 0, 0, 3, 0, 0, 0, 9, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 128, 1, 0, 0, 0, 0, 98, 117, 105, 108, 100, 46, 116, 120, 116, 80, 75, 5,
  6, 0, 0, 0, 0, 1, 0, 1, 0, 55, 0, 0, 0, 42, 0, 0, 0, 0, 0,
])

const source = `version: 2
name: Test release
budget: { rounds: 6, without-progress: 4 }
roles:
  archive: { kind: job, job: { plugin: acme-release, kind: archive, input: {} } }
  approve: { kind: consent, consent: { plugin: acme-release, action: upload-testing, for: upload, details: { build: { $ref: steps.archive.result.build } } } }
  upload: { kind: job, job: { plugin: acme-release, kind: upload, input: { build: { $ref: steps.archive.result.build }, archive: { $ref: steps.archive.result.archive } } } }
  notes: { kind: agent, uses: researcher }
seed: { role: archive, title: Archive build }
rules:
  - { on: archive, when: { every: [succeeded] }, then: { role: approve, title: Approve upload } }
  - { on: approve, when: { every: [yes] }, then: { role: upload, title: Upload for testing } }
  - { on: upload, when: { every: [succeeded] }, then: { role: notes, title: Report the receipt } }
complete: { notes: [gathered] }
`

export const plugin = {
  name: 'acme-release',
  apply(ctx) {
    ctx.jobs.define('archive', {
      title: 'Archive build',
      async run(_input, job) {
        job.progress(0.25, 'Packing build 42')
        const made = await job.artifacts.put({ name: 'acme-42.zip', bytes: archive, build: '42' })
        job.progress(1, 'Archived build 42')
        return { build: 42, archive: made.reference }
      },
    })
    ctx.jobs.define('upload', {
      title: 'Upload for testing', flowAction: 'upload-testing',
      inputSchema: { type: 'object', properties: { build: { type: 'integer' }, archive: { type: 'string' } }, required: ['build', 'archive'], additionalProperties: false },
      async run(input, job) {
        job.progress(0.5, 'Checking archive')
        if (!input.archive.startsWith('artifact:')) throw new Error('Expected an archive reference.')
        job.progress(1, 'Receipt ready')
        return { receipt: 'testing-42', archive: input.archive }
      },
    })
    ctx.flows.define('test-release', { source })
  },
}
