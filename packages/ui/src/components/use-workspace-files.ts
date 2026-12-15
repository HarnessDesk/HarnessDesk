import { useEffect, useState } from 'react'
import type { FileMatch, RuntimeId } from '@harnessdesk/protocol'
import { useStore } from '../state/context'

/** Search the conversation's workspace using the same ranking as the composer. */
export const useWorkspaceFiles = (root: string | null | undefined, query: string | null, runtime: RuntimeId | null) => {
  const store = useStore()
  const [result, setResult] = useState<{
    root: string
    query: string
    runtime: RuntimeId | null
    files: readonly FileMatch[]
  } | null>(null)
  useEffect(() => {
    if (query === null || !root) return
    let cancelled = false
    const retain = (files: readonly FileMatch[]) => {
      if (!cancelled) setResult({ root, query, runtime, files })
    }
    const timer = window.setTimeout(() => {
      void store.transport.request('workspace/files', {
        root,
        query,
        limit: 8,
        ...(runtime ? { runtime } : {}),
      }).then(retain, () => retain([]))
    }, 90)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [query, root, runtime, store])
  return result?.root === root && result?.query === query && result?.runtime === runtime ? result.files : null
}
