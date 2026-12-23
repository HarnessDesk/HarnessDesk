import { execFile } from 'node:child_process'
import { watch as watchTree } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { promisify } from 'node:util'

/**
 * What a person writing a plugin runs: scaffold a folder, check it, pack it,
 * and keep it checked while they edit.
 *
 * Nothing here has its own idea of a plugin. A manifest is read by the host's
 * `parseManifest`, a package is judged by the host's `inspect` and
 * `escapingLink`, so the day the host learns a new manifest field, `check`
 * knows it too. The host package is imported when a command runs, not when the
 * command line starts, so the commands that talk to a desk do not pay for it.
 */

const run = promisify(execFile)
const host = () => import('@harnessdesk/cordis-host')

/** Why a command could not be carried out, as the one line a person reads. */
export class PluginAuthorError extends Error {}

const exists = (path: string): Promise<boolean> => stat(path).then(() => true, () => false)

// -- new

const titleOf = (id: string): string =>
  id.split('-').filter(Boolean).map(word => word[0]!.toUpperCase() + word.slice(1)).join(' ')

export interface Scaffold {
  readonly id: string
  readonly directory: string
  readonly files: readonly string[]
}

/** A folder named for the plugin, in `parent`, holding a plugin that already passes `check`. */
export async function scaffoldPlugin(id: string, parent: string): Promise<Scaffold> {
  const { PLUGIN_API_VERSION, isPluginId, MANIFEST_FILENAME } = await hostFor('scaffold')
  if (!isPluginId(id)) {
    throw new PluginAuthorError(`${id} is not a plugin id. Use lowercase letters, digits and hyphens, starting with a letter or digit (for example "my-plugin").`)
  }
  const directory = resolve(parent, id)
  if (await exists(directory)) throw new PluginAuthorError(`${directory} already exists. Choose another id, or remove it first.`)
  const [major, minor] = PLUGIN_API_VERSION.split('.')
  const name = titleOf(id)
  const manifest = {
    id,
    name,
    description: `${name}: say here what it lets an agent do.`,
    version: '0.1.0',
    engines: { harnessdesk: `^${major}.${minor}` },
    main: './index.js',
    permissions: {},
  }
  const files: Readonly<Record<string, string>> = {
    [MANIFEST_FILENAME]: JSON.stringify(manifest, null, 2) + '\n',
    'index.js': INDEX_JS.replaceAll('__ID__', id),
    'plugin.test.js': TEST_JS,
    'package.json': JSON.stringify({ name: `harnessdesk-plugin-${id}`, version: '0.1.0', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n',
    'README.md': README.replaceAll('__ID__', id).replaceAll('__NAME__', name),
    '.gitignore': 'node_modules\n*.tgz\n',
  }
  await mkdir(directory)
  for (const [file, text] of Object.entries(files)) await writeFile(join(directory, file), text)
  return { id, directory, files: Object.keys(files) }
}

const INDEX_JS = `/**
 * __ID__ — one example tool. Replace it with yours.
 *
 * The manifest next to this file (harnessdesk.plugin.json) says what the
 * plugin may do; this file says what it does. A plugin that needs the network,
 * the workspace or a shell asks for it there, and gets it through \`ctx\`.
 */
export const plugin = {
  name: '__ID__',
  inject: ['tools'],
  apply(ctx) {
    ctx.tools.register({
      name: 'hello',
      description: 'Greets someone by name.',
      inputSchema: {
        type: 'object',
        properties: { name: { type: 'string', description: 'Who to greet.' } },
      },
      execute: (args) => \`Hello, \${args?.name ?? 'world'}!\`,
    })
  },
}
`

const TEST_JS = `import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const directory = fileURLToPath(new URL('.', import.meta.url))

test('the manifest and the entry agree', async () => {
  const manifest = JSON.parse(await readFile(new URL('./harnessdesk.plugin.json', import.meta.url), 'utf8'))
  const { plugin } = await import(new URL(manifest.main, import.meta.url))
  assert.equal(plugin.name, manifest.id)
  assert.equal(typeof plugin.apply, 'function')
})

// The rest runs the plugin in the host's own kernel, with the host's own
// loading and permission checks. It needs the host package: it is found in a
// HarnessDesk checkout, or wherever \`@harnessdesk/cordis-host\` resolves from
// this folder. Without it the test says so rather than passing.
const host = await import('@harnessdesk/cordis-host').catch(() => null)

test('it loads in the kernel and its tool runs', { skip: host ? false : '@harnessdesk/cordis-host does not resolve from here' }, async (t) => {
  const { ExtensionKernel, loadInstalled } = host
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  await kernel.load(await loadInstalled(directory))
  await new Promise((resolve) => setTimeout(resolve, 60))

  assert.equal(kernel.plugins()[0]?.state.type, 'active')
  const hello = kernel.list('tool').find((tool) => tool.name === 'hello')
  assert.ok(hello, 'the plugin registers hello')
  const result = await kernel.invokeTool(hello.id, { name: 'Jane' }, {})
  assert.equal(result.ok && result.content[0]?.type === 'text' && result.content[0].text, 'Hello, Jane!')
})
`

const README = `# __NAME__

A HarnessDesk plugin.

| File | What it is |
| --- | --- |
| \`harnessdesk.plugin.json\` | The manifest: id, what the plugin may do, which plugin API it was made for. |
| \`index.js\` | The code. It exports \`plugin\`. |
| \`plugin.test.js\` | A test that loads the plugin the way the host does. \`npm test\` runs it. |

## Working on it

\`\`\`sh
harnessdesk plugin check     # what to fix before it installs
harnessdesk plugin dev       # check every save, and have the desk reload it
harnessdesk plugin pack      # a tarball the installer accepts
\`\`\`

Install it from Customize › Plugins › Add plugin, by this folder's path. From
then on \`plugin dev\` has the desk load each save, while **Reload from the
command line** is on (a build run from source has it on). A save that changes
the manifest waits for you to agree in the desk. **Update from source** on its
page does the same by hand.

The guide is \`docs/extending.md\` in the HarnessDesk repository.
`

// -- check

export interface CheckResult {
  readonly directory: string
  readonly id: string | null
  /** One line each: where, and what to change. Empty when the package is fine. */
  readonly problems: readonly string[]
}

const firstLine = (error: unknown): string => (error instanceof Error ? error.message : String(error)).split('\n')[0]!.trim()

/** Everything an install would object to, and the plugin API's own range and entry checks, without running any of the plugin's code. */
export async function checkPlugin(directory: string): Promise<CheckResult> {
  const { MANIFEST_FILENAME, ManifestError, escapingLink, inspect, parseManifest } = await hostFor('check')
  const root = resolve(directory)
  const problems: string[] = []
  const result = (id: string | null): CheckResult => ({ directory: root, id, problems })
  if (!(await stat(root).then(info => info.isDirectory(), () => false))) {
    problems.push(`${root} is not a folder. Give the folder that holds ${MANIFEST_FILENAME}.`)
    return result(null)
  }

  const path = join(root, MANIFEST_FILENAME)
  let raw: unknown
  try {
    raw = JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    problems.push((error as NodeJS.ErrnoException).code === 'ENOENT'
      ? `${MANIFEST_FILENAME}: missing. A plugin needs one at the root of its folder; "harnessdesk plugin new" writes one.`
      : `${MANIFEST_FILENAME}: not valid JSON. ${firstLine(error)}`)
    return result(null)
  }

  let id: string | null = null
  let main: string | null = null
  try {
    const parsed = parseManifest(raw, { path, directory: root, source: { kind: 'local', path: root } })
    id = parsed.manifest.id
    main = parsed.entry
    if (!parsed.manifest.engines) {
      problems.push(`${MANIFEST_FILENAME}: add "engines": { "harnessdesk": "^1.0" } (the plugin API it was made for), so a HarnessDesk it does not suit says so instead of failing later.`)
    }
  } catch (error) {
    const message = firstLine(error)
    problems.push(`${MANIFEST_FILENAME}: ${message.startsWith(`${path}: `) ? message.slice(path.length + 2) : message}`)
  }

  if (main !== null) {
    const entry = resolve(root, main)
    const inside = relative(root, entry)
    if (inside.startsWith('..') || isAbsolute(inside)) {
      problems.push(`${MANIFEST_FILENAME}: main points outside the folder (${main}). Keep the entry inside the plugin.`)
    } else if (!(await stat(entry).then(info => info.isFile(), () => false))) {
      problems.push(`${MANIFEST_FILENAME}: main is ${main}, and ${inside} is not a file there. Create it, or point main at the real entry.`)
    } else {
      // A syntax error is found without running a line of the plugin.
      await run(process.execPath, ['--check', entry], { timeout: 30_000 }).catch((error: { stderr?: unknown }) => {
        const text = String(error.stderr ?? error)
        const lines = text.split('\n').map(one => one.trim()).filter(Boolean)
        const message = lines.find(one => /Error:/.test(one)) ?? lines[0] ?? 'does not parse'
        problems.push(`${inside}: ${message.replaceAll(root, '.')}. Fix it before installing.`)
      })
    }
  }

  const link = await escapingLink(root).catch(() => null)
  if (link) {
    problems.push(`${link}: a link that leads outside the folder, which an install refuses. Copy what it points to into the plugin, or delete the link.`)
  }

  // Last, what the installer itself would say: if it objects to something the
  // lines above did not name, that is a line too.
  if (problems.length === 0) {
    await inspect(root).catch((error: unknown) => { problems.push(`install: ${firstLine(error)}`) })
  }
  return result(id)
}

// -- pack

export interface Packed {
  readonly id: string
  readonly version: string
  readonly file: string
  readonly bytes: number
  readonly manifestDigest: string
}

/** Never watched: history and dependencies change for reasons other than the author's edits. */
const SKIPPED = new Set(['.git', 'node_modules'])
/** Left out of a pack: history. A plugin's `node_modules` is its bundled dependencies, which it needs to run, so it ships as it is. */
const NOT_PACKED = new Set(['.git'])

/**
 * A tarball in the layout the installer reads (everything under one top
 * folder), proved by unpacking it the way the installer does, checking what
 * came out, and reading its manifest with `inspect`.
 */
export async function packPlugin(directory: string, out?: string): Promise<Packed> {
  const { inspect, MANIFEST_FILENAME } = await hostFor('pack')
  const root = resolve(directory)
  const checked = await checkPlugin(root)
  if (checked.problems.length > 0 || checked.id === null) {
    throw new PluginAuthorError(`Nothing was packed. Run "harnessdesk plugin check" and fix:\n${checked.problems.join('\n')}`)
  }
  const source = await inspect(root)
  const version = source.manifest.version ?? '0.0.0'
  const file = resolve(out ?? `${checked.id}-${version}.tgz`)
  const work = await mkdtemp(join(tmpdir(), 'harnessdesk-pack-'))
  try {
    const stage = join(work, 'package')
    await cp(root, stage, {
      recursive: true,
      verbatimSymlinks: true,
      // Tarballs at the folder's top are earlier packs (the default output lands there): a new one must not carry them.
      filter: from => !NOT_PACKED.has(basename(from)) && resolve(from) !== file && !(dirname(resolve(from)) === root && from.endsWith('.tgz')),
    })
    await mkdir(dirname(file), { recursive: true })
    // COPYFILE_DISABLE keeps macOS from adding `._` companions for extended attributes.
    await run('tar', ['-czf', file, '-C', work, 'package'], { env: { ...process.env, COPYFILE_DISABLE: '1' }, timeout: 120_000 })

    const check = join(work, 'unpacked')
    await mkdir(check)
    await run('tar', ['-xzf', file, '-C', check, '--strip-components', '1'], { timeout: 120_000 })
    const again = await checkPlugin(check)
    if (again.problems.length > 0) {
      await rm(file, { force: true })
      throw new PluginAuthorError(`The tarball does not pass the installer's checks, so it was removed:\n${again.problems.join('\n')}`)
    }
    const inspected = await inspect(check)
    if (inspected.manifestDigest !== source.manifestDigest || inspected.manifest.id !== checked.id) {
      await rm(file, { force: true })
      throw new PluginAuthorError(`The tarball's ${MANIFEST_FILENAME} is not the folder's, so it was removed.`)
    }
    return { id: checked.id, version, file, bytes: (await stat(file)).size, manifestDigest: inspected.manifestDigest }
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

// -- dev

/** What `dev` does with a folder that has just checked clean: the step that reaches a desk, when there is a way to one. */
/** What a desk did with a save, as `plugin dev` prints it. */
export interface DevReload {
  /**
   * - `reloaded`: the desk loaded the new code;
   * - `waiting`: the manifest changed, and the desk is asking the person in its window;
   * - `refused`: the desk loaded nothing, for the reason given; what ran runs on;
   * - `not-installed`: no plugin on the desk was installed from this folder;
   * - `failed`: the desk took the new code and it did not start, or the desk could not be asked;
   * - `moved`: the folder changed after it was checked, so the desk copied nothing;
   * - `no-desk`: no desk is running.
   */
  readonly state: 'reloaded' | 'waiting' | 'refused' | 'not-installed' | 'failed' | 'moved' | 'no-desk'
  readonly line: string
}

/** How `plugin dev` reaches a desk. `fingerprint` is the folder's state as it was checked. */
export interface DevLink {
  readonly reload: (directory: string, fingerprint: string) => Promise<DevReload>
}

export type DevState = 'clean' | 'problems' | 'failed' | 'note' | 'reloaded' | 'waiting' | 'refused' | 'not-installed'

export interface DevOptions {
  readonly signal: AbortSignal
  readonly report: (line: string, state: DevState) => void
  readonly link?: DevLink
  /** How long a burst of saves is held back and made one, in milliseconds. */
  readonly settleMs?: number
}

/** Copies the desk refused as moved in a row before `plugin dev` stops trying until the next save. */
const MOVED_RETRIES = 3

/**
 * Checks the folder now and on every save, until `signal` aborts. With a
 * `link`, a save that checks clean is handed to the desk to reload.
 *
 * What the desk loads is what was checked. The folder's fingerprint is taken
 * before the check and again after it, and a save in between starts the pass
 * over; the desk then holds its copy to that fingerprint, so a file written
 * in two steps is never loaded half written.
 */
export async function devPlugin(directory: string, options: DevOptions): Promise<void> {
  const root = resolve(directory)
  const settleMs = options.settleMs ?? 250
  const { folderFingerprint } = options.link ? await hostFor('dev') : { folderFingerprint: async () => '' }
  let timer: NodeJS.Timeout | undefined
  let running: Promise<void> = Promise.resolve()
  let moved = 0
  let deskless = false
  const schedule = () => {
    clearTimeout(timer)
    timer = setTimeout(() => { running = running.then(pass) }, settleMs)
  }
  const pass = async (): Promise<void> => {
    if (options.signal.aborted) return
    let result: CheckResult
    let before: string
    try {
      before = await folderFingerprint(root)
      result = await checkPlugin(root)
    } catch (error) {
      options.report(`check failed: ${firstLine(error)}`, 'failed')
      return
    }
    if (result.problems.length > 0) {
      for (const problem of result.problems) options.report(problem, 'problems')
      return
    }
    // Saved again while it was checked: that save's pass is the one to report and load.
    if (options.link && (await folderFingerprint(root).catch(() => null)) !== before) return schedule()
    options.report(`${result.id}: clean`, 'clean')
    if (!options.link) return
    let reload: DevReload
    try {
      reload = await options.link.reload(root, before)
    } catch (error) {
      options.report(`the desk could not be asked: ${firstLine(error)}`, 'failed')
      return
    }
    if (reload.state === 'moved') {
      moved += 1
      if (moved <= MOVED_RETRIES) return schedule()
      options.report(`${reload.line} It kept changing, so it waits for your next save.`, 'failed')
      moved = 0
      return
    }
    moved = 0
    if (reload.state === 'no-desk') {
      // Said once, not on every save, until a desk answers again.
      if (!deskless) options.report(reload.line, 'note')
      deskless = true
      return
    }
    deskless = false
    options.report(reload.line, reload.state)
  }
  // Watching starts before the first check, so a save made while it runs is not lost.
  const ignored = (name: string | Buffer | null): boolean =>
    name === null || String(name).split(/[\\/]/).some(part => SKIPPED.has(part) || part.endsWith('.tgz'))
  const watcher = watchTree(root, { recursive: true }, (_event, name) => {
    if (ignored(name)) return
    schedule()
  })
  try {
    running = pass()
    await running
    if (!options.signal.aborted) await new Promise<void>(done => options.signal.addEventListener('abort', () => done(), { once: true }))
  } finally {
    watcher.close()
    clearTimeout(timer)
    await running
  }
}

async function hostFor(command: string) {
  try {
    return await host()
  } catch (error) {
    throw new PluginAuthorError(`plugin ${command} needs the HarnessDesk plugin host, which could not be loaded: ${firstLine(error)}`)
  }
}
