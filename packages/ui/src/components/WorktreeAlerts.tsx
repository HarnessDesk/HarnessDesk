import type { ReactNode } from 'react'

import type { WorktreeChanges } from '@harnessdesk/protocol'

import { Alert, AlertContent, AlertDescription, AlertTitle, NoteList } from '../design'
import { AlertIcon } from './Icons'

/**
 * The two things a worktree dialog says that are not sentences: the files git
 * has not got, and a refusal.
 *
 * Removing a worktree and bringing one back both turn on the same fact, and
 * each drew it from a stylesheet of its own — one copied from the other value
 * for value, beside a dialog body that already sets and spaces its sentences.
 * Both are the design system's `Alert` now: a warning with the count as its
 * title and the files as a `NoteList` — names, so in the interface's face like
 * every other file name (docs/design.md, "The code face") — and a danger alert
 * for what went wrong, where it went wrong.
 *
 * Each takes a `className` because it sits among the dialog body's
 * paragraphs, and the body spaces only its own paragraphs.
 */

/** "1 modified and 2 untracked files" — the count a title leads with. */
export const describeUncommitted = (changes: WorktreeChanges): string => {
  const parts: string[] = []
  if (changes.modified > 0) parts.push(`${changes.modified} modified`)
  if (changes.untracked > 0) parts.push(`${changes.untracked} untracked`)
  return `${parts.join(' and ')} file${changes.modified + changes.untracked === 1 ? '' : 's'}`
}

/**
 * What git ignores, split by whether losing it costs anything.
 *
 * Only the host can tell, since it looks into the folders: `node_modules/` and
 * `dist/` are made again, and a folder of uploads is not, though git writes all
 * three the same way. What it does not know to be made again is only here, and
 * so are the person's own files it found inside build output. `told` is false
 * when it could not say, or not in time; nothing is called rebuildable then.
 */
export const splitIgnored = (changes: WorktreeChanges) => {
  const known = new Set(changes.rebuildable), told = changes.rebuildable !== undefined
  const gone = [...changes.ownInside ?? [], ...changes.ignored.filter((entry) => !known.has(entry))]
  const rebuildable = changes.ignored.filter((entry) => known.has(entry))
  // The lists are cut, the counts are not.
  const rebuildableCount = told ? changes.rebuildableCount ?? rebuildable.length : 0
  const goneCount = changes.ignoredCount - rebuildableCount + (changes.ownInsideCount ?? changes.ownInside?.length ?? 0)
  return { gone, goneCount, rebuildable, rebuildableCount, told, beyond: goneCount + rebuildableCount - gone.length - rebuildable.length }
}

/** "2 files and 1 folder" — counted over what is shown, plus whatever is beyond it. */
export const describeIgnored = (changes: WorktreeChanges): string => {
  const { gone, rebuildable, beyond } = splitIgnored(changes)
  const shown = [...gone, ...rebuildable]
  const folders = shown.filter((entry) => entry.endsWith('/')).length, files = shown.length - folders
  const parts: string[] = []
  if (files > 0) parts.push(`${files} file${files === 1 ? '' : 's'}`)
  if (folders > 0) parts.push(`${folders} folder${folders === 1 ? '' : 's'}`)
  const said = parts.join(' and ') || `${changes.ignoredCount} entries`
  return beyond > 0 ? `${said} and ${beyond} more` : said
}

/** A few names for a sentence, rather than a second listing. */
export const named = (entries: readonly string[], count: number): string => {
  const names = entries.slice(0, 3), more = count - names.length
  return `${names.join(', ')}${more > 0 ? `${names.length ? ' and ' : ''}${more} more` : ''}`
}

/**
 * What git ignores here, named before the folder goes.
 *
 * Both verbs that take a worktree's folder delete these — `git worktree
 * remove` without being forced, and the `rm` that ends a bring-back — and
 * `git status` counts none of them, so the checkout reads as clean. The
 * dialogs used to say so in general ("anything git ignores there, such as an
 * .env file") and name nothing, which is the difference between a warning and
 * a fact: a person cannot copy out a file they have not been told is there.
 *
 * What is only here and what is made again are said differently on purpose.
 * Losing `node_modules/` costs an install; losing an `.env` or a folder of
 * uploads that was never in git costs the files.
 */
export const IgnoredEntries = ({
  changes,
  unread = false,
  className,
}: {
  changes: WorktreeChanges
  unread?: boolean | undefined
  className?: string
}) => {
  if (changes.ignoredCount === 0) return null
  const { gone, goneCount, rebuildable, rebuildableCount, told, beyond } = splitIgnored(changes), one = goneCount === 1
  return (
    <Alert tone="warning" className={className}>
      <AlertIcon />
      <AlertContent>
        <AlertTitle>{`This also deletes ${describeIgnored(changes)} git ignores here`}</AlertTitle>
        <NoteList className="my-1 break-all">
          {[...gone, ...rebuildable].map((entry) => (
            <li key={entry}>{entry}</li>
          ))}
          {beyond > 0 && <li className="list-none">and {beyond} more</li>}
        </NoteList>
        <AlertDescription>
          {gone.length > 0 && (told || !gone.some((entry) => entry.endsWith('/'))
            ? <>{named(gone, goneCount)} {one ? 'is' : 'are'} not in git, so nothing can put {one ? 'it' : 'them'} back — copy {one ? 'it' : 'them'} out first if you need {one ? 'it' : 'them'}.{' '}</>
            : <>{named(gone, goneCount)} {one ? 'is' : 'are'} not in git. HarnessDesk could not tell what in {one ? 'it' : 'them'} is only here — copy out first what you need.</>)}
          {rebuildableCount > 0 && <>{named(rebuildable, rebuildableCount)} can be built again, except for files you put there yourself.</>}
          {unread && <> HarnessDesk could not look through all of these folders, so there may be settings, keys or databases that are not named here.</>}
        </AlertDescription>
      </AlertContent>
    </Alert>
  )
}

/** Whether commits go with the worktree, or may: a yes to that is sent as `force`, which the host holds to what was shown. */
export const losesCommits = (changes: Pick<WorktreeChanges, 'commits' | 'commitsUnread' | 'submoduleCommits'> | null): boolean =>
  (changes?.commits?.length ?? 0) > 0 || changes?.commitsUnread !== undefined || changes?.submoduleCommits !== undefined

/** The commits only the worktree's own history names, by what they say: the branch that stays does not have them. */
const OwnCommits = ({ changes, className }: LostCommitsProps) => {
  const { commits = [], commitsUnread } = changes, count = changes.commitCount ?? commits.length, one = count === 1
  if (!commits.length && commitsUnread === undefined) return null
  return commits.length
    ? <Listed className={className} title={`This also deletes ${one ? '1 commit that is' : `${count} commits that are`} on no branch`} entries={commits} beyond={count - commits.length}>
      Put a branch on {one ? 'it' : 'them'} first to keep {one ? 'it' : 'them'}.
    </Listed>
    : <Listed className={className} title="There may be commits here that are on no branch" entries={[]}>They could not be looked for, because {commitsUnread}.</Listed>
}

interface LostCommitsProps { readonly changes: Pick<WorktreeChanges, 'commits' | 'commitCount' | 'commitsUnread' | 'submoduleCommits'>; readonly className?: string }
/** Every commit that goes with the folder: those, and the ones in its submodules' repositories, which go as well. */
export const LostCommits = ({ changes, className }: LostCommitsProps) => {
  const { named = [], count = 0 } = changes.submoduleCommits ?? {}, one = count === 1
  return <>
    <OwnCommits className={className} changes={changes} />
    {count > 0 && <Listed className={className} title={`This also deletes ${one ? '1 commit of a submodule that was' : `${count} commits of submodules that were`} not pushed`} entries={named} beyond={count - named.length}>
      Push {one ? 'it' : 'them'} from the submodule first to keep {one ? 'it' : 'them'}.
    </Listed>}
  </>
}

/**
 * Files Git calls clean, though a checkout would write them another way. There
 * is nothing to commit or stash, so all there is to say is what goes: the verb
 * beside it is the yes to that, and it covers these files only.
 */
export const LOSES_THAT_PART = 'and lose that part'
export const PartlyInGitFiles = ({ changes, className }: { changes: Pick<WorktreeChanges, 'partlyInGit'>; className?: string }) => {
  const files = changes.partlyInGit?.files ?? [], one = files.length === 1
  if (!files.length) return null
  return <Listed className={className} entries={one ? [] : files}
    title={one ? `Git has ${files[0]}, but not all that is in it` : `Git has these ${files.length} files, but not all that is in them`} />
}

export const UncommittedFiles = ({
  changes,
  ...rest
}: {
  changes: WorktreeChanges
  title: string
  className?: string
  children: ReactNode
}) => <Listed entries={changes.files} {...rest} />

/** What would go, by name, and what the person can do about it. */
const Listed = ({ entries, beyond = 0, title, className, children }: { entries: readonly string[]; beyond?: number; title: string; className?: string | undefined; children?: ReactNode }) => (
  <Alert tone="warning" className={className}>
    <AlertIcon />
    <AlertContent>
      <AlertTitle className="wrap-anywhere">{title}</AlertTitle>
      {entries.length > 0 && <NoteList className="my-1 wrap-anywhere">
        {entries.map((entry) => (
          <li key={entry}>{entry}</li>
        ))}
        {beyond > 0 && <li className="list-none">and {beyond} more</li>}
      </NoteList>}
      {children && <AlertDescription>{children}</AlertDescription>}
    </AlertContent>
  </Alert>
)

/**
 * What went wrong, where it went wrong. `live` for a refusal that arrives
 * while someone is reading — an assertive region — and never for one that is
 * already on screen when the dialog opens.
 */
export const WorktreeProblem = ({
  live = false,
  className,
  children,
}: {
  live?: boolean
  className?: string
  children: ReactNode
}) => (
  <Alert tone="danger" className={className} {...(live ? { role: 'alert' } : {})}>
    <AlertIcon />
    <AlertContent>
      <AlertDescription>{children}</AlertDescription>
    </AlertContent>
  </Alert>
)
