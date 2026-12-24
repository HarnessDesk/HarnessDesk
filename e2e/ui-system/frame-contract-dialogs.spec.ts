import { expect, test } from '@playwright/test'
import { openFrame } from './frame-contract-helpers'


// Contract runs measure the preview; the final wall owns images and recordings.
test.use({ screenshot: 'off', trace: 'off', video: 'off' })


test('S18 every dialog preview uses the same title, inset, close, and footer anatomy', async ({ page }) => {
  const footers: number[] = []
  const inspect = async (kind: 'dialog' | 'alertdialog') => {
    const surface = page.getByRole(kind).last()
    await expect(surface).toBeVisible()

    const title = surface.locator('[data-slot="dialog-title"], [data-slot="alert-dialog-title"]').first()
    const titleStyle = await title.evaluate(node => ({
      fontSize: getComputedStyle(node).fontSize,
      fontWeight: getComputedStyle(node).fontWeight,
    }))
    expect(titleStyle).toEqual({ fontSize: '16px', fontWeight: '580' })

    const surfaceBox = (await surface.boundingBox())!
    await expect(surface.locator('[data-slot="dialog-head"] button:not([aria-label="Close"])')).toHaveCount(0)
    const close = surface.locator('button[aria-label="Close"]')
    await expect(close).toBeVisible()
    const closeBox = (await close.boundingBox())!
    // The cross stands on the 20px inset; its 28px target reaches past it.
    const glyph = (await close.locator('svg').boundingBox())!
    expect(closeBox.height).toBe(28)
    expect(Math.abs(surfaceBox.x + surfaceBox.width - glyph.x - glyph.width - 21)).toBeLessThanOrEqual(1)
    // …and it sits on the name's line, not in the middle of the head.
    const nameBox = (await title.boundingBox())!
    expect(Math.abs(nameBox.y - surfaceBox.y - 21)).toBeLessThanOrEqual(1)
    expect(Math.abs(closeBox.y + closeBox.height / 2 - nameBox.y - 12)).toBeLessThanOrEqual(1)
    await expect(surface.locator('[data-slot="dialog-head"] [data-slot="icon-tile"]')).toHaveCount(0)

    const body = surface.locator('[data-slot="modal-dialog-body"], [data-slot="confirm-body"]').first()
    const bodyPadding = await body.evaluate(node => {
      const style = getComputedStyle(node)
      return [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft]
    })
    // 16px under the name and 20px over the buttons, both shared with the part beside it.
    expect(bodyPadding).toEqual(['4px', '20px', '4px', '20px'])

    const footer = surface.locator('[data-slot="dialog-footer"]')
    await expect(footer).toHaveCount(1)
    const footerMetrics = await footer.evaluate(node => {
      const style = getComputedStyle(node)
      const button = node.querySelector('button')
      const contentHeight = Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingBottom) +
        (button?.getBoundingClientRect().height ?? 0) +
        Number.parseFloat(style.borderTopWidth)
      return {
        height: node.getBoundingClientRect().height,
        expected: Math.max(Number.parseFloat(style.minHeight), contentHeight),
      }
    })
    expect(Math.abs(footerMetrics.height - footerMetrics.expected)).toBeLessThanOrEqual(1)
    footers.push(footerMetrics.height)

    // One edge, whole all the way round, and one ground inside it.
    expect(await footer.evaluate(node => getComputedStyle(node).backgroundColor)).toBe('rgba(0, 0, 0, 0)')
    const edge = await surface.evaluate(node => {
      const style = getComputedStyle(node)
      return { width: style.borderWidth, radius: style.borderRadius }
    })
    expect(edge).toEqual({ width: '1px', radius: '16px' })
    const footerEdge = (await footer.boundingBox())!
    expect(footerEdge.x - surfaceBox.x).toBeCloseTo(1, 1)
    expect(surfaceBox.y + surfaceBox.height - footerEdge.y - footerEdge.height).toBeCloseTo(1, 1)

    const actions = footer.locator('[data-slot="dialog-footer-actions"]')
    if (await actions.count()) {
      const [footerBox, actionsBox] = await Promise.all([footer.boundingBox(), actions.boundingBox()])
      expect(Math.abs(actionsBox!.x + actionsBox!.width - footerBox!.x - footerBox!.width + 20)).toBeLessThanOrEqual(1)
      const buttons = await actions.locator('button').all()
      if (buttons.length > 1) {
        // The primary action ends the row either way. A footer in reading order also lists it last, so Tab
        // reaches the way out first; the default lists it first and lays the row out in reverse.
        const readingOrder = await actions.getAttribute('data-reading-order') !== null
        const [first, second] = await Promise.all(buttons.slice(0, 2).map(button => button.boundingBox()))
        const [proceed, keep] = readingOrder ? [second, first] : [first, second]
        expect(proceed!.x).toBeGreaterThan(keep!.x)
      }
    }
    return { surface, footer }
  }

  await page.goto('/preview.html?team-start=picker')
  let opened = await inspect('dialog')
  await expect(opened.footer.locator('[data-slot="dialog-footer-navigation"]')).toBeVisible()
  const teamSearch = opened.surface.locator('[data-slot="search"]')
  await expect(teamSearch.locator('svg')).toHaveCount(1)
  await expect(teamSearch.locator('input[type="search"]')).toHaveAttribute('placeholder', 'Search Flows…')
  await expect(opened.surface.getByLabel('What should they do?')).toBeVisible()
  await expect(opened.footer.getByRole('button', { name: 'Start Team', exact: true })).toBeDisabled()
  await opened.surface.getByRole('button', { name: 'Write and review', exact: true }).click()
  opened = await inspect('dialog')
  await expect(opened.surface).toHaveAttribute('aria-label', 'New Team')
  await expect(teamSearch).toBeHidden()
  await expect(opened.surface.getByRole('region', { name: 'Selected Flow' })).toBeVisible()
  await expect(opened.footer.locator('[data-slot="dialog-footer-actions"] button')).toHaveCount(2)
  await expect(opened.surface.getByRole('button', { name: 'Dry run', exact: true })).toBeHidden()
  await opened.surface.getByRole('button', { name: 'Completion and dry run', exact: true }).click()
  await expect(opened.surface.getByRole('button', { name: 'Dry run', exact: true })).toBeVisible()

  await page.goto('/preview.html')
  const gitSheet = page.getByLabel('git sheet')
  const dialogPreviews = [
    ['create branch', 'dialog'],
    ['ask agent', 'dialog'],
    ['worktree manager', 'dialog'],
    ['new worktree', 'dialog'],
    ['folder picker', 'dialog'],
    ['provenance', 'dialog'],
    ['delete session', 'alertdialog'],
    ['commit', 'dialog'],
    ['merge', 'dialog'],
    ['rename branch', 'dialog'],
    ['delete branch', 'dialog'],
    ['tag', 'dialog'],
    ['reset', 'dialog'],
    ['stash', 'dialog'],
    ['diff range', 'dialog'],
  ] as const
  for (const [name, kind] of dialogPreviews) {
    await gitSheet.selectOption(name)
    opened = await inspect(kind)
    await expect(opened.footer.locator('[data-slot="dialog-footer-actions"] button').first()).toBeVisible()
  }

  await openFrame(page, 'frame-wall=library', 'light')
  await page.getByRole('button', {name:'Add skill',exact:true}).click()
  await page.getByRole('menuitem', {name:'Copy from another runtime…',exact:true}).click()
  opened = await inspect('dialog')
  await expect(opened.surface.locator('[data-slot="search"] svg')).toHaveCount(1)
  await opened.surface.getByRole('button', {name:'Cancel',exact:true}).click()

  await openFrame(page, 'frame-wall=plugins', 'light')
  await page.locator('[data-page-destination="plugins"]:visible').getByRole('button', {name:'Add plugin',exact:true}).click()
  opened = await inspect('dialog')
  await opened.surface.getByRole('textbox', {}).fill('/work/sample-plugin')
  await opened.surface.getByRole('button', {name:'Continue',exact:true}).click()
  opened = await inspect('dialog')
  await expect(opened.surface.getByRole('button', {name:'Install and enable',exact:true})).toBeVisible()

  expect(new Set(footers).size).toBe(1)
})
