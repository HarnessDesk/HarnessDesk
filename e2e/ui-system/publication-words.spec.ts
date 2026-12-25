import { expect, test } from '@playwright/test'
import { findingRow } from './team-frame-actions'

for (const theme of ['light', 'dark'] as const) {
  test(`publication words and the read-only recovery action in ${theme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme })
    await page.goto(`/preview.html?review-publication&publication-scene=kept&theme=${theme}`)
    const run = page.locator('#review-publication-kept')
    // This standalone recorded Run retains its Timeline/Flow radio choices;
    // Full record belongs to the unified Team work surface.
    const view = run.locator('[data-slot="workbench-main"]').getByRole('button', { name: 'Timeline', exact: true })
    await expect(view).toHaveCount(1)
    await view.click()
    const timeline = page.getByRole('menuitemradio', { name: 'Timeline', exact: true })
    await expect(timeline).toHaveCount(1)
    await expect(timeline).toBeVisible()
    await expect(timeline).toHaveAttribute('aria-checked', 'true')
    await timeline.click()
    await expect(run.getByRole('list', { name: 'Run timeline', exact: true })).toBeVisible()
    await expect(run.locator('[data-row="card-3-3"]')).toContainText('Judge')
    await expect(run.locator('[data-row="card-3-3"]')).toContainText('This desk only')
    await expect(page.locator('#review-publication-overview')).toContainText('This desk only')

    await page.goto(`/preview.html?findings=rail&theme=${theme}`)
    const finding = findingRow(page, 'finding-not-kept-1')
    // One state a row, and this one says the most.
    await expect(finding.locator('[data-slot="state-mark"]')).toHaveText('Not published')
    await finding.click()
    await expect(page.getByRole('dialog')).toContainText('Not published')

    await page.goto(`/preview.html?team-start=comparison&unheld-read&theme=${theme}`)
    const dialog = page.getByRole('dialog', { name: 'New Team', exact: true })
    const details = dialog.getByRole('button', { name: 'Details', exact: true })
    await expect(details).toHaveAttribute('aria-expanded', 'false')
    await details.click()
    await expect(details).toHaveAttribute('aria-expanded', 'true')
    const configure = page.getByRole('button', { name: 'Configure Judge', exact: true })
    await expect(configure).toHaveText('You')
    await configure.click()
    const judge = page.getByRole('button', { name: 'Runtime for Judge', exact: true })
    await expect(judge).toHaveText('You')
    await judge.click()
    const refused = page.getByRole('menuitemradio', { name: /^Runtime 3/ })
    await expect(refused).toHaveAttribute('aria-disabled', 'true')
    await expect(refused).toContainText('read-only')
    await page.getByRole('menuitemradio', { name: 'Runtime 1', exact: true }).click()
    await expect(configure).toContainText('Runtime 1')
    // Enabling Judge moves its control into Who does what and closes the old
    // popover. Escape here would dismiss the New Team form itself.
    await expect(judge).toHaveCount(0)
    await expect(dialog).toBeVisible()
    const judgeRow = dialog.locator('[aria-label="Who does what"] [data-slot="row"]').filter({ has: configure })
    await expect(judgeRow).toHaveCount(1)
    await expect(judgeRow.locator('[data-slot="row-desc"]')).toHaveCount(0)
    await configure.click()
    await judge.click()
    await expect(refused).toHaveAttribute('aria-disabled', 'true')
    await expect(refused).toContainText('read-only')
  })
}
