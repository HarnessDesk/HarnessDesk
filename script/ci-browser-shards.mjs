#!/usr/bin/env node
// Which browser specs one CI shard runs.
//
// Playwright's own `--shard=n/m` deals the suite out by how many tests each
// shard gets, and a test here takes anywhere from two seconds to three
// minutes: six shards of about the same count took from ten to twenty minutes,
// and the job was as slow as its slowest. This deals the spec *files* out by
// topic and by the time they took instead, so the shards finish together and
// each is named for what it runs.
//
//   node script/ci-browser-shards.mjs 3/8     the specs shard 3 of 8 runs, one path per line
//   node script/ci-browser-shards.mjs --count  how many shards the work in the environment needs
//
// What the environment says the run is (CI sets both; both default to the whole suite):
//
//   UI_SYSTEM_MATRIX=pr          a pull request's theme matrix (see playwright.ui-system.config.ts),
//                                dealt by `durations.pr.json`, with missing times scaled from the full table
//   UI_SYSTEM_SPECS='[...]'      only these spec files (a JSON list of `e2e/ui-system/…` paths)
//
// Both tables use two-worker-equivalent seconds per spec from the `list` reporter:
// `e2e/ui-system/durations.json` is for dev-server runs with coverage in both
// themes; `durations.pr.json` is for PR-matrix runs without coverage, using
// built pages where supported and the dev server elsewhere. Refresh the full
// table from completed recording runs and the PR table from completed
// PR-matrix shards. Merge partial refreshes into the existing table.
// A spec neither table knows counts as a typical one in its own regime.
//
//   gh run view <id> --log > run.log
//   node script/ci-browser-shards.mjs --refresh run.log … > e2e/ui-system/durations.json
//
// Use the PR table for a PR-matrix refresh. Only shard jobs count in a
// prefixed run log. Raw shard job logs work too. A spec's time is the median
// of its logs.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SUITE = 'e2e/ui-system'
const SPEC = /\.spec\.[cm]?[jt]sx?$/

// A recording shard targets this many recorded equivalent seconds: two workers plus about
// 100 seconds of setup, or 850 seconds (14m 10s) of planned wall time via
// plannedWallSeconds(SHARD_SECONDS, 100). MAX_SHARDS caps the runners, so the
// recording suite carries more per shard. A selection
// needs fewer runners; each unnecessary shard repeats that setup.
export const SHARD_SECONDS = 1500
export const MAX_SHARDS = 20
// The most of the account's hosted Linux machines one PR-matrix run may take. Idle
// machines of our own come on top of it (`extra`), one shard each.
export const PR_MATRIX_MAX_SHARDS = 12
export const PR_MATRIX_SHARD_SECONDS = 600

// Two workers share the recorded load; headroom checks allow 120 seconds of setup.
export function plannedWallSeconds(load, setupSeconds = 120) {
  return load / 2 + setupSeconds
}

const median = values => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

// Every spec file in the suite, as a path under it, in a stable order.
export function specFiles(root) {
  const walk = directory => readdirSync(directory, { withFileTypes: true })
    .flatMap(entry => entry.isDirectory() ? walk(join(directory, entry.name)) : [join(directory, entry.name)])
  return walk(join(root, SUITE)).filter(file => SPEC.test(file)).map(file => relative(join(root, SUITE), file)).sort()
}

// Recorded test seconds in this matrix's regime. Missing PR measurements use
// the median PR/full ratio of shared specs, keeping their estimates in PR units.
// Without overlap, the full times still stand in for the missing measurements.
export function recordedSeconds(root, matrix = 'full') {
  const full = JSON.parse(readFileSync(join(root, SUITE, 'durations.json'), 'utf8'))
  const file = join(root, SUITE, 'durations.pr.json')
  if (matrix !== 'pr' || !existsSync(file)) return full
  const pr = JSON.parse(readFileSync(file, 'utf8'))
  const ratio = median(Object.keys(pr).filter(spec => full[spec] !== undefined).map(spec => pr[spec] / full[spec])) ?? 1
  return { ...Object.fromEntries(Object.entries(full).map(([spec, seconds]) => [spec, seconds * ratio])), ...pr }
}

// How many shards the given specs need: enough that each carries about
// SHARD_SECONDS, at least one, at most MAX_SHARDS.
export function shardCount(specs, seconds, { matrix = 'full', extra = 0, target = matrix === 'pr' ? PR_MATRIX_SHARD_SECONDS : SHARD_SECONDS, max = matrix === 'pr' ? Math.min(MAX_SHARDS, PR_MATRIX_MAX_SHARDS + extra) : MAX_SHARDS } = {}) {
  const typical = median(Object.values(seconds)) ?? 1
  const total = specs.reduce((sum, spec) => sum + (seconds[spec] ?? typical), 0)
  // Never more shards than specs: a shard with nothing to run fails the workflow's guard against an empty deal.
  return Math.min(max, Math.max(1, specs.length), Math.max(1, Math.ceil(total / target)))
}

// The specs a run covers, as paths under the suite: all of them, or the list
// `UI_SYSTEM_SPECS` names. A name that is not a spec of the suite is an error and
// not an empty deal, so a typo cannot turn into a green run of nothing.
export function selectedSpecs(root, selection = process.env.UI_SYSTEM_SPECS) {
  const all = specFiles(root)
  if (!selection || selection === 'all') return all
  const prefix = `${SUITE}/`
  const named = JSON.parse(selection).map(path => (path.startsWith(prefix) ? path.slice(prefix.length) : path))
  const unknown = named.filter(spec => !all.includes(spec))
  if (unknown.length > 0) throw new Error(`not specs of ${SUITE}: ${unknown.join(', ')}`)
  return all.filter(spec => named.includes(spec))
}

// What each spec is about, in the words the job list shows. The first pattern
// that matches wins, and neighbours in this list share a machine when a topic is
// too small to fill one, so related topics stand next to each other.
const TOPICS = [
  ['Hover areas', /^hover-bounds|^sidebar-hover/],
  ['Sidebar', /^sidebar|^frame-contract-(left|sidebar)|^signin|^browser-pane-footer|^row-|^sortable-list/],
  ['Page layout', /^frame-contract-(page|top-bar|lists|settings)|^frame-page|^page-|^detail-head|^one-|^header-|^no-horizontal/],
  ['Settings and accounts', /^settings|^account|^runtime|^defaults|^storage|^first-run|^front-door|^usage|^quota|^window-limits|^model-/],
  ['Dashboard', /^dashboard|^frame-contract-dashboard|^needs-you|^notice|^frame-contract-reconcile/],
  ['Teams', /^team|^finished-teams|^board|^frame-contract-team|^room|^gone-room|^group-stall|^goal|^intake|^new-team|^agents-window|^frame-contract-agents|^side-by-side|^comparison|^race|^optional-judge/],
  ['Lead', /^lead/],
  ['Flows and runs', /^flow|^run|^stop-run|^saved-run|^steer|^template|^shape-graph|^background-task|^failed-test/],
  ['Library and plugins', /^library|^mcp|^skill|^capability|^plugin|^catalogue|^frame-contract-(library|plugins)/],
  ['Git and review', /^git|^review|^repository|^diff|^changes|^archive-worktrees|^new-worktree|^remove-worktree|^worktree|^publication|^provenance|^file|^frame-contract-review|^findings|^issue|^evidence/],
  ['Editor and tools', /^editor|^write-once|^terminal|^tool|^frame-(contract-tools|tool)|^right-panel|^narrow-right|^panel|^inspector|^compact|^annotate/],
  ['Chat', /^chats|^conversation|^message|^transcript|^live-transcript|^reply|^code-block|^trajectory|^reading|^context|^frame-contract-conversation|^cjk|^faces/],
  ['Composer', /^composer|^shared-composer|^project|^frame-contract-(composer|palette)/],
  ['Menus and dialogs', /^menu|^submenu|^dialog|^approval|^confirm|^popup|^frame-contract-(menus|dialogs|wide-menu|info)|^focus|^surface|^list-row|^reduced-motion/],
  ['Popups', /^frame-contract-popup/],
  ['Window layouts', /^frame-contract-(work|nonwork)/],
  ['Earlier fixes', /^frame|^round1|^sweep|^taste/],
  ['Design rules', /^rules|^guides|^preview-coverage|^container|^edge|^alignment|^metrics|^visual|^vertical|^css|^clock|^target|^key-value|^tables/],
]
const OTHER = TOPICS.length

export function topicOf(spec) {
  const index = TOPICS.findIndex(([, pattern]) => pattern.test(spec))
  return index === -1 ? OTHER : index
}

const topicName = index => TOPICS[index]?.[0] ?? 'Other screens'

// A shard is named for what it runs: up to three topics, in list order, leaving
// out any that is under a tenth of its time. When a topic fills more than one
// shard, each also names its longest spec, which is what tells them apart, so no
// name needs a number.
function names(shards, weight) {
  const plain = shards.map(({ specs, load }) => {
    const share = topic => specs.filter(spec => topicOf(spec) === topic).reduce((sum, spec) => sum + weight(spec), 0)
    const topics = [...new Set(specs.map(topicOf))].filter(topic => share(topic) >= load / 10).sort((a, b) => a - b).map(topicName)
    return topics.length > 3 ? `${topics.slice(0, 3).join(', ')} and more` : topics.join(', ')
  })
  return plain.map((name, index) => {
    if (plain.filter(other => other === name).length === 1) return name
    const longest = shards[index].specs.reduce((best, spec) => weight(spec) > weight(best) ? spec : best)
    return `${name}: ${longest.replace(SPEC, '').replaceAll('-', ' ')}`
  })
}

// A cut can only fall between neighbours, so one long spec may leave its shard
// heavy. Hand single specs from the heaviest shard to the lightest while that
// lowers the longest time and the heaviest is over a twentieth above the mean.
function even(shards, weight) {
  if (shards.length < 2) return
  const mean = shards.reduce((sum, shard) => sum + shard.load, 0) / shards.length
  for (;;) {
    const heavy = shards.reduce((most, shard) => shard.load > most.load ? shard : most)
    const light = shards.reduce((least, shard) => shard.load < least.load ? shard : least)
    if (heavy.load <= mean * 1.05) return
    // The spec that brings the two closest together.
    const after = spec => Math.max(heavy.load - weight(spec), light.load + weight(spec))
    const spec = heavy.specs.reduce((best, one) => after(one) < after(best) ? one : best)
    if (heavy.specs.length === 1 || after(spec) >= heavy.load) return
    heavy.specs.splice(heavy.specs.indexOf(spec), 1)
    heavy.load -= weight(spec)
    light.specs = [...light.specs, spec].sort()
    light.load += weight(spec)
  }
}

// Specs in topic order, cut into neighbouring runs whose loads are as even as
// they can be; the high power makes the heaviest one count most. A shard is then
// about something, and a failure's job name says where to look. Deterministic, so
// the shards of one run never disagree.
export function plan(specs, seconds, total) {
  const typical = median(Object.values(seconds)) ?? 1
  const weight = spec => seconds[spec] ?? typical
  const ordered = [...specs].sort((a, b) => topicOf(a) - topicOf(b) || (a < b ? -1 : 1))
  const count = Math.min(total, ordered.length)
  const before = [0]
  for (const spec of ordered) before.push(before.at(-1) + weight(spec))
  // best[end]: the least cost of the first `end` specs in the shards cut so far.
  let best = before.map((_, end) => end === 0 ? 0 : Infinity)
  const cuts = []
  for (let shard = 1; shard <= count; shard += 1) {
    const next = before.map(() => Infinity)
    const cut = before.map(() => 0)
    for (let end = shard; end <= ordered.length - (count - shard); end += 1) {
      for (let start = end - 1; start >= shard - 1; start -= 1) {
        const load = before[end] - before[start]
        const alone = load ** 8
        const cost = best[start] + alone
        if (cost < next[end]) { next[end] = cost; cut[end] = start }
        else if (alone > next[end]) break
      }
    }
    best = next
    cuts.push(cut)
  }
  const shards = []
  for (let shard = count, end = ordered.length; shard > 0; shard -= 1) {
    const start = cuts[shard - 1][end]
    shards.unshift({ load: before[end] - before[start], specs: ordered.slice(start, end).sort() })
    end = start
  }
  even(shards, weight)
  const named = names(shards, weight)
  const dealt = shards.map((shard, index) => ({ name: named[index], ...shard }))
  while (dealt.length < total) dealt.push({ name: 'Nothing to run', load: 0, specs: [] })
  return dealt
}

// Two-worker-equivalent seconds per spec out of shard jobs' `list` reporter lines:
// `✓  12 e2e/ui-system/row-box.spec.ts:81:1 › a title (5.0s)`. A spec's time
// in one log is the sum of its tests; across logs, the median. Unprefixed lines
// count too, so plain shard logs and mixed logs keep working.
export function secondsFromLogs(logs) {
  const timed = /(?:✓|✘)\s+\d+ e2e\/ui-system\/(\S+?\.spec\.[cm]?[jt]sx?):\d+:\d+ › .* \(([\d.]+)(ms|s|m)\)\s*$/
  // A skipped test has no time, but its file is still in the suite and still has to run somewhere.
  const skipped = /-\s+\d+ e2e\/ui-system\/(\S+?\.spec\.[cm]?[jt]sx?):\d+:\d+ › /
  const perLog = new Map()
  for (const log of logs) {
    const sums = new Map()
    const workers = new Map()
    for (const text of log.split('\n')) {
      // eslint-disable-next-line no-control-regex
      const plain = text.replace(/\u001b\[[0-9;]*m/g, '')
      // `gh run view --log` puts `<job>\t<step>\t` before every line; a plain shard log has no such prefix.
      const prefix = /^([^\t]+)\t[^\t]*\t/.exec(plain)
      if (prefix && !/^(?:Browser tests: .+|UI system browser integration shard \d+\/\d+)$/.test(prefix[1])) continue
      const key = prefix?.[1] ?? 'plain'
      const running = /\bRunning \d+ tests? using (\d+) workers?\b/.exec(plain)
      if (running && Number(running[1]) > 0) workers.set(key, Number(running[1]))
      const match = timed.exec(plain)
      if (match) {
        const unit = { ms: 0.001, s: 1, m: 60 }[match[3]]
        // Two-worker equivalents let the same deal compare built pages (three
        // workers) with the compiling dev server (two). Old logs default to two.
        sums.set(match[1], (sums.get(match[1]) ?? 0) + Number(match[2]) * unit * 2 / (workers.get(key) ?? 2))
      } else {
        const skip = skipped.exec(plain)
        if (skip && !sums.has(skip[1])) sums.set(skip[1], 0)
      }
    }
    for (const [spec, total] of sums) perLog.set(spec, [...(perLog.get(spec) ?? []), total])
  }
  return Object.fromEntries([...perLog].sort(([a], [b]) => a < b ? -1 : 1).map(([spec, totals]) => [spec, Math.max(1, Math.round(median(totals)))]))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../', import.meta.url))
  const [first, ...rest] = process.argv.slice(2)
  const matrix = process.env.UI_SYSTEM_MATRIX === 'pr' ? 'pr' : 'full'
  const refuse = message => {
    process.stderr.write(`${message}\n`)
    process.exit(2)
  }
  try {
    if (first === '--refresh') {
      process.stdout.write(`${JSON.stringify(secondsFromLogs(rest.map(file => readFileSync(file, 'utf8'))), null, 2)}\n`)
    } else if (first === '--count') {
      process.stdout.write(`${shardCount(selectedSpecs(root), recordedSeconds(root, matrix), { matrix })}\n`)
    } else {
      const match = /^(\d+)\/(\d+)$/.exec(first ?? '')
      const index = Number(match?.[1])
      const total = Number(match?.[2])
      if (!match || index < 1 || index > total) refuse('usage: node script/ci-browser-shards.mjs <shard>/<shards>   (for example 3/8)')
      const shard = plan(selectedSpecs(root), recordedSeconds(root, matrix), total)[index - 1]
      process.stdout.write(shard.specs.map(spec => `${SUITE}/${spec}\n`).join(''))
    }
  } catch (error) {
    refuse(error instanceof Error ? error.message : String(error))
  }
}
