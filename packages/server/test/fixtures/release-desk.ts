import { execFile } from 'node:child_process'
import { cp, mkdir, realpath, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import { ExtensionKernel } from '@harnessdesk/cordis-host'
import { SupervisedExtensionHost } from '@harnessdesk/extension-host'
import { Host, Logger, StateStore } from '../../src/index.js'
import { HoldFake } from './hold-runtime.js'

export const releaseDirectory = fileURLToPath(new URL('../../../test/fixtures/acme-release/', import.meta.url))
export type ReleaseCase = 'refuse' | 'allow' | 'timeout' | 'failure' | 'stop' | 'crash' | 'restart'

/** Edit only the isolated installation before the child starts. No controls are exposed to the Agent. */
export async function releaseDesk(home: string, scenario: ReleaseCase, restoring = false) {
  await mkdir(home, { recursive: true })
  const root = join(await realpath(home), 'project')
  const store = join(home, 'plugins')
  const plugin = join(store, 'acme-release')
  if (!restoring) {
    await mkdir(root, { recursive: true })
    await promisify(execFile)('git', ['init', '-q', root])
    const agent = join(home, 'desk', 'agents', 'researcher')
    await mkdir(agent, { recursive: true })
    await writeFile(join(agent, 'AGENT.md'), '---\nname: Researcher\nceiling: read\nanswers: [gathered]\nprefer: [holdfake]\n---\nReport the test receipt.\n')
    await cp(releaseDirectory, plugin, { recursive: true })
    const file = join(plugin, 'index.js')
    const original = await readFile(file, 'utf8')
    const fault = scenario === 'failure' ? "throw new Error('Fixture archive failed.')"
      : scenario === 'crash' ? 'process.exit(3)'
      : scenario === 'stop' || scenario === 'restart' ? 'await new Promise(resolve => setTimeout(resolve, 120000))' : ''
    if (fault || scenario === 'timeout') {
      const source = scenario === 'timeout' ? original.replace('for: upload,', 'for: upload, timeout: 2,')
        : original.replace('async run(_input, job) {', `async run(_input, job) {\n        ${fault}`)
      if (source === original) throw new Error('The test could not install the requested release scenario.')
      await writeFile(file, source)
    }
  }
  const logger = new Logger('release-fixture', { level: 'error', console: false })
  const extensions = new SupervisedExtensionHost(new ExtensionKernel(), {
    env: { HARNESSDESK_PLUGINS: store }, proposedApiAllowed: () => true,
  })
  const host = new Host({ state: new StateStore(join(home, 'desk', 'state.json')), logger, extensions, catalogRefreshMs: 0,
    libraryHome: join(home, 'person') })
  const runtime = new HoldFake()
  const orders: string[] = []
  runtime.onSend = (session, text) => { orders.push(text); queueMicrotask(() => session.finish()) }
  host.register(runtime)
  const dispose = async () => { try { await host.dispose() } finally { await extensions.dispose() } }
  try {
    await extensions.loadInstalledPlugins()
    await host.start()
    await host.call('workspace/open', { path: root })
    return { host, logger, root, orders, dispose }
  } catch (error) { await dispose(); throw error }
}
