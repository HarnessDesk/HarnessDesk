import { expect, test } from '@playwright/test'

for (const reading of ['none', 'error-only'] as const) for (const surface of ['setup', 'signin', 'footer'] as const) {
  test(`a stated limit expires on the open ${surface} surface with ${reading} usage without a snapshot update`, async ({ page }) => {
    await page.clock.install()
    if (surface === 'signin') await page.route('**/src/preview/main.tsx*', async route => {
      const response = await route.fetch()
      const source = await response.text()
      expect(source).toContain('previewStore(signInSeed(scene))')
      await route.fulfill({ response, body: source.replace('previewStore(signInSeed(scene))', 'window.__hdPreview.store') })
    })
    await page.goto('/preview.html')
    await page.evaluate((reading) => {
      const { store } = (window as unknown as { __hdPreview: { store: {
        getSnapshot(): import('../../packages/ui/src/state/store').AppSnapshot
        patch(value: Partial<import('../../packages/ui/src/state/store').AppSnapshot>): void
      } } }).__hdPreview
      const snapshot = store.getSnapshot()
      const info = snapshot.runtimes[0]!
      const session = { id: 'stated-limit', runtime: info.id, cwd: '/work/project', status: { type: 'idle' },
        createdAt: 1, updatedAt: Date.now(), itemsLoaded: true,
        turns: [{ id: 'failed-limit', status: 'failed', items: [], completedAt: Date.now(),
          error: { code: 'credits', message: 'Usage limit reached.', resetsAt: Date.now() + 60_000 } }] }
      store.patch({ runtimes: [info], activeRuntime: info.id, usage: reading === 'none' ? [] : [{
        runtime: info.id, account: 'dev@example.com', plan: null, lanes: [], credits: null, spend: null, reached: null,
        source: { kind: 'runtime', label: 'Runtime meter' }, fetchedAt: 0, staleAfterMs: 0, error: { message: 'Meter unavailable' },
      }],
        healthByRuntime: { [info.id]: { state: 'ready' } },
        accountsByRuntime: { [info.id]: { accounts: [{ kind: 'oauth', label: 'dev@example.com' }], signInMethods: [] } },
        sessions: new Map([['stated-limit', session]]) as unknown as typeof snapshot.sessions })
    }, reading)
    if (surface === 'setup') {
      const spent = page.locator('[data-frame-id="setup-survey"]').getByText('Its plan window is spent; it comes back when the window resets.')
      await expect(spent).toHaveCount(1)
      await page.clock.fastForward(60_000)
      await expect(spent).toHaveCount(0)
    } else if (surface === 'signin') {
      await page.getByLabel('dialog').selectOption('sign in')
      const mark = page.getByRole('dialog', { name: 'Sign in', exact: true }).locator('[data-slot="dot"][data-state="limit"]')
      await expect(mark).toHaveCount(1)
      await page.clock.fastForward(60_000)
      await expect(mark).toHaveCount(0)
    } else {
      await page.locator('[data-frame-id="sidebar-column"] button[class*="accountRow"]').click()
      const figure = page.locator('[data-popup-kind="wide-menu"][role="dialog"] [role="menuitem"][data-current] [data-menu-trailing]')
      await expect(figure).toHaveText('Limit reached')
      await page.clock.fastForward(60_000)
      await expect(figure).not.toHaveText('Limit reached')
    }
  })
}

for (const winner of ['fresh', 'stale'] as const) {
  test(`account footer qualifies the selected ${winner} report`, async ({ page }) => {
    await page.route('**/src/preview/frame-destination-store.ts*', async route => {
      const response = await route.fetch()
      const source = await response.text()
      const marker = 'const seed = fixture.getSnapshot();'
      expect(source).toContain(marker)
      const body = source.replace(marker, `${marker}
        const now = Date.now();
        const runtime = seed.runtimes[0];
        runtime.capabilities = { ...runtime.capabilities, account: false };
        seed.activeRuntime = runtime.id;
        seed.accountsByRuntime = { ...seed.accountsByRuntime, [runtime.id]: { accounts: [], signInMethods: [] } };
        const base = seed.usage.find(r => r.runtime === runtime.id) ?? seed.usage[0];
        seed.usage = [
          { ...base, runtime: runtime.id, account: 'other@example.com', fetchedAt: now - 900000, staleAfterMs: 120000, error: null, reached: null, lanes: [{ id: 'week', label: 'Weekly', usedPercent: 90, windowMinutes: 10080, resetsAt: null }] },
          { ...base, runtime: runtime.id, account: 'chosen@example.com', fetchedAt: now - ${winner === 'fresh' ? '1000' : '900000'}, staleAfterMs: 120000, error: null, reached: null, lanes: [{ id: 'week', label: 'Weekly', usedPercent: 20, windowMinutes: 10080, resetsAt: null }] }
        ];`)
      await route.fulfill({ response, body })
    })
    await page.goto('/preview.html?frame-wall=conversation')
    await page.locator('[data-left-seat] button[aria-haspopup="dialog"]').first().click()
    await page.locator('[role="menuitem"][data-current]').click()
    const seat = page.locator('[role="menuitem"] [data-menu-account-name][data-identity]').filter({ hasText: /Storefront catalogue review and checkout diagnostics/ }).first()
    await expect(seat).toHaveAttribute('data-identity', winner === 'fresh' ? 'Ready' : 'Not checked yet')
  })
}

for (const winner of ['fresh', 'stale'] as const) {
  test(`runtime Settings qualifies the selected ${winner} report`, async ({ page }) => {
    await page.route('**/src/preview/frame-destination-store.ts*', async route => {
      const response = await route.fetch()
      const source = await response.text()
      const marker = 'const seed = fixture.getSnapshot();'
      expect(source).toContain(marker)
      const body = source.replace(marker, `${marker}
        const now = Date.now();
        const runtime = seed.runtimes[0];
        runtime.capabilities = { ...runtime.capabilities, account: true };
        seed.activeRuntime = runtime.id;
        seed.accountsByRuntime = { ...seed.accountsByRuntime, [runtime.id]: { accounts: [{ kind: 'oauth', label: 'chosen@example.com' }], signInMethods: [] } };
        const base = seed.usage.find(r => r.runtime === runtime.id) ?? seed.usage[0];
        seed.usage = [
          { ...base, runtime: runtime.id, account: 'other@example.com', fetchedAt: now - 900000, staleAfterMs: 120000, error: null, reached: null, lanes: [{ id: 'week', label: 'Weekly', usedPercent: 90, windowMinutes: 10080, resetsAt: null }] },
          { ...base, runtime: runtime.id, account: 'chosen@example.com', fetchedAt: now - ${winner === 'fresh' ? '1000' : '900000'}, staleAfterMs: 120000, error: null, reached: null, lanes: [{ id: 'week', label: 'Weekly', usedPercent: 20, windowMinutes: 10080, resetsAt: null }] }
        ];`)
      await route.fulfill({ response, body })
    })
    await page.goto('/preview.html?frame-wall=conversation')
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await page.getByRole('button', { name: 'Runtimes', exact: true }).click()
    const row = page.locator('[data-slot="agent-row"]').filter({ hasText: 'Storefront catalogue review and checkout diagnostics' }).first()
    await expect(row).toBeVisible()
    await expect(row.locator('xpath=ancestor::*[@data-group][1]')).toHaveAttribute('data-group', winner === 'fresh' ? 'Ready' : 'Not checked yet')
  })
}
