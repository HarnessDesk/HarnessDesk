import { useEffect, useMemo, useState } from 'react'
import { CONSENT_MODES, CONSENT_MODE_TITLES, actionLabel, consentModeAllowed, consentModeRefusal, type ConsentMode, type ConsentPolicyRow, type ConsentPolicyView, type WorkspaceEntry } from '@harnessdesk/protocol'
import { Button, Chip, InlineParts, NativeSelect, Row, Rows, Section, Text } from '../design'
import { folderName, projectGroupRootOf } from '../lib/projects'
import { useDestinationActive } from '../panels/destination-page'
import { useSnapshot, useStore } from '../state/context'
import { useLeadCalled } from './use-lead-name'

/** What each mode does, on hover over its choice. */
const MODE_TITLES: Record<ConsentMode, string> = {
  off: 'Refused without asking.',
  observe: 'The plugin does a dry run and reports what it would have done.',
  ask: 'Waits for your answer, on this computer or your phone.',
  act: 'Goes ahead without asking, and is recorded.',
}

/** The projects this desk has opened, once each, keyed by the folder their table belongs to. */
export const pluginStepProjects = (workspaces: readonly WorkspaceEntry[]): readonly { readonly path: string; readonly name: string }[] => {
  const seen = new Map<string, string>()
  for (const workspace of workspaces) {
    const root = projectGroupRootOf(workspace)
    if (root && !seen.has(root)) seen.set(root, root === workspace.path ? workspace.name : folderName(root))
  }
  return [...seen].map(([path, name]) => ({ path, name }))
}

const rowKey = (row: ConsentPolicyRow) => `${row.plugin}\u0000${row.action.id}`
const failureText = (failure: unknown) => failure instanceof Error && failure.message ? failure.message : 'That did not change.'

/**
 * Settings › Lead › Plugin steps: one table per project of the steps installed plugins declare, each set to Off,
 * Observe, Ask or Act. Until the person sets a row, the plugin's own default holds. A step that publishes or cannot
 * be undone offers no Act: it is asked about every time. A step that cannot be undone offers no Observe either: a dry
 * run is the plugin's to honour, and nothing would put it right if it went ahead. The Lead may propose a mode; the row
 * shows it, and only the person's Apply changes anything.
 */
export const PluginStepSettings = () => {
  const store = useStore(), snapshot = useSnapshot(), active = useDestinationActive(), called = useLeadCalled()
  const projects = useMemo(() => pluginStepProjects(snapshot.workspaces), [snapshot.workspaces])
  const current = projectGroupRootOf(snapshot.workspace)
  const [picked, setPicked] = useState<string | null>(null)
  const project = picked && projects.some(one => one.path === picked) ? picked : current ?? projects[0]?.path ?? null
  // Each answer is kept with the folder it was asked for: the host names the table by the repository it belongs to,
  // which for a folder inside one is not the folder this page asked about.
  const [answer, setAnswer] = useState<{ readonly project: string; readonly view: ConsentPolicyView } | null>(null)
  const [pending, setPending] = useState<string | null>(null), [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (!active || !project) return
    let live = true
    setError(null)
    void store.transport.request('consent/policy/read', { project }).then(view => { if (live) setAnswer({ project, view }) }, failure => { if (live) setError(failureText(failure)) })
    return () => { live = false }
  }, [active, project, store])
  const shown = answer && answer.project === project ? answer.view : null
  // Only rows the answer actually carries are drawn; an answer without them is a table with nothing in it.
  const rows: readonly ConsentPolicyRow[] = shown && Array.isArray(shown.rows) ? shown.rows : []
  // No installed plugin declares a step: there is nothing to set, so the page says nothing about it.
  if (!project || !error && rows.length === 0) return null
  const change = async (row: ConsentPolicyRow, run: () => Promise<ConsentPolicyView>) => {
    setPending(rowKey(row)); setError(null)
    try { setAnswer({ project, view: await run() }) } catch (failure) { setError(failureText(failure)) } finally { setPending(null) }
  }
  const set = (row: ConsentPolicyRow, mode: ConsentMode) =>
    change(row, () => store.transport.request('consent/policy/set', { project, plugin: row.plugin, action: row.action.id, mode }))
  const decline = (row: ConsentPolicyRow) =>
    change(row, () => store.transport.request('consent/policy/decline', { project, plugin: row.plugin, action: row.action.id }))
  return <Section title="Plugin steps" data-lead-settings-focus="steps" tabIndex={-1}>
    {projects.length > 1 && <Rows>
      <Row title="Project" control={<NativeSelect aria-label="Project" value={project} onChange={event => setPicked(event.target.value)}>
        {projects.map(one => <option key={one.path} value={one.path} title={one.path}>{one.name}</option>)}
      </NativeSelect>} />
    </Rows>}
    {rows.length > 0 && <Rows aria-label="Plugin steps">
      {rows.map(row => {
        const key = rowKey(row), label = actionLabel(row.action.sentence)
        return <Row key={key} kind="record" title={label} data-lead-settings-focus={`steps:${row.plugin}.${row.action.id}`} tabIndex={-1}
          titleChip={<>
            <Chip tone="neutral">{row.pluginName}</Chip>
            {!row.action.undoable && <Chip tone="neutral">Cannot be undone</Chip>}
          </>}
          desc={row.proposed ? `${called} proposes ${CONSENT_MODE_TITLES[row.proposed]}.` : undefined}
          control={<InlineParts>
            {row.proposed && <>
              <Button variant="outline" disabled={pending === key} onClick={() => void set(row, row.proposed!)}>Apply</Button>
              <Button variant="quiet" disabled={pending === key} onClick={() => void decline(row)}>No</Button>
            </>}
            <NativeSelect aria-label={`${label} (${row.pluginName})`} value={row.mode} disabled={pending === key}
              onChange={event => void set(row, event.target.value as ConsentMode)}>
              {CONSENT_MODES.map(mode => <option key={mode} value={mode} title={consentModeRefusal(row.action, mode) ?? MODE_TITLES[mode]} disabled={!consentModeAllowed(row.action, mode)}>
                {mode === row.action.defaultMode ? `${CONSENT_MODE_TITLES[mode]} (default)` : CONSENT_MODE_TITLES[mode]}
              </option>)}
            </NativeSelect>
          </InlineParts>} />
      })}
    </Rows>}
    {rows.length > 0 && <Text role="muted">{`Act is offered only where the plugin allows it, and never for a public step that cannot be undone. Observe is not offered for a step that cannot be undone, since its dry run is left to the plugin. Every answer is recorded; ${called} can propose a mode, and only you change one.`}</Text>}
    {error && <Text role="muted">{error}</Text>}
  </Section>
}
