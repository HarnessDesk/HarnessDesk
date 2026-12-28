import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { expect, test, type Page } from '@playwright/test'

import { AcpRuntime } from '../../packages/adapter-acp/dist/src/index.js'
import { Host, Logger, StateStore, serve } from '../../packages/server/dist/src/index.js'
import { bounded, buildHostRenderer } from './host-renderer'

/*
 * What starts an agent nobody has started, with nothing about the host's answer
 * faked: the built window, a real host, and the ACP test agent with nothing
 * cached about what it offers.
 */

test.use({ screenshot: 'off', trace: 'off', video: 'off' })

const PEER = resolve(import.meta.dirname, '../../packages/adapter-acp/test/fixtures/variant-acp-agent.mjs')

let renderer: string
test.beforeAll(async ({}, info) => { test.setTimeout(120_000); renderer = info.outputPath('renderer'); await buildHostRenderer(renderer) })

/** Three agents. The host starts its default one, the first; the window finds the other two asleep. */
const withDesk = async (page: Page, sitting: (beta: AcpRuntime, gamma: AcpRuntime) => Promise<void>) => {
  const stateDir = await mkdtemp(join(tmpdir(), 'hd-agent-pick-'))
  const logger = new Logger('test', { level: 'error', console: false })
  const host = new Host({ logger, state: new StateStore(join(stateDir, 'state.json')), catalogRefreshMs: 0, idleStopMs: 0, retryDelaysMs: [] })
  const agent = (id: string, name: string) => new AcpRuntime({ id, name, command: process.execPath, args: [PEER], env: { VARIANT_MODEL_OPTION: 'model' } })
  const [alpha, beta, gamma] = [agent('alpha', 'Alpha'), agent('beta', 'Beta'), agent('gamma', 'Gamma')]
  for (const runtime of [alpha, beta, gamma]) host.register(runtime)
  await host.start()
  const server = await serve({ host, logger, port: 0, uiRoot: renderer })
  try {
    await page.goto(`${server.url}/?token=${server.token}`)
    await page.waitForFunction(() => (window as any).__hdReady !== undefined, null, { timeout: 10_000 })
    await bounded('renderer startup restoration', () => page.evaluate(() => (window as any).__hdReady))
    await expect(page.getByRole('button', { name: 'Use Beta', exact: true })).toBeVisible()
    expect([beta.health().state, gamma.health().state]).toEqual(['idle', 'idle'])
    await sitting(beta, gamma)
  } finally {
    await bounded('renderer page close', () => page.close())
    await server.close()
    await host.dispose()
    await rm(stateDir, { recursive: true, force: true, maxRetries: 5 })
  }
}

test('Use on the first screen starts the agent, and its models arrive', async ({ page }) => {
  await withDesk(page, async (beta, gamma) => {
    await page.getByRole('button', { name: 'Use Beta', exact: true }).click()

    const model = page.locator('[data-composer-track="model"] button')
    await expect(model).not.toHaveText('Model')
    await expect(page.locator('[data-composer-track="permissions"] button')).toBeEnabled()
    await model.click()
    await expect(page.getByRole('menuitemradio').first()).toBeVisible()
    await expect(page.getByRole('menu')).not.toContainText('Reading the models')
    await expect(page.locator('[data-first-run="welcome"]')).not.toContainText('Not checked yet')
    expect([beta.health().state, gamma.health().state]).toEqual(['ready', 'idle'])
  })
})

test('Settings › Permissions starts neither of the two asleep', async ({ page }) => {
  await withDesk(page, async (beta, gamma) => {
    await page.evaluate(() => (window as any).__hdStore.askSettings('permissions'))
    // A group says this once its read has answered, so all three reads are in.
    await expect(page.getByText('Decided when a session starts')).toHaveCount(2)
    await page.waitForTimeout(500)
    expect([beta.health().state, gamma.health().state]).toEqual(['idle', 'idle'])
  })
})
