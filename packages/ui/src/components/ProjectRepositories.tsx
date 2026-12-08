import { useState } from 'react'
import { ActionError, Button, EmptyState, Row, Rows, Section, Toolbar } from '../design'
import { useDestinationActive } from '../panels/destination-page'
import { useStore } from '../state/context'
import { MoveDownIcon, MoveUpIcon } from './Icons'
import { useProjectRepositories } from './useProjectRepositories'

const TITLE = 'Repositories'
const DESCRIPTION = 'Conversations in this project can work across every repository listed here.'

/**
 * The repositories a project folder links: put them in order, take one out, bring one in.
 *
 * Every change saves the whole list, and the rows are what the host answered, never a guess of what it would say: it
 * resolves each path to where it really is and refuses what is not a repository, and the refusal is shown as it came.
 * The folder is read while this page is the one in front, which is also what brings a repository made on disk since.
 * A project folder that is itself a repository has nothing to link, so the section is not drawn for it.
 */
export const ProjectRepositories = ({ root }: { root: string }) => {
  const store = useStore()
  const active = useDestinationActive()
  const { repositories, problem, save } = useProjectRepositories(active ? root : null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (!repositories) return problem ? <Section title={TITLE}><ActionError>{problem}</ActionError></Section> : null
  if (repositories.kind === 'repository') return null

  const paths = repositories.members.map(member => member.path)
  const unlinked = repositories.found.filter(found => !paths.includes(found.path))
  /** One change at a time: the controls are held until the host has answered, so the next one starts from its answer. */
  const attempt = async (change: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    try {
      await change()
    } catch (thrown) {
      setError(thrown instanceof Error ? thrown.message : String(thrown))
    } finally {
      setBusy(false)
    }
  }
  const move = (index: number, by: -1 | 1) => {
    const next = [...paths]
    const [moved] = next.splice(index, 1)
    next.splice(index + by, 0, moved!)
    void attempt(() => save(next))
  }
  const pick = () => attempt(async () => {
    // Not `workspace/pick`, which opens what it is given as a workspace. This one only says which folder was chosen,
    // where it really is, so it can be told from the ones already linked.
    const picked = await store.transport.request('workspace/repositories/pick', { root })
    // Cancelled, or already one of them: nothing to say and nothing to save.
    if (picked && !paths.includes(picked.path)) await save([...paths, picked.path])
  })

  return (
    <Section title={TITLE} description={DESCRIPTION}>
      <Rows>
        {repositories.members.map((member, index) => (
          <Row
            key={member.path}
            title={member.folder}
            desc={member.path}
            truncateDesc
            control={
              <Toolbar role="group" aria-label={member.folder}>
                <Button variant="ghost" size="icon-sm" aria-label={`Move ${member.folder} up`} title={`Move ${member.folder} up`}
                  disabled={busy || index === 0} onClick={() => move(index, -1)}><MoveUpIcon size={14} /></Button>
                <Button variant="ghost" size="icon-sm" aria-label={`Move ${member.folder} down`} title={`Move ${member.folder} down`}
                  disabled={busy || index === paths.length - 1} onClick={() => move(index, 1)}><MoveDownIcon size={14} /></Button>
                <Button variant="outline" size="sm" disabled={busy}
                  onClick={() => void attempt(() => save(paths.filter(path => path !== member.path)))}>Remove</Button>
              </Toolbar>
            }
          />
        ))}
        {unlinked.map(found => (
          <Row
            key={found.path}
            title={found.folder}
            desc={found.path}
            truncateDesc
            control={
              <Toolbar role="group" aria-label={found.folder}>
                <Button variant="secondary" size="sm" disabled={busy} onClick={() => void attempt(() => save([...paths, found.path]))}>Add</Button>
              </Toolbar>
            }
          />
        ))}
        {paths.length === 0 && unlinked.length === 0 && <EmptyState variant="row" title="No repositories linked" />}
      </Rows>
      <Toolbar>
        <Button variant="outline" size="sm" disabled={busy} onClick={() => void pick()}>Add repository…</Button>
      </Toolbar>
      {(error ?? problem) && <ActionError>{error ?? problem}</ActionError>}
    </Section>
  )
}
