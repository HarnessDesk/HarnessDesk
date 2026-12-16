import { defineConfig } from '@playwright/test'

import uiSystem from './playwright.ui-system.config'

// Run after building the production UI with --manifest and the website demo.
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
