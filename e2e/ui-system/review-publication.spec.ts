import { selectRunView } from './run-frame-actions'
import { expect, test } from '@playwright/test'
import path from 'node:path'
import { COLLECT, textReasons } from '../../script/shots/audit.mjs'

// The round says its own state; the Run's facts say whose state it is.
const states = [
  ['posted', 'Posted to #128', 'Review posted to #128', false],
  ['pending', 'Waiting to post', 'Review waiting to post', false],
  ['partial', 'Partly posted', 'Review partly posted', true],
  ['uncertain', 'Not confirmed', 'Posting not confirmed', true],
  ['local', 'Not posted', 'Review not posted', true],
  ['refused', 'Not posted', 'Review not posted', false],
  ['kept', 'This desk only', 'Review kept on this desk', false],
  ['unbound', 'This desk only', 'Review kept on this desk', false],
] as const

for (const theme of ['light', 'dark'] as const) {
  test(`Publication states and their doors fit the Run in ${theme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme })
    await page.goto(`/preview.html?review-publication&theme=${theme}`)
    await expect(page.locator('#review-publication-posted [aria-label="Team Run facts"]')).toContainText('Review posted to #128')
    if (theme === 'dark') await expect(page.locator('body')).toHaveAttribute('data-hd-dark-theme', '')
    else await expect(page.locator('body')).not.toHaveAttribute('data-hd-dark-theme', '')
    // This route mounts only the synthetic publication frames, so the rig's full-document audit applies.
    expect(textReasons(await page.evaluate(COLLECT))).toEqual([])
    for (const [state, words, said, canPost] of states) {
      const frame = page.locator(`#review-publication-${state}`)
      await selectRunView(frame, 'Timeline')
      const facts = frame.locator('[aria-label="Team Run facts"]')
      await expect(facts).toContainText(said)
      if (['local', 'partial', 'uncertain', 'refused'].includes(state)) await expect(frame.locator('[data-slot="run-need"]')).toBeVisible()
      const round = frame.locator('[data-row="card-3-3"]')
      await expect(round).toContainText(words)
      const ending = frame.locator('[data-slot="run-ending"]')
      await expect(ending.locator('[data-slot="chip-words"]')).toHaveCount(0)
      await expect(facts.locator('[data-slot="summary-item"]').filter({hasText:/^Publication/})).toContainText(said)
      const waitingReason = {
        partial: 'One review still waits for you.',
        uncertain: 'The desk did not receive confirmation.',
        local: 'This review was kept before the pull request was bound.',
        refused: 'The pull request moved past this review.',
      }[state]
      if (waitingReason) {
        await expect(ending).toHaveCount(0)
        await expect(frame.locator('[data-slot="run-need"] [data-slot="alert"][data-tone="warning"]')).toHaveCount(1)
        await expect(frame.locator('[data-slot="run-need"]')).toContainText(waitingReason)
        await expect(frame.locator('[data-slot="run-need"]')).not.toContainText('Nothing waits.')
      } else {
        await expect(ending).not.toContainText('Settled')
        await expect(ending.locator('[data-slot="alert"][data-tone="warning"]')).toHaveCount(0)
        await expect(ending).toContainText('Nothing waits.')
      }
      const inspector = frame.locator('[data-slot="run-inspector"]')
      await expect(inspector.getByRole('button', { name: 'Copy review', exact: true })).toBeEnabled()
      const post = inspector.getByRole('button', { name: 'Post to pull request', exact: true })
      if (canPost) await expect(post).toBeEnabled()
      else await expect(post).toBeDisabled()
      expect(await inspector.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
      await round.scrollIntoViewIfNeeded()
      if (process.env.REVIEW_PUBLICATION_FRAMES_DIR) await frame.screenshot({ path: path.join(process.env.REVIEW_PUBLICATION_FRAMES_DIR, `${state}-${theme}.png`) })
    }
    const none = page.locator('#review-publication-none')
    await selectRunView(none, 'Timeline')
    await expect(none.locator('[aria-label="Team Run facts"]')).not.toContainText(/posted|waiting to post|kept on this desk|not confirmed/i)
    const emptyRelease = page.locator('#review-publication-empty-release')
    await selectRunView(emptyRelease, 'Timeline')
    await expect(emptyRelease.locator('[aria-label="Team Run facts"]')).not.toContainText(/Needs you|not posted|kept on this desk/i)
    await expect(emptyRelease.locator('[data-row="check-2-2"]')).not.toContainText(/Not posted|This desk only/)
    const missing = page.locator('#review-publication-missing-round')
    await selectRunView(missing, 'Timeline')
    await expect(missing.locator('[aria-label="Team Run facts"]')).toContainText('Review posted to #128')
    await expect(missing.locator('[data-row="card-3-3"]')).not.toContainText('Posted to #128')
    if (process.env.REVIEW_PUBLICATION_FRAMES_DIR) {
      await none.screenshot({ path: path.join(process.env.REVIEW_PUBLICATION_FRAMES_DIR, `none-${theme}.png`) })
      await emptyRelease.screenshot({ path: path.join(process.env.REVIEW_PUBLICATION_FRAMES_DIR, `empty-release-${theme}.png`) })
      await missing.screenshot({ path: path.join(process.env.REVIEW_PUBLICATION_FRAMES_DIR, `missing-round-${theme}.png`) })
    }
    const refused = page.locator('#review-publication-refused')
    await expect(refused.getByRole('button', { name: 'Post to pull request', exact: true })).toBeDisabled()
    await expect(refused.locator('[data-slot="run-inspector"]')).toContainText('The pull request moved past this review.')
    if (process.env.REVIEW_PUBLICATION_FRAMES_DIR) await refused.screenshot({ path: path.join(process.env.REVIEW_PUBLICATION_FRAMES_DIR, `refused-${theme}.png`) })
    for (const surface of ['overview', 'summary', 'teams']) {
      const frame = page.locator(`#review-publication-${surface}`)
      await expect(frame).toContainText(surface === 'teams' ? 'Needs you' : 'Not posted')
      if (process.env.REVIEW_PUBLICATION_FRAMES_DIR) await frame.screenshot({ path: path.join(process.env.REVIEW_PUBLICATION_FRAMES_DIR, `${surface}-${theme}.png`) })
    }
    // Observe a synthetic copy sink; the browser test never touches the machine's clipboard.
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async (text: string) => { document.body.dataset.copiedReview = text },
    } }))
    const local = page.locator('#review-publication-local')
    await local.getByRole('button', { name: 'Copy review', exact: true }).click()
    await expect(page.locator('body')).toHaveAttribute('data-copied-review', 'Cap the retry attempts and keep the last failure visible.')
    await local.getByRole('button', { name: 'Post to pull request', exact: true }).click()
    const confirmation = page.getByRole('alertdialog', { name: 'Post earlier rounds', exact: true })
    await expect(confirmation).toContainText('Round 3: 1 finding and 1 review')
    if (process.env.REVIEW_PUBLICATION_FRAMES_DIR) await confirmation.screenshot({ path: path.join(process.env.REVIEW_PUBLICATION_FRAMES_DIR, `backfill-${theme}.png`) })
    await confirmation.getByRole('button', { name: 'Post to #128', exact: true }).click()
    await expect(local.getByRole('button', { name: 'Post to pull request', exact: true })).toBeDisabled()
    const narrow = page.locator('#review-publication-narrow')
    await narrow.getByRole('button', { name: 'Close pane', exact: true }).click()
    await expect(narrow.locator('[data-preview-tool-placement]')).toHaveCount(0)
    await selectRunView(narrow, 'Timeline')
    await narrow.locator('[data-row="card-3-3"]').click()
    await expect(narrow.locator('[data-slot="run-scroll"]')).toBeVisible()
    const detail = narrow.locator('[data-slot="run-inspector"]')
    await expect(detail.getByRole('button', { name: 'Post to pull request', exact: true })).toBeEnabled()
    expect(await detail.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    if (process.env.REVIEW_PUBLICATION_FRAMES_DIR) await narrow.screenshot({ path: path.join(process.env.REVIEW_PUBLICATION_FRAMES_DIR, `narrow-${theme}.png`) })
  })
}
