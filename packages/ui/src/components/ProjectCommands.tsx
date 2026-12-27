import { useEffect, useState } from 'react'
import { sessionKey, type ProjectCommands as Commands, type ProjectCommandsRead, type Session, type SessionKey } from '@harnessdesk/protocol'
import { ActionError, Button, CodeText, Field, Input, Row, Rows, Section, SectionBody, SummaryItem, SummaryList, Text, ToolSection, Toolbar } from '../design'
import { useDestinationActive } from '../panels/destination-page'
import { useSnapshot, useStore } from '../state/context'
import { sanitizeText } from '../lib/sanitize'
import { TerminalIcon } from './Icons'
import type { PaneId } from '../state/layout'

export const useProjectCommands = (root: string, again?: unknown) => {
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
  }, [store, root, active, destination, again])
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
  return <Section title="Commands" description="Saved on this computer for every worktree of this project.">
    {/* The rows share their buttons' column, so a label that grew while saving would move both inputs. */}
    <Rows layout="field-actions"><Row title={<Field label="Run command">{control => <Input {...control} aria-label="Run command" value={value} disabled={!current || busy} placeholder="pnpm dev" onInput={event => setDraft(event.currentTarget.value)} />}</Field>}
      control={<Toolbar><Button variant="secondary" size="sm" disabled={!current || busy || value === (current.run ?? '')} onClick={() => void save('run')}>Save</Button>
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
  return <ToolSection label="Run command"><SummaryList surface="panel" keys="icon"><SummaryItem label="Command" icon={<TerminalIcon />} title={sanitizeText(command)}
    action={<Button variant="outline" size="sm" disabled={busy} onClick={() => {
      setBusy(true)
      void store.openTerminal({ cwd, command, session: sessionKey(session.runtime, session.id) }).finally(() => setBusy(false))
    }}>{busy ? 'Starting…' : 'Run'}</Button>}><CodeText wrap="words">{sanitizeText(command)}</CodeText></SummaryItem></SummaryList></ToolSection>
}

/** Long enough to name `pnpm --filter web dev`; a longer line says so in its title. */
const RUN_LABEL_CHARS = 40

/**
 * The empty browser's one button: the project's saved run command, else the
 * one its manifest names (`pnpm dev`). Pressing it runs the line in a
 * terminal beside this tab and loads the first local address it prints here.
 * A checkout whose packages were never installed gets one action that
 * installs and then runs (`npm ci && npm run dev`): both are fixed lines the
 * host read from the manifests, never a script's contents. It never runs
 * without the press, and it is absent when there is nothing to run.
 */
export const BrowserRunCommand = ({ cwd, session, paneId, tabId }: { readonly cwd: string; readonly session?: SessionKey; readonly paneId: PaneId; readonly tabId: string }) => {
  // A press that ended before an address says so here, and the commands are
  // read again: an install that went through no longer needs offering.
  const failure = useSnapshot().browserRunFailures.get(tabId)
  const { store, commands, settle } = useProjectCommands(cwd, failure?.terminalId), [busy, setBusy] = useState(false)
  // The line the last press actually ran, from the read taken at the press.
  const [ran, setRan] = useState<string | null>(null)
  const command = commands?.run ?? commands?.suggestedRun
  if (!command) return null
  const install = commands?.installFirst
  const shown = sanitizeText(command)
  const button = <Button type="button" variant="default" disabled={busy}
    title="Runs this project’s own scripts outside the sandbox in a terminal beside this page, and opens the address here."
    onClick={() => {
      setBusy(true)
      // Read again at the press: packages installed since the card was read
      // (in a terminal, by another run) are not installed a second time. The
      // card takes that read, so what it names is what the press runs.
      void store.transport.request('workspace/commands/read', { root: cwd }).then(fresh => { settle(fresh); return fresh }, () => commands).then(now => {
        const run = now?.run ?? now?.suggestedRun ?? command
        const first = now?.installFirst
        const line = first ? `${first} && ${run}` : run
        setRan(line)
        return store.runProjectInBrowser({ cwd, command: line, ...(session ? { session } : {}), paneId, tabId })
      }).finally(() => setBusy(false))
    }}>
    {busy ? 'Starting…' : install ? 'Install and run' : shown.length <= RUN_LABEL_CHARS ? <>Run <CodeText>{shown}</CodeText></> : 'Run the project'}
  </Button>
  /* A label that does not carry the command names it underneath, so what the
     press runs is on screen before it is pressed, not only on hover. Once
     pressed, the line says what actually ran. */
  const named = ran !== null && !failure
    ? <Text role="meta">{busy ? 'Running' : 'Ran'} <CodeText>{sanitizeText(ran)}</CodeText></Text>
    : install || shown.length > RUN_LABEL_CHARS
      ? <Text role="meta">Runs {install ? <><CodeText>{sanitizeText(install)}</CodeText>, then </> : null}<CodeText>{shown}</CodeText></Text>
      : null
  if (!failure) return <>{button}{named}</>
  const terminalId = failure.terminalId
  const reason = failure.sandbox ? 'The sandbox or system permissions blocked the server from starting'
    : failure.exitCode !== undefined ? `It stopped before opening a page (exit code ${failure.exitCode})` : 'The server could not start'
  return <>
    <ActionError {...(terminalId ? { action: { label: 'Open terminal', onSelect: () => store.showTerminal(terminalId) } } : {})}>
      {reason}{failure.line ? <>: <CodeText>{failure.line}</CodeText></> : '.'}
      {failure.sandbox && !terminalId ? <>{failure.line ? '.' : ''} Try the run command in your system terminal.</> : null}
    </ActionError>
    {button}
    {named}
  </>
}
