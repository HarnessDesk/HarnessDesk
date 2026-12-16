import { readdirSync, readFileSync } from 'node:fs'
import type { Plugin } from 'vite'

const root = new URL('../../', import.meta.url)

/** Both distributed UI builds carry the repository's notices with the assets. */
export const thirdPartyNotices = (): Plugin => ({
  name: 'third-party-notices',
  apply: 'build',
  generateBundle() {
    const files = ['THIRD_PARTY_NOTICES.md', ...readdirSync(new URL('licenses/', root)).map(file => `licenses/${file}`)]
    for (const fileName of files) {
      this.emitFile({ type: 'asset', fileName, source: readFileSync(new URL(fileName, root)) })
    }
  },
})
