import { expect, test, type Page } from '@playwright/test'
import { closeTeamDetails, teamSeats } from './team-frame-actions'

/**
 * The UI consistency programme's rules, rendered and mutation-tested.
 *
 * Every rule below used to be enforced by reading, by a unit test of one
 * component, or by an audit category that only counts declarations in
 * source. None of that fails when a component edit changes what the browser
 * actually computes — the audit cannot see a token shadowed by a sheet it
 * never reads, and a unit test of one component cannot see two components
 * disagreeing. This file asks the running catalogue and `preview.html`'s real
 * screens the same nine questions #831's programme decided, and proves each
 * checker is not vacuous by breaking the rule with `page.addStyleTag` and
 * checking the same function reports it.
 *
 * A rule the real app violates is never weakened or skipped to pass it: the
 * violation is named, and either the app is fixed or the rule is scoped to
 * the deliberate difference (an interface's own choice, an owner question
 * still open). `docs/design.md` ("## The rules") documents the measured
 * values and which of those two happened, per rule.
 *
 * Selectors and driving techniques are reused from the specs already
 * exercising these surfaces — `row-height.spec.ts`'s token-probe and dial
 * helpers, `surface-focus.spec.ts`'s keyboard-focus fixture technique,
 * `visual-contracts.spec.ts`'s selection rig and account-menu flow, and
 * `sidebar-roles.spec.ts`'s row selector — rather than invented fresh; each
 * reuse is named where it happens. `taste.spec.ts`, `page-grammar.spec.ts`
 * and `header-title-floor.spec.ts` were read for how they drive the same
 * surfaces but did not have a check this file could reuse without repeating
 * it identically.
 */

/* --- shared helpers -------------------------------------------------------- */

/** The dials `preview.html` draws at its top (see `row-height.spec.ts`). */
const dial = (page: Page, label: string) =>
  page.locator('label').filter({ hasText: new RegExp(`^${label}`) }).locator('select').first()

const setPreviewDials = async (page: Page, theme: 'light' | 'dark', look: 'desk' | 'studio') => {
  await dial(page, 'theme').selectOption(theme)
  await dial(page, 'interface').selectOption(look)
  await expect
    .poll(() => page.evaluate(() => document.body.getAttribute('data-hd-interface') ?? 'desk'))
    .toBe(look)
}

const gotoPreview = async (page: Page) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto('/preview.html')
  await page.waitForSelector('[data-frame-id="sidebar-column"] [data-left-column] [data-left-row] [data-slot="sidebar-menu-button"]')
  await page.locator('[data-frame-id="settings-sheet"]').getByRole('navigation', { name: 'Settings navigation' })
    .locator('[aria-current="page"]').waitFor()
  await page.evaluate(async () => { await document.fonts.ready })
}

/** A CSS value resolved the way the browser resolves it, not read as text. */
const PROBE_HELPERS = `
  const probeHeight = (token) => {
    const el = document.body.appendChild(document.createElement('div'))
    el.style.cssText = 'position:absolute;visibility:hidden;height:var(' + token + ')'
    const value = Math.round(el.getBoundingClientRect().height)
    el.remove()
    return value
  }
  const probeFontFamily = (token) => {
    const el = document.body.appendChild(document.createElement('div'))
    el.style.cssText = 'position:absolute;visibility:hidden;font-family:var(' + token + ')'
    const value = getComputedStyle(el).fontFamily
    el.remove()
    return value
  }
  const probeColor = (decl) => {
    const el = document.body.appendChild(document.createElement('div'))
    el.style.cssText = 'position:absolute;visibility:hidden;' + decl
    const value = getComputedStyle(el).color
    el.remove()
    return value
  }
  const visible = (el) => {
    const r = el.getBoundingClientRect()
    if (r.width < 1 || r.height < 1) return false
    const c = getComputedStyle(el)
    return c.visibility !== 'hidden' && c.display !== 'none' && c.clipPath !== 'inset(50%)'
  }
`

/* ========================================================================
 * Rule: names
 *
 * `Text` elements with `data-role` and `PageHead`'s `page-title` keep their
 * own documented pair. Visible h1-h4 and `*-title` slots outside `Text` must
 * compute one of those same pairs; the checker does not guess a role from the
 * heading level or component. A readout is declared, never guessed from its
 * text: `ChartTitle`'s `figure` marks itself `data-figure` and is left to its
 * own role, while a title that merely reads as a number is still a name. A
 * `ListRow` title declares its role (`data-role`: navigation at `size="sm"`,
 * subject otherwise) and is measured against that pair like a `Text`. A
 * heading whose whole name is drawn by a `Text` inside it is measured through
 * that `Text`. The preview frame caption is excluded by `data-preview-caption`
 * because it labels the harness, not the product. `Text` readout roles and
 * group labels keep their own rule boundaries.
 *
 * The check runs against `/preview.html`'s mounted screens in every theme and
 * interface. Mutations prove it catches a bad role pair, an unclassified
 * heading and a bare numeric title, while permitting the marked preview
 * caption and a declared figure.
 */
const NAME_PAIRS: Record<string, { size: number; weight: number }> = {
  wordmark: { size: 20, weight: 580 },
  page: { size: 20, weight: 580 },
  section: { size: 16, weight: 580 },
  subject: { size: 14, weight: 400 },
  member: { size: 14, weight: 500 },
  row: { size: 13, weight: 400 },
  navigation: { size: 13, weight: 400 },
  muted: { size: 13, weight: 400 },
}

type NameFinding = {
  role: string
  text: string
  tag: string
  slot: string
  size: number
  weight: number
  reason: string
}

const namesViolations = (page: Page) =>
  page.evaluate((pairs) => {
    const out: NameFinding[] = []
    let measured = 0
    const roleNodes = [
      ...document.querySelectorAll('[data-slot="text"][data-role]'),
      ...document.querySelectorAll('[data-slot="page-title"]'),
      // A `ListRow` title declares the role it is drawn in (navigation at the
      // small size, subject otherwise), so it is read against that pair
      // exactly and not merely against "some name pair".
      ...document.querySelectorAll('[data-slot="list-row-title"][data-role]'),
    ]
    const checked = new Set<Element>()
    const visible = (el: Element) => {
      const html = el as HTMLElement
      const style = getComputedStyle(html)
      const rect = html.getBoundingClientRect()
      return (html.offsetParent !== null || style.position === 'fixed') &&
        style.visibility !== 'hidden' && style.display !== 'none' && style.clip !== 'rect(0px, 0px, 0px, 0px)' && style.clipPath !== 'inset(50%)' && rect.width >= 1 && rect.height >= 1
    }
    // A readout is declared, never guessed from its text: a title that
    // happens to be a number is still a name.
    const readout = (el: Element) => el.closest('[data-figure]') !== null
    const namePairs = Object.values(pairs as Record<string, { size: number; weight: number }>)
    for (const el of roleNodes) {
      const role = el.hasAttribute('data-slot') && el.getAttribute('data-slot') === 'page-title'
        ? 'page'
        : (el.getAttribute('data-role') ?? '')
      let wanted = (pairs as Record<string, { size: number; weight: number }>)[role]
      if (el.matches('[data-slot="list-row-title"][data-role="subject"]') && el.closest('[data-hd-table]')?.getAttribute('data-hd-table') === 'compact') {
        wanted = { size: 13, weight: 400 }
      }
      if (el.matches('[data-frame-region="rail"] [data-group-surface="tool"] [data-role="row"]')) {
        wanted = { size: 13, weight: 500 }
      }
      // A chat sender's name stands out from its message in semibold (#2624).
      if (el.matches('[data-slot="channel-sender"] [data-role="row"]')) {
        wanted = { size: 13, weight: 580 }
      }
      if (!wanted) continue
      if (!visible(el)) continue
      checked.add(el)
      measured += 1
      const cs = getComputedStyle(el)
      const size = Math.round(parseFloat(cs.fontSize))
      const weight = Number(cs.fontWeight)
      const text = ((el as HTMLElement).innerText ?? el.textContent ?? '').trim()
      if (size !== wanted.size || weight !== wanted.weight) out.push({
        role: `role ${role}`,
        text,
        tag: el.tagName.toLowerCase(),
        slot: el.getAttribute('data-slot') ?? '',
        size, weight, reason: `role ${role} wants ${wanted.size}/${wanted.weight}`,
      })
    }
    for (const el of document.querySelectorAll('h1, h2, h3, h4, [data-slot$="-title"]')) {
      if (checked.has(el) || el.closest('[data-slot="text"]') || el.closest('[data-preview-caption]')) continue
      // A rendered document's own headings are its content, sized by the prose
      // ladder in Markdown.module.css, not names the interface draws.
      if (el.closest('[data-slot="markdown"]')) continue
      // A heading whose whole name is drawn by a Text inside it (SectionHead's
      // band heading keeps its h2 and draws `section` inside) is measured
      // through that Text's own role above, not by the box around it.
      const inner = el.querySelector('[data-slot="text"][data-role]')
      if (inner && (inner.textContent ?? '').trim() === (el.textContent ?? '').trim()) continue
      const text = ((el as HTMLElement).innerText ?? el.textContent ?? '').trim()
      if (!text || readout(el) || !visible(el)) continue
      measured += 1
      const style = getComputedStyle(el)
      const size = Math.round(parseFloat(style.fontSize))
      const weight = Number(style.fontWeight)
      if (!namePairs.some((pair) => size === pair.size && weight === pair.weight)) out.push({
        role: 'heading/title',
        text,
        tag: el.tagName.toLowerCase(),
        slot: el.getAttribute('data-slot') ?? '',
        size,
        weight,
        reason: 'outside every name pair',
      })
    }
    return { out, measured }
  }, NAME_PAIRS)

test.describe('rule: names', () => {
  test('rule: names — a conversation with a folder and no turns keeps the page pair', async ({ page }) => {
    await page.goto('/preview.html?empty')
    await page.evaluate(async () => { await document.fonts.ready })
    const frame = page.locator('[data-frame-id="conversation-empty"]')
    await expect(frame.getByRole('button', { name: 'Start with a team…' })).toBeVisible()
    for (const theme of ['light', 'dark'] as const) {
      for (const look of ['desk', 'studio'] as const) {
        await setPreviewDials(page, theme, look)
        const { out, measured } = await namesViolations(page)
        expect(measured).toBeGreaterThan(0)
        expect(out).toEqual([])
      }
    }
  })

  test('rule: names — content names use 14/500 and one token restores 14/600', async ({ page }) => {
    // The dedicated specimen mounts the production MemberName even when a
    // Team opens on Overview, whose rows use the navigation role.
    await page.goto('/design.html?view=dialog')
    const names = page.locator('[data-catalog-case="member-name"] [data-role="member"]')
    await expect(names.first()).toBeVisible()
    for (const theme of ['light', 'dark'] as const) {
      await page.getByRole('radiogroup', { name: 'Theme', exact: true }).getByRole('radio', { name: theme, exact: true }).click()
      for (const look of ['desk', 'studio'] as const) {
        await page.evaluate(value => document.body.setAttribute('data-hd-interface', value), look)
        expect(await names.count()).toBeGreaterThan(0)
        expect(await names.evaluateAll(nodes => nodes.map(el => ({
          size: getComputedStyle(el).fontSize, weight: getComputedStyle(el).fontWeight,
        })))).toEqual(Array.from({ length: await names.count() }, () => ({ size: '14px', weight: '500' })))
      }
    }
    await page.addStyleTag({ content: 'body { --hd-member-weight: 600; }' })
    expect(await names.evaluateAll(nodes => nodes.map(el => getComputedStyle(el).fontWeight)))
      .toEqual(Array.from({ length: await names.count() }, () => '600'))
    const after = await namesViolations(page)
    expect(after.out.some(f => f.reason === 'role member wants 14/500' && f.weight === 600)).toBe(true)
    expect(after.out.every(f => f.role === 'role member')).toBe(true)
  })

  test('rule: names — channel senders follow the compact row pair', async ({ page }) => {
    await page.goto('/design.html?view=channel')
    const senders = page.locator('[data-channel="message"] [data-slot="channel-sender"] [data-role="row"]')
    await expect(senders.first()).toBeVisible()
    for (const theme of ['light', 'dark'] as const) {
      await page.getByRole('radiogroup', { name: 'Theme', exact: true }).getByRole('radio', { name: theme, exact: true }).click()
      for (const look of ['desk', 'studio'] as const) {
        await page.evaluate(value => document.body.setAttribute('data-hd-interface', value), look)
        expect(await senders.count()).toBeGreaterThan(0)
        expect(await senders.evaluateAll(nodes => nodes.map(el => ({
          size: getComputedStyle(el).fontSize, weight: getComputedStyle(el).fontWeight,
        })))).toEqual(Array.from({ length: await senders.count() }, () => ({ size: '13px', weight: '580' })))
      }
    }
  })

  test('rule: names — every name role computes its allowed size and weight, in every theme and interface', async ({ page }) => {
    await gotoPreview(page)
    const findings: NameFinding[] = []
    for (const theme of ['light', 'dark'] as const) {
      for (const look of ['desk', 'studio'] as const) {
        await setPreviewDials(page, theme, look)
        const { out, measured } = await namesViolations(page)
        // A check that measures nothing must fail, not pass by default.
        expect(measured, `${theme}/${look}: no name-role element was found`).toBeGreaterThan(0)
        for (const finding of out) findings.push({ ...finding, reason: `${theme}/${look}: ${finding.reason}` })
      }
    }
    expect(findings).toEqual([])
  })

  test('rule: names — the checker catches a name role pushed to 16px', async ({ page }) => {
    await gotoPreview(page)
    const before = await namesViolations(page)
    await page.addStyleTag({ content: '[data-slot="text"][data-role="row"] { font-size: 16px !important; }' })
    const after = await namesViolations(page)
    expect(after.out.length).toBeGreaterThan(before.out.length)
    expect(after.out.some((f) => f.size === 16 && f.weight === 400 && f.role === 'role row')).toBe(true)
  })

  test('rule: names — the checker catches section pushed to another pair', async ({ page }) => {
    await gotoPreview(page)
    const before = await namesViolations(page)
    await page.addStyleTag({ content: '[data-slot="text"][data-role="section"] { font-size: 13px !important; font-weight: 500 !important; }' })
    const after = await namesViolations(page)
    expect(after.out.length).toBeGreaterThan(before.out.length)
    expect(after.out.some((f) => f.reason.includes('role section wants 16/580'))).toBe(true)
  })

  test('rule: names — the checker catches an unclassified heading and skips preview chrome', async ({ page }) => {
    await gotoPreview(page)
    const before = await namesViolations(page)
    await page.evaluate(() => {
      const heading = document.createElement('h3')
      heading.textContent = 'Injected heading'
      heading.style.cssText = 'position:fixed;top:0;left:0;font-size:16px;font-weight:500'
      document.body.append(heading)
      const caption = document.createElement('h3')
      caption.dataset.previewCaption = ''
      caption.textContent = 'Preview caption'
      caption.style.cssText = 'position:fixed;top:30px;left:0;font-size:16px;font-weight:500'
      document.body.append(caption)
    })
    const after = await namesViolations(page)
    expect(after.measured).toBeGreaterThan(before.measured)
    expect(after.out.some((finding) =>
      finding.text === 'Injected heading' && finding.tag === 'h3' && finding.slot === '' && finding.size === 16 && finding.weight === 500,
    )).toBe(true)
    expect(after.out.some((finding) => finding.text === 'Preview caption')).toBe(false)
  })

  test('rule: names — a title that is only a number is still a name unless it declares itself a figure', async ({ page }) => {
    await gotoPreview(page)
    await page.evaluate(() => {
      // A conversation can be titled "2048"; only a declared readout
      // (ChartTitle's figure, data-figure) is left to its own role.
      const numeric = document.createElement('h3')
      numeric.textContent = '2048'
      numeric.style.cssText = 'position:fixed;top:0;left:0;font-size:16px;font-weight:500'
      document.body.append(numeric)
      const figure = document.createElement('h3')
      figure.dataset.figure = ''
      figure.textContent = '4096'
      figure.style.cssText = 'position:fixed;top:30px;left:0;font-size:16px;font-weight:500'
      document.body.append(figure)
    })
    const after = await namesViolations(page)
    expect(after.out.some((finding) => finding.text === '2048' && finding.size === 16 && finding.weight === 500)).toBe(true)
    expect(after.out.some((finding) => finding.text === '4096')).toBe(false)
  })

  test('rule: names — the checker reads a mounted Seat title against its navigation role', async ({ page }) => {
    await gotoPreview(page)
    for (const theme of ['light','dark'] as const) {
      await setPreviewDials(page,theme,'desk')
      const frame=page.locator('[data-frame-id="goal-roster"]')
      const seats=await teamSeats(frame)
      const rows=seats.locator('[data-slot="list-row-title"][data-role="navigation"]')
      await expect(rows.first()).toBeVisible()
      const before=await namesViolations(page)
      expect(before.out).toEqual([])
      await seats.evaluate(node=>node.setAttribute('data-test-seat-titles',''))
      const mutation=await page.addStyleTag({content:'[data-test-seat-titles] [data-slot="list-row-title"][data-role="navigation"] { font-weight:600 !important; }'})
      const after=await namesViolations(page)
      expect(after.out.length).toBeGreaterThan(before.out.length)
      expect(after.out.some(f=>f.reason.includes('role navigation wants 13/400')&&f.weight===600)).toBe(true)
      await mutation.evaluate(style=>style.remove())
      await seats.evaluate(node=>node.removeAttribute('data-test-seat-titles'))
      expect((await namesViolations(page)).out).toEqual([])
      await closeTeamDetails(frame)
    }
  })

  test('rule: names — Details draws each Seat name in the navigation pair (13/400)', async ({ page }) => {
    await gotoPreview(page)
    for (const theme of ['light', 'dark'] as const) {
      for (const look of ['desk', 'studio'] as const) {
        await setPreviewDials(page, theme, look)
        const frame=page.locator('[data-frame-id="goal-roster"]')
        const members=await teamSeats(frame)
        await expect(members).toBeVisible()
        const titles=await members.locator('[data-slot="list-row-title"]').evaluateAll(nodes=>nodes.map(el=>{
          const cs=getComputedStyle(el)
          return {text:(el.textContent??'').trim(),role:el.getAttribute('data-role'),size:Math.round(parseFloat(cs.fontSize)),weight:Number(cs.fontWeight)}
        }))
        expect(titles.length, `${theme}/${look}: no member row was found`).toBeGreaterThan(0)
        for (const title of titles) expect(title, `${theme}/${look}: ${title.text}`).toMatchObject({role:'navigation',size:13,weight:400})
        await closeTeamDetails(frame)
      }
    }
  })
})

/* ========================================================================
 * Rule: group labels
 *
 * `GroupLabel` (`design/ui/group-label.tsx`) is the one implementation for
 * every group heading; `text-transform` is never `uppercase` (the design
 * audit's `uppercaseLabel` already refuses this in source — see
 * `docs/design.md` "One title, one group label" — this asserts the rendered
 * result) and the weight is regular in every instance.
 *
 * The weight is the interface's label weight: medium in Desk and in
 * Studio, through its `--hd-label-weight` sets on purpose
 * (`foundation/tokens.css`: "Studio varies only the weight and the air
 * above a rail's group"). Size, ink and case are the same in both.
 */
type GroupLabelFinding = { text: string; transform: string; weight: number }

/** The label weight each interface sets: medium in Desk and Studio. */
const LABEL_WEIGHT = { desk: 400, studio: 400 } as const

const groupLabelViolations = (page: Page, expectedWeight: number = LABEL_WEIGHT.desk) =>
  page.evaluate((expected) => {
    const out: GroupLabelFinding[] = []
    for (const el of document.querySelectorAll('[data-slot="group-label"]')) {
      const cs = getComputedStyle(el)
      const transform = cs.textTransform
      const weight = Number(cs.fontWeight)
      if (transform === 'uppercase' || weight !== expected) {
        out.push({ text: (el.textContent ?? '').trim().slice(0, 40), transform, weight })
      }
    }
    return out
  }, expectedWeight)

test.describe('rule: group labels', () => {
  test('rule: group labels — text-transform is never uppercase and the weight is the interface\'s label weight (medium in Desk), in every theme', async ({ page }) => {
    await gotoPreview(page)
    const findings: (GroupLabelFinding & { where: string })[] = []
    for (const theme of ['light', 'dark'] as const) {
      for (const look of ['desk', 'studio'] as const) {
        await setPreviewDials(page, theme, look)
        // A check that measures nothing must fail, not pass by default.
        expect(await page.locator('[data-slot="group-label"]:visible').count(), `${theme}/${look}: no group label was found`).toBeGreaterThan(0)
        for (const finding of await groupLabelViolations(page, LABEL_WEIGHT[look])) findings.push({ ...finding, where: `${theme}/${look}` })
      }
    }
    expect(findings).toEqual([])
  })

  test('rule: group labels — the checker catches a group label set in capitals', async ({ page }) => {
    await gotoPreview(page)
    await setPreviewDials(page, 'light', 'desk')
    const before = await groupLabelViolations(page)
    await page.addStyleTag({ content: '[data-slot="group-label"] { text-transform: uppercase !important; }' })
    const after = await groupLabelViolations(page)
    expect(after.length).toBeGreaterThan(before.length)
    expect(after.every((f) => f.transform === 'uppercase')).toBe(true)
  })

  test('rule: group labels — the checker catches a group label set heavier than its interface\'s weight', async ({ page }) => {
    await gotoPreview(page)
    await setPreviewDials(page, 'light', 'desk')
    expect(await groupLabelViolations(page, LABEL_WEIGHT.desk)).toEqual([])
    await page.addStyleTag({ content: '[data-slot="group-label"] { font-weight: 600 !important; }' })
    const after = await groupLabelViolations(page, LABEL_WEIGHT.desk)
    expect(after.length).toBeGreaterThan(0)
    expect(after.every((f) => f.weight === 600)).toBe(true)
  })
})

/* ========================================================================
 * Rule: destination rows
 *
 * A navigation row is `--hd-nav-h` tall wherever it appears: every one of
 * the sidebar's session rows (`components/SessionTree.tsx`, every
 * `[data-slot="sidebar-menu-button"]` inside its `[data-region="session-row"]`
 * — the stable row slot reused from `sidebar-roles.spec.ts`), every
 * settings/usage rail row (`AppWindow.tsx`'s `WindowNavItem`, every row in
 * `[data-slot="app-window-nav"]` — both windows share this file), and
 * a canonical one-line menu item (`design/ui/menu-row.tsx`). The sidebar's
 * LeftColumnRow and the settings navigation recipe share the frame's 32px
 * rung; a menu's row anatomy keeps the popup's 30 (owner, 2026-10-14). Selecting the sidebar button slot excludes
 * the sibling hover action.
 *
 * Measured on every instance, not one sample per kind. Every row of every
 * kind is at least `--hd-nav-h` tall, every row of one kind agrees with its
 * own siblings, and the kinds agree with each other — in both interfaces.
 * Both interfaces use the app frame's 32px row. The floor and agreement
 * checks still reject a kind that retains a different interface height.
 *
 * Agreement across kinds is a claim about one-line rows, measured at the
 * session list's fixed single-line anatomy. A menu's profile, account or
 * earned second line is a different anatomy; sample Settings explicitly,
 * and require that it has no hint before including it in this agreement.
 *
 * The settings rail's identity row was the one row of a kind that disagreed
 * with its siblings: its 28px face in a 29px row with 1px borders pushed it
 * to 30px. It now draws the seat's own 24px face, the size the sidebar's
 * seat row uses, and sits with the rest. `row-height.spec.ts` already proves
 * `--hd-row-h` and `--hd-nav-h` resolve to the same token across every
 * palette and interface; this spec measures the rows themselves.
 */
type RowFinding = { where: string; height: number; navH: number; reason: string }

const destinationRowViolations = (page: Page, menuHeight?: number, kindsAgree = true) =>
  page.evaluate(([helpers, menuH, acrossKindsToo]) => {
    // eslint-disable-next-line no-new-func
    return new Function('menuH', 'acrossKindsToo', `${helpers}
      const out = []
      let measured = 0
      const navH = probeHeight('--hd-nav-h')
      const measure = (selector) => [...document.querySelectorAll(selector)]
        .filter(visible)
        .map((el) => Math.round(el.getBoundingClientRect().height))
      const groups = {
        'sidebar session row': measure('[data-frame-id="sidebar-column"] [data-left-row] [data-slot="sidebar-menu-button"]'),
        'settings/usage rail row': measure('[data-frame-id="settings-sheet"] [data-left-row] [data-slot="sidebar-menu-button"]'),
      }
      if (menuH != null) groups['menu item'] = [menuH]
      const representative = {}
      for (const [where, list] of Object.entries(groups)) {
        measured += list.length
        for (const height of list) {
          if (where !== 'menu item' && height < navH) out.push({ where, height, navH, reason: 'shorter than --hd-nav-h' })
        }
        const distinctOwn = new Set(list)
        if (distinctOwn.size > 1) {
          out.push({ where, height: list[0], navH, reason: where + "'s own rows disagree: " + JSON.stringify(list) })
        } else if (distinctOwn.size === 1) {
          representative[where] = list[0]
        }
      }
      // A menu's row keeps the popup's 30 (FRAME.menu.rowHeight) while the left column's rows stand 32
      // (owner, 2026-10-14: the roomier column); it is checked against its own value, and the columns'
      // kinds agree with each other.
      const MENU_ROW = 30
      const menuKind = 'menu item'
      if (representative[menuKind] !== undefined && representative[menuKind] !== MENU_ROW) {
        out.push({ where: menuKind, height: representative[menuKind], navH, reason: 'destination-row kinds disagree: ' + menuKind + ' stands ' + representative[menuKind] + ', not ' + MENU_ROW })
      }
      delete representative[menuKind]
      const acrossKinds = new Set(Object.values(representative))
      if (acrossKindsToo && acrossKinds.size > 1) {
        for (const [where, height] of Object.entries(representative)) {
          out.push({ where, height, navH, reason: 'destination-row kinds disagree: ' + JSON.stringify(representative) })
        }
      }
      const counts = Object.fromEntries(Object.entries(groups).map(([where, list]) => [where, list.length]))
      return { out, measured, counts }`)(menuH, acrossKindsToo)
  }, [PROBE_HELPERS, menuHeight, kindsAgree] as const) as Promise<{ out: RowFinding[]; measured: number; counts: Record<string, number> }>

/** Opens the sidebar footer's account menu (reused from `visual-contracts.spec.ts`). */
const openAccountMenu = async (page: Page) => {
  const trigger = page.locator('[data-frame-id="sidebar-column"] button[class*="accountRow"]')
  await trigger.scrollIntoViewIfNeeded()
  await trigger.click()
  await expect(page.locator('[data-slot="popover-popup"]')).toBeVisible()
}

test.describe('rule: destination rows', () => {
  test('rule: destination rows — every sidebar row, every rail row and a menu item stand at least --hd-nav-h, each kind agrees with itself, and the kinds agree with each other in both interfaces', async ({ page }) => {
    await gotoPreview(page)
    const findings: (RowFinding & { where: string })[] = []
    for (const theme of ['light', 'dark'] as const) {
      for (const look of ['desk', 'studio'] as const) {
        await setPreviewDials(page, theme, look)
        // The menu item, measured the same way `visual-contracts.spec.ts`
        // opens this same popover: a real DropdownMenuItem, not a fixture —
        // folded into the same agreement set the sidebar and rail rows are.
        await openAccountMenu(page)
        const menuLabel = page.locator('[data-slot="popover-popup"] [data-menu-label]').filter({ hasText: /^Settings$/ })
        await expect(menuLabel).toHaveCount(1)
        const menuRow = page.locator('[data-slot="popover-popup"] [role="menuitem"][data-menu-row]').filter({
          has: page.locator('[data-menu-label]').filter({ hasText: /^Settings$/ }),
        })
        await expect(menuRow).toHaveCount(1)
        await expect(menuRow).toHaveAttribute('data-menu-row', '')
        const shortcut = menuRow.locator('[data-menu-trailing]')
        await expect(shortcut).toHaveCount(1)
        const shortcutText = (await shortcut.innerText()).trim()
        expect(shortcutText).not.toBe('')
        await expect(menuRow).toHaveAccessibleName(`Settings ${shortcutText}`)
        await expect(menuRow).not.toHaveAttribute('data-has-hint')
        const menuHeight = await menuRow.evaluate((el) => Math.round(el.getBoundingClientRect().height))
        await page.keyboard.press('Escape')
        const { out, measured, counts } = await destinationRowViolations(page, menuHeight)
        // A check that measures nothing must fail, not pass by default — and
        // per kind, not in total: the menu item alone would make `measured`
        // non-zero, and agreement across kinds means nothing with a kind
        // missing.
        expect(measured, `${theme}/${look}: no destination row was found`).toBeGreaterThan(0)
        for (const [where, count] of Object.entries(counts)) {
          expect(count, `${theme}/${look}: no ${where} was found`).toBeGreaterThan(0)
        }
        for (const finding of out) findings.push({ ...finding, where: `${theme}/${look}: ${finding.where}` })
      }
    }
    expect(findings).toEqual([])
  })

  test('rule: destination rows — the checker catches a row shrunk under the floor', async ({ page }) => {
    await gotoPreview(page)
    await setPreviewDials(page, 'light', 'desk')
    const before = await destinationRowViolations(page, undefined, false)
    expect(before.out).toEqual([])
    await page.addStyleTag({ content: '[data-frame-id="settings-sheet"] [data-left-row] [data-slot="sidebar-menu-button"] { min-height: 10px !important; height: 10px !important; padding-top: 0 !important; padding-bottom: 0 !important; }' })
    const after = await destinationRowViolations(page, undefined, false)
    expect(after.out.some((f) => f.reason === 'shorter than --hd-nav-h')).toBe(true)
  })

  test('rule: destination rows — the checker catches one row of a kind taller than its siblings', async ({ page }) => {
    await gotoPreview(page)
    await setPreviewDials(page, 'light', 'desk')
    const before = await destinationRowViolations(page, undefined, false)
    expect(before.out).toEqual([])
    // What the settings rail's identity row did with a 28px face in a 29px row.
    await page.locator('[data-frame-id="settings-sheet"] [data-left-row] [data-slot="sidebar-menu-button"]:visible').first().evaluate((row) => row.setAttribute('data-test-row-mutation', ''))
    await page.addStyleTag({ content: '[data-test-row-mutation] { min-height: calc(var(--hd-nav-h) + 3px) !important; }' })
    const after = await destinationRowViolations(page, undefined, false)
    expect(after.out.some((f) => f.reason.includes("own rows disagree"))).toBe(true)
  })

  for (const theme of ['light', 'dark'] as const) {
    test(`rule: destination rows — the checker catches the kinds a pixel apart in Desk (${theme})`, async ({ page }) => {
      await gotoPreview(page)
      await setPreviewDials(page, theme, 'desk')
      const before = await destinationRowViolations(page)
      expect(before.out).toEqual([])
      expect(before.counts['settings/usage rail row']).toBeGreaterThan(0)
      // What Desk was before #1073, the other way round: one kind a pixel off
      // the others while agreeing with its own siblings.
      await page.addStyleTag({ content: '[data-frame-id="settings-sheet"] [data-left-row] [data-slot="sidebar-menu-button"] { min-height: calc(var(--hd-nav-h) + 3px) !important; }' })
      const after = await destinationRowViolations(page)
      expect(after.out.some((f) => f.reason.startsWith('destination-row kinds disagree'))).toBe(true)
    })
  }
})

/* ========================================================================
 * Rule: fields
 *
 * Measured rather than assumed: every default-size text field
 * (`design/ui/input.tsx`'s `Input`, and `Search`'s inner input,
 * `data-size="default"`) is 30px tall at 14px — exactly #838's number —
 * **including** inside `[data-hd-density='comfortable']` (the settings and
 * usage windows) when the interface is Desk: `foundation/tokens.css`'s
 * universal `[data-hd-density='comfortable']` block only restates
 * `--hd-control-h` (the square controls), never `--hd-btn-h`/`--hd-field-h`
 * — the file's own comment records a past regression where restating those
 * two there dropped every labelled control in the settings and usage
 * windows to 26px, and the fix was to move that restatement into the
 * Studio-only scope beneath it. Only inside
 * `body[data-hd-interface='studio'] [data-hd-density='comfortable']` does
 * `--hd-field-h` become `--hd-control-h-lg`, 36px — a second, intentional
 * density rung, checked as its own number rather than excluded.
 *
 * `Search`'s `compact` size (the sidebar's own filter,
 * `components/Sidebar.tsx`) is a second, deliberate rung of the *same*
 * pattern — 24px tall — not a second Search. The one-pattern claim the rule
 * makes is that every list filter renders through `[data-slot="search"]`
 * and both rungs share one font size; the checker asserts both.
 */
type FieldFinding = { where: string; height?: number; size?: string; reason: string }

const fieldViolations = (page: Page, look: 'desk' | 'studio') =>
  page.evaluate((interfaceName) => {
    const out: { where: string; height?: number; size?: string; reason: string }[] = []
    let measuredDefault = 0
    let measuredComfortable = 0
    const comfortable = (el: Element) => el.closest('[data-hd-density="comfortable"]') != null
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect()
      if (r.width < 1 || r.height < 1) return false
      const cs = getComputedStyle(el)
      return cs.visibility !== 'hidden' && cs.display !== 'none'
    }
    const fields = document.querySelectorAll('[data-slot="input"][data-size="default"], [data-slot="search"][data-size="default"] input')
    const fontSizes = new Set<string>()
    // The window's bar holds its field at the height and size of the buttons beside it, and nothing else does.
    for (const field of document.querySelectorAll('[data-slot="search"][data-size="bar"] input')) {
      if (!visible(field)) continue
      const height = Math.round(field.getBoundingClientRect().height), size = getComputedStyle(field).fontSize
      if (height !== 28 || size !== '13px') out.push({ where: 'the bar', height, size, reason: 'a field in the bar is not 28px/13px' })
      if (!field.closest('[data-slot="top-bar"]')) out.push({ where: field.getAttribute('aria-label') ?? 'search', reason: 'a bar field outside the bar' })
    }
    for (const field of fields) {
      if (!visible(field) || field.closest('[data-slot="search"][data-size="bar"]')) continue
      measuredDefault += 1
      const inComfortable = comfortable(field)
      if (inComfortable) measuredComfortable += 1
      // Only Studio's comfortable scope raises the rung; Desk's own
      // comfortable windows stay on the ordinary 30px field.
      const wantHeight = interfaceName === 'studio' && inComfortable ? 36 : 32
      const cs = getComputedStyle(field)
      fontSizes.add(cs.fontSize)
      const height = Math.round(field.getBoundingClientRect().height)
      if (height !== wantHeight || cs.fontSize !== '14px') {
        out.push({ where: field.getAttribute('data-slot') ?? field.tagName, height, size: cs.fontSize, reason: `default field is not ${wantHeight}px/14px` })
      }
    }
    const compactSearches = document.querySelectorAll('[data-slot="search"][data-size="compact"] input')
    for (const field of compactSearches) {
      if (!visible(field)) continue
      const cs = getComputedStyle(field)
      fontSizes.add(cs.fontSize)
    }
    if (fontSizes.size > 1) out.push({ where: 'compact vs default', reason: `fields disagree on font size: ${[...fontSizes].join(', ')}` })
    // One Search pattern for list filters: every input whose placeholder
    // reads as a filter renders through the shared component.
    for (const input of document.querySelectorAll('input[placeholder]')) {
      if (!visible(input)) continue
      const placeholder = (input.getAttribute('placeholder') ?? '').toLowerCase()
      if (!/search|filter/.test(placeholder)) continue
      if (!input.closest('[data-slot="search"]')) out.push({ where: placeholder, reason: 'a filter field outside the shared Search pattern' })
    }
    return { out, measuredDefault, measuredComfortable }
  }, look)

test.describe('rule: fields', () => {
  test('rule: fields — default fields are 32px/14px (36px in Studio\'s comfortable scope), and every filter uses one Search pattern', async ({ page }) => {
    await gotoPreview(page)
    const findings: (FieldFinding & { where: string })[] = []
    for (const theme of ['light', 'dark'] as const) {
      for (const look of ['desk', 'studio'] as const) {
        await setPreviewDials(page, theme, look)
        const { out, measuredDefault, measuredComfortable } = await fieldViolations(page, look)
        // A check that measures nothing must fail, not pass by default —
        // and the comfortable scope (settings/usage) is where the two
        // interfaces actually disagree, so it has to be exercised too.
        expect(measuredDefault, `${theme}/${look}: no default field was found`).toBeGreaterThan(0)
        expect(measuredComfortable, `${theme}/${look}: no field inside the comfortable density scope was found`).toBeGreaterThan(0)
        for (const finding of out) findings.push({ ...finding, where: `${theme}/${look}: ${finding.where}` })
      }
    }
    expect(findings).toEqual([])
  })

  test('rule: fields — the checker catches a default field pushed off 32px/14px', async ({ page }) => {
    await gotoPreview(page)
    const before = await fieldViolations(page, 'desk')
    await page.addStyleTag({ content: '[data-slot="input"][data-size="default"] { height: 40px !important; font-size: 16px !important; }' })
    const after = await fieldViolations(page, 'desk')
    expect(after.out.length).toBeGreaterThan(before.out.length)
  })
})

/* ========================================================================
 * Rule: selection
 *
 * `visual-contracts.spec.ts`'s "every chosen row, destination and option is
 * filled, and none changes weight" test already asserts, pairwise, on the
 * same `view=propagation` `selection-contracts` rig, that a chosen instance
 * keeps its resting neighbour's weight and gains a fill the neighbour lacks.
 * This does not repeat that assertion; it wraps the identical comparison in
 * a checker function so the rule can be proven mutation-sensitive, which the
 * existing spec (no `addStyleTag`) does not do.
 *
 * The catalogue rig proves the contract in the abstract; a second check
 * below proves it on two real destinations `/preview.html` already selects
 * by default — the sidebar's active session row (`data-active`) and the
 * settings rail's current page (`aria-current="page", "General") — against an
 * unselected sibling of the same kind, in every theme and interface.
 */
type SelectionFinding = { pair: string; reason: string }

const realSelectionViolations = (page: Page) =>
  page.evaluate(() => {
    const out: { pair: string; reason: string }[] = []
    let measured = 0
    const compare = (pair: string, selectedSelector: string, restingSelector: string) => {
      const selected = document.querySelector(selectedSelector) as HTMLElement | null
      const resting = document.querySelector(restingSelector) as HTMLElement | null
      if (!selected || !resting) return
      measured += 1
      const s = getComputedStyle(selected)
      const r = getComputedStyle(resting)
      if (s.backgroundColor === r.backgroundColor) out.push({ pair, reason: 'the selected row has no fill its neighbour lacks' })
      if (s.fontWeight !== r.fontWeight) out.push({ pair, reason: `weight changed: ${r.fontWeight} → ${s.fontWeight}` })
    }
    compare(
      'sidebar session row',
      '[data-frame-id="sidebar-column"] [data-left-row] [data-slot="sidebar-menu-button"][data-active="true"]',
      '[data-frame-id="sidebar-column"] [data-left-row] [data-slot="sidebar-menu-button"]:not([data-active])',
    )
    compare(
      'settings/usage rail row',
      '[data-frame-id="settings-sheet"] [data-left-row] [data-slot="sidebar-menu-button"][aria-current="page"]',
      '[data-frame-id="settings-sheet"] [data-left-row] [data-slot="sidebar-menu-button"]:not([aria-current="page"])',
    )
    return { out, measured }
  })

const SELECTION_PAIRS: [string, 'button' | 'radio', string, 'button' | 'radio'][] = [
  ['Resting page', 'button', 'Chosen page', 'button'],
  ['Resting branch', 'button', 'Checked-out branch', 'button'],
  ['Resting option', 'button', 'Option turned on', 'button'],
  ['Resting answer', 'radio', 'Chosen answer', 'radio'],
]

const selectionViolations = async (page: Page): Promise<SelectionFinding[]> => {
  const section = page.getByTestId('selection-contracts')
  const look = (name: string, role: 'button' | 'radio') =>
    section.getByRole(role, { name, exact: true }).evaluate((node) => {
      const style = getComputedStyle(node)
      return { fill: style.backgroundColor, weight: style.fontWeight }
    })
  const out: SelectionFinding[] = []
  for (const [resting, restingRole, chosen, chosenRole] of SELECTION_PAIRS) {
    const [rest, pick] = [await look(resting, restingRole), await look(chosen, chosenRole)]
    if (pick.fill === rest.fill) out.push({ pair: `${resting}/${chosen}`, reason: 'the chosen row has no fill its neighbour lacks' })
    if (pick.weight !== rest.weight) out.push({ pair: `${resting}/${chosen}`, reason: `weight changed: ${rest.weight} → ${pick.weight}` })
  }
  return out
}

test.describe('rule: selection', () => {
  test('rule: selection — a chosen row keeps its neighbour\'s weight and gains a fill the neighbour lacks', async ({ page }) => {
    await page.goto('/design.html?view=propagation')
    await expect(page.getByTestId('selection-contracts')).toBeVisible()
    expect(await selectionViolations(page)).toEqual([])
  })

  test('rule: selection — the checker catches a chosen row with its fill removed', async ({ page }) => {
    await page.goto('/design.html?view=propagation')
    const section = page.getByTestId('selection-contracts')
    await expect(section).toBeVisible()
    const before = await selectionViolations(page)
    await page.addStyleTag({ content: '[data-testid="selection-contracts"] button[aria-checked="true"], [data-testid="selection-contracts"] [data-selected], [data-testid="selection-contracts"] [data-on] { background-color: transparent !important; }' })
    const after = await selectionViolations(page)
    expect(after.length).toBeGreaterThan(before.length)
  })

  test('rule: selection — a real selected sidebar row and settings rail row keep the contract, in every theme and interface', async ({ page }) => {
    await gotoPreview(page)
    const findings: (SelectionFinding & { where: string })[] = []
    for (const theme of ['light', 'dark'] as const) {
      for (const look of ['desk', 'studio'] as const) {
        await setPreviewDials(page, theme, look)
        const { out, measured } = await realSelectionViolations(page)
        // A check that measures nothing must fail, not pass by default.
        expect(measured, `${theme}/${look}: no selected/resting pair was found`).toBe(2)
        for (const finding of out) findings.push({ ...finding, where: `${theme}/${look}` })
      }
    }
    expect(findings).toEqual([])
  })
})

/* ========================================================================
 * Rule: tertiary ink
 *
 * `tokens.contrast.test.ts` proves the token pair clears AA on
 * `--hd-background`, `--hd-card`, `--hd-sidebar` and `--hd-popover` — this
 * asserts the *rendered* result for the label tiers, including the "plate"
 * ground (`--hd-card-fill`, the fill `Card variant="plate"` paints itself
 * with) the token test does not cover. A small fixture mounts a real `Text
 * role="meta"` (the tertiary tier) on each real ground: the real `Card`
 * component for the card ground (so the text sits inside an actual card
 * rather than under one), and — since a popover has to be open and neither
 * a plate nor the sidebar has a bare ground of its own to mount into — the
 * raw `--hd-card-fill`/`--hd-popover`/`--hd-sidebar` tokens applied
 * directly on a plain div, which read the same live custom property every
 * real plate, popover and sidebar read.
 */
const mountInkGrounds = async (page: Page) => {
  await page.route('**/src/preview/main.tsx*', async (route) => {
    const response = await route.fetch()
    const source = await response.text()
    const reactUrl = /from "([^"\n]*\/react\.js[^"\n]*)"/.exec(source)?.[1]
    if (!reactUrl) throw new Error('preview React module import was not found')
    await route.fulfill({
      response,
      body: `${source}
        import inkReact from ${JSON.stringify(reactUrl)};
        import { Card } from '/src/design/ui/card.tsx';
        import { Text } from '/src/design/patterns/Settings.tsx';
        const h = inkReact.createElement;
        const ground = (name, style, Wrap) => h('div', { key: name, 'data-ground': name, style: { padding: 12, ...style } },
          Wrap ? h(Wrap, null, h(Text, { role: 'meta' }, 'Tertiary ' + name)) : h(Text, { role: 'meta' }, 'Tertiary ' + name));
        const Fixture = () => h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 8 } },
          ground('page', { background: 'var(--hd-background)' }),
          ground('card', {}, Card),
          ground('plate', { background: 'var(--hd-card-fill, var(--hd-card))' }),
          ground('popover', { background: 'var(--hd-popover)' }),
          ground('sidebar', { background: 'var(--hd-sidebar)' }));
        const frame = document.createElement('section');
        frame.setAttribute('aria-label', 'Ink grounds fixture');
        frame.style.cssText = 'position:fixed;inset:0 auto auto 0;z-index:99999;background:var(--hd-background)';
        document.body.append(frame);
        createRoot(frame).render(h(Fixture));
      `,
    })
  })
  await page.goto('/preview.html')
  await expect(page.getByRole('region', { name: 'Ink grounds fixture' })).toBeVisible()
}

type InkFinding = { ground: string; ratio: number }

const tertiaryInkViolations = (page: Page) =>
  page.evaluate(() => {
    const AA = 4.5
    /* `color-mix()` (the plate ground's `--hd-card-fill`) can serialize as
       CSS Color 4's `color(srgb r g b)`, channels 0–1, rather than
       `rgb(r g b)`, channels 0–255 — parsing both as 0–255 read the plate's
       wash as near-black and reported a false 3.9:1. */
    const parse = (value: string) => {
      const srgb = /^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\)$/.exec(value.trim())
      if (srgb) return { r: Number(srgb[1]) * 255, g: Number(srgb[2]) * 255, b: Number(srgb[3]) * 255, a: srgb[4] == null ? 1 : Number(srgb[4]) }
      const parts = value.match(/[\d.]+/g)
      if (!parts) return null
      return { r: Number(parts[0]), g: Number(parts[1]), b: Number(parts[2]), a: parts[3] == null ? 1 : Number(parts[3]) }
    }
    const luminance = ({ r, g, b }: { r: number; g: number; b: number }) => {
      const channel = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }
      return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
    }
    const contrast = (a: { r: number; g: number; b: number }, b: { r: number; g: number; b: number }) => {
      const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
      return (hi + 0.05) / (lo + 0.05)
    }
    const out: InkFinding[] = []
    const grounds: string[] = []
    for (const el of document.querySelectorAll('[aria-label="Ink grounds fixture"] [data-ground]')) {
      const ground = el.getAttribute('data-ground') ?? ''
      const text = el.querySelector('[data-slot="text"]') ?? el.querySelector('span')
      if (!text) continue
      grounds.push(ground)
      const ink = parse(getComputedStyle(text).color)
      // Start the walk at the text's own parent, not at the ground `div`:
      // the card ground wraps its `Text` in a real `Card`, whose painted
      // background is a *descendant* of the ground div, never an ancestor
      // of it. Starting at the ground div and walking up skips the card
      // entirely and lands on the page behind it — the bug this comment
      // used to hide (the card ground read 3.92:1 against `--hd-background`
      // and reported it as the card's own contrast).
      let bgEl: Element | null = text.parentElement
      let bg = null
      while (bgEl && (!bg || bg.a === 0)) {
        bg = parse(getComputedStyle(bgEl).backgroundColor)
        bgEl = bgEl.parentElement
      }
      if (!ink || !bg) continue
      const ratio = contrast(ink, bg)
      if (ratio < AA) out.push({ ground, ratio: Math.round(ratio * 100) / 100 })
    }
    return { out, grounds }
  })

test.describe('rule: tertiary ink', () => {
  test('rule: tertiary ink — the rendered tertiary tier clears 4.5:1 on the page, card, plate, popover and sidebar grounds', async ({ page }) => {
    await mountInkGrounds(page)
    const findings: (InkFinding & { where: string })[] = []
    for (const theme of ['light', 'dark'] as const) {
      for (const look of ['desk', 'studio'] as const) {
        await setPreviewDials(page, theme, look)
        const { out, grounds } = await tertiaryInkViolations(page)
        // A check that measures nothing must fail, not pass by default —
        // and a check that silently skips a ground is the same failure
        // wearing a green checkmark, so all five have to show up by name.
        expect(new Set(grounds), `${theme}/${look}: not all five grounds were measured`)
          .toEqual(new Set(['page', 'card', 'plate', 'popover', 'sidebar']))
        for (const finding of out) findings.push({ ...finding, where: `${theme}/${look}` })
      }
    }
    expect(findings).toEqual([])
  })

  test('rule: tertiary ink — the checker catches a tertiary label matching its own ground', async ({ page }) => {
    await mountInkGrounds(page)
    const before = await tertiaryInkViolations(page)
    // `--hd-card` and `--hd-background` render as the same white in light
    // Desk, so matching the text to `--hd-card` used to pass this test
    // whichever ground the walk actually read — proving nothing about the
    // card specifically. Giving the card ground its own, arbitrary fill and
    // matching the text to *that* only passes once the walk reads the
    // card's own background rather than falling through to the page's.
    await page.addStyleTag({ content: `
      [data-ground="card"] [data-slot="card"] { background-color: rgb(10, 40, 90) !important; }
      [data-ground="card"] [data-slot="text"] { color: rgb(12, 42, 92) !important; }
    ` })
    const after = await tertiaryInkViolations(page)
    expect(after.out.length).toBeGreaterThan(before.out.length)
    expect(after.out.some((f) => f.ground === 'card')).toBe(true)
  })
})

/* ========================================================================
 * Rule: focus ring
 *
 * `surface-focus.spec.ts` already proves a popup surface (dialog, confirm,
 * menu, popover) draws no ring of its own; this rule is about the control
 * that does draw one — a button and a field — and whether exactly one
 * element in the chain draws it. Reuses that spec's `mount` technique
 * (route-patching `preview/main.tsx` to append a fixture of real
 * `Button`/`Input`), nested two wrapper divs deep, so "no wrapper repeats
 * it" has a wrapper to fail against.
 *
 * A keyboard-focused button draws the document outline (Desk: 2px with
 * 2px clearance; Studio: 3px with no clearance). A field instead colours
 * its border with `--hd-ring`, without adding an outline or box-shadow.
 * Both cues belong to the control, never to its wrappers.
 */
const mountRingFixture = async (page: Page) => {
  await page.route('**/src/preview/main.tsx*', async (route) => {
    const response = await route.fetch()
    const source = await response.text()
    const reactUrl = /from "([^"\n]*\/react\.js[^"\n]*)"/.exec(source)?.[1]
    if (!reactUrl) throw new Error('preview React module import was not found')
    await route.fulfill({
      response,
      body: `${source}
        import ringReact from ${JSON.stringify(reactUrl)};
        import { Button } from '/src/design/ui/button.tsx';
        import { Input } from '/src/design/ui/input.tsx';
        const h = ringReact.createElement;
        const Fixture = () => h('div', { style: { padding: 16 } },
          h('div', { className: 'ring-fixture-wrapper', style: { padding: 8 } },
            h('div', { className: 'ring-fixture-inner', style: { padding: 8 } },
              h(Button, { 'data-testid': 'ring-button' }, 'A button'))),
          h('div', { className: 'ring-fixture-wrapper', style: { padding: 8 } },
            h('div', { className: 'ring-fixture-inner', style: { padding: 8 } },
              h(Input, { 'data-testid': 'ring-field', defaultValue: '' }))));
        const frame = document.createElement('section');
        frame.setAttribute('aria-label', 'Ring rule fixture');
        frame.style.cssText = 'position:fixed;inset:0 auto auto 0;z-index:99999;background:var(--hd-background)';
        document.body.append(frame);
        createRoot(frame).render(h(Fixture));
      `,
    })
  })
  await page.goto('/preview.html')
  await expect(page.getByRole('region', { name: 'Ring rule fixture' })).toBeVisible()
}

type RingFinding = { control: string; reason: string }

/**
 * Compare each control with its resting state. Fields must gain the ring
 * border colour while keeping their normal elevation; Studio's resting
 * shadow must not be mistaken for a focus cue. An ancestor gaining any
 * outline or shadow is a repeated indicator, whatever its shape.
 */
const focusAndCheckRing = (page: Page, testId: string, kind: 'outline' | 'border') =>
  page.evaluate(([id, ringKind]) => {
    const out: { control: string; reason: string }[] = []
    const el = document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null
    if (!el) { out.push({ control: id, reason: 'control not found' }); return out }
    const ancestors: HTMLElement[] = []
    for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) ancestors.push(node)
    const read = (node: Element) => {
      const cs = getComputedStyle(node)
      return { outline: cs.outlineStyle, shadow: cs.boxShadow, border: cs.borderColor }
    }

    el.blur()
    const restingOwn = read(el)
    const restingAncestors = ancestors.map(read)

    el.focus()
    if (el !== document.activeElement || !el.matches(':focus-visible')) {
      out.push({ control: id, reason: 'did not match :focus-visible' })
      return out
    }
    const focusedOwn = read(el)
    if (ringKind === 'outline') {
      if (focusedOwn.outline !== 'solid' || focusedOwn.outline === restingOwn.outline) {
        out.push({ control: id, reason: 'focusing added no outline' })
      }
    } else {
      const probe = document.createElement('span')
      probe.style.color = 'var(--hd-ring)'
      el.parentElement!.append(probe)
      const ringColor = getComputedStyle(probe).color
      probe.remove()
      if (focusedOwn.border !== ringColor || focusedOwn.border === restingOwn.border) {
        out.push({ control: id, reason: 'focusing added no ring-coloured border' })
      }
      if (focusedOwn.outline !== 'none' || focusedOwn.shadow !== restingOwn.shadow) {
        out.push({ control: id, reason: 'focusing added an outline or shadow around the field' })
      }
    }

    ancestors.forEach((ancestor, index) => {
      const now = read(ancestor)
      const before = restingAncestors[index]
      if (now.outline !== before.outline) out.push({ control: id, reason: `an ancestor (${ancestor.className}) started drawing an outline on focus` })
      if (now.shadow !== before.shadow) out.push({ control: id, reason: `an ancestor (${ancestor.className}) started drawing a box-shadow on focus` })
    })
    return out
  }, [testId, kind] as const) as Promise<RingFinding[]>

/** Tab enables keyboard modality before each programmatic focus target. */
const ringViolations = async (page: Page): Promise<RingFinding[]> => {
  await page.keyboard.press('Tab')
  const button = await focusAndCheckRing(page, 'ring-button', 'outline')
  await page.keyboard.press('Tab')
  const field = await focusAndCheckRing(page, 'ring-field', 'border')
  return [...button, ...field]
}

test.describe('rule: focus ring', () => {
  test('rule: focus ring — keyboard focus marks the button and field without a wrapper repeating it', async ({ page }) => {
    await mountRingFixture(page)
    const findings: (RingFinding & { where: string })[] = []
    for (const look of ['desk', 'studio'] as const) {
      await page.evaluate((interfaceName) => document.body.setAttribute('data-hd-interface', interfaceName), look)
      for (const finding of await ringViolations(page)) findings.push({ ...finding, where: look })
      // Desk: 2px/2px. Studio: 3px/0px — see the rule's header comment.
      await page.keyboard.press('Tab')
      const buttonRing = await page.getByTestId('ring-button').evaluate((el: HTMLElement) => {
        el.focus()
        const cs = getComputedStyle(el)
        return { width: cs.outlineWidth, offset: cs.outlineOffset, style: cs.outlineStyle }
      })
      const wantWidth = look === 'desk' ? '2px' : '3px'
      const wantOffset = look === 'desk' ? '2px' : '0px'
      if (buttonRing.style !== 'solid' || buttonRing.width !== wantWidth || buttonRing.offset !== wantOffset) {
        findings.push({ control: 'ring-button', reason: `expected ${wantWidth}/${wantOffset}, got ${buttonRing.width}/${buttonRing.offset}`, where: look })
      }
    }
    expect(findings).toEqual([])
  })

  test('rule: focus ring — the checker catches a field with no focused border', async ({ page }) => {
    await mountRingFixture(page)
    expect(await ringViolations(page)).toEqual([])
    await page.addStyleTag({ content: '[data-testid="ring-field"]:focus { border-color: var(--hd-input) !important; }' })
    expect(await ringViolations(page)).toContainEqual({ control: 'ring-field', reason: 'focusing added no ring-coloured border' })
  })

  test('rule: focus ring — the checker catches a wrapper that repeats the ring', async ({ page }) => {
    await mountRingFixture(page)
    const before = await ringViolations(page)
    // The way a real regression would repeat the ring: a wrapper's own
    // `:focus-within` rule drawing a second outline round the same control.
    await page.addStyleTag({ content: '.ring-fixture-wrapper:focus-within { outline: 2px solid red; }' })
    const after = await ringViolations(page)
    expect(after.length).toBeGreaterThan(before.length)
    expect(after.some((f) => f.reason.includes('started drawing an outline on focus'))).toBe(true)
  })
})

/* ========================================================================
 * Rule: monospace
 *
 * `docs/design.md` ("The code face"): the monospace family is for code and
 * output, never for "names that merely came from a machine". Scoped to
 * `[data-slot="text"][data-role]` — every name/label the app draws through
 * the one text primitive — rather than every element in the DOM: a
 * DOM-wide scan would have to know every legitimate monospace surface (the
 * terminal's own screen buffer, a diff's line numbers, a token count) to
 * avoid false positives, where the named-role set is closed and exhaustive
 * by construction (`Text` is the one component that emits `data-role`).
 * Measured: none do, today — this rule holds. The positive control
 * (`design.html?view=code`) confirms real code elements do compute the
 * monospace family, so the probe itself is meaningful.
 */
const monospaceViolations = (page: Page) =>
  page.evaluate((helpers) => {
    // eslint-disable-next-line no-new-func
    return new Function(`${helpers}
      const out = []
      const codeFamily = probeFontFamily('--hd-font-code')
      for (const el of document.querySelectorAll('[data-slot="text"][data-role]')) {
        if (!visible(el)) continue
        if (getComputedStyle(el).fontFamily === codeFamily) {
          out.push({ role: el.getAttribute('data-role'), text: (el.textContent ?? '').trim().slice(0, 40) })
        }
      }
      return out`)()
  }, PROBE_HELPERS) as Promise<{ role: string; text: string }[]>

test.describe('rule: monospace', () => {
  test('rule: monospace — no named text role computes the monospace family', async ({ page }) => {
    await gotoPreview(page)
    const findings: ({ role: string; text: string } & { where: string })[] = []
    for (const theme of ['light', 'dark'] as const) {
      for (const look of ['desk', 'studio'] as const) {
        await setPreviewDials(page, theme, look)
        expect(await page.locator('[data-slot="text"][data-role]:visible').count(), `${theme}/${look}: no named text role was found`).toBeGreaterThan(0)
        for (const finding of await monospaceViolations(page)) findings.push({ ...finding, where: `${theme}/${look}` })
      }
    }
    expect(findings).toEqual([])
  })

  test('rule: monospace — a real code element does compute the monospace family (positive control)', async ({ page }) => {
    await page.goto('/design.html?view=code')
    const family = await page.locator('[data-slot="code-text"], pre, code').first().evaluate((el) => getComputedStyle(el).fontFamily)
    const codeFamily = await page.evaluate((helpers) => new Function(`${helpers}; return probeFontFamily('--hd-font-code')`)(), PROBE_HELPERS)
    expect(family).toBe(codeFamily)
  })

  test('rule: monospace — the checker catches a named role pushed into the code face', async ({ page }) => {
    await gotoPreview(page)
    const before = await monospaceViolations(page)
    await page.addStyleTag({ content: '[data-slot="text"][data-role="navigation"] { font-family: var(--hd-font-code) !important; }' })
    const after = await monospaceViolations(page)
    expect(after.length).toBeGreaterThan(before.length)
    expect(after.some((f) => f.role === 'navigation')).toBe(true)
  })
})

/* ========================================================================
 * Rule: health takes no tone
 *
 * A reading that says nothing is wrong is not painted the success colour —
 * `design/patterns/Settings.tsx`'s own `Chip` doc says as much ("A default
 * or normal state is `neutral` or has no chip at all… Colour on every row is
 * noise that hides the one row that needs someone"). Operationalised as: a
 * leaf element whose *whole* text is one of the app's own words for a
 * resting, nothing-to-report state — "Healthy", "Armed", "On", "Loaded" —
 * must not compute the resolved `--hd-success-ink` colour, and must not sit
 * on an ancestor filled with `--hd-success-dim` or `--hd-success` (a tone
 * can paint a chip's fill or a dot instead of the text itself). The word
 * list is deliberately short and exact-matched (not "contains"): a verdict
 * or a recorded fact — "Open", "Merged", "Passed", a `+120` diff count — is
 * not this rule's target and stays green; `docs/design.md` says which
 * candidates were considered and left out, and why.
 *
 * Three real violators, found by widening past "Healthy" alone, all fixed
 * the same way (the resting half of the pair goes untoned, the non-resting
 * half keeps its own tone):
 *
 * - `lib/provenance.ts`'s `captureWords`: a healthy capture read "Healthy"
 *   in the success tone.
 * - `components/ProjectTriggers.tsx`'s former "Armed" chip: it read in the
 *   success tone; the switch now carries Off and Armed, while exceptional
 *   states keep their own toned chips.
 * - `components/SkillPage.tsx`'s runtime-reach row: a skill a runtime
 *   reaches read "On" in the success tone; "Off" already had none.
 * - `components/SeatAttachments.tsx`: a loaded attachment read "Loaded" in
 *   the success tone; "Not loaded" keeps its warning, which is a verdict.
 *
 * Budget meters are covered separately below: plenty left is their untoned
 * resting state, low is warning and spent is danger (#1061).
 */
const HEALTH_RESTING_WORDS = ['Healthy', 'Armed', 'On', 'Loaded']

type HealthFinding = { text: string; tag: string }

const healthToneViolations = (page: Page, root = 'body') =>
  page.evaluate(([helpers, rootSelector, words]) => {
    // eslint-disable-next-line no-new-func
    return new Function('rootSelector', 'words', `${helpers}
      const out = []
      let measured = 0
      const successInk = probeColor('color: var(--hd-success-ink)')
      const successDim = probeColor('background-color: var(--hd-success-dim)')
      const successSolid = probeColor('background-color: var(--hd-success)')
      // The nearest painted background, walking up from the reading itself
      // — a chip's fill (or a status dot's) is its own box, not the leaf
      // text node's, the same reason the tertiary-ink walk above starts
      // from the text and climbs rather than starting from a box and
      // assuming its own background is the one that matters.
      const opaqueBg = (el) => {
        let node = el
        while (node) {
          const bg = getComputedStyle(node).backgroundColor
          if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') return bg
          node = node.parentElement
        }
        return null
      }
      const scope = document.querySelector(rootSelector) ?? document.body
      for (const el of scope.querySelectorAll('*')) {
        if (el.children.length > 0) continue
        const text = (el.textContent || '').trim()
        if (!words.includes(text)) continue
        if (!visible(el)) continue
        measured += 1
        const cs = getComputedStyle(el)
        const bg = opaqueBg(el)
        const toned = cs.color === successInk || bg === successDim || bg === successSolid
        if (toned) out.push({ text: text.slice(0, 40), tag: el.tagName })
      }
      return { out, measured }`)(rootSelector, words)
  }, [PROBE_HELPERS, root, HEALTH_RESTING_WORDS] as const) as Promise<{ out: HealthFinding[]; measured: number }>

test.describe('rule: health takes no tone', () => {
  test('rule: health takes no tone — a resting-state reading is not rendered in the success colour, in every theme and interface', async ({ page }) => {
    await gotoPreview(page)
    // The capture frame loads its health asynchronously; give it a beat.
    // (The armed trigger in `ProjectTriggers`'s own preview fixture is
    // synchronous, but capture's `state: 'healthy'` is the one that has to
    // be waited for.)
    await expect.poll(async () => page.locator('text=Healthy').count()).toBeGreaterThan(0)
    const findings: (HealthFinding & { where: string })[] = []
    for (const theme of ['light', 'dark'] as const) {
      for (const look of ['desk', 'studio'] as const) {
        await setPreviewDials(page, theme, look)
        const { out, measured } = await healthToneViolations(page)
        // A check that measures nothing must fail, not pass by default.
        expect(measured, `${theme}/${look}: no resting-state reading was found`).toBeGreaterThan(0)
        for (const finding of out) findings.push({ ...finding, where: `${theme}/${look}` })
      }
    }
    expect(findings).toEqual([])
  })

  test('rule: health takes no tone — the checker catches a resting-state reading painted in the success ink', async ({ page }) => {
    // A controlled fixture, since the real violations already trip the
    // checker above and would make this test prove nothing about the
    // checker's own sensitivity: a plain, correctly-neutral "Healthy"
    // reading, then mutated to the success colour with page.addStyleTag —
    // the same shape of regression the real Chips had, reproduced on demand
    // so the check stays proven even after every known site is fixed.
    await page.route('**/src/preview/main.tsx*', async (route) => {
      const response = await route.fetch()
      const source = await response.text()
      const reactUrl = /from "([^"\n]*\/react\.js[^"\n]*)"/.exec(source)?.[1]
      if (!reactUrl) throw new Error('preview React module import was not found')
      await route.fulfill({
        response,
        body: `${source}
          import healthReact from ${JSON.stringify(reactUrl)};
          import { Chip } from '/src/design/patterns/Settings.tsx';
          const h = healthReact.createElement;
          const frame = document.createElement('section');
          frame.setAttribute('aria-label', 'Health tone fixture');
          frame.style.cssText = 'position:fixed;inset:0 auto auto 0;z-index:99999;background:var(--hd-background)';
          document.body.append(frame);
          createRoot(frame).render(h(Chip, { tone: 'neutral', label: 'Healthy' }));
        `,
      })
    })
    await page.goto('/preview.html')
    await expect(page.getByRole('region', { name: 'Health tone fixture' })).toBeVisible()
    // Scoped to the fixture alone: the real page also carries other
    // resting-state readings this rule already reads above, so an unscoped
    // read would prove nothing about this fixture's own mutation.
    const scope = '[aria-label="Health tone fixture"]'
    const before = await healthToneViolations(page, scope)
    expect(before.out).toEqual([])
    await page.addStyleTag({ content: `${scope} [data-slot="chip"] { color: var(--hd-success-ink) !important; }` })
    const after = await healthToneViolations(page, scope)
    expect(after.out.length).toBeGreaterThan(before.out.length)
    expect(after.out.some((f) => f.text.includes('Healthy'))).toBe(true)
  })
})

test.describe('rule: budget meters take no tone when plenty remains', () => {
  const catalogMeters = '[data-catalog-case^="agent-card-meter-"] [data-slot="agent-card"] [data-slot="progress"]'
  const plentyMeters = '[data-catalog-case="agent-card-meter-plenty"] [data-slot="agent-card"] [data-slot="progress"]'

  /* A budget meter never carries the success tone: plenty left is untoned,
     and low or spent is a warning or a danger. Read off the tone and the
     fill, never guessed from the share left — where "low" starts is each
     producer's own threshold (a context meter warns at 30% left, a plan
     meter at 20%), and a checker that guessed would flag a correct warning. */
  const meterViolations = (page: Page, selector = catalogMeters) => page.locator(selector).evaluateAll((meters) => {
    return meters.flatMap((meter) => {
      const value = Number(meter.getAttribute('aria-valuenow'))
      const max = Number(meter.getAttribute('aria-valuemax'))
      const share = max > 0 ? value / max : 0
      const fill = meter.querySelector('[data-slot="progress-fill"]')
      const fillColor = fill ? getComputedStyle(fill).backgroundColor : ''
      const expectedSuccess = document.createElement('span')
      expectedSuccess.style.color = 'var(--hd-success-ink)'
      document.body.append(expectedSuccess)
      const successColor = getComputedStyle(expectedSuccess).color
      expectedSuccess.remove()
      return meter.getAttribute('data-tone') === 'success' || fillColor === successColor
        ? [{ tone: meter.getAttribute('data-tone'), fillColor, successColor, share }]
        : []
    })
  })

  test('no AgentCard meter takes the success tone, and each catalogue state carries its own', async ({ page }) => {
    await page.goto('/design.html?view=dialog')
    await expect(page.locator(catalogMeters)).toHaveCount(3)
    const meters = await page.locator(catalogMeters).evaluateAll((elements) => elements.map((element) => ({
      state: element.closest('[data-catalog-case]')?.getAttribute('data-catalog-case'),
      tone: element.getAttribute('data-tone'),
      value: Number(element.getAttribute('aria-valuenow')),
      max: Number(element.getAttribute('aria-valuemax')),
    })))
    expect(meters.map(({ state, tone }) => [state, tone])).toEqual([
      ['agent-card-meter-plenty', 'neutral'],
      ['agent-card-meter-low', 'warning'],
      ['agent-card-meter-spent', 'danger'],
    ])
    expect(meters[0]!.value / meters[0]!.max).toBeGreaterThan(0.2)
    // The low case sits at 25% left — above a plan meter's 20% line, inside
    // a context meter's 30% one — so a checker that guessed "plenty" from the
    // share would call this correct warning a violation.
    expect(meters[1]!.value / meters[1]!.max).toBeGreaterThan(0.2)
    expect(await meterViolations(page)).toEqual([])
  })

  test('the checker catches a plenty-left meter forcibly painted with success ink', async ({ page }) => {
    await page.goto('/design.html?view=dialog')
    await expect(page.locator(plentyMeters)).toHaveCount(1)
    const before = await meterViolations(page, plentyMeters)
    expect(before).toEqual([])
    await page.addStyleTag({
      content: '[data-catalog-case="agent-card-meter-plenty"] [data-slot="progress-fill"] { background-color: var(--hd-success-ink) !important; }',
    })
    const after = await meterViolations(page, plentyMeters)
    expect(after.length).toBeGreaterThan(before.length)
    expect(after[0]?.tone).toBe('neutral')
  })
})
