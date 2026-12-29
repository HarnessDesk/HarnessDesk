import { expect, test } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import { applyPageFrameActions } from './frame-page-actions'

const phase = process.env.ISSUE_1675_CAPTURE
for (const theme of ['light', 'dark']) {
  for (const scene of ['team', 'model', 'library', 'library-matrix', 'library-page']) {
    for (const width of scene === 'model' ? [1280, 1600] : [1280]) {
      test(`${scene} at ${width} in ${theme}`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 })
        await page.goto(`/preview.html?issue-1675=${scene}&team-start=fix-and-review&theme=${theme}`)
        if (scene === 'team') await expect(page.getByRole('dialog', { name: 'New Team', exact: true })).toBeVisible()
        else await expect(page.locator('[data-slot="page"]:visible, [data-slot="composer-track"]:visible').first()).toBeVisible()
        await page.evaluate(() => document.fonts.ready)
        await expect.poll(() => page.locator('body').evaluate(body => body.hasAttribute('data-hd-dark-theme'))).toBe(theme === 'dark')
        if (scene === 'team') await page.getByRole('button', { name: 'Configure Writes', exact: true }).scrollIntoViewIfNeeded()
        if (scene.startsWith('library')) await expect(page.getByText('code-review', { exact: true }).first()).toBeVisible()
        if (scene === 'library-matrix') {
          await applyPageFrameActions(page, { bodyChoice: { label: 'View', value: 'matrix', item: 'Runtime comparison' } })
        }
        if (scene === 'library-page') {
          await page.getByText('code-review', { exact: true }).first().click()
          await expect(page.locator('[data-slot="skill-page"]')).toContainText('Read the changed files and their callers before proposing a repair.')
        }
        if (phase) {
          const folder = '/tmp/bugs-1675/frames'
          await mkdir(folder, { recursive: true })
          await page.screenshot({ path: `${folder}/${scene}-${width}-${theme}-${phase}.png` })
        }
        if (phase === 'before') return
        if (scene === 'team') {
          const dialog = page.getByRole('dialog', { name: 'New Team', exact: true })
          const configure = dialog.getByRole('button', { name: 'Configure Writes', exact: true })
          await configure.click()
          const configuration = page.getByRole('group', { name: 'Writes configuration', exact: true })
          await expect(configuration).toBeVisible()
          for (const field of ['Runtime', 'Model', 'Effort']) {
            await configuration.getByRole('button', { name: `${field} for Writes`, exact: true }).click()
            await expect(page.getByRole('menu')).toBeVisible()
            if (phase && field === 'Model') await page.screenshot({ path: `/tmp/bugs-1675/frames/team-menu-${theme}-${phase}.png` })
            if (field === 'Model') await expect(page.getByRole('menuitemradio').filter({ hasText: /^(Default|As in new conversations)( · |$)/ })).toBeVisible()
            await page.keyboard.press('Escape')
            await expect(page.getByRole('menu')).toHaveCount(0)
            await expect(configuration).toBeVisible()
            await expect(dialog).toBeVisible()
          }
          await page.keyboard.press('Escape')
          await expect(configuration).toHaveCount(0)
          await expect(configure).toBeFocused()
          await expect(dialog).toBeVisible()
        }
        if (scene === 'model') {
          const track = page.locator('[data-composer-track="model"]:visible').first()
          await expect(track).not.toHaveAttribute('data-folded')
          await expect(track).toContainText('Opus 5.5')
          await expect(track).toContainText('Extra high')
          const clipped = await track.locator('[data-slot="text"]').evaluateAll(nodes => nodes.some(node => node.scrollWidth > node.clientWidth))
          expect(clipped).toBe(false)
          const natural = await track.evaluate(node => {
            const copy = node.cloneNode(true) as HTMLElement
            copy.style.width = 'max-content'; copy.style.position = 'absolute'; copy.style.visibility = 'hidden'
            node.parentElement!.append(copy)
            const width = copy.getBoundingClientRect().width
            copy.remove()
            return Math.abs(width - node.getBoundingClientRect().width) <= 1
          })
          expect(natural).toBe(true)
        }
        if (scene.startsWith('library')) {
          await expect(page.getByText('_hd', { exact: true })).toHaveCount(0)
          if (scene === 'library-page') {
            await expect(page.locator('[data-slot="skill-page"] code').filter({ hasText: /^src\/$/ }).first()).toHaveText('src/')
          } else if (scene === 'library-matrix') {
            const comparison = page.locator('[data-slot="library-matrix"]')
            const skill = comparison.getByRole('button', { name: 'code-review', exact: true })
            await expect(skill).toHaveAttribute('title', /src\//)
            await expect(skill).not.toHaveAttribute('title', /\x60/)
          } else {
            const card = page.locator('[data-skill-open="code-review"]:visible').first()
            const description = card.locator('[data-skill-description]')
            await expect(description).toContainText('src/')
            await expect(description).not.toContainText('\x60')
          }
        }
      })
    }
  }
}
