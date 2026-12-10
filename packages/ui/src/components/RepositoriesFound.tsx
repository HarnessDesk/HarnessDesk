import { useState } from 'react'
import { ActionError, Button, Dialog, Row, Rows, Switch } from '../design'
import { useProjectRepositories } from './useProjectRepositories'

/**
 * The first time a folder of repositories opens, the person picks which ones make up the project.
 *
 * Only the two buttons answer. Escape and a click outside put the question away for now, saving nothing, so the folder
 * is still undecided and is asked about again the next time it is opened; the question is not repeated while that same
 * folder stays open. A different folder is a different question, so it starts afresh.
 */
export const RepositoriesFound = ({ root }: { root: string | null }) => <Question key={root ?? ''} root={root} />

const Question = ({ root }: { root: string | null }) => {
  const { repositories, save } = useProjectRepositories(root)
  const [chosen, setChosen] = useState<ReadonlySet<string> | null>(null)
  const [closed, setClosed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (closed || !repositories || repositories.kind !== 'folder' || repositories.decided || repositories.found.length < 2) return null
  const on = chosen ?? new Set(repositories.found.map(found => found.path))
  const switchedOn = repositories.found.filter(found => on.has(found.path)).map(found => found.path)
  const answer = async (paths: readonly string[]) => {
    setBusy(true)
    setError(null)
    try {
      await save(paths)
      setClosed(true)
    } catch (thrown) {
      setError(thrown instanceof Error ? thrown.message : String(thrown))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      title={`${repositories.found.length} repositories found`}
      description="Choose the repositories that make up this project. You can change this later on the project page."
      onClose={() => { if (!busy) setClosed(true) }}
      footer={<>
        <Button disabled={busy || switchedOn.length === 0} onClick={() => void answer(switchedOn)}>Open project</Button>
        <Button variant="secondary" disabled={busy} onClick={() => void answer([])}>Not now</Button>
      </>}
    >
      <Rows>
        {repositories.found.map(found => (
          <Row
            key={found.path}
            title={found.folder}
            {...(found.branch ? { desc: found.branch, truncateDesc: true } : {})}
            control={
              <Switch
                aria-label={found.folder}
                checked={on.has(found.path)}
                disabled={busy}
                onCheckedChange={checked => {
                  const next = new Set(on)
                  if (checked) next.add(found.path)
                  else next.delete(found.path)
                  setChosen(next)
                }}
              />
            }
          />
        ))}
      </Rows>
      {error && <ActionError>{error}</ActionError>}
    </Dialog>
  )
}
