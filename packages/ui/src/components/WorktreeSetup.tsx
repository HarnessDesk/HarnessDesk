import { useState } from 'react'
import type { ProjectCommands } from '@harnessdesk/protocol'
import { ActionError, Button, CodeText, Row, Rows, SectionBody, Toolbar, ToolProse, ToolSection } from '../design'
import { sanitizeText } from '../lib/sanitize'
import { useProjectCommands } from './ProjectCommands'

/** What a setup command is for, said once where none is saved yet. */
const SETUP_PURPOSE = 'Prepares each new worktree before work starts, such as installing its packages; it runs when you press Run setup.'

/** Mounting, saving or creating a checkout never executes setup. Only this click does. */
export const WorktreeSetup = ({ root, cwd }: { root: string; cwd: string | null }) => {
  const { store, commands: read, problem } = useProjectCommands(root), [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState<{ root: string; commands: ProjectCommands } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const commands = saved?.root === root ? saved.commands : read
  const command = commands?.setup
  const suggested = !command ? read?.suggestedSetup ?? null : null
  const run = async () => {
    if (!command) return
    setBusy(true)
    try {
      if (cwd) await store.openTerminal({ cwd, command })
      else await store.runWorktreeSetup(command)
    } finally { setBusy(false) }
  }
  /** Saves the detected command exactly as project settings › Commands would; it does not run it. */
  const use = async (setup: string) => {
    setBusy(true); setError(null)
    try { setSaved({ root, commands: await store.transport.request('workspace/commands/set', { root, run: commands?.run ?? null, setup }) }) }
    catch (thrown) { setError(thrown instanceof Error ? thrown.message : String(thrown)) }
    finally { setBusy(false) }
  }
  const edit = () => store.openDestination({ kind: 'settings', route: { kind: 'project', root } })
  return <ToolSection label="Worktree setup"><SectionBody spacing="inline">
    {!commands ? <ToolProse>{problem ?? 'Reading setup command…'}</ToolProse> : <Rows><Row
      title={command ? <CodeText>{sanitizeText(command)}</CodeText> : 'No setup command saved'}
      desc={command ? undefined : SETUP_PURPOSE}
      control={command ? <Button variant="outline" size="sm" disabled={busy} onClick={() => void run()}>{busy ? 'Starting…' : 'Run setup'}</Button>
        : suggested ? <Toolbar>
          <Button variant="secondary" size="sm" disabled={busy} title="Save it as this project's setup command" onClick={() => void use(suggested)}>Use <CodeText>{sanitizeText(suggested)}</CodeText></Button>
          <Button variant="ghost" size="sm" disabled={busy} onClick={edit}>Other…</Button>
        </Toolbar>
        : <Button variant="secondary" size="sm" onClick={edit}>Save setup command</Button>} /></Rows>}
    {error && <ActionError>{error}</ActionError>}
  </SectionBody></ToolSection>
}
