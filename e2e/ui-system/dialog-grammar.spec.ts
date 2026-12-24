import { expect, test, type Page } from '@playwright/test'

/**
 * A dialog's footer and form, measured in the real engine.
 *
 * - A footer has one act, and every other answer wears the grey plate.
 * - A line stands under the name, or over the buttons, only where the body is
 *   cut there.
 * - A disabled filled act (the ink or the red one) is one treatment: its own
 *   hue dimmed toward the sheet, clearly weaker than enabled, in
 *   both themes. The contrasts are computed from what the engine paints.
 * - A radio group that is not all `RowChoice` rows keeps its card: the
 *   branch picker in New worktree has its edge and its ground.
 * - Choosing an answer in a `ChoiceList` moves nothing.
 */

const mount = async (page: Page) => {
  await page.route('**/src/preview/main.tsx*', async route => {
    const response = await route.fetch()
    const source = await response.text()
    const reactUrl = /from "([^"\n]*\/react\.js[^"\n]*)"/.exec(source)?.[1]
    if (!reactUrl) throw new Error('preview React module import was not found')
    await route.fulfill({
      response,
      body: `${source}
        import gramReact from ${JSON.stringify(reactUrl)};
        import { Dialog } from '/src/design/patterns/ModalDialog.tsx';
        import { ChoiceList } from '/src/design/patterns/DialogForm.tsx';
        import { Button } from '/src/design/ui/button.tsx';
        import { NewWorktree } from '/src/components/NewWorktree.tsx';
        import { StoreProvider as GramStore } from '/src/state/context.tsx';
        import { emptySnapshot as gramEmpty } from '/src/state/store.ts';
        const h = gramReact.createElement;
        const gramProject = { path: '/repos/storefront', name: 'storefront', lastOpenedAt: 1 };
        const gramSnapshot = { ...gramEmpty(), status: 'open', workspaces: [gramProject], workspace: gramProject };
        const gramStore = {
          subscribe: () => () => {}, getSnapshot: () => gramSnapshot,
          armWorktree: async () => true, newSession: async () => 'x', openWorkspace: async () => {},
          listBranches: async () => [
            { name: 'main', current: true, committedAt: 3 },
            { name: 'feat/checkout-retry', current: false, committedAt: 2 },
            { name: 'fix/webhook', current: false, committedAt: 1 },
          ],
        };
        const Fixture = () => {
          const [open, setOpen] = gramReact.useState(new URLSearchParams(location.hash.slice(1)).get('open'));
          const [value, setValue] = gramReact.useState('read');
          const close = () => setOpen(null);
          window.__open = setOpen;
          return h('div', null,
            open === 'pair' && h(Dialog, { title: 'Pair', onClose: close,
              footer: h(gramReact.Fragment, null, h(Button, null, 'Save'), h(Button, { variant: 'secondary' }, 'Cancel')) }, 'Body'),
            open === 'lone' && h(Dialog, { title: 'Lone', onClose: close, footer: h(Button, null, 'Done') }, 'Body'),
            open === 'tall' && h(Dialog, { title: 'Tall', onClose: close, footer: h(Button, null, 'Done') }, h('div', { style: { height: '2000px' } }, 'A long body')),
            open === 'disabled' && h(Dialog, { title: 'Disabled', onClose: close,
              footer: h(gramReact.Fragment, null,
                h(Button, { 'data-testid': 'on-default' }, 'Save'),
                h(Button, { 'data-testid': 'off-default', disabled: true }, 'Save'),
                h(Button, { variant: 'danger', 'data-testid': 'on-danger' }, 'Delete'),
                h(Button, { variant: 'danger', 'data-testid': 'off-danger', disabled: true }, 'Delete')) }, 'Body'),
            open === 'choice' && h(Dialog, { title: 'Choice', onClose: close },
              h(ChoiceList, { label: 'Ceiling', value, onChange: setValue, options: [
                { value: 'read', title: 'Read', description: 'Changes nothing: it reads, searches and reports.' },
                { value: 'edit', title: 'Edit', description: 'May change files and commit in its own checkout.' },
                { value: 'publish', title: 'Publish', description: 'May push its own branch and open a pull request.' },
                { value: 'merge', title: 'Merge', description: 'May merge what it is asked to merge.' },
              ] })),
            open === 'worktree' && h(GramStore, { store: gramStore }, h(NewWorktree, { root: '/repos/storefront', onClose: close })),
          );
        };
        const frame = document.createElement('section');
        frame.setAttribute('aria-label', 'Grammar fixture');
        document.body.append(frame);
        createRoot(frame).render(h(Fixture));
      `,
    })
  })
  await page.goto('/preview.html')
  await page.waitForFunction(() => typeof (window as unknown as { __open?: unknown }).__open === 'function')
}

const open = async (page: Page, which: string) => {
  await page.evaluate((one) => (window as unknown as { __open: (v: string) => void }).__open(one), which)
  const dialog = page.getByRole('dialog', { name: which[0]!.toUpperCase() + which.slice(1), exact: true })
  await expect(dialog).toBeVisible()
  return dialog
}

type Rgb = [number, number, number]
/** The painted colour of `property`, whether the engine says rgb() or color(srgb …). */
const painted = (page: Page, selector: string, property: 'color' | 'backgroundColor'): Promise<Rgb> =>
  page.locator(selector).first().evaluate((node, prop) => {
    const probe = document.createElement('span')
    probe.style.color = getComputedStyle(node)[prop as 'color']
    document.body.append(probe)
    const canvas = document.createElement('canvas').getContext('2d')!
    canvas.fillStyle = getComputedStyle(probe).color
    canvas.fillRect(0, 0, 1, 1)
    const [r, g, b] = canvas.getImageData(0, 0, 1, 1).data
    probe.remove()
    return [r!, g!, b!] as [number, number, number]
  }, property)

const luminance = ([r, g, b]: Rgb): number => {
  const channel = (v: number) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}
const contrast = (a: Rgb, b: Rgb): number => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number]
  return (x + 0.05) / (y + 0.05)
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mount(page)
})

for (const theme of ['light', 'dark'] as const) {
  test(`Cancel wears the grey plate beside a filled act, and a footer's one button stands off the sheet (${theme})`, async ({ page }) => {
    if (theme === 'dark') await page.evaluate(() => document.body.setAttribute('data-hd-dark-theme', ''))
    let dialog = await open(page, 'pair')
    const footerOf = (title: string) => `[aria-label="${title}"] [data-slot="dialog-footer"]`
    const button = (title: string, name: string) => `${footerOf(title)} button:text-is("${name}")`
    // The footer has no ground of its own: its buttons stand on the sheet.
    expect(await dialog.locator('[data-slot="dialog-footer"]').evaluate((node) => getComputedStyle(node).backgroundColor)).toBe('rgba(0, 0, 0, 0)')
    const pairSheet = await painted(page, '[aria-label="Pair"]', 'backgroundColor')
    const save = await painted(page, button('Pair', 'Save'), 'backgroundColor')
    const cancel = await painted(page, button('Pair', 'Cancel'), 'backgroundColor')
    expect(contrast(save, pairSheet)).toBeGreaterThanOrEqual(3)
    expect(cancel, 'Cancel is a plate, not words alone').not.toEqual(pairSheet)
    expect(contrast(cancel, pairSheet), 'and far weaker than the act').toBeLessThan(1.5)
    await page.keyboard.press('Escape')
    dialog = await open(page, 'lone')
    // A lone footer button is the act, filled — measured against the sheet it
    // stands on, not merely "has a colour".
    const loneSheet = await painted(page, '[aria-label="Lone"]', 'backgroundColor')
    const done = await painted(page, button('Lone', 'Done'), 'backgroundColor')
    expect(contrast(done, loneSheet), 'the lone button stands off the sheet').toBeGreaterThanOrEqual(3)
  })
}

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  test(`a line stands only where a dialog's body is cut, motion ${reducedMotion}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion })
    const lines = (at: 'top' | 'middle' | 'end', title: string) => page.locator(`[aria-label="${title}"]`).evaluate(async (dialog, at) => {
      const body = dialog.querySelector<HTMLElement>('[data-slot="modal-dialog-body"]')!
      const max = body.scrollHeight - body.clientHeight
      body.scrollTop = at === 'top' ? 0 : at === 'end' ? max : max / 2
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
      const line = (slot: string, side: string) => Number(getComputedStyle(dialog.querySelector(`[data-slot="${slot}"]`)!, side).opacity)
      return { cut: max > 0, head: line('dialog-head', '::after'), foot: line('dialog-footer', '::before') }
    }, at)
    await open(page, 'tall')
    expect(await lines('top', 'Tall')).toEqual({ cut: true, head: 0, foot: 1 })
    expect(await lines('middle', 'Tall')).toEqual({ cut: true, head: 1, foot: 1 })
    expect(await lines('end', 'Tall')).toEqual({ cut: true, head: 1, foot: 0 })
    await page.keyboard.press('Escape')
    await open(page, 'pair')
    expect(await lines('top', 'Pair'), 'a body that fits has no line').toEqual({ cut: false, head: 0, foot: 0 })
  })
}

test('a dialog stands 80% of the window high at most, and 720px above that', async ({ page }) => {
  for (const [height, expected] of [[900, 720], [800, 640], [1200, 720]] as const) {
    await page.setViewportSize({ width: 1440, height })
    const dialog = await open(page, 'tall')
    expect(Math.round((await dialog.boundingBox())!.height), `at ${height}px`).toBe(expected)
    await dialog.focus()
    await expect(dialog).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
  }
})

for (const theme of ['light', 'dark'] as const) {
  test(`a disabled filled act is its own hue dimmed toward the sheet, clearly weaker (${theme})`, async ({ page }) => {
    if (theme === 'dark') await page.evaluate(() => document.body.setAttribute('data-hd-dark-theme', ''))
    await open(page, 'disabled')
    const sheet = await painted(page, '[aria-label="Disabled"]', 'backgroundColor')
    const report: string[] = []
    for (const variant of ['default', 'danger']) {
      const on = { fill: await painted(page, `[data-testid="on-${variant}"]`, 'backgroundColor'), ink: await painted(page, `[data-testid="on-${variant}"]`, 'color') }
      const off = { fill: await painted(page, `[data-testid="off-${variant}"]`, 'backgroundColor'), ink: await painted(page, `[data-testid="off-${variant}"]`, 'color') }
      const opacity = await page.locator(`[data-testid="off-${variant}"]`).evaluate((node) => getComputedStyle(node).opacity)
      const line = {
        enabledLabel: contrast(on.ink, on.fill), disabledLabel: contrast(off.ink, off.fill),
        enabledShape: contrast(on.fill, sheet), disabledShape: contrast(off.fill, sheet),
      }
      report.push(`${theme} ${variant}: label ${line.enabledLabel.toFixed(2)} → ${line.disabledLabel.toFixed(2)}, fill/sheet ${line.enabledShape.toFixed(2)} → ${line.disabledShape.toFixed(2)}`)
      expect(opacity, 'no half-opacity outlier').toBe('1')
      // Still a shape on the sheet, still a label you can make out…
      expect(line.disabledShape).toBeGreaterThan(1.05)
      // A disabled label is still read: 3:1, the floor for a large or
      // non-text mark, and the one both acts are solved to reach.
      expect(line.disabledLabel).toBeGreaterThanOrEqual(3)
      // …and clearly weaker than the enabled act.
      expect(line.disabledLabel).toBeLessThan(line.enabledLabel * 0.7)
      expect(line.disabledShape).toBeLessThan(line.enabledShape)
      // Its own hue: a red act stays red when disabled.
      if (variant === 'danger') expect(off.ink[0]).toBeGreaterThan(off.ink[1] + 30)
    }
    console.log(report.join('\n'))
  })
}

test('a radio group of row buttons keeps its card: New worktree’s branch picker', async ({ page }) => {
  await page.evaluate(() => (window as unknown as { __open: (v: string) => void }).__open('worktree'))
  const picker = page.getByRole('radiogroup', { name: 'Start the worktree from' })
  await expect(picker.getByRole('radio', { name: /feat\/checkout-retry/ })).toBeVisible()
  const box = await picker.evaluate((node) => {
    const style = getComputedStyle(node)
    return { border: parseFloat(style.borderTopWidth), ground: style.backgroundColor, left: node.getBoundingClientRect().left, marginLeft: style.marginLeft, slot: node.getAttribute('data-slot') }
  })
  expect(box.slot).toBeNull()
  expect(box.border, 'the card keeps its edge').toBeGreaterThanOrEqual(1)
  expect(box.ground, 'the card keeps its ground').not.toBe('rgba(0, 0, 0, 0)')
  expect(box.marginLeft).toBe('0px')
})

test('choosing an answer moves no row, and every answer shows its description', async ({ page }) => {
  const dialog = await open(page, 'choice')
  const rows = dialog.getByRole('radio')
  await expect(rows).toHaveCount(4)
  const boxes = () => rows.evaluateAll((nodes) => nodes.map((node) => { const r = node.getBoundingClientRect(); return [r.top, r.height] }))
  const before = await boxes()
  for (const index of [3, 1, 2, 0]) {
    await rows.nth(index).click()
    expect(await boxes()).toEqual(before)
  }
  for (const text of ['Changes nothing', 'May change files', 'May push', 'May merge']) await expect(dialog.getByText(text)).toBeVisible()
  // Named by the title alone.
  await expect(dialog.getByRole('radio', { name: 'Edit', exact: true })).toBeVisible()
  // The radio lines up with the dialog's text column.
  const edge = await dialog.locator('[data-slot="modal-dialog-body"]').evaluate((node) => node.getBoundingClientRect().left + parseFloat(getComputedStyle(node).paddingLeft))
  const radio = await rows.first().locator('span').first().evaluate((node) => node.getBoundingClientRect().left)
  expect(Math.abs(radio - edge)).toBeLessThanOrEqual(1)
})
