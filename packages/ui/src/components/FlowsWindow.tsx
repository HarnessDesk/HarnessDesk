import { useEffect, useMemo, useRef, useState } from 'react'
import type { FlowEntry, FlowOrigin } from '@harnessdesk/protocol'
import { ActionError, Banner, BannerAction, Button, Dialog, EmptyState, Field, FlowCard, FlowCardGrid, FlowExample, MenuItem, NativeSelect, Note, Page, SectionHead, PageOptions, Row, Rows, ToolFold } from '../design'
import { DestinationBar, useDestinationActive } from '../panels/destination-page'
import { useSnapshot, useStore } from '../state/context'
import { flowProjectRoots, runsForPolicy, useFlowCatalogue, useFlowRunCoverage } from '../lib/flow-catalogue'
import { flowModel } from '../lib/flow-model'
import { folderName } from '../lib/projects'
import { acceptsContext, FrontDoor } from './FrontDoor'
import { ProjectTriggers } from './ProjectTriggers'
import { TriggerSettings } from './TriggerSettings'
import { ClockIcon } from './Icons'
import { BranchReviewPicker } from './BranchReviewPicker'

export const FlowsWindow = ({ onOpen, onNew, onChooseFolder }: {
  readonly onOpen: (root: string, id: string, origin: FlowOrigin, name: string) => void
  readonly onNew: (root: string) => void
  /** The app's folder chooser: a first run with no project gets the folder it is asked for right here. */
  readonly onChooseFolder?: () => void
}) => {
  const active = useDestinationActive(), store = useStore(), snapshot = useSnapshot()
  const { rows, roots, loading, problems, retry } = useFlowCatalogue(active)
  const [retryingProblems, setRetryingProblems] = useState(false)
  useEffect(() => { if (!active || !loading) setRetryingProblems(false) }, [active, loading])
  const [origin, setOrigin] = useState('all'), [query, setQuery] = useState(''), [newTeam, setNewTeam] = useState<string | null>(null)
  const [selection, setSelected] = useState<{ root: string; id: string; origin: FlowOrigin } | null>(null)
  useEffect(() => { setSelected(null) }, [snapshot.flowCatalogEpoch])
  const selected = rows.find(row => row.root === selection?.root && row.entry.id === selection.id && row.entry.origin === selection.origin) ?? null
  useEffect(() => {
    if (loading) return
    if (origin !== 'all' && origin !== 'builtin' && !(origin === 'plugin' && rows.some(row => row.entry.origin === 'plugin')) && !roots.includes(origin)) { setOrigin('all'); setSelected(null) }
    else if (selection && !selected) setSelected(null)
  }, [loading, origin, roots, selection, selected, rows])
  const detailRef = useRef<HTMLElement>(null)
  /** A Flow that reviews changes names its starts, and a whole project is not one of them. */
  const wholeProject = selected ? acceptsContext(selected.entry, 'project') : false
  /** ...but a Flow that starts from a branch can be pointed at one of the project's own. */
  const fromBranch = selected ? acceptsContext(selected.entry, 'branch') : false
  const changeStart = 'This Flow starts from changes, not a whole project. Start it from a branch in Git, from a pull request, or with “Request independent review…” in a conversation.'
  const exampleModel = useMemo(() => selected?.entry.policy ? flowModel(selected.entry.policy) : null, [selected?.entry.policy])
  useEffect(() => {
    if (!selected) return
    detailRef.current?.focus({ preventScroll: true })
    detailRef.current?.scrollIntoView?.({ block: 'nearest' })
  }, [selection])
  const [startFlow, setStartFlow] = useState<{ root: string; entry: FlowEntry; branch?: string } | null>(null)
  const [triggersOpen, setTriggersOpen] = useState(false)
  const [triggerRoot, setTriggerRoot] = useState<string | null>(null)
  const countKnown = useFlowRunCoverage(active)
  useEffect(() => { if (!active) { setNewTeam(null); setSelected(null); setStartFlow(null); setTriggersOpen(false); setTriggerRoot(null) } }, [active])
  const projectRoot = roots.find(root => root === origin) ?? roots[0] ?? null
  const selectedRoot = loading ? null : projectRoot
  // A new project needn't wait for every other folder's Flows to load.
  const triggerRoots = triggersOpen && loading ? flowProjectRoots(snapshot) : roots
  const currentTriggerRoot = triggerRoot ?? projectRoot
  useEffect(() => { if (triggersOpen && !triggerRoot && projectRoot) setTriggerRoot(projectRoot) }, [triggersOpen, triggerRoot, projectRoot])
  const triggerUnavailable = !!currentTriggerRoot && !loading && !roots.includes(currentTriggerRoot)
  const startBlocked = (root: string): string | null => loading ? 'Reading project Flows…' : roots.includes(root) ? null : 'This project folder is unavailable. Return to Flows and try again.'
  const words = query.trim().toLocaleLowerCase()
  const visible = rows.filter(({ root, entry }) =>
    (origin === 'all' || origin === 'builtin' || origin === 'plugin' ? origin === 'all' || entry.origin === origin : (entry.origin === 'project' || entry.origin === 'plugin') && root === origin)
    && `${entry.name} ${entry.summary ?? ''} ${entry.description ?? ''}`.toLocaleLowerCase().includes(words))
  const plain = (origin === 'all' || origin === 'builtin') && 'just a team'.includes(words)
  const projectName = (root: string) => snapshot.workspaces.find(workspace => workspace.path === root)?.name ?? folderName(root)

  return <>
    <DestinationBar place="Flows" more={close => <MenuItem label="Manage triggers…" icon={<ClockIcon size={16} />} onSelect={() => { setTriggerRoot(selectedRoot); setTriggersOpen(true); close() }} />} />
    <Page width="wide">
      <PageOptions title="Flows" action={{ label: 'New Flow', disabled: loading ? 'Reading Flows…' : !selectedRoot && (problems.length ? 'No project folder could be read.' : 'Open a project folder to build a Flow.'), run: () => { if (selectedRoot) onNew(selectedRoot) } }}
        choices={[{ id: 'origin', label: 'Flow origin', value: origin, items: [{ value: 'all', label: 'All origins' }, { value: 'builtin', label: 'Built in' }, ...(rows.some(row => row.entry.origin === 'plugin') ? [{ value: 'plugin', label: 'Plugin' }] : []), ...roots.map(root => ({ value: root, label: projectName(root) }))], change: value => { setOrigin(value); setSelected(null) } }]}
        search={{ label: 'Search Flows', value: query, change: value => { setQuery(value); setSelected(null) } }} />
      {(problems.length > 0 || (loading && retryingProblems)) && <Banner tone="warning" measure="container" layout="stack"
        title={loading ? 'Checking project folders…' : `Flows could not be read from ${problems.length} project ${problems.length === 1 ? 'folder' : 'folders'}.`}
        actions={!loading && <BannerAction variant="secondary" onClick={() => { setRetryingProblems(true); retry() }}>Retry</BannerAction>}>
        <ToolFold label="Folder details"><Rows>{problems.map(problem => <Row key={problem.root} title={projectName(problem.root)} tooltip={problem.root} desc={problem.message} />)}</Rows></ToolFold>
      </Banner>}
      {loading && <Note role="status">Reading Flows…</Note>}
      {!loading && !roots.length && !problems.length && <Note action={onChooseFolder && <Button variant="outline" size="sm" onClick={onChooseFolder}>Choose folder…</Button>}>
        Open a project folder to build or start a Flow.
      </Note>}
      {selected && <section ref={detailRef} tabIndex={-1} aria-label={selected.entry.name}>
        <SectionHead name={selected.entry.name} action={<>
            <Button variant="outline" size="sm" disabled={!selectedRoot || !!selected.entry.problem || (!wholeProject && !fromBranch)} title={wholeProject || fromBranch ? undefined : changeStart} onClick={() => { if (selected.entry.problem) return; setStartFlow({ root: selected.entry.origin === 'project' || selected.entry.origin === 'plugin' ? selected.root : selectedRoot ?? selected.root, entry: selected.entry }) }}>Start Team</Button>
            <Button variant="outline" size="sm" title={selected.entry.origin === 'builtin' ? 'Built-in Flows stay as they are: saving makes your own copy.' : undefined} onClick={() => onOpen(selected.root, selected.entry.id, selected.entry.origin, selected.entry.name)}>{selected.entry.origin === 'plugin' ? 'View source' : selected.entry.origin === 'builtin' ? 'Edit a copy' : 'Edit Flow'}</Button>
            <Button variant="outline" size="sm" onClick={() => setSelected(null)}>Close</Button>
        </>} />
        {!selected.entry.problem && !wholeProject && (fromBranch ? <Note>This Flow reviews changes. Start Team asks which branch.</Note> : <Note>{changeStart}</Note>)}
        {selected.entry.problem ? <ActionError>{selected.entry.problem}</ActionError> : exampleModel ? <FlowExample key={JSON.stringify([selected.root, selected.entry.origin, selected.entry.id])} model={exampleModel} rounds={selected.entry.policy?.budget?.rounds ?? 3} /> : <Note>This earlier Flow format has no drawable policy. Edit Flow to inspect its source.</Note>}
      </section>}
      <FlowCardGrid size="large">
        {plain && <FlowCard previewSize="large" name="Just a Team" origin="Built in" empty policy={null} summary="Work together without prescribed steps." runs={countKnown() ? [...snapshot.goals.values()].filter(goal => goal.goal.origin.kind === 'person' && ![...snapshot.flowExecutions.values()].some(run => run.goal === goal.goal.id)).length : null} disabled={!selectedRoot} onClick={() => { if (selectedRoot) setNewTeam(selectedRoot) }} />}
        {visible.map(({ root, entry }) => <FlowCard previewSize="large" key={JSON.stringify([root, entry.origin, entry.id])} name={entry.name}
          origin={entry.origin === 'plugin' ? 'Plugin' : entry.origin === 'builtin' ? 'Built in' : entry.origin === 'user' ? 'Yours' : projectName(root)} policy={entry.policy}
          summary={entry.problem ?? (entry.origin === 'plugin' ? [entry.provider?.name, projectName(root), entry.summary ?? entry.description].filter(Boolean).join(' · ') : null) ?? entry.summary ?? entry.description ?? 'The seed round runs, then the Team finishes.'}
          runs={countKnown(entry.origin === 'project' ? root : undefined) ? runsForPolicy(entry.policy, [...snapshot.flowExecutions.values()].filter(run => entry.origin !== 'project' || snapshot.goals.get(run.goal)?.goal.root === root)) : null}
          disabled={!!entry.problem && !entry.copyable} selected={selected?.root === root && selected.entry.id === entry.id && selected.entry.origin === entry.origin} onClick={() => setSelected({ root, id: entry.id, origin: entry.origin })} />)}
      </FlowCardGrid>
      {!loading && visible.length === 0 && !plain && <EmptyState variant="inline" title="No matching Flows" />}
    </Page>
    {active && startFlow && !startFlow.branch && !acceptsContext(startFlow.entry, 'project') && <BranchReviewPicker key={startFlow.root} root={startFlow.root} flowName={startFlow.entry.name} onPick={branch => setStartFlow({ ...startFlow, branch })} onClose={() => setStartFlow(null)} />}
    {active && startFlow && (startFlow.branch || acceptsContext(startFlow.entry, 'project')) && <FrontDoor context={startFlow.branch ? { kind: 'branch', root: startFlow.root, branch: startFlow.branch } : { kind: 'project', root: startFlow.root }} initial={{ id: startFlow.entry.id, origin: startFlow.entry.origin, provider: startFlow.entry.provider }} startBlocked={startBlocked(startFlow.root)} reopenInPlace onClose={() => setStartFlow(null)} onStarted={execution => { setStartFlow(null); store.openGoal(execution.goal) }} />}
    {active && newTeam && <FrontDoor context={{ kind: 'project', root: newTeam }} initialPlain startBlocked={startBlocked(newTeam)} reopenInPlace onClose={() => setNewTeam(null)} onStarted={execution => { setNewTeam(null); store.openGoal(execution.goal) }} />}
    {active && triggersOpen && <Dialog title="Triggers" size="lg" onClose={() => setTriggersOpen(false)} footer={<Button variant="default" onClick={() => setTriggersOpen(false)}>Close</Button>}>
      {currentTriggerRoot && <>
        <Field label="Project">{control => <NativeSelect {...control} value={currentTriggerRoot} onChange={event => setTriggerRoot(event.target.value)}>{!triggerRoots.includes(currentTriggerRoot) && <option value={currentTriggerRoot}>{projectName(currentTriggerRoot)} (unavailable)</option>}{triggerRoots.map(root => <option key={root} value={root}>{projectName(root)}</option>)}</NativeSelect>}</Field>
        {triggerUnavailable && <Note tone="warn">This project folder is unavailable. Close Triggers to return to Flows.</Note>}
        <ProjectTriggers key={currentTriggerRoot} root={currentTriggerRoot} />
      </>}
      <TriggerSettings />
    </Dialog>}
  </>
}
