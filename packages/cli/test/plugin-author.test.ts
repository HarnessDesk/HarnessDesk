import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test, { type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { folderFingerprint, inspect, install } from '@harnessdesk/cordis-host'
import { runCommand, parseArgs, type CommandIo } from '../src/cli.js'
import { checkPlugin, devPlugin, packPlugin, scaffoldPlugin } from '../src/plugin-author.js'

const run = promisify(execFile)
const HOST_PACKAGE = resolve(dirname(fileURLToPath(import.meta.url)), '../../../cordis-host')

const scratch = async (t: TestContext): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-plugin-author-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

const io = () => {
  const out: string[] = [], err: string[] = []
  const value: CommandIo = { out: text => { out.push(text) }, err: text => { err.push(text) }, interactive: false }
  return { io: value, out: () => out.join(''), err: () => err.join('') }
}

test('a scaffolded plugin checks clean, packs, and the installer accepts the tarball', async (t) => {
  const work = await scratch(t)
  const made = await scaffoldPlugin('jane-demo', work)
  assert.deepEqual([...made.files].sort(), ['.gitignore', 'README.md', 'harnessdesk.plugin.json', 'index.js', 'package.json', 'plugin.test.js'])
  const manifest = JSON.parse(await readFile(join(made.directory, 'harnessdesk.plugin.json'), 'utf8'))
  assert.match(manifest.engines.harnessdesk, /^\^\d+\.\d+$/)
  assert.deepEqual(manifest.permissions, {})

  assert.deepEqual((await checkPlugin(made.directory)).problems, [])

  const packed = await packPlugin(made.directory, join(work, 'out', 'demo.tgz'))
  assert.equal(packed.id, 'jane-demo')
  assert.ok((await stat(packed.file)).size > 0)

  // The installer's own reading of the result, as an npm-style specifier does it.
  const previous = process.env['HARNESSDESK_PLUGINS']
  process.env['HARNESSDESK_PLUGINS'] = join(work, 'plugins')
  t.after(() => { if (previous === undefined) delete process.env['HARNESSDESK_PLUGINS']; else process.env['HARNESSDESK_PLUGINS'] = previous })
  const specifier = `file:${packed.file}`
  const shown = await inspect(specifier)
  assert.equal(shown.manifest.id, 'jane-demo')
  assert.equal(shown.manifestDigest, packed.manifestDigest)
  assert.equal((await install(specifier, shown.manifestDigest)).id, 'jane-demo')
})

test('the scaffolded test passes against the real kernel', async (t) => {
  const work = await scratch(t)
  const made = await scaffoldPlugin('kernel-demo', work)
  await mkdir(join(made.directory, 'node_modules', '@harnessdesk'), { recursive: true })
  await symlink(HOST_PACKAGE, join(made.directory, 'node_modules', '@harnessdesk', 'cordis-host'))
  // The child is a test run of its own: without this it would report into this one.
  const { NODE_TEST_CONTEXT: _context, ...env } = process.env
  const { stdout } = await run(process.execPath, ['--test', '--test-reporter=spec'], { cwd: made.directory, env, timeout: 60_000 })
  assert.match(stdout, /pass 2/)
  assert.match(stdout, /fail 0/)
  assert.match(stdout, /skipped 0/)
})

test('new refuses an id that is not a plugin id and a folder that exists', async (t) => {
  const work = await scratch(t)
  await assert.rejects(scaffoldPlugin('My_Plugin', work), /not a plugin id/)
  await assert.rejects(scaffoldPlugin('../escape', work), /not a plugin id/)
  await scaffoldPlugin('taken', work)
  await assert.rejects(scaffoldPlugin('taken', work), /already exists/)
})

test('check says one line for each thing to change', async (t) => {
  const work = await scratch(t)
  const { directory } = await scaffoldPlugin('lines', work)
  const manifestPath = join(directory, 'harnessdesk.plugin.json')
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  const write = (value: unknown) => writeFile(manifestPath, JSON.stringify(value))

  await write({ ...manifest, id: 'Not Valid' })
  assert.deepEqual((await checkPlugin(directory)).problems, ['harnessdesk.plugin.json: id must be lowercase letters, digits, and hyphens, and start with a letter or digit'])

  await write({ ...manifest, engines: { harnessdesk: '^99.0' } })
  const [newer] = (await checkPlugin(directory)).problems
  assert.match(newer!, /^harnessdesk\.plugin\.json: this plugin needs a newer HarnessDesk/)

  const { engines: _engines, ...without } = manifest
  await write(without)
  assert.match((await checkPlugin(directory)).problems.join('\n'), /add "engines"/)

  await write({ ...manifest, main: './missing.js' })
  assert.match((await checkPlugin(directory)).problems[0]!, /main is \.\/missing\.js, and missing\.js is not a file/)

  await write({ ...manifest, main: '../elsewhere.js' })
  assert.match((await checkPlugin(directory)).problems[0]!, /main must not escape the plugin directory/)

  await write(manifest)
  await writeFile(join(directory, 'index.js'), 'export const plugin = {')
  assert.match((await checkPlugin(directory)).problems[0]!, /^index\.js: .*Fix it before installing\.$/)

  await writeFile(manifestPath, '{ not json')
  assert.match((await checkPlugin(directory)).problems[0]!, /^harnessdesk\.plugin\.json: not valid JSON/)
  await rm(manifestPath)
  assert.match((await checkPlugin(directory)).problems[0]!, /^harnessdesk\.plugin\.json: missing/)

  const none = await checkPlugin(join(work, 'nowhere'))
  assert.match(none.problems[0]!, /is not a folder/)
})

test('a link that leaves the folder is refused by check and by pack', async (t) => {
  const work = await scratch(t)
  const { directory } = await scaffoldPlugin('leaky', work)
  await symlink(work, join(directory, 'data'))
  const { problems } = await checkPlugin(directory)
  assert.deepEqual(problems, ['data: a link that leads outside the folder, which an install refuses. Copy what it points to into the plugin, or delete the link.'])
  await assert.rejects(packPlugin(directory, join(work, 'leaky.tgz')), /Nothing was packed[\s\S]*data: a link/)
  await assert.rejects(stat(join(work, 'leaky.tgz')))
})

test('pack leaves out history and earlier tarballs, and keeps bundled dependencies', async (t) => {
  const work = await scratch(t)
  const { directory } = await scaffoldPlugin('lean', work)
  await mkdir(join(directory, 'node_modules', 'dep'), { recursive: true })
  await writeFile(join(directory, 'node_modules', 'dep', 'index.js'), '')
  await mkdir(join(directory, '.git'))
  await writeFile(join(directory, '.git', 'HEAD'), 'ref')
  // A second release packed in place, under another name, must not carry the first.
  await packPlugin(directory, join(directory, 'lean-0.1.0.tgz'))
  const file = join(directory, 'lean-0.2.0.tgz')
  await packPlugin(directory, file)
  const { stdout } = await run('tar', ['-tzf', file])
  const names = stdout.split('\n').filter(Boolean)
  assert.deepEqual(names.filter(name => /\.git\/|\.tgz/.test(name)), [])
  assert.ok(names.includes('package/node_modules/dep/index.js'), 'a bundled dependency is what the plugin runs on')
})

test('the commands print, exit and parse as documented', async (t) => {
  const work = await scratch(t)
  const previous = process.cwd()
  process.chdir(work)
  t.after(() => process.chdir(previous))

  const made = io()
  assert.equal(await runCommand(['plugin', 'new', 'cmd-demo'], made.io), 0)
  assert.match(made.out(), /Next: cd cmd-demo && harnessdesk plugin check/)

  const ok = io()
  assert.equal(await runCommand(['plugin', 'check', 'cmd-demo', '--json'], ok.io), 0)
  assert.equal(JSON.parse(ok.out()).ok, true)
  const here = io()
  process.chdir(join(work, 'cmd-demo'))
  assert.equal(await runCommand(['plugin', 'check'], here.io), 0)
  process.chdir(work)

  await writeFile(join(work, 'cmd-demo', 'harnessdesk.plugin.json'), '{}')
  const bad = io()
  assert.equal(await runCommand(['plugin', 'check', 'cmd-demo'], bad.io), 1)
  assert.match(bad.out(), /^harnessdesk\.plugin\.json: id must be/)

  const refused = io()
  assert.equal(await runCommand(['plugin', 'new', 'Bad_Id'], refused.io), 1)
  assert.match(refused.err(), /not a plugin id/)

  assert.throws(() => parseArgs(['plugin', 'new']), /requires a target/)
  assert.equal(parseArgs(['plugin', 'pack', '--out', 'x.tgz']).out, 'x.tgz')
  assert.throws(() => parseArgs(['plugin', 'check', '--out', 'x']), /not available on plugin check/)
})

test('dev checks at the start and again after each save, then stops when told', async (t) => {
  const work = await scratch(t)
  const { directory } = await scaffoldPlugin('watched', work)
  const controller = new AbortController()
  const lines: string[] = []
  const updates: { folder: string; fingerprint: string }[] = []
  let notify: () => void = () => undefined
  const seen = (count: number, state: string) => new Promise<void>(resolveSeen => {
    const look = () => { if (lines.filter(line => line.startsWith(`${state}:`)).length >= count) resolveSeen() }
    notify = look
    look()
  })
  const finished = devPlugin(directory, {
    signal: controller.signal,
    settleMs: 20,
    link: { reload: async (folder, fingerprint) => { updates.push({ folder, fingerprint }); return { state: 'reloaded', line: 'Watched: reloaded.' } } },
    report: (line, state) => { lines.push(`${state}: ${line}`); notify() },
  })
  await seen(1, 'clean')

  await writeFile(join(directory, 'index.js'), 'export const plugin = {')
  await seen(1, 'problems')
  await writeFile(join(directory, 'index.js'), 'export const plugin = { name: "watched", apply() {} }\n')
  await seen(2, 'clean')
  controller.abort()
  await finished
  // A save can be seen as more than one event, so the count of passes is not fixed; the rule is.
  assert.equal(updates.length, lines.filter(line => line.startsWith('clean:')).length, 'the link is used after each clean check, and only then')
  assert.ok(updates.length >= 2)
  assert.ok(lines.some(line => line.startsWith('reloaded: Watched: reloaded.')))
  // What the desk is asked to load is the folder as it was checked: the fingerprint of the last pass is the folder's now.
  assert.equal(updates.at(-1)!.folder, directory)
  assert.equal(updates.at(-1)!.fingerprint, await folderFingerprint(directory))
})

test('dev hands nothing to the desk when the folder changes while it is checked, and checks again', async (t) => {
  const work = await scratch(t)
  const { directory } = await scaffoldPlugin('raced', work)
  const controller = new AbortController()
  const asked: string[] = []
  let writes = 0
  const lines: string[] = []
  let notify: () => void = () => undefined
  const seen = (pattern: RegExp) => new Promise<void>(done => {
    const look = () => { if (lines.some(line => pattern.test(line))) done() }
    notify = look
    look()
  })
  const finished = devPlugin(directory, {
    signal: controller.signal,
    settleMs: 20,
    link: {
      reload: async (_folder, fingerprint) => {
        asked.push(fingerprint)
        // The first two copies find the folder moved on, as a desk would after a second save.
        if (asked.length <= 2) {
          writes += 1
          await writeFile(join(directory, 'notes.txt'), `save ${writes}\n`)
          return { state: 'moved', line: 'The folder changed after it was checked, so nothing was loaded. It is checked again.' }
        }
        return { state: 'reloaded', line: 'Raced: reloaded.' }
      },
    },
    report: (line, state) => { lines.push(`${state}: ${line}`); notify() },
  })
  await seen(/^reloaded: Raced: reloaded\.$/)
  controller.abort()
  await finished
  assert.ok(asked.length >= 3)
  assert.equal(asked.at(-1), await folderFingerprint(directory), 'what is loaded is the folder after the last save')
  assert.ok(!lines.some(line => line.startsWith('failed:')), 'a moved copy is retried, not reported')
})

test('dev stops retrying a folder that keeps moving, and says so once', async (t) => {
  const work = await scratch(t)
  const { directory } = await scaffoldPlugin('restless', work)
  const controller = new AbortController()
  const lines: string[] = []
  let notify: () => void = () => undefined
  const seen = (pattern: RegExp) => new Promise<void>(done => {
    const look = () => { if (lines.some(line => pattern.test(line))) done() }
    notify = look
    look()
  })
  let asked = 0
  const finished = devPlugin(directory, {
    signal: controller.signal,
    settleMs: 20,
    link: { reload: async () => { asked += 1; return { state: 'moved', line: 'The folder changed after it was checked, so nothing was loaded.' } } },
    report: (line, state) => { lines.push(`${state}: ${line}`); notify() },
  })
  await seen(/^failed: .*waits for your next save/)
  controller.abort()
  await finished
  assert.equal(asked, 4, 'the first ask and three retries')
})

test('dev prints what the desk did, and says once that no desk is running', async (t) => {
  const work = await scratch(t)
  const { directory } = await scaffoldPlugin('answered', work)
  const controller = new AbortController()
  const lines: string[] = []
  let notify: () => void = () => undefined
  const seen = (count: number) => new Promise<void>(done => {
    const look = () => { if (lines.filter(line => !line.startsWith('clean:')).length >= count) done() }
    notify = look
    look()
  })
  const answers = [
    { state: 'no-desk', line: 'No desk is running, so it is only checked.' },
    { state: 'no-desk', line: 'No desk is running, so it is only checked.' },
    { state: 'not-installed', line: 'No plugin on this desk was installed from this folder.' },
    { state: 'waiting', line: 'Answered: its manifest changed, so nothing was loaded.' },
    { state: 'refused', line: 'Answered is off, so nothing was loaded.' },
    { state: 'failed', line: 'Answered: the new code did not start.' },
  ] as const
  let next = 0
  const finished = devPlugin(directory, {
    signal: controller.signal,
    settleMs: 20,
    link: { reload: async () => answers[Math.min(next++, answers.length - 1)]! },
    report: (line, state) => { lines.push(`${state}: ${line}`); notify() },
  })
  await seen(1)
  for (let save = 1; save < answers.length; save++) {
    const before = next
    await writeFile(join(directory, 'notes.txt'), `save ${save}\n`)
    while (next === before) await new Promise(done => setTimeout(done, 10))
  }
  await seen(5)
  controller.abort()
  await finished
  const said = lines.filter(line => !line.startsWith('clean:'))
  assert.deepEqual(said.slice(0, 5), [
    'note: No desk is running, so it is only checked.',
    'not-installed: No plugin on this desk was installed from this folder.',
    'waiting: Answered: its manifest changed, so nothing was loaded.',
    'refused: Answered is off, so nothing was loaded.',
    'failed: Answered: the new code did not start.',
  ])
})

test('dev says in its help that it reloads only what was installed from the folder, and never installs', async () => {
  const shown = io()
  assert.equal(await runCommand(['plugin', 'dev', '--help'], shown.io), 0)
  assert.match(shown.out(), /installed by path from this same folder/)
  assert.match(shown.out(), /never installs a plugin and never turns one on/)
  assert.match(shown.out(), /Reload from the command line/)
})
