#!/usr/bin/env node
/**
 * Every host method has somewhere to be called from.
 *
 * The compiler already holds the other direction: a method declared on the
 * wire and not answered by the host does not build (`methods.test.ts` pins
 * the table). Nothing held this one, and it is the direction that rots —
 * a capability is built end to end, the surface that was going to use it is
 * cut or postponed, and what is left is a method that works, is validated,
 * is tested, and cannot be reached by any person using the app.
 *
 * Ten agents reading this repository for an hour found four of them
 * independently, which is the argument for a gate rather than a habit:
 * `credentials/delete` meant a stored key could be created and never
 * removed; `team/inbound` meant a room could be silenced only in whole;
 * `capability/list` meant "what applies here" had no asker; and
 * `runtime/plugin/setEnabled` was `install`/`uninstall` under a name that
 * said otherwise — the dangerous kind, because a caller reading the name
 * would have shipped a "disable" that deletes.
 *
 * A method with no caller is not automatically a bug. Two of them are the
 * pull half of a push the renderer already receives whole. So the check is
 * not "none of them" but "these, and no others": the set is pinned below
 * with a reason each, and drift in either direction fails. Wiring one up
 * fails until its line is removed, which is the point — the removal is the
 * commit saying it is reachable now.
 *
 *   node script/check-reachable.mjs
 */

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from '@typescript/typescript6'

import { withoutComments } from './lib/without-comments.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/**
 * Where a person's action can start: the renderer, desktop menus and deep
 * links, and the read client library and command line.
 *
 * Not `packages/server` or `packages/plugins`: the host calling its own
 * method proves nothing about reachability, which is the whole mistake this
 * catches.
 */
const CALLERS = ['packages/ui/src', 'packages/desktop/electron', 'packages/client/src', 'packages/cli/src']
// The restricted native Lead child dispatches this closed tool map through the client
// (`packages/lead/src/tools.ts` imports it; Settings › Lead offers its methods as rules).
// It is an actual caller surface, not the host mapping methods back to itself.
const LEAD_CALLER = 'packages/protocol/src/lead-tools.ts'
// How the window sends a backup to restore, whole or in pieces. It counts only while a caller above sends one with it.
const BACKUP_CALLER = { file: 'packages/protocol/src/backup-transfer.ts', sends: /\bsendBackupImport\s*\(/ }

/**
 * The methods no surface calls, and why each is allowed to stay that way.
 *
 * Anything not on this list must be reachable. Anything on it must still be
 * unreachable — a stale entry is a claim about the code that is no longer
 * true, and those are worse than no claim at all.
 */
const UNREACHED = {
  'lead/mentionBudget/read':
    'the daily allowance for reading mentions with an API key; Settings › Lead shows no money, and it keeps its default until that path goes',
  'lead/mentionBudget/configure':
    'likewise: whether mentions are read at all is the person’s, under What it does on its own',
  'session/search':
    'asks one agent for chats it keeps for itself; the filter and the palette find the desk’s own only, and a window older than its host still asks',
  'git/record/attribute':
    'the raw attribution lookup is the pull half of the attribution already carried by git/record/list; the window reads those complete rows',
  'phone/sessions/list':
    'a paired phone is the caller, over the phone link: its allowlist is `PHONE_POLICY`, and the iOS app is outside the directories searched',
  'phone/unpair':
    'likewise — a paired phone removes itself here when the person chooses Disconnect; the window removes a phone with phone/revoke',
  'phone/alerts/read':
    'likewise — a paired phone asks whether a notification can reach it while its app is closed; the answer is about the phone that asks',
  'phone/teams/list':
    'likewise — the paired phone reads Teams through this projection, and the window already holds the full records',
  'phone/dashboard/read':
    'likewise — the paired phone reads spend and seats through this projection; the window has the usage dashboard itself',
  'phone/sessions/search':
    'likewise — the paired phone looks for words inside the conversations it lists; the window searches with transcripts/searchPage',
  'workspace/read':
    'likewise — the paired phone asks for its snapshot of the work under this name, which the iOS app ships with; the window reads the planes themselves',
  'workspace/sessions/list':
    'likewise — the native phone pages active and archived sessions here; its Swift caller is outside the directories searched',
  'workspace/session/start':
    'likewise — the native phone starts an ordinary session here; the window uses session/create and turn/send',
  'workspace/agent/models':
    'likewise — a paired phone or browser asks here what the agent it is picking offers; the window uses runtime/warm and runtime/sessionDefaults directly',
  'workspace/session/opened':
    'likewise — the native phone marks a visible session opened here; its Swift caller is outside the directories searched, and the window uses session/opened',
  'workspace/session/send':
    'likewise — the native phone replies here; the window uses turn/send directly',
  'workspace/session/option':
    'likewise — a paired phone changes a session’s permission control here; the window uses session/options/set directly',
  'workspace/session/model':
    'likewise — a paired phone changes a session’s model and effort here; the window uses session/options/set directly',
  'workspace/session/rename':
    'likewise — a paired phone renames here; the desktop uses session/setTitle',
  'workspace/session/archive':
    'likewise — a paired phone archives and restores here; the desktop uses session/archive',
  'workspace/session/pin':
    'likewise — a paired phone changes host pins here; the desktop uses session/pin',
  'workspace/session/delete':
    'likewise — a paired phone requests the desktop deletion path here; the desktop uses session/delete',
  'workspace/session/queue':
    'likewise — the native phone continues or discards a held queue here; its Swift caller is outside the directories searched, and the window uses turn/queue/flush, turn/queue/cancel and turn/queue/clear',
  'workspace/stop':
    'likewise — the native phone stops a turn here; the window uses turn/interrupt directly',
  'workspace/session/changes':
    'the paired iOS app opens a session\'s change from DexLive.swift; the window reads Git itself',
  'workspace/thread/photos':
    'the paired iOS app reads attached photos from DexLive.swift outside the scanned directories',
  'workspace/thread/read':
    'likewise — the paired phone reads one conversation through this redacted projection; the window opens the session itself',
  'workspace/approval/decide':
    'likewise — the paired phone answers an approval here; the window answers through `approval/respond`, which this calls',
  'workspace/question/answer':
    'the paired iOS app submits structured answers from ConversationReply.swift outside the scanned directories',
  'workspace/team/start':
    'the paired iOS app starts a Team from WorkStore.swift outside the scanned directories',
  'workspace/team/flows':
    'likewise — a paired phone lists the saved Flows it can start in a project; the window reads flow/catalog',
  'workspace/team/preview':
    'likewise — a paired phone asks what starting a saved Flow would do, and the host keeps the token; the window previews with flow/preview',
  'workspace/team/receipt':
    'likewise — a paired phone asks what became of a start whose answer never arrived; the window starts with flow/start-goal and holds the answer',
  'workspace/team/run/read':
    'likewise — a paired phone reads a Team\u2019s Run, its checks and its reviews through this projection; the window reads flow/execution and the evidence itself',
  'workspace/team/changes':
    'likewise — a paired phone reads the writing seat\u2019s change; the window opens Review on the seat',
  'workspace/team/stop':
    'likewise — a paired phone stops a Team\u2019s Run under its own key; the window stops with flow/execution/stop',
  'workspace/session/continueInCopy':
    'For a paired phone: continues a conversation another app holds in a copy, once per key (docs/phone-actions.md). The window has `session/fork`.',
  'workspace/session/steer':
    'For a paired phone: adds the person’s words to the turn that is running, once per key (docs/phone-actions.md). The window has `turn/steer`.',
  'workspace/session/unread':
    'For a paired phone: the opposite of `workspace/session/opened`. The window has `session/markUnread`.',
  'workspace/session/tasks':
    'For a paired phone: a session’s background tasks by name, with no output. The window has `tasks/list`.',
  'workspace/session/task/stop':
    'For a paired phone: stops the one task that was listed. The window has `tasks/stop`.',
  'workspace/team/findings':
    'For a paired phone: a review’s findings, to read. The window has `finding/list`.',
  'workspace/team/findings/decide':
    'For a paired phone or browser: decides waiting findings once per key. The window has `finding/decide`.',
  'workspace/team/check/preview':
    'For a paired phone: what running a check of the Team’s Run again would do, held under the phone’s key. The window has `flow/preview`.',
  'workspace/team/check/retry':
    'For a paired phone: runs the looked-at check again, once per key. The window has `flow/check/retry`.',
  'workspace/team/wrap':
    'likewise — the native phone wraps a Team whose Lead result the person accepted; the window wraps through goal/preview and goal/wrap',
  'team/rooms':
    'likewise — every room a workspace holds arrives by push, so nothing needs to ask',
  'phone/triage/list':
    'likewise — the native phone lists mention triage decisions read only; the window reads them per trigger through trigger/decisions',
  'phone/cards/list':
    'likewise — the native phone lists plugins\' cards (docs/phone-cards.md); the window draws the same panels from its own snapshot',
  'phone/cards/read':
    'likewise — the native phone reads one card as data it draws itself',
  'phone/cards/media':
    'likewise — the native phone reads a card\'s picture or video in pieces; the window reads artifacts through artifacts/read',
  'phone/cards/press':
    'likewise — a button pressed on a phone card; the window runs a panel button through command/run',
  'phone/cards/answer':
    'likewise — the person\'s answer, on the phone, to the question a phone card\'s button asks first; the window asks in its own dialog',
  'phone/cards/notes':
    'likewise — the native phone reads the notes plugins sent it and its own mutes; the desk has no list of notes',
  'phone/cards/mute':
    'likewise — a phone mutes a plugin\'s notes for itself only; the window sends no notes to mute',
  'phone/signin/list':
    'the native phone lists which agents need a sign-in (docs/phone-sign-in.md); the window reads each agent\'s account through runtime/account',
  'phone/signin/start':
    'likewise — a phone the person allowed starts an agent\'s own sign-in here; the window calls runtime/login, which this calls',
  'phone/signin/code':
    'likewise — the phone hands back the code the vendor\'s page showed; the window calls runtime/login/code',
  'phone/signin/cancel':
    'likewise — the phone ends the sign-in it started; the window calls runtime/login/cancel',
  'screen/windows':
    'likewise — a paired phone with Use apps lists the desk\'s windows here (docs/phone-screen.md); the window reaches only screen/state, the switch and an id-less screen/stop',
  'screen/apps':
    'likewise — a paired phone with Use apps lists the apps it may open here',
  'screen/icons':
    'likewise — a paired phone with Use apps asks for the icons of the apps its list is about to draw',
  'screen/start':
    'likewise — a paired phone with Use apps starts its session here; the window never starts one',
  'screen/viewport':
    'likewise — a paired phone refits the window it shows to its own pane here',
  'screen/input':
    'likewise — a paired phone sends its taps, keys and text into the shown window here',
  'screen/keyframe':
    'likewise — a paired phone asks for a fresh picture after a decode error or a pause',
  'screen/stats':
    'likewise — a paired phone acknowledges the frames it decoded, which paces the stream',
}

/**
 * The method names, read from the validator table.
 *
 * That table rather than `wire.ts`: `knownMethods` is derived from it, so it
 * is the list the host will actually accept, and it is a flat object whose
 * keys are at one indentation — which is what makes this parseable without a
 * TypeScript pass. The type table in `wire.ts` nests its params, so the same
 * pattern there would match fields as well as methods.
 */
export const methodsIn = (source) => {
  const from = source.indexOf('paramsValidators')
  /* And stop at the table's own closing brace. Slicing to the end of the file
     was one later object literal away from inventing methods no host answers
     — review found it; the file has no such literal today, which is exactly
     how long that kind of thing stays true. A top-level `}` closes it,
     because the table is declared at column 0. */
  const rest = source.slice(from)
  const end = rest.search(/^\}/m)
  const table = end === -1 ? rest : rest.slice(0, end)
  /* Hyphens count as name characters: `\w` alone stopped `'flow/start-goal'`
     at the `-`, so the key failed to match at all and the method was neither
     counted nor flagged — a gate that could not see it. */
  return [...new Set(keysOf(table, source, new Set()))]
}

/**
 * The keys of one table, following its spreads.
 *
 * The table is assembled, not only written: `...goalValidators,` pulls a whole
 * domain in from a literal declared above it. Reading only the table's own
 * lines left every such group — `goal/*`, `insight/*`, `finding/*` — out of the
 * list, so none of them could fail however unreachable they were. A spread is
 * resolved to its own column-0 declaration and read with the same key pattern,
 * which keeps an unrelated literal elsewhere in the file out; one that names
 * nothing declared here throws, since skipping it is how the gap opened.
 */
const keysOf = (table, source, seen) => {
  const keys = []
  for (const line of table.matchAll(/^ {2}(?:'([a-z][\w-]*\/[\w/-]*)':|\.\.\.([A-Za-z_$][\w$]*),?\s*$)/gim)) {
    if (line[1]) {
      keys.push(line[1])
      continue
    }
    const name = line[2]
    if (seen.has(name)) continue
    seen.add(name)
    const declared = source.match(new RegExp(`^(?:export\\s+)?const\\s+${name.replace(/\$/g, '\\$')}\\b[^=\\n]*=\\s*\\{`, 'm'))
    if (!declared) throw new Error(`paramsValidators spreads \`...${name}\`, and no \`const ${name} = {\` is declared in the file.`)
    const body = source.slice(declared.index + declared[0].length)
    const close = body.search(/^\}/m)
    keys.push(...keysOf(close === -1 ? body : body.slice(0, close), source, seen))
  }
  return keys
}

/** Every file a call could be written in. */
const filesUnder = (dir) => {
  const out = []
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) out.push(...filesUnder(path))
    else if (/\.(ts|tsx|mjs|cjs|js)$/.test(name)) out.push(path)
  }
  return out
}

/**
 * A surface dispatch is a request(...) or client.call(...) whose first
 * argument is a literal method name. The compiler distinguishes these from
 * markers, comments, examples inside strings and concatenated arguments.
 * Tests are excluded by the caller: a test is not a person's surface.
 */
const isDispatch = (expression) =>
  (ts.isIdentifier(expression) && expression.text === 'request') ||
  (ts.isPropertyAccessExpression(expression) && (expression.name.text === 'request' ||
    (expression.name.text === 'call' && ts.isIdentifier(expression.expression) && expression.expression.text === 'client')))

/** Only this one native tool table counts. Arbitrary method properties elsewhere
 * are markers, not dispatches. Nonliteral or unknown aliases fail the gate. */
const leadToolsIn = (node, methods) => {
  let table = node.initializer
  while (table && (ts.isAsExpression(table) || ts.isSatisfiesExpression(table) || ts.isParenthesizedExpression(table))) table = table.expression
  if (!table || !ts.isObjectLiteralExpression(table)) throw new Error('LEAD_TOOLS must remain a closed literal map')
  return table.properties.map(entry => {
    if (!ts.isPropertyAssignment(entry) || !ts.isObjectLiteralExpression(entry.initializer)) throw new Error('Lead tool entries must remain closed literals')
    const method = entry.initializer.properties.find(property => ts.isPropertyAssignment(property) &&
      (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) && property.name.text === 'method')
    if (!method || !ts.isStringLiteral(method.initializer) || !methods.includes(method.initializer.text))
      throw new Error('Lead tool method must be one known literal host method')
    return method.initializer.text
  })
}

/** `sources` are texts, or `{ file, text }` so that each is parsed as what it is. */
export const reachedBy = (methods, sources) => {
  const calls = new Set()
  for (const source of sources) {
    const name = typeof source === 'string' ? 'source.ts' : source.file
    const code = typeof source === 'string' ? withoutComments(source) : withoutComments(source.text, name, { strict: true })
    const kind = /\.tsx$/.test(name) ? ts.ScriptKind.TSX : /\.[cm]?jsx?$/.test(name) ? ts.ScriptKind.JS : ts.ScriptKind.TS
    const file = ts.createSourceFile(name, code, ts.ScriptTarget.Latest, true, kind)
    const nativeLead = name.replaceAll('\\', '/').endsWith(LEAD_CALLER)
    const visit = (node) => {
      if (nativeLead && ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'LEAD_TOOLS')
        for (const method of leadToolsIn(node, methods)) calls.add(method)
      if (ts.isCallExpression(node) && isDispatch(node.expression)) {
        const first = node.arguments[0]
        if (first && ts.isStringLiteralLike(first)) calls.add(first.text)
      }
      ts.forEachChild(node, visit)
    }
    visit(file)
  }
  return new Set(methods.filter((method) => calls.has(method)))
}

/* Imported by `gates.test.mjs`, which tests the two parsers above, so the run
   itself is guarded: without this the import exits the test process before its
   second test — measured, and it took the whole file's report with it. */
const isMain = process.argv[1] != null && resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isMain) {
  const methods = methodsIn(readFileSync(join(root, 'packages/protocol/src/wire-validators.ts'), 'utf8'))
  if (methods.length < 100) {
    console.error(`Only ${methods.length} methods parsed out of the validator table — the parser has drifted.`)
    process.exit(1)
  }

  const sources = CALLERS.flatMap((dir) => filesUnder(join(root, dir)))
    .filter((file) => !/\.test\.[cm]?[jt]sx?$/.test(file))
    .map((file) => ({ file, text: readFileSync(file, 'utf8') }))

  sources.push({ file: join(root, LEAD_CALLER), text: readFileSync(join(root, LEAD_CALLER), 'utf8') })
  if (sources.some(({ file, text }) => BACKUP_CALLER.sends.test(withoutComments(text, file, { strict: true }))))
    sources.push({ file: join(root, BACKUP_CALLER.file), text: readFileSync(join(root, BACKUP_CALLER.file), 'utf8') })
  const reached = reachedBy(methods, sources)
  const unreached = methods.filter((method) => !reached.has(method))

  const problems = []
  for (const method of unreached) {
    if (!(method in UNREACHED)) {
      problems.push(
        `${method} is answered by the host and called by no surface.\n` +
          '      Give it one, delete it, or add it to UNREACHED in this file with the reason.',
      )
    }
  }
  for (const [method, why] of Object.entries(UNREACHED)) {
    if (!methods.includes(method)) {
      problems.push(`${method} is listed as unreachable and is not a method any more — drop the line.`)
    } else if (reached.has(method)) {
      problems.push(
        `${method} has a caller now, and is still listed as unreachable (“${why}”).\n` +
          '      Remove its line from UNREACHED in this file.',
      )
    }
  }

  if (problems.length === 0) {
    console.log(
      `${reached.size} of ${methods.length} host methods reachable from a surface; ` +
        `${Object.keys(UNREACHED).length} pinned as not.`,
    )
    process.exit(0)
  }

  console.error('Host methods and the surfaces that call them:\n')
  for (const problem of problems) console.error(`  - ${problem}`)
  process.exit(1)
}
