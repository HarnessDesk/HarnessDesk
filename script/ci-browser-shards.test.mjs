import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'

import { splitServerSpecs } from './ci-server-split.mjs'
import { REQUIRED_CHECKS } from './land-safe.mjs'

const workflow = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8')
const job = (name) => {
  const match = workflow.match(new RegExp(`^  ${name}:\\n([\\s\\S]*?)(?=^  [\\w-]+:|$(?![\\s\\S]))`, 'm'))
  assert.ok(match, `CI must keep the ${name} job`)
  return match[1]
}

test('our idle machines start the Mac VM, then take one browser shard each, decided in the input-selection job', () => {
  assert.doesNotMatch(workflow, /^  runners:$/m)
  const changes = job('changes')
  assert.ok(changes.indexOf('id: own') < changes.indexOf('id: paths'), 'the plan is made with the count in hand')
  assert.match(changes, /own_machines: \$\{\{ steps\.own\.outputs\.idle \}\}/)
  assert.match(changes, /CI_OWN_MACHINES: \$\{\{ steps\.own\.outputs\.idle \}\}/)
  assert.equal(workflow.match(/self-hosted/g).length, 2, 'two jobs may name our machines')
  const expression = job('ui-system-browser').match(/^    runs-on: \$\{\{ (.*) \}\}$/m)[1]
  const machine = (index, own) => runInNewContext(expression, { matrix: { shard: { index } }, needs: { changes: { outputs: { own_machines: own } } }, fromJSON: JSON.parse })
  for (const none of ['0', '', undefined]) assert.equal(machine(1, none), 'ubuntu-latest')
  assert.deepEqual([1, 2, 3, 4].map(index => machine(index, '3') === 'ubuntu-latest'), [false, false, false, true])
  assert.match(changes, /own_mac_launch: \$\{\{ steps\.own\.outputs\.mac \}\}/)
  const launch = job('mac-vm').match(/^    runs-on: \$\{\{ (.*) \}\}$/m)[1]
  const launcher = own_mac_launch => runInNewContext(launch, { needs: { changes: { outputs: { own_mac_launch } } }, fromJSON: JSON.parse })
  for (const none of ['false', '', undefined]) assert.equal(launcher(none), 'ubuntu-latest')
  assert.deepEqual([...launcher('true')], ['self-hosted', 'azure-linux'])
})

test('a machine that is off, busy, near its stop or asked by a fork counts as none', t => {
  const folder = mkdtempSync(join(tmpdir(), 'own-machines-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const block = job('changes').match(/        id: own\n[\s\S]*?        run: \|\n([\s\S]*?)(?=\n      - )/)[1]
  const idle = (reply, env = {}) => {
    const output = join(folder, 'output')
    writeFileSync(output, '')
    const run = spawnSync('bash', ['-e', '-c', `gh() { ${reply}; }\ndate() { echo 0905; }\n${block}`], { encoding: 'utf8', env: {
      ...process.env, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: join(folder, 'summary'), GITHUB_REPOSITORY: 'acme/desk', HEAD_REPOSITORY: 'acme/desk', RUNNER_STATUS_TOKEN: 'x', SELF_HOSTED_UNTIL: '1800', ...env,
    } })
    assert.equal(run.status, 0, run.stderr)
    return readFileSync(output, 'utf8').trim()
  }
  assert.equal(idle('echo 3'), 'mac=true\nidle=2', 'the first idle machine starts the Mac VM and no browser shard counts on it')
  assert.equal(idle('echo 1'), 'mac=true\nidle=0')
  assert.equal(idle('return 1'), 'mac=false\nidle=0')
  assert.equal(idle('echo nonsense'), 'mac=false\nidle=0')
  assert.equal(idle('echo 3', { HEAD_REPOSITORY: 'fork/desk' }), 'mac=false\nidle=0')
  assert.equal(idle('echo 3', { RUNNER_STATUS_TOKEN: '' }), 'mac=false\nidle=0')
  assert.equal(idle('echo 3', { SELF_HOSTED_UNTIL: '0900' }), 'mac=false\nidle=0')
  assert.match(block, /\.status == "online" and \.busy == false/)
})

test('browser CI uses the planner’s shard count and leaves time for setup and reports (#1140)', () => {
  const browser = job('ui-system-browser')
  assert.match(browser, /^    name: "Browser tests: \$\{\{ matrix\.shard\.name \}\}"$/m)
  // The matrix is the plan's own nonempty list, so the deal and the matrix cannot disagree.
  assert.match(browser, /^        shard: \$\{\{ fromJSON\(needs.changes.outputs.shards\) \}\}$/m)
  assert.match(browser, /^    timeout-minutes: 40$/m)
  // Dealt by measured time, not by Playwright's count of tests (script/ci-browser-shards.mjs):
  // every shard of a run reads the same matrix, selection and count, and an empty deal must never run the whole suite.
  assert.match(browser, /^      UI_SYSTEM_MATRIX: \$\{\{ needs.changes.outputs.matrix \}\}$/m)
  assert.match(browser, /^      UI_SYSTEM_SPECS: \$\{\{ needs.changes.outputs.browser_specs \}\}$/m)
  assert.match(browser, /^          mapfile -t specs < <\(node script\/ci-browser-shards\.mjs \$\{\{ matrix\.shard\.index \}\}\/\$\{\{ needs\.changes\.outputs\.shard_count \}\}\)$/m)
  assert.match(browser, /^          test "\$\{#specs\[@\]\}" -gt 0$/m)
  assert.match(browser, /^            node script\/ui-system-run\.mjs "\$\{specs\[@\]\}"$/m)
  assert.doesNotMatch(browser, /--shard=/)
  assert.match(browser, /^      fail-fast: false$/m)
  assert.doesNotMatch(browser, /max-parallel:/, 'the complete planned bins start together rather than creating another wave')
})

test('the plan reaches the shards and metadata selects the tier, with manual dispatch always full', () => {
  const changes = job('changes')
  for (const output of ['browser_specs', 'matrix', 'shard_count', 'shards']) {
    assert.ok(changes.includes(`      ${output}: \${{ steps.paths.outputs.${output} }}`), output)
  }
  assert.match(workflow, /^  workflow_dispatch:$/m)
  assert.match(workflow, /types: \[opened, synchronize, reopened, labeled\]/)
  assert.ok(changes.includes('CI_HEAD_BRANCH: ${{ github.head_ref }}'))
  assert.ok(changes.includes('CI_LABELS: ${{ toJSON(github.event.pull_request.labels.*.name) }}'))
  assert.match(changes, /UI_THEME_TOUCHED="\$theme" node script\/ci-changes\.mjs/)
  // The paths and theme metadata use the same event-specific base.
  assert.match(changes, /git diff --no-renames -U0 "\$base" HEAD -- packages\/ui /)
})

test('the stable browser check requires every shard and keeps reports after failure (#1140)', () => {
  const aggregate = job('ui-system-browser-integration')
  assert.ok(aggregate.includes("|| 'UI system browser integration'"))
  assert.match(aggregate, /^    needs: \[changes, ui-system-build, ui-system-browser, ui-system-server, site-demo-engines\]$/m)
  assert.match(aggregate, /^    if: always\(\) && \(github\.event_name != 'pull_request' \|\| github\.event\.action != 'labeled' \|\| github\.event\.label\.name == 'full-ci'\)$/m)
  assert.match(aggregate, /SHARDS_RESULT: \$\{\{ needs.ui-system-browser.result \}\}/)
  assert.match(job('ui-system-browser'), /- uses: actions\/upload-artifact@\S+\n        if: failure\(\) \|\| cancelled\(\)\n        with:\n          name: ui-system-browser-report-\$\{\{ matrix.shard.index \}\}/)
})

for (const [name, artifact, path] of [
  ['ui-system-build', 'ui-system-build-report', 'output/playwright/ui-system/'],
  ['ui-system-browser', 'ui-system-browser-report-${{ matrix.shard.index }}', 'output/playwright/ui-system/'],
  ['ui-system-server', 'ui-system-server-report', 'output/playwright/ui-system/'],
  ['ui-system-native', 'ui-system-native-report', 'output/native-ui-system/'],
  ['site-demo-engines', 'site-demo-engines-report', 'output/playwright/site-demo-engines/'],
]) {
  test(`${name} uploads only failed or cancelled diagnostics for three days`, () => {
    const uploads = [...job(name).matchAll(/      - uses: actions\/upload-artifact@\S+\n([\s\S]*?)(?=^      -|$(?![\s\S]))/gm)]
      .filter(([, body]) => body.includes('-report'))
    assert.equal(uploads.length, 1)
    const upload = uploads[0][1]
    assert.match(upload, /^        if: failure\(\) \|\| cancelled\(\)$/m)
    assert.ok(upload.includes(`          name: ${artifact}\n`))
    assert.ok(upload.includes(`          path: ${path}\n`))
    assert.match(upload, /^          retention-days: 3$/m)
  })
}

test('unsigned packaging proves the app builds without retaining an unused bundle', () => {
  const packaging = job('package')
  assert.match(packaging, /name: Build app bundle/)
  assert.match(packaging, /electron-builder --mac dir/)
  assert.doesNotMatch(packaging, /actions\/upload-artifact@|HarnessDesk-unsigned/)
  // Failure diagnostics, the full-run records, Node test timings and tree proof.
  assert.equal([...workflow.matchAll(/uses: actions\/upload-artifact@/g)].length, 10)
})

test('macOS packaging runs the sandbox suite against the Node inside the built app', () => {
  const packaging = job('package')
  assert.match(packaging, /^    runs-on: macos-15$/m)
  assert.match(packaging, /name: Build app bundle[\s\S]+name: Test bundled plugin sandbox/)
  assert.match(packaging, /release\/mac\*\/HarnessDesk\.app\/Contents\/Resources\/lead-node\/bin\/node/)
  assert.match(packaging, /HARNESSDESK_SANDBOX_TEST_NODE="\$\{runtimes\[0\]\}" \\\n\s+node --test packages\/extension-host\/dist\/test\/sandbox\.test\.js$/m)
})

// Execute the workflow's actual shell, so the required checks cannot report
// green for a cancelled job or a skip that the path decision did not request.
const runAggregate = (name, env) => {
  const block = job(name).match(/        run: \|\n([\s\S]*?)(?=^      -|$(?![\s\S]))/m)
  assert.ok(block, `${name} must run a conclusive check`)
  return spawnSync('bash', ['-e', '-c', block[1]], { encoding: 'utf8', env: { ...process.env, EVENT_NAME: 'push', CI_TIER: 'bounded', SITE_ENGINES_RESULT: 'skipped', ...env } })
}

for (const [event, path, expected] of [
  ['pull_request', 'docs/architecture.md', 'none'],
  ['push', 'docs/architecture.md', 'none'],
  ['push', 'e2e/ui-system/row-box.spec.ts', 'all'],
  ['push', 'packages/server/src/host.ts', 'server'],
]) {
  test(`selected ${event} for ${path} concludes both required integration checks successfully`, () => {
    const directory = mkdtempSync(join(tmpdir(), 'ci-core-'))
    try {
      const list = join(directory, 'paths')
      writeFileSync(list, `${path}\0`)
      const selection = spawnSync(process.execPath, ['script/ci-changes.mjs', list], {
        encoding: 'utf8', env: { ...process.env, GITHUB_EVENT_NAME: event, CI_REF_NAME: 'development', CI_BASE_BRANCH: 'development', CI_HEAD_BRANCH: 'feature/ui', CI_LABELS: '[]', UI_IMPACT_MAP: '' },
      })
      assert.equal(selection.status, 0, selection.stderr)
      const plan = Object.fromEntries(selection.stdout.trim().split('\n').map(line => line.split(/=(.*)/s).slice(0, 2)))
      assert.equal(plan.tier, event === 'pull_request' ? 'scoped' : 'bounded')
      assert.equal(plan.browser, expected)
      assert.equal(plan.native, 'false')
      const browser = runAggregate('ui-system-browser-integration', {
        CI_TIER: plan.tier, BROWSER: plan.browser, CHANGES_RESULT: 'success',
        BUILD_RESULT: expected === 'all' ? 'success' : 'skipped',
        SHARDS_RESULT: expected === 'all' ? 'success' : 'skipped',
        SERVER_RESULT: expected === 'server' ? 'success' : 'skipped',
      })
      assert.equal(browser.status, 0, browser.stdout + browser.stderr)
      const native = runAggregate('ui-system-native-integration', {
        NATIVE: plan.native, CHANGES_RESULT: 'success', SMOKE_RESULT: 'skipped',
      })
      assert.equal(native.status, 0, native.stdout + native.stderr)
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })
}

for (const [name, resultKey, flagKey, heavy] of [
  ['ui-system-native-integration', 'SMOKE_RESULT', 'NATIVE', 'ui-system-native'],
]) {
  test(`${name} always concludes and receives the decision and heavy-job result`, () => {
    const aggregate = job(name)
    assert.match(aggregate, new RegExp(`^    needs: \\[changes, mac-vm, ${heavy}\\]$`, 'm'))
    assert.match(aggregate, /^    if: always\(\) && \(github\.event_name != 'pull_request' \|\| github\.event\.action != 'labeled' \|\| github\.event\.label\.name == 'full-ci'\)$/m)
    assert.match(aggregate, /^    runs-on: ubuntu-latest$/m)
    assert.ok(aggregate.includes(`${flagKey}: \${{ needs.changes.outputs.${flagKey.toLowerCase()} }}`))
    assert.ok(aggregate.includes(`${resultKey}: \${{ needs.${heavy}.result }}`))
    assert.ok(aggregate.includes('CHANGES_RESULT: ${{ needs.changes.result }}'))
  })
  test(`${name} only accepts success or an intentional skip`, () => {
    for (const requested of ['true', 'false', '']) {
      for (const result of ['success', 'failure', 'cancelled', 'skipped', '']) {
        const output = runAggregate(name, { [resultKey]: result, [flagKey]: requested, CHANGES_RESULT: 'success' })
        const passes = result === 'success' || (result === 'skipped' && requested === 'false')
        assert.equal(output.status, passes ? 0 : 1, `${requested}/${result}: ${output.stdout} ${output.stderr}`)
      }
    }
  })
  test(`${name} refuses a failed, cancelled or skipped changes job`, () => {
    for (const result of ['failure', 'cancelled', 'skipped', '']) {
      const output = runAggregate(name, { [resultKey]: 'skipped', [flagKey]: 'false', CHANGES_RESULT: result })
      assert.equal(output.status, 1, output.stdout + output.stderr)
    }
  })
}

test('browser aggregate receives both results and the three-way decision', () => {
  const aggregate = job('ui-system-browser-integration')
  assert.match(aggregate, /^    needs: \[changes, ui-system-build, ui-system-browser, ui-system-server, site-demo-engines\]$/m)
  assert.match(aggregate, /^    if: always\(\) && \(github\.event_name != 'pull_request' \|\| github\.event\.action != 'labeled' \|\| github\.event\.label\.name == 'full-ci'\)$/m)
  for (const line of [
    'BROWSER: ${{ needs.changes.outputs.browser }}',
    'SERVER_RESULT: ${{ needs.ui-system-server.result }}',
    'SHARDS_RESULT: ${{ needs.ui-system-browser.result }}',
    'CHANGES_RESULT: ${{ needs.changes.result }}',
  ]) assert.ok(aggregate.includes(line), line)
})

test('browser aggregate accepts only the exact result pair requested', () => {
  for (const browser of ['all', 'server', 'none', '', 'true']) {
    for (const shards of ['success', 'failure', 'cancelled', 'skipped', '']) {
      for (const server of ['success', 'failure', 'cancelled', 'skipped', '']) {
        const passes = (browser === 'all' && shards === 'success' && server === 'skipped')
          || (browser === 'server' && shards === 'skipped' && server === 'success')
          || (browser === 'none' && shards === 'skipped' && server === 'skipped')
        const output = runAggregate('ui-system-browser-integration', {
          BROWSER: browser, SHARDS_RESULT: shards, SERVER_RESULT: server, CHANGES_RESULT: 'success', BUILD_RESULT: browser === 'all' ? 'success' : 'skipped',
        })
        assert.equal(output.status, passes ? 0 : 1, `${browser}/${shards}/${server}: ${output.stdout} ${output.stderr}`)
      }
    }
  }
})

test('browser aggregate refuses failed input selection even with successful tests', () => {
  for (const changes of ['failure', 'cancelled', 'skipped', '']) {
    const output = runAggregate('ui-system-browser-integration', {
      BROWSER: 'server', SHARDS_RESULT: 'skipped', SERVER_RESULT: 'success', CHANGES_RESULT: changes,
    })
    assert.equal(output.status, 1, output.stdout + output.stderr)
  }
})

test('server specs run in one Ubuntu job using the discovered paths', () => {
  const server = job('ui-system-server')
  assert.match(server, /^    runs-on: ubuntu-latest$/m)
  assert.doesNotMatch(server, /matrix:|--shard=/)
  assert.match(server, /pnpm install --frozen-lockfile/)
  assert.match(server, /pnpm run build:node/)
  assert.match(server, /pnpm exec playwright install --with-deps chromium/)
  assert.ok(server.includes('SERVER_SPECS: ${{ needs.changes.outputs.server_specs }}'))
  assert.match(server, /pnpm test:ui-system "\$\{specs\[@\]\}"/)
  assert.match(server, /JSON\.parse\(process\.env\.SERVER_SPECS\)/)
  assert.match(server, /actions\/upload-artifact@/)
})

test('only heavy UI jobs are conditional; required check names stay conclusive', () => {
  assert.match(job('ui-system-server'), /^    needs: changes$/m)
  assert.ok(job('ui-system-server').includes("    if: needs.changes.outputs.browser == 'server'"))
  assert.match(job('ui-system-native'), /^    needs: \[changes, mac-vm\]$/m)
  assert.ok(job('ui-system-native').includes("needs.changes.outputs.native == 'true'"))
  // The shards and the page build they serve from run together, under the same condition.
  for (const name of ['ui-system-build', 'ui-system-browser']) assert.ok(job(name).includes("    if: needs.changes.outputs.browser == 'all'\n"), name)
  assert.match(job('ui-system-native'), /^    name: UI system native smoke$/m)
  assert.match(job('ui-system-native'), /^    runs-on: macos-15$/m)
  // The gate check is the one that waits for the rest, so it must conclude
  // whatever they do; only unrelated label events have no work to aggregate.
  assert.match(job('verify'), /^    if: always\(\) && \(github\.event_name != 'pull_request' \|\| github\.event\.action != 'labeled' \|\| github\.event\.label\.name == 'full-ci'\)$/m)
  for (const name of REQUIRED_CHECKS) {
    assert.equal(workflow.split('\n').filter(line => line.includes(`|| '${name}'`)).length, 1, name)
  }
})

test('Node tests run as the manifest deals them, each on its group’s runtime, with the fixture shell and ripgrep', () => {
  const node = job('node-tests')
  assert.match(node, /^    needs: changes$/m)
  assert.match(node, /^        include: \$\{\{ fromJSON\(needs\.changes\.outputs\.node_jobs\) \}\}$/m)
  assert.match(node, /^          node-version: \$\{\{ matrix\.node \}\}$/m)
  assert.match(node, /sudo apt-get update && sudo apt-get install --yes zsh ripgrep/)
  assert.match(node, /^        run: node script\/node-tests\.mjs --job \$NODE_JOB$/m)
  for (const gone of ['node-e2e', 'lead-e2e']) assert.throws(() => job(gone), undefined, `${gone} is dealt by the manifest now`)
})

const GATE_PARTS = [['node-tests', 'NODE_TESTS_RESULT'], ['ui-tests', 'UI_TESTS_RESULT'], ['gates', 'GATES_RESULT'], ['ios-native-tests', 'IOS_NATIVE_RESULT'], ['plugins', 'PLUGINS_RESULT']]

test('the gate check waits for every part of the gate and packaging waits for it', () => {
  const gate = job('verify')
  assert.ok(gate.includes("|| 'Build, typecheck, test'"))
  assert.match(gate, /^    needs: \[changes, node-tests, ui-tests, gates, mac-vm, ios-native-tests, plugins\]$/m)
  assert.match(gate, /^    runs-on: ubuntu-latest$/m)
  for (const [part, key] of GATE_PARTS) {
    assert.ok(gate.includes(`${key}: \${{ needs.${part}.result }}`), key)
    // Each part builds what it runs against: none of them borrows another's checkout.
    if (part === 'ios-native-tests') { assert.match(job(part), /runs-on: xcode-27/); assert.match(job(part), /run: node script\/test-ios-control\.mjs\n        env:\n          SWIFT_TESTS_REQUIRED: '1'/); assert.match(job(part), /run: node script\/test-mac-control\.mjs/); continue }
    if (part !== 'ui-tests') assert.match(job(part), part === 'node-tests' || part === 'plugins' ? /^      - name: Build\n        run: pnpm run build:node$/m : /^      - name: Build\n        run: pnpm run build$/m, `${part} builds`)
    else assert.match(job(part), /^    needs: \[changes, ui-typecheck, ui-unit-tests\]$/m, 'UI tests aggregates jobs that build their own inputs')
  }
  assert.match(job('package'), /^    needs: verify$/m)
})

test('the gate check passes only when every part succeeded', () => {
  const all = Object.fromEntries(GATE_PARTS.map(([, key]) => [key, 'success']))
  assert.equal(runAggregate('verify', all).status, 0)
  for (const [part, key] of GATE_PARTS) {
    for (const result of ['failure', 'cancelled', 'skipped', '']) {
      const output = runAggregate('verify', { ...all, [key]: result })
      assert.equal(output.status, 1, `${part} ${result || 'missing'}: ${output.stdout} ${output.stderr}`)
      assert.match(output.stdout, new RegExp(`${part} did not succeed`))
    }
  }
})

test('the Swift suites pass on the Mac VM or on a GitHub Mac, and nowhere else', () => {
  const all = Object.fromEntries(GATE_PARTS.map(([, key]) => [key, 'success']))
  const status = (vm, github) => runAggregate('verify', { ...all, MAC_VM_SWIFT: vm, IOS_NATIVE_RESULT: github }).status
  assert.equal(status('pass', 'skipped'), 0, 'the VM proved them, so GitHub was not asked')
  for (const vm of ['unproven', '']) assert.equal(status(vm, 'success'), 0, `a GitHub Mac stands in for "${vm}"`)
  for (const vm of ['fail', 'unproven', '']) assert.equal(status(vm, 'skipped'), 1, `"${vm}" with no GitHub run proves nothing`)
  for (const result of ['failure', 'cancelled', '']) assert.equal(status('pass', result), 1, `a GitHub run that ended "${result}" is not overruled`)
})

test('the native smoke passes on the Mac VM or on a GitHub Mac, and nowhere else', () => {
  const status = (vm, github) => runAggregate('ui-system-native-integration', { NATIVE: 'true', CHANGES_RESULT: 'success', MAC_VM_APP: vm, SMOKE_RESULT: github }).status
  assert.equal(status('pass', 'skipped'), 0)
  for (const vm of ['unproven', '']) assert.equal(status(vm, 'success'), 0)
  for (const vm of ['fail', 'unproven', '']) assert.equal(status(vm, 'skipped'), 1)
  for (const result of ['failure', 'cancelled', '']) assert.equal(status('pass', result), 1)
})

test('a green gate still packages when the Mac fallback behind it was skipped', () => {
  assert.match(job('package'), /^    if: \$\{\{ !cancelled\(\) && needs\.verify\.result == 'success' && \(github\.ref == 'refs\/heads\/main'/m)
})

test('the plugins part may be left out only when the planner ran and left it out', () => {
  const all = Object.fromEntries(GATE_PARTS.map(([, key]) => [key, 'success']))
  const plugins = job('plugins')
  assert.match(plugins, /^    needs: changes$/m)
  assert.match(plugins, /^    if: needs\.changes\.outputs\.plugins == 'true'$/m)
  assert.match(plugins, /^          node-version: 26$/m)
  assert.match(plugins, /^        run: node script\/plugins-out-of-process\.mjs$/m)
  assert.ok(job('changes').includes('      plugins: ${{ steps.paths.outputs.plugins }}'))
  const leftOut = { ...all, PLUGINS_RESULT: 'skipped', CHANGES_RESULT: 'success', PLUGINS_SELECTED: 'false' }
  assert.equal(runAggregate('verify', leftOut).status, 0)
  for (const [key, value] of [['PLUGINS_SELECTED', 'true'], ['PLUGINS_SELECTED', ''], ['CHANGES_RESULT', 'failure']]) {
    const output = runAggregate('verify', { ...leftOut, [key]: value })
    assert.equal(output.status, 1, `${key}=${value}`)
    assert.match(output.stdout, /plugins did not succeed/)
  }
  assert.equal(runAggregate('verify', { ...leftOut, PLUGINS_RESULT: 'failure' }).status, 1, 'a failure is never left out')
})

test('changes compares the merge to its first parent and falls back on failed diff', () => {
  const changes = job('changes')
  assert.match(changes, /fetch-depth: 2/)
  assert.match(changes, /git diff --no-renames --name-only -z "\$base" HEAD/)
  assert.match(changes, /if ! git diff[\s\S]*?rm -f "\$list"/)
  assert.match(changes, /node script\/ci-changes\.mjs "\$list" > "\$RUNNER_TEMP\/ci-plan"\n\s+cat "\$RUNNER_TEMP\/ci-plan" >> "\$GITHUB_OUTPUT"/)
  assert.match(changes, /browser: \$\{\{ steps\.paths\.outputs\.browser \}\}/)
  assert.match(changes, /server_specs: \$\{\{ steps\.paths\.outputs\.server_specs \}\}/)
  assert.match(changes, /native: \$\{\{ steps\.paths\.outputs\.native \}\}/)
})

test('only main and development pushes trigger CI; tags keep their original release path', () => {
  assert.match(workflow, /^    branches: \[main, development\]$/m)
  assert.doesNotMatch(workflow, /^    tags:/m)
})

test('a full run records what each spec ran, and only a pull request that runs part of the suite does not', () => {
  const changes = job('changes')
  assert.ok(changes.includes('      record: ${{ steps.paths.outputs.record }}'))
  const browser = job('ui-system-browser')
  assert.ok(browser.includes('RECORD: ${{ needs.changes.outputs.record }}'))
  assert.match(browser, /^          if \[ "\$RECORD" = "true" \]; then\n            mkdir -p output\/ui-impact\n            UI_IMPACT_DIR="\$PWD\/output\/ui-impact" pnpm test:ui-system --tsconfig script\/ui-impact\/tsconfig\.json "\$\{specs\[@\]\}"$/m)
  // The tests each spec has are listed beside the records, so a partial record is told from a complete one.
  assert.match(browser, /pnpm --silent test:ui-system --list --reporter=json "\$\{specs\[@\]\}" > "output\/ui-impact\/expected-\$UI_IMPACT_SHARD\.json"/)
  assert.match(browser, /- uses: actions\/upload-artifact@\S+\n        if: success\(\) && needs\.changes\.outputs\.record == 'true'\n        with:\n          name: ui-impact-\$\{\{ matrix\.shard\.index \}\}\n          path: output\/ui-impact\//)
})

test('the map is made from a clean full run, kept by main and development, and restored with the branch preferred', () => {
  const map = job('ui-impact-map')
  assert.match(map, /^    needs: \[changes, ui-system-browser\]$/m)
  assert.match(map, /^    if: needs\.changes\.outputs\.record == 'true' && needs\.ui-system-browser\.result == 'success'$/m)
  assert.match(map, /pattern: ui-impact-\*\n          path: impact-records\n          merge-multiple: true/)
  assert.match(map, /node script\/ui-impact\.mjs merge impact-records --commit "\$GITHUB_SHA" --out ui-impact-map\.json/)
  // A run whose records cannot make a map fails the job in the open: a green job that saved no map hid a broken scan.
  assert.doesNotMatch(map, /continue-on-error/)
  assert.doesNotMatch(map, /steps\.map\./)
  assert.match(map, /test -s ui-impact-map\.json/)
  assert.match(map, /actions\/upload-artifact@\S+\n        with:\n          name: ui-impact-map\n/)
  assert.match(map, /actions\/cache\/save@\S+\n        if: github\.ref == 'refs\/heads\/main' \|\| github\.ref == 'refs\/heads\/development'\n        with:\n          path: ui-impact-map\.json\n          key: ui-impact-map-\$\{\{ github\.ref_name \}\}-\$\{\{ github\.sha \}\}/)
  const changes = job('changes')
  assert.match(changes, /if: github\.event_name == 'pull_request' \|\| \(github\.event_name == 'push' && github\.ref == 'refs\/heads\/development'\)\n        uses: actions\/cache\/restore@\S+\n        with:\n          path: ui-impact-map\.json\n          key: ui-impact-map-\$\{\{ github\.ref_name \}\}-none\n          restore-keys: \|\n            ui-impact-map-\$\{\{ github\.ref_name \}\}-\n            ui-impact-map-main-\n/)
  assert.ok(changes.includes('UI_IMPACT_MAP: ui-impact-map.json'))
  // The map job concludes nothing the merge depends on: neither aggregate waits for it.
  assert.doesNotMatch(job('ui-system-browser-integration'), /ui-impact-map/)
  assert.doesNotMatch(job('verify'), /ui-impact-map/)
})

test('a change that touches the UI runs the dealt unit suite, and one that does not skips it', () => {
  const changes = job('changes'), tests = job('ui-unit-tests')
  assert.match(changes, /node script\/ci-unit-tests\.mjs "\$list"/)
  assert.match(changes, /git diff --no-renames --name-only -z "\$base" HEAD > "\$list"/)
  assert.match(tests, /if: needs\.changes\.outputs\.unit_mode == 'all'/)
  assert.match(tests, /id: deal\n        if: needs.changes.outputs.unit_mode == 'all'\n        run: \|/)
  assert.match(tests, /test -s "\$deal"/)
  assert.match(tests, /UNIT_DEAL: \$\{\{ steps.deal.outputs.files \}\}\n        run: pnpm --filter @harnessdesk\/ui run test \$UNIT_DEAL\n/)
  assert.doesNotMatch(tests, /vitest related|UNIT_FILES/)
})


test('one shared browser build runs for every full run; only a non-recording run serves from it', () => {
  const build = job('ui-system-build')
  assert.match(build, /^    needs: changes$/m)
  assert.ok(build.includes("    if: needs.changes.outputs.browser == 'all'\n"), 'a recording run builds too, so a broken build fails the run that broke it')
  for (const command of ['pnpm install --frozen-lockfile', 'pnpm run build:node', 'pnpm run build:e2e']) assert.ok(build.includes(`run: ${command}`))
  assert.match(build, /actions\/upload-artifact@\S+[\s\S]*name: ui-system-pages\n          path: packages\/ui\/dist-e2e\/\n          retention-days: 1\n          if-no-files-found: error/)
  const browser = job('ui-system-browser')
  // Plain success() on both needs: a failed or cancelled build starts no shards, and nothing falls back to the dev server.
  assert.match(browser, /^    needs: \[changes, ui-system-build\]$/m)
  assert.match(browser, /^    if: needs\.changes\.outputs\.browser == 'all'$/m)
  assert.doesNotMatch(browser, /!cancelled\(\)|always\(\)/)
  assert.match(browser, /actions\/download-artifact@\S+\n        if: needs.changes.outputs.record != 'true'\n        with:\n          name: ui-system-pages\n          path: packages\/ui\/dist-e2e\//)
  assert.match(browser, /UI_SYSTEM_SERVER: dev/)
  assert.match(browser, /UI_SYSTEM_PAGES: prebuilt/)
})

test('a recording run still tries the build, with specs that the static server runs, from every built page', () => {
  const build = job('ui-system-build')
  assert.match(build, /- name: Install the browser to try the build\n        if: needs\.changes\.outputs\.record == 'true'\n        run: pnpm exec playwright install --with-deps chromium\n/)
  assert.match(build, /- name: Try the build\n        if: needs\.changes\.outputs\.record == 'true'\n        env:\n(?:          #[^\n]*\n)?          UI_SYSTEM_PAGES: prebuilt\n        run: \|\n/)
  // The pages stay the build's own: the runner does not rebuild them, and the matrix stays the small one.
  assert.match(build, /^      UI_SYSTEM_MATRIX: pr$/m)
  const root = fileURLToPath(new URL('../', import.meta.url))
  const specs = [...new Set([...build.matchAll(/e2e\/ui-system\/[\w-]+\.spec\.ts/g)].map(match => match[0]))]
  // A spec that moved to the dev server would make this a dev run that proves nothing about the build.
  assert.deepEqual(splitServerSpecs(root, specs), { static: specs, dev: [] })
  const text = specs.map(spec => readFileSync(join(root, spec), 'utf8')).join('\n')
  for (const page of ['design.html', 'narrow-overlay.html', 'preview.html']) assert.ok(text.includes(page), `no spec tries ${page}`)
  // The embedded tile page is reached through the side-by-side fixture, and its test is the one the grep picks.
  assert.ok(build.includes('e2e/ui-system/side-by-side.spec.ts --grep "two Seat browsers stay live"'))
  assert.ok(readFileSync(join(root, 'packages/ui/src/preview/side-by-side-fixture.ts'), 'utf8').includes('/src/preview/tile-page.html'))
  assert.ok(text.includes('two Seat browsers stay live'))
})

test('the aggregate requires a successful build exactly when the browser suite runs', () => {
  const aggregate = job('ui-system-browser-integration')
  assert.ok(aggregate.includes('BUILD_RESULT: ${{ needs.ui-system-build.result }}'))
  for (const browser of ['all', 'server', 'none']) {
    for (const result of ['success', 'failure', 'cancelled', 'skipped', '']) {
      const output = runAggregate('ui-system-browser-integration', {
        CHANGES_RESULT: 'success', BROWSER: browser, SHARDS_RESULT: browser === 'all' ? 'success' : 'skipped',
        SERVER_RESULT: browser === 'server' ? 'success' : 'skipped', BUILD_RESULT: result,
      })
      const passes = result === (browser === 'all' ? 'success' : 'skipped')
      assert.equal(output.status, passes ? 0 : 1, `${browser}/${result}: ${output.stdout} ${output.stderr}`)
    }
  }
})

// Run the workflow's actual diff preparation in a shallow clone: a push may
// contain several commits, so HEAD^1 is not its change boundary.
test('development push diff fetches before beyond checkout depth and computes theme over the same range', () => {
  const directory = mkdtempSync(join(tmpdir(), 'ci-push-range-'))
  const root = fileURLToPath(new URL('../', import.meta.url))
  const git = (args, cwd = root) => {
    const run = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
    assert.equal(run.status, 0, run.stderr)
    return run.stdout
  }
  try {
    const clone = join(directory, 'clone')
    const before = git(['rev-parse', 'HEAD~3']).trim()
    // The workflow fetch must not leave detached maintenance writing into a
    // disposable clone while finally removes it. Apply before the initial fetch too.
    git(['clone', '--config', 'maintenance.auto=false', '--config', 'gc.auto=0', '--depth=2', '--no-checkout', `file://${root}`, clone])
    assert.notEqual(spawnSync('git', ['cat-file', '-e', `${before}^{commit}`], { cwd: clone }).status, 0)
    const block = job('changes').match(/        id: paths\n[\s\S]*?        run: \|\n([\s\S]*?)          # A pushed tree that a full run already passed/)?.[1]
    assert.ok(block, 'workflow diff preparation')
    const execute = (event, revision, ref = 'development') => spawnSync('bash', ['-e', '-o', 'pipefail', '-c', block + '\nprintf "%s\\n" "$theme"'], {
      cwd: clone, encoding: 'utf8', env: { ...process.env, RUNNER_TEMP: directory, EVENT_NAME: event, CI_REF_NAME: ref, CI_BEFORE: revision },
    })
    const list = join(directory, 'ci-changed-paths')
    const run = execute('push', before)
    assert.equal(run.status, 0, run.stderr)
    assert.equal(readFileSync(list, 'utf8'), git(['diff', '--no-renames', '--name-only', '-z', before, 'HEAD'], clone))
    const diff = git(['diff', '--no-renames', '-U0', before, 'HEAD', '--', 'packages/ui'], clone)
    const themed = diff.split('\n').some(line => /^[+-]/.test(line) && !/^(\+\+\+|---)/.test(line) && /dark|theme/i.test(line))
    assert.equal(run.stdout.trim(), String(themed))
    const pr = execute('pull_request', '')
    assert.equal(pr.status, 0, pr.stderr)
    assert.equal(readFileSync(list, 'utf8'), git(['diff', '--no-renames', '--name-only', '-z', 'HEAD^1', 'HEAD'], clone))
    for (const revision of ['', '0'.repeat(40), 'f'.repeat(40)]) {
      writeFileSync(list, 'stale-path\0')
      const fallback = execute('push', revision)
      assert.equal(fallback.status, 0, fallback.stderr)
      assert.equal(existsSync(list), false, `no trustworthy diff for ${revision}`)
    }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('impact cache restore falls back to legacy entries after development and main', () => {
  const keys = job('changes').match(/restore-keys: \|\n((?:            [^\n]+\n)+)/)?.[1].trim().split('\n').map(line => line.trim().replace('${{ github.ref_name }}', 'development'))
  assert.deepEqual(keys, ['ui-impact-map-development-', 'ui-impact-map-main-', 'ui-impact-map-'])
  const legacy = `ui-impact-map-${'a'.repeat(40)}`
  const restore = entries => keys.flatMap(prefix => entries.filter(key => key.startsWith(prefix)))[0]
  assert.equal(restore([legacy]), legacy)
  assert.equal(restore([legacy, 'ui-impact-map-main-new', 'ui-impact-map-development-new']), 'ui-impact-map-development-new')
  assert.equal(restore([legacy, 'ui-impact-map-main-new']), 'ui-impact-map-main-new')
})

test('only a full run that passed every part, browser suite and native smoke included, writes a tree proof', () => {
  const proof = job('proof')
  assert.match(proof, /^    name: Tree proof$/m)
  assert.match(proof, /^    needs: \[changes, verify, ui-system-browser-integration, ui-system-native-integration\]$/m)
  // Without always() a skip by design upstream skips the proof, as in run 41229234634.
  assert.match(proof, /^      always\(\) && needs\.changes\.outputs\.tier == 'full'/m)
  for (const condition of ["needs.changes.outputs.tier == 'full'", "needs.changes.outputs.browser == 'all'", "needs.changes.outputs.browser_specs == 'all'",
    "needs.changes.outputs.native == 'true'", "needs.verify.result == 'success'", "needs.ui-system-browser-integration.result == 'success'",
    "needs.ui-system-native-integration.result == 'success'"]) assert.ok(proof.includes(condition), condition)
  assert.match(proof, /name: proven-tree-\$\{\{ steps\.tree\.outputs\.tree \}\}/)
  assert.ok(!REQUIRED_CHECKS.includes('Tree proof'), 'it gates nothing')
})

test('a push reads a proof for its own tree, from this repository only, and asking can only fail open', () => {
  const step = job('changes').match(/          proven=""\n[^]*?          fi\n/)?.[0]
  assert.ok(step, 'the lookup sits before the planner')
  assert.match(job('changes'), /CI_PROVEN_BY="\$proven" UI_THEME_TOUCHED="\$theme" node script\/ci-changes\.mjs "\$list"/)
  const dir = mkdtempSync(join(tmpdir(), 'ci-proof-'))
  try {
    const run = (event, gh) => spawnSync('bash', ['-e', '-o', 'pipefail', '-c', `git() { echo 4b825dc642cb6eb9a060e54bf8d69288fbee4904; }\ngh() { ${gh}; }\n${step}echo "proven=$proven"`],
      { encoding: 'utf8', env: { ...process.env, EVENT_NAME: event, GITHUB_REPOSITORY: 'acme/widgets' } })
    const found = run('push', 'echo "$@" > ' + join(dir, 'args') + '; echo 123')
    assert.equal(found.status, 0, found.stderr)
    assert.match(found.stdout, /proven=123/)
    const args = readFileSync(join(dir, 'args'), 'utf8')
    assert.match(args, /repos\/acme\/widgets\/actions\/artifacts\?name=proven-tree-4b825dc642cb6eb9a060e54bf8d69288fbee4904/)
    assert.match(args, /head_repository_id == \.workflow_run\.repository_id/)
    const failing = run('push', 'echo boom >&2; return 1')
    assert.equal(failing.status, 0, 'a failed lookup does not fail the plan')
    assert.match(failing.stdout, /proven=$/m)
    assert.match(run('pull_request', 'echo 123').stdout, /proven=$/m, 'a pull request never reads a proof')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('site demo engines run once for every ordinary PR and full tier', () => {
  const engines = job('site-demo-engines')
  assert.match(engines, /^    needs: changes$/m)
  assert.match(engines, /^    if: github\.event_name == 'pull_request' \|\| needs\.changes\.outputs\.tier == 'full'$/m)
  assert.match(engines, /^    runs-on: ubuntu-latest$/m)
  assert.doesNotMatch(engines, /matrix:|--shard=/)
  for (const command of ['pnpm install --frozen-lockfile', 'pnpm run build:node', 'pnpm --filter @harnessdesk/ui build:site-demo', 'pnpm exec playwright install --with-deps firefox webkit', 'pnpm exec playwright test -c playwright.site-demo-engines.config.ts']) assert.ok(engines.includes(command), command)
  assert.match(engines, /- run: pnpm install --frozen-lockfile\n        timeout-minutes: 10/)
  assert.match(engines, /- run: pnpm exec playwright install --with-deps firefox webkit\n        timeout-minutes: 10/)
  assert.match(engines, /^    timeout-minutes: 15$/m)
  const aggregate = job('ui-system-browser-integration')
  assert.match(aggregate, /^    needs: \[changes, ui-system-build, ui-system-browser, ui-system-server, site-demo-engines\]$/m)
  assert.ok(aggregate.includes('SITE_ENGINES_RESULT: ${{ needs.site-demo-engines.result }}'))
  assert.ok(aggregate.includes('EVENT_NAME: ${{ github.event_name }}'))
})

test('browser aggregate requires engine success on PRs and full runs, and only skips on bounded non-PR runs', () => {
  for (const [event, tier, expected] of [['pull_request', 'scoped', 'success'], ['pull_request', 'full', 'success'], ['push', 'full', 'success'], ['workflow_dispatch', 'full', 'success'], ['push', 'bounded', 'skipped']]) {
    for (const result of ['success', 'failure', 'cancelled', 'skipped', '']) {
      const output = runAggregate('ui-system-browser-integration', { EVENT_NAME: event, CI_TIER: tier, SITE_ENGINES_RESULT: result, CHANGES_RESULT: 'success', BROWSER: 'none', SHARDS_RESULT: 'skipped', SERVER_RESULT: 'skipped', BUILD_RESULT: 'skipped' })
      assert.equal(output.status, result === expected ? 0 : 1, `${event}/${tier}/${result}: ${output.stdout} ${output.stderr}`)
    }
  }
})
