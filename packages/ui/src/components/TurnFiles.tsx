import { useEffect, useMemo, useRef, useState } from 'react'

import { splitSessionKey, type FileChange, type GitCommitDetail, type GitStatus, type Turn } from '@harnessdesk/protocol'

import { fromAnotherFolder } from '../lib/session-folders'
import { knownOpenRoots, reportedPathsLocation } from '../lib/paths'
import { committedTotals, repositoryRootFor, shellWrittenPaths, totalsByFile, type CommittedFile, type FileTotal } from '../lib/turn-view'
import { useSelect, useSessionKey, useSnapshotSelector, useStore } from '../state/context'
import { closedTurnFilesKey } from '../state/snapshot'
import { Button, Card, ChangeStats, Chip, CodeText, IconTile, MiddleTruncate, Separator, Text, ToolBodyControls } from '../design'
import { CrossIcon, DiffIcon, RedoIcon, UndoIcon } from './Icons'
import styles from './TurnFiles.module.css'

/**
 * What a turn left on disk, as a card under the answer.
 *
 * Once its work is committed the card counts the commits instead: every file
 * of each, with git's own figures, and any file the turn edited that is in
 * none of them. What a commit holds beyond the turn's edits is said to be that.
 *
 * One file is named with its counts in the head. Several get three rows and
 * an explicit way to reveal the rest; the rows open each diff, Review opens
 * Changes beside the conversation, and Undo asks the host to put exactly this turn's edits
 * back — the turn's diff reversed, refused whole if a file was touched since.
 *
 * An undo is offered back as a Redo, because the edits it removed exist
 * nowhere else: they are not committed, and the agent would have to be asked
 * to do the work again. The button pair is the whole safety net for pressing
 * Undo on the wrong card.
 *
 * A third button appears only after one particular refusal. A turn holding a
 * deletion the agent recorded no content for cannot be undone whole, and that
 * refusal is right — writing an empty file back over the real one is the loss
 * an undo exists to prevent. What was missing was the other half: the updates
 * and the recorded deletions in the same turn can still go back, and *Undo the
 * rest* asks for exactly that, leaving the file the notice named alone (#237).
 */

const basename = (path: string): string => path.split('/').pop() ?? path

const relativeTo = (path: string, root: string): string => {
  const prefix = root.endsWith('/') ? root : `${root}/`
  return path.startsWith(prefix) ? path.slice(prefix.length) : path
}

/** A commit can hold thousands of files: past this many rows the card leaves the rest to Review. */
const MOST_ROWS = 100

interface Committed {
  readonly sha: string
  /** The commits whose files are the ones to list, oldest first. With none, the turn's own edits are. */
  readonly commits: readonly string[]
  /** Files the turn edited whose edits are in none of them. */
  readonly uncommitted: readonly string[]
}

export const TurnFiles = ({ turn, changes, root }: { turn: Turn; changes: readonly FileChange[]; root: string }) => {
  const store = useStore()
  const key = useSessionKey()
  // Only this card's own flag, so closing one card re-renders one card.
  const closed = useSelect((snapshot) => key !== null && snapshot.closedTurnFiles.has(closedTurnFilesKey(key, turn.id)))
  // A workspace refresh invalidates Git evidence even when this turn's
  // checkout is not the open folder (or is absent from the recent list).
  const workspaces = useSelect((snapshot) => snapshot.workspaces)
  // The folders this conversation was given beyond its own count too: an edit in a repository its project links is the
  // work it was sent to do, not a stray one.
  const openRoots = useSnapshotSelector(
    snapshot => knownOpenRoots(snapshot.workspaces, snapshot.workspace, [...snapshot.sessions.values()].map(session => session.cwd), null, key ? snapshot.sessions.get(key)?.settings?.workspaceRoots : undefined),
    (a, b) => a.length === b.length && a.every((value, index) => value === b[index]),
  )
  const roots = knownOpenRoots([], null, openRoots, root)
  const sessionState = useSelect((snapshot) => key ? snapshot.sessions.get(key)?.status.type : undefined)
  // A turn from another folder stays here to read: nothing offers to write it into this one, or reads this one for it.
  const elsewhere = useSelect((snapshot) => key !== null && fromAnotherFolder(snapshot, key, turn))
  const [committed, setCommitted] = useState<Committed | null>(null)
  const [reverted, setReverted] = useState(false)
  const editRevision = useRef(0)
  useEffect(() => {
    let live = true
    let sequence = 0
    const read = async (): Promise<void> => {
      if (elsewhere) setCommitted(null)
      if (!key || elsewhere || turn.status === 'inProgress') return
      const request = ++sequence
      const revision = editRevision.current
      try {
        const { runtime, id: sessionId } = splitSessionKey(key)
        const result = await store.transport.request('session/turnCommit', { runtime, sessionId, turnId: turn.id })
        if (live && request === sequence && revision === editRevision.current) {
          setCommitted(result.sha === null ? null : { sha: result.sha, commits: result.commits ?? [], uncommitted: result.uncommitted ?? [] })
          if (result.reverted !== undefined) setReverted(result.reverted)
        }
      } catch { /* No evidence leaves the existing offer intact. */ }
    }
    void read()
    window.addEventListener('focus', read)
    return () => { live = false; window.removeEventListener('focus', read) }
  }, [store, key, turn, root, workspaces, sessionState, elsewhere])
  /* A commit never changes, so its files are read once for each set of commits. While they are out, or when they
     cannot be read, the card says what the turn itself edited. */
  const commitsId = committed?.commits.join(' ') || null
  const [commitFiles, setCommitFiles] = useState<{ readonly id: string; readonly files: readonly CommittedFile[] } | null>(null)
  useEffect(() => {
    if (commitsId === null) return
    let live = true
    const read = async (): Promise<void> => {
      const details: GitCommitDetail[] = []
      for (const sha of commitsId.split(' ')) details.push(await store.transport.request('git/commit', { root, sha }))
      const files = committedTotals(details)
      if (live) setCommitFiles({ id: commitsId, files })
    }
    read().catch(() => { if (live) setCommitFiles(null) })
    return () => { live = false }
  }, [store, root, commitsId])
  /* Git is asked for two things. The repository's root: the turn's own diff
     and a commit's or the working tree's paths are written from it, and a
     conversation may run in a folder below it. And, only when the turn has no
     diff of its own to list them from, the files the tree differs in that
     this card does not list — worth saying only for the paths a shell command
     of this turn names: the tree may have been dirty before the turn, and
     that is not this turn's work (#2298). */
  const hasTurnDiff = (turn.diff ?? '').trim().length > 0
  const ranCommand = useMemo(() => turn.items.some((item) => item.type === 'command'), [turn])
  const [status, setStatus] = useState<GitStatus | null>(null)
  const isCommitted = committed !== null
  useEffect(() => {
    if (!key || elsewhere || turn.status === 'inProgress' || (!hasTurnDiff && !ranCommand && !isCommitted)) { setStatus(null); return }
    let live = true
    store.transport.request('git/status', { root })
      .then((next) => { if (live) setStatus(next) })
      .catch(() => { if (live) setStatus(null) })
    return () => { live = false }
  }, [store, key, turn.status, root, hasTurnDiff, ranCommand, isCommitted, workspaces, sessionState, elsewhere])
  const repository = useMemo(() => repositoryRootFor(root, status), [root, status])
  const tree = useMemo(
    () => (status && !hasTurnDiff ? [...new Set(status.files.map((file) => file.path))] : null),
    [status, hasTurnDiff],
  )
  const [busy, setBusy] = useState(false)
  const [stoppedPartway, setStoppedPartway] = useState(false)
  const [expanded, setExpanded] = useState(false)
  // Offered only once the host has refused for this reason; never up front,
  // because most turns have nothing unrecoverable in them.
  const [partly, setPartly] = useState(false)
  const edited = useMemo(() => totalsByFile(changes, turn.diff, repository), [changes, turn.diff, repository])
  const uncovered = useMemo(() => {
    if (!tree) return []
    const base = repository.endsWith('/') ? repository : `${repository}/`
    const listed = new Set(edited.flatMap((file) => [file.path, relativeTo(file.path, repository)]))
    return shellWrittenPaths(turn, tree, repository).filter((path) => !listed.has(path) && !listed.has(`${base}${path}`))
  }, [tree, turn, edited, repository])
  /* What the commits hold, and the edited files they do not, the turn's own first: those it reported, and those a
     command of it names. The rest may have been changed before the turn or by somebody else, and nothing here can
     tell. Null until the files and the repository's root are known. */
  const inCommits = useMemo(() => {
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
  }, [status, commitsId, commitFiles, changes, edited, turn, root, repository])
  if (edited.length === 0 || closed) return null

  const files: readonly (FileTotal & { readonly from?: string; readonly reported: boolean; readonly own: boolean })[] =
    inCommits?.files ?? edited.map((file) => ({ ...file, reported: true, own: true }))
  const others = files.filter((file) => !file.own).length
  const several = (committed?.commits.length ?? 0) > 1
  const added = files.reduce((sum, file) => sum + file.added, 0)
  const removed = files.reduce((sum, file) => sum + file.removed, 0)
  const locationForFile = (path: string) => {
    const paths = [path, ...changes.flatMap(change => change.path === path && change.kind.type === 'update' && change.kind.movePath ? [change.kind.movePath] : [])]
    return reportedPathsLocation(paths, root, roots)
  }
  // Only a reported path can have strayed; the rest are where git keeps this repository's files.
  const outsideCount = files.filter(file => file.reported && locationForFile(file.path) === 'outside').length
  const locationChip = (path: string) => {
    const location = locationForFile(path)
    return location === 'inside' ? null : <Chip tone="neutral" size="sm" title={location === 'outside' ? 'Reported path is outside the known open workspace and conversation roots.' : 'The reported path cannot be located against the known open roots.'}>{location === 'outside' ? 'Outside' : 'Location unknown'}</Chip>
  }
  /* Review opens Changes beside the conversation on the files this turn
     edited, named as git names them, whether they are still in the tree or
     already committed; once the card counts the commits, on all of theirs. */
  const review = (): void => {
    if (!key) return
    const paths = files.map((file) => relativeTo(file.path, repository))
    if (inCommits) store.reviewTurnChanges(key, paths, true)
    else store.reviewTurnChanges(key, paths)
  }
  const one = files.length === 1 ? files[0] : undefined
  const commitScope = several ? 'these commits' : 'this commit'
  // No scope once an edited file outside the commits is counted in: the sum is then neither's.
  const countScope = inCommits ? inCommits.kept > 0 ? undefined : commitScope : hasTurnDiff ? 'this turn' : 'reported edits'
  const scopeTitle = inCommits ? `Every file of ${commitScope}, as Git counts it${inCommits.kept > 0 ? ', and the files this turn edited that are not in there' : ''}.` : (hasTurnDiff
    ? 'Counted from the turn’s own diff. '
    : 'Counted from the edits the agent reported, including any edit fragments. ') +
    'Review counts each file against its last commit, so its figure can differ.'

  const shown = one ? [] : files.slice(0, !expanded ? 3 : inCommits ? MOST_ROWS : files.length)
  const remaining = one ? 0 : files.length - shown.length
  const verb = files.every((file) => file.kind === 'add')
    ? 'Created'
    : files.every((file) => file.kind === 'delete')
      ? 'Deleted'
      : 'Edited'
  const counted = one ? basename(one.path) : `${files.length} files`
  // Not "Edited" once a commit holds files the turn cannot be shown to have edited.
  const subject = others > 0 ? counted : `${verb} ${counted}`

  const apply = async (direction: 'undo' | 'redo', skipUnrecoverable = false): Promise<void> => {
    if (!key || busy || committed) return
    setBusy(true)
    try {
      const result =
        direction === 'undo'
          ? await store.revertTurn(turn.id, key, skipUnrecoverable ? { skipUnrecoverable: true } : {})
          : await store.redoTurn(turn.id, key)
      // Only a refusal leaves the card where it was: the host is all-or-
      // nothing — a refused pass takes back its own steps — so a failure
      // means the tree is untouched and the offer stands unchanged. The one
      // exception is a take-back that failed too, which `partial` reports.
      if (result.done) {
        editRevision.current++
        setReverted(direction === 'undo')
        setStoppedPartway(false)
        setPartly(false)
      } else {
        setPartly(result.unrecoverable)
        // Only a success clears it: a later refusal that changed nothing
        // leaves the tree exactly as half changed as it was.
        if (result.partial) setStoppedPartway(true)
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card variant="plate" spacing="compact" className={styles.card} {...(reverted ? { 'data-reverted': '' } : {})}>
      <div className={styles.head}>
        <IconTile aria-hidden>
          <DiffIcon size={16} />
        </IconTile>
        <span className={styles.title}>
          <Text role="subject" className={styles.titleLine}>
            {one ? <MiddleTruncate>{subject}</MiddleTruncate> : subject}{' '}
            <ChangeStats added={added} removed={removed} {...(countScope ? { scope: countScope } : {})} title={scopeTitle} />
            {one ? one.reported && locationChip(one.path) : outsideCount > 0 && <Chip tone="neutral" size="sm" title="Reported path is outside the known open workspace and conversation roots.">{outsideCount} outside</Chip>}
            {committed && (several
              ? <Chip tone="neutral" size="sm" title={committed.commits.map((sha) => sha.slice(0, 7)).join(', ')}>Committed in {committed.commits.length} commits</Chip>
              : <Chip tone="neutral" size="sm">Committed {(committed.commits[0] ?? committed.sha).slice(0, 7)}</Chip>)}
            {reverted && <Chip tone="neutral" size="sm">put back</Chip>}
          </Text>
        </span>
        <ToolBodyControls placement="end" data-edge-pull-slot="">
          {!committed && !elsewhere && turn.status !== 'inProgress' &&
            (reverted ? (
              <Button
                variant="quiet" size="sm" className={styles.action}
                onClick={() => void apply('redo')}
                disabled={busy}
                title="Write this turn's edits again. Refuses if you have edited one of these files since."
              >
                {busy ? 'Redoing…' : 'Redo'}
                <RedoIcon size={13} />
              </Button>
            ) : (
              <>
                <Button
                  variant="quiet" size="sm" className={styles.action}
                  onClick={() => void apply('undo')}
                  disabled={busy}
                  title="Put these files back the way they were before this turn. Refuses if you have edited one since."
                >
                  {busy ? 'Undoing…' : 'Undo'}
                  <UndoIcon size={13} />
                </Button>
                {partly && (
                  <Button
                    variant="quiet" size="sm" className={styles.action}
                    onClick={() => void apply('undo', true)}
                    disabled={busy}
                    title="Put back everything this turn can. The file just named is left exactly as it is — the runtime recorded nothing to put back there."
                  >
                    {busy ? 'Undoing…' : 'Undo the rest'}
                    <UndoIcon size={13} />
                  </Button>
                )}
              </>
            ))}
          {!elsewhere && <Button
            variant="quiet" size="sm" className={styles.action}
            onClick={review}
            title="Show this change in Changes, beside the conversation, committed or not. Pick lines there to add notes for the agent."
          >
            Review
          </Button>}
          <Button
            variant="muted"
            size="icon-xs"
            edge="end"
            type="button"
            aria-label="Close"
            onClick={() => key && store.closeTurnFiles(key, turn.id)}
            disabled={busy || reverted || stoppedPartway}
            title={stoppedPartway
              ? "This turn's files are half changed — finish or reverse it here first."
              : reverted
                ? 'Redo or keep these edits first — this card is the only way to write them back.'
                : 'Hide this card. The changes stay in the Changes panel.'}
          >
            <CrossIcon />
          </Button>
        </ToolBodyControls>
      </div>
      {uncovered.length > 0 && !committed && (
        <Text as="p" role="meta" ink="muted" className={styles.files}>
          {uncovered.length} more {uncovered.length === 1 ? 'file' : 'files'} changed by shell commands in this turn. Undo puts back only the edits listed here; Review shows the rest.
        </Text>
      )}
      {inCommits && others > 0 && (
        <Text as="p" role="meta" ink="muted" className={styles.files} title="A command may have written them, or they were changed before this turn or by somebody else.">
          {one ? 'This file is' : `${others} of these files ${others === 1 ? 'is' : 'are'}`} not among the edits this turn reported.
        </Text>
      )}
      {committed && committed.uncommitted.length > 0 && (
        <Text as="p" role="meta" ink="muted" className={styles.files} title={committed.uncommitted.slice(0, 20).join('\n')}>
          {committed.uncommitted.length} {committed.uncommitted.length === 1 ? 'file' : 'files'} this turn edited {committed.uncommitted.length === 1 ? 'has' : 'have'} edits that are not committed.
        </Text>
      )}
      {!one && <Separator className={styles.rule} />}
      {!one && (
        <ul className={styles.files}>
          {shown.map((file) => {
            // A commit's files are named from the repository's top, as Changes names them.
            const relative = relativeTo(file.path, inCommits ? repository : root)
            const name = basename(relative)
            const dir = relative.slice(0, relative.length - name.length)
            return (
              <li key={file.path}>
                <Button
                  type="button"
                  variant="row" size="row" className={styles.file}
                  onClick={() => store.openFile(file.path)}
                  title={`Open ${relative}${file.from ? `, renamed from ${file.from}` : ''}`}
                >
                  <CodeText size="inherit" className={styles.path}>
                    {dir && <Text role="muted" ink="muted">{dir}</Text>}
                    {name}
                    {file.kind === 'delete' && <Text role="meta" className={styles.kind}>deleted</Text>}
                    {file.kind === 'add' && <Text role="meta" className={styles.kind}>new</Text>}
                    {file.from && file.kind === 'update' && <Text role="meta" className={styles.kind}>renamed</Text>}
                  </CodeText>
                  {file.reported && locationChip(file.path)}
                  {file.binary ? <Text role="meta">binary</Text> : <ChangeStats added={file.added} removed={file.removed} title={scopeTitle} />}
                </Button>
              </li>
            )
          })}
          {remaining > 0 && (
            <li>
              {expanded ? <Text role="meta" ink="muted">{remaining} more are listed in Review.</Text> : (
                <Button variant="quiet" size="row" className={styles.more} onClick={() => setExpanded(true)}>
                  {remaining} more
                </Button>
              )}
            </li>
          )}
        </ul>
      )}
    </Card>
  )
}
