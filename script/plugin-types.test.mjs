import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { TYPES, TYPES_PACKAGE, packageWithVersion, readReport, roundTripProblems, typeSyntax, typesFromReport, typesProblems } from './plugin-types.mjs'

const repo = fileURLToPath(new URL('..', import.meta.url))
const report = (stable, proposed = ['(none)'], version = '2.4.0') =>
  `# Plugin API\n\nVersion ${version}.\n\n## Stable\n\n\`\`\`text\n${stable.join('\n')}\n\`\`\`\n\n## Proposed\n\n\`\`\`text\n${proposed.join('\n')}\n\`\`\`\n`

test('an optional union inside a tuple is parenthesised, and nothing else moves', () => {
  assert.equal(typeSyntax('[string, number | undefined?]'), '[string, (number | undefined)?]')
  assert.equal(typeSyntax('[a: string, b?: number]'), '[a: string, b?: number]')
  assert.equal(typeSyntax('string | undefined'), 'string | undefined')
  assert.equal(typeSyntax('(value: string | number) => void'), '(value: string | number) => void')
})

test('a report names its version and has a Stable and a Proposed block', () => {
  assert.deepEqual(readReport(report(['A: interface', 'A.one: string'])), { version: '2.4.0', stable: ['A: interface', 'A.one: string'], proposed: [] })
  assert.throws(() => readReport('no version here'), /names no version/)
  assert.throws(() => readReport('Version 1.0.0.\n```text\nA: interface\n```\n'), /a Stable and a Proposed block/)
})

test('the declarations follow the report: groups nest, proposed members of ctx extend it, and the version is a type', () => {
  const { version, text } = typesFromReport(report([
    'HarnessContext: interface',
    'readonly HarnessContext.fs: {…}',
    'HarnessContext.fs.read: (path: string) => Promise<string>',
    'HarnessContext.label?: string',
    'Pair: type = [string, number | undefined?]',
  ], ['HarnessContext.jobs: JobsApi', 'JobsApi: interface', 'JobsApi.define: (kind: string) => void']))
  assert.equal(version, '2.4.0')
  assert.match(text, /^export type PluginApiVersion = '2\.4\.0'$/m)
  assert.match(text, /^export interface HarnessContext extends ProposedApis \{\n {2}readonly fs: \{\n {4}read: \(path: string\) => Promise<string>\n {2}\}\n {2}label\?: string\n\}$/m)
  assert.match(text, /^export type Pair = \[string, \(number \| undefined\)\?\]$/m)
  assert.match(text, /Proposed: a plugin gets it only by naming it[^\n]*\nexport interface ProposedApis \{\n {2}jobs: JobsApi\n\}/)
  assert.match(text, /Proposed:[^\n]*\nexport interface JobsApi \{\n {2}define: \(kind: string\) => void\n\}/)
})

test('an index signature in the report is one in the declarations, and reads back as the same line', () => {
  const text = report([
    'HarnessContext: interface',
    'HarnessContext.block: PanelBlock',
    'readonly HarnessContext.counts: {…}',
    'HarnessContext.counts.total: number',
    'HarnessContext.counts[string]: number',
    'readonly HarnessContext.counts[number]#2: 1',
    'PanelBlock: interface',
    'readonly PanelBlock.type: string',
    'readonly PanelBlock[string]: unknown',
    'HarnessPluginModule: interface',
    'HarnessPluginModule.id: string',
    'HarnessPlugin: interface',
    'HarnessPlugin.id: string',
    'PluginManifestFile: interface',
    'PluginManifestFile.id: string',
  ], ['HarnessContext.extra: string'])
  const { text: types } = typesFromReport(text)
  assert.match(types, /^export interface PanelBlock \{\n {2}readonly type: string\n {2}readonly \[key: string\]: unknown\n\}$/m)
  assert.match(types, /^ {2}readonly counts: \{\n {4}total: number\n {4}\[key: string\]: number\n {4}readonly \[key: number\]: 1\n {2}\}$/m)
  const root = mkdtempSync(join(tmpdir(), 'plugin-types-'))
  try {
    mkdirSync(join(root, 'packages/plugin-types'), { recursive: true })
    writeFileSync(join(root, TYPES), types)
    assert.deepEqual(roundTripProblems(root, text), [])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a line the declarations cannot hold is refused by name', () => {
  assert.throws(() => typesFromReport(report(['A: interface', 'A: interface'])), /A is declared twice/)
  assert.throws(() => typesFromReport(report(['A: interface', 'A.one: string', 'A.one: number'])), /A\.one is listed twice/)
  assert.throws(() => typesFromReport(report(['A: interface', 'A.group.one: string'])), /a group the report does not open/)
  assert.throws(() => typesFromReport(report(['what is this'])), /neither a declaration nor a member/)
  assert.throws(() => typesFromReport(report(['B: string'])), /neither a declaration nor a member: B: string/)
  assert.throws(() => typesFromReport(report(['A: interface', 'A[string]: number', 'A[string]: string'])), /A\[string\] is listed twice/)
  assert.throws(() => typesFromReport(report(['A: interface', 'A[string]?: number'])), /an index signature cannot be optional/)
  assert.throws(() => typesFromReport(report(['A: interface', 'A[iterator]: () => Iterator<string>'])), /a member keyed by a symbol cannot be declared here yet/)
  assert.throws(() => typesFromReport(report(['A: interface'], ['B.extra: string'])), /B has members but is declared nowhere/)
})

test('the package version is the report’s and the rest of its manifest is kept', () => {
  assert.equal(packageWithVersion('{"name":"x","version":"1.0.0","private":true}', '2.4.0'), '{\n  "name": "x",\n  "version": "2.4.0",\n  "private": true\n}\n')
})

test('a package the report would not write is refused before it is read back', () => {
  const root = mkdtempSync(join(tmpdir(), 'plugin-types-'))
  try {
    mkdirSync(join(root, 'packages/plugin-types'), { recursive: true })
    const text = report(['A: interface', 'A.one: string'])
    writeFileSync(join(root, TYPES), 'export interface A {}\n')
    writeFileSync(join(root, TYPES_PACKAGE), '{"version":"1.0.0"}\n')
    const problems = typesProblems(root, text)
    assert.equal(problems.length, 2)
    assert.match(problems[0], /is not what .* would write/)
    assert.match(problems[1], /is version 1\.0\.0, and the plugin API is 2\.4\.0/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the committed package is the committed report, line for line, read back by the report’s own reader', () => {
  const text = readFileSync(join(repo, 'packages/cordis-host/plugin-api.md'), 'utf8')
  assert.deepEqual(typesProblems(repo, text), [])
})
