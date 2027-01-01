import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'

test.use({ screenshot: 'off', trace: 'off', video: 'off' })
const scenes = ['pending-plan', 'result-person-gate', 'following', 'handback-running', 'push-card', 'branch-released', 'branch-rewritten', 'handback-limit', 'settings-triggers', 'autonomy-proposal', 'autonomy-proposal-words', 'settings-autonomy', 'settings-memory'] as const
for (const theme of ['light', 'dark']) for (const scene of scenes) test(`Lead synthetic ${scene} in ${theme}`, async ({ page }, info) => {
  await page.setViewportSize({ width: 1100, height: 980 })
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' || new URL(route.request().url()).hostname === 'localhost' ? route.continue() : route.abort())
  await page.goto(`/preview.html?lead-synthetic=${scene}&theme=${theme}`)
  const frame = page.locator(`[data-frame-id="lead-${scene}"]`)
  await expect(frame).toBeVisible()
  if (scene === 'settings-triggers') {
    await page.getByText('A goal opens when', { exact: true }).scrollIntoViewIfNeeded()
    await expect(page.getByRole('button', { name: 'Checks failed on acme/widgets' })).toBeVisible()
  } else if (scene === 'pending-plan') await expect(frame.locator('[data-slot="lead-plan-flow"]')).toBeVisible()
  else if (scene === 'result-person-gate' || scene === 'push-card') {
    const publication = frame.getByRole('button', { name: 'Publication options' })
    await expect(publication).toHaveAttribute('aria-expanded', 'false')
    await publication.click()
    await expect(frame.getByRole('button', { name: 'Accept and open PR', exact: true })).toBeVisible()
    await publication.click()
  }
  else if (scene.startsWith('branch-')) await expect(frame.getByRole('button', { name: 'Take the branch back', exact: true })).toBeVisible()
  else if (scene === 'handback-running') {
    const card = frame.getByRole('region', { name: 'Tracked pull request' })
    await expect(card).toContainText('Browser tests')
    await expect(card).toContainText('Keyboard navigation')
    await expect(card.getByRole('button', { name: 'View checks' })).toBeVisible()
    await expect(card.getByRole('button', { name: 'Open repair Team' })).toBeVisible()
    await expect(card.locator('[data-slot="lead-live-line"]')).toHaveText('Repairing checks · round 2')
  }
  else if (scene === 'handback-limit') await expect(frame.locator('[data-lead-card="handback-limit"]')).toContainText('Automatic repairs reached their limit')
  else if (scene === 'autonomy-proposal') {
    const cards = frame.locator('[data-slot="lead-settings-proposals"]')
    await expect(cards).toContainText('Say when its work changes: Do it → Just note it')
    await expect(cards).toContainText('Takes effect at once')
    await expect(cards.getByRole('button', { name: 'Apply', exact: true })).toHaveCount(2)
    // The card sits inside the thread, under the reply's text: same left edge, never past the right.
    const thread = frame.getByRole('region', { name: / thread$/ })
    const [card, region, reply] = await Promise.all([cards.boundingBox(), thread.boundingBox(), frame.getByText('Those are settings, not notes').boundingBox()])
    expect(card && region && reply && Math.abs(card.x - reply.x) <= 1 && card.x + card.width <= region.x + region.width).toBe(true)
    // An added line shows the words the section will hold, the line marked as the append it is (#2152).
    await expect(cards.getByLabel('What changes in How to talk to me')).toContainText('+ Lead every report with the conclusion.')
  }
  else if (scene === 'settings-autonomy') {
    await frame.getByRole('button', { name: 'How Dex works with you', exact: true }).click()
    // A first change can be rolled back: the shipped words close the section's history, with Restore (#2152).
    await frame.getByRole('button', { name: 'Edit', exact: true }).first().click()
    const versions = page.getByRole('dialog').getByLabel('Versions of How to talk to me')
    await expect(versions.locator('[data-slot="row"]').filter({ hasText: 'Shipped words' }).getByRole('button', { name: 'Restore', exact: true })).toBeVisible()
    await page.getByRole('dialog').screenshot({ path: join(process.env.LEAD_D_FRAMES_DIR ?? info.outputPath('frames'), `settings-rules-dialog-${theme}.png`), animations: 'disabled' })
    await page.keyboard.press('Escape')
    await frame.getByRole('region', { name: 'Recent changes' }).scrollIntoViewIfNeeded()
  }
  else if (scene === 'settings-memory') {
    // After Forget, history says what was forgotten and what each change did (#2152).
    const forgot = frame.locator('[data-slot="row"]').filter({ hasText: '1 forgotten' })
    await forgot.scrollIntoViewIfNeeded()
    await expect(forgot).toBeVisible()
    await expect(frame.locator('[data-slot="row"]').filter({ hasText: 'Forgotten' }).filter({ hasText: '1 added' })).toBeVisible()
    await expect(frame).not.toContainText('no change')
  }
  else if (scene === 'autonomy-proposal-words') {
    const cards = frame.locator('[data-slot="lead-settings-proposals"]')
    const row = cards.locator('[data-slot="row"]')
    await expect(row).toHaveCount(1)
    // The section's new words sit inside the row Apply answers, never loose after the list.
    const words = row.getByLabel('What changes in What counts as done')
    await expect(words).toContainText('+ Done means every check run is green and the person reviewed it.')
    await expect(row.getByRole('button', { name: 'Apply', exact: true })).toBeVisible()
    const [card, box, inside, title, apply, reply] = await Promise.all([cards.boundingBox(), row.boundingBox(), words.boundingBox(), row.locator('[data-slot="row-title"]').boundingBox(),
      row.getByRole('button', { name: 'Apply', exact: true }).boundingBox(), frame.getByText('I proposed new words for that section').boundingBox()])
    expect(card && reply && Math.abs(card.x - reply.x) <= 1).toBe(true)
    // The words' plate starts on the row's text edge, keeps inside the row, and stops short of the row's buttons.
    expect(box && inside && title && apply && Math.abs(inside.x - title.x) <= 1 && inside.y >= box.y && inside.y + inside.height <= box.y + box.height + 1 && inside.x + inside.width < apply.x).toBe(true)
  }
  else await expect(frame.locator('[data-slot="lead-pr-status"]')).toContainText('#12')
  expect(await frame.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true)
  const directory = process.env.LEAD_D_FRAMES_DIR ?? info.outputPath('frames')
  await mkdir(directory, { recursive: true })
  await frame.screenshot({ path: join(directory, `${scene}-${theme}.png`), animations: 'disabled' })
})

for (const theme of ['light', 'dark']) test(`Lead plan and four-action result wrap at a narrow short viewport in ${theme}`, async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 540 })
  for (const scene of ['pending-plan', 'result-person-gate']) {
    await page.goto(`/preview.html?lead-synthetic=${scene}&theme=${theme}`)
    const frame = page.locator(`[data-frame-id="lead-${scene}"]`)
    await expect(frame).toBeVisible()
    expect(await frame.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true)
    if (scene === 'result-person-gate') await frame.getByRole('button', { name: 'Publication options' }).click()
    const action = frame.getByRole('button', { name: scene === 'pending-plan' ? 'Approve' : 'Accept and open PR', exact: true })
    await expect(action).toBeVisible()
    expect(await action.evaluate(node => { const box = node.getBoundingClientRect(); return box.left >= 0 && box.right <= innerWidth })).toBe(true)
  }
})

for (const theme of ['light', 'dark']) test(`an unavailable Lead has one runtime reason and no retry in ${theme}`, async ({ page }, info) => {
  await page.goto(`/preview.html?lead-synthetic=runtime-unavailable&theme=${theme}`)
  const frame = page.locator('[data-frame-id="lead-runtime-unavailable"]')
  await expect(frame.getByText("Lead can't start here: no runtime on this desk keeps its network blocked by the permission model.")).toHaveCount(1)
  await expect(frame.getByText("This app's runtime (Node 24.19.0) rejected the Lead flags (exit 9).", { exact: true })).toHaveCount(1)
  await expect(frame.getByRole('textbox', { name: 'Goal or message' })).toBeDisabled()
  await expect(frame.getByRole('button', { name: 'Send', exact: true })).toBeDisabled()
  await expect(frame.getByRole('alert')).toHaveCount(0)
  await expect(frame.getByRole('button', { name: 'Resume', exact: true })).toHaveCount(0)
  await frame.screenshot({ path: info.outputPath(`runtime-unavailable-${theme}.png`), animations: 'disabled' })
})

for (const theme of ['light', 'dark']) test(`the Lead's rail is one list of work, there while there is some, in ${theme}`, async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/preview.html?lead-synthetic=app-shell&theme=${theme}`)
  const frame = page.locator('[data-frame-id="lead-app-shell"]')
  const rail = frame.locator('[data-frame-region="rail"]')
  await expect(frame.locator('[data-slot="fixed-shell"]')).toHaveAttribute('data-rail-open', 'true')
  // The plan in hand is one row of the list, under what it waits on: not a card for each of its parts.
  await expect(rail.getByRole('region', { name: 'Needs you' })).toContainText('Approve the plan')
  for (const label of ['Goal', 'Plan', 'Workers', 'Limits']) await expect(rail.getByRole('region', { name: label, exact: true })).toHaveCount(0)
  await expect(frame.getByText('Up to 16 rounds · demo', { exact: true })).toBeVisible()
  await expect(frame.getByRole('form', { name: 'Lead composer' })).not.toContainText('Up to')
  await frame.getByRole('button', { name: 'Toggle rail' }).click()
  await expect(frame.locator('[data-slot="fixed-shell"]')).toHaveAttribute('data-rail-open', 'false')
  await frame.getByRole('button', { name: 'Toggle rail' }).click()
  await frame.screenshot({ path: info.outputPath(`app-shell-rail-${theme}.png`), animations: 'disabled' })
  // With nothing in hand there is no list, and no button for one.
  await page.goto(`/preview.html?lead-synthetic=agent-home&lead-view=window&theme=${theme}`)
  await expect(page.getByText("Hi, I'm Dex", { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Toggle rail' })).toHaveCount(0)
})

for (const theme of ['light', 'dark']) test(`a capped Lead shows the limit on its plan, without a spend meter, in ${theme}`, async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/preview.html?lead-synthetic=app-shell-limited&theme=${theme}`)
  const frame = page.locator('[data-frame-id="lead-app-shell-limited"]')
  await expect(frame.getByText('Up to $5.00 · 4 rounds · demo', { exact: true })).toBeVisible()
  await expect(frame.getByRole('progressbar')).toHaveCount(0)
})

for (const theme of ['light', 'dark']) test(`finished work says what is shown, and only the desk's record is a tick, in ${theme}`, async ({ page }, info) => {
  for (const width of [1440, 420]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto(`/preview.html?lead-synthetic=work-proof&lead-view=window&theme=${theme}`)
    const card = page.locator('[data-lead-proof="work-1"]')
    await expect(card).toContainText('2 of 5 shown')
    await expect(card.locator('[data-proof="shown"]')).toHaveCount(2)
    const opinion = card.locator('[data-proof="opinion"]')
    await expect(opinion).toContainText('Beta: yes')
    await expect(opinion.locator('.lucide-circle-check')).toHaveCount(0)
    await expect(card.locator('[data-proof="missing"]').first().getByRole('button', { name: /^Check it/ })).toBeVisible()
    expect(await card.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true)
    if (width === 1440) await card.screenshot({ path: info.outputPath(`work-proof-${theme}.png`), animations: 'disabled' })
  }
})

for (const theme of ['light', 'dark']) test(`the agent that runs the Lead is named beside Send in ${theme}`, async ({ page }) => {
  await page.goto(`/preview.html?lead-synthetic=agent-home&lead-view=window&theme=${theme}`)
  const composer = page.getByRole('form', { name: 'Lead composer' })
  const chip = composer.getByRole('button', { name: 'Alpha Large' })
  await expect(chip).toHaveAttribute('title', 'Dex runs on Alpha')
  await chip.click()
  await expect(page.getByRole('menu')).toContainText('Use an API key…')
})

for (const theme of ['light', 'dark']) test(`#2168: What happened? is one click in the Lead's top bar, never under the rail, in ${theme}`, async ({ page }, info) => {
  // A window as narrow as the sitting's: the rail is drawn over the thread here, and it used to hold the Recap card.
  await page.setViewportSize({ width: 820, height: 640 })
  await page.goto(`/preview.html?lead-synthetic=app-shell&theme=${theme}`)
  const frame = page.locator('[data-frame-id="lead-app-shell"]')
  const recap = frame.getByRole('button', { name: 'What happened?', exact: true })
  await expect(recap).toBeVisible()
  await expect(frame.locator('[data-frame-region="rail"]').getByRole('button', { name: 'What happened?' })).toHaveCount(0)
  if (await frame.locator('[data-slot="fixed-shell"]').getAttribute('data-rail-open') !== 'true') await frame.getByRole('button', { name: 'Toggle rail' }).click()
  // With the rail open, nothing is drawn over the button: the point under its centre is the button itself.
  const box = (await recap.boundingBox())!
  expect(await page.evaluate(([x, y]) => !!document.elementFromPoint(x!, y!)?.closest('[data-lead-recap]'), [box.x + box.width / 2, box.y + box.height / 2])).toBe(true)
  const directory = process.env.LEAD_D_FRAMES_DIR ?? info.outputPath('frames')
  await mkdir(directory, { recursive: true })
  await frame.screenshot({ path: join(directory, `recap-top-bar-${theme}.png`), animations: 'disabled' })
})

test('the away card shows overflow items without spend', async ({ page }) => {
  await page.goto('/preview.html?lead-synthetic=away-digest&lead-view=window')
  const digest = page.locator('[data-slot="lead-away"]')
  await expect(digest.getByText('1 more not shown; dismissing clears them too', { exact: true })).toBeVisible()
  await expect(digest).not.toContainText('$1.20')
  await digest.getByRole('button', { name: 'Dismiss' }).click()
  await expect(digest).toHaveCount(0)
})

for (const width of [375, 1280]) test(`Lead review keeps the identity, status and actions reachable at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 820 })
  await page.goto('/preview.html?lead-synthetic=result-person-gate&lead-view=window')
  const header = page.locator('[data-slot="top-bar"]')
  const identity = header.locator('[data-topbar-title] button')
  const status = header.getByText('Needs you', { exact: true })
  await expect(identity.locator('[data-slot="lead-avatar"]')).toBeVisible()
  await expect(status).toBeVisible()
  const tools = header.locator('[data-topbar="tools"]')
  // A result that waits puts its Stop among the page's own acts, at every width.
  const stop = header.locator('[data-bar-act]').getByRole('button', { name: 'Stop goal', exact: true })
  await expect(stop).toBeInViewport({ ratio: 1 })
  await expect.poll(async () => {
    const [button, chip, actions] = await Promise.all([identity.boundingBox(), status.boundingBox(), tools.boundingBox()])
    return !!button && !!chip && !!actions && button.x + button.width <= chip.x + 1 && chip.x + chip.width <= actions.x + 1
  }).toBe(true)
  await identity.click()
  const menu = page.getByRole('menu')
  await expect(menu.getByText('Make the empty state keyboard accessible')).toBeVisible()
  await expect(menu.getByText('Checks passed', { exact: true })).toBeVisible()
  await expect(menu).not.toContainText(/Lead spent|workers reported|\$/)
  await expect(menu.getByRole('menuitem', { name: 'Open changes' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(identity).toBeFocused()
  await expect(page.locator('[data-slot="lead-run-strip"]')).toHaveCount(0)
  await stop.click()
  await expect(page.getByRole('alertdialog')).toBeVisible()
})

test('the Lead profile opens the reviewed patch in Changes', async ({ page }) => {
  await page.goto('/preview.html?lead-synthetic=result-person-gate&lead-view=window')
  await page.locator('[data-topbar-title] button').click()
  await page.getByRole('menuitem', { name: 'Open changes' }).click()
  await expect(page.getByText('EmptyState.tsx', { exact: true }).first()).toBeVisible()
  await expect(page.getByText('tabIndex', { exact: false }).first()).toBeVisible()
})

// The narrowest the page is drawn is 320px (the `narrow` scene); 1440px is a whole window.
for (const theme of ['light', 'dark']) test(`the Lead's message box cuts its model's name only when there is no room, in ${theme}`, async ({ page }) => {
  const composer = page.getByRole('form', { name: 'Lead composer' })
  const picker = composer.locator('[data-composer-track="agent"]')
  /** How much of a name is out of sight, and whether an ellipsis says so. */
  const read = (name: string) => picker.getByText(name, { exact: true }).evaluate(node => ({
    hidden: Math.max(node.scrollWidth - node.clientWidth,
      node.getBoundingClientRect().right - node.closest('[data-composer-track]')!.getBoundingClientRect().right),
    ellipsis: getComputedStyle(node).textOverflow,
  }))
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto(`/preview.html?lead-synthetic=agent-long-model&lead-view=window&theme=${theme}`)
    await expect(picker.getByText('GPT-6.2-Sol', { exact: true })).toBeVisible()
    expect((await read('Alpha')).hidden, `Alpha is whole at ${width}px`).toBeLessThanOrEqual(0.5)
    const { hidden } = await read('GPT-6.2-Sol')
    // A Linux machine draws the two names a few per cent wider than a Mac. At 320px they may lack that much, once they
    // have all the room up to Send.
    expect(hidden, `GPT-6.2-Sol is whole at ${width}px`).toBeLessThanOrEqual(width === 320 ? 6 : 0.5)
    if (hidden > 0.5) {
      const [track, send] = await Promise.all([picker.boundingBox(), composer.getByRole('button', { name: 'Send', exact: true }).boundingBox()])
      expect(send!.x - track!.x - track!.width, 'no room left before Send').toBeLessThanOrEqual(5)
    }
  }
  // A name no row this narrow could hold: cut with an ellipsis, inside the composer, and Send stays where it was.
  const long = 'GPT-6.2-Sol with a much longer name than this row can hold'
  await picker.getByText('GPT-6.2-Sol', { exact: true }).evaluate((node, text) => { node.textContent = text }, long)
  const cut = await read(long)
  expect(cut.hidden).toBeGreaterThan(1)
  expect(cut.ellipsis).toBe('ellipsis')
  // The agent's name is the short one and stays whole; shrunk along with the model's it read "A.".
  expect((await read('Alpha')).hidden, 'Alpha stays whole').toBeLessThanOrEqual(0.5)
  const [form, track, send] = await Promise.all([composer.boundingBox(), picker.boundingBox(), composer.getByRole('button', { name: 'Send', exact: true }).boundingBox()])
  expect(track!.x + track!.width).toBeLessThanOrEqual(send!.x)
  expect(send!.x + send!.width).toBeLessThanOrEqual(form!.x + form!.width)
  expect(await composer.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true)
})
