import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { runtimeId } from '../../packages/protocol/dist/src/index.js'
import { Host, Logger, StateStore, serve } from '../../packages/server/dist/src/index.js'
import { FakeRuntime } from '../../packages/server/dist/test/fixtures/fake-runtime.js'
import { openBox } from './composer-box'
import { bounded, buildHostRenderer } from './host-renderer'

test('an idle chat switches agents and its original entry reopens the same timeline', async ({ page }, info) => {
  test.setTimeout(120_000)
  const home = await mkdtemp(join(tmpdir(), 'hd-chat-switch-'))
  const cwd = join(home, 'project')
  await mkdir(cwd, { recursive: true })
  const ui = info.outputPath('renderer')
  await buildHostRenderer(ui)
  const logger = new Logger('switch-fixture', { level: 'error', console: false })
  const host = new Host({ state: new StateStore(join(home, 'state.json')), logger })
  const first = new FakeRuntime()
  const second = new FakeRuntime({ id: runtimeId('second') })
  for (const [runtime, name] of [[first, 'First agent'], [second, 'Next agent']] as const) {
    runtime.info = { ...runtime.info, name, presentation: { ...runtime.info.presentation, name } }
    host.register(runtime)
  }
  await host.start()
  await second.start()
  const server = await serve({ host, logger, port: 0, uiRoot: ui })
  try {
    await host.call('workspace/open', { path: cwd })
    const source = await host.call('session/create', { runtime: first.info.id, options: { cwd } })
    const ref = { runtime: first.info.id, sessionId: source.id }
    await host.call('turn/send', { ...ref, input: [{ type: 'text', text: 'Which package owns the renderer?' }] })
    first.sessions.get(source.id)!.finish()
    await page.goto(`${server.url}/?token=${server.token}`)
    const openOriginal = async () => {
      await page.waitForFunction(() => window.__hdReady !== undefined)
      await page.evaluate(async ({ runtime, sessionId }) => {
        await window.__hdReady
        await window.__hdStore.openSession(sessionId, { runtime })
      }, ref)
    }
    await openOriginal()
    const priorReply = page.getByRole('paragraph').filter({ hasText: /^echo: Which package owns the renderer\?$/ })
    await expect(priorReply).toBeVisible()
    await openBox(page)
    await page.getByTitle('This conversation is with First agent', { exact: true }).click()
    const switchAgent = page.getByRole('menuitem', { name: /^Switch this chat to/ })
    await expect(switchAgent).toBeVisible()
    await switchAgent.click()
    const destination = page.getByRole('menuitem', { name: 'Next agent', exact: true })
    await expect(destination).toBeEnabled()
    await destination.click()
    const marker = page.getByText('Switched from First agent to Next agent', { exact: true })
    await expect(marker).toBeVisible()
    await expect(priorReply).toBeVisible()
    await expect(page.getByText(/With your next message · 1 recent turn · [\d,]+ characters/)).toBeVisible()
    await page.getByRole('button', { name: 'View context for Next agent', exact: true }).click()
    const preview = page.getByRole('dialog', { name: 'Handoff context for Next agent' })
    await expect(preview).toContainText('The request:')
    await expect(preview).toContainText('Which package owns the renderer?')
    await preview.getByRole('button', { name: 'Close' }).click()
    expect(second.sessions.size).toBe(1)
    expect([...second.sessions.values()][0]?.busy).toBe(false)
    await page.reload()
    await openOriginal()
    await expect(marker).toBeVisible()
    await openBox(page)
    await expect(page.getByTitle('This conversation is with Next agent', { exact: true })).toBeVisible()
    await expect(priorReply).toBeVisible()
    const active = await host.call('session/conversation', ref)
    expect(active?.segments).toHaveLength(2)
    const rows = page.locator('[data-session-key]')
    await expect(rows).toHaveCount(1)
    await page.getByRole('textbox', { name: /Type a reply/ }).fill('Continue in this folder.')
    await page.locator('[data-slot="conversation-shell"]').first().screenshot({ path: info.outputPath('conversation-switch.png') })
    await page.getByRole('button', { name: 'Send', exact: true }).click()
    await expect.poll(() => [...second.sessions.values()][0]?.busy).toBe(true)
    await expect(page.getByText('Continue in this folder.', { exact: true }).first()).toBeVisible()
    const sent = page.getByText(/Sent with your message · 1 recent turn/)
    await expect(sent).toBeVisible()
    for (const session of second.sessions.values()) session.finish()
    await page.reload()
    await openOriginal()
    await expect(sent).toBeVisible()
  } finally {
    await page.evaluate(() => window.__hdStore?.transport.close()).catch(() => {})
    try {
      await bounded('browser context close', () => page.context().close())
    } finally {
      try { await bounded('loopback server close', () => server.close()) }
      finally { await bounded('desk shutdown', () => host.dispose()) }
    }
    await rm(home, { recursive: true, force: true })
  }
})
