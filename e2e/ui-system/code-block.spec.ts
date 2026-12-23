import { expect, test, type Locator } from '@playwright/test'

for (const theme of ['light', 'dark'] as const) test(`a command keeps its text inside the line and copy target inside the plate in ${theme}`, async ({ page }) => {
  for (const width of [720, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto(`/preview.html?frame-wall=conversation&frame-status=tasks&theme=${theme}`)
    await page.getByRole('button', { name: 'Log for Review the checkout', exact: true }).click()
    const command = page.locator('[data-slot="code-block-command"]')
    await expect(command).toBeVisible()
    await expect(command.locator('code')).toHaveText('node review.mjs')
    const geometry = await command.evaluate(node => {
      const line = node.getBoundingClientRect()
      return [...node.children].map(part => {
        const rect = part.getBoundingClientRect()
        return { left: line.left - rect.left, right: rect.right - line.right, top: line.top - rect.top, bottom: rect.bottom - line.bottom }
      })
    })
    for (const part of geometry) for (const overflow of Object.values(part)) expect(overflow).toBeLessThanOrEqual(1)
    const plate = command.locator('..')
    const copy = plate.getByRole('button', { name: 'Copy the command for Review the checkout', exact: true })
    const box = (await copy.boundingBox())!
    const bounds = (await plate.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(bounds.x)
    expect(box.y).toBeGreaterThanOrEqual(bounds.y)
    expect(box.x + box.width).toBeLessThanOrEqual(bounds.x + bounds.width)
    expect(box.y + box.height).toBeLessThanOrEqual(bounds.y + bounds.height)
    expect(box.width).toBeGreaterThanOrEqual(24)
    expect(box.height).toBeGreaterThanOrEqual(24)
  }
})

const contrast = async (locator: Locator): Promise<number> =>
  locator.evaluate((node: Element) => {
    const context = document.createElement('canvas').getContext('2d')!
    const stack: Element[] = []
    for (let ancestor: Element | null = node; ancestor; ancestor = ancestor.parentElement) stack.unshift(ancestor)
    const paint = (color: string) => {
      context.fillStyle = color
      context.fillRect(0, 0, 1, 1)
    }
    const luminance = (rgb: Uint8ClampedArray) => {
      const channels = [...rgb].slice(0, 3).map((channel) => {
        const value = channel / 255
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
      })
      return channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722
    }
    for (const ancestor of stack) paint(getComputedStyle(ancestor).backgroundColor)
    const background = luminance(context.getImageData(0, 0, 1, 1).data)
    paint(getComputedStyle(node).color)
    const foreground = luminance(context.getImageData(0, 0, 1, 1).data)
    return (Math.max(background, foreground) + 0.05) / (Math.min(background, foreground) + 0.05)
  })

test('command output and fenced prose share one code plate', async ({ page }) => {
  await page.goto('/design.html?view=code')

  const block = page.getByTestId('code-block-sample').locator('[data-slot="code-block"]')
  const command = block.locator('[data-slot="code-block-command"] code')
  const output = block.locator('[data-slot="code-block-body"]')
  const fenced = page.getByTestId('markdown-code-sample').locator('pre')
  const fencedCode = fenced.locator('code')
  const fencedSample = page.getByTestId('markdown-code-sample')
  const fencedPlate = fencedSample.locator('[data-code-block]')
  const diff = page.getByTestId('diff-sample')

  await expect(block).toBeVisible()
  await expect(fenced).toBeVisible()
  // Grammar loading replaces the fenced plate; measure its rendered replacement.
  await expect(fencedSample.locator('pre.shiki')).toBeVisible()
  await expect(fencedSample.locator('[data-code-language]')).toHaveText('ts')
  await expect(fencedSample.getByRole('button', { name: 'Copy this code' })).toBeVisible()
  await expect(diff).not.toContainText('diff --git')
  await expect(diff).not.toContainText('index 0000000')

  const commandType = await command.evaluate((node) => {
    const style = getComputedStyle(node)
    return { size: style.fontSize, family: style.fontFamily }
  })
  const outputType = await output.evaluate((node) => {
    const style = getComputedStyle(node)
    return { size: style.fontSize, family: style.fontFamily }
  })
  expect(outputType).toEqual(commandType)

  const plate = await block.evaluate((node) => {
    const style = getComputedStyle(node)
    return { fill: style.backgroundColor, radius: style.borderRadius, size: style.fontSize }
  })
  const prose = await fencedPlate.evaluate((node) => {
    const style = getComputedStyle(node)
    return { fill: style.backgroundColor, radius: style.borderRadius }
  })
  expect(prose).toEqual({ fill: plate.fill, radius: plate.radius })
  await expect(fencedCode).toHaveCSS('font-size', plate.size)

  const currentCells = diff.locator('tr[data-current] td')
  await expect(currentCells).toHaveCount(3)
  const accented = await currentCells.evaluateAll((cells) =>
    cells.filter((cell) => getComputedStyle(cell).boxShadow !== 'none').length,
  )
  expect(accented).toBe(1)
})

test('an argument panel and a result share the command plate\'s edges: title-left, and the card\'s inner right edge, within 1px', async ({ page }) => {
  // The defect this guards: an opened step's body that is not a plate — an
  // argument panel, a text result — used to carry its own end padding, so it
  // sat short of the row's right edge while a plate right below it, in the
  // same column, reached it exactly.
  await page.goto('/design.html?view=code')

  const sample = page.getByTestId('step-edges-sample')
  const rows = sample.locator('[data-slot="card"][data-variant="plate"]')
  await rows.nth(0).getByRole('button').first().click()
  await rows.nth(1).getByRole('button').first().click()

  const title = rows.nth(0).locator('[class*="_rowTitle_"]')
  const argsPanel = rows.nth(0).locator('[data-slot="key-value"]')
  const result = rows.nth(0).locator('[data-slot="code-block"]')
  const commandPlate = rows.nth(1).locator('[data-slot="code-block"]')

  await expect(argsPanel).toBeVisible()
  await expect(result).toBeVisible()
  await expect(commandPlate).toBeVisible()

  const [titleBox, argsBox, resultBox, commandBox, row0Box, row1Box] = await Promise.all([
    title.boundingBox(),
    argsPanel.boundingBox(),
    result.boundingBox(),
    commandPlate.boundingBox(),
    rows.nth(0).boundingBox(),
    rows.nth(1).boundingBox(),
  ])
  if (!titleBox || !argsBox || !resultBox || !commandBox || !row0Box || !row1Box) {
    throw new Error('expected every box to be measurable')
  }

  // Left: every box starts under the title's own first letter, the command
  // plate included — the same alignment `inset="title"` already gave it.
  expect(Math.abs(argsBox.x - titleBox.x)).toBeLessThanOrEqual(1)
  expect(Math.abs(resultBox.x - titleBox.x)).toBeLessThanOrEqual(1)
  expect(Math.abs(commandBox.x - titleBox.x)).toBeLessThanOrEqual(1)

  // Right: in a bordered card every body keeps the card's inner edge, the
  // same 12px for a plate and for what is not one, so all three end together.
  const inner = (box: { x: number; width: number }) => box.x + box.width - 12
  expect(Math.abs(argsBox.x + argsBox.width - inner(row0Box))).toBeLessThanOrEqual(1)
  expect(Math.abs(resultBox.x + resultBox.width - inner(row0Box))).toBeLessThanOrEqual(1)
  expect(Math.abs(commandBox.x + commandBox.width - inner(row1Box))).toBeLessThanOrEqual(1)
})

for (const theme of ['light', 'dark'] as const) {
  test(`an inline diff is one plate with neutral code and AA metadata in ${theme}`, async ({ page }) => {
    await page.goto('/design.html?view=code')
    // The catalogue starts light and has its own switch for dark.
    if (theme === 'dark') {
      // The theme switch is a Segmented control now, like the other knobs — its options are radios.
      await page.getByRole('radio', { name: 'dark', exact: true }).click()
      await expect(page.locator('body')).toHaveAttribute('data-hd-dark-theme', '')
    }

    const sample = page.getByTestId('inline-diff-sample')
    const body = sample.locator('[data-slot="list-row-detail"]')
    const plate = sample.locator('[class*="_diff_"]')
    const added = sample.locator('tr[class*="_add_"]')
    const removed = sample.locator('tr[class*="_remove_"]')

    await expect(plate).toBeVisible()
    const frames = await Promise.all([body, plate].map((part) => part.evaluate((node) => {
      const style = getComputedStyle(node)
      return { background: style.backgroundColor, shadow: style.boxShadow }
    })))
    expect(frames[0]).toEqual({ background: 'rgba(0, 0, 0, 0)', shadow: 'none' })
    expect(frames[1]?.shadow).not.toBe('none')

    const plateInk = await plate.evaluate((node) => getComputedStyle(node).color)
    await expect(added.locator('[class*="_code_"]')).toHaveCSS('color', plateInk)
    await expect(removed.locator('[class*="_code_"]')).toHaveCSS('color', plateInk)

    for (const row of [added, removed]) {
      const gutter = row.locator('[class*="_gutter_"]')
      const marker = row.locator('[class*="_marker_"]')
      expect(await contrast(gutter)).toBeGreaterThanOrEqual(4.5)
      expect(await contrast(marker)).toBeGreaterThanOrEqual(4.5)
    }
  })
}
