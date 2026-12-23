#!/usr/bin/env node
/**
 * Runs the Mac tests for one pushed commit on a hosted Mac VM.
 *
 *   node script/mac-vm-tests.mjs --sha <commit> --environment <id>
 *
 * The VM is a cloud environment's build: its install script is
 * script/mac-vm-tests.sh with the commit filled in. No agent or model runs.
 * The API key comes from GROK_API_KEY and is never printed.
 *
 * Exit codes: 0 the tests passed on that commit; 1 they failed; 3 nothing was
 * proven (no verdict line, another commit's verdict, a refused request).
 * Only the HDRESULT line decides. A build can end as failed after the tests
 * passed, because saving the VM's disk comes afterwards and can fail alone: it
 * always did in an environment with no repository attached, so attach one.
 *
 * In a GitHub job it also writes what was proven about the Swift suites and
 * about the app (build and smoke) as step outputs; ci.yml reads them.
 */

import { appendFileSync, readFileSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

const API = 'https://api.cursor.com'
const SHA = /^[0-9a-f]{40}$/
const RUNNING = 'IN_PROGRESS'

/** Nothing was proven about the commit, which is not the same as a failed test. */
export class NotProven extends Error {}

export const installScript = (sha, template = readFileSync(new URL('./mac-vm-tests.sh', import.meta.url), 'utf8')) => {
  if (!SHA.test(sha)) throw new NotProven('--sha takes a full 40-character commit')
  if (template.split('__COMMIT__').length !== 2) throw new NotProven('mac-vm-tests.sh must name __COMMIT__ once')
  return template.replace('__COMMIT__', sha)
}

/**
 * The last verdict in a log. The script's own text never matches: it holds variables.
 * Only a finished line counts, because a page of the log can end inside one and
 * a cut list of failed steps would read as fewer failures.
 */
export const verdict = (log) => {
  const found = [...log.matchAll(/HDRESULT (pass|fail) sha=([0-9a-f]{40}) steps=([a-z,-]+)[ \t\r]*\n/g)].at(-1)
  return found ? { passed: found[1] === 'pass', sha: found[2], steps: found[3] } : null
}

/** What a result says about each half of the Mac tests: pass, fail or unproven. */
export const halves = (result) => {
  if (!result) return { swift: 'unproven', app: 'unproven' }
  const failed = result.passed ? [] : result.steps.split(',')
  const has = (...steps) => steps.some((step) => failed.includes(step))
  return {
    swift: has('swift-ios', 'swift-mac') ? 'fail' : has('skipped') ? 'unproven' : 'pass',
    app: has('build', 'smoke') ? 'fail' : has('install') ? 'unproven' : 'pass',
  }
}

export const parseArgs = (args) => {
  const options = { minutes: 45 }
  for (let index = 0; index < args.length; index += 2) {
    const [name, value] = [args[index], args[index + 1]]
    if (!['--sha', '--environment', '--minutes'].includes(name) || value === undefined) {
      throw new NotProven('usage: mac-vm-tests.mjs --sha <commit> --environment <id> [--minutes <n>]')
    }
    options[name.slice(2)] = name === '--minutes' ? Number(value) : value
  }
  if (!SHA.test(options.sha ?? '')) throw new NotProven('--sha takes a full 40-character commit')
  if (!/^[0-9a-f-]{36}$/.test(options.environment ?? '')) throw new NotProven('--environment takes an environment id')
  if (!(options.minutes > 0 && options.minutes <= 180)) throw new NotProven('--minutes takes 1 to 180')
  return options
}

export async function runOnMac({ sha, environment, minutes = 45, key, api = API, wait = delay, now = Date.now, print = () => {} }) {
  if (!key) throw new NotProven('GROK_API_KEY is not set')
  const deadline = now() + minutes * 60_000
  const base = `/v1/environments/${environment}`
  const install = installScript(sha)

  // Reads are retried. A write is not, unless the answer says it did nothing.
  const call = async (method, path, { body, headers = {} } = {}) => {
    for (let attempt = 0; ; attempt++) {
      let response
      try {
        response = await fetch(api + path, {
          method,
          headers: {
            authorization: `Bearer ${key}`,
            ...(body === undefined ? {} : { 'content-type': 'application/json' }),
            ...headers,
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(60_000),
        })
      } catch (error) {
        if (method !== 'GET' || attempt >= 5) throw new NotProven(`${method} ${path} did not answer (${error.name})`)
        await wait(5_000)
        continue
      }
      if (response.ok || response.status === 412) return response
      const again = response.status === 429 || (method === 'GET' && response.status >= 500)
      const pause = Math.max(Number(response.headers.get('retry-after')) * 1_000 || 0, 15_000)
      if (again && (response.status === 429 || attempt < 5) && now() + pause < deadline) {
        await response.arrayBuffer()
        print(`waiting: ${method} answered ${response.status}`)
        await wait(pause)
        continue
      }
      const detail = (await response.text()).slice(0, 300)
      throw Object.assign(new NotProven(`${method} ${path} answered ${response.status}: ${detail}`), { status: response.status })
    }
  }

  /** Point the environment at this commit, then start a build from it. */
  const start = async () => {
    for (let attempt = 0; attempt < 5; attempt++) {
      const current = await call('GET', base)
      const etag = current.headers.get('etag')
      const saved = JSON.parse((await current.json()).environmentJson ?? '{}')
      if (saved.install !== install) {
        const changed = await call('PATCH', base, {
          body: { environmentJson: JSON.stringify({ ...saved, install }) },
          headers: etag ? { 'if-match': etag } : {},
        })
        if (changed.status === 412) continue
      }
      return (await (await call('POST', `${base}/builds`, { body: { draft: true } })).json()).id
    }
    throw new NotProven('other runs kept changing the environment')
  }

  /** The whole log of one build, printed as it arrives. */
  const follow = async (build) => {
    let cursor = ''
    let log = ''
    let missing = 0
    while (now() < deadline) {
      let page
      try {
        page = await (await call('GET', `${base}/builds/${build}/logs${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`)).json()
      } catch (error) {
        // A build can answer 404 for a moment after it starts.
        if (error.status !== 404 || ++missing > 12) throw error
        await wait(5_000)
        continue
      }
      log += page.text
      if (page.text) print(page.text.trimEnd())
      cursor = page.nextCursor
      const result = verdict(page.complete ? `${log}\n` : log)
      // The disk is saved after the verdict; nothing here needs to wait for it.
      if (result) return result
      if (page.complete) return null
      if (page.status !== RUNNING || page.text.split('\n').length < 2_000) await wait(10_000)
    }
    throw new NotProven(`no verdict within ${minutes} minutes; the build may still be running`)
  }

  for (let attempt = 0; attempt < 3; attempt++) {
    const build = await start()
    print(`build ${build} for ${sha}`)
    const result = await follow(build)
    if (!result) {
      const { status, failure } = await (await call('GET', `${base}/builds/${build}`)).json()
      throw new NotProven(`build ${build} ended ${status}${failure ? ` (${failure.type}${failure.code ? `, ${failure.code}` : ''})` : ''} without a verdict`)
    }
    if (result.sha === sha) return { build, ...result }
    // Another run changed the environment between our save and our build.
    print(`build ${build} tested ${result.sha}, not ${sha}; starting again`)
  }
  throw new NotProven('three builds in a row tested another commit')
}

// Real paths: through a linked folder a plain comparison fails, and the command
// would do nothing and exit 0, which reads as a pass.
if (process.argv[1] != null && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const report = (result) => {
    if (!process.env.GITHUB_OUTPUT) return
    const { swift, app } = halves(result)
    appendFileSync(process.env.GITHUB_OUTPUT, `swift=${swift}\napp=${app}\n`)
  }
  try {
    const options = parseArgs(process.argv.slice(2))
    const result = await runOnMac({ ...options, key: process.env.GROK_API_KEY, print: (line) => console.log(line) })
    report(result)
    console.log(result.passed ? `PASS ${result.sha}` : `FAIL ${result.sha}: ${result.steps}`)
    process.exitCode = result.passed ? 0 : 1
  } catch (error) {
    if (!(error instanceof NotProven)) throw error
    report(null)
    console.error(`NOT PROVEN: ${error.message}`)
    process.exitCode = 3
  }
}
