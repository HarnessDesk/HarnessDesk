#!/usr/bin/env node
/**
 * Every built-in plugin, the way an outside plugin arrives.
 *
 * The built-ins in `packages/plugins` load in the host's own process, from
 * the code next to it. A third-party plugin does not: it is packed, installed
 * through the installer, and started in a process of its own behind the
 * permission gate its manifest declares. Rule 6 holds the built-ins to the
 * same API so that the outside path stays exercised; this is the check that
 * it does.
 *
 * Each built-in is staged as a package of its own (its code, the protocol
 * package it imports, and its manifest with an `engines.harnessdesk` range),
 * packed with `harnessdesk plugin pack`, and installed from the `.tgz` into
 * the plugin test kit's host, which starts it in its own process. It passes
 * when it comes up, runs confined where the runtime can confine it (Node 26
 * and later), and offers the same tools and contributions it offers in
 * process. A built-in that reaches past the plugin API (into a package other
 * than the protocol) fails here, because the packed copy has nothing else to
 * import.
 *
 *   node script/plugins-out-of-process.mjs           after `pnpm run build:node`
 *   node script/plugins-out-of-process.mjs --keep    keep the staged packages and tarballs
 *
 * Needs no network and no account: `plugin pack` and the installer read local
 * files only.
 */
import { execFileSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const built = (path) => pathToFileURL(join(repo, path)).href

/** Contributions as a comparable list: kind and name (or label), sorted. */
export const contributionsOf = (instance) =>
  (instance?.contributions ?? [])
    .map((entry) => `${entry.kind}:${entry.name ?? entry.label ?? entry.event ?? entry.id}`)
    .sort()

/** What differs between the in-process and the installed contributions, as lines. */
export const differences = (inProcess, installed) => {
  const left = new Set(inProcess)
  const right = new Set(installed)
  return [
    ...inProcess.filter((one) => !right.has(one)).map((one) => `only in process: ${one}`),
    ...installed.filter((one) => !left.has(one)).map((one) => `only installed: ${one}`),
  ]
}

/** The package a built-in becomes: its manifest, made installable. */
export const stagedManifest = (manifest, apiVersion) => {
  const [major, minor] = apiVersion.split('.')
  return { ...manifest, version: '0.0.0', engines: { harnessdesk: `^${major}.${minor}` }, main: './index.js' }
}

const counted = (count, noun) => `${count} ${noun}${count === 1 ? '' : 's'}`

const runtimeConfines = () => Number(process.versions.node.split('.')[0]) >= 26

const javascript = (source) => stat(source).then((info) => info.isDirectory() || source.endsWith('.js') || source.endsWith('.json'))

const stage = async (work, builtin, apiVersion) => {
  const id = builtin.manifest.id
  const dir = join(work, 'stage', id)
  await cp(join(repo, 'packages/plugins/dist/src'), join(dir, 'lib'), { recursive: true, filter: javascript })
  const protocol = join(dir, 'node_modules/@harnessdesk/protocol')
  await cp(join(repo, 'packages/protocol/dist/src'), join(protocol, 'dist/src'), { recursive: true, filter: javascript })
  await cp(join(repo, 'packages/protocol/package.json'), join(protocol, 'package.json'))
  await writeFile(join(dir, 'harnessdesk.plugin.json'), `${JSON.stringify(stagedManifest(builtin.manifest, apiVersion), null, 2)}\n`)
  await writeFile(join(dir, 'package.json'), `${JSON.stringify({ name: `harnessdesk-builtin-${id}`, version: '0.0.0', type: 'module', private: true }, null, 2)}\n`)
  await writeFile(join(dir, 'index.js'), `import { builtinPlugins } from './lib/index.js'\n\nexport const plugin = builtinPlugins.find((one) => one.manifest.id === ${JSON.stringify(id)}).plugin\n`)
  const tarball = join(work, `${id}.tgz`)
  execFileSync(process.execPath, [join(repo, 'packages/cli/dist/src/bin.js'), 'plugin', 'pack', dir, '--out', tarball, '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  return tarball
}

const main = async () => {
  const keep = process.argv.includes('--keep')
  const { builtinPlugins } = await import(built('packages/plugins/dist/src/index.js'))
  const { ExtensionKernel, PLUGIN_API_VERSION } = await import(built('packages/cordis-host/dist/src/index.js'))
  const { startKit } = await import(built('packages/plugin-testkit/dist/src/index.js'))
  const started = Date.now()
  const work = await mkdtemp(join(tmpdir(), 'hd-plugins-out-of-process-'))
  const kit = await startKit()
  const inProcess = new ExtensionKernel()
  const problems = []
  try {
    inProcess.setWorkspace({ root: kit.checkout.root, branch: kit.checkout.branch })
    for (const builtin of builtinPlugins) await inProcess.load(builtin)
    for (const builtin of builtinPlugins) {
      const id = builtin.manifest.id
      const fail = (problem) => {
        problems.push(`${id}: ${problem}`)
        console.log(`  ✗ ${id}: ${problem.split('\n')[0]}`)
      }
      let tarball
      try {
        tarball = await stage(work, builtin, PLUGIN_API_VERSION)
      } catch (error) {
        fail(`plugin pack failed: ${String(error.stderr ?? error.message).trim()}`)
        continue
      }
      let loaded
      try {
        loaded = await kit.load(`file:${tarball}`)
      } catch (error) {
        fail(`it did not install and start from its packed copy: ${error.message}`)
        continue
      }
      if (runtimeConfines() && !loaded.confined) {
        fail('its process runs unconfined on a runtime that can confine it')
        continue
      }
      const reference = contributionsOf(inProcess.plugins().find((one) => one.identity.id === id))
      const installed = contributionsOf(kit.host.plugins().find((one) => one.identity.id === id))
      const moved = differences(reference, installed)
      if (moved.length) {
        fail(`it offers other contributions installed than in process:\n    ${moved.join('\n    ')}`)
        continue
      }
      const tools = installed.filter((one) => one.startsWith('tool:')).length
      console.log(`  ✓ ${id}: ${loaded.confined ? 'confined' : 'unconfined (this runtime cannot confine)'}, ${counted(tools, 'tool')}, ${counted(installed.length, 'contribution')}`)
    }
  } finally {
    await inProcess.dispose()
    await kit.dispose()
    if (!keep) await rm(work, { recursive: true, force: true })
  }
  const seconds = ((Date.now() - started) / 1000).toFixed(1)
  if (problems.length) {
    console.error(`\nplugins out of process: ${problems.length} of ${builtinPlugins.length} built-in plugins failed the outside path (${seconds}s):`)
    for (const problem of problems) console.error(`- ${problem}`)
    process.exitCode = 1
    return
  }
  console.log(`\nplugins out of process: all ${builtinPlugins.length} built-in plugins installed from a packed copy and ran in processes of their own (${seconds}s).${keep ? ` Kept in ${work}.` : ''}`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await mkdir(tmpdir(), { recursive: true })
  await main()
}
