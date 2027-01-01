import { expect, test } from '@playwright/test'
import { collectCoverage, settleCoveragePage, sweepSelectsForCoverage } from './preview-coverage-audit'

for (const theme of ['light', 'dark'] as const) {
  test(`supported catalogue controls keep their real state and actions in ${theme}`, async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await page.emulateMedia({ colorScheme: theme })
    await page.goto(`/design.html?view=panel-controls&theme=${theme}`)
    const terminal = page.locator('[data-frame-id="supported-terminal-toggle"]')
    const terminalResources = () => terminal.evaluate(async element => {
      const path = '/src/state/workbench.ts'
      const { dockViews } = await import(/* @vite-ignore */ path)
      const key = Object.keys(element).find(name => name.startsWith('__reactFiber$'))
      let fiber: any = key && (element as unknown as Record<string, unknown>)[key]
      while (fiber) {
        const store = fiber.memoizedProps?.store
        if (store?.getSnapshot) {
          const { workbench } = store.getSnapshot()
          return [...dockViews(workbench.bottom), ...dockViews(workbench.right)]
            .filter(one => one.view.kind === 'terminal')
            .map(one => ({ mount: one.id, terminal: one.view.terminalId }))
        }
        fiber = fiber.return
      }
      throw new Error('Terminal specimen store missing')
    })
    await terminal.getByRole('button', { name: 'Open terminal', exact: true }).click()
    await expect(terminal).toContainText('1 terminal resources')
    await expect(terminal.getByRole('button', { name: 'Close terminal', exact: true })).toHaveAttribute('aria-pressed', 'true')
    const resources = await terminalResources()
    expect(resources).toHaveLength(1)
    await terminal.getByRole('button', { name: 'Close terminal', exact: true }).click()
    await expect(terminal.getByRole('button', { name: 'Open terminal', exact: true })).toHaveAttribute('aria-pressed', 'false')
    await expect(terminal).toContainText('1 terminal resources')
    expect(await terminalResources()).toEqual(resources)
    await terminal.getByRole('button', { name: 'Open terminal', exact: true }).click()
    await expect(terminal.getByRole('button', { name: 'Close terminal', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect(terminal).toContainText('1 terminal resources')
    expect(await terminalResources()).toEqual(resources)
    const panel = page.locator('[data-frame-id="supported-work-actions"]')
    await expect(panel.getByRole('menuitem', { name: 'To the main area', exact: true })).toHaveCount(0)
    await expect(panel.getByRole('menuitem', { name: 'To the sidebar', exact: true })).toHaveCount(0)
    await panel.getByRole('button', { name: 'Fill the window', exact: true }).click()
    await expect(panel.getByRole('button', { name: 'Back to the layout', exact: true })).toBeVisible()
    await expect(panel.getByRole('button', { name: 'Fill the window', exact: true })).toHaveCount(0)
    await panel.getByRole('button', { name: 'Back to the layout', exact: true }).click()
    await expect(panel.getByRole('button', { name: 'Fill the window', exact: true })).toBeVisible()
    await expect(panel.getByRole('button', { name: 'Back to the layout', exact: true })).toHaveCount(0)
    await page.goto(`/design.html?view=usage-meter-row&theme=${theme}`)
    const plan = page.locator('[data-frame-id="supported-plan-meters"]')
    const meters = plan.getByRole('button').filter({ has: page.locator('[data-slot="plan-meter"]') })
    await expect(meters).toHaveCount(2)
    const anchor = meters.filter({ has: page.getByRole('progressbar', { name: 'Weekly — what is left', exact: true }) })
    await expect(anchor).toHaveCount(1)
    await anchor.click()
    const menu = page.getByRole('menu')
    await expect(menu).toContainText('Weekly')
    await expect(menu).toContainText('79%')
    await menu.getByRole('menuitem').first().click()
    await expect(plan).toContainText('Recorded plan opened')
    expect(errors).toEqual([])
  })

  test(`the strips over the message box share one shell in ${theme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme })
    await page.goto('/design.html?view=composer-strip')
    const strips = page.locator('[data-slot="composer-strip"]')
    await expect(strips).toHaveCount(4)
    const shells = await strips.evaluateAll(nodes => nodes.map(node => {
      const css = getComputedStyle(node), box = node.getBoundingClientRect()
      return { left: box.left, width: box.width, height: box.height, line: node.querySelector('[data-part="strip-line"]')!.getBoundingClientRect().height, open: node.hasAttribute('data-open'), corner: css.borderTopLeftRadius, edge: `${css.borderTopWidth} ${css.borderTopColor}`, ground: css.backgroundColor, whole: node.hasAttribute('data-whole') }
    }))
    for (const key of ['left', 'width', 'corner', 'edge', 'ground'] as const) expect(new Set(shells.map(shell => shell[key])).size, key).toBe(1)
    // One line is one low row; only a sentence that has to be read makes its shell grow, or what is opened under the line.
    for (const shell of shells) {
      expect(shell.height > 36, JSON.stringify(shell)).toBe(shell.whole || shell.open)
      if (!shell.whole) expect(shell.line, JSON.stringify(shell)).toBe(36)
    }
    expect(shells.filter(shell => shell.whole), 'one sentence is whole').toHaveLength(1)
    expect(shells.filter(shell => shell.open), 'one strip is open').toHaveLength(1)
    const waiting = strips.filter({ hasText: 'Your pick is next' })
    await expect(waiting.getByRole('button', { name: 'Pick an attempt…' })).toBeVisible()
    await expect(waiting.getByRole('button'), 'a race stands still until it is answered: nothing puts it away').toHaveCount(1)
    // What the line has no room for is cut at its end, after the name, and whole on hover.
    const goal = strips.filter({ hasText: 'Goal' }), rest = goal.locator('[title]')
    expect(await rest.evaluate(node => node.scrollWidth > node.clientWidth && node.getAttribute('title') === node.textContent)).toBe(true)
    expect(await goal.getByText('Goal', { exact: true }).evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
  })
}

test('a dial sweep visits only changed specimens after its initial inventory', async ({ page }) => {
  await page.goto('/preview.html')
  await settleCoveragePage(page)
  // Measure the synthetic dial independently of live preview timers and effects.
  await page.evaluate(() => {
    const unrelated = document.createElement('div')
    for (let index = 0; index < 1000; index++) {
      const leaf = document.createElement('span')
      leaf.textContent = 'Synthetic'
      unrelated.append(leaf)
    }
    document.body.replaceChildren(unrelated)
  })
  const result = await sweepSelectsForCoverage(page, { delayedRevealProbe: true })
  expect(result.delayedReveal).toBe(true)
  expect(result.stateElementsVisited).toBeLessThanOrEqual(10)
})

test('a dial sweep expands each changed DOM subtree only once per state', async ({ page }) => {
  await page.goto('/preview.html')
  await settleCoveragePage(page)
  const size = await page.evaluate(() => {
    const frame = document.createElement('section')
    frame.dataset.frameId = 'synthetic-overlapping-changes'
    const select = document.createElement('select')
    select.add(new Option('off', 'off'))
    select.add(new Option('on', 'on'))
    frame.append(select)
    let parent: Element = frame
    const branches: Element[] = [frame]
    for (let index = 0; index < 20; index++) {
      const branch = document.createElement('div')
      parent.append(branch)
      branches.push(branch)
      parent = branch
    }
    for (let index = 0; index < 200; index++) parent.append(document.createElement('span'))
    select.addEventListener('change', () => {
      for (const branch of branches) branch.setAttribute('data-state', select.value)
    })
    document.body.replaceChildren(frame)
    const probe = { expanded: 0 }
    ;(window as Window & { __coverageExpansionProbe?: typeof probe }).__coverageExpansionProbe = probe
    const original = Element.prototype.querySelectorAll
    Element.prototype.querySelectorAll = function(selector: string) {
      const result = original.call(this, selector)
      if (selector === '*' && (this === frame || frame.contains(this))) probe.expanded += result.length
      return result
    } as typeof original
    return frame.querySelectorAll('*').length
  })
  await page.evaluate(() => { (window as Window & { __coverageExpansionProbe: { expanded: number } }).__coverageExpansionProbe.expanded = 0 })
  await sweepSelectsForCoverage(page)
  const expanded = await page.evaluate(() => (window as Window & { __coverageExpansionProbe: { expanded: number } }).__coverageExpansionProbe.expanded)
  // Each of the two values still gets a complete state scan. A changed
  // descendant already inside its specimen must not expand that tree again.
  expect(expanded).toBe(2 * size)
})

test('coverage preserves hidden leaves, shared ancestors, references and delayed portals', async ({ page }) => {
  await page.goto('/preview.html')
  await settleCoveragePage(page)
  await page.evaluate(async () => {
    const { coverageRegistry } = await import('/src/preview/coverage-registry.ts')
    const reference = (file: string, name: string): unknown => coverageRegistry.find(entry => entry.file === file)!.exports[name]
    const shared = { type: reference('panels/Workbench.tsx', 'Workbench'), return: null, child: null }
    const attach = (element: Element, type: unknown, parent: unknown = shared): void => {
      Object.assign(element, { __reactFiber$coverageControl: { type: element.tagName.toLowerCase(), stateNode: element, return: { type, return: parent, child: null }, child: null } })
    }
    const frame = document.createElement('section')
    frame.dataset.frameId = 'synthetic-coverage-controls'
    const hidden = document.createElement('span')
    hidden.hidden = true
    hidden.textContent = 'Hidden leaf'
    attach(hidden, reference('components/AdjacentTranscript.tsx', 'AdjacentTranscript'))
    const visible = document.createElement('span')
    visible.textContent = 'Visible sibling'
    // This function has the real export's name, but none of its identity.
    attach(visible, function AdjacentTranscript() {})
    const select = document.createElement('select')
    select.add(new Option('off', 'off'))
    select.add(new Option('on', 'on'))
    frame.append(hidden, visible, select)
    const portal = document.createElement('aside')
    portal.textContent = 'Portal leaf'
    attach(portal, reference('components/Items.tsx', 'ReadOnlyTranscript'))
    select.addEventListener('change', () => {
      if (select.value !== 'on') return
      queueMicrotask(() => requestAnimationFrame(() => requestAnimationFrame(() => {
        const delayedPortal = document.createElement('aside')
        delayedPortal.textContent = 'Delayed portal leaf'
        attach(delayedPortal, reference('components/PhoneSettings.tsx', 'PhoneAsk'))
        document.body.append(delayedPortal)
      })))
    })
    document.body.replaceChildren(frame, portal)
  })
  const initial = await collectCoverage(page)
  expect(initial.covered).toContain('panels/Workbench.tsx#Workbench')
  expect(initial.covered).toContain('components/Items.tsx#ReadOnlyTranscript')
  expect(initial.covered).not.toContain('components/AdjacentTranscript.tsx#AdjacentTranscript')
  expect(initial.covered).not.toContain('components/PhoneSettings.tsx#PhoneAsk')
  const sweep = await sweepSelectsForCoverage(page)
  expect(sweep.covered).toEqual(expect.arrayContaining([
    'panels/Workbench.tsx#Workbench',
    'components/Items.tsx#ReadOnlyTranscript',
    'components/PhoneSettings.tsx#PhoneAsk',
  ]))
  expect(sweep.covered).not.toContain('components/AdjacentTranscript.tsx#AdjacentTranscript')
})

test('coverage does not spend visibility probes on unrelated DOM leaves', async ({ page }) => {
  await page.goto('/preview.html?frame-wall=conversation')
  await expect(page.locator('[data-slot="composer"]:visible')).toBeVisible()
  const before = await collectCoverage(page)
  await page.evaluate(() => {
    const island = document.createElement('div'); island.id = 'coverage-unrelated-dom'
    for (let i = 0; i < 1000; i++) { const leaf = document.createElement('span'); leaf.textContent = 'Synthetic'; island.append(leaf) }
    document.body.append(island)
    const original = Element.prototype.checkVisibility
    const probe = { original, calls: 0 }
      ; (window as Window & { __coverageCostProbe?: typeof probe }).__coverageCostProbe = probe
    Element.prototype.checkVisibility = function(options) {
      if (this === island || island.contains(this)) probe.calls++
      return original.call(this, options)
    }
  })
  try {
    const after = await collectCoverage(page)
    expect([...after.covered].sort()).toEqual([...before.covered].sort())
    expect(await page.evaluate(() => (window as Window & { __coverageCostProbe: { calls: number } }).__coverageCostProbe.calls)).toBe(0)
  } finally {
    await page.evaluate(() => {
      const probe = (window as Window & { __coverageCostProbe: { original: typeof Element.prototype.checkVisibility } }).__coverageCostProbe
      Element.prototype.checkVisibility = probe.original
      document.getElementById('coverage-unrelated-dom')?.remove()
    })
  }
})

test('a published destination bar credits only its active visible registration', async ({ page }) => {
  await page.goto('/preview.html?frame-wall=library')
  await expect(page.locator('[data-slot="top-bar"]:visible h1')).toHaveText('Customize')
  await expect(page.locator('[data-slot="top-bar"]:visible [data-topbar-title]')).toHaveCount(0)
  const before = await collectCoverage(page)
  expect(before.covered).toContain('panels/destination-page.tsx#DestinationBar')
  expect(before.covered).toContain('panels/library-bar.tsx#LibraryBar')
  await page.locator('[data-page-destination="library"]').evaluate(node => { (node as HTMLElement).style.opacity = '0' })
  // What the page puts in the bar is still the page's, and is seen there: only the two together put it out of sight.
  expect((await collectCoverage(page)).covered).toContain('panels/library-bar.tsx#LibraryBar')
  await page.locator('[data-slot="top-bar"]:visible').locator('[data-topbar="name"], [data-topbar="views"], [data-topbar="acts"]')
    .evaluateAll(nodes => nodes.forEach(node => { (node as HTMLElement).style.opacity = '0' }))
  const hidden = await collectCoverage(page)
  expect(hidden.covered).not.toContain('panels/destination-page.tsx#DestinationBar')
  expect(hidden.covered).not.toContain('panels/library-bar.tsx#LibraryBar')
})

test('the issue picker preview shows the searchable reference list', async ({ page }) => {
  await page.goto('/preview.html')
  await page.getByLabel('coverage state').selectOption('issue picker')
  const dialog = page.getByRole('dialog', { name: 'Issue or pull request', exact: true })
  const search = dialog.getByRole('combobox')
  await expect(search).toBeFocused()
  await expect(dialog.getByRole('option')).toHaveCount(3)
  await search.fill('review progress')
  const row = dialog.getByRole('option', { name: /Show review progress/ })
  await expect(dialog.getByRole('option')).toHaveCount(1)
  expect((await collectCoverage(page)).covered).toContain('components/ContextReferencePicker.tsx#ContextReferencePicker')
  await search.press('ArrowDown')
  await expect(row).toHaveAttribute('aria-selected', 'true')
  await search.press('Enter')
  await expect(dialog).toBeHidden()
  const attached = page.getByLabel('Attached reference')
  await expect(attached).toContainText('#37 Show review progress in the conversation')
  await expect(attached).toContainText('https://github.com/acme/widgets/pull/37')
  await expect(page.getByRole('textbox', { name: 'Message' })).toBeFocused()
  await page.getByLabel('coverage state').selectOption('off')
  await page.getByLabel('coverage state').selectOption('issue picker')
  await dialog.getByRole('combobox').press('Escape')
  await expect(dialog).toBeHidden()
})

test('the read-only transcript preview mounts both reader components', async ({ page }) => {
  await page.goto('/preview.html')
  const specimen = page.locator('[data-frame-id="coverage-adjacent-transcript"]')
  await expect(specimen.locator('[data-transcript]')).toContainText('worktree list')
  await expect(specimen.locator('textarea')).toHaveCount(0)
  const result = await collectCoverage(page)
  expect(result.covered).toEqual(expect.arrayContaining([
    'components/AdjacentTranscript.tsx#AdjacentTranscript',
    'components/Items.tsx#ReadOnlyTranscript',
  ]))
})

test('the usage history preview shows a dated unverified reading through its card', async ({ page }) => {
  await page.goto('/preview.html?frames=coverage-usage-history')
  const frame = page.locator('[data-frame-id="coverage-usage-history"]')
  await expect(frame).toContainText('Earlier saved reading')
  await expect(frame).toContainText('account unverified')
  await expect(frame).toContainText('Window 1 (300 min): 40% used')
  await expect(frame).toContainText('Earlier balance: 42 USD')
  await expect(frame).toContainText('Refresh failed')
  // The registry is a dev-server module; the built preview still checks the visible card above.
  if (process.env.UI_SYSTEM_SERVER !== 'static') {
    expect((await collectCoverage(page)).covered).toEqual(expect.arrayContaining([
      'components/usage/shared.tsx#Card',
      'components/usage/shared.tsx#HistoricalReading',
    ]))
  }
})

test('the Access fold preview says whether a limit is held or only asked, leaves a seat\'s alone, and offers to limit a conversation nothing limits', async ({ page }) => {
  await page.goto('/preview.html?frames=coverage-access-fold')
  const frame = page.locator('[data-frame-id="coverage-access-fold"]')
  const held = frame.getByRole('button', { name: 'Access · Can change files in one folder · Held', exact: true })
  const asked = frame.getByRole('button', { name: 'Access · Can change files in one folder · Asked, not held', exact: true })
  const seat = frame.getByRole('button', { name: 'Access · Can change files in one folder', exact: true })
  // The preview chat's own permission word, as its message box says it.
  const none = frame.getByRole('button', { name: 'Access · When it asks', exact: true })
  await expect(held).toBeVisible()
  await expect(asked).toBeVisible()
  await expect(seat).toBeVisible()
  await expect(none).toBeVisible()
  await held.click()
  await expect(frame.getByRole('switch', { name: 'Limit what this conversation may change', exact: true })).toBeChecked()
  await expect(frame).toContainText('Turning this off removes this folder for this agent.')
  await expect(frame).toContainText('Temporary folders stay writable.')
  await asked.click()
  await expect(frame).toContainText('does not report which folders it may change')
  await seat.click()
  await expect(frame).toContainText('Set when this agent was seated. Change them where it was seated.')
  // A seat's limits are shown, never offered: every switch in its fold is off the table.
  const seatFold = frame.locator('[data-slot="tool-fold"]').nth(2)
  for (const one of await seatFold.getByRole('switch').all()) await expect(one).toBeDisabled()
  // A conversation nothing limits offers one switch, off and free to turn, and lists no folder until it is on.
  await none.click()
  const noneFold = frame.locator('[data-slot="tool-fold"]').nth(3)
  await expect(noneFold.getByRole('switch')).toHaveCount(1)
  await expect(noneFold.getByRole('switch', { name: 'Limit what this conversation may change', exact: true })).not.toBeChecked()
  await expect(noneFold.getByRole('switch', { name: 'Limit what this conversation may change', exact: true })).toBeEnabled()
  // The rail's width, not the page's: nothing in a fold reaches past the card it sits in.
  expect(await frame.getByTestId('access-fold-rail').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
  // The registry is a dev-server module; the built preview still checks the visible fold above.
  if (process.env.UI_SYSTEM_SERVER !== 'static') {
    expect((await collectCoverage(page)).covered).toContain('components/AccessFold.tsx#AccessFold')
  }
})

test.describe('preview coverage', () => {
  test('Seat browsers preview live pages and Seats with nothing open', async ({ page }) => {
    await page.goto('/preview.html?tile-browsers')
    const live = page.locator('[data-frame-id="side-by-side-browsers"]')
    await expect(live.frameLocator('iframe').first().getByRole('heading', { name: 'The daily planner' })).toBeVisible()
    await expect(live.frameLocator('iframe').nth(1).getByRole('heading', { name: 'The reading shelf' })).toBeVisible()
    const mixed = page.locator('[data-frame-id="side-by-side-browsers-empty"]')
    await expect(mixed.locator('iframe')).toHaveCount(2)
    await expect(mixed.getByText('Nothing open yet', { exact: true })).toHaveCount(2)
    await expect(mixed.getByText('Pages the runtime opens appear here.', { exact: true })).toHaveCount(2)
    expect((await collectCoverage(page)).covered).toContain('components/SeatBrowser.tsx#SeatBrowser')
  })

  test('the in-page inventory keeps an acronym-led React component', async ({ page }) => {
    await page.goto('/preview.html')
    const included = await page.evaluate(async () => {
      const { isVisualComponentExport } = await import('/src/preview/coverage-registry.ts')
      return isVisualComponentExport('URLPane', () => null)
    })
    expect(included).toBe(true)
  })

  test('the in-page inventory leaves an animated icon drawing out, as it does an icon', async ({ page }) => {
    await page.goto('/preview.html')
    const included = await page.evaluate(async () => {
      const { isVisualComponentExport } = await import('/src/preview/coverage-registry.ts')
      return [isVisualComponentExport('BellGlyph', () => null), isVisualComponentExport('BellIcon', () => null)]
    })
    expect(included).toEqual([false, false])
  })

  test('the coverage sweep settles a dial whose visible content follows an effect', async ({ page }) => {
    await page.goto('/preview.html')
    const result = await sweepSelectsForCoverage(page, { delayedRevealProbe: true })
    expect(result.delayedReveal).toBe(true)
  })

  {

    for (const [item0, [property, value]] of ([['display', 'none'], ['opacity', '0']] as const).entries()) test(`a hidden or transparent preview wrapper earns no component coverage [item ${[item0].join('-')}]`, async ({ page }) => {

      await page.goto('/preview.html')
      await page.locator('html').evaluate((node, style) => { ; (node as HTMLElement).style[style.property] = style.value }, { property, value })
      expect(await collectCoverage(page), `${property}: ${value}`).toMatchObject({ covered: [] })
      expect((await sweepSelectsForCoverage(page, { delayedRevealProbe: true })).covered, `${property}: ${value} dial sweep`).toEqual([])


    })
  }

  test('preview shows a counted host approval notice as desk data', async ({ page }) => {
    await page.goto('/preview.html?lead-chat=lead')
    const frame = page.locator('[data-frame-id="lead-host-notice"]')
    await expect(frame.getByRole('article', { name: 'Desk', exact: true })).toHaveText('Allowed under your rule for this goal: /workspace/demo/src/panel.tsx · 3 times')
  })

  test('preview shows a trigger-opened goal as the event and quotes the words as plain text', async ({ page }) => {
    await page.goto('/preview.html?lead-chat=lead')
    const notice = page.locator('[data-frame-id="lead-trigger-notice"] [data-slot="lead-trigger"]')
    await expect(notice.getByRole('button', { name: 'Request on pull request #12 from a collaborator (write access)' })).toBeVisible()
    await expect(notice.locator('[data-lead-trigger-words]')).toHaveText('\u201cCan the Lead look at the failing checkout test?\u201d')
  })

  test('preview shows the three board-tool permission card states and fills only Allow once', async ({ page }) => {
    await page.goto('/preview.html?board-tool-approvals')
    const session = page.locator('[data-frame-id="board-tool-approval-always"] [data-slot="approval-card"]')
    const permanent = page.locator('[data-frame-id="board-tool-approval-permanent"] [data-slot="approval-card"]')
    const none = page.locator('[data-frame-id="board-tool-approval-setting"] [data-slot="approval-card"]')
    const guidance = "To always allow, turn on permanent tool approval in Gemini CLI's settings."

    await expect(session).toContainText("Gemini CLI wants to use HarnessDesk's board to list the board's work items.")
    await expect(session).toContainText("HarnessDesk can't confirm which server is asking.")
    await expect(session).not.toContainText('list_intents')
    // The card draws the refusal first and the plain yes last, and only those two answer to a number: a grant takes a press of its own.
    await expect(session.locator('button')).toHaveText(['Decline1', 'Decline with a reason…', 'Allow all server tools for this session', 'Allow for this session', 'Allow once2'])
    await expect(session.getByRole('button', { name: 'Allow all server tools for this session' })).toHaveAttribute('data-variant', 'secondary')
    await expect(session.getByRole('button', { name: 'Allow for this session' })).toHaveAttribute('data-variant', 'secondary')
    await expect(session.getByRole('button', { name: 'Allow once' })).toHaveAttribute('data-variant', 'default')
    await expect(session.getByRole('button', { name: 'Allow for this session' })).toHaveAttribute('title', 'Allows this tool for the rest of this session.')
    // Every grant on offer ends with the session, so the card says how to turn on a lasting one.
    await expect(session).toContainText(guidance)

    await expect(permanent.locator('button')).toHaveText(['Decline1', 'Decline with a reason…', 'Allow all server tools for this session', 'Allow for this session', 'Allow tool for all future sessions', 'Allow once2'])
    await expect(permanent.getByRole('button', { name: 'Allow tool for all future sessions' })).toHaveAttribute('data-variant', 'secondary')
    await expect(permanent.getByRole('button', { name: 'Allow once' })).toHaveAttribute('data-variant', 'default')
    await expect(permanent).not.toContainText('To always allow')

    await expect(none).toContainText(guidance)
    await expect(none).not.toContainText('security.enablePermanentToolApproval')
    await expect(none.locator('[data-slot="approval-reason"]')).toHaveAttribute('title', 'security.enablePermanentToolApproval')
    await expect(none.getByRole('button', { name: 'Allow for this session' })).toHaveCount(0)
    await expect(none.locator('button')).toHaveText(['Decline1', 'Decline with a reason…', 'Allow once2'])

    await page.goto('/design.html')
    await page.getByRole('button', { name: 'Dialog · ConfirmDialog', exact: true }).click()
    await page.getByRole('button', { name: 'Approval · board tool', exact: true }).click()
    await expect(page.locator('[data-catalog-case="board-tool-approval-always"]')).toContainText('Allow for this session')
    await expect(page.locator('[data-catalog-case="board-tool-approval-permanent"]')).toContainText('Allow tool for all future sessions')
    await expect(page.locator('[data-catalog-case="board-tool-approval-setting"]')).toContainText(guidance)
  })

  /**
   * A dial's own dialog is `position: fixed`, so mounting one unconditionally
   * — the mistake `ShapeEditor` and `AuthorDialog` ("Library — writing a
   * skill") both made — does not merely sit in its own frame the way an
   * inline component would: it stays pinned to the viewport as the page
   * scrolls, so every screenshot of the page shows it sitting over whatever
   * else is on screen. Settings, Agents and Dashboard are retained main
   * destinations in their own bounded App specimens. Dialog dials default
   * to off; an open first-run boundary must remain confined to its frame.
   */
  test('a fresh load opens no dialog that is not confined to its own frame', async ({ page }) => {
    await page.goto('/preview.html')
    await page.waitForTimeout(1200)
    const unconfined = await page.evaluate(() => {
      const isConfined = (node: Element | null): boolean => {
        for (let el = node; el && el !== document.body; el = el.parentElement) {
          if (el instanceof HTMLElement && el.style.transform) return true
        }
        return false
      }
      return [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')]
        .filter((node) => !isConfined(node))
        .map((node) => node.getAttribute('aria-label') ?? node.querySelector('h1,h2,[data-slot="dialog-title"]')?.textContent ?? '(untitled)')
    })
    expect(unconfined, `Dialog(s) open on a fresh load, uncontained, that would cover the page as it scrolls: ${unconfined.join(', ')}`).toEqual([])
  })
})


for (const theme of ['light', 'dark'] as const) {
  test(`History uses the landed hide and delete controls in ${theme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme })
    await page.goto('/preview.html?history=rows')
    const frame = page.locator('[data-frame-id="history-rows"]')
    await frame.getByRole('button', { name: 'Trace the slow startup actions', exact: true }).click()
    await expect(page.getByRole('menuitem', { name: 'Hide from HarnessDesk', exact: true })).toBeVisible()
    await page.getByRole('menuitem', { name: 'Delete everywhere…', exact: true }).click()
    const dialog = page.getByRole('alertdialog', { name: 'Delete "Trace the slow startup" everywhere?' })
    await expect(dialog.getByRole('button', { name: 'Move to Trash' })).toBeVisible()
    await dialog.getByRole('button', { name: 'Keep', exact: true }).click()
    await frame.getByRole('button', { name: 'Fix the project picker actions', exact: true }).click()
    const deletion = page.getByRole('menuitem', { name: /^Delete everywhere…(?:\s|$)/ })
    await expect(deletion).toHaveAttribute('aria-disabled', 'true')
    await expect(deletion).toHaveAttribute('title', 'Beta erases it for good, so delete it there')
  })
}

// Each required gateway component has a scene that checks its visible React
// reference. All scenes still render, including all record filters and no pin.
const gitGatewayScenes = [
  ['push'],
  ['steer'],
  ['branch'],
  ['merged'],
  ['bypass'],
  ['pr-record', 'GitRecordRows', 'PullRequestRecord'],
  ['project-all', 'ProjectGitRecord'],
  ['project-outside'],
  ['project-refused'],
  ['project-empty'],
  ['settings', 'GitWriteSettings'],
  ['override', 'ProjectGitWrites'],
  ['outside-head', 'OutsideHeadBanner'],
  ['rewrite'],
] as const

for (const theme of ['light', 'dark'] as const) {
  for (const [scene, ...components] of gitGatewayScenes) {
    test(`git gateway components render in preview: ${scene} in ${theme}`, async ({ page }) => {
      const errors: string[] = []
      page.on('pageerror', error => errors.push(error.message))
      await page.goto(`/preview.html?git-gateway=${scene}&theme=${theme}`)
      await expect(page.locator(`[data-frame-id="git-gateway-${scene}"]`)).toBeVisible()
      await settleCoveragePage(page)
      if (components.length > 0) {
        const { covered } = await collectCoverage(page)
        for (const component of components) expect(covered).toContain(`components/GitRecord.tsx#${component}`)
      }
      expect(errors).toEqual([])
    })
  }
}

test('git gateway catalogue fixture preserves the explorer root', async ({ page }) => {
  await page.goto('/design.html?view=team-start')
  await expect(page.getByRole('heading', { name: 'New Team', exact: true, level: 1 })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Picker', exact: true })).toBeVisible()
  await page.getByRole('navigation').getByRole('button', { name: 'Git gateway', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Git gateway', exact: true, level: 1 })).toBeVisible()
  await expect(page.locator('[data-slot="approval-card"]')).toHaveCount(2)
  await expect(page.locator('[data-frame-id="coverage-retained-components"]')).toHaveCount(0)
})

test('retained Lead and phone states earn visible preview coverage', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto('/preview.html')
  await page.getByRole('combobox', { name: 'saved component state', exact: true }).selectOption('recorded')
  await expect(page.getByRole('alertdialog', { name: 'Allow this phone?', exact: true })).toBeVisible()
  await settleCoveragePage(page)
  const { covered } = await collectCoverage(page)
  for (const component of ['LeadAway.tsx#LeadAway', 'LeadCheck.tsx#LeadCheck', 'LeadControls.tsx#LeadStatusPanel', 'PhoneSettings.tsx#PhoneAsk', 'PhoneSettings.tsx#PhoneSettingsSection']) expect(covered).toContain(`components/${component}`)
  expect(errors).toEqual([])
})
