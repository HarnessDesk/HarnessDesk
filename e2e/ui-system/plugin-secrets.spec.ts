import { expect, test } from '@playwright/test'
import { ownPageName } from './bar-places'
import { openFrame } from './frame-contract-helpers'

test.use({ screenshot: 'off', trace: 'off', video: 'off' })

/*
 * A plugin's secrets on its own page, in the real preview: each declared
 * secret is a row, a set one says whose it is and its role, and entering one
 * is a dialog of hidden fields that leaves no value on the page.
 */
for (const theme of ['light', 'dark'] as const) test(`plugin secrets page ${theme}`, async ({ page }) => {
  await openFrame(page, 'frame-wall=plugins&frame-plugin-page=secrets', theme)
  const body = page.locator('[data-page-destination="plugins"]:visible')
  await expect(ownPageName(page)).toHaveText('Store release')
  const rows = body.getByRole('region', { name: 'Secrets', exact: true })
  await expect(rows).toContainText('App Store Connect')
  await expect(rows).toContainText('App Store Connect API key · The Lead’s · App Manager')
  await expect(rows).toContainText('Token · Yours · Developer')
  await expect(body).toContainText('Sign requests to api.appstoreconnect.apple.com with the "App Store Connect" secret you enter for it')
  await expect(body).toContainText('Read the value of the "CI login" secret itself')

  await rows.locator('[data-slot="row"]', { hasText: 'Google Play' }).getByRole('button', { name: 'Enter…', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('Google service account')
  await expect(dialog.locator('input[type="password"]')).toHaveCount(1)
  await dialog.locator('input[type="password"]').fill('{"client_email":"deploy@acme.dev"}') // hd-secrets-ok: a stand-in typed for this test
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect(rows.locator('[data-slot="row"]', { hasText: 'Google Play' })).toContainText('Google service account · Yours')
  await expect(page.locator('body')).not.toContainText('deploy@acme.dev')
})
