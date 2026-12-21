import type { Page } from '@playwright/test'

/**
 * Runs inside the page. Imports `coverage-registry.ts` fresh (this page's own
 * module graph, so every reference it holds is `===` to whatever that same
 * page mounted), builds a reference → component map from every visual export,
 * then walks every element's fiber chain — the same walk `rendered2.mjs`
 * uses — matching each ancestor's `type` (and a forwardRef's `.render`, and a
 * memo's `.type`, the two wrapper shapes a plain name/reference check would
 * otherwise miss) against that map. Returns the full component list once (it
 * does not change page to page) and the set this page load covered.
 */
export const settleCoveragePage = async (page: Page): Promise<void> => {
  await page.waitForFunction(() => (document.getElementById('root')?.childElementCount ?? 0) > 0)
  await page.evaluate(async () => {
    await document.fonts.ready
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  })
}

export const collectCoverage = (page: Page): Promise<{ allComponents: readonly string[]; covered: readonly string[] }> =>
  page.evaluate(async () => {
    const mod = (await import('/src/preview/coverage-registry.ts')) as {
      coverageRegistry: readonly { file: string; exports: Readonly<Record<string, unknown>> }[]
      isVisualComponentExport: (name: string, value: unknown) => boolean
    }
    const refToComponents = new Map<unknown, string[]>()
    const allComponents: string[] = []
    for (const entry of mod.coverageRegistry) {
      for (const [name, value] of Object.entries(entry.exports)) {
        if (!mod.isVisualComponentExport(name, value)) continue
        const component = `${entry.file}#${name}`
        allComponents.push(component)
        const list = refToComponents.get(value)
        if (list) list.push(component)
        else refToComponents.set(value, [component])
      }
    }

    const covered = new Set<string>()
    const isVisible = (element: Element): boolean =>
      element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && element.getClientRects().length > 0
    // Earn a reference from a visible leaf once per page state. Unrelated
    // DOM and ancestry already credited by a sibling need no geometry probe.
    const seenFibers = new Set<unknown>()
    for (const el of document.querySelectorAll('*')) {
      const key = Object.keys(el).find((k) => k.startsWith('__reactFiber$'))
      if (!key) continue
      const chain: any[] = []
      const pending = new Set<string>()
      const consider = (candidate: unknown): void => {
        for (const name of refToComponents.get(candidate) ?? []) if (!covered.has(name)) pending.add(name)
      }
      let fiber: any = (el as unknown as Record<string, unknown>)[key]
      while (fiber && !seenFibers.has(fiber)) {
        chain.push(fiber)
        const type = fiber.type
        consider(type)
        consider(fiber.elementType)
        if (type && typeof type === 'object') { consider(type.render); consider(type.type) }
        fiber = fiber.return
      }
      // Hidden leaves cannot earn new references; leave their ancestry for
      // a visible sibling, including content mounted through a portal.
      if (pending.size > 0 && !isVisible(el)) continue
      for (const member of chain) seenFibers.add(member)
      for (const name of pending) covered.add(name)
    }
    // A destination registers slots; the visible host renders them as a
    // sibling, so no DOM leaf has the registrar in its ancestry. Credit the
    // exact mounted reference only when its active scope has a visible host.
    const registryEntry = (file: string) => mod.coverageRegistry.find(entry => entry.file === file)?.exports
    const registrar = registryEntry('panels/destination-page.tsx')?.DestinationBar
    const pageScope = registryEntry('panels/destination-page.tsx')?.DestinationPageScope
    const outlet = registryEntry('panels/top-bar.tsx')?.TopBarOutlet
    const owners = new Set<string>()
    for (const bar of document.querySelectorAll('[data-slot="top-bar"]')) {
      if (!isVisible(bar)) continue
      const key = Object.keys(bar).find(name => name.startsWith('__reactFiber$'))
      if (!key) continue
      let fiber: any = (bar as unknown as Record<string, unknown>)[key]
      while (fiber) {
        if (fiber.type === outlet && typeof fiber.memoizedProps?.owner === 'string') owners.add(fiber.memoizedProps.owner)
        fiber = fiber.return
      }
    }
    const visited = new Set<unknown>()
    const inspect = (first: any): void => {
      for (let fiber = first; fiber; fiber = fiber.sibling) {
        if (visited.has(fiber)) continue
        visited.add(fiber)
        if (fiber.stateNode instanceof Element) continue
        if (fiber.type === registrar && fiber.child === null) {
          let scope: any = null, host: Element | null = null
          for (let parent = fiber.return; parent; parent = parent.return) {
            if (parent.type === pageScope && scope === null) scope = parent.memoizedProps
            if (parent.stateNode instanceof Element && host === null) host = parent.stateNode
          }
          if (scope?.active && owners.has(scope.owner) && host && isVisible(host)) {
            for (let parent = fiber; parent; parent = parent.return) {
              const names = refToComponents.get(parent.type)
              if (names) for (const name of names) covered.add(name)
              if (parent.type === pageScope) break
            }
          }
        }
        inspect(fiber.child)
      }
    }
    for (const fiber of seenFibers as Set<any>) inspect(fiber.child)
    return { allComponents, covered: [...covered] }
  })

/**
 * The same reference-matching pass as `collectCoverage`, but run once after
 * every value of every `<select>` on the page (a dial's own dropdown) —
 * inlined into a single `page.evaluate` so the whole sweep costs one round
 * trip rather than hundreds. Hundreds of `locator.evaluate()`/
 * `waitForTimeout()` calls each carry their own protocol round trip; at
 * ~150ms apiece that alone blew this suite's ~60s budget before design.html
 * was even reached.
 *
 * Values are set the way a person's own choice reaches React — set `.value`,
 * dispatch `change` — never `selectOption()`: a dial that opens a full-page
 * dialog moves the whole document (the dialog sits after every frame in the
 * DOM, and opening one scrolls the page to it), and `selectOption`'s own
 * actionability-then-verify loop never resolves against a `<select>` that
 * just became unreachable that way.
 */
export const sweepSelectsForCoverage = (
  page: Page,
  { delayedRevealProbe = false }: { delayedRevealProbe?: boolean } = {},
): Promise<{ covered: readonly string[]; delayedReveal: boolean | null; stateElementsVisited: number }> =>
  page.evaluate(async ({ delayedRevealProbe }) => {
    const mod = (await import('/src/preview/coverage-registry.ts')) as {
      coverageRegistry: readonly { file: string; exports: Readonly<Record<string, unknown>> }[]
      isVisualComponentExport: (name: string, value: unknown) => boolean
    }
    const refToComponents = new Map<unknown, string[]>()
    for (const entry of mod.coverageRegistry) {
      for (const [name, value] of Object.entries(entry.exports)) {
        if (!mod.isVisualComponentExport(name, value)) continue
        const component = `${entry.file}#${name}`
        const list = refToComponents.get(value)
        if (list) list.push(component)
        else refToComponents.set(value, [component])
      }
    }
    const covered = new Set<string>()
    const isVisible = (element: Element): boolean =>
      element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && element.getClientRects().length > 0
    let collections = 0, stateElementsVisited = 0
    const collect = (roots: readonly ParentNode[] = [document]): void => {
      collections++
      // Keep this set local to a collection: each dial value is a distinct
      // page state and can reveal a different mounted subtree.
      const seenFibers = new Set<unknown>()
      // Mutation records often name both a specimen and many of its nested
      // descendants. Expand only the outermost roots: deduplicating elements
      // after querySelectorAll still repeats each descendant's whole subtree.
      const rootSet = new Set(roots)
      const elements = new Set<Element>()
      for (const root of rootSet) {
        let ancestor = root.parentNode
        while (ancestor && !rootSet.has(ancestor)) ancestor = ancestor.parentNode
        if (ancestor) continue
        if (root instanceof Element) elements.add(root)
        for (const element of root.querySelectorAll('*')) elements.add(element)
      }
      for (const el of elements) {
        if (collections > 1) stateElementsVisited++
        const key = Object.keys(el).find(k => k.startsWith('__reactFiber$'))
        if (!key) continue
        // Visibility is expensive on a page containing every specimen. Only
        // a reference not already earned can add coverage in this dial state.
        const chain: any[] = []
        const pending = new Set<string>()
        let fiber: any = (el as unknown as Record<string, unknown>)[key]
        const consider = (candidate: unknown): void => {
          for (const name of refToComponents.get(candidate) ?? []) if (!covered.has(name)) pending.add(name)
        }
        while (fiber && !seenFibers.has(fiber)) {
          chain.push(fiber)
          const type = fiber.type
          consider(type)
          consider(fiber.elementType)
          if (type && typeof type === 'object') { consider(type.render); consider(type.type) }
          fiber = fiber.return
        }
        // Hidden leaves never earn new ancestors: a visible sibling may do so.
        if (pending.size > 0 && !isVisible(el)) continue
        for (const member of chain) seenFibers.add(member)
        for (const name of pending) covered.add(name)
      }

      // A destination registers slots; the visible host renders them as a
      // sibling, so no DOM leaf has the registrar in its ancestry. Credit the
      // exact mounted reference only when its active scope has a visible host.
      const registryEntry = (file: string) => mod.coverageRegistry.find(entry => entry.file === file)?.exports
      const registrar = registryEntry('panels/destination-page.tsx')?.DestinationBar
      const pageScope = registryEntry('panels/destination-page.tsx')?.DestinationPageScope
      const outlet = registryEntry('panels/top-bar.tsx')?.TopBarOutlet
      const owners = new Set<string>()
      for (const bar of document.querySelectorAll('[data-slot="top-bar"]')) {
        if (!isVisible(bar)) continue
        const key = Object.keys(bar).find(name => name.startsWith('__reactFiber$'))
        if (!key) continue
        let fiber: any = (bar as unknown as Record<string, unknown>)[key]
        while (fiber) {
          if (fiber.type === outlet && typeof fiber.memoizedProps?.owner === 'string') owners.add(fiber.memoizedProps.owner)
          fiber = fiber.return
        }
      }
      const visited = new Set<unknown>()
      const inspect = (first: any): void => {
        for (let fiber = first; fiber; fiber = fiber.sibling) {
          if (visited.has(fiber)) continue
          visited.add(fiber)
          if (fiber.stateNode instanceof Element) continue
          if (fiber.type === registrar && fiber.child === null) {
            let scope: any = null, host: Element | null = null
            for (let parent = fiber.return; parent; parent = parent.return) {
              if (parent.type === pageScope && scope === null) scope = parent.memoizedProps
              if (parent.stateNode instanceof Element && host === null) host = parent.stateNode
            }
            if (scope?.active && owners.has(scope.owner) && host && isVisible(host)) {
              for (let parent = fiber; parent; parent = parent.return) {
                const names = refToComponents.get(parent.type)
                if (names) for (const name of names) covered.add(name)
                if (parent.type === pageScope) break
              }
            }
          }
          inspect(fiber.child)
        }
      }
      for (const fiber of seenFibers as Set<any>) inspect(fiber.child)
    }
    // React receives the `change` synchronously, then may place an effect's
    // state-gated subtree in the next render. Two animation frames make that
    // rendered state observable without a timing guess per option.
    // Let change-handler microtasks register their frames first. Otherwise
    // our second-frame continuation can collect before an effect's second
    // frame appends its portal, and the neutral reset hides the missed state.
    const settle = (): Promise<void> => new Promise((resolve) => queueMicrotask(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    const setValue = (select: HTMLSelectElement, value: string): void => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')!.set!
      setter.call(select, value)
      select.dispatchEvent(new Event('change', { bubbles: true }))
    }
    const probe = delayedRevealProbe ? (() => {
      const select = document.createElement('select')
      select.add(new Option('off', 'off'), undefined)
      select.add(new Option('on', 'on'), undefined)
      const reveal = document.createElement('span')
      reveal.hidden = true
      select.addEventListener('change', () => {
        if (select.value === 'on') {
          // A chosen state commits first; its effect reveals dependent content
          // on the next frame, as a React effect can do.
          queueMicrotask(() => requestAnimationFrame(() => requestAnimationFrame(() => { reveal.hidden = false })))
        }
      })
      document.body.append(select, reveal)
      return { select, reveal }
    })() : null
    collect()
    // Only the dial's specimen and DOM changed by its effect can earn new
    // references after the initial inventory. Portals are included by observing
    // additions and attribute changes anywhere in the document.
    const changed = new Set<Element>()
    const observe = (records: MutationRecord[]): void => {
      for (const record of records) {
        if (record.type === 'attributes' && record.target instanceof Element) changed.add(record.target)
        if (record.type === 'characterData' && record.target.parentElement) changed.add(record.target.parentElement)
        for (const node of record.addedNodes) if (node instanceof Element) changed.add(node)
      }
    }
    const observer = new MutationObserver(observe)
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true })
    const selects = probe ? [probe.select] : [...document.querySelectorAll('select')]
    for (const select of selects) {
      const values = [...select.options].map((option) => option.value)
      const neutral = values[0]
      for (const value of values) {
        changed.clear()
        setValue(select, value)
        await settle()
        observe(observer.takeRecords())
        const specimen = select.closest('[data-frame-id]') ?? (select.parentElement === document.body ? select : select.parentElement ?? select)
        collect([specimen, ...changed].filter(element => element.isConnected))
      }
      if (select.value !== neutral && neutral !== undefined) {
        setValue(select, neutral)
        await settle()
      }
    }
    observer.disconnect()
    const delayedReveal = probe ? !probe.reveal.hidden : null
    probe?.select.remove()
    probe?.reveal.remove()
    return { covered: [...covered], delayedReveal, stateElementsVisited }
  }, { delayedRevealProbe })
