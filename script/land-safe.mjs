#!/usr/bin/env node

import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { assessCheckRuns, hasLandingCITier, isHarnessDeskRepository, isReleaseLanding, requiresFullLandingCI } from '../packages/protocol/src/landing-ci.ts'

export { assessCheckRuns, hasLandingCITier, hasFullCITier, REQUIRED_CHECKS } from '../packages/protocol/src/landing-ci.ts'

const usage = 'Usage: node script/land-safe.mjs <pr> (--head <sha> | --any-head) [--repo owner/name] [--dry-run] [--method squash|merge]'
const headRequired = 'name the reviewed head with --head <sha>, or pass --any-head to land whatever head is green now'

const cliRunner = (args) =>
  execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })

const readJsonLines = (raw) => {
  const text = String(raw ?? '').trim()
  if (!text) return []
  try {
    const parsed = JSON.parse(text)
    return Array.isArray(parsed) ? parsed : [parsed]
  } catch {
    return text.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line))
  }
}

const run = (runner, args) => String(runner(args) ?? '').trim()

const readPr = (runner, pr, repo) => {
  const args = ['pr', 'view', String(pr), '--json', 'headRefOid,headRefName,baseRefName,state,isDraft,isCrossRepository,mergeCommit']
  if (repo) args.push('--repo', repo)
  return JSON.parse(run(runner, args))
}

const readBaseTip = (runner, repo, branch) => {
  const encodedBranch = encodeURIComponent(branch)
  return run(runner, ['api', `repos/${repo}/branches/${encodedBranch}`, '--jq', '.commit.sha'])
}

const readCheckRuns = (runner, repo, sha) =>
  readJsonLines(
    run(runner, [
      'api',
      `repos/${repo}/commits/${sha}/check-runs?per_page=100`,
      '--paginate',
      '--jq',
      '.check_runs[]',
    ]),
  )

const write = (stream, message) => stream.write(`${message}\n`)

const printReport = (io, decision) => {
  write(io.stdout, 'CHECK                                      STATUS     CONCLUSION  REQUIRED')
  for (const [name, check] of decision.newest) {
    const required = decision.required.some((entry) => entry.name === name)
    write(
      io.stdout,
      `${name.padEnd(42)} ${(check.status ?? 'missing').padEnd(10)} ${String(check.conclusion ?? '—').padEnd(11)} ${required ? 'yes' : 'no'}`,
    )
  }
  for (const entry of decision.required) {
    if (!entry.check) write(io.stdout, `${entry.name.padEnd(42)} ${'missing'.padEnd(10)} ${'—'.padEnd(11)} yes`)
  }
}

/** Execute the guarded landing flow using an injectable gh-compatible runner. */
export const landSafe = async (
  { pr, repo, dryRun = false, head, anyHead = false, method = 'squash' },
  runner = cliRunner,
  io = { stdout: process.stdout, stderr: process.stderr },
) => {
  // Once `gh pr merge` has been asked, "was not merged" is no longer something
  // an error can honestly say: the merge may have gone through.
  let mergeAsked = false
  try {
    // What was reviewed is what lands: a push after the approving review would
    // otherwise merge whatever head happens to be green at that moment.
    // Strict on purpose: a caller of this function does not pass through the
    // command line's parser, so an empty head or a truthy non-boolean must not
    // read as "unreviewed is fine" or as "a head was named".
    if (method !== 'squash' && method !== 'merge') throw new Error('method must be squash or merge')
    if (typeof anyHead !== 'boolean') throw new Error('anyHead must be true or false')
    if (head !== undefined && (typeof head !== 'string' || head === '')) throw new Error('head must be the reviewed commit, not empty')
    // The two are opposites: with both given, --any-head would quietly skip the check --head asks for.
    if (anyHead && head !== undefined) throw new Error('--head and --any-head are opposites; pass one')
    if (!anyHead && head === undefined) throw new Error(headRequired)
    if (!repo) repo = run(runner, ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner'])
    const initial = readPr(runner, pr, repo)
    if (initial.isDraft) throw new Error(`PR ${pr} is a draft; refusing to land`)
    if (initial.state !== 'OPEN') throw new Error(`PR ${pr} is ${String(initial.state).toLowerCase()}, not open`)
    if (method === 'merge' && initial.headRefName !== 'development') throw new Error('--method merge requires the development head branch')
    if (isHarnessDeskRepository(repo) && typeof initial.isCrossRepository !== 'boolean') throw new Error('GitHub did not confirm whether the head belongs to this repository')
    if (isHarnessDeskRepository(repo) && isReleaseLanding(initial.headRefName, initial.baseRefName, initial.isCrossRepository) && method !== 'merge') {
      throw new Error('HarnessDesk release pull requests require --method merge')
    }
    const sha = initial.headRefOid
    if (!sha || !initial.baseRefName) throw new Error('GitHub did not return the PR head SHA and base branch')
    if (anyHead) {
      write(io.stderr, 'land-safe: warning: --any-head lands whatever head is green now, reviewed or not.')
    } else if (head !== sha) {
      write(io.stdout, `DECISION: PR ${pr} is at ${sha}, not the reviewed ${head}; it was not merged.`)
      return 2
    }

    const baseTip = readBaseTip(runner, repo, initial.baseRefName)
    const decision = assessCheckRuns(readCheckRuns(runner, repo, sha), sha)
    printReport(io, decision)
    if (!decision.green) {
      write(io.stdout, `DECISION: not green; PR ${pr} was not merged.`)
      return 2
    }

    const requireFull = requiresFullLandingCI(initial.headRefName ?? '', initial.baseRefName)
    if (!hasLandingCITier(decision, { requireFull })) {
      write(io.stdout, `DECISION: ${requireFull ? 'full CI tier' : 'completed scoped or full CI tier'} required; use the full-ci label if scoped selection is unavailable. PR ${pr} was not merged.`)
      return 2
    }

    const current = readPr(runner, pr, repo)
    if (current.isDraft) throw new Error(`PR ${pr} became a draft; refusing to land`)
    if (current.state !== 'OPEN') throw new Error(`PR ${pr} is ${String(current.state).toLowerCase()}, not open`)
    if (current.headRefOid !== sha) {
      write(io.stdout, `DECISION: head moved from ${sha} to ${current.headRefOid}; re-run.`)
      return 3
    }
    if (method === 'merge' && current.headRefName !== 'development') {
      write(io.stdout, `DECISION: head branch moved from development to ${current.headRefName}; re-run.`)
      return 3
    }
    if (current.headRefName !== initial.headRefName || current.isCrossRepository !== initial.isCrossRepository) {
      write(io.stdout, 'DECISION: head branch identity changed; re-run.')
      return 3
    }
    if (current.baseRefName !== initial.baseRefName) {
      write(io.stdout, `DECISION: base moved from ${initial.baseRefName} to ${current.baseRefName}; re-run.`)
      return 3
    }
    const currentBaseTip = readBaseTip(runner, repo, initial.baseRefName)
    if (currentBaseTip !== baseTip) {
      write(io.stdout, `DECISION: base ${initial.baseRefName} moved from ${baseTip} to ${currentBaseTip}; re-run.`)
      return 3
    }

    if (dryRun) {
      write(io.stdout, `DECISION: green at ${sha}; dry run, PR ${pr} was not merged.`)
      return 0
    }
    mergeAsked = true
    run(runner, ['pr', 'merge', String(pr), '--repo', repo, `--${method}`, '--match-head-commit', sha])
    const afterMerge = readPr(runner, pr, repo)
    if (afterMerge.state === 'MERGED' && afterMerge.mergeCommit?.oid) {
      write(io.stdout, `DECISION: merged PR ${pr} at ${sha}; merge commit ${afterMerge.mergeCommit.oid}.`)
      return 0
    }
    if (afterMerge.state === 'OPEN') {
      write(io.stdout, `DECISION: queued PR ${pr}; it has not merged yet.`)
      return 4
    }
    throw new Error(`merge was not confirmed for PR ${pr}: state ${afterMerge.state ?? 'unknown'}, merge commit ${afterMerge.mergeCommit?.oid ?? 'missing'}`)
  } catch (error) {
    write(io.stderr, `land-safe: ${error instanceof Error ? error.message : String(error)}`)
    write(
      io.stdout,
      mergeAsked
        ? `DECISION: error; the merge of PR ${pr} was asked for and is not confirmed; check the PR before anything else.`
        : `DECISION: error; PR ${pr} was not merged.`,
    )
    return 1
  }
}

export const parseArgs = (argv) => {
  const [pr, ...rest] = argv
  if (!pr || !/^\d+$/.test(pr)) throw new Error(usage)
  let repo
  let head
  let method
  let anyHead = false
  let dryRun = false
  for (let i = 0; i < rest.length; i += 1) {
    if (rest[i] === '--dry-run' && !dryRun) dryRun = true
    else if (rest[i] === '--method' && method === undefined && ['squash', 'merge'].includes(rest[i + 1])) method = rest[++i]
    else if (rest[i] === '--any-head' && !anyHead) anyHead = true
    else if (rest[i] === '--head' && !head && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(rest[i + 1] ?? '')) head = rest[++i]
    else if (rest[i] === '--repo' && !repo && rest[i + 1] && /^[^/]+\/[^/]+$/.test(rest[i + 1])) repo = rest[++i]
    else throw new Error(usage)
  }
  if (head && anyHead) throw new Error(`${usage}\n--head and --any-head are opposites; pass one.`)
  if (!head && !anyHead) throw new Error(`${headRequired}\n${usage}`)
  return { pr, repo, dryRun, head, anyHead, method: method ?? 'squash' }
}

export const isEntryPoint = (metaUrl, argv1) => {
  if (argv1 == null) return false
  let modulePath
  try {
    modulePath = realpathSync(fileURLToPath(metaUrl))
  } catch {
    return false
  }
  let argvPath
  try {
    argvPath = realpathSync(argv1)
  } catch {
    argvPath = resolve(argv1)
  }
  return modulePath === argvPath
}

const isMain = isEntryPoint(import.meta.url, process.argv[1])
if (isMain) {
  let options
  try {
    options = parseArgs(process.argv.slice(2))
  } catch (error) {
    process.stderr.write(`${error.message}\n`)
    process.stdout.write('DECISION: error; nothing was merged.\n')
    process.exitCode = 1
  }
  if (options) process.exitCode = await landSafe(options)
}
