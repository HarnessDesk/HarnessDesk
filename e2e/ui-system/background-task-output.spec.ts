import { expect, test } from '@playwright/test'

for (const theme of ['light', 'dark'] as const) {
  test(`running background output uses the existing task card in ${theme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme })
    await page.goto('/preview.html?frames=transcript-background-tasks')
    const frame = page.locator('[data-frame-id="transcript-background-tasks"]')
    const task = frame.locator('[data-slot="task-card"][data-state="running"]')
    await expect(task.getByText('storefront', { exact: true })).toHaveAttribute('title', 'pnpm dev')
    await expect(task.getByRole('button', { name: 'http://localhost:5733/', exact: true })).toBeVisible()
    await expect(task.locator('[data-slot="code-block-body"]')).toContainText('Local: http://localhost:5733/')
    await expect(task.locator('[data-slot="code-block-body"]')).toContainText('reload src/main.ts')
    await expect(task.getByRole('button', { name: 'Stop storefront', exact: true })).toBeVisible()
    await expect(task).not.toContainText('Nothing printed yet.')
  })
}
