import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { expect, type Page } from '@playwright/test'

const PREVIEW = fileURLToPath(new URL('../../packages/ui/src/preview', import.meta.url))
const DEMO_CHECKOUT = /\/Users\/[^/]+\/code\/HarnessDesk|\/\.(?:codex|claude|harnessdesk)\/worktrees/

/** The preview modules whose source names a demo checkout, by the path the dev server gives them. */
const demoCheckoutModules = (): ReadonlySet<string> => new Set(readdirSync(PREVIEW, { recursive: true, encoding: 'utf8' })
  .filter(file => /\.tsx?$/.test(file) && DEMO_CHECKOUT.test(readFileSync(join(PREVIEW, file), 'utf8')))
  .map(file => `/src/preview/${file.split('\\').join('/')}`))

/** Real controls on the synthetic preview store, including pointer/keyboard restore paths. */
export async function mountFocusFixture(page: Page) {
  // Only the fixtures that name a demo checkout are fetched again. Each fetch
  // is a connection of its own, and the preview has more modules than macOS
  // lets wait for one server (128): with three browsers opening it at once,
  // fetching all of them had most reset.
  const demo = demoCheckoutModules()
  await page.route(url => demo.has(url.pathname), async route => {
    const response = await route.fetch()
    // Synthetic fixtures use a demo checkout, including in hover titles. A
    // module's own `/@fs/` imports keep the real path, or they would 404 in a
    // checkout at one of these places and leave the page blank.
    const body = (await response.text())
      .replace(/(?<!\/@fs[^"'\s]*)\/Users\/[^/]+\/code\/HarnessDesk/g, '/work/harnessdesk')
      .replace(/(?<!\/@fs[^"'\s]*)\/\.(?:codex|claude|harnessdesk)\/worktrees/g, '/checkouts')
    await route.fulfill({ response, body })
  })
  await page.route('**/src/preview/main.tsx*', async route => {
    const response = await route.fetch()
    const source = await response.text()
    const reactUrl = /from "([^"\n]*\/react\.js[^"\n]*)"/.exec(source)?.[1]
    if (!reactUrl) throw new Error('preview React module import was not found')
    const entry = source.lastIndexOf('createRoot(container).render(')
    if (entry < 0) throw new Error('preview root render was not found')
    await route.fulfill({ response, body: `${source.replace('createRoot(container).render(', 'void (')}
      import focusReact from ${JSON.stringify(reactUrl)};
      import { CommandPalette } from '/src/components/CommandPalette.tsx';
      import { HarnessDeskAccountSection } from '/src/components/HarnessDeskAccount.tsx';
      import { Button, Dialog, Input, Search, DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from '/src/design/index.ts';
      // The palette's debounced reads need wire-shaped answers. The preview
      // transport's null fallback made files.map crash and unmount this root.
      const request = store.transport.request;
      store.transport.request = async (method, params) => {
        if (method === 'workspace/files') return [
          { path: '/work/harnessdesk/appearance.ts', relativePath: 'appearance.ts', score: 1, kind: 'file' },
        ].filter(file => file.relativePath.includes(params.query));
        if (method === 'session/search') return { data: [], nextCursor: null };
        if (method === 'transcripts/searchPage') return { hits: [], complete: true };
        return request(method, params);
      };
      store.patch({ harnessDeskAccount: { status: 'signedIn', account: { id: 'jane', name: 'Jane Doe', nickname: 'Jane at work', email: 'jane@example.com', pictureUrl: null }, desk: { name: 'Work Mac', reachable: false }, phones: [] } });
      const h = focusReact.createElement;
      const FocusFixture = () => {
        useTheme();
        const [open, setOpen] = focusReact.useState(null);
        const close = () => setOpen(null);
        return h('div', { style: { display: 'flex', gap: 24, padding: 24 } },
          h('section', { 'data-frame-id': 'sidebar-column', style: { width: 280, height: 720, flexShrink: 0 } },
            h(Sidebar, { onOpenSettings: close, onOpenPlugins: close, onOpenTeams: close, onOpenAgents: close, onOpenUsage: close, onBrowseFolders: close, onSignIn: close, onSearch: () => setOpen('palette') })),
          h('div', null,
          h('section', { 'aria-label': 'Focus settings', style: { width: 880, padding: 24, background: 'var(--hd-background)' } },
            h('h1', null, 'Settings · Account'),
            h(HarnessDeskAccountSection)),
            h('div', { style: { display: 'flex', gap: 8, marginTop: 16 } },
              h(Button, { onClick: () => setOpen('palette') }, 'Open palette'),
              h(Button, { onClick: () => setOpen('dialog') }, 'Open dialog'),
              h(DropdownMenu, null,
                h(DropdownMenuTrigger, { render: h(Button, null) }, 'Open focus menu'),
                h(DropdownMenuContent, null, h(DropdownMenuItem, null, 'Menu action')))),
            h(Input, { 'aria-label': 'Shared field' }),
            h(Search, { value: '', onChange: () => {}, placeholder: 'Shared search' }),
            open === 'palette' && h(CommandPalette, { host: { close, chooseFolder: close, openSettings: close, openUsage: close, openAgents: close, openFrontDoor: close } }),
            open === 'dialog' && h(Dialog, { title: 'Focus dialog', onClose: close, footer: h(Button, { onClick: close }, 'Done') },
              h(Input, { 'aria-label': 'Dialog field' })))
        );
      };
      createRoot(container).render(h(StoreProvider, { store }, h(FocusFixture)));
    ` })
  })
  await page.goto('/preview.html')
  await expect(page.getByRole('region', { name: 'Focus settings' })).toBeVisible()
  await page.evaluate(() => (window as any).__hdPreview.store.patch({ theme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light' }))
}

export const ringOf = (page: Page) => page.evaluate(() => {
  const node = document.activeElement as HTMLElement
  const style = getComputedStyle(node)
  return { outline: style.outlineStyle, shadow: /^(?:rgba\(0, 0, 0, 0\) 0px 0px 0px 0px(?:, )?)+$/.test(style.boxShadow) ? 'none' : style.boxShadow, border: style.borderColor,
    visible: node.matches(':focus-visible'), ring: getComputedStyle(document.body).getPropertyValue('--hd-ring').trim() }
})
