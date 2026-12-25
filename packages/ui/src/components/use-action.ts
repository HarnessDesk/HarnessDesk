import { useState } from 'react'

/** One press at a time on what a page asks the desk to do, and what the desk said when it did not. */
export const useAction = () => {
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null)
  const run = async (action: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true); setError(null)
    try { await action(); return true }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'HarnessDesk did not answer.'); return false }
    finally { setBusy(false) }
  }
  return { busy, error, run }
}
