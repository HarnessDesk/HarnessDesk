import { namedFiles, turnNotes, type FileChange, type GitStatus, type SessionKey, type Turn, type TurnNote, type TurnNoteFacts } from '@harnessdesk/protocol'

import type { AppSnapshot } from '../state/snapshot'
import { knownOpenRoots, reportedPathsLocation } from './paths'
import { relativeTo, countWords, said } from './item-words'
import { repositoryRootFor, shellWrittenPaths, totalsByFile, type CommittedFile, type FileTotal } from './turn-view'

/**
 * What the card of a turn's files says (`components/TurnFiles.tsx`), and what
 * a find in the conversation reads of it.
 */

const basename = (path: string): string => path.split('/').pop() ?? path

/** A commit can hold thousands of files: past this many rows the card leaves the rest to Review. */
const MOST_ROWS = 100

export interface Committed extends TurnNoteFacts {
  readonly sha: string
  /** The commits whose files are the ones to list, oldest first. With none, the turn's own edits are. */
  readonly commits: readonly string[]
}

/** What only git and the host can tell of a turn's files, once they have been asked. */
export interface TurnFilesKnown {
  readonly committed: Committed | null
  readonly commitFiles: { readonly id: string; readonly files: readonly CommittedFile[] } | null
  readonly status: GitStatus | null
  readonly reverted: boolean
  /** The host refused to undo all of it, and would undo the rest. */
  readonly partly: boolean
}
const NOTHING_KNOWN: TurnFilesKnown = { committed: null, commitFiles: null, status: null, reverted: false, partly: false }

/** What each card learnt, so that its turn is counted as it is drawn after it has gone out of sight. */
const learnt = new WeakMap<Turn, TurnFilesKnown>()
export const learnTurnFiles = (turn: Turn, known: TurnFilesKnown): void => { learnt.set(turn, known) }
export const knownTurnFiles = (turn: Turn): TurnFilesKnown => learnt.get(turn) ?? NOTHING_KNOWN

interface Mark { readonly text: string; readonly title?: string }
export interface TurnFileRow extends FileTotal {
  readonly from?: string
  readonly reported: boolean
  readonly own: boolean
  /** The path as the row draws it, in its two halves. */
  readonly dir: string
  readonly name: string
  /** On hover: what a press opens, and what the desk cannot tell of the file. */
  readonly title: string
  readonly kindWord: string | null
  readonly location: Mark | null
}
export interface TurnFilesCard {
  readonly subject: string
  /** The subject is one file's name, which gives way in the middle. */
  readonly single: boolean
  readonly added: number
  readonly removed: number
  readonly scope: string | undefined
  readonly scopeTitle: string
  readonly marks: readonly Mark[]
  readonly undo: 'undo' | 'redo' | null
  /** On hover, what Undo does and which files it leaves alone. Null where no Undo is offered. */
  readonly undoTitle: string | null
  readonly undoRest: boolean
  readonly review: boolean
  /** The chat's folder is gone: this line stands for what needs it, and nothing in the card opens. */
  readonly gone: string | null
  /** Only what a person should look at, each with its files (`turnNotes`). */
  readonly notes: readonly TurnNote[]
  readonly rows: readonly TurnFileRow[]
  /** The line for the files that have no row. */
  readonly more: string | null
  /** The paths Review opens on, and whether they are the commits' own. */
  readonly paths: readonly string[]
  readonly ofCommits: boolean
}

/**
 * The folders open on the desk, and those this conversation was given beyond its own: an edit in a repository its
 * project links is the work it was sent to do, not a stray one.
 */
export const openRootsOf = (desk: AppSnapshot, chat: SessionKey | null): readonly string[] =>
  knownOpenRoots(desk.workspaces, desk.workspace, [...desk.sessions.values()].map(session => session.cwd), null, chat ? desk.sessions.get(chat)?.settings?.workspaceRoots : undefined)

export interface TurnFilesFacts {
  readonly root: string
  /** The folders known to be open: a file outside them is said to be. */
  readonly openRoots: readonly string[]
  readonly expanded?: boolean
  /** The turn was made in another folder: nothing here offers to write it. */
  readonly elsewhere: boolean
  /** The chat's folder is not there (`folderRefusal`): the card stays, to be read. */
  readonly gone: boolean
}

/** The open folders and the conversation's own, read once for all the cards that ask with the same list. */
const withOwn = new WeakMap<readonly string[], Map<string, readonly string[]>>()
const rootsWith = (openRoots: readonly string[], root: string): readonly string[] => {
  const known = withOwn.get(openRoots) ?? new Map<string, readonly string[]>()
  withOwn.set(openRoots, known)
  const made = known.get(root) ?? knownOpenRoots([], null, openRoots, root)
  known.set(root, made)
  return made
}

export const turnFilesCard = (turn: Turn, changes: readonly FileChange[], known: TurnFilesKnown, { root, openRoots, expanded = false, elsewhere, gone: folderGone }: TurnFilesFacts): TurnFilesCard | null => {
  const { committed, commitFiles, status, reverted } = known
  const hasTurnDiff = (turn.diff ?? '').trim().length > 0
  const repository = repositoryRootFor(root, status)
  const roots = rootsWith(openRoots, root)
  const edited = totalsByFile(changes, turn.diff, repository)
  if (edited.length === 0) return null
  const gone = folderGone && !elsewhere

  const tree = status && !hasTurnDiff ? [...new Set(status.files.map((file) => file.path))] : null
  const uncovered = ((): readonly string[] => {
    if (!tree) return []
    const base = repository.endsWith('/') ? repository : `${repository}/`
    const listed = new Set(edited.flatMap((file) => [file.path, relativeTo(file.path, repository)]))
    return shellWrittenPaths(turn, tree, repository).filter((path) => !listed.has(path) && !listed.has(`${base}${path}`))
  })()
  /* What the commits hold, and the edited files they do not, the turn's own first: those it reported, and those a
     command of it names. Whose the rest are, nothing here can tell. Null until the files and the repository's root
     are known. */
  const commitsId = committed?.commits.join(' ') || null
  const inCommits = ((): { readonly files: readonly (FileTotal & { readonly from?: string; readonly reported: boolean; readonly own: boolean })[]; readonly kept: number } | null => {
    if (!status || commitsId === null || commitFiles?.id !== commitsId) return null
    // From the repository's top, as git names them, under both names when the turn moved the file.
    const editedNames = (path: string): string[] => [path, ...changes.flatMap(({ path: from, kind }) =>
      kind.type === 'update' && kind.movePath && (from === path || kind.movePath === path) ? [from, kind.movePath] : [])]
      .flatMap((name) => name.startsWith('/') ? [relativeTo(name, repository), relativeTo(name, status.root)] : [relativeTo(`${root}/${name}`, repository)])
    const reported = new Set([...changes, ...edited].flatMap((file) => editedNames(file.path)))
    const names = (file: CommittedFile): string[] => file.from ? [file.path, file.from] : [file.path]
    const written = new Set(shellWrittenPaths(turn, commitFiles.files.flatMap(names), repository))
    const rows = commitFiles.files.map((file) => {
      const isReported = names(file).some((name) => reported.has(name))
      return { ...file, path: `${repository.replace(/\/$/, '')}/${file.path}`, reported: isReported, own: isReported || names(file).some((name) => written.has(name)) }
    })
    const listed = new Set(commitFiles.files.flatMap(names))
    const kept = edited.filter((file) => !editedNames(file.path).some((name) => listed.has(name))).map((file) => ({ ...file, reported: true, own: true }))
    return {
      files: [...rows.filter((row) => row.reported), ...kept, ...rows.filter((row) => !row.reported && row.own), ...rows.filter((row) => !row.own)],
      kept: kept.length,
    }
  })()

  const files: NonNullable<typeof inCommits>['files'] = inCommits?.files ?? edited.map((file) => ({ ...file, reported: true, own: true }))
  const others = files.filter((file) => !file.own).length
  const several = (committed?.commits.length ?? 0) > 1
  const located = new Map<string, ReturnType<typeof reportedPathsLocation>>()
  const locationOf = (path: string) => {
    const known = located.get(path) ?? reportedPathsLocation([path, ...changes.flatMap(change => change.path === path && change.kind.type === 'update' && change.kind.movePath ? [change.kind.movePath] : [])], root, roots)
    located.set(path, known)
    return known
  }
  const locationMark = (path: string): Mark | null => {
    const location = locationOf(path)
    return location === 'inside' ? null
      : location === 'outside' ? { text: 'Outside', title: 'Reported path is outside the known open workspace and conversation roots.' }
        : { text: 'Location unknown', title: 'The reported path cannot be located against the known open roots.' }
  }
  // Only a reported path can have strayed; the rest are where git keeps this repository's files.
  const outside = files.filter(file => file.reported && locationOf(file.path) === 'outside').length
  const one = files.length === 1 ? files[0] : undefined
  const commitScope = several ? 'these commits' : 'this commit'
  const shown = one ? [] : files.slice(0, !expanded ? 3 : inCommits ? MOST_ROWS : files.length)
  const verb = files.every((file) => file.kind === 'add')
    ? 'Created'
    : files.every((file) => file.kind === 'delete')
      ? 'Deleted'
      : 'Edited'
  const counted = one ? basename(one.path) : `${files.length} files`
  const oneLocation = one?.reported ? locationMark(one.path) : null
  const undo = committed || elsewhere || gone || turn.status === 'inProgress' ? null : reverted ? 'redo' : 'undo'
  const remaining = one ? 0 : files.length - shown.length
  // Committed files a sentence already says something about.
  const spokenFor = new Set(committed?.before)
  return {
    // Not "Edited" once a commit holds files the turn cannot be shown to have edited.
    subject: others > 0 ? counted : `${verb} ${counted}`,
    single: one !== undefined,
    added: files.reduce((sum, file) => sum + file.added, 0),
    removed: files.reduce((sum, file) => sum + file.removed, 0),
    // No scope once an edited file outside the commits is counted in: the sum is then neither's.
    scope: inCommits ? inCommits.kept > 0 ? undefined : commitScope : hasTurnDiff ? 'this turn' : 'reported edits',
    scopeTitle: inCommits ? `Every file of ${commitScope}, as Git counts it${inCommits.kept > 0 ? ', and the files this turn edited that are not in there' : ''}.` : (hasTurnDiff
      ? 'Counted from the turn’s own diff. '
      : 'Counted from the edits the agent reported, including any edit fragments. ') +
      'Review counts each file against its last commit, so its figure can differ.',
    marks: [
      ...(one ? oneLocation ? [oneLocation] : [] : outside > 0 ? [{ text: `${outside} outside`, title: 'Reported path is outside the known open workspace and conversation roots.' }] : []),
      ...(committed ? [several
        ? { text: `Committed in ${committed.commits.length} commits`, title: committed.commits.map((sha) => sha.slice(0, 7)).join(', ') }
        : { text: `Committed ${(committed.commits[0] ?? committed.sha).slice(0, 7)}` }] : []),
      ...(reverted ? [{ text: 'put back' }] : []),
    ],
    undo,
    undoTitle: undo !== 'undo' ? null : `Put these files back the way they were before this turn. Refuses if you have edited one since.${uncovered.length
      ? ` A shell command also changed ${namedFiles(uncovered)}, which ${uncovered.length === 1 ? 'stays as it is' : 'stay as they are'}.`
      : ''}`,
    undoRest: known.partly,
    review: !elsewhere && !gone,
    gone: gone ? FOLDER_GONE : null,
    notes: committed && !elsewhere ? turnNotes(committed) : [],
    rows: shown.map((file) => {
      // A commit's files are named from the repository's top, as Changes names them.
      const relative = relativeTo(file.path, inCommits ? repository : root)
      const name = basename(relative)
      return {
        ...file, name, dir: relative.slice(0, relative.length - name.length),
        title: `${gone ? '' : 'Open '}${relative}${file.from ? `, renamed from ${file.from}` : ''}${
          inCommits && !file.own && !spokenFor.has(relative) ? '. The desk cannot tell whether this turn changed it.' : ''}`,
        kindWord: file.kind === 'delete' ? 'deleted' : file.kind === 'add' ? 'new' : file.from ? 'renamed' : null,
        location: file.reported ? locationMark(file.path) : null,
      }
    }),
    more: remaining === 0 ? null : !expanded ? `${remaining} more` : gone ? `${remaining} more.` : `${remaining} more are listed in Review.`,
    paths: files.map((file) => relativeTo(file.path, repository)),
    ofCommits: inCommits !== null,
  }
}

const FOLDER_GONE = 'Undo and Review need this chat’s folder, which is gone.'
export const UNDO = 'Undo', REDO = 'Redo', UNDO_REST = 'Undo the rest', REVIEW = 'Review', BINARY = 'binary'

export const turnFilesWords = (card: TurnFilesCard | null): string[] => card === null ? [] : said(
  card.subject, ...countWords(card), card.scope, ...card.marks.map(mark => mark.text),
  card.undo === 'redo' ? REDO : card.undo === 'undo' && UNDO, card.undo === 'undo' && card.undoRest && UNDO_REST, card.review && REVIEW,
  card.gone, ...card.notes.map(note => note.text),
  ...card.rows.flatMap(row => said(row.dir, row.name, row.kindWord, row.location?.text, ...(row.binary ? [BINARY] : countWords(row)))),
  card.more,
)
