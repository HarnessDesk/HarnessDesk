import { expect, test } from '@playwright/test'

for (const [width, theme] of [[1024, 'light'], [1440, 'dark']] as const) {
  test(`a refused model opens the conversation picker at ${width} in ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await page.emulateMedia({ colorScheme: theme })
    await page.goto(`/preview.html?turn-errors&model-refusal&theme=${theme}`)
    const alert = page.getByRole('alert').filter({ hasText: 'This model is not available to your account.' })
    const reason = alert.getByText('The available providers for this model require a data policy your account does not allow.')
    const details = alert.getByRole('button', { name: 'Provider details', exact: true })
    await expect(alert).toBeVisible()
    await expect(reason).toBeHidden()
    await expect(alert.getByRole('button', { name: 'Try again' })).toHaveCount(0)
    await details.click()
    await expect(reason).toBeVisible()
    await details.click()
    await expect(reason).toBeHidden()
    const choose = alert.getByRole('button', { name: 'Choose another model', exact: true })
    await choose.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('menuitemradio', { name: /Draft Free.*Refused/ })).toBeVisible()
    await page.getByRole('menuitemradio', { name: 'Draft Plus', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Draft Plus', exact: true })).toBeVisible()
  })
}
