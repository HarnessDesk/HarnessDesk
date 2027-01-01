import { useLayoutEffect, useState, type ComponentProps } from 'react'
import { ActInPage, Button, Menu, MenuItem, useBarPlaces } from '../design'
import { StopIcon } from './Icons'
import { runStoppable } from '../lib/goal-run'
import { runSeatCosts } from '../lib/run-cost'
import { useRunDock } from '../panels/run-dock'
import { useTopBarView } from '../panels/top-bar'
import { usePane, useStore } from '../state/context'
import { RunInspector, type RunInspectorProps } from './RunInspector'
import { RunView, type RunViewTab } from './RunView'
import styles from './RunWorkspace.module.css'

type WorkspaceProps = ComponentProps<typeof RunView> & { inspector: Omit<RunInspectorProps, 'selectedRow'> }

/** A mounted Run publishes inspection; only an explicit row selection opens Details. */
export const RunWorkspace = ({ inspector, ...view }: WorkspaceProps) => {
  const store = useStore()
  const dock = useRunDock()
  const owner = usePane()?.paneId ?? ''
  const [kept, keep] = useState<RunViewTab>('timeline')
  const tab = view.flow ? view.view ?? kept : 'timeline'
  const selectView = (next: RunViewTab) => { if (view.view === undefined) keep(next); view.onView?.(next) }
  // A settled Run has nothing left to stop. A stopped Run keeps the verb, refused unless the host says its cleanup can still be stopped.
  const stop = inspector.input.continued || inspector.input.execution.state === 'settled' ? undefined : { label: 'Stop run…', quiet: true, disabled: view.stopRefusal ?? (!runStoppable(inspector.input.execution)
    ? 'This Run is not running' : !view.onStop ? 'Stopping this Run is unavailable here' : false), run: () => view.onStop?.() } as const
  // In a narrow window the bar has no room for Stop, and it stands at the end of the Flow's heading.
  const atFlow = Boolean(view.unified && view.flow), given = useBarPlaces()?.given.acts ?? false
  const [stopSeen, setStopSeen] = useState(true)
  useTopBarView(owner, {
    verb: stop, verbInPage: atFlow, verbMark: stopSeen ? undefined : <StopIcon size={12} />,
    view: view.unified ? undefined : { label: tab === 'flow' ? 'Flow' : 'Timeline', content: close => <Menu close={close}>
      <MenuItem label="Timeline" selected={tab === 'timeline'} onSelect={() => { selectView('timeline'); close() }} />
      <MenuItem label="Flow" selected={tab === 'flow'} disabled={!view.flow && 'The recorded Flow is unavailable'} onSelect={() => { selectView('flow'); close() }} />
    </Menu> },
  })
  useLayoutEffect(() => dock?.publish(owner, { inspector: { ...inspector, selectedRow: view.selectedRow, onSelect: view.onSelect, doing: view.doing } }),
    [dock, owner, inspector, view.selectedRow, view.onSelect, view.doing])
  const { summary } = runSeatCosts(inspector.input.execution, inspector.seats)
  return <div data-slot="run-workspace" data-view={view.unified ? 'work' : tab} className={styles.workspace}>
    <RunView {...view} flowAction={given && atFlow && stop ? <ActInPage onSight={setStopSeen}><Button variant="outline" size="sm" disabled={Boolean(stop.disabled)} title={stop.disabled || undefined} onClick={stop.run}>{stop.label}</Button></ActInPage> : undefined} execution={inspector.input.execution} cost={summary === null ? 'Cost not recorded' : `Seat cost ${summary}`}
      view={tab} onView={selectView} stepsInput={inspector.input} attemptsRead={inspector.attemptsRead} faceTints={inspector.faceTints}
      onSelect={id => { view.onSelect(id); if (owner) store.chooseWorkTool('details', 'run-details') }}
      onDetails={() => { view.onSelect('run'); if (owner) store.chooseWorkTool('details', 'run-details') }}
      timelineDetail={!owner && view.selectedRow ? <RunInspector {...inspector} onSelect={view.onSelect} doing={view.doing} selectedRow={view.selectedRow} /> : undefined} />
  </div>
}
