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

  test(`plugin job logs open on request in ${theme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme })
    await page.goto('/preview.html?isolate&plugin-jobs&frames=panel-job-card')
    const frame = page.locator('[data-frame-id="panel-job-card"]')
    const finished = frame.locator('[data-slot="task-row"][data-state="completed"]')
    const running = frame.locator('[data-slot="task-row"][data-state="running"]')
    await expect(finished).toContainText('Made home-6.9in.png, lesson-6.9in.png')
    await expect(finished.locator('[data-tool-row-reading]')).toHaveText('3m')
    await expect(finished.locator('[data-disclosure]')).toHaveAttribute('title', /Job · Done · 3m/)
    await expect(frame.locator('[data-slot="code-block"]')).toHaveCount(0)
    const log = finished.getByRole('button', { name: 'Log for Export the store screenshots', exact: true })
    await log.focus()
    await page.keyboard.press('Enter')
    await expect(finished.locator('[data-slot="code-block-body"]')).toHaveText('Rendered 6 screenshots.')
    await expect(running.locator('[data-slot="code-block"]')).toHaveCount(0)
    await log.click()
    await expect(finished.locator('[data-slot="code-block"]')).toHaveCount(0)
  })
}
