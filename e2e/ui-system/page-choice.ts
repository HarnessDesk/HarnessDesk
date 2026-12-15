import { expect, type Locator, type Page } from '@playwright/test'

/** A page choice (the Dashboard's range, measure and grouping), which is a button opening an in-page menu. */
export const pageChoice = (scope: Page | Locator, label: string): Locator => scope.getByTitle(label, { exact: true })

/** Every row a page choice offers, read with its menu open. */
const rows = (scope: Page | Locator): Locator => ('page' in scope ? scope.page() : scope).getByRole('menuitemradio')

export const choosePage = async (scope: Page | Locator, label: string, item: string): Promise<void> => {
  await pageChoice(scope, label).click()
  const row = rows(scope).filter({ has: ('page' in scope ? scope.page() : scope).getByText(item, { exact: true }) })
  await expect(row).toHaveCount(1)
  await row.click()
  await expect(pageChoice(scope, label)).toContainText(item)
}

export const pageChoiceItems = async (scope: Page | Locator, label: string): Promise<string[]> => {
  await pageChoice(scope, label).click()
  await expect(rows(scope).first()).toBeVisible()
  return (await rows(scope).allInnerTexts()).map(text => text.trim())
}
