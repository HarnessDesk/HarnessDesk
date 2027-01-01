import { measureDestination, expectPageJourney, expectDestinationTab } from './frame-page-contract'
import { expect, test } from '@playwright/test'
import { FRAME } from '../../packages/ui/src/design/frame'
import { selectFrameTab } from './frame-actions'
import { openFrame } from './frame-contract-helpers'


// Contract runs measure the preview; the final wall owns images and recordings.
test.use({ screenshot: 'off', trace: 'off', video: 'off' })


test('E9 Changes review content uses the shared page gutter inside its canvas', async ({ page }) => {
  await openFrame(page, 'frame-wall=changes-review', 'light')
  const canvas = page.locator('[data-page-destination="changes-review"]:visible [data-slot="page"][data-width="canvas"]')
  const canvasBox = (await canvas.boundingBox())!
  const firstBlock = (await canvas.locator('[data-page-measure="wide"] > *').first().boundingBox())!
  expect(Math.round(firstBlock.x - canvasBox.x)).toBe(FRAME.page.gutter)
})

test('E9 Changes review has its view choice in the bar and its filter in the page', async ({ page }) => {
  await openFrame(page, 'frame-wall=changes-review', 'light')
  const measured = page.locator('[data-page-destination="changes-review"]:visible [data-page-measure="wide"]')
  const bar = page.locator('[data-slot="top-bar"]:visible')
  await expect(bar.getByRole('heading', { name: 'Changes', exact: true, level: 1 })).toBeVisible()
  await expect(bar.getByTitle('Changes views', { exact: true })).toBeVisible()
  await expect(bar.getByRole('button', { name: 'Back to the conversation', exact: true })).toBeVisible()
  await expect(measured.getByRole('searchbox', { name: 'Filter files', exact: true })).toHaveCount(1)
  await expect(bar.getByRole('tab')).toHaveCount(0)
})

test('E9 review is opened as a page with a clear label', async ({ page }) => {
  await openFrame(page, 'frame-wall=navigation&frame-review=1', 'light')
  await page.locator('[data-work-tool="changes"]:visible').click()
  const opener = page.getByRole('button', { name: 'Open review', exact: true })
  await expect(opener).toBeVisible()
  await opener.click()
  await expect(page.locator('[data-page-destination="changes-review"]:visible')).toHaveCount(1)
  await expect(page.locator('[data-slot="app-window"]')).toHaveCount(0)
})

test('R10 nav4 Changes review uses page top gutter and Escape returns to work', async ({ page }) => {
  await openFrame(page, 'frame-wall=navigation&frame-review=1', 'light')
  await page.locator('[data-work-tool="changes"]:visible').click()
  await page.getByRole('button', { name: 'Open review', exact: true }).click()
  const review = page.locator('[data-page-destination="changes-review"]:visible')
  await expect(review).toHaveCount(1)
  const topBar = (await page.locator('[data-slot="top-bar"]:visible').locator('..').boundingBox())!
  const firstBlock = (await review.locator('[data-page-measure="wide"] > *').first().boundingBox())!
  const topOffset = firstBlock.y - (topBar.y + topBar.height)
  expect(Math.round(topOffset)).toBe(FRAME.page.gutter - FRAME.page.canvasGutter)
  await page.keyboard.press('Escape')
  await expect(review).toHaveCount(0)
  await expect(page.locator('[data-slot="retained-work"]:visible')).toHaveCount(1)
})

// E8 opens from the conversation's review event; review has no column door.
for (const width of [1440, 720]) test(`E8 review journey retains the conversation and normal column ${width}`, async ({ page }) => {
  await expectPageJourney(page, 'Changes', 'changes-review', width, {opener:'review'})
})
for (const theme of ['light', 'dark'] as const) for (const width of [1440, 1100, 720]) {
  test(`E8 Changes canvas ${width} ${theme}`, async ({ page }) => {
    await page.addInitScript(() => {
      const timer = window.setInterval(() => {
        if (document.querySelector('[data-page-destination="changes-review"]')) { clearInterval(timer); return }
        if (document.querySelector('[data-slot="retained-work"]')) window.dispatchEvent(new CustomEvent('harnessdesk:review'))
      }, 20)
    })
    await measureDestination(page, 'frame-wall=navigation&frame-review=1', 'canvas', theme, width, { expectedTopInset: 'page' })
    await expectDestinationTab(page, 'working')
    await expect(page.getByRole('searchbox', { name: 'Filter files', exact: true })).toBeVisible()
    await expect(page.locator('[data-slot="app-window"]')).toHaveCount(0)
  })
}
test('E8 review More contains only Terminal and opens the reviewed folder', async ({ page }) => {
  await openFrame(page, 'frame-wall=navigation', 'light')
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('harnessdesk:review')))
  await expect(page.locator('[data-page-destination="changes-review"]:visible')).toHaveCount(1)
  await page.locator('[data-slot="top-bar"]:visible').getByRole('button', { name: 'More', exact: true }).click()
  const menu = page.getByRole('menu')
  await expect(menu.getByRole('menuitem')).toHaveCount(0)
  await expect(menu.getByRole('menuitemradio')).toHaveCount(1)
  await menu.getByRole('menuitemradio', { name: /Terminal/ }).click()
  const pane = page.locator('[data-frame-region="right"]')
  await expect(pane.locator('[data-terminal-id]').first()).toBeVisible()
  const box = (await pane.boundingBox())!
  expect(box.y).toBe(0)
  expect(box.height).toBe(900)
  const header = pane.locator('[data-work-pane-header]')
  await expect(header).toContainText('Terminal')
  expect((await header.boundingBox())!.height).toBe(FRAME.bar.height)
  await expect(page.locator('[data-slot="fixed-shell"]')).toHaveAttribute('data-bottom-open', 'false')
})

// E8 semantic scenes use the assembled dispatcher and the existing review scroll.
test('E8 working staged and filtered reviews keep exact paths and counts', async ({page}) => {
  await openFrame(page,'frame-wall=changes-review','light')
  const body=page.locator('[data-page-destination="changes-review"]:visible')
  await expect(body.getByText('3 files · +4 −1 since the last commit',{exact:true})).toBeVisible()
  await expect(body.locator('[data-review-file]')).toHaveCount(3)
  await page.getByRole('searchbox',{name:'Filter files',exact:true}).fill('src/a')
  await expect(body.locator('[data-review-file]')).toHaveCount(1)
  await expect(body.locator('[data-review-file="src/a.ts"]')).toBeVisible()
  await page.getByRole('searchbox',{name:'Filter files',exact:true}).fill('')
  await selectFrameTab(page,'staged')
  await expect(body.getByText('1 file · +1 −0 staged',{exact:true})).toBeVisible()
  await expect(body.locator('[data-review-file="ready.txt"]')).toBeVisible()
  await expect(body.locator('[data-review-file="src/a.ts"]')).toHaveCount(0)
})
test('E8 body index jumps inside the existing destination scroll',async({page})=>{
  await openFrame(page,'frame-wall=changes-review&frame-review-scene=large','dark',720)
  const scroll=page.locator('[data-page-destination="changes-review"][data-slot="destination-scroll"]')
  await page.locator('[data-page-destination="changes-review"] [data-slot="rows"] button').filter({hasText:'large.txt'}).click()
  await expect.poll(()=>scroll.evaluate(node=>node.scrollTop)).toBeGreaterThan(0)
  const section=page.locator('[data-review-file="large.txt"]')
  const boxes=await Promise.all([scroll.boundingBox(),section.boundingBox()])
  expect(Math.abs(boxes[0]!.y-boxes[1]!.y)).toBeLessThanOrEqual(1)
})
test('E8 capped revision quote returns to the mounted originating work',async({page})=>{
  await openFrame(page,'frame-wall=navigation&frame-review=1&frame-review-scene=large&frame-terminal=1','light')
  const work=page.locator('[data-slot="retained-work"]')
  await work.evaluate(node=>{node.setAttribute('data-retention-witness','original-work')})
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('harnessdesk:review')))
  await page.getByRole('button',{name:'Revise this hunk…',exact:true}).first().click()
  await expect(work).toBeVisible()
  await expect(work).toHaveAttribute('data-retention-witness','original-work')
  const composer=page.locator('[data-slot="composer-text"]:visible')
  await expect(composer).toHaveValue(/Please revise this hunk of/)
  const quote=(await composer.inputValue()).split('\n```diff\n')[1]!.split('\n```')[0]!
  expect(quote).toHaveLength(1802);expect(quote).toMatch(/\n…$/);expect(quote).not.toContain('diff --git')
  await page.keyboard.press('Meta+[')
  await expect(page.locator('[data-page-destination="changes-review"]:visible')).toHaveCount(1)
})
for(const scene of ['empty','not-repository'] as const)test(`E8 review preserves the ${scene} message`,async({page})=>{
  await openFrame(page,`frame-wall=changes-review&frame-review-scene=${scene}`,'dark')
  const review=page.locator('[data-page-destination="changes-review"]:visible')
  await expect(review.getByText(scene==='empty'?'No changes yet':'This folder is not a git repository, so there is nothing to compare against.',{exact:true})).toBeVisible()
  if(scene==='empty')await expect(review.getByRole('searchbox',{name:'Filter files',exact:true})).toHaveCount(0)
  if(scene==='empty'){
    // Never a dead end: the way back is in the bar over the page, and is the one Escape takes.
    await page.locator('[data-slot="top-bar"]:visible').getByRole('button',{name:'Back to the conversation',exact:true}).click()
    await expect(page.locator('[data-page-destination="changes-review"]:visible')).toHaveCount(0)
  }
})
test('E8 bracket history crosses destinations and preserves the editor draft',async({page})=>{
  await openFrame(page,'frame-wall=navigation','dark')
  const composer=page.locator('[data-slot="composer-text"]:visible')
  await composer.fill('Keep this draft')
  await page.keyboard.press('Meta+,');await expect(page.locator('[data-page-destination="settings"]:visible')).toHaveCount(1)
  await page.keyboard.press('Meta+u');await expect(page.locator('[data-page-destination="dashboard"]:visible')).toHaveCount(1)
  await page.keyboard.press('Meta+[')
  await expect(page.locator('[data-page-destination="settings"]:visible')).toHaveCount(1)
  await page.keyboard.press('Meta+[')
  await expect(page.locator('[data-slot="retained-work"]')).toBeVisible()
  await expect(composer).toHaveValue('Keep this draft')
  await page.keyboard.press('Meta+]');await expect(page.locator('[data-page-destination="settings"]:visible')).toHaveCount(1)
  await page.keyboard.press('Meta+]');await expect(page.locator('[data-page-destination="settings"]:visible')).toHaveCount(1)
})

// A file past the fold says so inside its patch card, on the file header's
// text edge, and every hunk spends its rows on lines, not on an options bar.
for (const theme of ['light', 'dark'] as const) for (const width of [1280, 720]) {
  test(`E8 a folded file keeps the patch card's text edge, and diff options sit in the file header, ${theme} ${width}`, async ({ page }) => {
    await openFrame(page, 'frame-wall=changes-review&frame-review-scene=folded', theme, width)
    const body = page.locator('[data-page-destination="changes-review"]:visible')
    const folded = body.locator('[data-review-file="package-lock.json"]')
    const note = folded.locator('[data-slot="note"]')
    await expect(note).toContainText('450 changed lines, folded.')
    await expect(note).toHaveAttribute('data-inset', 'patch')
    const geometry = await folded.evaluate(section => {
      const card = section.querySelector('article')!.getBoundingClientRect()
      const name = section.querySelector('[data-slot="patch-header"][data-level="file"] [data-role="row"], [data-slot="patch-header"][data-level="file"] > :first-child')!.getBoundingClientRect()
      const note = section.querySelector('[data-slot="note"]')!
      const text = note.querySelector('[data-slot="note-text"]')!
      const range = document.createRange(); range.selectNodeContents(text)
      const ink = range.getBoundingClientRect(), box = note.getBoundingClientRect()
      const action = note.querySelector('[data-slot="note-action"]')!.getBoundingClientRect()
      return { cardLeft: card.left, cardRight: card.right, cardBottom: card.bottom, nameLeft: name.left, inkLeft: ink.left,
        noteTop: box.top, noteBottom: box.bottom, inkTop: ink.top, inkBottom: ink.bottom, actionRight: action.right }
    })
    expect(Math.abs(geometry.inkLeft - geometry.nameLeft), 'note text starts on the file name’s edge').toBeLessThanOrEqual(1)
    expect(geometry.inkLeft - geometry.cardLeft, 'note text is inset from the card edge').toBeGreaterThanOrEqual(8)
    expect(geometry.actionRight, 'Show all stays inside the card').toBeLessThanOrEqual(geometry.cardRight)
    expect(geometry.inkTop - geometry.noteTop, 'room above the sentence').toBeGreaterThanOrEqual(4)
    expect(geometry.cardBottom - geometry.inkBottom, 'room below the sentence').toBeGreaterThanOrEqual(4)
    await expect(folded.getByRole('button', { name: 'Diff view options' })).toHaveCount(0)
    const shown = body.locator('[data-review-file="NOTE.txt"]')
    await expect(shown.locator('[data-slot="patch-header"][data-level="file"]').getByRole('button', { name: 'Diff view options' })).toHaveCount(1)
    await expect(shown.getByRole('button', { name: 'Diff view options' })).toHaveCount(1)
    await folded.getByRole('button', { name: 'Show all', exact: true }).click()
    await expect(folded.locator('table')).toHaveCount(1)
    await expect(folded.locator('[data-slot="patch-header"][data-level="file"]').getByRole('button', { name: 'Diff view options' })).toHaveCount(1)
  })
}
