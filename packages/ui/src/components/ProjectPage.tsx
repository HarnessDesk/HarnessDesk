import { ProjectGitRecord, ProjectGitWrites } from './GitRecord'
import { useDestinationActive } from '../panels/destination-page'
import { PageExplanation, MenuItem, Button, SettingsBack, Toolbar } from '../design'
import { FolderOpenIcon, TrashIcon } from './Icons'
import { DestinationBar } from '../panels/destination-page'
import { useEffect, useState } from 'react'

import { sameWorkspaceFolderIdentity, type AgentEntry, type GoalId, type GoalView, type WorkspaceFolderBinding } from '@harnessdesk/protocol'

import { agentName, ceilingWords, projectName } from '../lib/agents'
import { shortPath } from '../lib/paths'
import { folderName } from '../lib/projects'
import { retryWords } from '../lib/retry-words'
import { projectActionFolder } from '../lib/chats'
import { absentFolder, folderWayBack, takeFolderWayBack } from '../lib/folder-whereabouts'
import { useFolderWhereabouts } from './useFolderWhereabouts'
import { useShell } from '../panels/views'
import { useSnapshot, useStore } from '../state/context'

import { FORGET_HINT, isProjectInUse, useForgetProject } from './ForgetProject'
import { MemoryCitation } from './MemoryCitation'
import { ProjectCommands } from './ProjectCommands'
import { ProjectRepositories } from './ProjectRepositories'
import { ProjectChecks } from './ProjectChecks'
import { ProjectProvenance } from './ProjectProvenance'
import {
  Chip,
  EmptyState,
  NativeSelect,
  Note,
  Row,
  RowButton,
  RowValue,
  Rows,
  Section,
} from '../design'

/**
 * Workspaces › a project: what belongs to one project rather than to this
 * Mac or to the app.
 *
 * It starts with the project's own Agents — the ones in its checkout,
 * committed with its code, which come first in this project over yours and
 * the ones that ship — and is where the project's checks, flows, triggers and
 * provenance will live as they arrive. It is read for the project it is
 * about, open or not; only the open project's Agents are ways into their
 * pages, because the Agents window holds the open project's roster.
 */
export const ProjectPage = ({ root, onBack }: { readonly root: string; readonly onBack: () => void }) => {
  const store = useStore()
  const snapshot = useSnapshot()
  const listed = snapshot.workspaces.find((one) => one.path === root) ?? null
  const name = listed ? (projectName(listed) ?? listed.name) : folderName(root)

  const bound = projectActionFolder(snapshot, root)
  const path = bound?.path, identity = bound?.identity
  const opened = snapshot.workspace
  const current = Boolean(bound && opened?.realPath === path && (!identity || sameWorkspaceFolderIdentity(opened?.folderIdentity, identity)))
  const selected = current ? opened : listed
  const repo = selected?.realPath === path ? selected?.repo : null
  const active = useDestinationActive()
  const [checked, setChecked] = useState<{ folder: WorkspaceFolderBinding; available: boolean } | null>(null)
  useEffect(() => {
    if (!active || !path) return
    let live = true
    const folder = { path, identity }
    void store.transport.request('workspace/verifyFolder', { folder }).then(ok => {
      if (live) setChecked({ folder, available: ok === true })
    }, () => { if (live) setChecked({ folder, available: false }) })
    return () => { live = false }
  }, [active, store, path, identity, listed?.folderIdentity, snapshot.unavailableWorkspaceFolder])
  const available = checked?.folder.path === path && sameWorkspaceFolderIdentity(checked?.folder.identity, identity) ? checked?.available : undefined
  // A folder that is gone is said as gone, with the way back; nothing below asks Git about it.
  const located = useFolderWhereabouts([root])(root)
  const absent = absentFolder(located)
  const wayBack = absent && folderWayBack(absent, snapshot.home)
  const needsOpen = !absent && (!bound || available === false)
  const { forget, question } = useForgetProject(root, onBack)
  return (
    <>
      <DestinationBar place={name} more={close => <>
        {!current && !needsOpen && !absent && <MenuItem icon={<FolderOpenIcon size={16} />} label="Open" onSelect={() => { void store.openWorkspace(root, { chosen: true }); close() }} />}
        {listed && !isProjectInUse(opened, listed) && <MenuItem icon={<TrashIcon size={16} />} label="Forget" title={FORGET_HINT}
          onSelect={() => { close(); forget(listed) }} />}
      </>} />
      <Toolbar>
        <SettingsBack onClick={onBack}>Back to Workspaces</SettingsBack>
        {needsOpen && <Button size="sm" onClick={() => { void store.openWorkspace(root, { chosen: true }) }}>Open folder</Button>}
        {wayBack && <Button size="sm" title={wayBack.kind === 'use' ? wayBack.path : undefined}
          onClick={() => takeFolderWayBack(store, wayBack)}>{wayBack.label}</Button>}
        {current && available && !absent && <Chip state="ready" label="Current" />}
      </Toolbar>
      <PageExplanation>{shortPath(root, snapshot.home)}</PageExplanation>
      {absent ? <Note role="status">{absent.message}</Note>
        : needsOpen ? <Note>Open this folder to view its project settings.</Note>
        : available && bound && located ? <ProjectDetails key={JSON.stringify([bound.path, bound.identity])} root={bound.path} current={current}
            repoRoot={repo && !repo.worktree ? repo.root : undefined} />
        : <Note>Verifying folder…</Note>}
      {question}
    </>
  )
}

const ProjectDetails = ({ root, current, repoRoot }: { readonly root: string; readonly current: boolean; readonly repoRoot?: string }) => {
  const destinationActive = useDestinationActive()
  const store = useStore()
  const shell = useShell()
  const snapshot = useSnapshot()
  const [agents, setAgents] = useState<readonly AgentEntry[] | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  // Explicit page use, never a startup read: nothing here is fetched until a
  // person presses "Project memory" — the plain path (a project nobody has
  // ever cited into) never pays for a host round trip it never asked for.
  const [memoryOpen, setMemoryOpen] = useState(false)
  const [openGoals, setOpenGoals] = useState<readonly GoalView[] | null>(null)
  const [citeInto, setCiteInto] = useState('')
  useEffect(() => {
    if (!destinationActive) return

    let live = true
    setProblem(null)
    store.agentsIn(root).then(
      (list) => {
        if (live) setAgents(list.filter((one) => one.origin === 'project'))
      },
      (error: unknown) => {
        if (live) setProblem(error instanceof Error ? error.message : 'Its Agents could not be read.')
      },
    )
    return () => {
      live = false
    }
    // The roster moving under any of its roots (`agent/changed`) is a reason to read again.
  }, [destinationActive, store, root, snapshot.agents, attempt])

  useEffect(() => {
    if (!destinationActive) return

    if (!memoryOpen) return
    let live = true
    store.transport.request('goal/list', { root }).then(
      (views: readonly GoalView[]) => { if (live) setOpenGoals(views.filter((one) => one.goal.state === 'open')) },
      () => { if (live) setOpenGoals([]) },
    )
    return () => { live = false }
  }, [destinationActive, store, root, memoryOpen])

  // Where the host reads them: the top of the checkout, which the first one found names exactly.
  const folder = agents?.[0]
    ? agents[0].path.split('/').slice(0, -2).join('/')
    : `${repoRoot ?? root}/.harnessdesk/agents`

  return (
    <>
      <Section
        title="Agents"
        description={`Its own, read from ${shortPath(folder, snapshot.home)} and committed with its code; here they come first, over yours and the ones that ship.`}
      >
        <Rows>
          {problem && <Row title={retryWords(problem).text} control={retryWords(problem).retry
            ? <Button variant="quiet" size="sm" onClick={() => setAttempt(value => value + 1)}>Try again</Button> : undefined} />}
          {!problem && agents === null && <Row title="Reading…" />}
          {agents?.length === 0 && (
            <EmptyState variant="row"
              title="No Agents of its own"
              description="Save one from a conversation with Save as an Agent…, or copy one here with Customize… on its page."
            />
          )}
          {agents?.map((entry) => {
            const broken = entry.problems.find((one) => one.level === 'error')
            const words = {
              title: agentName(entry),
              ...(entry.definition?.description
                ? { desc: entry.definition.description }
                : broken
                  ? { desc: `${broken.at} — ${broken.text}` }
                  : {}),
              control: entry.definition ? (
                <RowValue>{ceilingWords(entry.definition.ceiling)}</RowValue>
              ) : (
                <Chip state="broken" label="Will not parse" />
              ),
            }
            return current ? (
              <RowButton key={entry.id} {...words} onClick={() => shell.openAgents(entry.id)} />
            ) : (
              <Row key={entry.id} {...words} />
            )
          })}
        </Rows>
        {!current && agents && agents.length > 0 && (
          <Note>Open this project to start its Agents, or to see each one’s page.</Note>
        )}
      </Section>
      <ProjectRepositories root={root} />
      <ProjectCommands root={root} />
      <ProjectChecks root={root} />
      <ProjectProvenance root={root} />
      <ProjectGitRecord root={root} />
      <ProjectGitWrites root={root} />
      {memoryOpen ? (
        <Section title="Memory">
          {openGoals && openGoals.length > 0 && (
            <NativeSelect
              aria-label="Cite into"
              value={citeInto}
              onChange={(event) => setCiteInto(event.target.value)}
            >
              <option value="">Browse only — choose a Goal to cite into</option>
              {openGoals.map((one) => <option key={one.goal.id} value={one.goal.id}>{`Cite into: ${one.goal.sentence}`}</option>)}
            </NativeSelect>
          )}
          <MemoryCitation root={root} goal={(citeInto || null) as GoalId | null} />
        </Section>
      ) : (
        <Section title="Memory">
          <Rows>
            <RowButton
              title="Committed notes"
              desc="What a Goal in this project can cite."
              onClick={() => setMemoryOpen(true)}
            />
          </Rows>
        </Section>
      )}
    </>
  )
}
