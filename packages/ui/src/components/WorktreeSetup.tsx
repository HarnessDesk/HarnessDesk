import { useState } from 'react'
import { ActionError, Button, CodeText, Row, Rows, SectionBody, Toolbar, ToolProse, ToolSection } from '../design'
import { sanitizeText } from '../lib/sanitize'
import { projectNeedsOpening } from '../lib/workspace-recovery'
import { useProjectCommands } from './ProjectCommands'

/** What a setup command is for, and where it is kept, said once where none is saved yet. */
const SETUP_PURPOSE = 'A setup command prepares a new worktree before work starts in it, such as installing its packages. It runs only when you press Run setup. Save one here, or in Settings › Workspaces.'

/**
 * A refusal about the desk's own checkout is not the person's to act on, and
 * its absolute path says nothing they can use; it reads as a fact instead.
 */
const setupProblem = (problem: string): string =>
  projectNeedsOpening(problem) ? 'The setup command can be read once this worktree’s project is open.' : problem

/** Mounting, saving or creating a checkout never executes setup. Only this click does. */
export const WorktreeSetup = ({ root, cwd }: { root: string; cwd: string | null }) => {
  const { store, commands, problem, settle } = useProjectCommands(root), [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const command = commands?.setup
  const suggested = !command ? commands?.suggestedSetup ?? null : null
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
    // Setup alone: the host keeps the saved run command, even one edited after this card read it.
    try { settle(await store.transport.request('workspace/commands/set', { root, setup })) }
    catch (thrown) { setError(thrown instanceof Error ? thrown.message : String(thrown)) }
    finally { setBusy(false) }
  }
  const edit = () => store.openDestination({ kind: 'settings', route: { kind: 'project', root } })
  // Nothing saved is a fact about the project, not a task for this message:
  // the card folds to one line that says so, and opens on its sentence and its
  // offers (blind test round 11). A saved command stays open, ready to run.
  const none = !command
  return <ToolSection key={none ? 'none' : 'saved'} label="Worktree setup" fold={none} defaultOpen={!none}
    value={commands && none ? 'None saved' : undefined}
    valueTitle={commands && none ? 'No setup command saved for this project. Open to see what one does and save one.' : undefined}><SectionBody spacing="inline">
    {!commands ? <ToolProse>{problem ? setupProblem(problem) : 'Reading setup command…'}</ToolProse> : <Rows><Row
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
