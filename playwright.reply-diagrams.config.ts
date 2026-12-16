import { existsSync } from 'node:fs'

import { defineConfig } from '@playwright/test'

import uiSystem from './playwright.ui-system.config'

const builds = [
  ['packages/server/dist/src/server.js', 'pnpm -s build:node'],
  ['packages/ui/dist/.vite/manifest.json', 'pnpm --filter @harnessdesk/ui build --manifest'],
  ['packages/ui/dist/design.html', 'pnpm --filter @harnessdesk/ui build --manifest'],
  ['packages/ui/dist-site-demo/index.html', 'pnpm --filter @harnessdesk/ui build:site-demo'],
] as const
const missing = builds.filter(([file]) => !existsSync(new URL(file, import.meta.url)))
if (missing.length > 0) {
  const commands = [...new Set(missing.map(([, command]) => command))]
  throw new Error('Missing production diagram builds. Run from the worktree root first:\n' + commands.join('\n'))
}

const port = Number(process.env.PLAYWRIGHT_UI_SYSTEM_PORT ?? 5679)
const origin = `http://127.0.0.1:${port}`

export default defineConfig({
  ...uiSystem,
  testMatch: 'reply-diagrams.spec.ts',
  outputDir: './output/playwright/reply-diagrams/results',
  reporter: 'list',
  metadata: { diagramProduction: true },
  workers: 1,
  use: { ...uiSystem.use, baseURL: origin },
  webServer: {
    command: `node e2e/ui-system/serve-built-ui.mjs ${port}`,
    url: `${origin}/design.html`,
    reuseExistingServer: false,
  },
})
