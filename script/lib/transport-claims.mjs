/**
 * Which phone transports the desk really opens, and what the docs say about them.
 *
 * A security story is only as good as its least careful sentence. For a while
 * `docs/open-and-hosted.md` said the desktop "does not open" the relay while
 * `packages/server/src/phone-link.ts` constructed `RelayLink` and
 * `docs/data-boundaries.md` listed the live WSS connection. Nothing failed:
 * the sentence was prose, and prose is checked by whoever happens to read it.
 *
 * So the transports are written down in `script/transport-claims.json`, each
 * with the source line that opens it and the tests that pin it, and this check
 * holds both ends:
 *
 * - a transport the ledger calls live must still be opened where it says, and
 *   still be pinned by a test that exists; and
 * - no sentence in the docs may say a live transport is not opened, not live,
 *   or not established. It fails naming the file and line.
 *
 * A sentence that only says *when* a transport is closed — "no relay
 * connection until Reachable from your phone is turned on", "turning Mobile
 * off closes LAN and relay" — is a true statement about a live lane, not a
 * denial of it, so a sentence with a condition in it is left alone. That is a
 * heuristic, kept narrow on purpose: it is here to catch the flat denial that
 * drifted once, not to parse English.
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

/** Present-tense denials that a lane is open. Past tense ("was not live") is history, not a claim. */
const DENIALS = [
  /\b(?:does|do)\s+not\s+(?:open|start|use|connect|establish|run|hold|wire)\b/i,
  /\b(?:doesn['’]t|don['’]t)\s+(?:open|start|use|connect|establish|run|hold|wire)\b/i,
  /\bnever\s+(?:opens|starts|connects|establishes|holds)\b/i,
  /\b(?:is|are)\s+not\s+(?:yet\s+)?(?:live|open|opened|wired|connected|implemented|used)\b/i,
  /\b(?:isn['’]t|aren['’]t)\s+(?:yet\s+)?(?:live|open|opened|wired|connected|implemented|used)\b/i,
  /\bnot\s+(?:yet\s+)?a\s+live\b/i,
  /\bno\s+live\b/i,
]

/** A sentence that states a condition describes when the lane is closed, which is compatible with it being live. */
const CONDITIONAL = /\b(?:until|unless|while|when|whenever|without|if|before|after|once|signed[- ]out|off)\b/i

/** Markdown read as sentences, each with the line it starts on. Code fences, tables and headings are skipped. */
export const sentencesOf = (text) => {
  const sentences = []
  let lines = [] // { line, text } for the paragraph being gathered
  let fenced = false
  const flush = () => {
    if (lines.length === 0) return
    // Join the paragraph, remembering where each source line starts in it.
    let body = ''
    const starts = []
    for (const one of lines) {
      if (body) body += ' '
      starts.push({ at: body.length, line: one.line })
      body += one.text.trim()
    }
    const lineAt = (offset) => {
      let line = starts[0].line
      for (const start of starts) if (start.at <= offset) line = start.line
      return line
    }
    // A sentence ends at . ! or ? before a capital or an opening mark; a semicolon does not end one.
    const pattern = /[^.!?]+(?:[.!?]+(?=\s+[A-Z`*_[(]|\s*$)|$)/g
    let match
    let from = 0
    const ends = []
    while ((match = pattern.exec(body)) !== null && match[0] !== '') ends.push(match.index + match[0].length)
    for (const end of ends.length ? ends : [body.length]) {
      const raw = body.slice(from, end)
      const lead = raw.length - raw.trimStart().length
      const sentence = raw.trim()
      if (sentence) sentences.push({ line: lineAt(from + lead), text: sentence })
      from = end
    }
    lines = []
  }
  text.split('\n').forEach((raw, index) => {
    const line = raw.trimEnd()
    if (/^\s*(```|~~~)/.test(line)) {
      flush()
      fenced = !fenced
      return
    }
    if (fenced) return
    if (line.trim() === '' || /^\s*(#|\||<!--|>)/.test(line)) {
      flush()
      return
    }
    if (/^\s*([-*+]|\d+\.)\s/.test(line)) flush()
    lines.push({ line: index + 1, text: line })
  })
  flush()
  return sentences
}

const termPattern = (term) => new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i')

/**
 * The sentences in one document that deny a live transport. Each is reported
 * at the line the sentence starts on, which is the line a reader jumps to.
 */
export const denialsIn = (path, text, transports) => {
  const found = []
  for (const sentence of sentencesOf(text)) {
    const denial = DENIALS.find((pattern) => pattern.test(sentence.text))
    if (!denial || CONDITIONAL.test(sentence.text)) continue
    for (const transport of transports) {
      if (!transport.live) continue
      if (!transport.terms.some((term) => termPattern(term).test(sentence.text))) continue
      found.push({ path, line: sentence.line, transport: transport.id, text: sentence.text })
    }
  }
  return found
}

/** The docs this check reads: every Markdown file under `docs/`, and the top-level ones people read first. */
export const docFiles = (root) => {
  const files = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      if (entry === 'node_modules' || entry.startsWith('.')) continue
      const full = join(dir, entry)
      if (statSync(full).isDirectory()) walk(full)
      else if (entry.endsWith('.md')) files.push(relative(root, full))
    }
  }
  if (existsSync(join(root, 'docs'))) walk(join(root, 'docs'))
  for (const top of ['README.md', 'VISION.md', 'SECURITY.md']) if (existsSync(join(root, top))) files.push(top)
  return files.sort()
}

/**
 * Every problem, as one line a person can act on.
 *
 * `testNames` is the map `check-claims.mjs` builds of every declared test name;
 * passing it in keeps one definition of "a test by that name exists".
 * `decisions.md` and the changelog are logs of what was true at the time, so
 * they are not read for denials.
 */
export const checkTransportClaims = ({ root, ledger, testNames, docs = docFiles(root) }) => {
  const problems = []
  const transports = ledger.transports ?? []
  for (const transport of transports) {
    const label = `transport ${transport.id}`
    if (!Array.isArray(transport.terms) || transport.terms.length === 0) {
      problems.push(`${label}: names no terms, so no sentence about it could be checked.`)
    }
    if (transport.live) {
      const source = transport.source ?? {}
      const file = source.path ? join(root, source.path) : null
      if (!file || !existsSync(file)) {
        problems.push(`${label}: the ledger says it is live, but its source ${source.path ?? '(none)'} does not exist.`)
      } else if (source.contains && !readFileSync(file, 'utf8').includes(source.contains)) {
        problems.push(
          `${label}: the ledger says ${source.path} opens it with “${source.contains}”, and that line is gone.\n` +
            `      If the lane was removed, mark it "live": false and correct the docs in the same commit.`,
        )
      }
      const pinned = transport.pinnedBy ?? []
      if (pinned.length === 0) problems.push(`${label}: live, and pinned by no test.`)
      for (const name of pinned) {
        if (!testNames.has(name)) problems.push(`${label}: no test is called “${name}”.`)
      }
    }
  }
  for (const path of docs) {
    if (/(^|\/)(decisions|CHANGELOG)\.md$/.test(path)) continue
    const text = readFileSync(join(root, path), 'utf8')
    for (const denial of denialsIn(path, text, transports)) {
      const transport = transports.find((one) => one.id === denial.transport)
      problems.push(
        `${denial.path}:${denial.line}: says the ${denial.transport} transport is not open, but it is live ` +
          `(${transport.source.path}).\n      “${denial.text}”`,
      )
    }
  }
  return problems
}
