#!/usr/bin/env node
/**
 * Nothing leaves the machine by itself, and the build says so.
 *
 * `docs/data-boundaries.md` promises that HarnessDesk sends no usage
 * analytics, that every request the app makes on its own is listed there, and
 * that what an agent's sign-in says goes nowhere but back to that agent's own
 * vendor. Until this check, all three were prose: one dependency, one `fetch`
 * or one import could change any of them and every test would stay green. A
 * desktop app in this same space shipped default-on analytics keyed by a hash
 * of the agent account ids it read from these same files, for most of a year,
 * and nothing in its build objected. This is the objection.
 *
 * It fails on three things, each a rule a reviewer can read in the doc:
 *
 * 1. **An analytics or telemetry SDK** in any workspace `package.json`, or
 *    anywhere in `pnpm-lock.yaml` — a dependency of a dependency counts,
 *    since it ships all the same. The names are `ANALYTICS` below.
 * 2. **A host the inventory does not list.** Every `http(s)://` or `ws(s)://`
 *    host named in a string of shipping source (`packages/*\/src` and
 *    `packages/desktop/electron`, tests and the preview rig left out) must be
 *    a row of the table in `docs/data-boundaries.md`, and every row must still
 *    be named somewhere, so the table and the code cannot drift apart in
 *    either direction. A row says whether the app requests the host, only
 *    links to it (your browser opens it), or only names it (a namespace, a
 *    claim key), and which agent's sign-in may travel to it. Loopback and the
 *    reserved placeholder names (`example.com`, `.invalid`, `.test`, …) are
 *    exempt; a host assembled at run time cannot be read here, which is what
 *    the doc's prose is for.
 * 3. **A sign-in going anywhere but home.** Only the modules in `READERS` may
 *    name an agent's credential or identity file (`SIGN_IN_FILES`). A reader
 *    may not reach — through any chain of value imports — the HarnessDesk
 *    account, picture, push or relay clients (`ACCOUNT_CLIENTS`), and those
 *    may not reach a reader. A reader may name only hosts whose row lists its
 *    own vendor. A reader that hashes something must say what, because a
 *    hashed account id is still the account id.
 *
 * Static, so it is a fence and not a proof: a value can still be carried out
 * through a module that imports both sides. What it guarantees is that doing
 * so means editing a module this file names, or a row the doc shows, in the
 * same diff — which is where a reviewer will see it.
 *
 *   node script/check-data-boundaries.mjs
 */
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

import ts from '@typescript/typescript6'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/**
 * Analytics, telemetry, error-reporting and session-replay SDKs, by package
 * name. A trailing `*` is a prefix. Deliberately wide: a false positive is a
 * line added here with a reason, and a miss is a release that reports home.
 */
export const ANALYTICS = [
  'posthog', 'posthog-*', '@posthog/*',
  '@sentry/*', 'raven', 'raven-js',
  '@amplitude/*', 'amplitude-js', 'amplitude',
  'mixpanel', 'mixpanel-*', '@mixpanel/*',
  '@segment/*', 'analytics-node', '@rudderstack/*', 'rudder-sdk-*',
  '@datadog/*', 'dd-trace',
  '@opentelemetry/exporter-*', '@opentelemetry/sdk-node', '@opentelemetry/sdk-trace-*',
  '@opentelemetry/sdk-logs', '@opentelemetry/sdk-metrics', '@opentelemetry/auto-instrumentations-*',
  'newrelic', '@newrelic/*',
  'bugsnag', '@bugsnag/*', 'rollbar', 'raygun', 'raygun4js', 'trackjs',
  'logrocket', 'logrocket-*', '@logrocket/*', '@fullstory/*', '@highlight-run/*', 'highlight.run',
  '@honeycombio/*', 'applicationinsights', '@microsoft/applicationinsights-*',
  'elastic-apm-node', '@elastic/apm-rum', '@grafana/faro-*',
  '@vercel/analytics', '@vercel/speed-insights',
  'plausible-tracker', '@aptabase/*', '@openpanel/*', '@jitsu/*', '@june-so/*', '@snowplow/*',
  'universal-analytics', 'react-ga', 'react-ga4', 'ga-4-react', '@google-analytics/*',
  'electron-google-analytics', 'electron-ga', 'insight',
  '@statsig/*', 'statsig-*', '@growthbook/*', '@launchdarkly/*', 'launchdarkly-*',
  '@hotjar/*', '@heap/*', '@countly/*', 'countly-sdk-*', '@umami/*', 'keen-tracking',
  'appcenter', 'appcenter-*', '@logtail/*', '@axiomhq/*',
]

/** Where shipping source lives, relative to the repository. */
export const SOURCE_ROOTS = ['packages/*/src', 'packages/desktop/electron', 'packages/ui/index.html', 'packages/ui/design.html']

/**
 * Source under the roots that never ships: the preview rig and the design
 * explorer render fixtures for frames and `pnpm design`, not the app.
 */
export const NOT_SHIPPED = [/^packages\/ui\/src\/preview\//, /^packages\/ui\/src\/design\/explorer\//]

/** An agent's credential or identity file, and whose it can be. Matched as a whole path segment. */
export const SIGN_IN_FILES = [
  { name: 'auth.json', vendors: ['codex', 'opencode'] },
  { name: '.claude.json', vendors: ['claude'] },
  { name: '.credentials.json', vendors: ['claude'] },
  { name: 'oauth_creds.json', vendors: ['gemini'] },
  { name: 'google_accounts.json', vendors: ['gemini'] },
  { name: 'acp_token.json', vendors: ['antigravity'] },
  { name: 'providers.json', vendors: ['cline'] },
  { name: 'credentials.json', vendors: ['devin'] },
  { name: 'github-copilot', vendors: ['copilot'] },
  { name: 'state.vscdb', vendors: ['cursor'] },
]

/**
 * The modules allowed to name a sign-in file, and why.
 *
 * - `vendors`: whose files it reads; the only sign-ins it may carry anywhere.
 *   Every sign-in file it names must be one of these vendors' (`*` for a
 *   module that only lists them).
 * - `role`: `reads` opens the file; `names` only lists it (and may not import
 *   the file system at all).
 * - `derives`: what it hashes, and where the hash stays. Required exactly when
 *   the module hashes anything.
 * - `endpoints`: each environment variable it reads that can move an endpoint
 *   (a name ending in a URL, base, host, endpoint or origin), and what the
 *   module does with it. A sign-in may follow the agent's own setting to the
 *   address the agent itself sends it to, and nowhere the agent would not.
 *   Required exactly for the variables the module names.
 * - `names`: each host it names whose inventory row is `name`, and why the
 *   string is not a request. A `name` row carries no sign-in, so a reader may
 *   not lean on one silently. Required exactly for those hosts.
 */
export const READERS = new Map([
  ['packages/server/src/accounts.ts', {
    vendors: ['codex'], role: 'reads',
    derives: 'a local fingerprint of the Codex sign-in, compared between account slots on this machine and never sent',
    names: { 'api.openai.com': "the namespace of a claim inside the id token, read on this machine; nothing is requested" },
  }],
  ['packages/server/src/installs/identity.ts', {
    vendors: ['gemini', 'opencode', 'cline', 'devin'], role: 'reads',
    endpoints: { GOOGLE_GEMINI_BASE_URL: 'only whether it is set, to tell a gateway sign-in apart; nothing is sent' },
  }],
  ['packages/server/src/installs/known-agents.ts', { vendors: ['*'], role: 'names' }],
  ['packages/server/src/usage/claude-file.ts', { vendors: ['claude'], role: 'reads' }],
  ['packages/server/src/usage/cline.ts', {
    vendors: ['cline'], role: 'reads',
    endpoints: { CLINE_API_BASE_URL: "the Cline agent's own API address, where the agent itself sends this token; the meter asks the same address" },
  }],
  ['packages/server/src/usage/copilot.ts', { vendors: ['copilot'], role: 'reads' }],
  ['packages/server/src/usage/cursor.ts', {
    vendors: ['cursor'], role: 'reads',
    derives: "a truncated hash of the Cursor account's subject, the local usage ledger's key for that account's rows; never sent",
  }],
  ['packages/server/src/usage/cursor-events.ts', { vendors: ['cursor'], role: 'reads' }],
  ['packages/server/src/usage/gemini.ts', { vendors: ['gemini'], role: 'reads' }],
  ['packages/claude-acp/src/usage.ts', { vendors: ['claude'], role: 'reads' }],
  ['packages/agent-inventory/src/locations.ts', { vendors: ['claude'], role: 'reads' }],
])

/** A sign-in file name that, in this one module, is not an agent's. */
export const NOT_SIGN_IN = [
  { file: 'packages/server/src/host.ts', name: 'credentials.json', reason: "HarnessDesk's own sealed credential store in its state folder" },
]

/** The clients that talk to the HarnessDesk account service and relay. */
export const ACCOUNT_CLIENTS = [
  'packages/server/src/harnessdesk-account.ts',
  'packages/server/src/account-picture.ts',
  'packages/server/src/phone-push.ts',
  'packages/phone-link/src/relay.ts',
]

/** The table in the doc this check reads, and the comment that marks it. */
export const INVENTORY_DOC = 'docs/data-boundaries.md'
export const INVENTORY_MARK = '<!-- hosts: script/check-data-boundaries.mjs -->'
export const KINDS = new Set(['request', 'link', 'name'])

// ---------------------------------------------------------------------------
// Rule 1: dependencies

const analyticsMatcher = (patterns) => (name) =>
  patterns.some((pattern) => (pattern.endsWith('*') ? name.startsWith(pattern.slice(0, -1)) : name === pattern))

/** `{ file, json }` for each manifest → problems, one per analytics dependency. */
export const dependencyProblems = (manifests, patterns = ANALYTICS) => {
  const isAnalytics = analyticsMatcher(patterns)
  const problems = []
  for (const { file, json } of manifests) {
    for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
      for (const name of Object.keys(json[field] ?? {})) {
        if (isAnalytics(name)) problems.push(`${file}: ${field} has ${name}, an analytics or telemetry SDK`)
      }
    }
  }
  return problems
}

/** Every package name the lockfile resolves, transitive ones included. */
export const lockfilePackages = (text) => {
  const names = new Set()
  let inPackages = false
  for (const line of text.split('\n')) {
    if (/^\S/.test(line)) inPackages = line === 'packages:' || line === 'snapshots:'
    if (!inPackages) continue
    const match = /^ {2}'?\/?((?:@[^/@\s']+\/)?[^/@\s']+)@/.exec(line)
    if (match) names.add(match[1])
  }
  return names
}

export const lockfileProblems = (text, patterns = ANALYTICS) => {
  const isAnalytics = analyticsMatcher(patterns)
  return [...lockfilePackages(text)].filter(isAnalytics).sort()
    .map((name) => `pnpm-lock.yaml: resolves ${name}, an analytics or telemetry SDK (a dependency of a dependency ships too)`)
}

// ---------------------------------------------------------------------------
// Reading source

const SOURCE_FILE = /\.(?:(?:m|c)?[jt]sx?|css|html)$/
/** A stylesheet or page: no imports, and its `url(...)`, `src` and `href` request hosts too. */
const MARKUP_FILE = /\.(?:css|html)$/

/**
 * A stylesheet's or page's text, one entry per line, with its comments blanked
 * so a note is never a finding and line numbers stay true.
 */
export const markupStringsOf = (text) =>
  text
    .replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\n]/g, ' '))
    .split('\n')
    .map((line, index) => ({ text: line, line: index + 1 }))
const SKIPPED_DIR = new Set(['node_modules', 'test', '__tests__', 'fixtures', 'dist'])
const isTestFile = (name) => /\.(?:test|spec)\.[^.]+$/.test(name) || name.endsWith('.d.ts')

/** Shipping source files under `roots`, repository-relative with forward slashes. */
export const shippingFiles = (base, roots = SOURCE_ROOTS, notShipped = NOT_SHIPPED) => {
  const files = []
  const walk = (dir) => {
    if (!existsSync(dir)) return
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (!SKIPPED_DIR.has(entry.name)) walk(path)
      } else if (SOURCE_FILE.test(entry.name) && !isTestFile(entry.name)) {
        files.push(relative(base, path).split(sep).join('/'))
      }
    }
  }
  for (const pattern of roots) {
    if (pattern.includes('*')) {
      const [head, tail] = pattern.split('/*/')
      const parent = join(base, head)
      if (!existsSync(parent)) continue
      for (const entry of readdirSync(parent, { withFileTypes: true })) {
        if (entry.isDirectory()) walk(join(parent, entry.name, tail))
      }
    } else if (existsSync(join(base, pattern)) && statSync(join(base, pattern)).isFile()) {
      files.push(pattern)
    } else {
      walk(join(base, pattern))
    }
  }
  return [...new Set(files)].filter((file) => !notShipped.some((re) => re.test(file))).sort()
}

const scriptKind = (file) =>
  file.endsWith('.tsx') || file.endsWith('.jsx') ? ts.ScriptKind.TSX
    : /\.(?:m|c)?js$/.test(file) ? ts.ScriptKind.JS
      : ts.ScriptKind.TS

const parse = (file, text) => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind(file))

/**
 * Every string a module's code holds, with its line: literals, template
 * pieces, regular expressions and JSX text. Comments are not code and are not read, so a note that
 * mentions a host or a file is never a finding.
 */
export const stringsOf = (file, text, source = parse(file, text)) => {
  const strings = []
  const visit = (node) => {
    if (
      ts.isStringLiteralLike(node) ||
      node.kind === ts.SyntaxKind.TemplateHead ||
      node.kind === ts.SyntaxKind.TemplateMiddle ||
      node.kind === ts.SyntaxKind.TemplateTail ||
      node.kind === ts.SyntaxKind.RegularExpressionLiteral ||
      node.kind === ts.SyntaxKind.JsxText
    ) {
      strings.push({ text: node.text, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1 })
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return strings
}

/**
 * The modules a module imports for their values. `import type` and
 * `export type` are erased before anything runs, so they carry nothing and are
 * not followed.
 */
export const valueImportsOf = (file, text, source = parse(file, text)) => {
  const specifiers = []
  const visit = (node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause
      const typeOnly =
        clause?.isTypeOnly === true ||
        (clause !== undefined && clause.name === undefined && clause.namedBindings !== undefined &&
          ts.isNamedImports(clause.namedBindings) && clause.namedBindings.elements.length > 0 &&
          clause.namedBindings.elements.every((element) => element.isTypeOnly))
      if (!typeOnly) specifiers.push(node.moduleSpecifier.text)
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      if (!node.isTypeOnly) specifiers.push(node.moduleSpecifier.text)
    } else if (
      ts.isCallExpression(node) && node.arguments.length > 0 && ts.isStringLiteralLike(node.arguments[0]) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
    ) {
      specifiers.push(node.arguments[0].text)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return specifiers
}

/** Workspace package name → its directory, from each `packages/*\/package.json`. */
export const workspacePackages = (base) => {
  const packages = new Map()
  const dir = join(base, 'packages')
  if (!existsSync(dir)) return packages
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const manifest = join(dir, entry.name, 'package.json')
    if (!entry.isDirectory() || !existsSync(manifest)) continue
    const json = JSON.parse(readFileSync(manifest, 'utf8'))
    if (typeof json.name === 'string') packages.set(json.name, `packages/${entry.name}`)
  }
  return packages
}

const firstExisting = (base, candidates) =>
  candidates.find((candidate) => existsSync(join(base, candidate)) && statSync(join(base, candidate)).isFile()) ?? null

/**
 * The source file an import names, or null for one outside the workspace
 * (Node built-ins, third-party packages). Built output is mapped back to its
 * source: `./x.js` is `./x.ts`, and a package's `dist/src` is its `src`.
 */
export const resolveImport = (base, from, specifier, packages) => {
  const asSource = (path) => {
    const stem = path.replace(/\.(?:m|c)?js$/, '')
    return firstExisting(base, [path, `${stem}.ts`, `${stem}.tsx`, `${stem}.mts`, `${path}.ts`, `${path}.tsx`, `${path}/index.ts`, `${path}/index.tsx`].map((p) => p.split(sep).join('/')))
  }
  if (specifier.startsWith('.')) {
    return asSource(join(dirname(from), specifier).split(sep).join('/'))
  }
  const match = /^((?:@[^/]+\/)?[^/]+)(?:\/(.*))?$/.exec(specifier)
  if (!match) return null
  const dir = packages.get(match[1])
  if (dir === undefined) return null
  return asSource(`${dir}/src/${match[2] ?? 'index'}`)
}

// ---------------------------------------------------------------------------
// Rule 2: hosts

const URL_PATTERN = /\b(?:https?|wss?):\/\/(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)/g

/** The hosts a string names. Regex escapes are read through, so `api\.github\.com` is a host too. */
export const hostsIn = (text) => {
  const plain = text.replace(/\\([./-])/g, '$1')
  const hosts = []
  for (const match of plain.matchAll(URL_PATTERN)) {
    const host = match[1].toLowerCase()
    const next = plain[match.index + match[0].length]
    // `https://api.${forge}` is assembled at run time: its piece here is not a host.
    if (next === '.' || next === '$' || next === '{' || next === undefined && !host.includes('.') && !isExempt(host)) continue
    if (!host.includes('.') && !host.startsWith('[') && host !== 'localhost') continue
    hosts.push(host)
  }
  return hosts
}

/** Loopback, and the names reserved for examples and tests (RFC 2606, RFC 6761). */
export const isExempt = (host) =>
  host === 'localhost' || host.endsWith('.localhost') ||
  /^127\.\d+\.\d+\.\d+$/.test(host) || host === '0.0.0.0' || host === '[::1]' || host === '[::]' ||
  /(?:^|\.)example\.(?:com|net|org)$/.test(host) ||
  host.endsWith('.example') || host.endsWith('.invalid') || host.endsWith('.test')

/**
 * The inventory table in the doc: host → { kind, vendors, line }.
 *
 * The table is the one after `INVENTORY_MARK`; its rows are
 * `` | `host` | kind | `vendor` `vendor` or — | what for | ``. A row that does
 * not read is a problem, never skipped.
 */
export const parseInventory = (markdown) => {
  const rows = new Map()
  const problems = []
  const lines = markdown.split('\n')
  const start = lines.findIndex((line) => line.trim() === INVENTORY_MARK)
  if (start === -1) return { rows, problems: [`${INVENTORY_DOC}: no inventory table (the line ${INVENTORY_MARK} marks it)`] }
  let seenTable = false
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index].trim()
    if (!line.startsWith('|')) {
      if (seenTable) break
      continue
    }
    seenTable = true
    const cells = line.slice(1, line.endsWith('|') ? -1 : undefined).split('|').map((cell) => cell.trim())
    if (cells[0] === 'Host' || /^-+$/.test(cells[0].replace(/:/g, ''))) continue
    const host = /^`([^`]+)`$/.exec(cells[0])?.[1]?.toLowerCase()
    const kind = cells[1]
    if (host === undefined || !KINDS.has(kind) || cells.length < 4) {
      problems.push(`${INVENTORY_DOC}:${index + 1}: a row reads as \`host\` | ${[...KINDS].join('/')} | sign-in | what for`)
      continue
    }
    if (rows.has(host)) problems.push(`${INVENTORY_DOC}:${index + 1}: ${host} is listed twice`)
    const vendors = [...cells[2].matchAll(/`([^`]+)`/g)].map((match) => match[1])
    rows.set(host, { kind, vendors, line: index + 1 })
  }
  if (!seenTable) problems.push(`${INVENTORY_DOC}: the inventory mark has no table after it`)
  return { rows, problems }
}

/** found: host → [{ file, line }] → problems in both directions. */
export const hostProblems = (found, rows) => {
  const problems = []
  for (const [host, places] of [...found].sort(([a], [b]) => a.localeCompare(b))) {
    if (rows.has(host)) continue
    for (const { file, line } of places) {
      problems.push(`${file}:${line}: names ${host}, which ${INVENTORY_DOC} does not list — add a row saying what the app does with it`)
    }
  }
  for (const [host, row] of rows) {
    if (!found.has(host)) problems.push(`${INVENTORY_DOC}:${row.line}: lists ${host}, which no shipping source names any more — remove the row`)
  }
  return problems
}

// ---------------------------------------------------------------------------
// Rule 3: sign-ins

/** The sign-in files a string names, as whole path segments. */
export const signInFilesIn = (text, files = SIGN_IN_FILES) => {
  const segments = new Set(text.split(/[/\\]/))
  return files.filter(({ name }) => segments.has(name)).map(({ name }) => name)
}

/** Whose a sign-in file can be. */
const vendorsOf = (name, files) => files.find((file) => file.name === name)?.vendors ?? []

/** An environment variable's name that can move where a request goes. */
const ENDPOINT_VARIABLE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_(?:URL|BASE|BASE_URL|HOST|ENDPOINT|ORIGIN)$/

/** Whether a module's code hashes, through `node:crypto` or Web Crypto. */
export const hashes = (text, imports) =>
  imports.some((specifier) => specifier === 'node:crypto' || specifier === 'crypto') && /\bcreate(?:Hash|Hmac)\s*\(/.test(text) ||
  /\bsubtle\s*\.\s*digest\s*\(/.test(text)

/** Every module reachable from `start` through value imports, `start` included. */
export const closureOf = (start, importsOf) => {
  const seen = new Set([start])
  const queue = [start]
  const via = new Map([[start, null]])
  while (queue.length > 0) {
    const file = queue.shift()
    for (const next of importsOf(file)) {
      if (seen.has(next)) continue
      seen.add(next)
      via.set(next, file)
      queue.push(next)
    }
  }
  return { seen, path: (to) => { const chain = []; for (let at = to; at !== null; at = via.get(at)) chain.unshift(at); return chain } }
}

/**
 * modules: file → { strings, imports (specifiers), resolved (files), text }.
 */
export const signInProblems = (modules, rows, { readers = READERS, clients = ACCOUNT_CLIENTS, files = SIGN_IN_FILES, notSignIn = NOT_SIGN_IN } = {}) => {
  const problems = []
  const exempt = (file, name) => notSignIn.some((entry) => entry.file === file && entry.name === name)
  const naming = new Map()
  for (const [file, module] of modules) {
    for (const { text, line } of module.strings) {
      for (const name of signInFilesIn(text, files)) {
        if (exempt(file, name)) continue
        if (!naming.has(file)) naming.set(file, [])
        naming.get(file).push({ name, line })
      }
    }
  }
  for (const [file, hits] of naming) {
    if (readers.has(file)) continue
    for (const { name, line } of hits) {
      problems.push(`${file}:${line}: names ${name}, an agent's sign-in file, but is not a reader in READERS (script/check-data-boundaries.mjs) — read it through one of those modules`)
    }
  }
  for (const [file, reader] of readers) {
    const module = modules.get(file)
    if (module === undefined) {
      problems.push(`READERS: ${file} does not exist — remove the entry`)
      continue
    }
    if (!naming.has(file)) problems.push(`READERS: ${file} no longer names a sign-in file — remove the entry`)
    if (!reader.vendors.includes('*')) {
      for (const { name, line } of naming.get(file) ?? []) {
        const owners = vendorsOf(name, files)
        if (!owners.some((vendor) => reader.vendors.includes(vendor))) {
          problems.push(`${file}:${line}: names ${name}, ${owners.join(' or ')}'s sign-in, but reads only ${reader.vendors.join('/')} sign-ins — add the vendor to its READERS entry, where a reviewer sees it`)
        }
      }
    }
    if (reader.role === 'names' && module.imports.some((specifier) => /^(?:node:)?fs(?:\/promises)?$/.test(specifier))) {
      problems.push(`${file}: is listed as only naming sign-in files, but imports the file system`)
    }
    const hashing = hashes(module.text, module.imports)
    if (hashing && !reader.derives) {
      problems.push(`${file}: reads a sign-in and hashes — a hashed account id is still the account id. Say what it derives and where it stays (\`derives\` in READERS)`)
    }
    if (!hashing && reader.derives) problems.push(`READERS: ${file} declares \`derives\` but no longer hashes — remove it`)
    const declared = reader.endpoints ?? {}
    const named = new Map()
    for (const { text, line } of module.strings) {
      if (ENDPOINT_VARIABLE.test(text) && !named.has(text)) named.set(text, line)
    }
    for (const [variable, line] of named) {
      if (!(variable in declared)) {
        problems.push(`${file}:${line}: reads sign-ins and names ${variable}, which can move where a request goes. Say what it does with it (\`endpoints\` in READERS)`)
      }
    }
    for (const variable of Object.keys(declared)) {
      if (!named.has(variable)) problems.push(`READERS: ${file} declares the endpoint ${variable} but no longer names it — remove it`)
    }
    if (reader.role === 'reads') {
      const declaredNames = reader.names ?? {}
      const namedHosts = new Set()
      for (const { text, line } of module.strings) {
        for (const host of hostsIn(text)) {
          const row = rows.get(host)
          if (isExempt(host) || row === undefined) continue
          if (row.kind === 'name') {
            namedHosts.add(host)
            if (!(host in declaredNames)) {
              problems.push(`${file}:${line}: reads sign-ins and names ${host}, whose row says it is never requested. Say why this string is not a request (\`names\` in READERS), or give the row its vendor`)
            }
            continue
          }
          if (!reader.vendors.some((vendor) => row.vendors.includes(vendor))) {
            problems.push(`${file}:${line}: reads ${reader.vendors.join('/')} sign-ins and names ${host}, whose row in ${INVENTORY_DOC} lists ${row.vendors.length ? row.vendors.join(', ') : 'no sign-in'} — a sign-in goes only to its own vendor`)
          }
        }
      }
      for (const host of Object.keys(declaredNames)) {
        if (!namedHosts.has(host)) problems.push(`READERS: ${file} declares the name ${host} but no longer names it as a \`name\` row — remove it`)
      }
    }
  }
  const importsOf = (file) => modules.get(file)?.resolved ?? []
  for (const reader of readers.keys()) {
    if (!modules.has(reader)) continue
    const { seen, path } = closureOf(reader, importsOf)
    for (const client of clients) {
      if (seen.has(client)) problems.push(`${reader}: reaches ${client} (${path(client).join(' → ')}) — a sign-in reader may not import the account or relay client`)
    }
  }
  for (const client of clients) {
    if (!modules.has(client)) {
      problems.push(`ACCOUNT_CLIENTS: ${client} does not exist — update the list`)
      continue
    }
    const { seen, path } = closureOf(client, importsOf)
    for (const reader of readers.keys()) {
      if (seen.has(reader)) problems.push(`${client}: reaches ${reader} (${path(reader).join(' → ')}) — the account or relay client may not import a sign-in reader`)
    }
  }
  return problems
}

// ---------------------------------------------------------------------------

/** Every problem in the repository at `base`. */
export const check = (base = root, options = {}) => {
  const problems = []

  const manifests = [join(base, 'package.json'), ...(existsSync(join(base, 'packages'))
    ? readdirSync(join(base, 'packages')).map((name) => join(base, 'packages', name, 'package.json'))
    : [])]
    .filter((path) => existsSync(path))
    .map((path) => ({ file: relative(base, path).split(sep).join('/'), json: JSON.parse(readFileSync(path, 'utf8')) }))
  problems.push(...dependencyProblems(manifests, options.analytics))
  const lockfile = join(base, 'pnpm-lock.yaml')
  if (existsSync(lockfile)) problems.push(...lockfileProblems(readFileSync(lockfile, 'utf8'), options.analytics))

  const docPath = join(base, INVENTORY_DOC)
  const { rows, problems: inventoryProblems } = existsSync(docPath)
    ? parseInventory(readFileSync(docPath, 'utf8'))
    : { rows: new Map(), problems: [`${INVENTORY_DOC}: missing`] }
  problems.push(...inventoryProblems)

  const packages = workspacePackages(base)
  const modules = new Map()
  const found = new Map()
  const files = shippingFiles(base, options.roots, options.notShipped)
  // Modules reached by an import but outside the scanned roots still join the
  // import graph, so a chain through one is followed.
  const pending = [...files]
  const scanned = new Set(files)
  while (pending.length > 0) {
    const file = pending.shift()
    const text = readFileSync(join(base, file), 'utf8')
    const markup = MARKUP_FILE.test(file)
    const source = markup ? null : parse(file, text)
    const strings = markup ? markupStringsOf(text) : stringsOf(file, text, source)
    const imports = markup ? [] : valueImportsOf(file, text, source)
    const resolved = imports.map((specifier) => resolveImport(base, file, specifier, packages)).filter((path) => path !== null)
    modules.set(file, { strings, imports, resolved, text })
    for (const next of resolved) {
      if (!modules.has(next) && !pending.includes(next)) pending.push(next)
    }
    if (!scanned.has(file)) continue
    for (const { text: value, line } of strings) {
      for (const host of hostsIn(value)) {
        if (isExempt(host)) continue
        if (!found.has(host)) found.set(host, [])
        found.get(host).push({ file, line })
      }
    }
  }
  problems.push(...hostProblems(found, rows))
  problems.push(...signInProblems(modules, rows, options))
  return problems
}

/* Both sides through realpath, as in check-verify-steps.mjs: comparing them
   any other way disables the command through a link, silently, at exit 0. */
const isMain =
  process.argv[1] != null && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))

if (isMain) {
  const problems = check()
  if (problems.length > 0) {
    process.stderr.write(
      'HarnessDesk promises that nothing leaves the machine by itself (docs/data-boundaries.md).\n' +
        'These changes would break that promise, or leave the doc describing something else:\n\n',
    )
    for (const problem of problems) process.stderr.write(`  ${problem}\n`)
    process.exit(1)
  }
  process.stdout.write('no analytics, every host listed, sign-ins stay with their readers\n')
}
