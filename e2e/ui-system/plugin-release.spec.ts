import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'

import { serve } from '../../packages/server/dist/src/index.js'
import { releaseDesk } from '../../packages/server/dist/test/fixtures/release-desk.js'
import { buildHostRenderer } from './host-renderer'

let ui: string
test.beforeAll(async () => {
  test.setTimeout(120_000)
  ui = await mkdtemp(join(tmpdir(), 'hd-release-renderer-'))
  await buildHostRenderer(ui)
})
test.afterAll(async () => { if (ui) await rm(ui, { recursive: true, force: true }) })

for (const scenario of ['refuse', 'allow', 'timeout', 'failure', 'stop', 'crash', 'restart'] as const) {
  test(`New Team runs the installed release Flow through ${scenario}`, async ({ page }, info) => {
    test.setTimeout(150_000)
    const home = info.outputPath('release')
    let desk = await releaseDesk(home, scenario)
    const listen = () => serve({ host: desk.host, logger: desk.logger, port: 0, uiRoot: ui })
    let server: Awaited<ReturnType<typeof listen>> | undefined
    const open = async () => {
      server = await listen()
      await page.goto(`${server.url}/?token=${server.token}`)
      await page.waitForFunction(() => (window as Window & { __hdStore?: { getSnapshot(): { status: string } } }).__hdStore?.getSnapshot().status === 'open')
    }
    const close = async () => {
      await page.goto('about:blank')
      try { await server?.close() } finally { await desk.dispose() }
      server = undefined
    }
    const jobs = () => desk.host.call('jobs/list', {})
    const wait = { timeout: 35_000 }
    try {
      await open()
      await page.getByRole('button', { name: 'More ways to start', exact: true }).click()
      await page.getByRole('menuitem', { name: /^New Team/ }).click()
      const dialog = page.getByRole('dialog', { name: 'New Team', exact: true })
      await dialog.getByRole('searchbox', { name: 'Search Flows' }).fill('Test release')
      const choice = dialog.getByRole('button', { name: 'Test release', exact: true })
      await expect(choice).toContainText('Plugin · Acme Release', wait)
      await choice.click()
      await dialog.getByRole('textbox', { name: 'What should they do?', exact: true }).fill('Report the receipt')
      await dialog.getByRole('button', { name: 'Start Team', exact: true }).click()
      await expect(dialog).toHaveCount(0, wait)
      await expect.poll(async () => (await jobs()).length, wait).toBeGreaterThan(0)
      const [archive] = await jobs()
      expect(archive).toMatchObject({ plugin: 'acme-release', kind: 'archive', startedBy: 'flow' })
      const run = archive!.flow!.run
      const execution = () => desk.host.call('flow/execution', { run })
      expect((await execution()).pluginSource?.plugin).toBe('acme-release')
      if (scenario === 'allow' || scenario === 'refuse' || scenario === 'stop') {
        await page.getByRole('tab', { name: /^Tasks/ }).click()
        if (scenario === 'stop') await page.getByRole('button', { name: 'Stop Archive build' }).click()
        else {
          await expect(page.getByText(/Upload build “42” for testing/).first()).toBeVisible(wait)
          expect((await jobs()).map(row => row.kind)).toEqual(['archive'])
          // A card takes no press of the pointer in its first moments (`useAnswerPress`).
          await page.waitForTimeout(700)
          await page.getByRole('button', { name: scenario === 'allow' ? 'Allow once' : 'Refuse', exact: true }).click()
        }
      } else if (scenario === 'restart') {
        await expect.poll(async () => (await jobs())[0]?.state, wait).toBe('running')
        await close()
        desk = await releaseDesk(home, scenario, true)
        await open()
      }
      if (scenario === 'allow') {
        await expect.poll(() => desk.orders.join('\n'), wait).toContain('testing-42')
        expect((await jobs()).filter(job => job.kind === 'upload' && job.state === 'succeeded')).toHaveLength(1)
      } else {
        await expect.poll(async () => (await execution()).state, wait).toMatch(/^(stopped|stalled)$/)
        await expect.poll(async () => (await jobs())[0]?.state, wait).toMatch(/^(succeeded|failed|interrupted|cancelled)$/)
        expect((await jobs()).map(job => job.id)).toEqual([archive!.id])
        expect(await desk.host.call('consent/pending/read', { run })).toEqual([])
        expect(desk.orders).toEqual([])
        if (scenario === 'timeout' || scenario === 'refuse') {
          expect((await execution()).steps).toContainEqual(expect.objectContaining({
            phase: 'terminal', output: expect.objectContaining({ outcome: scenario === 'timeout' ? 'expired' : 'no' }),
          }))
        }
        if (scenario === 'failure') expect((await jobs())[0]?.error).toContain('Fixture archive failed')
        if (scenario === 'restart') expect((await jobs())[0]?.state).toMatch(/^(cancelled|interrupted)$/)
        if (scenario === 'stop') expect((await jobs())[0]?.state).toBe('cancelled')
        if (scenario === 'crash') expect((await jobs())[0]?.state).toMatch(/^(failed|cancelled)$/)
      }
    } finally { await close() }
  })
}
