import { expect, test } from '@playwright/test'
import { openBox, openThisBox } from './composer-box'
import { WALL_THEMES } from './frame-wall-destinations'
import { selectFrameTab } from './frame-actions'
import { openFrame } from './frame-contract-helpers'
import { useFrameContractEvidence } from './frame-contract-split-setup'

useFrameContractEvidence()

for (const theme of WALL_THEMES) {
test(`B6 one visible tile keeps its own draft and the room Holding chip in ${theme}`, async ({ page }) => {
    await openFrame(page, 'frame-wall=team', theme)
    await selectFrameTab(page, 'room')
    await openBox(page)
    await page.getByRole('button', { name: 'Send to', exact: true }).click()
    await page.getByRole('switch', { name: 'Board-only', exact: true }).click()
    const roomChip = page.locator('[data-slot="room-body"] [data-slot="composer-chip"]').filter({ hasText: 'Board-only' })
    const title = await roomChip.getAttribute('title')
    await page.getByRole('button', { name: /^(Together|Split)$/ }).click()
    await page.getByRole('menuitemradio', { name: 'Split', exact: true }).click()
    await page.locator('[data-slot="side-by-side-tile"]:visible').first().getByRole('button', { name: / actions$/ }).click()
    await page.getByRole('menuitem', { name: /^Expand / }).click()
    await expect(page.locator('[data-slot="side-by-side-tile"]:visible')).toHaveCount(1)
    await expect(page.locator('[data-shared-composer]:visible')).toHaveCount(0)
    const own = page.locator('[data-slot="side-by-side-tile"]:visible [data-slot="composer"]')
    const chip = own.locator('[data-slot="composer-chip"]').filter({ hasText: 'Board-only' })
    // Said on the tile's resting line, and by the chip once somebody writes.
    await expect(own.locator('[data-slot="composer-facts"]').getByText('Board-only', { exact: true })).toBeVisible()
    await openThisBox(own)
    await expect(chip).toBeVisible()
    await expect(chip).toHaveAttribute('title', title!)
    await own.locator('textarea').fill('Keep this member draft')
    await expect(own.locator('textarea')).toBeEnabled()
    await expect(own.getByRole('button', { name: 'Send to', exact: true })).toHaveCount(0)
    await page.getByRole('button', { name: /^(Together|Split)$/ }).click()
    await page.getByRole('menuitemradio', { name: 'Together', exact: true }).click()
    await openBox(page)
    await page.getByRole('button', { name: 'Send to', exact: true }).click()
    await expect(page.getByRole('switch', { name: 'Board-only', exact: true })).toHaveAttribute('aria-checked', 'true')
    await page.getByRole('switch', { name: 'Board-only', exact: true }).click()
    await page.getByRole('button', { name: /^(Together|Split)$/ }).click()
    await page.getByRole('menuitemradio', { name: 'Split', exact: true }).click()
    await expect(own.locator('textarea')).toHaveValue('Keep this member draft')
    await expect(chip).toHaveCount(0)
  })
}

