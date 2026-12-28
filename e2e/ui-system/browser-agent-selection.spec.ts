import { expect, test, type Page } from '@playwright/test'

import { openFrame } from './frame-contract-helpers'

async function installBrowserBridge(page: Page) {
  await page.addInitScript(() => {
    window.harnessdesk = {
      platform: 'fixture', openExternal: () => {}, setTitle: () => {}, onShortcut: () => () => {},
      browserReady: () => {},
      onBrowserShow: handler => {
        const show = () => handler({ profile: null, url: 'https://example.com/' })
        window.addEventListener('test:browser-show', show)
        return () => window.removeEventListener('test:browser-show', show)
      },
      onBrowserFocus: handler => {
        const focus = (event: Event) => handler({ profile: null, ...(event as CustomEvent<Omit<Parameters<typeof handler>[0], 'profile'>>).detail })
        window.addEventListener('test:browser-focus', focus)
        return () => window.removeEventListener('test:browser-focus', focus)
      },
      browserFocused: (request, error) => {
        document.body.dataset.browserCommandReady = String(request)
        document.body.dataset.browserCommandError = error ?? ''
      },
    }
  })
}

const requestFocus = (page: Page, request: number, webContentsId: number, requiresVisible: boolean) =>
  page.evaluate(detail => window.dispatchEvent(new CustomEvent('test:browser-focus', { detail })), { request, webContentsId, requiresVisible })

for (const theme of ['light', 'dark'] as const) test(`the open Browser pane answers while the window produces no frames in ${theme}`, async ({ page }) => {
  await installBrowserBridge(page)
  await openFrame(page, 'frame-wall=navigation&frame-review=1', theme)
  await page.evaluate(() => window.dispatchEvent(new Event('test:browser-show')))
  const guest = page.locator('[data-frame-region="right"] webview')
  await expect(guest).toBeVisible()
  await expect(guest).toHaveAttribute('src', 'https://example.com/')
  await guest.evaluate(element => Object.assign(element, { getWebContentsId: () => 17 }))
  await page.evaluate(() => {
    window.requestAnimationFrame = () => 0
    if (document.visibilityState !== 'visible') throw new Error('Expected a visible window')
  })
  await requestFocus(page, 1, 17, true)
  const body = page.locator('body')
  await expect(body).toHaveAttribute('data-browser-command-ready', '1', { timeout: 10_500 })
  await expect(body).toHaveAttribute('data-browser-command-error', '')

  await page.locator('[data-work-tool="changes"]').click()
  await expect(page.getByRole('tablist', { name: 'Changes view' })).toBeVisible()
  await requestFocus(page, 2, 17, true)
  await expect(body).toHaveAttribute('data-browser-command-ready', '2')
  await expect(body).toHaveAttribute('data-browser-command-error', /out of view.*open its Browser pane/)

  await requestFocus(page, 3, 18, true)
  await expect(body).toHaveAttribute('data-browser-command-ready', '3')
  await expect(body).toHaveAttribute('data-browser-command-error', /closed.*Open this conversation’s Browser pane/)
})

test('the agent browser opens and receives a command while Changes and History stay selected', async ({ page }) => {
  await installBrowserBridge(page)
  await openFrame(page, 'frame-wall=navigation&frame-review=1', 'light')
  await page.locator('[data-work-tool="changes"]').click()
  const pane = page.locator('[data-frame-region="right"]')
  const views = pane.getByRole('tablist', { name: 'Changes view' })
  const changes = views.getByRole('tab', { name: 'Changes', exact: true })
  await expect(changes).toHaveAttribute('aria-selected', 'true')

  await page.evaluate(() => window.dispatchEvent(new Event('test:browser-show')))
  await page.locator('webview').evaluate(element => Object.assign(element, { getWebContentsId: () => 17 }))
  await expect(changes).toHaveAttribute('aria-selected', 'true')

  const history = views.getByRole('tab', { name: 'History', exact: true })
  await history.click()
  await expect(history).toHaveAttribute('aria-selected', 'true')
  await requestFocus(page, 1, 17, false)
  await expect(page.locator('body')).toHaveAttribute('data-browser-command-ready', '1')
  await expect(page.locator('body')).toHaveAttribute('data-browser-command-error', '')
  await expect(history).toHaveAttribute('aria-selected', 'true')
})
