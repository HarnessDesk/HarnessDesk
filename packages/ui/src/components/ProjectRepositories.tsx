import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ProjectRepositories as RepositoriesAnswer } from '@harnessdesk/protocol'
import { ActionError, Button, Chip, EmptyState, Row, Rows, Section, Toolbar } from '../design'
import { useDestinationActive } from '../panels/destination-page'
import { useStore } from '../state/context'
import { MoveDownIcon, MoveUpIcon } from './Icons'
import { useProjectRepositories } from './useProjectRepositories'

const TITLE = 'Repositories'
const DESCRIPTION = 'Conversations in this project can work across the linked repositories.'

/** The controls focus can be sent back to: one of a row (by its path), or the one under the rows. */
type Control = 'up' | 'down' | 'remove' | 'add' | 'pick'
const keyOf = (control: Control, path = '') => `${control}\n${path}`

/**
 * The repositories a project folder links: put them in order, take one out, bring one in.
 *
 * Every change saves the whole list, and the rows are what the host answered, never a guess of what it would say: it
 * resolves each path to where it really is and refuses what is not a repository, and the refusal is shown as it came.
 * The folder is read while this page is the one in front, which is also what brings a repository made on disk since.
 * A repository the folder holds that is not linked is listed after the linked ones and marked as such on its name's
 * line, with Add: it is not one the project works across until it is.
 *
 * What is drawn follows what the host last said about the folder. Before its first answer nothing is, and a first read
 * that failed is named under the heading. Once it has said the folder is itself a repository there is nothing to link,
 * so the section stays hidden, even if a later read of the folder fails.
 *
 * While a change is saved the controls are held but stay where focus can rest, and when the host has answered, focus is
 * on the control the person was using, in its row's new place: the rows are keyed and reorder, which drops it otherwise.
 */
export const ProjectRepositories = ({ root }: { root: string }) => {
  const store = useStore()
  const active = useDestinationActive()
  const { repositories, problem, save } = useProjectRepositories(active ? root : null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** The controls drawn, by `keyOf`, and the one focus goes back to when the change that holds them is done. */
  const controls = useRef(new Map<string, HTMLElement>())
  const restore = useRef<string | null>(null)
  /** What the host last said, for a change that waits on something (a dialog) before it saves. */
  const latest = useRef(repositories)
  useLayoutEffect(() => { latest.current = repositories }, [repositories])
  useEffect(() => {
    const target = restore.current
    if (busy || target === null) return
    restore.current = null
    // Only from where it was lost: focus the person has moved on to meanwhile is theirs.
    const now = document.activeElement
    const lost = !now || now === document.body || [...controls.current.values()].includes(now as HTMLElement)
    if (lost) controls.current.get(target)?.focus()
  }, [busy])
  const hold = (key: string) => (node: HTMLElement | null) => {
    if (node) controls.current.set(key, node)
    else controls.current.delete(key)
  }
  if (!repositories) return problem ? <Section title={TITLE}><ActionError>{problem}</ActionError></Section> : null
  if (repositories.kind === 'repository') return null

  const paths = repositories.members.map(member => member.path)
  const unlinked = repositories.found.filter(found => !paths.includes(found.path))
  /**
   * One change at a time: the controls are held until the host has answered, so the next one starts from its answer.
   * Focus returns to `from` if nothing was saved, and to what `after` picks out of the host's answer if something was.
   */
  const attempt = async (
    from: string,
    change: () => Promise<RepositoriesAnswer | null>,
    after: (answer: RepositoriesAnswer) => string = () => from,
  ) => {
    setBusy(true)
    setError(null)
    restore.current = from
    try {
      const answer = await change()
      if (answer) restore.current = after(answer)
    } catch (thrown) {
      setError(thrown instanceof Error ? thrown.message : String(thrown))
    } finally {
      setBusy(false)
    }
  }
  /** The same arrow of the moved row where it now is, or the other one when it can go no further that way. */
  const moved = (path: string, by: -1 | 1) => (answer: RepositoriesAnswer) => {
    const at = answer.members.findIndex(member => member.path === path)
    if (at < 0) return keyOf('pick')
    const further = by === -1 ? at > 0 : at < answer.members.length - 1
    return keyOf((by === -1) === further ? 'up' : 'down', path)
  }
  const move = (index: number, by: -1 | 1) => {
    const path = paths[index]!
    const next = [...paths]
    next.splice(index, 1)
    next.splice(index + by, 0, path)
    void attempt(keyOf(by === -1 ? 'up' : 'down', path), () => save(next), moved(path, by))
  }
  /** Where a removed repository's row went: its Add if the folder still has it, else the row that took its place. */
  const removed = (path: string, index: number) => (answer: RepositoriesAnswer) => {
    if (answer.found.some(found => found.path === path)) return keyOf('add', path)
    const next = answer.members[Math.min(index, answer.members.length - 1)]
    return next ? keyOf('remove', next.path) : keyOf('pick')
  }
  const pick = () => attempt(keyOf('pick'), async () => {
    // Not `workspace/pick`, which opens what it is given as a workspace. This one only says which folder was chosen,
    // where it really is, so it can be told from the ones already linked.
    const picked = await store.transport.request('workspace/repositories/pick', { root })
    if (!picked) return null
    // The list is what the host says now: something else may have changed it while the dialog was open.
    const now = (latest.current?.members ?? repositories.members).map(member => member.path)
    // Already one of them: nothing to say and nothing to save.
    return now.includes(picked.path) ? null : save([...now, picked.path])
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
                <Button ref={hold(keyOf('up', member.path))} variant="ghost" size="icon-sm" aria-label={`Move ${member.folder} up`} title={`Move ${member.folder} up`}
                  disabled={busy || index === 0} focusableWhenDisabled={busy} onClick={() => move(index, -1)}><MoveUpIcon size={14} /></Button>
                <Button ref={hold(keyOf('down', member.path))} variant="ghost" size="icon-sm" aria-label={`Move ${member.folder} down`} title={`Move ${member.folder} down`}
                  disabled={busy || index === paths.length - 1} focusableWhenDisabled={busy} onClick={() => move(index, 1)}><MoveDownIcon size={14} /></Button>
                <Button ref={hold(keyOf('remove', member.path))} variant="outline" size="sm" disabled={busy} focusableWhenDisabled
                  onClick={() => void attempt(keyOf('remove', member.path), () => save(paths.filter(path => path !== member.path)), removed(member.path, index))}>Remove</Button>
              </Toolbar>
            }
          />
        ))}
        {unlinked.map(found => (
          <Row
            key={found.path}
            title={found.folder}
            titleChip={<Chip tone="neutral">Not linked</Chip>}
            desc={found.path}
            truncateDesc
            control={
              <Toolbar role="group" aria-label={found.folder}>
                <Button ref={hold(keyOf('add', found.path))} variant="secondary" size="sm" disabled={busy} focusableWhenDisabled
                  onClick={() => void attempt(keyOf('add', found.path), () => save([...paths, found.path]), () => keyOf('remove', found.path))}>Add</Button>
              </Toolbar>
            }
          />
        ))}
        {paths.length === 0 && unlinked.length === 0 && <EmptyState variant="row" title="No repositories linked" />}
      </Rows>
      <Toolbar>
        <Button ref={hold(keyOf('pick'))} variant="outline" size="sm" disabled={busy} focusableWhenDisabled onClick={() => void pick()}>Add repository…</Button>
      </Toolbar>
      {(error ?? problem) && <ActionError>{error ?? problem}</ActionError>}
    </Section>
  )
}
