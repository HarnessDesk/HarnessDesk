import { expect, test } from '@playwright/test'
import { openFrame } from './frame-contract-helpers'

const frame = 'frame-wall=settings-runtimes&frame-runtime-management=1'
const longName = 'A custom agent with a deliberately long name that must stay identifiable at large text sizes'

for (const theme of ['light', 'dark'] as const) {
  test(`runtime management is keyboard reachable in ${theme}`, async ({ page }, testInfo) => {
    await openFrame(page, frame, theme)
    if (theme === 'dark') await page.evaluate(() => { document.documentElement.style.zoom = '1.5' })
    const addRuntime = () => page.getByRole('button', { name: 'Add a runtime', exact: true }).click()
    const setUp = async () => {
      await page.getByRole('button', { name: 'Set up…' }).click()
      const dialog = page.getByRole('dialog', { name: 'Add a custom runtime' })
      await expect(dialog.getByRole('textbox', { name: 'Name' })).toBeFocused()
      return dialog
    }
    await addRuntime()
    const detected = page.locator('[data-slot="row"]').filter({ hasText: 'Detected Agent' })
    await expect(detected).toBeVisible()
    await detected.getByRole('button', { name: 'Add', exact: true }).press('Enter')
    await expect(detected).toBeFocused()
    await expect(detected).toContainText('Added')
    let dialog = await setUp()
    await dialog.getByRole('textbox', { name: 'Name' }).fill(longName)
    const command = dialog.getByRole('textbox', { name: 'Command' })
    await command.fill('/opt/bin/missing-agent')
    await dialog.getByRole('textbox', { name: /Arguments/ }).press('Tab')
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Enter')
    await expect(command).toBeFocused()
    await expect(command).toHaveAttribute('aria-invalid', 'true')
    await expect(dialog.getByRole('alert')).toHaveText('No executable was found at “/opt/bin/missing-agent”.')
    await expect(dialog.getByRole('button', { name: 'Add runtime', exact: true })).toBeInViewport()
    await command.fill('/opt/bin/custom-agent')
    const body = dialog.locator('[data-slot="modal-dialog-body"]')
    const field = dialog.getByRole('textbox', { name: /Arguments/ })
    await expect.poll(async () => {
      const [bounds, args] = await Promise.all([body.boundingBox(), field.boundingBox()])
      return !!bounds && !!args && args.y + args.height <= bounds.y + bounds.height + 1
    }).toBe(true)
    await page.screenshot({ path: testInfo.outputPath('custom-form.png') })
    await dialog.getByRole('button', { name: 'Add runtime', exact: true }).press('Enter')
    const row = page.locator('[data-slot="agent-row"]').filter({ hasText: longName })
    await expect(row).toBeFocused()
    await expect(row).toBeInViewport()
    await expect(row.locator('[data-slot="runtime-name"]')).toHaveAttribute('title', longName)
    await page.screenshot({ path: testInfo.outputPath('runtime-list.png') })
    await addRuntime()
    dialog = await setUp()
    await dialog.getByRole('textbox', { name: 'Name' }).fill(longName)
    await dialog.getByRole('textbox', { name: 'Command' }).fill('/opt/bin/custom-agent')
    await dialog.getByRole('button', { name: 'Add runtime', exact: true }).press('Enter')
    await expect(dialog.getByText(/is already added/)).toBeVisible()
    await dialog.getByRole('button', { name: 'Show runtime' }).press('Enter')
    await expect(row).toBeFocused()
    await page.locator('[data-slot="agent-row"]').filter({ hasText: 'Detected Agent' }).click()
    const remove = page.getByRole('button', { name: 'Remove…' })
    await expect(remove).toBeInViewport()
    await remove.press('Enter')
    const confirm = page.getByRole('alertdialog', { name: 'Remove runtime?' })
    await expect(confirm).toContainText('Removing Detected Agent pauses its conversations and Team seats')
    await confirm.getByRole('button', { name: 'Remove runtime', exact: true }).press('Enter')
    await addRuntime()
    await expect(detected.getByRole('button', { name: 'Add', exact: true })).toBeVisible()
    await detected.getByRole('button', { name: 'Add', exact: true }).press('Enter')
    await expect(detected).toBeFocused()
    await expect(detected).toContainText('Added')
  })
}
