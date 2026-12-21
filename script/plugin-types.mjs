#!/usr/bin/env node
/**
 * `@harnessdesk/plugin-types`, written from the plugin API report.
 *
 * `packages/cordis-host/plugin-api.md` lists every member a plugin can reach,
 * one line each, read from the sources by `script/plugin-api-report.mjs`. This
 * turns those lines back into declarations: an author who types a plugin
 * against the package types it against exactly the surface the version
 * promises, and nothing the report does not list. The package holds no code,
 * is versioned with `PLUGIN_API_VERSION`, and is never published.
 *
 * It is written whenever the report is (`pnpm plugin-api`), and the report's
 * `--check` refuses a package that is not what the report would write.
 *
 *   node script/plugin-types.mjs            write the package from the report
 *   node script/plugin-types.mjs --check    refuse a package the report would not write
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { readSurface } from './plugin-api-report.mjs'

const repo = resolve(fileURLToPath(new URL('..', import.meta.url)))

export const TYPES = 'packages/plugin-types/index.d.ts'
export const TYPES_PACKAGE = 'packages/plugin-types/package.json'
const REPORT_FILE = 'packages/cordis-host/plugin-api.md'

const DECLARATION = /^([A-Za-z_$][\w$]*): (interface(?:<(.*)>)?|type(?:<(.*?)>)? = (.*))$/
// A member is a path, `Owner.group.name`, or an index signature on one,
// `Owner.group[string]`. The report numbers a second signature on the same
// object `[number]#2`; the number only keeps its lines apart.
const MEMBER = /^(readonly )?([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)(?:\[([^\]]+)\](?:#\d+)?)?(\?)?: (.*)$/
const GROUP = '{…}'
// What the report prints between the brackets of an index signature: its key
// type. A member keyed by a symbol is printed in brackets too, `[iterator]`,
// and is not one of these.
const INDEX_KEY = /^(?:string|number|symbol|`[^`]*`)(?: \| (?:string|number|symbol|`[^`]*`))*$/

/** The version and the two blocks of lines in a report. */
export const readReport = (text) => {
  const version = /^Version (\d+\.\d+\.\d+)\./m.exec(text)?.[1]
  if (!version) throw new Error(`${REPORT_FILE} names no version.`)
  const blocks = [...text.matchAll(/```text\n([\s\S]*?)\n```/g)].map((match) => match[1].split('\n').filter((line) => line !== '(none)'))
  if (blocks.length !== 2) throw new Error(`${REPORT_FILE} should have a Stable and a Proposed block, and has ${blocks.length}.`)
  return { version, stable: blocks[0], proposed: blocks[1] }
}

/**
 * Declarations from report lines. A member path names its declaration first,
 * then each group down to the member: `HarnessContext.fs.read` is `read` in
 * the `fs` group of `HarnessContext`. `PanelBlock[string]` is the index
 * signature of `PanelBlock` itself, `[key: string]`.
 */
const parse = (lines, where) => {
  const declarations = new Map()
  for (const line of lines) {
    const declared = DECLARATION.exec(line)
    if (declared) {
      const [, name, , params, typeParams, alias] = declared
      if (declarations.has(name)) throw new Error(`${where}: ${name} is declared twice.`)
      declarations.set(name, alias === undefined
        ? { kind: 'interface', name, params: params ?? null, members: new Map() }
        : { kind: 'type', name, params: typeParams ?? null, type: alias, members: alias === GROUP ? new Map() : null })
      continue
    }
    const member = MEMBER.exec(line)
    const [, readonly, path, index, optional, type] = member ?? []
    const [owner, ...names] = path?.split('.') ?? []
    if (!member || (!names.length && index === undefined)) throw new Error(`${where}: this line is neither a declaration nor a member: ${line}`)
    if (index !== undefined && !INDEX_KEY.test(index)) throw new Error(`${where}: a member keyed by a symbol cannot be declared here yet: ${line}`)
    if (index !== undefined && optional) throw new Error(`${where}: an index signature cannot be optional: ${line}`)
    let into = declarations.get(owner)
    if (!into) {
      // A proposed member of a stable interface: it belongs to that interface's proposals.
      into = { kind: 'interface', name: owner, params: null, members: new Map(), extension: true }
      declarations.set(owner, into)
    }
    if (!into.members) throw new Error(`${where}: ${path} is a member of ${owner}, which is not an object the report opens.`)
    let members = into.members
    for (const name of index === undefined ? names.slice(0, -1) : names) {
      const group = members.get(name)
      if (!group || !group.members) throw new Error(`${where}: ${path} is in a group the report does not open.`)
      members = group.members
    }
    const name = index === undefined ? names.at(-1) : `[${index}]`
    if (members.has(name)) throw new Error(`${where}: ${index === undefined ? path : `${path}${name}`} is listed twice.`)
    members.set(name, {
      readonly: Boolean(readonly),
      optional: Boolean(optional),
      index: index ?? null,
      type,
      members: index === undefined && type === GROUP ? new Map() : null,
    })
  }
  return declarations
}

/**
 * A type as TypeScript reads it. The report spells an optional tuple element
 * of a union as the checker prints it, `[A, B | undefined?]`, which is not
 * syntax: the union is parenthesised, `[A, (B | undefined)?]`.
 */
export const typeSyntax = (type) => type.replace(/([[,]\s*)([^,[\](){}<>?]*\|[^,[\](){}<>?]*)\?(?=\s*[,\]])/g, '$1($2)?')

const renderMembers = (members, indent) => [...members].flatMap(([name, member]) => {
  const key = member.index === null ? `${name}${member.optional ? '?' : ''}` : `[key: ${member.index}]`
  const head = `${indent}${member.readonly ? 'readonly ' : ''}${key}: `
  if (!member.members) return [`${head}${typeSyntax(member.type)}`]
  return [`${head}{`, ...renderMembers(member.members, `${indent}  `), `${indent}}`]
})

const renderDeclaration = (declaration, { proposed = false, extend = null } = {}) => {
  const note = proposed ? ['/** Proposed: a plugin gets it only by naming it in its manifest\'s `proposedApi`, and any release may change it. */'] : []
  const params = declaration.params ? `<${declaration.params}>` : ''
  if (declaration.kind === 'type' && !declaration.members) return [...note, `export type ${declaration.name}${params} = ${typeSyntax(declaration.type)}`]
  if (declaration.kind === 'type') {
    return [...note, `export type ${declaration.name}${params} = {`, ...renderMembers(declaration.members, '  '), '}']
  }
  return [
    ...note,
    `export interface ${declaration.name}${params}${extend ? ` extends ${extend}` : ''} {`,
    ...renderMembers(declaration.members, '  '),
    '}',
  ]
}

/** The package's declarations, from the report's text. */
export const typesFromReport = (text) => {
  const { version, stable, proposed } = readReport(text)
  const stableDeclarations = parse(stable, 'Stable')
  const proposedDeclarations = parse(proposed, 'Proposed')
  // Proposed members of a stable interface (`HarnessContext.jobs`) are one
  // interface of their own that the stable one extends, as the host declares
  // them: `ProposedApis` for `HarnessContext`, `<Name>Proposals` for any other.
  const extensions = [...proposedDeclarations.values()].filter((declaration) => declaration.extension)
  const proposalName = (name) => (name === 'HarnessContext' ? 'ProposedApis' : `${name}Proposals`)
  for (const extension of extensions) {
    if (!stableDeclarations.has(extension.name)) throw new Error(`Proposed: ${extension.name} has members but is declared nowhere.`)
  }
  const extended = new Map(extensions.map((extension) => [extension.name, proposalName(extension.name)]))
  const lines = [
    '/**',
    ` * The HarnessDesk plugin API, version ${version}: what \`ctx\` offers (\`HarnessContext\`),`,
    ' * the plugin definition (`HarnessPluginModule`, `HarnessPlugin`) and `harnessdesk.plugin.json`',
    ' * (`PluginManifestFile`).',
    ' *',
    ' * Written by `pnpm plugin-api` from `packages/cordis-host/plugin-api.md`; do not edit it by hand.',
    ' * Types only: nothing here runs. `AbortSignal` is the one name it takes from the',
    ' * environment, so compile with Node\'s types (`@types/node`) or the DOM library.',
    ' */',
    '',
    '// The brand that keeps one kind of id from passing for another. Ids come from the host.',
    'declare const brand: unique symbol',
    '',
    `/** The plugin API version these declarations describe; \`engines.harnessdesk\` in a manifest names a range of it. */`,
    `export type PluginApiVersion = '${version}'`,
    '',
  ]
  for (const declaration of stableDeclarations.values()) {
    lines.push(...renderDeclaration(declaration, { extend: extended.get(declaration.name) ?? null }), '')
  }
  for (const declaration of proposedDeclarations.values()) {
    if (declaration.extension) {
      lines.push(...renderDeclaration({ ...declaration, name: proposalName(declaration.name) }, { proposed: true }), '')
    } else {
      lines.push(...renderDeclaration(declaration, { proposed: true }), '')
    }
  }
  return { version, text: `${lines.join('\n').trimEnd()}\n` }
}

/** The package manifest with its version set to the report's. */
export const packageWithVersion = (manifestText, version) => {
  const manifest = JSON.parse(manifestText)
  return `${JSON.stringify({ ...manifest, version }, null, 2)}\n`
}

/**
 * The package read back the way the report reads the sources: the same
 * checker and printer, rooted at the package's own declarations. Every line
 * must come back as the report has it, in the same section, or the package
 * says something the version does not — a member lost, moved into the wrong
 * group, or spelled so the checker reads another type.
 */
export const roundTripProblems = (root, reportText) => {
  const { stable, proposed } = readReport(reportText)
  const roots = [
    { name: 'HarnessContext', direction: 'read' },
    { name: 'HarnessPluginModule', direction: 'input' },
    { name: 'HarnessPlugin', direction: 'input' },
    { name: 'PluginManifestFile', direction: 'input' },
  ].map((one) => ({ ...one, file: TYPES }))
  const read = readSurface(root, { roots, proposed: { file: TYPES, name: 'ProposedApis' }, own: [dirname(TYPES)], sources: {} })
  const problems = []
  for (const [section, expected, actual] of [['Stable', stable, read.stable], ['Proposed', proposed, read.proposed]]) {
    const lines = actual.map((entry) => entry.line)
    const missing = expected.filter((line) => !lines.includes(line))
    const extra = lines.filter((line) => !expected.includes(line))
    for (const line of missing) problems.push(`${TYPES} does not declare this ${section} line as the report has it: ${line}`)
    for (const line of extra) problems.push(`${TYPES} declares a ${section} line the report does not have: ${line}`)
  }
  return problems
}

/** What is wrong with the package on disk, against the report's text; empty when nothing is. */
export const typesProblems = (root, reportText) => {
  const { version, text } = typesFromReport(reportText)
  const problems = []
  const typesPath = join(root, TYPES)
  if (!existsSync(typesPath) || readFileSync(typesPath, 'utf8') !== text) {
    problems.push(`${TYPES} is not what ${REPORT_FILE} would write. Run \`pnpm plugin-api\` to write it again.`)
  } else {
    problems.push(...roundTripProblems(root, reportText))
  }
  const manifestPath = join(root, TYPES_PACKAGE)
  const manifestVersion = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')).version : null
  if (manifestVersion === null) problems.push(`${TYPES_PACKAGE} is missing.`)
  else if (manifestVersion !== version) {
    problems.push(`${TYPES_PACKAGE} is version ${manifestVersion}, and the plugin API is ${version}. Run \`pnpm plugin-api\` to write it again.`)
  }
  return problems
}

/** Writes the package from the report's text, and reads it back; what did not come back is returned. */
export const writeTypes = (root, reportText) => {
  const { version, text } = typesFromReport(reportText)
  writeFileSync(join(root, TYPES), text)
  const manifestPath = join(root, TYPES_PACKAGE)
  writeFileSync(manifestPath, packageWithVersion(readFileSync(manifestPath, 'utf8'), version))
  return { version, problems: roundTripProblems(root, reportText) }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const report = readFileSync(join(repo, REPORT_FILE), 'utf8')
  const check = process.argv.includes('--check')
  const { version, problems } = check ? { version: null, problems: typesProblems(repo, report) } : writeTypes(repo, report)
  for (const problem of problems) console.error(`plugin types: ${problem}`)
  if (problems.length) process.exit(1)
  console.log(check ? `plugin types: ${TYPES} is the report, line for line.` : `plugin types: wrote ${TYPES} for ${version}.`)
}
