import { ShapeSave } from './ShapeSave'
import { escapeControls } from '../lib/escape-controls'
import { useEffect, useMemo, useState } from 'react'
import type { AuthoringDocument, FlowOrigin } from '@harnessdesk/protocol'
import { ActionError, Button, Chip, Field, Note, Page, PageOptions, SettingsBack, Textarea, Toolbar } from '../design'
import { useSnapshot, useStore } from '../state/context'
import { flowProjectRoots } from '../lib/flow-catalogue'
import { projectRootOf } from '../lib/projects'
import { FrontDoor } from './FrontDoor'
import { ShapeEditor } from './ShapeEditor'
import { FlowUpdate } from './FlowUpdate'
import { DestinationBar, useDestinationActive } from '../panels/destination-page'
import type { FlowPageStart } from '../state/destinations'

export interface FlowPageProps {
  readonly root: string
  readonly id: string | null
  readonly origin?: FlowOrigin
  readonly name?: string
  readonly onBack: () => void
  readonly start?: FlowPageStart
}

/** A catalogue file and an unsaved draft both use the one host-backed editor. */
export const FlowPage = ({ root, id, origin = 'project', name, onBack, start }: FlowPageProps) => {
  const store = useStore()
  const active = useDestinationActive()
  const [opened, setOpened] = useState(active)
  const context = useMemo(() => start?.context ?? ({ kind: 'project' as const, root }), [root, start?.context])
  const identity = `${root}\0${origin}\0${id ?? ''}\0${JSON.stringify(start ?? null)}`
  const [revision, setRevision] = useState(0)
  const [projectCopy, setProjectCopy] = useState<string | null>(null)
  const readOrigin = projectCopy === identity ? 'project' : origin
  const [updating, setUpdating] = useState(false)
  const [read, setRead] = useState<{ readonly identity: string; readonly revision: number; readonly document: AuthoringDocument } | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const snapshot = useSnapshot()
  const [teamDraft, setTeamDraft] = useState<{ readonly identity: string; readonly source: string; readonly root: string; readonly task?: string; readonly done?: string } | null>(null)
  // A project's own Flow starts on that project. One of yours or a built-in belongs to none, so its Team starts on the
  // project open now — the page's own root is only the folder it happened to be read through — and the form can change it.
  const teamRoot = (id === null || readOrigin === 'project' || readOrigin === 'plugin' ? null : projectRootOf(snapshot.workspace)) ?? root
  const draftRoot = teamDraft?.root
  // The form reads its project again whenever this object changes, so it changes only with the project.
  const teamContext = useMemo(() => start || !draftRoot ? context : { kind: 'project' as const, root: draftRoot }, [start, context, draftRoot])
  useEffect(() => {
    if (active) setOpened(true)
    else { setTeamDraft(null); setUpdating(false) }
  }, [active])
  useEffect(() => {
    if (!active || id === null) return
    let live = true
    setProblem(null)
    store.readAuthoring({ kind: 'flow', root, id, origin: readOrigin }).then(
      document => { if (live) setRead({ identity, revision, document }) },
      error => { if (live) setProblem(error instanceof Error ? error.message : 'This Flow could not be read.') },
    )
    return () => { live = false }
  }, [active, store, root, id, readOrigin, identity, revision])
  if (!opened && !active) return null
  if (id !== null && (read?.identity !== identity || read.revision !== revision)) return <>
    <DestinationBar place={name ?? 'Flows'} />
    <PageOptions title={name ?? 'Flow'} />
    {problem ? <ActionError>{problem}</ActionError> : <Note role="status">{name ? `Reading ${name}…` : 'Reading Flow…'}</Note>}
  </>
  return <>
    {readOrigin === 'plugin' && read && id !== null ? <>
      <DestinationBar place={name ?? 'Plugin Flow'} />
      <Page width="wide">
        <Toolbar><SettingsBack onClick={onBack}>Back to Flows</SettingsBack><Chip tone="neutral">Plugin</Chip></Toolbar>
        <PageOptions title={name ?? id}>
          <Button variant="outline" size="sm" disabled={!read.document.pluginSource} onClick={() => setUpdating(true)}>Customize…</Button>
          <Button variant="outline" size="sm" disabled={!read.document.pluginSource || !!read.document.runProblem} onClick={() => setTeamDraft({ identity, source: read.document.source, root })}>Start a Team</Button>
        </PageOptions>
        <Note>{read.document.runProblem ?? 'This plugin source is read-only. Customize saves a separate copy.'}</Note>
        <Field label="Source">{control => <Textarea {...control} variant="code" rows={24} readOnly value={escapeControls(read.document.source, { keepLayout: true })} />}</Field>
        {active && updating && read.document.pluginSource && <ShapeSave input={{
          target: { kind: 'flow', root, origin: 'project', id }, expected: null,
          pluginSource: read.document.pluginSource, source: read.document.source,
        }} onClose={() => setUpdating(false)} onSaved={(_, target) => {
          setUpdating(false)
          if (target.kind === 'flow') store.openDestination({ kind: 'flows', root, id: target.id, origin: target.origin, name })
        }} />}
      </Page>
    </> : <ShapeEditor key={`${identity}:${revision}`} root={root} context={context} goal={start?.goal} presentation="page" document={id === null ? undefined : read?.document} onUpdate={id === null ? undefined : () => setUpdating(true)}
      onClose={onBack} onStarted={execution => store.openGoal(execution.goal)} onStartTeam={source => setTeamDraft({ identity, source, root: teamRoot })} />}
    {active && teamDraft?.identity === identity && <FrontDoor key={teamDraft.root} context={teamContext} goal={start?.goal} initial={id === null ? undefined : { id, origin: readOrigin, pluginSource: read?.document.pluginSource }} initialSource={teamDraft.source}
      initialTask={teamDraft.task ?? start?.task} initialDone={teamDraft.done ?? start?.done}
      onTaskChange={task => setTeamDraft(held => held && { ...held, task })} onDoneChange={done => setTeamDraft(held => held && { ...held, done })}
      projects={start || readOrigin === 'plugin' ? undefined : { roots: flowProjectRoots(snapshot), choose: next => setTeamDraft(held => held && { ...held, root: next }) }}
      onClose={() => setTeamDraft(null)} onStarted={execution => { setTeamDraft(null); store.openGoal(execution.goal) }} />}
    {active && updating && readOrigin !== 'plugin' && id !== null && <FlowUpdate root={root} id={id} mode={readOrigin === 'project' ? 'update' : 'customize'} onClose={() => setUpdating(false)} onApplied={() => { setUpdating(false); setProjectCopy(identity); setRevision(value => value + 1) }} />}
  </>
}
