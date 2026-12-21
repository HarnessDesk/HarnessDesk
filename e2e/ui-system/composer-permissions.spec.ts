import { test, expect } from '@playwright/test'

for (const theme of ['light', 'dark'] as const) test(`one Permissions slot and separate collaboration — ${theme}`, async ({ page }) => {
  await page.emulateMedia({ colorScheme: theme })
  await page.setViewportSize({ width: 1600, height: 1200 })
  await page.goto('/preview.html?composer-slots')
  const fixture = page.locator('[data-composer-permissions]')
  await expect(fixture).toBeVisible()
  for (const name of ['Codex', 'Claude Code', 'Cursor']) {
    const composer = fixture.locator(`[data-permissions-agent="${name}"]`)
    // ResizeObserver folds the toolbar after its content has been measured.
    await expect(async () => {
      const bounds = await fixture.boundingBox()
      expect(bounds).not.toBeNull()
      for (const element of [composer, composer.locator('[data-composer-track="model"]'), composer.getByRole('button', { name: 'Send', exact: true })]) {
        const box = await element.boundingBox()
        expect(box).not.toBeNull()
        expect(box!.x).toBeGreaterThanOrEqual(bounds!.x)
        expect(box!.x + box!.width).toBeLessThanOrEqual(bounds!.x + bounds!.width)
      }
    }).toPass()
    await expect(composer.locator('[data-composer-track="permissions"]')).toHaveCount(1)
    await expect(composer.locator('[title="This runtime has no permission setting"]')).toHaveCount(0)
    await expect(composer.locator('[data-composer-track="mode"]')).toHaveCount(name === 'Cursor' ? 0 : 1)
    const model = composer.locator('[data-composer-track="model"] [data-slot="text"]')
    await expect(model.first()).toBeVisible()
    expect(await model.evaluateAll(nodes => nodes.every(node => node.scrollWidth <= node.clientWidth))).toBe(true)
  }
  // An agent with no permission control of its own gets the host's approvals choice.
  await expect(fixture.locator('[data-permissions-agent="Cursor"]').getByRole('button', { name: 'Permissions: Ask me' })).toBeVisible()
  const mixed = fixture.locator('[data-permissions-agent="Claude Code"]')
  await mixed.getByRole('button', { name: 'Permissions: Accept edits' }).click()
  await expect(page.getByRole('menuitemradio', { name: 'Plan', exact: true })).toHaveCount(0)
  // The menu lists names: each mode says what it allows on hover, which is also the row's
  // accessible description, and the widest one wears a Risky chip (2026-12-20). What Manual
  // leaves out — read-only commands run without asking — is the adapter's note under the list.
  await expect(page.getByRole('menu').getByText('Manual asks before edits and commands that change things.', { exact: false })).toHaveCount(1)
  await expect(page.getByRole('menu').locator('[data-menu-hint]')).toHaveCount(0)
  for (const line of ['Always ask before making changes', 'Edits files without asking; commands still ask.', 'Decides which actions need your approval.', 'Runs everything without asking.']) {
    await expect(page.getByRole('menu').locator(`[role="menuitemradio"][title="${line}"]`)).toHaveCount(1)
  }
  const bypass = page.getByRole('menuitemradio', { name: /^Bypass permissions/ })
  await expect(bypass).toHaveAccessibleDescription('Runs everything without asking.')
  await expect(page.getByRole('menu').locator('[data-menu-badge]')).toHaveText(['Risky'])
  await expect(bypass.locator('[data-menu-badge]')).toHaveText('Risky')
  await page.getByRole('menuitemradio', { name: /^Manual/ }).click()
  await expect(mixed.getByRole('button', { name: 'Permissions: Manual' })).toContainText('Manual')
  await mixed.getByRole('button', { name: 'Collaboration mode: Act' }).click()
  // The mode menu explains Act and Plan only; Manual's note stays with Permissions (blind test round 20).
  await expect(page.getByRole('menuitemradio', { name: 'Act', exact: true })).toHaveCount(1)
  await expect(page.getByRole('menu').getByText('Manual asks before edits', { exact: false })).toHaveCount(0)
  await page.getByRole('menuitemradio', { name: 'Plan', exact: true }).click()
  await expect(mixed.getByRole('button', { name: 'Collaboration mode: Plan' })).toContainText('Plan')
  await mixed.getByRole('button', { name: 'Permissions: Manual' }).click()
  await expect(page.getByText('plan — Unavailable', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('menuitemradio', { name: /^Manual/ })).toBeChecked()
  await page.keyboard.press('Escape')
  // An agent with sandbox levels, a profile, approvals and a reviewer: ten names, one short
  // note, and a Risky chip on the two widest levels — the whole menu inside the window.
  await fixture.locator('[data-permissions-agent="Codex"]').getByRole('button', { name: 'Permissions: Workspace write' }).click()
  const menu = page.getByRole('menu')
  await expect(menu.locator('[data-menu-note]').first()).toHaveText('For this chat and new chats with this agent.')
  await expect(menu.locator('[data-menu-hint]')).toHaveCount(0)
  await expect(menu.getByRole('menuitemradio')).toHaveCount(10)
  for (const name of ['Full access', 'Never ask']) {
    await expect(menu.getByRole('menuitemradio', { name: new RegExp(`^${name}`) }).locator('[data-menu-badge]')).toHaveText('Risky')
  }
  await expect(menu.getByRole('menuitemradio', { name: /^Ask on failure/ })).toHaveAccessibleDescription(
    'Runs each command in the sandbox first, and asks you only when one fails there and needs more access.')
  const box = await menu.boundingBox()
  expect(box).not.toBeNull()
  expect(box!.y).toBeGreaterThanOrEqual(0)
})
