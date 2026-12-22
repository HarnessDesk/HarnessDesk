#!/usr/bin/env node
/**
 * The plugin API, written down, and the version held to it.
 *
 * `PLUGIN_API_VERSION` (`packages/cordis-host/src/plugin-api.ts`) is a promise
 * to every installed plugin: a plugin made for `^1.0` runs on any 1.x host.
 * A promise nobody checks is kept by memory, so this script reads the surface
 * a plugin can reach out of the sources with the TypeScript compiler — what
 * `ctx` offers (`HarnessContext`), the plugin definition (`HarnessPluginModule`,
 * `HarnessPlugin`) and the manifest file (`PluginManifestFile`) — and writes
 * it as one sorted line per member into `packages/cordis-host/plugin-api.md`.
 * A named type declared in `cordis-host` or `protocol` is followed into its own
 * lines, so a change inside `ToolSpec` is a change to the surface too; types
 * from the language and from Node stay names.
 *
 * Each version's surface is recorded in `plugin-api-history.json` beside it, as
 * the text of each line and a digest over them. The text is what a plugin
 * depends on — the member, its type, whether it is optional or read-only — and
 * leaves out parameter names, which a plugin never sees. From two recorded
 * surfaces the step between them follows: a line removed or changed breaks a
 * plugin and needs a major step; lines only added need at least a minor one.
 * So does a line changed by one of two rules (`compatibleChange`), which a
 * plugin made for the old line still fits: an optional addition — optional
 * properties, or optional parameters after the last one — and a wider input,
 * a type a plugin only writes that comes to accept more. Which way a value
 * goes is read from the lines themselves (`directions`), and it also decides
 * an addition: a required member added to a type a plugin writes is one
 * every plugin must now supply, so it is a major step.
 *
 * Members of `ProposedApis` are proposals (`src/proposals.ts`): reported in a
 * section of their own and left out of the version, since a plugin reaches
 * one only by naming it.
 *
 * A step to a new major version refuses every plugin made for the old one, so
 * it comes with an upgrade guide for their authors (`GUIDES`). The first form
 * below writes its skeleton with the breaking lines in it; `--check` holds the
 * guide to them (`guideProblems`).
 *
 *   node script/plugin-api-report.mjs           write the report, recording the
 *                                               current version if it is new
 *   node script/plugin-api-report.mjs --check   fail if the report is stale, the
 *                                               surface moved without the version
 *                                               step it needs, or a major step
 *                                               has no finished upgrade guide
 *
 * `pnpm plugin-api` is the first form. It refuses to record a changed surface
 * under a version that is already recorded, and says which step to take.
 *
 * Both forms also write or hold `@harnessdesk/plugin-types`, the report turned
 * back into declarations for plugin authors (`script/plugin-types.mjs`).
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from '@typescript/typescript6'

import { typesProblems, writeTypes } from './plugin-types.mjs'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..')

export const REPORT = 'packages/cordis-host/plugin-api.md'
export const HISTORY = 'packages/cordis-host/plugin-api-history.json'
export const VERSION_FILE = 'packages/cordis-host/src/plugin-api.ts'
/** Where the upgrade guides are, one file for each major version. */
export const GUIDES = 'docs/plugin-api/upgrades'

/**
 * Where the surface starts. Everything reachable from these, in the packages
 * below, is reported. `direction` is where a plugin stands to each: it reads
 * `ctx`, and writes its definition and its manifest for the host to read.
 */
export const ROOTS = [
  { file: 'packages/cordis-host/src/context.ts', name: 'HarnessContext', direction: 'read' },
  { file: 'packages/cordis-host/src/context.ts', name: 'HarnessPluginModule', direction: 'input' },
  { file: 'packages/cordis-host/src/kernel.ts', name: 'HarnessPlugin', direction: 'input' },
  { file: 'packages/cordis-host/src/manifest-file.ts', name: 'PluginManifestFile', direction: 'input' },
]
/** The interface proposals merge their members into. */
export const PROPOSED = { file: 'packages/cordis-host/src/proposals.ts', name: 'ProposedApis' }
/** The packages whose named types are followed; anything declared elsewhere is printed as its name. */
export const OWN = ['packages/cordis-host/src', 'packages/protocol/src']
/** Where a bare `@harnessdesk/…` import resolves, so the report never depends on a build. */
const SOURCES = { '@harnessdesk/protocol': 'packages/protocol/src/index.ts' }

const COMMAND = 'pnpm plugin-api'

// ------------------------------------------------------------------- reading

const sha = (text, length) => createHash('sha256').update(text).digest('hex').slice(0, length)

/**
 * The surface a program declares, as `{ stable, proposed }` lists of
 * `{ path, line, shape }`. `line` is what the report shows; `shape` is what
 * the version is held to.
 */
export const readSurface = (root = repo, options = {}) => {
  const roots = options.roots ?? ROOTS
  const proposed = options.proposed === undefined ? PROPOSED : options.proposed
  const own = (options.own ?? OWN).map((dir) => resolve(root, dir) + sep)
  const sources = options.sources ?? SOURCES
  // `before` puts other files ahead of the roots, which changes the order the
  // checker meets types in: the test that the report does not depend on it.
  const files = [...new Set([...(options.before ?? []), ...[...roots, ...(proposed ? [proposed] : [])].map((one) => one.file)].map((file) => resolve(root, file)))]
  const program = ts.createProgram(files, {
    target: ts.ScriptTarget.ES2023,
    lib: ['lib.es2023.d.ts'],
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    strict: true,
    noUncheckedIndexedAccess: true,
    skipLibCheck: true,
    noEmit: true,
    types: ['node'],
    typeRoots: [join(repo, 'node_modules/@types')],
    paths: Object.fromEntries(Object.entries(sources).map(([name, file]) => [name, [resolve(root, file)]])),
  })
  const checker = program.getTypeChecker()

  const declaredIn = (symbol) => (symbol?.declarations ?? []).map((decl) => decl.getSourceFile().fileName)
  const isOwn = (symbol) => declaredIn(symbol).some((file) => own.some((dir) => resolve(file).startsWith(dir)))
  const find = ({ file, name }) => {
    const source = program.getSourceFile(resolve(root, file))
    if (!source) throw new Error(`${file} is not in the program.`)
    const declaration = source.statements.find((statement) =>
      (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name?.text === name)
    const symbol = declaration && checker.getSymbolAtLocation(declaration.name)
    if (!symbol) throw new Error(`${file} declares no type named ${name}.`)
    return symbol
  }
  const rootSymbols = roots.map(find)
  const proposedSymbol = proposed ? find(proposed) : null

  // Display names: a type's own name, unless two reported types share it.
  let display = new Map()
  const nameOf = (symbol) => display.get(symbol) ?? symbol.name

  const run = () => {
    const seen = new Set()
    const queue = []
    const enqueue = (symbol) => {
      if (seen.has(symbol)) return
      seen.add(symbol)
      queue.push(symbol)
    }
    const printer = makePrinter(checker, isOwn, nameOf, enqueue)
    const stable = []
    const proposedEntries = []
    const emit = (into, path, text, mods, shapeText) => {
      const prefix = mods.readonly ? 'readonly ' : ''
      const key = `${path}${mods.optional ? '?' : ''}`
      into.push({
        path,
        line: `${prefix}${key}: ${text}${mods.deprecated ? ' @deprecated' : ''}`,
        shape: `${prefix}${key}: ${shapeText}`,
        deprecated: mods.deprecated,
      })
    }

    const members = (into, prefix, type, skip) => {
      for (const [index, info] of checker.getIndexInfosOfType(type).entries()) {
        const key = printer.print(info.keyType, true)
        emit(into, `${prefix}[${key}]${index ? `#${index + 1}` : ''}`, printer.print(info.type, true), { readonly: info.isReadonly }, printer.print(info.type, false))
      }
      for (const [kind, signatures] of [['()', type.getCallSignatures()], ['new()', type.getConstructSignatures()]]) {
        signatures.forEach((signature, index) => {
          emit(into, `${prefix}${kind}${index ? `#${index + 1}` : ''}`, printer.signature(signature, true), {}, printer.signature(signature, false))
        })
      }
      const properties = checker.getPropertiesOfType(type)
        .filter((property) => visible(property, isOwn))
        .filter((property) => !skip?.(property))
        .sort((a, b) => compare(memberName(a), memberName(b)))
      for (const property of properties) {
        const optional = (property.flags & ts.SymbolFlags.Optional) !== 0
        const declared = checker.getTypeOfSymbol(property)
        const valueType = optional ? printer.withoutUndefined(declared) : declared
        const mods = { readonly: isReadonly(property), optional, deprecated: isDeprecated(property) }
        const name = memberName(property)
        const path = name.startsWith('[') ? `${prefix}${name}` : `${prefix}.${name}`
        if (printer.isContainer(valueType)) {
          emit(into, path, '{…}', mods, '{…}')
          members(into, path, valueType)
        } else {
          emit(into, path, printer.print(valueType, true), mods, printer.print(valueType, false))
        }
      }
    }

    // A proposal merges its member into `ProposedApis`, in that file or in a
    // `declare module` beside its definition; either way the member is
    // declared in an interface of that name, in our sources.
    const fromProposals = (property) => proposedSymbol !== null && (property.declarations ?? []).some((decl) =>
      decl.parent && ts.isInterfaceDeclaration(decl.parent) && decl.parent.name.text === proposedSymbol.name && isOwn(property))

    const expand = (symbol, into, skip) => {
      const name = nameOf(symbol)
      const decl = symbol.declarations?.[0]
      const parameters = typeParameters(decl, printer)
      if (symbol.flags & (ts.SymbolFlags.Interface | ts.SymbolFlags.Class)) {
        const kind = symbol.flags & ts.SymbolFlags.Class ? 'class' : 'interface'
        emit(into, `${name}`, `${kind}${parameters.text}`, { deprecated: isDeprecated(symbol) }, `${kind}${parameters.shape}`)
        members(into, name, checker.getDeclaredTypeOfSymbol(symbol), skip)
      } else if (symbol.flags & ts.SymbolFlags.TypeAlias) {
        const type = checker.getDeclaredTypeOfSymbol(symbol)
        if (printer.isContainer(type, true)) {
          emit(into, name, `type${parameters.text} = {…}`, { deprecated: isDeprecated(symbol) }, `type${parameters.shape} = {…}`)
          members(into, name, type)
        } else {
          emit(into, name, `type${parameters.text} = ${printer.print(type, true, true)}`, { deprecated: isDeprecated(symbol) },
            `type${parameters.shape} = ${printer.print(type, false, true)}`)
        }
      } else if (symbol.flags & ts.SymbolFlags.Enum) {
        emit(into, name, 'enum', { deprecated: isDeprecated(symbol) }, 'enum')
        for (const member of checker.getExportsOfModule(symbol).sort((a, b) => compare(a.name, b.name))) {
          const value = checker.getConstantValue(member.valueDeclaration)
          emit(into, `${name}.${member.name}`, JSON.stringify(value) ?? 'unknown', {}, JSON.stringify(value) ?? 'unknown')
        }
      }
    }

    for (const symbol of rootSymbols) {
      seen.add(symbol)
      expand(symbol, stable, fromProposals)
    }
    // Named types the proposals reach are reported with them, never as
    // stable surface: a proposal's types are as provisional as it is.
    while (queue.length) expand(queue.shift(), stable)
    if (proposedSymbol) {
      seen.add(proposedSymbol)
      const before = new Set(seen)
      members(proposedEntries, roots[0] ? rootSymbols[0].name : 'ctx', checker.getDeclaredTypeOfSymbol(proposedSymbol))
      while (queue.length) {
        const symbol = queue.shift()
        if (!before.has(symbol)) expand(symbol, proposedEntries)
      }
    }
    return { stable, proposed: proposedEntries, seen }
  }

  const first = run()
  // Two reported types with one name are told apart by where they live.
  const byName = new Map()
  for (const symbol of first.seen) byName.set(symbol.name, [...(byName.get(symbol.name) ?? []), symbol])
  display = new Map()
  for (const [name, symbols] of byName) {
    if (symbols.length < 2) continue
    for (const symbol of symbols) {
      const file = relative(root, declaredIn(symbol)[0] ?? '').replaceAll(sep, '/').replace(/\.d?\.?ts$/, '')
      display.set(symbol, `${name}<${file}>`)
    }
  }
  const { stable, proposed: proposedEntries } = display.size ? run() : first
  const sort = (entries) => entries.sort((a, b) => compare(a.path, b.path))
  return { stable: sort(dedupe(stable)), proposed: sort(dedupe(proposedEntries)) }
}

const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

const dedupe = (entries) => {
  const byPath = new Map()
  for (const entry of entries) if (!byPath.has(entry.path)) byPath.set(entry.path, entry)
  return [...byPath.values()]
}

const visible = (property, isOwn) => {
  if (property.name.startsWith('__#') || property.name.startsWith('#')) return false
  const declarations = property.declarations ?? []
  if (declarations.some((decl) => ts.getCombinedModifierFlags(decl) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected))) return false
  // A member a class inherits from a library (a Cordis `Service`'s own
  // plumbing) is the library's surface, not ours.
  return (property.declarations ?? []).length === 0 || isOwn(property) || !(property.declarations ?? []).every((decl) => decl.parent && ts.isClassLike(decl.parent))
}

/**
 * A member's name as it is written. A member keyed by a unique symbol (a
 * brand) is named `[symbol]`: the checker's own spelling carries a number
 * that changes whenever anything else in the program does.
 */
const memberName = (property) => {
  const symbolKey = /^__@(.+)@\d+$/.exec(property.name)
  if (symbolKey) return `[${symbolKey[1]}]`
  return /^[A-Za-z_$][\w$]*$/.test(property.name) ? property.name : JSON.stringify(property.name)
}

const isReadonly = (property) => {
  if (ts.getCheckFlags(property) & ts.CheckFlags.Readonly) return true
  return (property.declarations ?? []).some((decl) =>
    (ts.getCombinedModifierFlags(decl) & ts.ModifierFlags.Readonly) !== 0
    || (ts.isGetAccessorDeclaration(decl) && !(property.declarations ?? []).some(ts.isSetAccessorDeclaration)))
}

const isDeprecated = (symbol) => (symbol.declarations ?? []).some((decl) => ts.getJSDocDeprecatedTag(decl) !== undefined)

const typeParameters = (decl, printer) => {
  const parameters = decl && 'typeParameters' in decl ? decl.typeParameters ?? [] : []
  if (!parameters.length) return { text: '', shape: '' }
  const render = (names) => `<${parameters.map((parameter) => [
    parameter.name.text,
    parameter.constraint ? ` extends ${printer.node(parameter.constraint, names)}` : '',
    parameter.default ? ` = ${printer.node(parameter.default, names)}` : '',
  ].join('')).join(', ')}>`
  return { text: render(true), shape: render(false) }
}

/**
 * A type printer that does not depend on the order the checker happened to
 * meet types in: union and intersection members are sorted by their text, so
 * a change elsewhere in the program never reorders a line here.
 */
const makePrinter = (checker, isOwn, nameOf, enqueue) => {
  const flags = ts.TypeFlags
  const objectFlags = ts.ObjectFlags
  // Never a path: a line names types, and a checkout's location is nobody's business.
  const plain = (type) => checker.typeToString(type, undefined, ts.TypeFormatFlags.NoTruncation).replace(/import\(("|')[^"']*\1\)\./g, '')
  const qualified = (symbol) => {
    const parts = [symbol.name]
    for (let parent = symbol.parent; parent && !parent.name.startsWith('"') && parent.flags & (ts.SymbolFlags.NamespaceModule | ts.SymbolFlags.ValueModule); parent = parent.parent) {
      if (parent.name === '__global' || parent.flags & ts.SymbolFlags.Transient) break
      parts.unshift(parent.name)
    }
    return parts.join('.')
  }
  const referenceArguments = (type) => {
    const target = type.target ?? type
    const count = target.typeParameters?.length ?? 0
    return checker.getTypeArguments(type).slice(0, count)
  }
  const ownNamed = (type, self) => {
    if (type.__union) return null
    if (type.aliasSymbol) return !self && isOwn(type.aliasSymbol) ? { symbol: type.aliasSymbol, args: type.aliasTypeArguments ?? [] } : null
    if (type.objectFlags & objectFlags.Anonymous) return null
    const symbol = type.symbol
    if (!symbol || !(type.flags & flags.Object || type.flags & flags.Enum || type.flags & flags.EnumLiteral)) return null
    if (!(symbol.flags & (ts.SymbolFlags.Interface | ts.SymbolFlags.Class | ts.SymbolFlags.Enum))) return null
    if (!isOwn(symbol)) return null
    return { symbol, args: type.objectFlags & objectFlags.Reference ? referenceArguments(type) : [] }
  }
  /**
   * A union's members as written: the checker keeps the union it flattened
   * as `origin`, which still has the aliases (`Mode | undefined`, not each of
   * `Mode`'s members).
   */
  const unionMembers = (type) => (type.__union ?? (type.origin && type.origin.flags & flags.Union ? type.origin.types : type.types))
  /** An optional member's type without the `undefined` its `?` already says. */
  const withoutUndefined = (type) => {
    if (!(type.flags & flags.Union)) return type
    const all = unionMembers(type)
    const kept = all.filter((one) => !(one.flags & flags.Undefined))
    if (kept.length === all.length) return type
    return kept.length === 1 ? kept[0] : { __union: kept, flags: flags.Union }
  }

  const stack = new Set()
  const print = (type, names, self = false) => {
    const own = ownNamed(type, self)
    if (own) {
      enqueue(own.symbol)
      return `${nameOf(own.symbol)}${args(own.args, names)}`
    }
    if (type.aliasSymbol && !self) {
      return `${qualified(type.aliasSymbol)}${args(type.aliasTypeArguments ?? [], names)}`
    }
    if (type.flags & flags.Union) {
      const members = unionMembers(type)
      const parts = members.map((one) => print(one, names))
      const hasTrue = members.some((one) => one.flags & flags.BooleanLiteral && plain(one) === 'true')
      const hasFalse = members.some((one) => one.flags & flags.BooleanLiteral && plain(one) === 'false')
      const merged = hasTrue && hasFalse ? [...parts.filter((one) => one !== 'true' && one !== 'false'), 'boolean'] : parts
      return [...new Set(merged)].sort(compare).map(wrapFunction).join(' | ')
    }
    if (type.flags & flags.Intersection) {
      return type.types.map((one) => wrapFunction(print(one, names))).sort(compare).join(' & ')
    }
    if (type.flags & flags.TypeParameter) return type.symbol?.name ?? plain(type)
    if (!(type.flags & flags.Object)) return plain(type)

    if (checker.isArrayType(type)) {
      const [element] = checker.getTypeArguments(type)
      const readonly = type.target?.symbol?.name === 'ReadonlyArray' ? 'readonly ' : ''
      const text = element ? print(element, names) : 'unknown'
      return `${readonly}${(/[|&]|=>/.test(text) && !/^[({[]/.test(text)) || text.startsWith('readonly ') ? `(${text})` : text}[]`
    }
    if (checker.isTupleType(type)) {
      const target = type.target
      const elements = checker.getTypeArguments(type).map((one, index) => {
        const flag = target.elementFlags?.[index] ?? 0
        const text = print(one, names)
        return flag & ts.ElementFlags.Rest ? `...${text}[]` : flag & ts.ElementFlags.Optional ? `${text}?` : text
      })
      return `${target.readonly ? 'readonly ' : ''}[${elements.join(', ')}]`
    }
    const symbol = type.symbol
    if (type.objectFlags & objectFlags.Reference && symbol && symbol.flags & (ts.SymbolFlags.Interface | ts.SymbolFlags.Class)) {
      return `${qualified(symbol)}${args(referenceArguments(type), names)}`
    }
    if (symbol && symbol.flags & (ts.SymbolFlags.Interface | ts.SymbolFlags.Class) && !(type.objectFlags & (objectFlags.Anonymous | objectFlags.Mapped))) {
      return qualified(symbol)
    }
    if (stack.has(type) || stack.size > 12) return plain(type)
    stack.add(type)
    try {
      const calls = type.getCallSignatures()
      const constructs = type.getConstructSignatures()
      const indexes = checker.getIndexInfosOfType(type)
      const properties = checker.getPropertiesOfType(type).filter((property) => !property.name.startsWith('__#'))
      if (calls.length === 1 && !constructs.length && !indexes.length && !properties.length) return signature(calls[0], names)
      if (constructs.length === 1 && !calls.length && !indexes.length && !properties.length) return `new ${signature(constructs[0], names)}`
      const parts = [
        ...indexes.map((info) => `${info.isReadonly ? 'readonly ' : ''}[key: ${print(info.keyType, names)}]: ${print(info.type, names)}`),
        ...calls.map((one) => signature(one, names, ':')),
        ...constructs.map((one) => `new ${signature(one, names, ':')}`),
        ...[...properties].sort((a, b) => compare(memberName(a), memberName(b))).map((property) => {
          const optional = (property.flags & ts.SymbolFlags.Optional) !== 0
          const declared = checker.getTypeOfSymbol(property)
          const value = optional ? withoutUndefined(declared) : declared
          return `${isReadonly(property) ? 'readonly ' : ''}${memberName(property)}${optional ? '?' : ''}: ${print(value, names)}`
        }),
      ]
      return parts.length ? `{ ${parts.join('; ')} }` : '{}'
    } finally {
      stack.delete(type)
    }
  }
  const wrapFunction = (text) => (/^(?:new )?(?:<[^>]*>)?\(.*\) => /.test(text) ? `(${text})` : text)
  const args = (list, names) => (list.length ? `<${list.map((one) => print(one, names)).join(', ')}>` : '')

  const signature = (sig, names, arrow = ' =>') => {
    const typeParams = (sig.typeParameters ?? []).map((parameter) => {
      const constraint = checker.getBaseConstraintOfType(parameter)
      const declared = parameter.symbol?.declarations?.[0]
      const fallback = declared && ts.isTypeParameterDeclaration(declared) && declared.default ? checker.getTypeFromTypeNode(declared.default) : undefined
      return `${parameter.symbol?.name ?? 'T'}${declared?.constraint && constraint ? ` extends ${print(constraint, names)}` : ''}${fallback ? ` = ${print(fallback, names)}` : ''}`
    })
    const parameters = []
    if (sig.thisParameter) parameters.push(`this: ${print(checker.getTypeOfSymbol(sig.thisParameter), names)}`)
    for (const parameter of sig.parameters) {
      const decl = parameter.valueDeclaration
      const rest = decl && ts.isParameter(decl) && decl.dotDotDotToken !== undefined
      const optional = !rest && decl && ts.isParameter(decl) && checker.isOptionalParameter(decl)
      const declared = checker.getTypeOfSymbol(parameter)
      const type = optional ? withoutUndefined(declared) : declared
      parameters.push(`${rest ? '...' : ''}${names ? parameter.name : '_'}${optional ? '?' : ''}: ${print(type, names)}`)
    }
    const predicate = checker.getTypePredicateOfSignature(sig)
    const returns = predicate
      ? `${predicate.kind === ts.TypePredicateKind.AssertsThis || predicate.kind === ts.TypePredicateKind.AssertsIdentifier ? 'asserts ' : ''}${predicate.parameterName ?? 'this'}${predicate.type ? ` is ${print(predicate.type, names)}` : ''}`
      : print(checker.getReturnTypeOfSignature(sig), names)
    return `${typeParams.length ? `<${typeParams.join(', ')}>` : ''}(${parameters.join(', ')})${arrow} ${returns}`
  }

  /**
   * Whether a member's type is listed member by member rather than as one
   * line: an object written in place, a `Pick` of a service, or an
   * intersection of them. A named type of ours is reported once, under its
   * own name, and referred to by it.
   */
  const isContainer = (type, self = false) => {
    if (type.__union || ownNamed(type, self)) return false
    if (type.flags & flags.Intersection) return type.types.every((one) => one.flags & flags.Object) && checker.getPropertiesOfType(type).length > 0 && !type.getCallSignatures().length
    if (!(type.flags & flags.Object)) return false
    if (checker.isArrayType(type) || checker.isTupleType(type)) return false
    if (type.aliasSymbol && !self && !(type.objectFlags & objectFlags.Mapped)) return false
    if (!(type.objectFlags & (objectFlags.Anonymous | objectFlags.Mapped))) return false
    return checker.getPropertiesOfType(type).length > 0 && type.getCallSignatures().length === 0 && type.getConstructSignatures().length === 0
  }

  const node = (typeNode, names) => print(checker.getTypeFromTypeNode(typeNode), names)

  return { print, signature, isContainer, withoutUndefined, node }
}

// ------------------------------------------------------------------- versions

/** The version `plugin-api.ts` declares. */
export const declaredVersion = (root = repo) => {
  const text = readFileSync(join(root, VERSION_FILE), 'utf8')
  const match = /export const PLUGIN_API_VERSION\s*=\s*'(\d+\.\d+\.\d+)'/.exec(text)
  if (!match) throw new Error(`${VERSION_FILE} declares no PLUGIN_API_VERSION of the form 'major.minor.patch'.`)
  return match[1]
}

const parseVersion = (version) => {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version)
  if (!match) throw new Error(`${JSON.stringify(version)} is not a version of the form major.minor.patch.`)
  return match.slice(1).map(Number)
}

export const compareVersions = (a, b) => {
  const [x, y] = [parseVersion(a), parseVersion(b)]
  for (let index = 0; index < 3; index++) if (x[index] !== y[index]) return x[index] < y[index] ? -1 : 1
  return 0
}

/**
 * How `plugin-api-history.json` records a surface. Format 2 keeps each line's
 * text, which a compatible change is read from; format 1 kept only a hash of
 * it, and its records were rewritten from the sources whose hashes they match.
 */
export const FORMAT = 2

/** The text a recorded surface keeps for each line, and the digest over all of them. */
export const recordOf = (entries) => {
  const lines = {}
  for (const entry of [...entries].sort((a, b) => compare(a.path, b.path))) {
    lines[entry.path] = entry.shape
    // Deprecating a member is an addition to what a plugin is told, never a change to what it may call.
    if (entry.deprecated) lines[`${entry.path} @deprecated`] = 'deprecated'
  }
  return { digest: digestOf(lines), entries: lines }
}

/**
 * One line's hash, as format 1 recorded it. The digest is made of these, so a
 * version kept its digest when its record began keeping the text.
 */
const lineHash = (path, text) => sha(`${path.replace(/ @deprecated$/, '')}\0${text}`, 16)

export const digestOf = (lines) =>
  sha(Object.keys(lines).sort(compare).map((path) => `${path}=${lineHash(path, lines[path])}`).join('\n'), 24)

/**
 * A recorded line split into what comes before its type — `readonly`, the
 * path, `?` — and the type itself, or null when the text is not a line for
 * that path.
 */
const lineParts = (path, text) => {
  if (typeof text !== 'string') return null
  if (path.endsWith(' @deprecated')) return text === 'deprecated' ? { head: text, value: '' } : null
  const head = `${text.startsWith('readonly ') ? 'readonly ' : ''}${path}`
  if (!text.startsWith(head)) return null
  const marker = /^\??: /.exec(text.slice(head.length))
  return marker ? { head: head + marker[0], value: text.slice(head.length + marker[0].length) } : null
}

// -------------------------------------------------------------- compatibility

/**
 * The two rules a changed line may pass by, and break no plugin:
 *
 * - **optional addition**: an object type that gained optional properties, or
 *   a function that gained optional parameters after its last one. A plugin
 *   made for the old line fits the new one whichever side of it the plugin is
 *   on: an object it builds need not set the new property and one it reads may
 *   lack it; a function it calls takes the old arguments, and one it
 *   implements may ignore the new ones.
 * - **wider input**: a type a plugin only writes and the host only reads that
 *   comes to accept everything it did and more — a union that gained a
 *   member, a property or parameter that may now be left out. Every value a
 *   plugin wrote is still accepted. Where a plugin reads the type, the same
 *   change hands it a value it never handled, so it stays a change.
 *
 * Which way a value goes is read from the recorded lines themselves
 * (`directions`). Everything around an addition has to be unchanged, and a
 * narrowing is always a change. Parameter names are not in the line, so an
 * optional parameter inserted before others of the same type reads as one
 * added after them; one of another type is seen for what it is.
 */
export const RULES = { optional: 'optional addition', wider: 'wider input' }

/** Which way each root's value goes, by name, from `ROOTS`. */
export const ROOT_DIRECTIONS = Object.fromEntries(ROOTS.map((root) => [root.name, root.direction]))

/**
 * Why a line's change breaks no plugin, as `{ rule, reason }`, or null when
 * it may. `direction` is which way the line's value goes: `input` for a
 * type a plugin only writes, `read` for one it only reads, `both` otherwise,
 * and `fixed` for one whose exact shape matters (`directions`).
 */
export const compatibleChange = (path, before, after, direction = 'both') => {
  const old = lineParts(path, before)
  const next = lineParts(path, after)
  if (!old || !next || direction === 'fixed') return null
  const reasons = []
  if (old.head !== next.head) {
    // `path: T` becoming `path?: T` on a line a plugin writes: it may now leave the member out.
    if (direction !== 'input' || old.head.replace(/: $/, '?: ') !== next.head) return null
    reasons.push({ rule: 'wider', text: `lets ${lastName(path)} be left out` })
  }
  if (old.value !== next.value) {
    const a = parseValue(old.value)
    const b = parseValue(next.value)
    if (!a || !b || listText(a.typeParameters) !== listText(b.typeParameters)) return null
    const found = compatible(a.type, b.type, direction)
    if (!found) return null
    reasons.push(...found)
  }
  // Nothing recognised as an addition: the text moved for some other reason.
  if (!reasons.length) return null
  const rules = [...new Set(reasons.map((one) => one.rule))].sort().map((rule) => RULES[rule])
  return { rule: rules.join(' and '), reason: reasons.map((one) => one.text).join('; ') }
}

/** The last name in a path: the member a line is about. */
const lastName = (path) => /[^.]*$/.exec(path)[0]

/**
 * Display names that tell two types apart say where they live
 * (`Name<packages/protocol/src/x>`), which is not type syntax; written as one
 * identifier the line parses, and both sides of a comparison write it alike.
 */
const parseable = (text) => text.replace(/<(packages\/[^<>]*)>/g, (_, where) => `__${where.replace(/\W/g, '_')}`)

/** A line's type as a parsed type alias, or null when it is not type syntax: `interface`, `enum`, `{…}`. */
const parseValue = (value) => {
  if (/^(?:interface|class)\b|^enum$|^\{…\}$|^deprecated$/.test(value)) return null
  const alias = /^type[<\s]/.test(value)
  const source = ts.createSourceFile('line.ts', alias ? `type __Line${parseable(value.slice(4))};` : `type __Line = ${parseable(value)};`, ts.ScriptTarget.Latest, true)
  const [statement] = source.statements
  if (source.parseDiagnostics?.length || source.statements.length !== 1 || !statement || !ts.isTypeAliasDeclaration(statement)) return null
  return statement
}

const textOf = (node) => node.getText(node.getSourceFile())
const listText = (nodes) => (nodes ?? []).map(textOf).join(', ')
/** A type member as written, without the separator that ends it. */
const memberText = (member) => textOf(member).replace(/[;,]$/, '')
const unwrap = (node) => (node && ts.isParenthesizedTypeNode(node) ? unwrap(node.type) : node)
/** A parameter's direction is the other way round from its function's: what the caller writes, the callee reads. */
const turned = (direction) => (direction === 'input' ? 'read' : direction === 'read' ? 'input' : direction)
const isSignature = (node) => ts.isFunctionTypeNode(node) || ts.isConstructorTypeNode(node) || ts.isCallSignatureDeclaration(node) ||
  ts.isConstructSignatureDeclaration(node) || ts.isMethodSignature(node)

/** What makes `b` from `a` without breaking a plugin, one reason per addition; null when something else changed. */
const compatible = (a, b, direction) => {
  if (!a || !b) return a === b ? [] : null
  if (textOf(a) === textOf(b)) return []
  if (direction === 'fixed') return null
  a = unwrap(a)
  b = unwrap(b)
  // A type that comes to take other kinds of value besides.
  if (direction === 'input' && ts.isUnionTypeNode(b) && !ts.isUnionTypeNode(a)) return membersChange([a], b.types, direction, true)
  if (a.kind !== b.kind) return null
  if (ts.isTypeLiteralNode(a)) return literalChange(a, b, direction)
  if (isSignature(a)) return signatureChange(a, b, direction)
  if (ts.isUnionTypeNode(a)) return membersChange(a.types, b.types, direction, true)
  if (ts.isIntersectionTypeNode(a)) return membersChange(a.types, b.types, direction, false)
  if (ts.isTypeReferenceNode(a)) {
    const name = textOf(a.typeName)
    if (name !== textOf(b.typeName) || (a.typeArguments?.length ?? 0) !== (b.typeArguments?.length ?? 0)) return null
    return every((a.typeArguments ?? []).map((argument, index) => () => compatible(argument, b.typeArguments[index], argumentWay(name, index, direction))))
  }
  if (ts.isArrayTypeNode(a)) return compatible(a.elementType, b.elementType, direction)
  if (ts.isTypeOperatorNode(a)) {
    return a.operator === b.operator && a.operator === ts.SyntaxKind.ReadonlyKeyword ? compatible(a.type, b.type, direction) : null
  }
  // Anything no rule knows — a tuple, a mapped or conditional type, `keyof` — has to stay as it was.
  return null
}

/**
 * Generic types that hold values the way a list does: what is in one goes the
 * way the type does, and so do a record's values.
 */
const HOLDERS = new Set(['Array', 'ReadonlyArray', 'Promise', 'PromiseLike', 'Readonly', 'Partial', 'Map', 'ReadonlyMap', 'Set', 'ReadonlySet', 'Iterable', 'AsyncIterable'])

/**
 * Which way a generic's argument goes. A record's keys are each a property it
 * must have, so a key added is a property a plugin must now write; any other
 * generic, `Required` among them, may use its argument in a way a line cannot
 * see. Those arguments are `fixed`: any change to them is a change.
 */
const argumentWay = (name, index, direction) => (HOLDERS.has(name) || (name === 'Record' && index === 1) ? direction : 'fixed')

/** Every check's reasons, or null as soon as one finds a change. */
const every = (checks) => {
  const reasons = []
  for (const check of checks) {
    const found = check()
    if (!found) return null
    reasons.push(...found)
  }
  return reasons
}

/** An object type: every property kept as it was, and any new one optional. */
const literalChange = (a, b, direction) => {
  const split = (node) => ({
    properties: new Map(node.members.filter(ts.isPropertySignature).map((member) => [textOf(member.name), member])),
    others: node.members.filter((member) => !ts.isPropertySignature(member)),
  })
  const before = split(a)
  const after = split(b)
  if (before.others.length !== after.others.length) return null
  const reasons = every([
    ...before.others.map((member, index) => () => compatible(member, after.others[index], direction)),
    ...[...before.properties].map(([name, property]) => () => {
      const now = after.properties.get(name)
      if (!now || listText(property.modifiers) !== listText(now.modifiers)) return null
      const loosened = !property.questionToken && now.questionToken
      if (!property.questionToken !== !now.questionToken && !(loosened && direction === 'input')) return null
      const found = compatible(property.type, now.type, direction)
      return found && loosened ? [{ rule: 'wider', text: `lets ${name} be left out` }, ...found] : found
    }),
  ])
  if (!reasons) return null
  const added = [...after.properties].filter(([name]) => !before.properties.has(name)).map(([, property]) => property)
  if (added.some((property) => !property.questionToken)) return null
  if (added.length) {
    const where = a.members.length > 1 ? `{ ${memberText(a.members[0])}; … }` : textOf(a)
    reasons.push({ rule: 'optional', text: `adds optional ${added.length > 1 ? 'properties' : 'property'} ${added.map(memberText).join(', ')} to ${where}` })
  }
  return reasons
}

/** A function: every parameter kept as it was, in its place, and any new one optional and after them. */
const signatureChange = (a, b, direction) => {
  if (listText(a.typeParameters) !== listText(b.typeParameters) || listText(a.modifiers) !== listText(b.modifiers)) return null
  if (ts.isMethodSignature(a) && (textOf(a.name) !== textOf(b.name) || !a.questionToken !== !b.questionToken)) return null
  const before = a.parameters
  const after = b.parameters
  if (after.length < before.length) return null
  // Counted as a caller counts them: `this` is not an argument.
  const position = (index) => before.slice(0, index).filter((parameter) => textOf(parameter.name) !== 'this').length + 1
  const argument = turned(direction)
  const reasons = every(before.map((parameter, index) => () => {
    const now = after[index]
    if (textOf(parameter.name) !== textOf(now.name) || !parameter.dotDotDotToken !== !now.dotDotDotToken) return null
    const loosened = !parameter.questionToken && now.questionToken
    if (!parameter.questionToken !== !now.questionToken && !(loosened && argument === 'input')) return null
    const found = compatible(parameter.type, now.type, argument)
    return found && loosened ? [{ rule: 'wider', text: `lets argument ${position(index)} be left out` }, ...found] : found
  }))
  if (!reasons) return null
  const added = after.slice(before.length)
  if (added.length) {
    if (before.at(-1)?.dotDotDotToken || added.some((parameter) => !parameter.questionToken || parameter.dotDotDotToken)) return null
    const first = position(before.length)
    reasons.push({ rule: 'optional', text: `adds optional trailing ${added.length > 1 ? 'parameters' : 'parameter'} ${added.map((parameter, index) =>
      `${first + index} (${parameter.type ? textOf(parameter.type) : 'any'})`).join(', ')}` })
  }
  const returns = compatible(a.type, b.type, direction)
  return returns ? [...reasons, ...returns] : null
}

/**
 * A union's or intersection's members, one for one. Members are listed in
 * the order of their text, so one that changed can move: each is matched to
 * the one it became. A union a plugin writes may gain members — each is a
 * value it may now also write — and nothing else may.
 */
const membersChange = (before, after, direction, union) => {
  const widening = union && direction === 'input'
  if (after.length < before.length || (after.length > before.length && !widening)) return null
  const taken = new Set()
  const left = []
  for (const member of before) {
    const same = after.findIndex((one, index) => !taken.has(index) && textOf(one) === textOf(member))
    if (same === -1) left.push(member)
    else taken.add(same)
  }
  const right = after.map((_, index) => index).filter((index) => !taken.has(index))
  const match = (index, used) => {
    if (index === left.length) return []
    for (const candidate of right) {
      if (used.has(candidate)) continue
      const reasons = compatible(left[index], after[candidate], direction)
      if (!reasons) continue
      used.add(candidate)
      const rest = match(index + 1, used)
      if (rest) return [...reasons, ...rest]
      used.delete(candidate)
    }
    return null
  }
  const used = new Set()
  const reasons = match(0, used)
  if (!reasons) return null
  const gained = right.filter((index) => !used.has(index)).map((index) => textOf(after[index]))
  return gained.length ? [...reasons, { rule: 'wider', text: `accepts ${gained.join(', ')} as well` }] : reasons
}

/**
 * Which way each line's value goes, read from a recorded surface: `input`
 * when a plugin only writes it, `read` when it only reads it, `both` when it
 * does either or the lines cannot tell, and `fixed` when a line uses the type
 * where its exact shape matters — as a record's keys, in `Required`, `keyof`,
 * a conditional or mapped type, a type parameter's constraint — or inside
 * such a type. A named type takes the direction of every place a line names
 * it, starting from the roots' (`ROOT_DIRECTIONS`) and turned round in a
 * parameter, and its members take the type's.
 */
export const directions = (entries, roots = ROOT_DIRECTIONS) => {
  const named = new Map()
  for (const [path, text] of Object.entries(entries)) {
    const parts = lineParts(path, text)
    // A named type's own line: its path is a name alone, and its value says what kind of type it is.
    if (parts && !/[.[(]/.test(path.replace(/<[^<>]*>/g, '')) && /^(?:interface|class|type|enum)\b/.test(parts.value)) named.set(parseable(path), path)
  }
  const ownerOf = new Map()
  const owner = (path) => {
    if (!ownerOf.has(path)) {
      let found = null
      for (const name of named.values()) {
        if ((path === name || (path.startsWith(name) && !/[\w$]/.test(path[name.length]))) && (!found || name.length > found.length)) found = name
      }
      ownerOf.set(path, found)
    }
    return ownerOf.get(path)
  }
  // Each line's references: the named type, and which way it goes relative to
  // the line — the `same` way, `turned` round, `both`, or `fixed`.
  const uses = []
  for (const [path, text] of Object.entries(entries)) {
    const parts = lineParts(path, text)
    const from = owner(path)
    if (!parts || !from) continue
    const visit = (node, relative) => {
      if (!node) return
      if (ts.isTypeReferenceNode(node)) {
        const name = textOf(node.typeName)
        if (named.has(name)) uses.push({ from, to: named.get(name), relative })
        node.typeArguments?.forEach((argument, index) => visit(argument, relative === 'fixed' ? 'fixed' : argumentWay(name, index, relative)))
        return
      }
      if (isSignature(node)) {
        for (const parameter of node.parameters) visit(parameter.type, relative === 'same' ? 'turned' : relative === 'turned' ? 'same' : relative)
        for (const parameter of node.typeParameters ?? []) visit(parameter, 'fixed')
        visit(node.type, relative)
        return
      }
      // Holders whose parts go the way they do: an object type, a union, a list, a tuple.
      const passes = ts.isTypeLiteralNode(node) || ts.isUnionTypeNode(node) || ts.isIntersectionTypeNode(node) || ts.isParenthesizedTypeNode(node) ||
        ts.isArrayTypeNode(node) || ts.isPropertySignature(node) || (ts.isTypeOperatorNode(node) && node.operator === ts.SyntaxKind.ReadonlyKeyword) ||
        ts.isTupleTypeNode(node) || ts.isNamedTupleMember(node) || ts.isOptionalTypeNode(node) || ts.isRestTypeNode(node)
      node.forEachChild((child) => visit(child, passes ? relative : 'fixed'))
    }
    const parsed = parseValue(parts.value)
    if (parsed) {
      visit(parsed.type, 'same')
      for (const parameter of parsed.typeParameters ?? []) visit(parameter, 'fixed')
    } else {
      // `interface<T extends X>`: what its type parameters name is used where its shape matters.
      for (const parameter of lineTypeParameters(parts.value)) visit(parameter, 'fixed')
    }
  }
  const way = new Map()
  for (const [name, direction] of Object.entries(roots)) if ([...named.values()].includes(name)) way.set(name, new Set([direction]))
  for (let moved = true; moved;) {
    moved = false
    for (const { from, to, relative } of uses) {
      for (const direction of way.get(from) ?? []) {
        const goes = direction === 'fixed' || relative === 'fixed' ? ['fixed'] : relative === 'both' ? ['input', 'read']
          : relative === 'same' ? [direction] : [turned(direction)]
        const set = way.get(to) ?? new Set()
        for (const one of goes) {
          if (!set.has(one)) {
            set.add(one)
            moved = true
          }
        }
        way.set(to, set)
      }
    }
  }
  const result = {}
  for (const path of Object.keys(entries)) {
    const set = way.get(owner(path)) ?? new Set()
    result[path] = set.has('fixed') ? 'fixed' : set.size === 1 ? [...set][0] : 'both'
  }
  return result
}

/** The type parameters of an `interface<…>` or `class<…>` line, parsed. */
const lineTypeParameters = (value) => {
  const list = /^(?:interface|class)(<.*>)$/.exec(value)?.[1]
  if (!list) return []
  const source = ts.createSourceFile('line.ts', `type __Line${parseable(list)} = 0;`, ts.ScriptTarget.Latest, true)
  const [statement] = source.statements
  return !source.parseDiagnostics?.length && statement && ts.isTypeAliasDeclaration(statement) ? [...(statement.typeParameters ?? [])] : []
}

/** One direction for a line from its direction in two surfaces: the same in both, or the most careful. */
const together = (was, is) => (was === 'fixed' || is === 'fixed' ? 'fixed' : was === is ? is : 'both')

/** The line a path belongs under: its group or its type; null for a type's own line. */
const parentOf = (path) => {
  // Where a type lives (`<packages/…>`) and a computed name (`[Symbol.iterator]`) hold dots of their own.
  const bare = path.replace(/<[^<>]*>/g, (text) => ' '.repeat(text.length)).replace(/\[[^\]]*\]/g, (text) => `[${' '.repeat(text.length - 1)}`)
  const signature = /(?:new)?\(\)(?:#\d+)?$/.exec(bare)
  if (signature) return path.slice(0, signature.index)
  const cut = Math.max(bare.lastIndexOf('.'), bare.lastIndexOf('['))
  return cut > 0 ? path.slice(0, cut) : null
}

// ------------------------------------------------------------------- steps

/**
 * What changed from one recorded surface to the next, and the version step
 * that needs. `changed` lists the lines that changed in a way a plugin may
 * depend on; `compatible` the ones that did not, each with the rule it passed
 * by and the reason. `required` lists members added to a type that was there
 * and that a plugin may write, which such a plugin must now supply: an added
 * line, but a major step. A line's direction is the same in both surfaces,
 * or the most careful of the two.
 */
export const diffSurfaces = (before, after, { roots = ROOT_DIRECTIONS } = {}) => {
  const fresh = Object.keys(after).filter((path) => !(path in before)).sort(compare)
  const removed = Object.keys(before).filter((path) => !(path in after)).sort(compare)
  const differing = Object.keys(after).filter((one) => one in before && before[one] !== after[one]).sort(compare)
  const changed = []
  const compatibleLines = []
  const required = []
  if (differing.length || fresh.length) {
    const was = directions(before, roots)
    const is = directions(after, roots)
    for (const path of differing) {
      const found = compatibleChange(path, before[path], after[path], together(was[path], is[path]))
      if (found) compatibleLines.push({ path, ...found })
      else changed.push(path)
    }
    for (const path of fresh) {
      const parent = parentOf(path)
      if (path.endsWith(' @deprecated') || !parent || !(parent in before) || !(parent in after)) continue
      const way = together(was[parent], is[path])
      // Under a type only read, any member may be added; where the exact shape matters, none may.
      if (way === 'fixed' || (way !== 'read' && !lineParts(path, after[path])?.head.endsWith('?: '))) required.push(path)
    }
  }
  const added = fresh.filter((path) => !required.includes(path))
  const step = removed.length || changed.length || required.length ? 'major' : added.length || compatibleLines.length ? 'minor' : 'none'
  return { added, removed, changed, required, compatible: compatibleLines, step }
}

/** The lines a step counted as compatible, the rule each passed by and why, as `--check` and `pnpm plugin-api` print them; empty when none. */
export const compatibleReport = (from, to, diff) => (diff.compatible.length
  ? [`${from} → ${to} counts ${diff.compatible.length === 1 ? 'one changed line' : `${diff.compatible.length} changed lines`} as compatible, a minor step:`,
    ...diff.compatible.map(({ path, rule, reason }) => `  ${path} (${rule}): ${reason}`)].join('\n')
  : '')

/** The smallest version after `from` that a step of this size allows. */
export const nextVersion = (from, step) => {
  const [major, minor, patch] = parseVersion(from)
  if (step === 'major') return `${major + 1}.0.0`
  if (step === 'minor') return `${major}.${minor + 1}.0`
  return `${major}.${minor}.${patch + 1}`
}

/** Whether going from `from` to `to` is a large enough step for `step`. */
export const stepAllows = (from, to, step) => {
  if (compareVersions(to, from) <= 0) return false
  const [a, b] = [parseVersion(from), parseVersion(to)]
  if (step === 'major') return b[0] > a[0]
  if (step === 'minor') return b[0] > a[0] || b[1] > a[1]
  return true
}

const listed = (diff, limit = 12) => {
  const lines = [
    ...diff.removed.map((path) => `  removed     ${path}`),
    ...diff.changed.map((path) => `  changed     ${path}`),
    ...diff.required.map((path) => `  required    ${path}`),
    ...diff.compatible.map(({ path, rule, reason }) => `  compatible  ${path} (${rule}): ${reason}`),
    ...diff.added.map((path) => `  added       ${path}`),
  ]
  return [...lines.slice(0, limit), ...(lines.length > limit ? [`  …and ${lines.length - limit} more`] : [])].join('\n')
}

const stepWords = (step) => (step === 'major' ? 'a major step: a line a plugin may depend on was removed or changed, or a member a plugin writes now has to be supplied'
  : 'at least a minor step: lines were only added, or changed in a way no plugin depends on')

// ----------------------------------------------------------- upgrade guides

export const guidePath = (version) => `${GUIDES}/${version}.md`

/** What a guide says about each breaking line, as the headings it says it under. */
const PARTS = ['What changed', 'How to move']

/**
 * Every recorded step to a new major version, with its breaking lines: each as
 * its path and the diff lines a guide quotes it by. The number decides, not
 * the lines, because the number is what refuses a plugin: one made for `^1.4`
 * does not run on 2.0.0 even if nothing it uses changed.
 */
export const majorSteps = (history) => (history?.versions ?? []).flatMap((entry, index, versions) => {
  const previous = versions[index - 1]
  if (!previous || parseVersion(entry.version)[0] <= parseVersion(previous.version)[0]) return []
  const { removed, changed, required } = diffSurfaces(previous.entries, entry.entries)
  // A deprecation is recorded as a word, so it is quoted by its path.
  const quote = (sign, entries, path) => `${sign} ${path.endsWith(' @deprecated') ? path : entries[path]}`
  const breaking = [
    ...removed.map((path) => ({ path, quote: [quote('-', previous.entries, path)] })),
    ...changed.map((path) => ({ path, quote: [quote('-', previous.entries, path), quote('+', entry.entries, path)] })),
    ...required.map((path) => ({ path, quote: [quote('+', entry.entries, path)] })),
  ].sort((a, b) => compare(a.path, b.path))
  return [{ from: previous.version, to: entry.version, breaking }]
})

/** A guide with its breaking lines in place and the words still to write. A type's members share its section. */
export const renderGuide = ({ from, to, breaking }) => {
  const paths = new Set(breaking.map((line) => line.path))
  const sectionOf = (path) => {
    const parent = path.endsWith(' @deprecated') ? path.replace(/ @deprecated$/, '') : parentOf(path)
    return paths.has(parent) ? sectionOf(parent) : path
  }
  const sections = new Map()
  for (const { path, quote } of breaking) sections.set(sectionOf(path), [...(sections.get(sectionOf(path)) ?? []), ...quote])
  const words = [`### ${PARTS[0]}`, '', 'TODO: say what changed and why.', '', `### ${PARTS[1]}`, '', 'TODO: say what a plugin does instead, with the old code and the new.', '']
  const [major, minor] = parseVersion(to)
  return [
    `# Plugin API ${to}: moving a plugin from ${from}`,
    '',
    `A HarnessDesk that provides plugin API ${to} refuses a plugin made for ${parseVersion(from)[0]}.x. Make each change below that touches what your plugin uses, then set \`engines.harnessdesk\` in its \`harnessdesk.plugin.json\` to \`^${major}.${minor}\`.`,
    '',
    ...(breaking.length ? [`In each block, \`-\` is a member as it was in ${from} and \`+\` as it is in ${to}. Parameter names are left out, so each reads \`_\`.`, ''] : []),
    ...[...sections].flatMap(([path, quotes]) => [`## \`${path}\``, '', '```diff', ...quotes, '```', '', ...words]),
    ...(breaking.length ? [] : ['## Why this is a new major version', '', ...words]),
  ].join('\n')
}

/** A guide's sections, one for each `## ` heading: the lines its code blocks hold, and the prose under each `### ` heading. */
const readGuide = (text) => {
  const sections = []
  let fence = null
  let part = null
  for (const line of text.split(/\r?\n/).map((one) => one.trimEnd())) {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
    if (mark && (!fence || (mark.startsWith(fence) && line.trim() === mark))) {
      fence = fence ? null : mark
    } else if (!fence && line.startsWith('## ')) {
      sections.push({ heading: line, quoted: new Set(), prose: {} })
      part = null
    } else if (!fence && line.startsWith('### ')) {
      part = line.slice(4).trim()
    } else if (sections.length && fence) {
      sections.at(-1).quoted.add(line)
    } else if (sections.length && part && line) {
      sections.at(-1).prose[part] = `${sections.at(-1).prose[part] ?? ''}${line}\n`
    }
  }
  return sections
}

/**
 * Why a major step's upgrade guide is not finished, as sentences that say what
 * to write; empty when it is. A guide is finished when a section quotes every
 * breaking line exactly as the history records it, and each such section says
 * in words, with no TODO left, what changed and how to move. Quoting the text
 * and not only the name means a line recorded again under the same version
 * asks for its section to be read again.
 */
export const guideProblems = ({ from, to, breaking }, text) => {
  const path = guidePath(to)
  const list = (lines) => lines.flatMap((line) => line.quote).map((line) => `  ${line}`).join('\n')
  const asks = `a diff block that quotes it, then "### ${PARTS[0]}" and "### ${PARTS[1]}" in words`
  if (text === null || text === undefined) {
    return [`${from} → ${to} is a major step, which refuses every plugin made for ${from}, and its upgrade guide ${path} is missing. Run \`${COMMAND}\` to write a skeleton of it, then say in it what changed and how to move.${breaking.length ? `\n${list(breaking)}` : ''}`]
  }
  const sections = readGuide(text)
  const quotes = (section, line) => line.quote.every((one) => section.quoted.has(one))
  const missing = breaking.filter((line) => !sections.some((section) => quotes(section, line)))
  const problems = []
  if (missing.length) {
    problems.push(`${path} leaves out ${missing.length === 1 ? 'a line' : `${missing.length} lines`} that ${from} → ${to} breaks. Each needs a section with ${asks}:\n${list(missing)}`)
  }
  // A major step that breaks no line still says why it is one, in a section of its own.
  if (!breaking.length && !sections.length) problems.push(`${path} says nothing yet. It needs a section with "### ${PARTS[0]}" and "### ${PARTS[1]}" in words.`)
  const unwritten = sections
    .filter((section) => !breaking.length || breaking.some((line) => quotes(section, line)))
    .flatMap((section) => PARTS.filter((part) => !section.prose[part] || /\bTODO\b/.test(section.prose[part])).map((part) => `  ${section.heading}: ${part}`))
  if (unwritten.length) problems.push(`${path} is not finished. Write these parts, in place of any TODO:\n${unwritten.join('\n')}`)
  return problems
}

/** Writes a skeleton for each major step that has no guide, never over one that is there, and returns what it wrote. */
export const writeGuides = (root, history) => majorSteps(history).filter((step) => {
  const path = join(root, guidePath(step.to))
  if (existsSync(path)) return false
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, renderGuide(step), { flag: 'wx' })
  return true
}).map((step) => guidePath(step.to))

const readGuideFile = (root) => (version) => {
  const path = join(root, guidePath(version))
  return existsSync(path) ? readFileSync(path, 'utf8') : null
}

// ------------------------------------------------------------------ checking

/** Why a history cannot be read as format 2, or null. */
const formatProblem = (history) => {
  const versions = history?.versions ?? []
  if (versions.length && history.format !== FORMAT) {
    return `${HISTORY} is not in format ${FORMAT}, which records each line's text. The file is written by \`${COMMAND}\`; restore it rather than editing it.`
  }
  for (const entry of versions) {
    const wrong = Object.entries(entry.entries ?? {}).filter(([path, text]) => !lineParts(path, text)).map(([path]) => path)
    if (wrong.length) {
      return `${HISTORY} records ${entry.version} with ${wrong.length === 1 ? 'a line' : `${wrong.length} lines`} that ${wrong.length === 1 ? 'is' : 'are'} not the text of ${wrong.length === 1 ? 'its' : 'their'} member (${wrong.slice(0, 3).join(', ')}${wrong.length > 3 ? ', …' : ''}). The file is written by \`${COMMAND}\`; restore it rather than editing it.`
    }
  }
  return null
}

/**
 * Every reason the recorded versions and the surface disagree, as sentences
 * that each say what to run. Pure, so a test hands it surfaces of its own;
 * `guide` answers a version's upgrade guide, or null when there is none.
 */
export const checkSurface = ({ version, record, history, report, expectedReport, guide = () => null }) => {
  const problems = []
  const versions = history?.versions ?? []
  // A record that is not each line's text cannot be compared, only distrusted.
  const unreadable = formatProblem(history)
  if (unreadable) return [unreadable]
  for (const entry of versions) {
    if (digestOf(entry.entries ?? {}) !== entry.digest) {
      problems.push(`${HISTORY} records ${entry.version} with a digest that does not match its entries. The file is written by \`${COMMAND}\`; restore it rather than editing it.`)
    }
  }
  versions.forEach((entry, index) => {
    const previous = versions[index - 1]
    if (!previous) return
    if (compareVersions(entry.version, previous.version) <= 0) {
      problems.push(`${HISTORY} records ${entry.version} after ${previous.version}. Versions only go up.`)
      return
    }
    const diff = diffSurfaces(previous.entries, entry.entries)
    if (diff.step !== 'none' && !stepAllows(previous.version, entry.version, diff.step)) {
      problems.push(`${previous.version} → ${entry.version} is too small a step. The surface needs ${stepWords(diff.step)}, so the version after ${previous.version} is ${nextVersion(previous.version, diff.step)}. Set PLUGIN_API_VERSION in ${VERSION_FILE} to it, remove ${entry.version} from ${HISTORY}, and run \`${COMMAND}\`.\n${listed(diff)}`)
    }
  })
  for (const step of majorSteps(history)) problems.push(...guideProblems(step, guide(step.to)))
  const recorded = versions.find((entry) => entry.version === version)
  const last = versions.at(-1)
  if (!recorded) {
    problems.push(`PLUGIN_API_VERSION is ${version}, which ${HISTORY} does not record. Run \`${COMMAND}\` to record it.`)
  } else if (recorded !== last) {
    problems.push(`PLUGIN_API_VERSION is ${version}, but ${HISTORY} already records ${last.version} after it. Set PLUGIN_API_VERSION back to ${last.version}.`)
  } else {
    const diff = diffSurfaces(recorded.entries, record.entries)
    if (diff.step !== 'none') {
      problems.push(`The plugin API surface changed, but PLUGIN_API_VERSION is still ${version}. The change needs ${stepWords(diff.step)}: set PLUGIN_API_VERSION in ${VERSION_FILE} to ${nextVersion(version, diff.step)}, then run \`${COMMAND}\`.\n${listed(diff)}`)
    }
  }
  const reported = /^Version (\d+\.\d+\.\d+)/m.exec(report ?? '')?.[1]
  if (report === null || report === undefined) {
    problems.push(`${REPORT} is missing. Run \`${COMMAND}\` to write it.`)
  } else if (reported !== version) {
    problems.push(`${REPORT} is the report for ${reported ?? 'no version'}, and PLUGIN_API_VERSION is ${version}. Run \`${COMMAND}\` to write it again.`)
  } else if (report !== expectedReport) {
    problems.push(`${REPORT} does not match the sources. Run \`${COMMAND}\` to write it again, and commit what it changes.`)
  }
  return problems
}

/**
 * The history with `version` recorded, or the reason it cannot be. A changed
 * surface is never recorded under a version that is already recorded; the
 * one exception is a version this branch introduced, which `replaceable`
 * says, and which may be recorded again while the branch is still open.
 */
export const recordVersion = (history, version, record, { replaceable = () => false } = {}) => {
  const unreadable = formatProblem(history)
  if (unreadable) throw new Error(unreadable)
  const versions = [...(history?.versions ?? [])]
  const last = versions.at(-1)
  const entry = { version, digest: record.digest, entries: record.entries }
  if (last && last.version === version) {
    const diff = diffSurfaces(last.entries, record.entries)
    if (diff.step === 'none') return { history: { format: FORMAT, versions }, recorded: false }
    const previous = versions.at(-2)
    // Only a version this branch added may be recorded again: one already
    // on the upstream branches is what released plugins were checked
    // against, and the first is the baseline every step is measured from.
    if (!previous || !replaceable(version)) {
      throw new Error(`The plugin API surface changed since ${version} was recorded, and ${version} is already recorded. The change needs ${stepWords(diff.step)}: set PLUGIN_API_VERSION in ${VERSION_FILE} to ${nextVersion(version, diff.step)} and run \`${COMMAND}\` again.\n${listed(diff)}`)
    }
    if (previous) {
      const step = diffSurfaces(previous.entries, record.entries).step
      if (step !== 'none' && !stepAllows(previous.version, version, step)) {
        throw new Error(`${version} cannot record this surface: from ${previous.version} it needs ${stepWords(step)}. Set PLUGIN_API_VERSION in ${VERSION_FILE} to ${nextVersion(previous.version, step)} and run \`${COMMAND}\` again.\n${listed(diffSurfaces(previous.entries, record.entries))}`)
      }
    }
    versions[versions.length - 1] = entry
    return { history: { format: FORMAT, versions }, recorded: true }
  }
  if (last && compareVersions(version, last.version) <= 0) {
    throw new Error(`PLUGIN_API_VERSION is ${version}, which is not after ${last.version}, the last version ${HISTORY} records.`)
  }
  if (last) {
    const diff = diffSurfaces(last.entries, record.entries)
    if (diff.step !== 'none' && !stepAllows(last.version, version, diff.step)) {
      throw new Error(`${last.version} → ${version} is too small a step. The change needs ${stepWords(diff.step)}: set PLUGIN_API_VERSION in ${VERSION_FILE} to ${nextVersion(last.version, diff.step)} and run \`${COMMAND}\` again.\n${listed(diff)}`)
    }
  }
  versions.push(entry)
  return { history: { format: FORMAT, versions }, recorded: true }
}

/** What the last recorded step counted as compatible, and why; empty when it counted nothing. */
export const lastStepReport = (history) => {
  const [previous, last] = (history?.versions ?? []).slice(-2)
  return previous && last ? compatibleReport(previous.version, last.version, diffSurfaces(previous.entries, last.entries)) : ''
}

// -------------------------------------------------------------------- writing

export const renderReport = ({ version, stable, proposed }) => {
  const block = (entries) => ['```text', ...(entries.length ? entries.map((entry) => entry.line) : ['(none)']), '```']
  return [
    '# Plugin API surface',
    '',
    `Version ${version}. Written by \`${COMMAND}\` from the sources; do not edit it by hand.`,
    '',
    'Every member a plugin can reach, one line each: what `ctx` offers (`HarnessContext`), the plugin definition (`HarnessPluginModule`, `HarnessPlugin`) and `harnessdesk.plugin.json` (`PluginManifestFile`), with each named type they use from `cordis-host` and `protocol` listed under its own name. `readonly` and `?` are as declared; `{…}` is a group whose members follow it. `docs/extending.md` says what the version promises and which step a change needs.',
    '',
    '## Stable',
    '',
    ...block(stable),
    '',
    '## Proposed',
    '',
    'Members a plugin gets only by naming them in its manifest\'s `proposedApi`. They are outside the version: any release may change or withdraw them.',
    '',
    ...block(proposed),
    '',
  ].join('\n')
}

const readJson = (path) => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { versions: [] })
const writeHistory = (path, history) => writeFileSync(path, `${JSON.stringify(history, null, 2)}\n`)

/**
 * Whether `version` is recorded on the branch this one will land on. A
 * version recorded there has shipped to someone and is never recorded again.
 */
const recordedUpstream = (root, version) => {
  for (const base of ['origin/development', 'origin/main']) {
    try {
      const at = execFileSync('git', ['merge-base', 'HEAD', base], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
      const text = execFileSync('git', ['show', `${at}:${HISTORY}`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      if ((JSON.parse(text).versions ?? []).some((entry) => entry.version === version)) return true
    } catch {
      // No such base, or no history there yet: nothing recorded on it.
    }
  }
  return false
}

const main = () => {
  const check = process.argv.includes('--check')
  const version = declaredVersion(repo)
  const surface = readSurface(repo)
  const record = recordOf(surface.stable)
  const historyPath = join(repo, HISTORY)
  const reportPath = join(repo, REPORT)
  const expectedReport = renderReport({ version, ...surface })
  if (check) {
    const problems = checkSurface({
      version,
      record,
      history: readJson(historyPath),
      report: existsSync(reportPath) ? readFileSync(reportPath, 'utf8') : null,
      expectedReport,
      guide: readGuideFile(repo),
    })
    problems.push(...typesProblems(repo, expectedReport))
    if (problems.length) {
      for (const problem of problems) console.error(`plugin API: ${problem}\n`)
      process.exit(1)
    }
    console.log(`plugin API: ${version}, ${surface.stable.length} stable lines and ${surface.proposed.length} proposed, as recorded.`)
    const compatibleLines = lastStepReport(readJson(historyPath))
    if (compatibleLines) console.log(`plugin API: ${compatibleLines}`)
    return
  }
  let result
  try {
    result = recordVersion(readJson(historyPath), version, record, { replaceable: (one) => !recordedUpstream(repo, one) })
  } catch (error) {
    console.error(`plugin API: ${error.message}`)
    process.exit(1)
  }
  if (result.recorded) writeHistory(historyPath, result.history)
  writeFileSync(reportPath, expectedReport)
  console.log(`plugin API: wrote ${REPORT} for ${version}${result.recorded ? `, and recorded ${version} in ${HISTORY}` : ''}.`)
  const types = writeTypes(repo, expectedReport)
  for (const problem of types.problems) console.error(`plugin API: ${problem}`)
  if (types.problems.length) process.exitCode = 1
  const compatibleLines = lastStepReport(result.history)
  if (compatibleLines) console.log(`plugin API: ${compatibleLines}`)
  for (const path of writeGuides(repo, result.history)) console.log(`plugin API: wrote a skeleton of ${path}.`)
  for (const step of majorSteps(result.history)) {
    for (const problem of guideProblems(step, readGuideFile(repo)(step.to))) console.log(`plugin API: ${problem}`)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
