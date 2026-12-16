import { expect, test } from '@playwright/test'

test('draws a reply in both themes and opens its larger view', async ({ page }) => {
  const errors: string[] = []
  const renderRequests: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => {
    if (message.type() === 'error' || message.type() === 'warning') errors.push(message.text())
  })
  page.on('request', request => {
    if (/\/diagram-(?:frame|renderer)[.-]/.test(request.url())) renderRequests.push(request.url())
  })
  await page.goto('/design.html?view=message')
  await page.waitForLoadState('networkidle')
  expect(renderRequests).toEqual([])
  await page.goto('/design.html?view=code')

  const plate = page.getByTestId('markdown-diagram-sample')
  const image = plate.getByAltText('Diagram: Delivery path')
  await plate.scrollIntoViewIfNeeded()
  await expect(image).toBeVisible()
  await expect.poll(() => image.evaluate((node: HTMLImageElement) => node.naturalWidth)).toBeGreaterThan(0)
  const lightSource = await image.getAttribute('src')
  expect(lightSource).toMatch(/^data:image\/svg\+xml,/)

  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(image).not.toHaveAttribute('src', lightSource!)
  await expect.poll(() => image.evaluate((node: HTMLImageElement) => node.naturalWidth)).toBeGreaterThan(0)
  const rendered = renderRequests.length
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(image).toHaveAttribute('src', lightSource!)
  expect(renderRequests).toHaveLength(rendered)

  const diagram = plate.getByRole('radio', { name: 'Diagram' })
  const diagramHeight = (await plate.boundingBox())?.height
  await diagram.focus()
  await diagram.press('ArrowRight')
  await expect(plate.getByRole('radio', { name: 'Code' })).toBeChecked()
  await expect(plate.locator('pre code')).toContainText('flowchart LR')
  await expect(image).toHaveCount(0)
  expect((await plate.boundingBox())?.height).toBe(diagramHeight)
  await plate.getByRole('radio', { name: 'Code' }).press('ArrowLeft')
  await image.click()
  await expect(page.getByRole('dialog', { name: 'Diagram: Delivery path' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(plate.locator('svg:not(button svg)')).toHaveCount(0)
  const invalid = page.getByTestId('markdown-diagram-failure-sample')
  await invalid.scrollIntoViewIfNeeded()
  await expect(invalid.getByText('This diagram could not be drawn.')).toBeVisible()
  await expect(invalid.locator('pre code')).toContainText('A -->')
  await expect(invalid.locator('img')).toHaveCount(0)
  await expect(page.locator('iframe[data-diagram-renderer]')).toHaveCount(0)
  expect(errors).toEqual([])
})
