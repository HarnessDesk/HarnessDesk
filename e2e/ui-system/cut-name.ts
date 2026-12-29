import { expect, type Locator } from '@playwright/test'

/**
 * A name wider than its row, cut by `NameTruncate`: the text is the whole name,
 * and what is drawn over it begins as the name does and shows its ellipsis.
 */
export const expectCutName = async (row: Locator): Promise<void> => {
  const name = row.locator('[data-slot="name-truncate"]')
  await expect(name).toHaveAttribute('data-cut', /…/)
  const read = await name.evaluate(node => ({
    wide: node.scrollWidth > node.clientWidth,
    name: node.textContent ?? '',
    cut: node.getAttribute('data-cut')!,
    drawn: getComputedStyle(node, '::after').content,
  }))
  expect(read.wide).toBe(true)
  expect(read.drawn).toBe(JSON.stringify(read.cut))
  expect(read.name.startsWith(read.cut.split('…')[0]!.trimEnd()), `${read.cut} begins ${read.name}`).toBe(true)
}
