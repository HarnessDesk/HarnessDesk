/**
 * The process that reads one plugin's page ports (`app-pages.mjs` starts one
 * for each plugin with a page open). Whatever a page sends, however large,
 * is read here and not in the desk's main process; this process passes on
 * only what keeps to the port's rules (`gatePage` in `app-bridge.mjs`).
 *
 * The desk hands it two ports for each page it opens: the page's own, and
 * the desk's end of that page's line. It holds nothing else, and decides
 * nothing about which plugin a page reaches.
 */
import { gatePage } from './app-bridge.mjs'

process.parentPort.on('message', ({ data, ports }) => {
  if (data !== 'harnessdesk-app:line' || ports?.length !== 2) return
  const [page, desk] = ports
  gatePage({ page, desk })
})
