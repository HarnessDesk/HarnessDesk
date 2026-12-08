import { useEffect, useState } from 'react'
import { ActionError, Button, Chip, Dialog, Note, Row, Rows } from '../design'
import { useStore } from '../state/context'

type Branch = { readonly name: string; readonly current: boolean; readonly aheadOfBase?: number | null }

/** The fact a branch row earns: how far it is past its base, said only when it varies. */
const ahead = (branch: Branch): string | undefined =>
  branch.aheadOfBase === 0 ? 'No commits ahead of its base — nothing to review.'
    : branch.aheadOfBase ? `${branch.aheadOfBase} ${branch.aheadOfBase === 1 ? 'commit' : 'commits'} ahead of its base` : undefined

/**
 * What a Flow that reviews changes should look at: one local branch of the
 * project. Picking one hands its name to the same Front Door the Git pane's
 * branch review opens (`{ kind: 'branch' }`), so there is one start path.
 */
export const BranchReviewPicker = ({ root, flowName, onPick, onClose }: {
  readonly root: string
  readonly flowName: string
  readonly onPick: (branch: string) => void
  readonly onClose: () => void
}) => {
  const store = useStore()
  const [branches, setBranches] = useState<readonly Branch[] | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let cancelled = false
    setBranches(null); setFailure(null)
    store.listBranches(root, undefined, { withBase: true, strict: true }).then(
      list => { if (!cancelled) setBranches(list) },
      (error: unknown) => { if (!cancelled) setFailure(error instanceof Error ? error.message : String(error)) })
    return () => { cancelled = true }
  }, [root, store, attempt])
  return <Dialog title={`${flowName}: choose what to review`} size="md" onClose={onClose} footer={<Button variant="default" onClick={onClose}>Close</Button>}>
    {failure !== null ? <><ActionError>{failure}</ActionError><Button variant="outline" size="sm" onClick={() => setAttempt(n => n + 1)}>Retry</Button></>
      : branches === null ? <Note role="status">Reading branches…</Note>
      : branches.length === 0 ? <Note>This project has no local branches to review.</Note>
        : <Rows>{branches.map(branch => <Row key={branch.name} title={branch.name} titleChip={branch.current ? <Chip tone="neutral">Current</Chip> : branch.aheadOfBase === null ? <Chip tone="neutral">Base unknown</Chip> : undefined} desc={ahead(branch)}
          control={<Button variant="outline" size="sm" disabled={branch.aheadOfBase === 0} aria-label={`Review ${branch.name}`} onClick={() => onPick(branch.name)}>Review</Button>} />)}</Rows>}
  </Dialog>
}
