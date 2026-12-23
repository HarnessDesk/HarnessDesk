import { useEffect, useMemo, useRef, useState } from 'react'

import { Button, Chip, CodeText, Dialog, EmptyState, Field, Input, Note, Rows, Search, Text } from '../design'
import { useSnapshot, useStore } from '../state/context'
import { projectActionFolder, workspaceFolderAt } from '../lib/chats'
import { folderName } from '../lib/projects'
import { slugify } from '../lib/worktree-branch'
import { handOverToComposer } from '../lib/compose'
import { BranchIcon, CheckIcon } from './Icons'
import styles from './NewWorktree.module.css'

/**
 * Starting a conversation in a worktree of its own.
 *
 * The button this hangs off used to do the whole thing in one click, and the
 * result was a checkout on a branch called `harnessdesk/session-mfk3x1`,
 * always from HEAD. That is a worktree you cannot find again in `git branch`
 * and cannot start from the branch you meant, which is why it never felt
 * worth pressing. Two answers make it worth pressing, and they are the only
 * two: what to call it, and where it starts.
 *
 * Codex asks for the first of those and not the second (its dialog is
 * "Create worktree and save as a project", from HEAD, name only). The branch
 * matters here because HarnessDesk's own worktrees are where parallel work
 * happens, and parallel work rarely all starts from whatever is checked out
 * at the moment you press the button.
 *
 * It points the draft; it does not cut the checkout. The composer's Work in
 * control then says "New worktree" over the message being written, and the
 * host makes the worktree when that message goes, or on Run setup in Details — so a draft abandoned
 * before either action leaves no branch and no folder behind, the same bargain
 * a draft already keeps with the agent's history. A checkout wanted for its
 * own sake, with no conversation in it, is the history pane's to make.
 *
 * The name is a name, not a branch: the host slugs it and namespaces it
 * `harnessdesk/`, so a worktree is recognisable among a person's own
 * branches and can never collide with one. The line under the field shows
 * exactly what that will be, because a field whose value is transformed has
 * to show the transformation.
 *
 * Which project it comes off is in the header description, with its path,
 * because three places raise this dialog and one of them — a project's own
 * context menu — can name a project that is *not* the one the rest of the
 * window is showing. The folder name alone will not do it either: the project
 * and its worktree can share a name, and two checkouts of one repository are
 * the case this feature exists to create.
 */

/** Enough branches that reading the list is slower than typing at it. */
const FILTER_FROM = 6

export const NewWorktree = ({
  root,
  onClose,
}: {
  /** The repository the worktree comes off. */
  root: string
  onClose: () => void
}) => {
  const store = useStore()
  const snapshot = useSnapshot()
  const folder = useMemo(() => projectActionFolder(store.getSnapshot(), root), [store, root])
  // Open *here*, not merely in the recent list: a draft belongs to the folder
  // the window is in, so pointing one at a worktree of any other project
  // switches the window first — and the header description says so before it
  // does.
  const opened = snapshot.workspace?.path === root || Boolean(workspaceFolderAt(snapshot.workspace, root))
  const taken = useMemo(
    () => new Set(snapshot.worktrees.map((entry) => entry.branch ?? '')),
    [snapshot.worktrees],
  )
  // Empty, not prefilled. A default here would be the project's own name,
  // which makes `harnessdesk/harnessdesk` — and a name nobody chose is the
  // thing that made the old one-click button not worth pressing. The line
  // below stays a hint until there is a name to judge, so an untouched field
  // is not scolded for being empty.
  const [name, setName] = useState('')
  const [touched, setTouched] = useState(false)
  const [branches, setBranches] = useState<
    readonly { name: string; current: boolean; committedAt: number }[] | null
  >(null)
  const [picked, setBase] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const armed = useRef(false)

  // The branch the project's own checkout is on. Asked from inside a worktree,
  // "where you are" is the last conversation's branch, and a new worktree cut
  // from someone else's unfinished work is not what "new" means.
  const mainBranch = opened ? snapshot.worktrees.find((entry) => entry.isMain)?.branch ?? null : null
  useEffect(() => {
    let cancelled = false
    void store.listBranches(root, folder).then((list) => {
      if (cancelled) return
      setBranches(list)
    })
    return () => {
      cancelled = true
    }
  }, [root, store, folder])
  // The project's branch is the answer nine times out of ten, so it is the
  // one already chosen — the list is here to disagree with, not to fill in.
  const base = picked
    ?? branches?.find((branch) => branch.name === mainBranch)?.name
    ?? branches?.find((branch) => branch.current)?.name
    ?? null

  const shown = useMemo(() => {
    if (!branches) return []
    const needle = query.trim().toLowerCase()
    return needle ? branches.filter((branch) => branch.name.toLowerCase().includes(needle)) : branches
  }, [branches, query])

  const slug = slugify(name)
  const branch = `harnessdesk/${slug}`
  // Taken is what the host refuses: every local branch, not just the ones a
  // worktree has checked out — a branch left behind by a removed worktree
  // collides at `worktree add -b` all the same.
  const clash =
    slug.length > 0 && (taken.has(branch) || (branches ?? []).some((entry) => entry.name === branch))
  const problem = slug.length === 0 ? 'Give it a name.' : clash ? `${branch} already exists.` : null
  const shout = problem !== null && (touched || clash)

  const create = async (): Promise<void> => {
    setBusy(true)
    try {
      // A project reached from its own row is opened first — the store does
      // that, as "New session" on the same row does. Saying so in the
      // header description beforehand is the difference between this and being
      // refused
      // after filling the whole dialog in.
      if (await store.armWorktree(root, name, base ?? undefined, folder)) {
        // The next thing is the message: the keyboard goes to the draft's composer rather than back to whatever
        // opened this, which is often a conversation the draft has just replaced. Typed straight after the
        // click, the first words went nowhere until the composer was clicked (UX round 12-15). The draft is the
        // composer with no conversation (`sessionKey: null`), and an empty request only asks for the focus.
        armed.current = true
        onClose()
        void handOverToComposer({ text: '', paneId: store.getSnapshot().layout.focused, sessionKey: null })
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      title="New worktree"
      titleAside={<Chip tone="neutral" title={root}>{folderName(root)}</Chip>}
      size="md"
      onClose={onClose}
      finalFocus={() => !armed.current}
      description={!opened ? 'Switches to this folder first' : undefined}
      footer={
        <>
          {/* Says what pressing it does: it chooses where the draft runs and
              opens nothing — the conversation starts when its message is sent
              (blind test round 21: "Open new session" read as opening one). */}
          <Button variant="default" disabled={busy || problem !== null} onClick={() => void create()}
            title="The worktree is made when you send the first message">
            {busy ? 'Choosing…' : 'Use a new worktree'}
          </Button>
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
        </>
      }
    >
      <Note>
        A separate checkout on a branch of its own, for the conversation you are starting. It is
        made when you send the first message or choose Run setup in Details. The working tree you have now is left alone.
      </Note>

      <div className={styles.field}>
        <Field
          label="Name"
          {...(shout
            ? { error: problem }
            : {
                hint: slug.length === 0
                  ? <>Its branch is named <CodeText>harnessdesk/…</CodeText>, so it is easy to find among your own.</>
                  : <>Branch <CodeText>{branch}</CodeText></>,
              })}
        >
          {(control) => (
            <Input
              {...control}
              value={name}
              autoFocus
              placeholder="what this worktree is for"
              onChange={(event) => {
                setTouched(true)
                setName(event.target.value)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && problem === null && !busy) void create()
              }}
            />
          )}
        </Field>
      </div>

      <div className={styles.field}>
        <Text role="row">Start from</Text>
        {branches !== null && branches.length >= FILTER_FROM && (
          <Search
            className={styles.filter}
            placeholder="Search branches…"
            value={query}
            onChange={setQuery}
          />
        )}
        <Rows className={styles.branches} role="radiogroup" aria-label="Start the worktree from">
          {branches === null && <Note>Reading branches…</Note>}
          {branches !== null && shown.length === 0 && (
            <EmptyState
              variant="row"
              title={query ? 'No branch matches.' : 'No branches yet — it will start from HEAD.'}
            />
          )}
          {shown.map((entry) => (
            <Button
              key={entry.name}
              type="button"
              role="radio"
              aria-checked={entry.name === base}
              variant="row" size="row" className={styles.branch}
              {...(entry.name === base ? { 'data-selected': '' } : {})}
              onClick={() => setBase(entry.name)}
            >
              <Text role="meta" className={styles.branchIcon}><BranchIcon size={13} /></Text>
              <span className={styles.branchName}>{entry.name}</span>
              {entry.current && <Chip tone="neutral">Current</Chip>}
              {entry.name === base && <Text role="row"><CheckIcon size={13} /></Text>}
            </Button>
          ))}
        </Rows>
      </div>
    </Dialog>
  )
}
