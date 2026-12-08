import { useEffect, useState } from 'react'
import { sessionKey, type ProjectCommands as Commands, type ProjectCommandsRead, type Session, type SessionKey } from '@harnessdesk/protocol'
import { ActionError, Button, CodeText, Field, Input, Row, Rows, Section, SectionBody, ToolSection, Toolbar } from '../design'
import { useDestinationActive } from '../panels/destination-page'
import { useSnapshot, useStore } from '../state/context'
import { sanitizeText } from '../lib/sanitize'
import type { PaneId } from '../state/layout'

export const useProjectCommands = (root: string) => {
  const store = useStore(), active = useDestinationActive(), destination = useSnapshot().workbench.navigation.current
  const [read, setRead] = useState<{ root: string; commands: ProjectCommandsRead } | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => {
    if (!active) return
    let live = true
    setProblem(null)
    void store.transport.request('workspace/commands/read', { root }).then(commands => {
      if (live) setRead({ root, commands })
    }, (error: unknown) => { if (live) setProblem(error instanceof Error ? error.message : String(error)) })
    return () => { live = false }
  }, [store, root, active, destination])
  /** Takes what a save returned as the read: the host answered with every saved field, so the card shows the store, not a guess. */
  const settle = (commands: ProjectCommandsRead) => setRead({ root, commands })
  return { store, commands: read?.root === root ? read.commands : null, problem, settle }
}

export const ProjectCommands = ({ root }: { root: string }) => <ProjectCommandEditor key={root} root={root} />
const ProjectCommandEditor = ({ root }: { root: string }) => {
  const { store, commands, problem } = useProjectCommands(root)
  const [draft, setDraft] = useState<string | null>(null), [saved, setSaved] = useState<Commands | null>(null)
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null)
  const [setupDraft, setSetupDraft] = useState<string | null>(null)
  const current = saved ?? commands, value = draft ?? current?.run ?? '', setupValue = setupDraft ?? current?.setup ?? ''
  const save = async (kind: 'run' | 'setup') => {
    setBusy(true); setError(null)
    try {
      setSaved(await store.transport.request('workspace/commands/set', { root, run: kind === 'run' ? value.trim() ? value : null : current?.run ?? null, setup: kind === 'setup' ? setupValue.trim() ? setupValue : null : current?.setup ?? null }))
      if (kind === 'run') setDraft(null); else setSetupDraft(null)
    }
    catch (thrown) { setError(thrown instanceof Error ? thrown.message : String(thrown)) }
    finally { setBusy(false) }
  }
  return <Section title="Commands" description="Saved on this computer for every worktree of this project. Runs in the terminal’s sandbox, under the same permission rules.">
    <Rows><Row title={<Field label="Run command">{control => <Input {...control} aria-label="Run command" value={value} disabled={!current || busy} placeholder="pnpm dev" onInput={event => setDraft(event.currentTarget.value)} />}</Field>}
      control={<Toolbar><Button variant="secondary" size="sm" disabled={!current || busy || value === (current.run ?? '')} onClick={() => void save('run')}>{busy ? 'Saving…' : 'Save'}</Button>
        <Button variant="outline" size="sm" disabled={!current?.run || busy} onClick={() => { if (current?.run) void store.openTerminal({ cwd: root, command: current.run }) }}>Run</Button></Toolbar>} />
      <Row title={<Field label="Setup command">{control => <Input {...control} aria-label="Setup command" value={setupValue} disabled={!current || busy} placeholder="pnpm install --frozen-lockfile" onInput={event => setSetupDraft(event.currentTarget.value)} />}</Field>}
        control={<Button variant="secondary" size="sm" disabled={!current || busy || setupValue === (current.setup ?? '')} onClick={() => void save('setup')}>Save setup</Button>} />
    </Rows>
    {(problem || error) && <ActionError>{problem ?? error}</ActionError>}
  </Section>
}

/** The saved command executes in this conversation's checkout, never the main checkout by accident. */
export const ConversationRunCommand = ({ session }: { session: Pick<Session, 'runtime' | 'id' | 'cwd' | 'folderBinding'> }) => {
  const cwd = session.folderBinding?.path ?? session.cwd
  const { store, commands } = useProjectCommands(cwd), [busy, setBusy] = useState(false)
  if (!commands?.run) return null
  const command = commands.run
  return <ToolSection label="Run command"><SectionBody spacing="inline"><Rows><Row title={<CodeText>{sanitizeText(command)}</CodeText>}
    control={<Button variant="outline" size="sm" disabled={busy} onClick={() => {
      setBusy(true)
      void store.openTerminal({ cwd, command, session: sessionKey(session.runtime, session.id) }).finally(() => setBusy(false))
    }}>{busy ? 'Starting…' : 'Run'}</Button>} /></Rows></SectionBody></ToolSection>
}

/** Long enough to name `pnpm --filter web dev`; a longer line says so in its title. */
const RUN_LABEL_CHARS = 40

/**
 * The empty browser's one button: the project's saved run command, else the
 * one its manifest names (`pnpm dev`). Pressing it runs the line in a docked
 * terminal and loads the first local address it prints into this tab. It
 * never runs without the press, and it is absent when there is nothing to run.
 */
export const BrowserRunCommand = ({ cwd, session, paneId, tabId }: { readonly cwd: string; readonly session?: SessionKey; readonly paneId: PaneId; readonly tabId: string }) => {
  const { store, commands } = useProjectCommands(cwd), [busy, setBusy] = useState(false)
  const command = commands?.run ?? commands?.suggestedRun
  if (!command) return null
  const shown = sanitizeText(command)
  return <Button type="button" variant="default" disabled={busy}
    title={`Runs ${shown} in a terminal below, which runs this project’s own scripts, and opens the address it prints here.`}
    onClick={() => {
      setBusy(true)
      void store.runProjectInBrowser({ cwd, command, ...(session ? { session } : {}), paneId, tabId }).finally(() => setBusy(false))
    }}>
    {busy ? 'Starting…' : shown.length <= RUN_LABEL_CHARS ? <>Run <CodeText>{shown}</CodeText></> : 'Run the project'}
  </Button>
}
