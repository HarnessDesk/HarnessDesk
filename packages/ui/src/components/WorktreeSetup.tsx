import { useState } from 'react'
import { Button, CodeText, Row, Rows, SectionBody, ToolProse, ToolSection } from '../design'
import { sanitizeText } from '../lib/sanitize'
import { useProjectCommands } from './ProjectCommands'

/** Mounting, saving or creating a checkout never executes setup. Only this click does. */
export const WorktreeSetup = ({ root, cwd }: { root: string; cwd: string | null }) => {
  const { store, commands, problem } = useProjectCommands(root), [busy, setBusy] = useState(false)
  const command = commands?.setup
  const run = async () => {
    if (!command) return
    setBusy(true)
    try {
      if (cwd) await store.openTerminal({ cwd, command: ['/bin/sh', '-c', command] })
      else await store.runWorktreeSetup(command)
    } finally { setBusy(false) }
  }
  return <ToolSection label="Worktree setup"><SectionBody spacing="inline">
    {!commands ? <ToolProse>{problem ?? 'Reading setup command…'}</ToolProse> : <Rows><Row
      title={command ? <CodeText>{sanitizeText(command)}</CodeText> : 'No setup command saved'}
      control={command ? <Button variant="outline" size="sm" disabled={busy} onClick={() => void run()}>{busy ? 'Starting…' : 'Run setup'}</Button>
        : <Button variant="secondary" size="sm" onClick={() => store.openDestination({ kind: 'settings', route: { kind: 'project', root } })}>Save setup command</Button>} /></Rows>}
  </SectionBody></ToolSection>
}
