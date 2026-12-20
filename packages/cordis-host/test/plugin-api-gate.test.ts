import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { PLUGIN_API_VERSION } from '../src/index.js'

/**
 * The plugin API gate (`script/plugin-api-report.mjs`): the surface read out
 * of a small program of its own, the step each kind of change needs, and the
 * refusals `--check` and `pnpm plugin-api` give when the version does not
 * take that step.
 */

interface Entry { readonly path: string; readonly line: string; readonly shape: string; readonly deprecated?: boolean }
interface SurfaceRecord { readonly digest: string; readonly entries: Readonly<Record<string, string>> }
interface History { readonly versions: readonly { readonly version: string; readonly digest: string; readonly entries: Readonly<Record<string, string>> }[] }
type Step = 'major' | 'minor' | 'none'
interface Gate {
  readonly REPORT: string
  readonly HISTORY: string
  readSurface(root: string, options: object): { stable: Entry[]; proposed: Entry[] }
  recordOf(entries: readonly Entry[]): SurfaceRecord
  diffSurfaces(before: SurfaceRecord['entries'], after: SurfaceRecord['entries']): { added: string[]; removed: string[]; changed: string[]; step: Step }
  checkSurface(input: { version: string; record: SurfaceRecord; history: History; report: string | null; expectedReport: string }): string[]
  recordVersion(history: History, version: string, record: SurfaceRecord, options?: { replaceable?: (version: string) => boolean }): { history: History; recorded: boolean }
  renderReport(input: { version: string; stable: readonly Entry[]; proposed: readonly Entry[] }): string
}

const repo = fileURLToPath(new URL('../../../../', import.meta.url))
const gate = (await import(new URL('script/plugin-api-report.mjs', `file://${repo}`).href)) as Gate

/** A plugin API in miniature: a context with one service, and one proposal. */
const PROGRAM = {
  'src/context.ts': `
import type { ProposedApis } from './proposals.js'
export interface Tools {
  register(name: string, run: (input: string) => Promise<string>): void
}
export interface HarnessContext extends ProposedApis {
  readonly tools: Tools
}`,
  'src/proposals.ts': `
export interface Jobs { run(name: string): Promise<void> }
export interface ProposedApis { readonly jobs?: Jobs }`,
}

const surfaceOf = async (files: Record<string, string>) => {
  const root = await mkdtemp(join(tmpdir(), 'plugin-api-'))
  try {
    for (const [file, text] of Object.entries(files)) {
      await mkdir(join(root, 'src'), { recursive: true })
      await writeFile(join(root, file), text)
    }
    return gate.readSurface(root, {
      roots: [{ file: 'src/context.ts', name: 'HarnessContext' }],
      proposed: { file: 'src/proposals.ts', name: 'ProposedApis' },
      own: ['src'],
      sources: {},
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

/** The program with `context.ts` edited. */
const edited = (from: string, to: string) => {
  assert.ok(PROGRAM['src/context.ts'].includes(from), `the fixture says ${from}`)
  return { ...PROGRAM, 'src/context.ts': PROGRAM['src/context.ts'].replace(from, to) }
}

const historyOf = (...versions: [string, SurfaceRecord][]): History => ({
  versions: versions.map(([version, record]) => ({ version, ...record })),
})

test('the surface is one line per member, and a proposal is reported apart from it', async () => {
  const { stable, proposed } = await surfaceOf(PROGRAM)
  assert.deepEqual(stable.map((entry) => entry.line), [
    'HarnessContext: interface',
    'readonly HarnessContext.tools: Tools',
    'Tools: interface',
    'Tools.register: (name: string, run: (input: string) => Promise<string>) => void',
  ])
  assert.deepEqual(proposed.map((entry) => entry.line), [
    'readonly HarnessContext.jobs?: Jobs',
    'Jobs: interface',
    'Jobs.run: (name: string) => Promise<void>',
  ], 'a proposal and the types only it reaches are outside the version')
  const report = gate.renderReport({ version: '1.0.0', stable, proposed })
  assert.match(report, /^Version 1\.0\.0\./m)
  assert.ok(report.indexOf('## Proposed') > report.indexOf('readonly HarnessContext.tools: Tools'))
})

test('each kind of change needs the step it says', async () => {
  const base = gate.recordOf((await surfaceOf(PROGRAM)).stable)
  const step = async (files: Record<string, string>) => gate.diffSurfaces(base.entries, gate.recordOf((await surfaceOf(files)).stable).entries)

  const renamed = await step(edited('run: (input: string)', 'handler: (text: string)'))
  assert.equal(renamed.step, 'none', 'a parameter name is not something a plugin depends on')

  const added = await step(edited('void\n}', 'void\n  list(): readonly string[]\n}'))
  assert.equal(added.step, 'minor')
  assert.deepEqual(added.added, ['Tools.list'])

  const removed = await step(edited('  readonly tools: Tools\n', ''))
  assert.equal(removed.step, 'major')
  assert.deepEqual(removed.removed, ['HarnessContext.tools', 'Tools', 'Tools.register'], 'a type only the removed member reached goes with it')

  const changed = await step(edited('Promise<string>', 'Promise<number>'))
  assert.equal(changed.step, 'major')
  assert.deepEqual(changed.changed, ['Tools.register'])

  const writable = await step(edited('readonly tools', 'tools'))
  assert.equal(writable.step, 'major', 'readonly is part of what a plugin was promised')

  const deprecated = await step(edited('  readonly tools', '  /** @deprecated Use ctx.registry. */\n  readonly tools'))
  assert.equal(deprecated.step, 'minor', 'a deprecated member is still there')
  assert.deepEqual(deprecated.added, ['HarnessContext.tools @deprecated'])

  const proposal = await step({ ...PROGRAM, 'src/proposals.ts': PROGRAM['src/proposals.ts'].replace('Promise<void>', 'Promise<boolean>') })
  assert.equal(proposal.step, 'none', 'a proposal can change in any release')
})

test('a changed surface without a version step is refused, and the refusal names the version to set', async () => {
  const before = gate.recordOf((await surfaceOf(PROGRAM)).stable)
  const surface = await surfaceOf(edited('  readonly tools: Tools\n', ''))
  const after = gate.recordOf(surface.stable)
  const report = gate.renderReport({ version: '1.0.0', ...surface })
  const problems = gate.checkSurface({ version: '1.0.0', record: after, history: historyOf(['1.0.0', before]), report, expectedReport: report })
  assert.equal(problems.length, 1)
  assert.match(problems[0]!, /changed, but PLUGIN_API_VERSION is still 1\.0\.0/)
  assert.match(problems[0]!, /set PLUGIN_API_VERSION in packages\/cordis-host\/src\/plugin-api\.ts to 2\.0\.0, then run `pnpm plugin-api`/)
  assert.match(problems[0]!, /removed {2}HarnessContext\.tools/)

  assert.throws(() => gate.recordVersion(historyOf(['1.0.0', before]), '1.0.0', after),
    /1\.0\.0 is already recorded\. The change needs a major step.*to 2\.0\.0/s,
    'pnpm plugin-api will not record a new surface under a version plugins were checked against')
})

test('an addition recorded as a patch step is refused', async () => {
  const before = gate.recordOf((await surfaceOf(PROGRAM)).stable)
  const after = gate.recordOf((await surfaceOf(edited('void\n}', 'void\n  list(): readonly string[]\n}'))).stable)
  assert.throws(() => gate.recordVersion(historyOf(['1.0.0', before]), '1.0.1', after), /1\.0\.0 → 1\.0\.1 is too small a step.*at least a minor step.*to 1\.1\.0/s)
  const problems = gate.checkSurface({ version: '1.0.1', record: after, history: historyOf(['1.0.0', before], ['1.0.1', after]), report: null, expectedReport: '' })
  assert.ok(problems.some((problem) => /1\.0\.0 → 1\.0\.1 is too small a step.*the version after 1\.0\.0 is 1\.1\.0/s.test(problem)), problems.join('\n'))
  assert.deepEqual(gate.recordVersion(historyOf(['1.0.0', before]), '1.1.0', after).history.versions.map((one) => one.version), ['1.0.0', '1.1.0'])
})

test('a removal recorded as a minor step is refused', async () => {
  const before = gate.recordOf((await surfaceOf(PROGRAM)).stable)
  const after = gate.recordOf((await surfaceOf(edited('  readonly tools: Tools\n', ''))).stable)
  assert.throws(() => gate.recordVersion(historyOf(['1.0.0', before]), '1.1.0', after), /1\.0\.0 → 1\.1\.0 is too small a step.*a major step.*to 2\.0\.0/s)
  const problems = gate.checkSurface({ version: '1.1.0', record: after, history: historyOf(['1.0.0', before], ['1.1.0', after]), report: null, expectedReport: '' })
  assert.ok(problems.some((problem) => /1\.0\.0 → 1\.1\.0 is too small a step.*2\.0\.0/s.test(problem)), problems.join('\n'))
  assert.equal(gate.recordVersion(historyOf(['1.0.0', before]), '2.0.0', after).recorded, true)
})

test('a version this branch added may be recorded again; the baseline and an upstream one may not', async () => {
  const one = gate.recordOf((await surfaceOf(PROGRAM)).stable)
  const two = gate.recordOf((await surfaceOf(edited('void\n}', 'void\n  list(): readonly string[]\n}'))).stable)
  const three = gate.recordOf((await surfaceOf(edited('void\n}', 'void\n  list(): readonly string[]\n  count(): number\n}'))).stable)
  const branch = () => true

  const again = gate.recordVersion(historyOf(['1.0.0', one], ['1.1.0', two]), '1.1.0', three, { replaceable: branch })
  assert.equal(again.history.versions.at(-1)?.digest, three.digest)
  assert.throws(() => gate.recordVersion(historyOf(['1.0.0', one], ['1.1.0', two]), '1.1.0', three), /1\.1\.0 is already recorded.*to 1\.2\.0/s)
  assert.throws(() => gate.recordVersion(historyOf(['1.0.0', one]), '1.0.0', two, { replaceable: branch }), /1\.0\.0 is already recorded/)
  assert.equal(gate.recordVersion(historyOf(['1.0.0', one]), '1.0.0', one).recorded, false, 'an unchanged surface records nothing')
})

test('a stale report, a report for another version, and a hand-edited history are each refused', async () => {
  const surface = await surfaceOf(PROGRAM)
  const record = gate.recordOf(surface.stable)
  const report = gate.renderReport({ version: '1.0.0', ...surface })
  const check = (overrides: Partial<Parameters<Gate['checkSurface']>[0]>) =>
    gate.checkSurface({ version: '1.0.0', record, history: historyOf(['1.0.0', record]), report, expectedReport: report, ...overrides })

  assert.deepEqual(check({}), [])
  assert.match(check({ report: report.replace('Tools.register', 'Tools.regist') }).join('\n'), /does not match the sources\. Run `pnpm plugin-api`/)
  assert.match(check({ report: report.replace('Version 1.0.0', 'Version 0.9.0') }).join('\n'), /is the report for 0\.9\.0, and PLUGIN_API_VERSION is 1\.0\.0/)
  assert.match(check({ report: null }).join('\n'), /is missing/)
  assert.match(check({ version: '1.2.0' }).join('\n'), /PLUGIN_API_VERSION is 1\.2\.0, which .* does not record\. Run `pnpm plugin-api`/)
  const tampered = { versions: [{ version: '1.0.0', digest: record.digest, entries: { ...record.entries, 'Tools.extra': '0'.repeat(16) } }] }
  assert.match(check({ history: tampered }).join('\n'), /digest that does not match its entries/)
})

test('the checked-in report and history are for PLUGIN_API_VERSION', async () => {
  const report = await readFile(join(repo, gate.REPORT), 'utf8')
  const history = JSON.parse(await readFile(join(repo, gate.HISTORY), 'utf8')) as History
  assert.match(report, new RegExp(`^Version ${PLUGIN_API_VERSION.replaceAll('.', '\\.')}\\.`, 'm'))
  assert.equal(history.versions.at(-1)?.version, PLUGIN_API_VERSION)
  assert.equal(history.versions[0]?.version, '1.0.0', 'the baseline is the surface before the version was checked')
  assert.ok(report.includes('readonly PluginManifestFile.proposedApi?: readonly string[]'))
})
