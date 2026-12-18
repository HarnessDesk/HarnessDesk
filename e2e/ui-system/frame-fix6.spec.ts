import { expect, test, type Page } from '@playwright/test'
import { FRAME } from '../../packages/ui/src/design/frame'
import { installFramePreviewFixture } from './frame-preview-fixture'

test.use({ screenshot: 'off', trace: 'off', video: 'off' })

const openFrame = async (page: Page, query: string, theme: 'light' | 'dark', width: number) => {
  await installFramePreviewFixture(page)
  await page.setViewportSize({ width, height: 900 })
  await page.emulateMedia({ colorScheme: theme })
  await page.goto(`/preview.html?${query}&theme=${theme}`)
  await page.evaluate(async () => { await document.fonts.ready })
}

{
  const models = [
    // The longest usual model name beside an agent named in 52 letters is the one
    // pairing 1280 has no room for: there the level is its shield, still named.
    { model: 'gpt-6.2-sol', modelName: 'GPT-6.2-Sol medium', levelWord: false },
    { model: 'sol-low', modelName: 'GPT-6.1-Sol Low', levelWord: true },
  ] as const
  const states = ['storefront', 'pricing-service'].flatMap(folder => models.map(model => ({ folder, ...model })))
  for (const [item0, theme] of (['light', 'dark'] as const).entries()) for (const [item1, state] of (states).entries()) for (const [item2, width] of ([1280, 1100, 720]).entries()) test(`R12.1 second pass: the composer preserves labels and folds controls across real values [item ${[item0, item1, item2].join('-')}]`, async ({ page }) => {

    await openFrame(page, `frame-wall=draft&frame-composer-values=1&frame-fix6-folder=${state.folder}&frame-fix6-model=${state.model}`, theme, width)
    const toolbar = page.locator('[data-slot="composer-tools"]:visible').last()
    await expect(toolbar).toBeVisible()
    if (width < FRAME.fold.sidebarFloats) {
      await page.getByRole('button', { name: 'Show sidebar', exact: true }).click()
      await expect(page.getByRole('dialog', { name: 'Sidebar', exact: true })).toBeVisible()
    } else {
      expect((await page.locator('[data-frame-region="left"]:visible').boundingBox())!.width).toBeGreaterThan(0)
    }
    const geometry = await toolbar.evaluate(toolbar => {
      const visible = (node: HTMLElement) => {
        const style = getComputedStyle(node)
        const box = node.getBoundingClientRect()
        return style.display !== 'none' && style.visibility !== 'hidden' && box.width > 1 && box.height > 0
      }
      const words = [...toolbar.querySelectorAll<HTMLElement>(
        '[data-slot="text"][data-role="row"], [data-slot="chip-words"] > span:not(.sr-only)',
      )].filter(visible)
      const labels = words.map(node => {
        const track = node.closest<HTMLElement>('[data-composer-track]')!
        const range = document.createRange()
        range.selectNodeContents(node)
        const text = range.getBoundingClientRect()
        const bounds = track.getBoundingClientRect()
        return {
          track: track.dataset.composerTrack,
          text: node.textContent?.trim(),
          clipped: node.scrollWidth > node.clientWidth || text.left < bounds.left - 1 || text.right > bounds.right + 1,
          labelWidth: node.clientWidth,
          labelScrollWidth: node.scrollWidth,
          textWidth: text.width,
          trackWidth: bounds.width,
        }
      })
      const folded = [...toolbar.querySelectorAll<HTMLElement>('[data-composer-track][data-folded]')]
        .map(track => ({
          track: track.dataset.composerTrack,
          hasVisibleWords: [...track.querySelectorAll<HTMLElement>(
            '[data-slot="text"][data-role="row"], [data-slot="chip-words"] > span:not(.sr-only)',
          )].some(visible),
        }))
      const row = toolbar.getBoundingClientRect()
      const send = toolbar.querySelector<HTMLElement>('[data-composer-track="send"] button')!.getBoundingClientRect()
      const style = getComputedStyle(toolbar)
      return {
        labels,
        folded,
        tracks: [...toolbar.querySelectorAll<HTMLElement>('[data-composer-track]')].map(track => ({
          track: track.dataset.composerTrack,
          width: track.getBoundingClientRect().width,
          flexShrink: getComputedStyle(track).flexShrink,
          folded: track.hasAttribute('data-folded'),
        })),
        toolbarWidth: toolbar.clientWidth,
        toolbarScrollWidth: toolbar.scrollWidth,
        gap: style.columnGap,
        paddingLeft: style.paddingLeft,
        paddingRight: style.paddingRight,
        rowOverflow: toolbar.scrollWidth - toolbar.clientWidth,
        sendOutside: send.left < row.left - 1 || send.right > row.right + 1,
      }
    })
    expect(geometry.rowOverflow, `composer row should not overflow at ${width}px in ${theme}: ${JSON.stringify(geometry)}`).toBeLessThanOrEqual(0)
    expect(geometry.sendOutside, `Send should stay inside the composer at ${width}px in ${theme}`).toBe(false)
    // Folder, agent and model names can truncate while their controls keep
    // their full accessible names.
    const names = new Set(['work-in', 'agent', 'model'])
    const clipped = geometry.labels.filter(label => label.clipped)
    expect(clipped.filter(label => !names.has(label.track!)), `only names may truncate at ${width}px in ${theme}: ${JSON.stringify(geometry)}`).toEqual([])
    const agentButton = toolbar.locator('[data-composer-track="agent"] button').first()
    if (clipped.some(label => label.track === 'agent')) {
      await expect(agentButton).toHaveAccessibleName(/Storefront catalogue review and checkout diagnostics/)
      await expect(agentButton).toHaveAttribute('title', /^Storefront catalogue review and checkout diagnostics — /)
    }
    if (width === 1280) {
      // The folder's name yields a few letters before the permission level
      // goes to its shield: a level is a fact, a name has its path on hover
      // (blind test round 23, where 1280 showed the shield alone).
      expect(clipped.filter(label => label.track === 'work-in' && label.labelWidth < label.textWidth / 2), `the folder keeps half its name at least at ${width}px in ${theme}`).toEqual([])
      // At 1280 the agent is named, never folded to its mark. This fixture's
      // name is 52 letters in the agent's fixed 112px place, so it cannot be
      // whole here: its words keep most of that place and the hover gives the rest.
      const agent = geometry.labels.find(label => label.track === 'agent')
      expect(agent, `the agent is named at ${width}px in ${theme}`).toBeDefined()
      expect(agent!.labelWidth, `the agent name keeps most of its place at ${width}px in ${theme}`).toBeGreaterThanOrEqual(agent!.trackWidth / 2)
    }
    if (width === 720) {
      expect(geometry.folded.filter(track => track.hasVisibleWords && track.track !== 'model'), `other folded controls use icons at ${width}px in ${theme}`).toEqual([])
      for (const track of await toolbar.locator('[data-composer-track][data-folded]').all()) {
        const name = await track.getAttribute('data-composer-track')
        if (name === 'mode' && await track.locator('[data-slot="chip"]').count()) {
          const chip = track.locator('[data-slot="chip"]')
          await expect(chip.locator('.sr-only'), 'the folded mode fact should keep its value for assistive technology').toHaveText('Default')
          await expect(chip).toHaveAttribute('title', 'Default')
        } else {
          await expect(track.locator('button').first(), `folded ${name} control should stay named`).toHaveAccessibleName(/\S/)
        }
      }
    }
    const usage = toolbar.locator('[data-composer-track="context"] button')
    await expect(usage).toHaveAccessibleName('Usage')
    await expect(usage).toHaveAttribute('title', 'Usage')
    const context = toolbar.locator('[data-composer-track="context"]')
    if (await context.getAttribute('data-folded') === null) {
      await expect(usage.locator('[data-slot="progress-ring"]')).toBeVisible()
    } else {
      await expect(usage.locator('[data-slot="progress-ring"]')).toHaveCount(0)
      await expect(usage.locator('svg')).toBeVisible()
    }
    await expect(usage.locator('[data-role="meta"]')).toHaveCount(0)
    if (width === 1280) {
      const folder = toolbar.locator('[data-composer-track="work-in"] [data-slot="text"][data-role="row"]')
      await expect(folder).toHaveText(state.folder)
      await expect(toolbar.locator('[data-composer-track="work-in"]').getByRole('button', { name: state.folder, exact: true }))
        .toHaveAttribute('title', `/work/${state.folder}`)
      const permissions = toolbar.locator('[data-composer-track="permissions"]')
      if (state.levelWord) {
        await expect(permissions).not.toHaveAttribute('data-folded')
        await expect(permissions.locator('[data-slot="text"][data-role="row"]')).toHaveText('Workspace write')
      } else {
        await expect(permissions.locator('button').first()).toHaveAccessibleName(/Workspace write/)
      }
      const mode = toolbar.locator('[data-composer-track="mode"]')
      if (await mode.getAttribute('data-folded') !== null) {
        await expect(mode.locator('button')).toHaveAccessibleName(/Default/)
      } else {
        await expect(mode.locator('[data-slot="text"][data-role="row"]')).toHaveText('Default')
      }
      await expect(toolbar.locator('[data-composer-track="model"] button')).toHaveAccessibleName(state.modelName)
      await expect(toolbar.locator('[data-composer-track="agent"] button').first()).toHaveAccessibleName(/\S/)
      await expect(toolbar.locator('[data-composer-track="more"] button').first()).toHaveAccessibleName(/\S/)
    }


  })
}

const openInvestigation = async (page: Page, theme: 'light' | 'dark', width: number) => {
  await openFrame(page, 'team-start=picker', theme, width)
  await page.getByRole('searchbox', { name: 'Search Flows', exact: true }).fill('Investigation')
  await page.getByRole('button', { name: 'Investigation', exact: true }).click()
  return page.getByRole('dialog')
}

{

  for (const [item0, theme] of (['light', 'dark'] as const).entries()) for (const [item1, width] of ([1280, 720, 712]).entries()) test(`R12.2 New Team fits its content and keeps its footer clear while choosing a Flow [item ${[item0, item1].join('-')}]`, async ({ page }) => {

    await openFrame(page, 'team-start=picker', theme, width)
    const dialog = page.getByRole('dialog')
    const geometry = async () => dialog.evaluate(element => {
      const footer = element.querySelector<HTMLElement>('[data-slot="dialog-footer"]')!
      const body = element.querySelector<HTMLElement>('[data-slot="modal-dialog-body"]')!
      const box = element.getBoundingClientRect()
      const footerBox = footer.getBoundingClientRect()
      return { top: box.top, bottom: box.bottom, width: box.width, height: box.height,
        footerTop: footerBox.top, footerBottom: footerBox.bottom, bodyBottom: body.getBoundingClientRect().bottom,
        bodyScrollWidth: body.scrollWidth, bodyClientWidth: body.clientWidth, viewportHeight: window.innerHeight }
    })
    const fitsViewport = (frame: Awaited<ReturnType<typeof geometry>>) => {
      expect(frame.top, `dialog top at ${width}px in ${theme}`).toBeGreaterThanOrEqual(0)
      expect(frame.bottom, `dialog bottom at ${width}px in ${theme}`).toBeLessThanOrEqual(frame.viewportHeight)
      expect(frame.bodyBottom, `scroll body stays above footer at ${width}px in ${theme}`).toBeLessThanOrEqual(frame.footerTop + 1)
      expect(frame.footerBottom).toBeLessThanOrEqual(frame.bottom + 1)
      expect(frame.bodyScrollWidth, `no horizontal body overflow at ${width}px in ${theme}`).toBeLessThanOrEqual(frame.bodyClientWidth + 1)
    }
    const picker = await geometry()
    fitsViewport(picker)
    await dialog.getByRole('searchbox', { name: 'Search Flows', exact: true }).fill('Investigation')
    const investigation = page.getByRole('button', { name: 'Investigation', exact: true })
    await expect(investigation).toContainText('commits the answer for you to review')
    await investigation.click()
    await expect(dialog).toHaveAccessibleName('New Team')
    await expect(dialog.getByRole('region', { name: 'Selected Flow', exact: true })).toContainText('Investigation')
    await expect(dialog.getByRole('region', { name: 'Flow', exact: true })).toHaveCount(0)
    await expect(dialog.getByRole('region', { name: 'Who does what', exact: true })).toBeVisible()
    const form = await geometry()
    fitsViewport(form)
    expect(form.width, `dialog width at ${width}px in ${theme}`).toBeCloseTo(picker.width, 1)
    await expect(dialog.getByRole('button', { name: 'Start Team', exact: true })).toBeVisible()
    await dialog.getByLabel('What should they do?', { exact: true }).fill('Trace the checkout failure')
    await expect(dialog.getByRole('button', { name: 'Start Team', exact: true })).toBeEnabled()
    const ready = await geometry()
    fitsViewport(ready)
    expect(ready.width, `ready dialog width at ${width}px in ${theme}`).toBeCloseTo(picker.width, 1)
    expect(ready.height, `typing does not resize the form at ${width}px in ${theme}`).toBeCloseTo(form.height, 1)
    expect(ready.footerTop, `typing preserves the footer at ${width}px in ${theme}`).toBeCloseTo(form.footerTop, 1)


  })
}

{

  for (const [item0, theme] of (['light', 'dark'] as const).entries()) for (const [item1, width] of ([1280, 720]).entries()) test(`R12.3 the New session alternative keeps the footer edge and secondary type scale [item ${[item0, item1].join('-')}]`, async ({ page }) => {

    const dialog = await openInvestigation(page, theme, width)
    await expect(dialog.locator('[data-slot="dialog-footer-navigation"]').getByRole('button', { name: /^New session/ })).toBeVisible()
    const alignment = await dialog.evaluate(element => {
      const footer = element.querySelector<HTMLElement>('[data-slot="dialog-footer"]')!
      const navigation = footer.querySelector<HTMLElement>('[data-slot="dialog-footer-navigation"]')!
      const explanation = navigation.querySelector<HTMLElement>(':scope > [data-slot="text"]')!
      const alternative = navigation.querySelector<HTMLButtonElement>('button')!
      const actions = footer.querySelector<HTMLElement>('[data-slot="dialog-footer-actions"]')!
      const range = document.createRange()
      range.selectNodeContents(explanation)
      const style = getComputedStyle(explanation)
      return { text: range.getBoundingClientRect().left, edge: navigation.getBoundingClientRect().left,
        plate: alternative.getBoundingClientRect().left, right: navigation.getBoundingClientRect().right, actions: actions.getBoundingClientRect().left,
        fontSize: style.fontSize, textToken: style.getPropertyValue('--hd-text-sm').trim(),
        lineHeight: style.lineHeight, lineToken: style.getPropertyValue('--hd-line-sm').trim() }
    })
    expect(Math.abs(alignment.text - alignment.edge), `alternative text edge at ${width}px in ${theme}`).toBeLessThanOrEqual(1)
    expect(alignment.plate, `the grouped New session action stays inside its navigation at ${width}px in ${theme}`).toBeGreaterThanOrEqual(alignment.edge)
    expect(alignment.right, `footer alternatives stay clear of proceeding actions at ${width}px in ${theme}`).toBeLessThanOrEqual(alignment.actions)
    expect(alignment.fontSize).toBe(alignment.textToken)
    expect(alignment.lineHeight).toBe(alignment.lineToken)


  })
}

{

  for (const [item0, theme] of (['light', 'dark'] as const).entries()) for (const [item1, width] of ([1280, 720]).entries()) test(`R12.4 the New Team role name uses sentence case [item ${[item0, item1].join('-')}]`, async ({ page }) => {

    const dialog = await openInvestigation(page, theme, width)
    const seat = dialog.locator('[aria-label="Who does what"] [data-slot="team-role-seat"]').first()
    const role = seat.locator('[data-slot="team-role-mark"]').locator('..').locator('[data-slot="text"][data-role="row"]')
    await expect(seat).toBeVisible()
    // Since blind test round 19 (G10) each step's agent is picked in the
    // Who does what list above the drawing; the drawing's card is read-only.
    await expect(dialog.getByRole('group', { name: 'Who does what', exact: true }).getByRole('button', { name: 'Configure Research', exact: true })).toBeVisible()
    await expect(seat.getByRole('button')).toHaveCount(0)
    // The graph seat's own role header keeps its sentence case, separately
    // from the selected instructions and runtime beneath it.
    await expect(role).toHaveText('Research')
    expect(await role.evaluate(node => getComputedStyle(node).textTransform)).toBe('none')


  })
}

{

  for (const [item0, theme] of (['light', 'dark'] as const).entries()) for (const [item1, width] of ([1280, 720]).entries()) test(`R12.5 Details uses the shared disclosure chevron [item ${[item0, item1].join('-')}]`, async ({ page }) => {

    const dialog = await openInvestigation(page, theme, width)
    const details = dialog.getByRole('button', { name: 'Details', exact: true })
    await expect(details).toHaveAttribute('aria-expanded', 'false')
    await expect(dialog.locator('details')).toHaveCount(0)
    await expect(dialog.locator('[data-flow-details]')).toBeHidden()
    const chevron = details.locator('[data-slot="disclosure-chevron"]')
    await expect(chevron).toBeVisible()
    await details.click()
    await expect(details).toHaveAttribute('aria-expanded', 'true')
    await expect(chevron).toHaveAttribute('data-open', '')
    await expect(dialog.locator('[data-flow-details]')).toBeVisible()


  })
}

{

  for (const [item0, theme] of (['light', 'dark'] as const).entries()) for (const [item1, width] of ([1280, 720]).entries()) test(`R12.6 team approvals use the same short folder label and full-path title [item ${[item0, item1].join('-')}]`, async ({ page }) => {
    const path = '/work/storefront'
    await openFrame(page, 'team-overview', theme, width)
    const approval = page.locator('#team-overview-answer-approval [data-slot="request-answer"]')
    const folder = approval.locator('[data-slot="approval-meta"][data-kind="folder"]')
    await expect(folder).toBeVisible()
    await expect(folder.locator('span').nth(0)).toHaveText('in')
    await expect(folder.locator('span').nth(1)).toHaveText('storefront')
    await expect(folder).toHaveAttribute('title', path)
    await expect(folder).not.toContainText(path)


  })
}

{

  for (const [item0, theme] of (['light', 'dark'] as const).entries()) for (const [item1, width] of ([1280, 720]).entries()) test(`R12.7 an unavailable conversation keeps the message in its body without repeating it in the strip [item ${[item0, item1].join('-')}]`, async ({ page }) => {
    const message = 'A runtime was found at /work/fixture/bin/agent, but did not report its version.'
    await openFrame(page, 'frame-wall=conversation&frame-fix6-runtime-unavailable=1', theme, width)
    await expect(page.locator('[data-slot="conversation-empty-state"]')).toContainText(message)
    await expect(page.locator('[data-slot="notice-strip"]')).toHaveCount(0)


  })
}
