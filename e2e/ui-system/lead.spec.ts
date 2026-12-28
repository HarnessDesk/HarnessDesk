import { expect, test } from '@playwright/test'
import { LEAD_LIMITS } from '../../packages/protocol/dist/src/index.js'
import { buildHostRenderer } from './host-renderer'
import { openLead, openLeadHost, sendLeadGoal } from './lead-host'

test.use({ screenshot: 'off', trace: 'off', video: 'off' })

let renderer: string
test.beforeAll(async ({}, info) => { test.setTimeout(120_000); renderer = info.outputPath('renderer'); await buildHostRenderer(renderer) })

for (const theme of ['light', 'dark'] as const) {
  test(`Lead plan approval reaches a two-run reviewed result and human acceptance in ${theme}`, async ({ browser }) => {
    test.setTimeout(300_000)
    const desk = await openLeadHost(browser, renderer, { holdWorkers: true })
    const { page, rig } = desk
    try {
      await openLead(page, theme)
      await sendLeadGoal(page)
      const plan = page.locator('[data-lead-decision-type="plan"]')
      await expect(plan.getByRole('button', { name: 'Approve', exact: true })).toBeVisible({ timeout: 30_000 })
      await expect(page.locator('[data-slot="lead-plan-flow"]')).toContainText('Approve to start')
      expect((await rig.host.call('goal/list', {})).length).toBe(0)
      // A card takes no press of the pointer in its first moments (`useAnswerPress`).
      await page.waitForTimeout(700)
      await plan.getByRole('button', { name: 'Approve', exact: true }).click()
      await rig.waitFor(() => rig.journal.state.phase === 'running', 'approved work starts')
      await rig.releaseWorkers()
      const result = page.locator('[data-lead-decision-type="result"]')
      await expect(result.getByRole('button', { name: 'Accept', exact: true })).toBeVisible({ timeout: 240_000 })
      await result.getByRole('button', { name: 'Publication options' }).click()
      await expect(result.getByRole('button', { name: 'Accept and open PR', exact: true })).toBeVisible()
      expect(rig.journal.state.runs.length).toBe(2)
      await rig.waitFor(() => rig.journal.state.runs.every(owned => {
        const round = rig.host.flowsPlane.leadRuns().find(run => run.id === owned.runId)?.rounds.at(-1)
        return round?.role === 'accept' && round.state === 'running'
      }) && !!rig.pending('result'), 'both real person gates and their stable reviewed result')
      // Capture the actual decision response: a refused click must fail here,
      // rather than spending the rig's acceptance wait on an unchanged phase.
      await page.evaluate(() => {
        const store = (window as any).__hdStore, request = store.transport.request.bind(store.transport)
        ;(window as any).__leadDecisionOutcome = null
        ;(window as any).__leadDecisionStarted = false
        store.transport.request = async (method: string, params: unknown) => {
          if (method !== 'lead/card/decide') return request(method, params)
          ;(window as any).__leadDecisionStarted = true
          try { const result = await request(method, params); (window as any).__leadDecisionOutcome = { accepted: result.thread?.state === 'accepted' }; return result }
          catch (error) { (window as any).__leadDecisionOutcome = { error: (error as any).wireCode ?? (error as any).code ?? 'untyped' }; throw error }
          finally { store.transport.request = request }
        }
      })
      await expect(result.getByRole('button', { name: 'Accept', exact: true })).toBeEnabled()
      await page.waitForTimeout(700) // the card’s first moments take no press
      await result.getByRole('button', { name: 'Accept', exact: true }).click()
      await page.waitForFunction(() => (window as any).__leadDecisionStarted, null, { timeout: 10_000 })
      // Acceptance revalidates and saves both real person gates; allow the
      // local host's complete decision, rather than only its former preflight.
      await page.waitForFunction(() => (window as any).__leadDecisionOutcome !== null, null, { timeout: 60_000 })
      expect(await page.evaluate(() => (window as any).__leadDecisionOutcome)).toEqual({ accepted: true })
      await rig.waitFor(() => rig.journal.state.phase === 'accepted', 'human result acceptance')
      await expect(result).toHaveCount(0)
      await expect(page.locator('[data-lead-card-type="result"] [data-lead-state]')).toHaveText('Accepted')
    } finally { await desk.close() }
  })

  test(`Lead refuses a delayed stale plan click through the real window method in ${theme}`, async ({ browser }) => {
    test.setTimeout(180_000)
    const desk = await openLeadHost(browser, renderer, { holdWorkers: true })
    const other = await browser.newPage()
    const { page, rig } = desk
    try {
      await openLead(page, theme); await sendLeadGoal(page)
      const approve = page.locator('[data-lead-decision-type="plan"]').getByRole('button', { name: 'Approve', exact: true })
      await expect(approve).toBeVisible({ timeout: 30_000 })
      // Hold only this outgoing click. The original shipping transport still
      // delivers it, after the second real window commits the same decision.
      await page.evaluate(() => {
        const store = (window as any).__hdStore, original = store.transport.request.bind(store.transport)
        let release!: () => void
        const held = new Promise<void>(done => { release = done })
        ;(window as any).__leadReleaseDecision = release
        store.transport.request = async (method: string, params: unknown) => {
          if (method === 'lead/card/decide') { store.transport.request = original; await held }
          return original(method, params)
        }
      })
      await page.waitForTimeout(700) // the card’s first moments take no press
      await approve.click()
      await desk.visit(other); await openLead(other, theme)
      await other.waitForTimeout(700) // the card’s first moments take no press
      await other.locator('[data-lead-decision-type="plan"]').getByRole('button', { name: 'Approve', exact: true }).click()
      await rig.waitFor(() => rig.journal.state.runs.length > 0, 'other window approves and starts work')
      await page.evaluate(() => (window as any).__leadReleaseDecision())
      await expect(page.getByRole('alert')).toContainText(/already has a decision|changed.*latest/i)
      expect(rig.journal.state.runs.length).toBeLessThanOrEqual(rig.journal.state.contract!.steps.length)
      expect(new Set(rig.journal.state.runs.map(run => run.correlationId)).size).toBe(rig.journal.state.runs.length)
    } finally { await other.close(); await desk.close() }
  })

  test(`Lead Resume continues an interrupted provider request in ${theme}`, async ({ browser }) => {
    test.setTimeout(180_000)
    const desk = await openLeadHost(browser, renderer, { scenario: 'interrupted' })
    const { page, rig } = desk
    try {
      await openLead(page, theme); await sendLeadGoal(page)
      await rig.waitFor(() => rig.provider.requests.length === 1, 'first provider request')
      await rig.interrupt()
      const resume = page.getByRole('button', { name: 'Resume', exact: true })
      await expect(resume).toBeVisible({ timeout: 30_000 })
      await expect(page.locator('[data-slot="conversation-dock"]')).toContainText('interrupted')
      await resume.click()
      await expect(page.locator('[data-lead-decision-type="plan"]').getByRole('button', { name: 'Approve', exact: true })).toBeVisible({ timeout: 30_000 })
      expect(rig.provider.requests.length).toBeGreaterThan(1)
      expect(rig.journal.state.runs).toHaveLength(0)
    } finally { await desk.close() }
  })

  test(`Lead settings apply tightening immediately and require approval for widening in ${theme}`, async ({ browser }) => {
    test.setTimeout(120_000)
    const desk = await openLeadHost(browser, renderer)
    const { page, rig } = desk
    try {
      await openLead(page, theme)
      const lead = page.locator('[data-page-destination="lead"]')
      await page.getByRole('button', { name: 'Lead settings', exact: true }).click()
      const settings = page.locator('[data-page-destination="settings"]')
      const checks = settings.getByLabel('Fix red checks on its pull requests', { exact: true })
      const reviews = settings.getByLabel('Answer review comments on its pull requests', { exact: true })
      const limits = settings.getByRole('button', { name: 'Limits and permissions', exact: true })
      await expect(checks).toHaveValue('act'); await expect(reviews).toHaveValue('act')
      await checks.selectOption('off')
      await expect.poll(() => rig.journal.state.follow.checks).toBe(false)
      expect(rig.journal.state.follow.reviews).toBe(true)
      await page.reload()
      await page.waitForFunction(() => (window as any).__hdReady !== undefined)
      await page.evaluate(() => (window as any).__hdReady)
      await expect(checks).toHaveValue('off'); await expect(reviews).toHaveValue('act')
      await limits.click()
      await settings.getByLabel('Permission mode', { exact: true }).selectOption('plan')
      await settings.getByRole('button', { name: 'Save permissions', exact: true }).click()
      await expect.poll(() => rig.journal.state.policy?.mode).toBe('plan')
      await settings.getByLabel('Permission mode', { exact: true }).selectOption('manage')
      await expect(settings).toContainText('Asks for your approval in the conversation.')
      await settings.getByRole('button', { name: 'Save permissions', exact: true }).click()
      await expect.poll(() => rig.journal.state.cards.some(card => card.type === 'permission-change')).toBe(true)
      expect(rig.journal.state.policy?.mode).toBe('plan')
      await settings.getByRole('button', { name: 'Open', exact: true }).click()
      const permission = page.locator('[data-lead-decision-type="permission-change"]')
      await expect(permission).toContainText('Manage')
      await page.waitForTimeout(700) // the card’s first moments take no press
      await permission.getByRole('button', { name: 'Approve', exact: true }).click()
      await expect.poll(() => rig.journal.state.policy?.mode).toBe('manage')
      await page.getByRole('button', { name: 'Lead settings', exact: true }).click()
      if (await limits.isVisible()) await limits.click()
      // Rounds: tightening applies at once, widening asks on a card.
      const rounds = settings.getByLabel('Round allowance', { exact: true })
      const before = Number(await rounds.inputValue())
      await rounds.fill(String(before - 2))
      await settings.getByRole('button', { name: 'Save allowances', exact: true }).click()
      await expect.poll(() => rig.journal.state.budget?.caps.rounds).toBe(before - 2)
      expect(rig.journal.state.cards.some(card => card.type === 'budget-change')).toBe(false)
      await rounds.fill(String(before))
      await expect(settings).toContainText('Asks for your approval in the conversation.')
      await settings.getByRole('button', { name: 'Save allowances', exact: true }).click()
      await expect.poll(() => rig.journal.state.cards.some(card => card.type === 'budget-change')).toBe(true)
      await settings.getByRole('button', { name: 'Open', exact: true }).click()
      expect(rig.journal.state.budget?.caps.rounds).toBe(before - 2)
      await page.waitForTimeout(700) // the card’s first moments take no press
      await page.locator('[data-lead-decision-type="budget-change"]').getByRole('button', { name: 'Approve', exact: true }).click()
      await expect.poll(() => rig.journal.state.budget?.caps.rounds).toBe(before)
      // The spending limit is the person's own setting: on with an amount, then Off, each applies at once with no card.
      const cards = rig.journal.state.cards.filter(card => card.type === 'budget-change').length
      await page.getByRole('button', { name: 'Lead settings', exact: true }).click()
      if (await limits.isVisible()) await limits.click()
      const limit = settings.getByRole('switch', { name: 'Spending limit', exact: true })
      // This rig's journal predates a recorded setting, so the switch reads the limit off the goal's own cap.
      await expect(limit).toBeChecked({ checked: rig.journal.state.budget!.caps.usdMicros < LEAD_LIMITS.maxUsdMicros })
      if (!await limit.isChecked()) await limit.click()
      await settings.getByLabel('Spending limit amount', { exact: true }).fill('1')
      await settings.getByRole('button', { name: 'Save allowances', exact: true }).click()
      await expect.poll(() => rig.journal.state.budget?.caps.usdMicros).toBe(1_000_000)
      expect(rig.journal.state.spendLimit).toEqual({ usdMicros: 1_000_000 })
      await expect(limit).toBeChecked()
      await limit.click()
      await expect(settings.getByLabel('Spending limit amount', { exact: true })).toHaveCount(0)
      await settings.getByRole('button', { name: 'Save allowances', exact: true }).click()
      await expect.poll(() => rig.journal.state.budget?.caps.usdMicros).toBe(LEAD_LIMITS.maxUsdMicros)
      expect(rig.journal.state.spendLimit).toEqual({ usdMicros: null })
      expect(rig.journal.state.cards.filter(card => card.type === 'budget-change')).toHaveLength(cards)
      expect(rig.journal.state.budget?.caps.rounds).toBe(before)
      expect(rig.provider.requests).toHaveLength(0)
    } finally { await desk.close() }
  })
}
