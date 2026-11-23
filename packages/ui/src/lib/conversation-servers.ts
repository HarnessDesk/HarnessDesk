import type { BackgroundTask } from '@harnessdesk/protocol'
import { sanitizeText } from './sanitize'

/** A projection of the agent's registry only; never an OS process or port scan. */
export const conversationServers = (tasks: readonly BackgroundTask[]): readonly { task: BackgroundTask; urls: readonly string[] }[] => tasks.flatMap(task => {
  if (task.state !== 'running' || task.kind !== 'command' || !task.command) return []
  const urls = new Set<string>()
  for (const match of sanitizeText(task.output ?? '').matchAll(/https?:\/\/[^\s<>"']+/gi)) {
    try {
      const url = new URL(match[0].replace(/[.,;)]+$/, ''))
      if (!url.username && !url.password && (url.hostname === 'localhost' || url.hostname === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(url.hostname))) urls.add(url.href)
    } catch { /* A partial printed URL is not an address yet. */ }
  }
  // A known serve command can be shown before its first ready message. The
  // registry's live state is the only liveness evidence; no port is invented.
  const serving = /(?:^|\s)(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:dev|serve|start)(?:\s|$)|vite(?:\s|$)|(?:next|nuxt)\s+dev(?:\s|$)|python[\d.]*\s+-m\s+http\.server(?:\s|$))/.test(task.command)
  return urls.size || serving ? [{ task, urls: [...urls] }] : []
})
