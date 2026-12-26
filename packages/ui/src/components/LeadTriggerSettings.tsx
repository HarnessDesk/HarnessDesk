import { useEffect, useState } from 'react'
import { RowButton, Rows, Section, Text } from '../design'
import { useSnapshot, useStore } from '../state/context'
import { useDestinationActive } from '../panels/destination-page'

/** What this project's own files ask the Lead to open a goal for. Reading the list never arms one, and changes no file. */
export const LeadTriggerSettings = ({ root }: { readonly root: string | null }) => {
  const store = useStore(), snapshot = useSnapshot(), active = useDestinationActive()
  const [rows, setRows] = useState<{ root: string; path: string; rows: { id: string; summary: string }[] } | null>(null)
  const [problem, setProblem] = useState(false)
  const revision = root ? snapshot.triggerRevisions[root] : undefined
  useEffect(() => {
    if (!active || !root) return
    let alive = true
    setProblem(false)
    void (async () => {
      try {
        const view = await store.projectTriggers(root)
        const targets = view.triggers.filter(trigger => trigger.definition && 'lead' in trigger.definition.opens && trigger.definition.opens.lead === true)
        const rows = await Promise.all(targets.map(async trigger => {
          const preview = await store.previewTrigger(root, trigger.id)
          return { id: trigger.id, summary: preview.lead?.summary ?? trigger.id }
        }))
        if (alive) setRows({ root, path: view.path, rows })
      } catch { if (alive) { setRows(null); setProblem(true) } }
    })()
    return () => { alive = false }
  }, [store, active, root, revision])
  return <Section title="A goal opens when">
    {active && rows?.root === root && rows.rows.length ? <Rows>{rows.rows.map(row => <RowButton key={row.id} title={row.summary} onClick={() => store.openFile(rows.path)} />)}</Rows>
      : <Text as="p" role="muted">{problem ? 'Project triggers could not be read.' : 'No project triggers open a Lead goal.'}</Text>}
  </Section>
}
