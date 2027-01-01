import { cataloguePageCases, PAGE_ITEMS } from './catalogue-sweep'
import { installFramePreviewFixture } from './frame-preview-fixture'
import { openBox } from './composer-box'
import { teamDetails, selectTeamDestination, selectTeamPage, closeTeamDetails } from './team-frame-actions'
import { selectRunView } from './run-frame-actions'
import { expect, test, type Page } from '@playwright/test'
import { collectCoverage, settleCoveragePage, sweepSelectsForCoverage } from './preview-coverage-audit'

/**
 * Every shipped component renders somewhere the design system can see it.
 *
 * `preview.html` and `design.html` are the two pages that mount real
 * screens over a fixture, and between the preview page's frames and every
 * dial's own options, and every board `design.html` lists, a component that
 * ships in `components/` or `panels/` should turn up in at least one of
 * them — a component that never renders is a component nobody looking at
 * these two pages can see broke, restyled, or removed by accident. This
 * walks both pages, collects every component *reference* React actually mounted as a
 * fiber's own `type`, and fails by naming every exported visual component
 * that came back unmatched.
 *
 * Coverage is per exported visual component: a sibling component cannot be
 * excused just because its module happens to export another component that
 * rendered. Hooks and helpers have lower-case export names, so they are not
 * visual components and do not enter this inventory. `EXEMPT` is the last
 * resort for a named visual component that genuinely cannot be mounted here,
 * and every entry says why.
 *
 * The match is by *reference*, not by name (`packages/ui/src/preview/
 * coverage-registry.ts`, built from `import.meta.glob`). A name collides the
 * moment two files export the same identifier for different reasons —
 * `GitDialogs.tsx`'s own local `ConfirmDialog` beside the design system's
 * `ConfirmDialog`, or `ToolPaneHeader`, `ActivityView`, `AgentRow`,
 * `CodeEditor`, each defined twice — and a name match cannot tell which one a
 * screen actually rendered; a reference can, because `import()`ing a file
 * from inside the same page resolves to the very module instance already in
 * that page's fiber tree.
 */

/**
 * A visual component this spec cannot cover, and the reason — read once,
 * reported once. Keys are `${file}#${exportName}`, so an exemption cannot
 * silently excuse a sibling export from the same file.
 *
 * `Notices` is a coordinator with no DOM of its own; its two visible outlets
 * each have their own export and preview coverage.
 */
const EXEMPT: Readonly<Record<string, string>> = {
  'components/Notices.tsx#Notices': 'The toast and inbox coordinator returns no DOM of its own; its visible outlets are covered separately by NoticeStripOutlet and SidebarNotices.',
  'components/ImageAttachments.tsx#ImageAttachmentPicker': 'A hidden file input behind the Attach buttons; it has nothing to draw. What it adds is covered by Approvals.attachments.test.tsx and the composer tests.',
  // Exported between 2026-11-26 and 2026-12-11 without a preview state that reaches them. Each needs a
  // frame or dial of its own; until then they are listed here so the sweep keeps guarding every other export.
  'components/BranchReviewPicker.tsx#BranchReviewPicker': 'Drawn in Flows when a Flow that reviews a branch is started without one; no preview frame starts such a Flow yet.',
  'components/ConversationHistory.tsx#ConversationHistory': 'Drawn above a conversation carried on from an earlier one (its lineage); no preview conversation has a lineage yet.',
  'components/ConversationPlugins.tsx#ConversationPlugins': 'Rendered in its own preview page, project-entry.html?scene=plugin-places, and checked there by project-entry.spec.ts.',
  'components/TaskRow.tsx#TaskLogNote': 'A line inside a background task\'s log, which opens on request; the sweep opens none. BackgroundTasks.test.tsx and background-task-output.spec.ts open one.',
  'components/CommandQuestion.tsx#CommandQuestion': 'The host\'s question for a plugin command. preview.html?panel-figures&scene=asks opens it over the page, where the sweep does not go; frames-panel-figures.test.tsx and PanelBlocks.test.tsx answer it.',
  'components/FlowHostWork.tsx#FlowConsentDialog': 'Opens from the inbox for a plugin Flow that waits on an answer; no preview desk holds one. The "Flow job and consent" board draws its facts, and plugin-release.spec.ts answers it on a live desk.',
  'components/FlowHostWork.tsx#FlowHostWork': 'Drawn in Tasks for a plugin Flow\'s job or approval; no preview Team runs a plugin Flow. The "Flow job and consent" board draws its facts, and plugin-release.spec.ts drives it on a live desk.',
  'components/FlowStart.tsx#IndependentAnswers': 'The answers to the dry run\'s independence question; the team-start frames ask it only under the ask=independent query, which the sweep does not open.',
  'components/FlowStart.tsx#TeamPlanPending': 'Drawn while a saved Flow\'s preview is still being read; no preview frame holds that read open yet.',
  'components/Items.tsx#TranscriptMarker': 'Drawn inside ConversationHistory, above.',
  'components/LineNotes.tsx#LineNotes': 'Draws nothing until a note is pinned to diff lines; no preview frame starts with a pinned note yet.',
  'components/ProjectCommands.tsx#BrowserRunCommand': 'Drawn in an inline browser pane with no agent pages for a project with a run command; no preview frame sets that up yet.',
  'components/RepositoriesFound.tsx#RepositoriesFound': 'Draws nothing until a folder turns out to hold repositories; no preview workspace does yet.',
  'components/ChangesWalkthrough.tsx#ChangesWalkthrough': 'The wrapper that reads a walkthrough from the host for the Changes pane; the walkthrough frames (?walkthrough) draw what it renders, its panel and the view switch, from fixed views.',
  'components/SettingsUpdates.tsx#UpdatesSection': 'Settings draws it only when the desktop reports an update; preview.html?frame-update=1 stands in for one, and the sweep opens Settings without it. Its states are covered by SettingsUpdates.test.tsx.',
  'components/SettingsYou.tsx#KeepAgentsRunningRow': 'Settings draws it only when the desktop reports macOS; the preview has no desktop platform. Its states are covered by SettingsYou.keep-running.test.tsx.',
}

/**
 * A product surface is code-split under Explorer's Suspense boundary. The nav
 * selection updates before its lazy tree mounts, so the title alone is not a
 * safe signal that coverage can inspect the selected board.
 */
const waitForLazyBoardToSettle = (page: Page, title: string): Promise<unknown> =>
  page.waitForFunction((expectedTitle) => {
    const heading = [...document.querySelectorAll('main h1')]
      .some((node) => node.textContent?.trim() === expectedTitle)
    const mounting = [...document.querySelectorAll('p')]
      .some((node) => node.textContent?.trim() === 'Mounting the screen…')
    return heading && !mounting
  }, title)

test.describe('preview coverage', () => {
  cataloguePageCases('every exported components/ and panels/ component renders in preview.html or design.html', getPage => {
    const covered = new Set<string>()
    let allComponents: readonly string[] = []
    test.afterAll(async () => {
      const uncovered = allComponents.filter((component) => !covered.has(component) && !(component in EXEMPT))
      expect(uncovered, `Uncovered components (add a frame/dial in packages/ui/src/preview, or an EXEMPT entry): ${uncovered.join(', ')}`).toEqual([])
      const staleExemptions = Object.keys(EXEMPT).filter((component) => covered.has(component))
      expect(staleExemptions, `EXEMPT entries that now render (remove them from EXEMPT): ${staleExemptions.join(', ')}`).toEqual([])
    })
    test(`coverage page 0`, async () => {
      const page = getPage(); test.setTimeout(360_000);
      await page.goto('/design.html?view=team-start')
      await page.getByRole('button', { name: 'Picker', exact: true }).click()
      const dialog = page.getByRole('dialog', { name: 'New Team', exact: true })
      await expect(dialog).toBeVisible()
      const teamStartCoverage = await collectCoverage(page)
      expect(teamStartCoverage.covered).toContain('components/FrontDoor.tsx#FrontDoor')
      for (const component of teamStartCoverage.covered) covered.add(component)
      await dialog.getByRole('button', { name: 'Side by side', exact: true }).click()
      await expect(dialog.getByRole('region', { name: 'Selected Flow', exact: true })).toContainText('Side by side')
      for (const component of (await collectCoverage(page)).covered) covered.add(component)
      await dialog.getByRole('button', { name: 'Configure Attempt A', exact: true }).click()
      await expect(page.getByRole('group', { name: 'Runtime for Attempt A', exact: true })).toBeVisible()
      for (const component of (await collectCoverage(page)).covered) covered.add(component)
      await page.keyboard.press('Escape')
      await dialog.getByRole('button', { name: 'Details', exact: true }).click()
      await dialog.getByRole('button', { name: 'Completion and dry run', exact: true }).click()
      await expect(dialog.getByLabel('Done when · optional', { exact: true })).toBeVisible()
      await dialog.getByRole('button', { name: 'Dry run', exact: true }).click()
      await expect(dialog.getByRole('region', { name: 'Dry run', exact: true })).toBeVisible()
      for (const component of (await collectCoverage(page)).covered) covered.add(component)
    })

    for (const [item, query] of (['', '?composer', '?empty', '?board-tool-approvals', '?notice-placement', '?compact-panels', '?board-list', '?team-frame=controls', '?tile-browsers', '?flows-page=catalogue', '?flows-page=editor', '?frame-wall=library&frame-detail=skill&frame-name=code-review', '?frame-wall=agents&frame-account-name=dialog', '?subagent-flow', '?frame-wall=team&frame-play=1', '?walkthrough', '?app-tier']).entries()) test(`coverage page 1: query ${item}`, async () => {
      const page = getPage(); test.setTimeout(360_000);
      await page.goto(`/preview.html${query}`)
      if (query === '?board-list') {
        const board = page.locator('[data-frame-id="board-list-page"]')
        await board.getByRole('button', { name: 'View', exact: true }).click()
        await page.getByRole('menuitem', { name: 'List', exact: true }).click()
        await expect(board.locator('[data-slot="board-list"]')).toBeVisible()
      }
      if (query === '?frame-wall=team&frame-play=1') {
        await selectTeamDestination(page.locator('[data-slot="fixed-shell"]'), 'findings')
        await expect(page.getByRole('table', { name: 'Tester trust' })).toContainText('Scout')
        await expect(page.getByRole('img', { name: 'Cart after adding' })).toBeVisible()
      }
      if (query === '?team-frame=controls') await expect(page.getByRole('menuitem', { name: 'Fill the window', exact: true })).toBeVisible()
      if (query === '?flows-page=catalogue') await expect(page.getByRole('button', { name: 'New Flow', exact: true })).toBeVisible()
      if (query === '?flows-page=editor') await expect(page.getByRole('region', { name: 'Flow editor', exact: true })).toBeVisible()
      if (query.includes('frame-detail=skill')) await expect(page.locator('[data-slot="skill-page"]')).toBeVisible()
      await settleCoveragePage(page)
      const result = await collectCoverage(page)
      if (query === '?frame-wall=team&frame-play=1') expect(result.covered).toContain('components/PlayFindings.tsx#PlayFindings')
      if (query === '?app-tier') expect(result.covered).toEqual(expect.arrayContaining(['components/AppPage.tsx#AppPage', 'components/SidebarApps.tsx#SidebarApps']))
      allComponents = result.allComponents
      for (const file of result.covered) covered.add(file)
    })

    test('coverage page: named runtime command detail', async () => {
      const page = getPage()
      await page.goto('/preview.html?frame-wall=settings&frame-detail=skill')
      const detail = page.locator('[data-page-destination="settings"]:visible')
      await expect(detail.getByRole('button', { name: 'Back to Customize', exact: true })).toBeVisible()
      await expect(detail.getByRole('button', { name: 'Use in composer', exact: true })).toBeVisible()
      const result = await collectCoverage(page)
      expect(result.covered).toEqual(expect.arrayContaining([
        'components/Settings.tsx#SkillsSection',
        'components/RuntimeSkills.tsx#RuntimeSkillPage',
      ]))
      for (const component of result.covered) covered.add(component)
    })

    for (const [query, title, component] of [
      ['library-github', 'Add from GitHub', 'LibraryGithub'],
      ['library-github=plan', 'Install code-review', 'LibraryFiles'],
    ] as const) test(`coverage Library dialog: ${title}`, async () => {
      const page = getPage()
      await page.goto(`/preview.html?${query}`)
      // Dialog-only previews mount in a portal, leaving #root empty.
      const dialog = page.getByRole('dialog', { name: title, exact: true })
      await expect(dialog).toBeVisible()
      if (component === 'LibraryFiles') await expect(dialog.getByText('3 files · 1 can run', { exact: true })).toBeVisible()
      const result = await collectCoverage(page)
      expect(result.covered).toContain(`components/${component}.tsx#${component}`)
      for (const file of result.covered) covered.add(file)
    })

    for (const [query, title, component] of [
      ['run-dialog=send-back', 'Send back to the writer', 'WriterFeedback'],
      ['run-dialog=failed-start', 'First message not sent', 'FailedStartDialog'],
      ['run-dialog=unconfirmed-start', 'First message unconfirmed', 'FailedStartDialog'],
    ] as const) test(`coverage Run dialog: ${title}`, async () => {
      const page = getPage()
      await page.goto(`/preview.html?${query}`)
      await expect(page.getByRole('dialog', { name: title, exact: true })).toBeVisible()
      const result = await collectCoverage(page)
      expect(result.covered).toContain(`components/${component}.tsx#${component}`)
      for (const file of result.covered) covered.add(file)
    })

    test('coverage carry-on card over the composer', async () => {
      test.setTimeout(120_000)
      // The scene owns a store and its pushes, so it gets a page of its own,
      // as the Lead scenes below do.
      const page = await getPage().context().browser()!.newPage({ baseURL: String(test.info().project.use.baseURL), viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })
      try {
        await page.goto('/preview.html?notices=carry-on')
        // The card mounts only once the scene's carryOn/changed push lands.
        await expect(page.locator('[data-slot="decision-notice"]')).toBeVisible({ timeout: 30_000 })
        const result = await collectCoverage(page)
        expect(result.covered).toContain('components/CarryOnNotice.tsx#CarryOnNotice')
        for (const file of result.covered) covered.add(file)
      } finally { await page.context().close() }
    })

    test('coverage merge-back card over a worktree conversation', async () => {
      test.setTimeout(120_000)
      // The notice reads the worktree's state from the scene's own store, so it gets a page of its own.
      const page = await getPage().context().browser()!.newPage({ baseURL: String(test.info().project.use.baseURL), viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })
      try {
        await page.goto('/preview.html?notices=merge-back')
        await expect(page.getByRole('button', { name: 'Merge into main', exact: true })).toBeVisible({ timeout: 30_000 })
        const result = await collectCoverage(page)
        expect(result.covered).toEqual(expect.arrayContaining([
          'components/MergeBackNotice.tsx#MergeBackNotice',
          'components/MergeBackNotice.tsx#MergeBackCard',
        ]))
        for (const file of result.covered) covered.add(file)
      } finally { await page.context().close() }
    })

    for (const query of ['lead-synthetic=handback-running', 'lead-synthetic=app-shell', 'lead-synthetic=result-person-gate', 'lead-synthetic=memory-proposal', 'lead-synthetic=autonomy-proposal', 'lead-synthetic=settings-configured', 'lead-synthetic=settings-autonomy', 'lead-synthetic=settings-plugin-steps', 'lead-synthetic=work-ledger', 'lead-synthetic=first-name', 'lead-synthetic=first-name-chat', 'lead-synthetic=opening-jobs', 'lead-synthetic=waiting-messages', 'lead-synthetic=wake-ledger', 'lead-synthetic=agent-home', 'lead-synthetic=agent-needed', 'lead-synthetic=agent-first-wake', 'lead-synthetic=agent-stand-in', 'lead-synthetic=agent-out', 'lead-synthetic=work-proof', 'lead-synthetic=settings-agents', 'lead-chat=lead', 'desk-account=pending', 'desk-account=settings']) test(`coverage Lead and account scene: ${query}`, async () => {
      test.setTimeout(360_000)
      // These app scenes own timers and subscriptions, so each gets its own context.
      // Use the configured base URL: the inventory page starts on about:blank.
      const page = await getPage().context().browser()!.newPage({ baseURL: String(test.info().project.use.baseURL), viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })
      try {
        await page.goto(`/preview.html?${query}`)
        if (['lead-synthetic=app-shell', 'lead-synthetic=result-person-gate', 'lead-synthetic=memory-proposal', 'lead-synthetic=autonomy-proposal', 'lead-synthetic=work-ledger'].includes(query)) await expect(page.getByRole('region', { name: / thread$/ })).toBeVisible()
        if (query === 'lead-synthetic=handback-running') {
          const status = page.getByRole('region', { name: 'Tracked pull request' })
          await expect(status).toContainText('Browser tests')
          await status.scrollIntoViewIfNeeded()
          expect((await collectCoverage(page)).covered).toContain('components/LeadPullRequestStatus.tsx#LeadPullRequestStatus')
        }
        if (['lead-synthetic=settings-configured', 'lead-synthetic=settings-autonomy'].includes(query)) {
          // The pages behind Settings › Lead, each opened from its row and left by its Back. The second scene has a goal in
          // hand and settings that were changed before.
          for (const title of ['What Dex remembers', 'Repeat work', 'How Dex works with you', 'Limits and permissions']) {
            await page.getByRole('button', { name: title, exact: true }).click()
            await settleCoveragePage(page)
            for (const component of (await collectCoverage(page)).covered) covered.add(component)
            if (title !== 'Limits and permissions') await page.getByRole('button', { name: 'Lead', exact: true }).click()
          }
          await expect(page.getByRole('combobox', { name: 'Permission mode', exact: true })).toBeVisible()
        }
        if (query === 'lead-synthetic=settings-plugin-steps') await expect(page.getByRole('combobox', { name: 'Release build to everyone (Shipper)', exact: true })).toBeVisible()
        // The Lead's offered note sits under the reply it came with, with Keep, Edit and No.
        if (query === 'lead-synthetic=memory-proposal') await expect(page.getByRole('button', { name: 'Keep', exact: true })).toBeVisible()
        // The Lead's proposed settings changes sit under the reply that proposes them, each with Apply and No.
        if (query === 'lead-synthetic=autonomy-proposal') await expect(page.locator('[data-slot="lead-settings-proposals"]').getByRole('button', { name: 'Apply', exact: true })).toHaveCount(2)
        // A reply that names work carries links under it: the pull request the desk has for the work it names.
        // The scene's later reminder reply names the same work, so look under the reply that names it first.
        if (query === 'lead-synthetic=work-ledger') await expect(page.locator('article').filter({ hasText: 'The keyboard work is running in its chat' }).getByRole('button', { name: /^Fix the retry status list/ })).toBeVisible()
        await settleCoveragePage(page)
        for (const component of (await collectCoverage(page)).covered) covered.add(component)
        if (query === 'desk-account=settings') {
          await page.getByRole('button', { name: 'Sign out…', exact: true }).click()
          await expect(page.getByRole('alertdialog', { name: 'Sign out of HarnessDesk?' })).toBeVisible()
          for (const component of (await collectCoverage(page)).covered) covered.add(component)
          await page.getByRole('button', { name: 'Keep signed in', exact: true }).click()
        }
      } finally { await page.context().close() }
    })

    test('coverage Run comparison from a continued Team Run', async () => {
      const page = getPage()
      await page.goto('/preview.html?run-view')
      const team = page.locator('#run-view-team')
      await selectTeamPage(team, 'run')
      await team.getByRole('button', { name: 'Run again…', exact: true }).click()
      const start = page.getByRole('dialog', { name: 'Run again', exact: true })
      await start.getByRole('button', { name: 'Start', exact: true }).click()
      await expect(start).toHaveCount(0)
      const details = await teamDetails(team)
      await details.getByRole('button', { name: 'Compare runs' }).click()
      await expect(page.getByRole('table', { name: 'Recorded Run comparison' })).toBeVisible()
      const result = await collectCoverage(page)
      expect(result.covered).toContain('components/RunComparison.tsx#RunComparison')
      for (const component of result.covered) covered.add(component)
    })

    test('coverage review handoff from an ordinary conversation', async () => {
      const page = getPage()
      await page.goto('/preview.html?frame-wall=conversation&frame-chat-review=1')
      await page.locator('header').getByRole('button', { name: 'More', exact: true }).click()
      // The terminal's row is drawn only while this menu is open.
      await expect(page.getByRole('menuitemradio', { name: /^Terminal/ })).toBeVisible()
      const menu = await collectCoverage(page)
      expect(menu.covered).toContain('components/TerminalToggle.tsx#TerminalMenuItem')
      for (const component of menu.covered) covered.add(component)
      await page.getByRole('menuitem', { name: 'Request independent review…' }).click()
      const dialog = page.getByRole('dialog', { name: 'Request independent review' })
      await expect(dialog.getByRole('textbox', { name: 'Shared review brief' })).toHaveValue(/pnpm test — exit 0/)
      await expect(dialog.getByRole('button', { name: 'Start review' })).toBeEnabled()
      const result = await collectCoverage(page)
      expect(result.covered).toContain('components/ConversationReview.tsx#ConversationReview')
      for (const component of result.covered) covered.add(component)
      await dialog.getByRole('button', { name: 'Cancel' }).click()
      await expect(dialog).toHaveCount(0)
    })

    test('coverage of what stands in for part of a conversation', async () => {
      const page = getPage()
      // The composer cannot be drawn while a turn runs, so Stop stands where it was.
      await page.goto('/preview.html?faults=composer')
      await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible()
      const stopped = await collectCoverage(page)
      expect(stopped.covered).toContain('components/StopTurn.tsx#StopTurn')
      for (const component of stopped.covered) covered.add(component)
      await page.goto('/preview.html?frame-wall=conversation&frame-missing-copy=1')
      await expect(page.getByRole('button', { name: 'Copy what this window has', exact: true })).toBeVisible()
      const missing = await collectCoverage(page)
      expect(missing.covered).toContain('components/MissingFromCopy.tsx#MissingFromCopy')
      for (const component of missing.covered) covered.add(component)
    })

    test(`coverage page 2`, async () => {
      const page = getPage(); test.setTimeout(360_000);
      await page.goto('/preview.html')
      await page.locator('[data-frame-id="coverage-answer-actions"]').getByRole('button', { name: 'Mark this response as good', exact: true }).click()
      await expect(page.locator('[data-frame-id="coverage-answer-actions"] [data-message-actions][data-sticky]')).toBeVisible()
      for (const component of (await collectCoverage(page)).covered) covered.add(component)
    })

    test(`coverage page 3`, async () => {
      const page = getPage(); test.setTimeout(360_000);
      await installFramePreviewFixture(page)
    })

    test(`coverage page 4`, async () => {
      const page = getPage(); test.setTimeout(360_000);
      await page.goto('/preview.html?frame-wall=conversation&frame-update=1')
      await expect(page.getByRole('button', { name: 'Relaunch to update', exact: true })).toBeVisible()
      for (const component of (await collectCoverage(page)).covered) covered.add(component)
    })

    test('coverage plugin review a save opens', async () => {
      const page = getPage()
      // A save whose manifest asks for more opens the update review over the window by itself.
      await page.goto('/preview.html?frame-wall=plugins&frame-plugin-page=installed&frame-plugin-review=1')
      const dialog = page.getByRole('dialog', { name: 'Update from source' })
      await expect(dialog.getByText('Sample plugin changed what it asks for. The new code loads once you agree here.')).toBeVisible()
      const result = await collectCoverage(page)
      expect(result.covered).toContain('components/PluginReview.tsx#PluginReview')
      for (const component of result.covered) covered.add(component)
    })

    for (const [item, scene] of (['comparison', 'investigation']).entries()) test(`coverage page 5: scene ${item}`, async () => {
      const page = getPage(); test.setTimeout(360_000);
      await page.goto(`/preview.html?run-shapes=${scene}`)
      await page.locator('#run-shapes-frame [data-step-row][data-row="card-1-1"] button').click()
      if (scene === 'comparison') await expect(page.locator('[data-slot="run-inspector"]').getByRole('region', { name: 'Recorded cards', exact: true }).locator('[data-slot="list-row"]')).toHaveCount(2)
      else await expect(page.locator('[data-slot="timeline-document-body"]')).toContainText('Investigation answer')
      for (const component of (await collectCoverage(page)).covered) covered.add(component)
    })

    test(`coverage page 6`, async () => {
      const page = getPage(); test.setTimeout(360_000);
      await page.goto('/preview.html?side-by-side')
      await expect(page.locator('[data-frame-id="side-by-side-two"] [data-shared-composer]')).toBeVisible()
      // Its tools are drawn once somebody writes there.
      await openBox(page.locator('[data-frame-id="side-by-side-two"]'))
      const sharedComposerCoverage = await collectCoverage(page)
      expect(sharedComposerCoverage.covered).toContain('components/RoomComposerOptions.tsx#RoomComposerOptions')
      for (const component of sharedComposerCoverage.covered) covered.add(component)
    })

    test(`coverage page 7`, async () => {
      const page = getPage(); test.setTimeout(360_000);
      await page.goto('/preview.html?comparison-verdict')
      await expect(page.locator('[data-frame-id="comparison-picked"] [data-slot="comparison-decision"]')).toContainText('The judge picked A')
      const verdictCoverage = await collectCoverage(page)
      expect(verdictCoverage.covered).toContain('components/ComparisonActions.tsx#ComparisonActions')
      for (const component of verdictCoverage.covered) covered.add(component)
      await page.locator('[data-frame-id="comparison-person"]').getByRole('button', { name: 'Pick an attempt…' }).click()
      const pick = page.getByRole('dialog', { name: 'Pick the better attempt' })
      await expect(pick.getByRole('radiogroup', { name: 'Attempts' })).toBeVisible()
      await expect(pick).toContainText('attempt-1')
      const personCoverage = await collectCoverage(page)
      expect(personCoverage.covered).toContain('components/PersonStepDialog.tsx#PersonStepDialog')
      for (const component of personCoverage.covered) covered.add(component)
    })

    test(`coverage page 8`, async () => {
      const page = getPage(); test.setTimeout(360_000);
      await page.goto('/preview.html?team-frame=trigger-runs')
      const triggerFrame = page.locator('[data-frame-id="team-frame"]')
      const triggerTeam = triggerFrame.locator('[data-slot="team-room"]')
      await selectTeamPage(triggerFrame, 'runs')
      await expect(triggerTeam.locator('[data-slot="team-runs"]')).toBeVisible()
      const triggerCoverage = await collectCoverage(page)
      expect(triggerCoverage.covered).toContain('components/TeamRuns.tsx#TeamRuns')
      for (const component of triggerCoverage.covered) covered.add(component)
    })

    test(`coverage page 9`, async () => {
      const page = getPage(); test.setTimeout(360_000);
      await page.goto('/preview.html?frame-wall=conversation&frame-details-case=active')
      const rail = page.locator('[data-slot="top-bar"]:visible [data-work-rail-toggle]')
      if (await rail.getAttribute('aria-pressed') !== 'true') await rail.click()
      await expect(page.locator('[data-slot="tool-body"]:visible [aria-label="Conversation facts"]')).toBeVisible()
      const conversationDetailsCoverage = await collectCoverage(page)
      expect(conversationDetailsCoverage.covered).toContain('panels/work-details.tsx#ConversationDetails')
      expect(conversationDetailsCoverage.covered).toContain('components/Conversation.tsx#GitControl')
      for (const component of conversationDetailsCoverage.covered) covered.add(component)
      await page.goto('/preview.html?frame-wall=conversation&frame-servers=1')
      await expect(page.getByRole('button', { name: 'Stop storefront', exact: true }).first()).toBeVisible()
      const detailsServers = await collectCoverage(page)
      expect(detailsServers.covered).toContain('components/ConversationServers.tsx#ServerAddress')
      for (const component of detailsServers.covered) covered.add(component)
      await page.locator('[data-slot="top-bar"]:visible').getByRole('button', { name: 'Browser', exact: true }).click()
      await expect(page.getByText('Nothing open yet', { exact: true })).toBeVisible()
      const serversCoverage = await collectCoverage(page)
      expect(serversCoverage.covered).toContain('components/ConversationServers.tsx#ConversationServers')
      expect(serversCoverage.covered).toContain('components/ConversationServers.tsx#ServerControls')
      for (const component of serversCoverage.covered) covered.add(component)
      await page.goto('/preview.html?frame-wall=conversation&frame-findings=1')
      const findings = page.locator('[data-live-transcript] [aria-label="Play findings"]')
      await expect(findings).toContainText('Cart stays empty')
      await expect(findings.getByRole('img', { name: 'Cart after adding' })).toBeVisible()
      await expect(findings.getByRole('button', { name: 'Show in Finder' })).toBeVisible()
      const cartTurn = page.locator('[data-live-transcript] [data-turn="frame-play-cart"]')
      await cartTurn.locator('[data-slot="turn-work-header"]').click()
      await cartTurn.getByRole('button', { name: /Used the browser/ }).click()
      await cartTurn.getByRole('button', { name: /Browser screenshot/ }).click()
      await expect(cartTurn.getByRole('img', { name: 'Cart after adding' })).toBeVisible()
      await expect(cartTurn.getByRole('button', { name: 'Show in Finder' })).toBeVisible()
      const findingsCoverage = await collectCoverage(page)
      expect(findingsCoverage.covered).toEqual(expect.arrayContaining([
        'components/PlayFindings.tsx#ConversationFindings',
        'components/PlayFindings.tsx#Picture',
        'components/PlayFindings.tsx#PictureLink',
      ]))
      for (const component of findingsCoverage.covered) covered.add(component)
      await page.goto('/preview.html?frame-wall=conversation&frame-run-command=1')
      await expect(page.getByRole('button', { name: 'Run', exact: true })).toBeVisible()
      const runCommandCoverage = await collectCoverage(page)
      expect(runCommandCoverage.covered).toContain('components/ProjectCommands.tsx#ConversationRunCommand')
      for (const component of runCommandCoverage.covered) covered.add(component)
      await page.goto('/preview.html?frame-wall=settings&frame-detail=project&frame-run-command=1')
      const runCommand = page.getByRole('textbox', { name: 'Run command', exact: true })
      await expect(runCommand).toHaveValue('pnpm dev')
      await runCommand.scrollIntoViewIfNeeded()
      const projectCommandsCoverage = await collectCoverage(page)
      expect(projectCommandsCoverage.covered).toContain('components/ProjectCommands.tsx#ProjectCommands')
      for (const component of projectCommandsCoverage.covered) covered.add(component)
      // A new desk's welcome has its own entry, so the shared frame never shows it (first-run.spec.ts).
      const firstRun = async (route: Route) => {
        const response = await route.fetch()
        await route.fulfill({ response, body: (await response.text()).replace('/src/preview/main.tsx', '/src/preview/first-run.tsx') })
      }
      await page.route('**/preview.html?first-run*', firstRun)
      await page.goto('/preview.html?first-run')
      await expect(page.locator('[data-first-run="welcome"]')).toBeVisible()
      const firstRunCoverage = await collectCoverage(page)
      expect(firstRunCoverage.covered).toContain('components/FirstRunWelcome.tsx#FirstRunWelcome')
      for (const component of firstRunCoverage.covered) covered.add(component)
      await page.goto('/preview.html?first-run&clean')
      await expect(page.locator('[data-first-run="welcome"]').getByText('Not installed', { exact: true })).toBeVisible()
      const notInstalledCoverage = await collectCoverage(page)
      expect(notInstalledCoverage.covered).toEqual(expect.arrayContaining(['components/RuntimeSetup.tsx#HealthWords', 'components/RuntimeSetup.tsx#Remedy']))
      for (const component of notInstalledCoverage.covered) covered.add(component)
      await page.unroute('**/preview.html?first-run*', firstRun)
    })

    test(`coverage page 10`, async () => {
      const page = getPage(); test.setTimeout(360_000);
      await page.goto('/preview.html?frame-wall=conversation&frame-tool=changes')
      await expect(page.getByRole('tablist', { name: 'Changes view' }).getByRole('tab', { name: 'Changes', exact: true, selected: true })).toBeVisible()
      await expect(page.locator('[data-slot="tool-body"]:visible')).toBeVisible()
      const workChangesCoverage = await collectCoverage(page)
      expect(workChangesCoverage.covered).toContain('components/WorkToolContents.tsx#WorkChangesView')
      for (const component of workChangesCoverage.covered) covered.add(component)
      await page.goto('/preview.html?frame-wall=conversation&frame-explorer=git')
      await page.locator('[data-slot="top-bar"]:visible').getByRole('button', { name: 'Files', exact: true }).click()
      const files = page.locator('[data-frame-region="right"]')
      await expect(files.locator('[data-explorer-head]')).toContainText('Changed 4')
      await expect(files.getByRole('button', { name: 'app', exact: true })).toBeVisible()
      await expect(files.getByRole('button', { name: 'Go to file', exact: true })).toBeVisible()
      const filesCoverage = await collectCoverage(page)
      expect(filesCoverage.covered).toContain('panels/FilesPane.tsx#FilesPane')
      expect(filesCoverage.covered).toContain('editor/index.ts#Explorer')
      for (const component of filesCoverage.covered) covered.add(component)
      await page.goto('/preview.html?frame-wall=conversation&frame-editor-mode=source')
      await expect(page.locator('[data-slot="editor-main"] .cm-content')).toBeVisible()
      const editorCoverage = await collectCoverage(page)
      expect(editorCoverage.covered).toContain('editor/index.ts#FileTabs')
      expect(editorCoverage.covered).toContain('editor/index.ts#EditorMain')
      for (const component of editorCoverage.covered) covered.add(component)
      const editor = page.locator('[data-slot="editor-main"]')
      await editor.getByRole('radio', { name: /^Changes \+/ }).click()
      await expect(editor.locator('.cm-deletedChunk')).toBeVisible()
      const changesCoverage = await collectCoverage(page)
      expect(changesCoverage.covered).toContain('editor/index.ts#MergeView')
      for (const component of changesCoverage.covered) covered.add(component)
      await editor.getByRole('tab', { name: 'README.md', exact: true }).click()
      await expect(editor.getByRole('heading', { name: 'Storefront', exact: true })).toBeVisible()
      const markdownCoverage = await collectCoverage(page)
      expect(markdownCoverage.covered).toContain('editor/index.ts#MarkdownView')
      for (const component of markdownCoverage.covered) covered.add(component)
    })

    test(`coverage page 11`, async () => {
      const page = getPage(); test.setTimeout(360_000);
      await page.goto('/preview.html?frame-wall=team')
      const heldTeam = page.locator('[data-frame-id="frame-wall"]')
      await selectTeamPage(heldTeam, 'room')
      const heldComposer = heldTeam.locator('[data-slot="room-body"] [data-slot="composer"]:visible').first()
      const heldDraft = heldComposer.locator('textarea').first()
      await heldDraft.fill('Keep this coverage draft while messages are held.')
      await heldComposer.getByRole('button', { name: 'Send to', exact: true }).click()
      await page.getByRole('switch', { name: 'Board-only', exact: true }).click()
      await expect(heldComposer.getByText('Board-only', { exact: true })).toBeVisible()
      await expect(heldDraft).toHaveValue('Keep this coverage draft while messages are held.')
      await expect(heldDraft).toBeEnabled()
      const holdingCoverage = await collectCoverage(page)
      expect(holdingCoverage.covered).toContain('components/RoomMessaging.tsx#HoldingMessagesChip')
      for (const component of holdingCoverage.covered) covered.add(component)
    })

    test(`coverage page 12`, async () => {
      const page = getPage(); test.setTimeout(360_000);
      await page.goto('/preview.html?run-dock')
      const runFrame = page.locator('#run-dock-frame')
      await selectTeamPage(runFrame, 'run')
      await runFrame.locator('[data-row][data-kind="card"]').first().click()
      await expect(runFrame.locator('[data-slot="tool-body"]:visible [data-slot="run-inspector"]')).toBeVisible()
      for (const component of (await collectCoverage(page)).covered) covered.add(component)
      await closeTeamDetails(runFrame)
      await selectRunView(runFrame, 'Timeline')
      await expect(runFrame.locator('[data-slot="workbench-main"] [data-slot="run-steps"]')).toBeVisible()
      for (const component of (await collectCoverage(page)).covered) covered.add(component)
    })

    test(`coverage page 13`, async () => {
      const page = getPage(); test.setTimeout(360_000);
      await page.goto('/preview.html?storage=page')
      await expect(page.getByRole('button', { name: 'Review…', exact: true })).toBeVisible()
      const storageCoverage = await collectCoverage(page)
      expect(storageCoverage.covered).toContain('components/Storage.tsx#StorageSection')
      for (const component of storageCoverage.covered) covered.add(component)
      // Kept worktrees, and discarding one, are Archive's. This one holds commits on no branch, and a file Git has only part of.
      await page.goto('/preview.html?partly&lost-commits')
      const archive = page.locator('[data-frame-id="settings-archive"]')
      await archive.getByRole('button', { name: 'Review the workspace settings actions', exact: true }).first().click()
      await page.getByRole('menuitem', { name: 'Discard worktree…', exact: true }).click()
      const discard = page.getByRole('alertdialog', { name: 'Discard worktree?' })
      await expect(discard).toContainText('This also deletes 1 commit that is on no branch')
      const discardCoverage = await collectCoverage(page)
      expect(discardCoverage.covered).toEqual(expect.arrayContaining(['components/DiscardWorktree.tsx#DiscardWorktree',
        'components/WorktreeAlerts.tsx#LostCommits', 'components/WorktreeAlerts.tsx#PartlyInGitFiles']))
      for (const component of discardCoverage.covered) covered.add(component)
    })

    test(`coverage page 14`, async () => {
      const page = getPage(); test.setTimeout(360_000);
      await page.goto('/preview.html?history')
      await expect(page.locator('[data-frame-id="history-rows"]').getByRole('button', { name: 'Trace the slow startup', exact: true })).toBeVisible()
      await expect(page.locator('[data-frame-id="history-agent-done"]').getByRole('button', { name: 'Browse', exact: true })).toBeVisible()
      const historyCoverage = await collectCoverage(page)
      expect(historyCoverage.covered).toContain('components/History.tsx#HistorySection')
      expect(historyCoverage.covered).toContain('components/History.tsx#AgentHistory')
      for (const component of historyCoverage.covered) covered.add(component)
      expect(historyCoverage.allComponents).toEqual(expect.arrayContaining([
        'components/Settings.tsx#Settings',
        'components/usage/ActivityView.tsx#ActivityView',
        'panels/Workbench.tsx#Workbench',
      ]))
    })

    test(`coverage page 15`, async () => {
      const page = getPage(); test.setTimeout(360_000);
      await page.goto('/preview.html?board-list')
      const boardFrame = page.locator('[data-frame-id="board-list-page"]')
      await boardFrame.getByRole('button', { name: 'View', exact: true }).click()
      await page.getByRole('menuitem', { name: 'List', exact: true }).click()
      await expect(boardFrame.getByRole('table', { name: 'Jobs', exact: true })).toBeVisible()
      for (const component of (await collectCoverage(page)).covered) covered.add(component)
    })
    test('coverage page: simulator pane and settings', async () => {
      const page = getPage()
      await page.setViewportSize({ width: 420, height: 900 })
      await page.goto('/preview.html?frame-wall=conversation')
      await page.locator('[data-slot="top-bar"]:visible').getByRole('button', { name: 'More', exact: true }).click()
      await page.getByRole('menuitemradio', { name: 'Simulator', exact: true }).click()
      await expect(page.getByText('Waiting for the first capture', { exact: true })).toBeVisible()
      const pane = await collectCoverage(page)
      expect(pane.covered).toContain('components/SimulatorPane.tsx#SimulatorPane')
      for (const component of pane.covered) covered.add(component)

      await page.getByRole('button', { name: 'Simulator settings', exact: true }).click()
      await expect(page.getByRole('combobox', { name: 'Default simulator' })).toBeVisible()
      const settings = await collectCoverage(page)
      expect(settings.covered).toContain('components/SimulatorSettings.tsx#SimulatorSettingsSection')
      for (const component of settings.covered) covered.add(component)
    })

    test('coverage page: answer attachments, Send later and a quoted selection', async () => {
      const page = getPage()
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.goto('/preview.html?typed-answers')
      await page.locator('[data-frame-id="typed-answers-text"]').getByRole('button', { name: 'Attach', exact: true }).click()
      await expect(page.getByRole('textbox', { name: 'Find a workspace file' })).toBeVisible()
      const answer = await collectCoverage(page)
      expect(answer.covered).toContain('components/AnswerFilePicker.tsx#AnswerFilePicker')
      for (const component of answer.covered) covered.add(component)

      await page.goto('/preview.html?frame-wall=conversation')
      await page.locator('[data-slot="composer"] textarea:visible').first().fill('Summarise what changed today')
      await expect(page.getByRole('button', { name: 'Send later', exact: true })).toBeVisible()
      const timed = await collectCoverage(page)
      expect(timed.covered).toContain('components/SendLater.tsx#SendLater')
      for (const component of timed.covered) covered.add(component)

      await page.locator('[data-part="answer"] p:visible').first().evaluate(node => document.getSelection()!.selectAllChildren(node))
      await expect(page.getByRole('button', { name: /Quote in message/ })).toBeVisible()
      const quoted = await collectCoverage(page)
      expect(quoted.covered).toContain('editor/index.ts#QuoteReply')
      for (const component of quoted.covered) covered.add(component)
    })

    test('coverage page: an assistant that asks, one that names a folder, and connecting one', async () => {
      const page = getPage()
      await page.setViewportSize({ width: 1440, height: 900 })
      for (const [query, component, shown] of [
        ['frame-wall=conversation&frame-assistants=ask', 'components/Assistants.tsx#AssistantAsk', page.getByRole('alertdialog', { name: 'Allow this assistant?', exact: true })],
        ['frame-wall=conversation&frame-assistants=project', 'components/Assistants.tsx#AssistantProject', page.getByRole('alertdialog', { name: 'Add this folder as a project?', exact: true })],
        ['frame-wall=settings&frame-section=permissions&frame-assistants=connect', 'components/ConnectAssistant.tsx#ConnectAssistantRow', page.getByText('Connect an assistant', { exact: true })],
      ] as const) {
        await page.goto(`/preview.html?${query}`)
        await expect(shown).toBeVisible()
        const assistants = await collectCoverage(page)
        expect(assistants.covered).toContain(component)
        for (const each of assistants.covered) covered.add(each)
      }
    })

    test(`coverage page: conflict view`, async () => {
      const page = getPage(); test.setTimeout(360_000);
      await page.goto('/preview.html?conflict-view=pane')
      await expect(page.locator('[data-frame-id="conflict-view-pane"]').getByRole('button', { name: 'Keep current' }).first()).toBeVisible()
      const conflictCoverage = await collectCoverage(page)
      expect(conflictCoverage.covered).toContain('components/ConflictView.tsx#ConflictView')
      for (const component of conflictCoverage.covered) covered.add(component)
    })

    test(`coverage page: plugin secrets`, async () => {
      const page = getPage(); test.setTimeout(360_000);
      await page.goto('/preview.html?frame-wall=plugins&frame-plugin-page=secrets')
      await expect(page.getByRole('region', { name: 'Secrets' })).toBeVisible()
      const secretsCoverage = await collectCoverage(page)
      expect(secretsCoverage.covered).toContain('components/PluginSecrets.tsx#PluginSecrets')
      for (const component of secretsCoverage.covered) covered.add(component)
    })

    test('coverage page: an agent\'s own page', async () => {
      const page = getPage(); test.setTimeout(360_000);
      await page.goto('/preview.html?runtime-cost&accounts=pool')
      await page.locator('[data-slot="agent-row"]').first().click()
      await expect(page.getByRole('switch', { name: /works when I'm away$/ })).toBeVisible()
      const agentCoverage = await collectCoverage(page)
      expect(agentCoverage.covered).toContain('components/AgentAwayRow.tsx#AgentAwayRow')
      for (const component of agentCoverage.covered) covered.add(component)
    })

    for (const [item, query] of (['', '?composer']).entries()) test(`coverage page 16: query ${item}`, async () => {
      const page = getPage(); test.setTimeout(360_000);
      await page.goto(`/preview.html${query}`)
      await settleCoveragePage(page)
      for (const component of (await sweepSelectsForCoverage(page)).covered) covered.add(component)
    })

    test("coverage page: design inventory", async () => {
      const page = getPage(); test.setTimeout(360_000);
      await page.goto('/design.html')
      await settleCoveragePage(page)
      {
        const result = await collectCoverage(page)
        for (const file of result.covered) covered.add(file)
      }
      const boardNav = page.getByRole('navigation').filter({ has: page.getByText('Design system', { exact: true }) })
      const boardControls = boardNav.locator(':scope > button')
      const boardLabels = [...new Set(await boardControls.allTextContents())]
        .map((label) => label.trim())
        .filter(Boolean)
      expect(boardLabels).toEqual(PAGE_ITEMS.boards)
    })

    for (const label of PAGE_ITEMS.boards) test(`coverage board: ${label}`, async () => {
      const page = getPage();
      if (new URL(page.url()).pathname !== '/design.html') { await page.goto('/design.html'); await settleCoveragePage(page) }
      const boardNav = page.getByRole('navigation').filter({ has: page.getByText('Design system', { exact: true }) });
      const board = boardNav.getByRole('button', { name: label, exact: true })
      await expect(board).toHaveCount(1)
      await board.click()
      const selected = boardNav.locator(':scope > button[data-selected="true"]')
      await expect(selected).toHaveCount(1)
      await expect(selected).toHaveText(label)
      const isProductSurface = await board.evaluate((button) => {
        let heading = button.previousElementSibling
        while (heading?.tagName === 'BUTTON') heading = heading.previousElementSibling
        return heading?.textContent?.trim() === 'Product Surfaces'
      })
      if (isProductSurface) await waitForLazyBoardToSettle(page, label)
      if (label === 'Library') {
        await expect(page.locator('[data-slot="skill-card"]').first()).toBeVisible()
        await expect(page.locator('[data-slot="skill-list"] [data-slot="skill-row"]').first()).toBeVisible()
      }
      const result = await collectCoverage(page)
      for (const file of result.covered) covered.add(file)
      if (label === 'Library') expect(result.covered).toEqual(expect.arrayContaining(['components/SkillRow.tsx#SkillList', 'components/SkillRow.tsx#SkillRow']))
      if (label === 'Panels') expect(result.covered).toContain('panels/Workbench.tsx#Workbench')
    })
  }, {}, { pageLifetime: 'case' })
})
