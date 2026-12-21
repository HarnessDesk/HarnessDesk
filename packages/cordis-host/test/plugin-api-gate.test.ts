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
interface History { readonly format?: number; readonly versions: readonly { readonly version: string; readonly digest: string; readonly entries: Readonly<Record<string, string>> }[] }
type Step = 'major' | 'minor' | 'none'
interface Diff { added: string[]; removed: string[]; changed: string[]; required: string[]; compatible: { path: string; rule: string; reason: string }[]; step: Step }
type Direction = 'input' | 'read' | 'both' | 'fixed'
interface Gate {
  readonly REPORT: string
  readonly HISTORY: string
  readonly FORMAT: number
  readSurface(root: string, options: object): { stable: Entry[]; proposed: Entry[] }
  recordOf(entries: readonly Entry[]): SurfaceRecord
  digestOf(entries: SurfaceRecord['entries']): string
  diffSurfaces(before: SurfaceRecord['entries'], after: SurfaceRecord['entries']): Diff
  compatibleChange(path: string, before: string, after: string, direction?: Direction): { rule: string; reason: string } | null
  directions(entries: SurfaceRecord['entries']): Record<string, Direction>
  lastStepReport(history: History): string
  checkSurface(input: { version: string; record: SurfaceRecord; history: History; report: string | null; expectedReport: string; guide?: (version: string) => string | null }): string[]
  guidePath(version: string): string
  writeGuides(root: string, history: History): string[]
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

const surfaceOf = async (files: Record<string, string>, roots = [{ file: 'src/context.ts', name: 'HarnessContext' }]) => {
  const root = await mkdtemp(join(tmpdir(), 'plugin-api-'))
  try {
    for (const [file, text] of Object.entries(files)) {
      await mkdir(join(root, 'src'), { recursive: true })
      await writeFile(join(root, file), text)
    }
    return gate.readSurface(root, {
      roots,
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
  format: 2,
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
  assert.match(problems[0]!, /removed +HarnessContext\.tools/)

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
  const tampered = { format: 2, versions: [{ version: '1.0.0', digest: record.digest, entries: { ...record.entries, 'Tools.extra': 'Tools.extra: string' } }] }
  assert.match(check({ history: tampered }).join('\n'), /digest that does not match its entries/)
  const hashed = { format: 2, versions: [{ version: '1.0.0', digest: record.digest, entries: { ...record.entries, 'Tools.register': '0'.repeat(16) } }] }
  assert.match(check({ history: hashed }).join('\n'), /records 1\.0\.0 with a line that is not the text of its member \(Tools\.register\)/)
  const unmarked = { versions: historyOf(['1.0.0', record]).versions }
  assert.deepEqual(check({ history: unmarked }), [`${gate.HISTORY} is not in format 2, which records each line's text. The file is written by \`pnpm plugin-api\`; restore it rather than editing it.`])
  assert.throws(() => gate.recordVersion(unmarked, '1.0.0', record), /is not in format 2/, 'pnpm plugin-api reads no other format either')
})

/**
 * A second miniature, for the changes that break no plugin: a context a
 * plugin reads and a manifest it writes, a union of object types (as
 * `PluginSource` is) that both reach, a spec a plugin hands the host with a
 * method the host calls (as `ToolSpec.execute` is), methods a plugin calls,
 * records, and a type used inside a generic of our own.
 */
const SHAPES = {
  'src/context.ts': `
import type { ProposedApis } from './proposals.js'
export type Source = { readonly kind: 'builtin' } | { readonly kind: 'npm'; readonly specifier: string }
export interface Consent { readonly granted: boolean }
export interface ToolSpec {
  readonly name: string
  execute(args: never, scope: string): unknown
}
export interface Tools {
  register(spec: ToolSpec): void
  sources(filter?: string): readonly Source[]
}
export interface HarnessContext extends ProposedApis {
  readonly tools: Tools
  readonly names: readonly string[]
}
export interface Options { readonly depth?: number }
export interface Box<T> { readonly value: T }
export interface PluginManifestFile {
  readonly id: string
  readonly secrets?: readonly string[]
  readonly mode?: 'fast' | 'slow'
  readonly source?: Source
  readonly labels?: Record<'a', string>
  readonly limits?: Record<string, 'low' | 'high'>
  readonly box?: Box<Options>
}`,
  'src/proposals.ts': 'export interface ProposedApis {}',
}
const SHAPE_ROOTS = [{ file: 'src/context.ts', name: 'HarnessContext' }, { file: 'src/context.ts', name: 'PluginManifestFile' }]

const shapesEdited = (...edits: [string, string][]) => {
  let text = SHAPES['src/context.ts']
  for (const [from, to] of edits) {
    assert.ok(text.includes(from), `the fixture says ${from}`)
    text = text.replace(from, to)
  }
  return { ...SHAPES, 'src/context.ts': text }
}
const shapesBase = async () => gate.recordOf((await surfaceOf(SHAPES, SHAPE_ROOTS)).stable)
const shapesDiff = async (base: SurfaceRecord, ...edits: [string, string][]) =>
  gate.diffSurfaces(base.entries, gate.recordOf((await surfaceOf(shapesEdited(...edits), SHAPE_ROOTS)).stable).entries)

const NPM = "{ readonly kind: 'npm'; readonly specifier: string }"
const EXECUTE = 'execute(args: never, scope: string): unknown'

test('which way a value goes is read from the lines: what a plugin writes, what it reads, and what it does both with', async () => {
  const directions = gate.directions((await shapesBase()).entries)
  assert.equal(directions['PluginManifestFile.secrets'], 'input', 'the manifest is written by the plugin')
  assert.equal(directions['ToolSpec.name'], 'input', 'a spec the plugin hands to a method it calls')
  assert.equal(directions['HarnessContext.names'], 'read')
  assert.equal(directions['Tools.sources'], 'read')
  assert.equal(directions['Source'], 'both', 'the manifest names it, and the plugin reads a list of them')
  assert.equal(directions['Options.depth'], 'fixed', 'a generic of our own may use its argument in any way, so its exact shape matters')
  assert.equal(directions['Box.value'], 'input')
})

test('a line that only gains optional properties or trailing optional parameters is a minor step; any other change is major', async () => {
  const base = await shapesBase()
  const diff = (...edits: [string, string][]) => shapesDiff(base, ...edits)

  const optionalProperty = await diff([NPM, "{ readonly kind: 'npm'; readonly specifier: string; readonly version?: string; readonly integrity?: string }"])
  assert.equal(optionalProperty.step, 'minor', 'an optional property added')
  assert.deepEqual(optionalProperty.changed, [])
  assert.deepEqual(optionalProperty.compatible, [{
    path: 'Source',
    rule: 'optional addition',
    reason: 'adds optional properties readonly integrity?: string, readonly version?: string to { readonly kind: "npm"; … }',
  }])

  const requiredProperty = await diff([NPM, "{ readonly kind: 'npm'; readonly specifier: string; readonly version: string }"])
  assert.equal(requiredProperty.step, 'major', 'a required property added')
  assert.deepEqual(requiredProperty.changed, ['Source'])
  assert.deepEqual(requiredProperty.compatible, [])

  const removedProperty = await diff([NPM, "{ readonly kind: 'npm' }"])
  assert.equal(removedProperty.step, 'major', 'a property removed')
  assert.deepEqual(removedProperty.changed, ['Source'])

  const changedType = await diff([NPM, "{ readonly kind: 'npm'; readonly specifier: number }"])
  assert.equal(changedType.step, 'major', 'a property whose type changed')
  assert.deepEqual(changedType.changed, ['Source'])

  const addedAndChanged = await diff([NPM, "{ readonly kind: 'npm'; readonly specifier: number; readonly version?: string }"])
  assert.equal(addedAndChanged.step, 'major', 'an optional property does not excuse a change beside it')
  assert.deepEqual(addedAndChanged.compatible, [])

  const optionalParameter = await diff([EXECUTE, 'execute(args: never, scope: string, consent?: Consent): unknown'])
  assert.equal(optionalParameter.step, 'minor', 'an optional trailing parameter added')
  assert.deepEqual(optionalParameter.compatible, [{ path: 'ToolSpec.execute', rule: 'optional addition', reason: 'adds optional trailing parameter 3 (Consent)' }])
  assert.deepEqual(optionalParameter.added, ['Consent', 'Consent.granted'], 'the type it brings is added beside it')

  const requiredParameter = await diff([EXECUTE, 'execute(args: never, scope: string, consent: Consent): unknown'])
  assert.equal(requiredParameter.step, 'major', 'a required parameter added')
  assert.deepEqual(requiredParameter.changed, ['ToolSpec.execute'])

  const inserted = await diff(['sources(filter?: string)', 'sources(limit?: number, filter?: string)'])
  assert.equal(inserted.step, 'major', 'an optional parameter inserted before an existing one')
  assert.deepEqual(inserted.changed, ['Tools.sources'])

  const returned = await diff(['readonly Source[]\n', 'readonly Source[] | undefined\n'])
  assert.equal(returned.step, 'major', 'a return type that changed')

  const nested = await diff(['register(spec: ToolSpec): void', 'register(spec: ToolSpec, options?: { readonly replace?: boolean }): void'])
  assert.equal(nested.step, 'minor')
  assert.deepEqual(nested.compatible, [{ path: 'Tools.register', rule: 'optional addition', reason: 'adds optional trailing parameter 2 ({ readonly replace?: boolean })' }])

  const both = await diff([NPM, "{ readonly kind: 'npm'; readonly specifier: string; readonly version?: string }"], [EXECUTE, 'execute(args: never, scope: string, consent?: Consent): unknown'])
  assert.deepEqual(both.compatible.map((one) => one.path), ['Source', 'ToolSpec.execute'])
  assert.equal(both.step, 'minor')
})

test('a type a plugin writes may come to accept more as a minor step; one it reads may not, and nothing may come to accept less', async () => {
  const base = await shapesBase()
  const diff = (...edits: [string, string][]) => shapesDiff(base, ...edits)

  const list = await diff(['secrets?: readonly string[]', 'secrets?: readonly (string | { readonly name: string })[]'])
  assert.equal(list.step, 'minor', 'every manifest that was valid still is')
  assert.deepEqual(list.compatible, [{ path: 'PluginManifestFile.secrets', rule: 'wider input', reason: 'accepts { readonly name: string } as well' }])

  const union = await diff(["'fast' | 'slow'", "'fast' | 'slow' | 'later'"])
  assert.equal(union.step, 'minor')
  assert.deepEqual(union.compatible, [{ path: 'PluginManifestFile.mode', rule: 'wider input', reason: 'accepts "later" as well' }])

  const leftOut = await diff(['readonly id: string', 'readonly id?: string'])
  assert.equal(leftOut.step, 'minor', 'a manifest field that may now be left out')
  assert.deepEqual(leftOut.compatible, [{ path: 'PluginManifestFile.id', rule: 'wider input', reason: 'lets id be left out' }])

  const argument = await diff(['sources(filter?: string)', 'sources(filter?: string | RegExp)'])
  assert.equal(argument.step, 'minor', 'an argument a plugin passes to a method it calls is written by the plugin')
  assert.deepEqual(argument.compatible, [{ path: 'Tools.sources', rule: 'wider input', reason: 'accepts RegExp as well' }])

  const narrowed = await diff(["'fast' | 'slow'", "'fast'"])
  assert.equal(narrowed.step, 'major', 'a manifest that said slow is no longer valid')
  assert.deepEqual(narrowed.changed, ['PluginManifestFile.mode'])

  const required = await diff(['readonly mode?:', 'readonly mode:'])
  assert.equal(required.step, 'major', 'a field that became required accepts less')

  const replaced = await diff(['secrets?: readonly string[]', 'secrets?: readonly number[]'])
  assert.equal(replaced.step, 'major')

  const read = await diff(['names: readonly string[]', 'names: readonly (string | number)[]'])
  assert.equal(read.step, 'major', 'a type a plugin reads is a change when it widens: the plugin may meet a value it never handled')
  assert.deepEqual(read.compatible, [])

  const handed = await diff([EXECUTE, 'execute(args: never, scope: string | number): unknown'])
  assert.equal(handed.step, 'major', 'what the host passes to a method a plugin implements is read by the plugin')

  const shared = await diff(["{ readonly kind: 'builtin' } |", "{ readonly kind: 'builtin' } | { readonly kind: 'local'; readonly path: string } |"])
  assert.equal(shared.step, 'major', 'a type a plugin both writes and reads does not widen')
  assert.deepEqual(shared.changed, ['Source'])

  const recordValue = await diff(["Record<string, 'low' | 'high'>", "Record<string, 'low' | 'high' | 'max'>"])
  assert.equal(recordValue.step, 'minor', "a record's values go the way the record does")
  assert.deepEqual(recordValue.compatible, [{ path: 'PluginManifestFile.limits', rule: 'wider input', reason: 'accepts "max" as well' }])

  const recordKey = await diff(["Record<'a', string>", "Record<'a' | 'b', string>"])
  assert.equal(recordKey.step, 'major', 'a key added to a record is a property every manifest must now have')
  assert.deepEqual(recordKey.required, ['PluginManifestFile.labels.b'])

  const keyed = gate.compatibleChange('A.b', 'readonly A.b: Record<string, number>', 'readonly A.b: Record<number | string, number>', 'input')
  assert.equal(keyed, null, "a record's keys are never widened")

  const boxed = await diff(['readonly depth?: number', 'readonly depth?: number | string'])
  assert.equal(boxed.step, 'major', 'a type inside a generic of our own does not widen')
  assert.deepEqual(boxed.changed, ['Options.depth'])
})

test('a member added to a type a plugin writes is a major step unless it is optional', async () => {
  const base = await shapesBase()
  const diff = (...edits: [string, string][]) => shapesDiff(base, ...edits)

  const required = await diff(['  readonly name: string\n', '  readonly name: string\n  readonly title: string\n'])
  assert.equal(required.step, 'major', 'every spec a plugin hands over now lacks it')
  assert.deepEqual(required.required, ['ToolSpec.title'])
  assert.deepEqual(required.added, [])
  const titled = gate.recordOf((await surfaceOf(shapesEdited(['  readonly name: string\n', '  readonly name: string\n  readonly title: string\n']), SHAPE_ROOTS)).stable)
  assert.throws(() => gate.recordVersion(historyOf(['1.0.0', base]), '1.1.0', titled),
    /1\.0\.0 → 1\.1\.0 is too small a step\. The change needs a major step: .*a member a plugin writes now has to be supplied.*to 2\.0\.0.*required {4}ToolSpec\.title/s)

  const optional = await diff(['  readonly name: string\n', '  readonly name: string\n  readonly title?: string\n'])
  assert.equal(optional.step, 'minor')
  assert.deepEqual(optional.added, ['ToolSpec.title'])
  assert.deepEqual(optional.required, [])

  const read = await diff(['  readonly names: readonly string[]\n', '  readonly names: readonly string[]\n  readonly count: number\n'])
  assert.equal(read.step, 'minor', 'a plugin only reads ctx, so the host is the one to supply it')
  assert.deepEqual(read.added, ['HarnessContext.count'])

  const fixed = await diff(['readonly depth?: number', 'readonly depth?: number; readonly width?: number'])
  assert.equal(fixed.step, 'major', 'where the exact shape matters, even an optional member is a change')
  assert.deepEqual(fixed.required, ['Options.width'])

  const grouped = await diff(["readonly labels?: Record<'a', string>", "readonly labels?: Record<'a', string>\n  readonly extra?: { readonly name: string }"])
  assert.equal(grouped.step, 'minor', 'a required member of a new optional group is not required of anyone who leaves the group out')
  assert.deepEqual(grouped.added, ['PluginManifestFile.extra', 'PluginManifestFile.extra.name'])
})

test('only the text of the line decides, and anything the rules do not know is a change', () => {
  const minor = (path: string, before: string, after: string, direction?: Direction) => gate.compatibleChange(path, before, after, direction)?.reason ?? null
  assert.equal(minor('A.b', 'readonly A.b: (_: string) => void', 'A.b: (_: string, _?: number) => void'), null, 'readonly dropped')
  assert.equal(minor('A.b', 'A.b: (_: string) => void', 'A.b?: (_: string, _?: number) => void'), null, 'made optional, where the plugin may read it')
  assert.equal(minor('A.b', 'A.b: (..._: string[]) => void', 'A.b: (..._: string[], _?: number) => void'), null, 'after a rest parameter')
  assert.equal(minor('A.b', 'A.b: (_: string) => void', 'A.b: (_: string, ..._: number[]) => void'), null, 'a rest parameter is not an optional one')
  assert.equal(minor('A.b', 'A.b: <T>(_: T) => void', 'A.b: <T extends string>(_: T, _?: number) => void'), null, 'a type parameter changed')
  assert.equal(minor('A.b', 'A.b: "a" | { x: string }', 'A.b: "a" | "b" | { x: string; y?: string }'), null, 'a union member added, where the plugin may read it')
  assert.equal(minor('A.b', 'A.b: Box<string>', 'A.b: Box<string | number>', 'input'), null, "a generic whose argument's direction is unknown")
  assert.equal(minor('A', 'A: interface', 'A: interface<T>'), null)
  assert.equal(minor('A.b', 'A.b: {…}', 'A.b: string'), null)
  assert.equal(minor('A.b', '0123456789abcdef', 'A.b: string'), null, 'a format 1 hash is not a line')
  assert.equal(minor('A.b', 'A.b: Promise<{ x: string }>', 'A.b: Promise<{ x: string; y?: number }>'), 'adds optional property y?: number to { x: string }')
  assert.equal(minor('A', 'A: type<T> = { x: T } | null', 'A: type<T> = { x: T; y?: T } | null'), 'adds optional property y?: T to { x: T }')
  assert.equal(minor('A', 'A: type<T> = { x: T }', 'A: type<T, U> = { x: T; y?: U }'), null, 'its type parameters changed')
  assert.equal(minor('A.b', 'A.b: Promise<string>', 'A.b: Promise<string | number>', 'input'), 'accepts number as well')
  assert.equal(minor('A.b', 'readonly A.b: {…}', 'readonly A.b?: {…}', 'input'), 'lets b be left out', 'a group a plugin writes may become optional')
  assert.equal(minor('A.b', 'readonly A.b: {…}', 'readonly A.b?: {…}', 'read'), null, 'one it reads may not')
  assert.equal(minor('A.b', 'readonly A.b?: string', 'readonly A.b: string', 'input'), null, 'nor may anything become required')
  assert.deepEqual(gate.compatibleChange('A.b', 'A.b: { x: string } | "a"', 'A.b: { x: string; y?: string } | "a" | "b"', 'input'),
    { rule: 'optional addition and wider input', reason: 'adds optional property y?: string to { x: string }; accepts "b" as well' })
})

test('a compatible change still needs its step, and both commands say which lines they counted, by which rule and why', async () => {
  const before = await shapesBase()
  const surface = await surfaceOf(shapesEdited([EXECUTE, 'execute(args: never, scope: string, consent?: Consent): unknown'], ["'fast' | 'slow'", "'fast' | 'slow' | 'later'"]), SHAPE_ROOTS)
  const after = gate.recordOf(surface.stable)
  const report = gate.renderReport({ version: '1.0.0', ...surface })

  const unstepped = gate.checkSurface({ version: '1.0.0', record: after, history: historyOf(['1.0.0', before]), report, expectedReport: report })
  assert.equal(unstepped.length, 1)
  assert.match(unstepped[0]!, /needs at least a minor step: lines were only added, or changed in a way no plugin depends on: set PLUGIN_API_VERSION .* to 1\.1\.0/)
  assert.match(unstepped[0]!, /compatible {2}PluginManifestFile\.mode \(wider input\): accepts "later" as well/)
  assert.match(unstepped[0]!, /compatible {2}ToolSpec\.execute \(optional addition\): adds optional trailing parameter 3 \(Consent\)/)

  assert.throws(() => gate.recordVersion(historyOf(['1.0.0', before]), '1.0.1', after), /1\.0\.0 → 1\.0\.1 is too small a step/)
  const recorded = gate.recordVersion(historyOf(['1.0.0', before]), '1.1.0', after)
  assert.equal(recorded.history.format, 2)
  assert.equal(gate.lastStepReport(recorded.history), [
    '1.0.0 → 1.1.0 counts 2 changed lines as compatible, a minor step:',
    '  PluginManifestFile.mode (wider input): accepts "later" as well',
    '  ToolSpec.execute (optional addition): adds optional trailing parameter 3 (Consent)',
  ].join('\n'))
  const stepped = gate.renderReport({ version: '1.1.0', ...surface })
  assert.deepEqual(gate.checkSurface({ version: '1.1.0', record: after, history: recorded.history, report: stepped, expectedReport: stepped }), [])
  const onlyAdded = gate.recordOf((await surfaceOf(shapesEdited(['  readonly name: string\n', '  readonly name: string\n  readonly title?: string\n']), SHAPE_ROOTS)).stable)
  assert.equal(gate.lastStepReport(historyOf(['1.0.0', before], ['1.1.0', onlyAdded])), '', 'a step that only added lines counted nothing as compatible')
})

/**
 * A major step for the upgrade guides: `Tools.sources` changed, `Tools.register`
 * gone with the `ToolSpec` only it named, and a manifest field now required.
 */
const majorStep = async () => {
  const before = await shapesBase()
  const surface = await surfaceOf(shapesEdited(
    ['  register(spec: ToolSpec): void\n', ''],
    ['readonly Source[]\n', 'Promise<readonly Source[]>\n'],
    ['  readonly id: string\n', '  readonly id: string\n  readonly title: string\n'],
  ), SHAPE_ROOTS)
  const record = gate.recordOf(surface.stable)
  const history = historyOf(['1.4.0', before], ['2.0.0', record])
  const report = gate.renderReport({ version: '2.0.0', ...surface })
  return { history, check: (guide?: string) => gate.checkSurface({ version: '2.0.0', record, history, report, expectedReport: report, guide: (version) => (version === '2.0.0' ? guide ?? null : null) }) }
}

/** The skeleton `pnpm plugin-api` writes for a history, from a folder of its own. */
const skeletonOf = async (history: History) => {
  const root = await mkdtemp(join(tmpdir(), 'plugin-api-guide-'))
  try {
    assert.deepEqual(gate.writeGuides(root, history), ['docs/plugin-api/upgrades/2.0.0.md'])
    return await readFile(join(root, gate.guidePath('2.0.0')), 'utf8')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
const written = (skeleton: string) => skeleton.replace(/^TODO: .*$/gm, 'Call `ctx.tools.sources()` and await it.')

const BROKEN = [
  '+ readonly PluginManifestFile.title: string',
  '- ToolSpec: interface',
  '- ToolSpec.execute: (_: never, _: string) => unknown',
  '- readonly ToolSpec.name: string',
  '- Tools.register: (_: ToolSpec) => void',
  '- Tools.sources: (_?: string) => readonly Source[]',
  '+ Tools.sources: (_?: string) => Promise<readonly Source[]>',
]

test('a major step without an upgrade guide is refused, naming the file to write and every breaking line', async () => {
  const { check } = await majorStep()
  const problems = check()
  assert.equal(problems.length, 1)
  assert.match(problems[0]!, /1\.4\.0 → 2\.0\.0 is a major step.* upgrade guide docs\/plugin-api\/upgrades\/2\.0\.0\.md is missing\. Run `pnpm plugin-api` to write a skeleton/)
  assert.deepEqual(problems[0]!.split('\n').slice(1), BROKEN.map((line) => `  ${line}`))
})

test('the skeleton lists every breaking line and is refused until its words are written', async () => {
  const { history, check } = await majorStep()
  const skeleton = await skeletonOf(history)
  for (const line of BROKEN) assert.ok(skeleton.split('\n').includes(line), line)
  assert.deepEqual(skeleton.match(/^## .*$/gm), ['## `PluginManifestFile.title`', '## `ToolSpec`', '## `Tools.register`', '## `Tools.sources`'], 'a type that went has one section, its members in it')

  const untouched = check(skeleton)
  assert.equal(untouched.length, 1)
  assert.match(untouched[0]!, /2\.0\.0\.md is not finished/)
  assert.match(untouched[0]!, /^ {2}## `Tools\.sources`: What changed\n {2}## `Tools\.sources`: How to move$/m)

  assert.deepEqual(check(written(skeleton)), [])
  assert.deepEqual(check(written(skeleton).replaceAll('\n', '\r\n')), [], 'a checkout with Windows line endings reads the same')
  const blank = written(skeleton).replace(/(### How to move\n\n).*\n$/, '$1')
  assert.deepEqual(check(blank).map((problem) => problem.split('\n').slice(1)), [['  ## `Tools.sources`: How to move']], 'a part left empty is not written either')
})

test('a guide that misses one breaking line is refused, naming that line; lines may share a section', async () => {
  const { check, history } = await majorStep()
  const guide = written(await skeletonOf(history))
  const without = (line: string) => check(guide.replace(`${line}\n`, ''))
  const register = without('- Tools.register: (_: ToolSpec) => void')
  assert.equal(register.length, 1)
  assert.match(register[0]!, /2\.0\.0\.md leaves out a line that 1\.4\.0 → 2\.0\.0 breaks/)
  assert.deepEqual(register[0]!.split('\n').slice(1), ['  - Tools.register: (_: ToolSpec) => void'])
  assert.match(without('- ToolSpec: interface')[0]!, /\n {2}- ToolSpec: interface$/, 'a type is not named by its members')
  assert.match(check(guide.replace('Promise<readonly Source[]>', 'Promise<Source>'))[0]!, /leaves out a line.*Tools\.sources/s, 'nor a change by what it no longer says')

  const prose = guide.replace('```diff\n- Tools.register: (_: ToolSpec) => void\n```', 'Also gone: `Tools.register`.')
  assert.match(prose, /Also gone/)
  assert.equal(check(prose).length, 1, 'a mention in passing is not a quote')

  const grouped = `# 2.0.0\n\n## Tools\n\n\`\`\`diff\n${BROKEN.join('\n')}\n\`\`\`\n\n### What changed\n\nTools are listed, not registered.\n\n### How to move\n\nTake the call out:\n\n\`\`\`js\n## TODO in a code block is the plugin's own\n\`\`\`\n`
  assert.deepEqual(check(grouped), [])
})

test('pnpm plugin-api never writes over a guide that is there, and writes none for a minor step', async () => {
  const { history } = await majorStep()
  const root = await mkdtemp(join(tmpdir(), 'plugin-api-guide-'))
  try {
    const path = join(root, gate.guidePath('2.0.0'))
    gate.writeGuides(root, history)
    await writeFile(path, 'Half a guide.\n')
    assert.deepEqual(gate.writeGuides(root, history), [])
    assert.equal(await readFile(path, 'utf8'), 'Half a guide.\n')
    const [first, second] = history.versions
    const minor = { format: 2, versions: [{ ...second!, version: '1.4.0' }, { ...second!, version: '1.5.0' }, { ...second!, version: '1.5.1' }] }
    assert.deepEqual(gate.writeGuides(root, minor), [])
    assert.deepEqual(gate.writeGuides(root, { format: 2, versions: [first!] }), [], 'the first version is a step from nothing')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('the major number asks for the guide: one is needed when no line broke, and still needed at the next minor', async () => {
  const before = gate.recordOf((await surfaceOf(PROGRAM)).stable)
  const surface = await surfaceOf(edited('void\n}', 'void\n  list(): readonly string[]\n}'))
  const record = gate.recordOf(surface.stable)
  const check = (version: string, history: History, guide?: string) => {
    const report = gate.renderReport({ version, ...surface })
    return gate.checkSurface({ version, record, history, report, expectedReport: report, guide: () => guide ?? null })
  }
  assert.deepEqual(check('1.1.0', historyOf(['1.0.0', before], ['1.1.0', record])), [], 'a minor step needs no guide')
  assert.deepEqual(check('1.0.1', historyOf(['1.0.0', record], ['1.0.1', record])), [], 'nor a patch')

  const chosen = historyOf(['1.0.0', before], ['2.0.0', record])
  assert.match(check('2.0.0', chosen).join('\n'), /2\.0\.0\.md is missing/)
  const skeleton = await skeletonOf(chosen)
  assert.match(check('2.0.0', chosen, skeleton).join('\n'), /is not finished/)
  assert.match(check('2.0.0', chosen, '').join('\n'), /says nothing yet/)
  assert.deepEqual(check('2.0.0', chosen, written(skeleton)), [])

  assert.match(check('2.1.0', historyOf(['1.0.0', record], ['2.0.0', before], ['2.1.0', record])).join('\n'), /2\.0\.0\.md is missing/)
})

test('a proposal that settles under a changed shape is a minor step and needs no guide', async () => {
  const before = await surfaceOf(PROGRAM)
  const surface = await surfaceOf({
    'src/context.ts': `${PROGRAM['src/context.ts'].replace('readonly tools: Tools', 'readonly tools: Tools\n  readonly jobs: Jobs')}
export interface Jobs { start(name: string, input: string): Promise<string> }`,
    'src/proposals.ts': 'export interface ProposedApis {}',
  })
  assert.ok(before.proposed.some((entry) => entry.path === 'Jobs.run'), 'it was a proposal, under another shape')
  const record = gate.recordOf(surface.stable)
  const recorded = gate.recordVersion(historyOf(['1.0.0', gate.recordOf(before.stable)]), '1.1.0', record)
  const report = gate.renderReport({ version: '1.1.0', ...surface })
  assert.deepEqual(gate.checkSurface({ version: '1.1.0', record, history: recorded.history, report, expectedReport: report }), [])
})

test('the checked-in report and history are for PLUGIN_API_VERSION', async () => {
  const report = await readFile(join(repo, gate.REPORT), 'utf8')
  const history = JSON.parse(await readFile(join(repo, gate.HISTORY), 'utf8')) as History
  assert.match(report, new RegExp(`^Version ${PLUGIN_API_VERSION.replaceAll('.', '\\.')}\\.`, 'm'))
  assert.equal(history.versions.at(-1)?.version, PLUGIN_API_VERSION)
  assert.equal(history.versions[0]?.version, '1.0.0', 'the baseline is the surface before the version was checked')
  assert.equal(history.format, gate.FORMAT)
  for (const version of history.versions) assert.equal(gate.digestOf(version.entries), version.digest, `${version.version} is recorded whole`)
  assert.equal(history.versions.find((one) => one.version === '1.0.0')?.digest, 'ad60390d121b61b7c01e5f3c', 'a version keeps the digest it was first recorded with')
  assert.ok(report.includes('readonly PluginManifestFile.proposedApi?: readonly string[]'))
})
