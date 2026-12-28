import { useEffect, useMemo, useRef, useState } from 'react'

import { splitSessionKey, type FileChange, type GitStatus, type Turn } from '@harnessdesk/protocol'

import { knownOpenRoots, reportedPathsLocation } from '../lib/paths'
import { repositoryRootFor, shellWrittenPaths, totalsByFile } from '../lib/turn-view'
import { useSelect, useSessionKey, useSnapshotSelector, useStore } from '../state/context'
import { closedTurnFilesKey } from '../state/snapshot'
import { Button, Card, ChangeStats, Chip, CodeText, IconTile, MiddleTruncate, Separator, Text, ToolBodyControls } from '../design'
import { CrossIcon, DiffIcon, RedoIcon, UndoIcon } from './Icons'
import styles from './TurnFiles.module.css'

/**
 * What a turn left on disk, as a card under the answer.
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
  const [committed, setCommitted] = useState<string | null>(null)
  const [reverted, setReverted] = useState(false)
  const editRevision = useRef(0)
  useEffect(() => {
    let live = true
    let sequence = 0
    const read = async (): Promise<void> => {
      if (!key || turn.status === 'inProgress') return
      const request = ++sequence
      const revision = editRevision.current
      try {
        const { runtime, id: sessionId } = splitSessionKey(key)
        const result = await store.transport.request('session/turnCommit', { runtime, sessionId, turnId: turn.id })
        if (live && request === sequence && revision === editRevision.current) {
          setCommitted(result.sha)
          if (result.reverted !== undefined) setReverted(result.reverted)
        }
      } catch { /* No evidence leaves the existing offer intact. */ }
    }
    void read()
    window.addEventListener('focus', read)
    return () => { live = false; window.removeEventListener('focus', read) }
  }, [store, key, turn, root, workspaces, sessionState])
  /* Git is asked for two things. The repository's root: the turn's own diff
     and the working tree's paths are both written from it, and a
     conversation may run in a folder below it. And, only when the turn has no
     diff of its own to list them from, the files the tree differs in that
     this card does not list — worth saying only for the paths a shell command
     of this turn names: the tree may have been dirty before the turn, and
     that is not this turn's work (#2298). */
  const hasTurnDiff = (turn.diff ?? '').trim().length > 0
  const ranCommand = useMemo(() => turn.items.some((item) => item.type === 'command'), [turn])
  const [status, setStatus] = useState<GitStatus | null>(null)
  useEffect(() => {
    if (!key || turn.status === 'inProgress' || (!hasTurnDiff && !ranCommand)) { setStatus(null); return }
    let live = true
    store.transport.request('git/status', { root })
      .then((next) => { if (live) setStatus(next) })
      .catch(() => { if (live) setStatus(null) })
    return () => { live = false }
  }, [store, key, turn.status, root, hasTurnDiff, ranCommand, workspaces, sessionState])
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
  const files = useMemo(() => totalsByFile(changes, turn.diff, repository), [changes, turn.diff, repository])
  const uncovered = useMemo(() => {
    if (!tree) return []
    const base = repository.endsWith('/') ? repository : `${repository}/`
    const listed = new Set(files.flatMap((file) => [file.path, relativeTo(file.path, repository)]))
    return shellWrittenPaths(turn, tree, repository).filter((path) => !listed.has(path) && !listed.has(`${base}${path}`))
  }, [tree, turn, files, repository])
  if (files.length === 0 || closed) return null

  const added = files.reduce((sum, file) => sum + file.added, 0)
  const removed = files.reduce((sum, file) => sum + file.removed, 0)
  const locationForFile = (path: string) => {
    const paths = [path, ...changes.flatMap(change => change.path === path && change.kind.type === 'update' && change.kind.movePath ? [change.kind.movePath] : [])]
    return reportedPathsLocation(paths, root, roots)
  }
  const outsideCount = files.filter(file => locationForFile(file.path) === 'outside').length
  const locationChip = (path: string) => {
    const location = locationForFile(path)
    return location === 'inside' ? null : <Chip tone="neutral" size="sm" title={location === 'outside' ? 'Reported path is outside the known open workspace and conversation roots.' : 'The reported path cannot be located against the known open roots.'}>{location === 'outside' ? 'Outside' : 'Location unknown'}</Chip>
  }
  /* Review opens Changes beside the conversation on the files this turn
     edited, named as git names them, whether they are still in the tree or
     already committed. */
  const review = (): void => {
    if (!key) return
    store.reviewTurnChanges(key, files.map((file) => relativeTo(file.path, repository)))
  }
  const one = files.length === 1 ? files[0] : undefined
  const countScope = hasTurnDiff ? 'this turn' : 'reported edits'
  const scopeTitle = (hasTurnDiff
    ? 'Counted from the turn’s own diff. '
    : 'Counted from the edits the agent reported, including any edit fragments. ') +
    'Review counts each file against its last commit, so its figure can differ.'

  const shown = one ? [] : expanded ? files : files.slice(0, 3)
  const remaining = one ? 0 : files.length - shown.length
  const verb = files.every((file) => file.kind === 'add')
    ? 'Created'
    : files.every((file) => file.kind === 'delete')
      ? 'Deleted'
      : 'Edited'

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
            {one ? <MiddleTruncate>{`${verb} ${basename(one.path)}`}</MiddleTruncate> : `${verb} ${files.length} files`}{' '}
            <ChangeStats added={added} removed={removed} scope={countScope} title={scopeTitle} />
            {one ? locationChip(one.path) : outsideCount > 0 && <Chip tone="neutral" size="sm" title="Reported path is outside the known open workspace and conversation roots.">{outsideCount} outside</Chip>}
            {committed && <Chip tone="neutral" size="sm">Committed {committed.slice(0, 7)}</Chip>}
            {reverted && <Chip tone="neutral" size="sm">put back</Chip>}
          </Text>
        </span>
        <ToolBodyControls placement="end" data-edge-pull-slot="">
          {!committed && turn.status !== 'inProgress' &&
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
          <Button
            variant="quiet" size="sm" className={styles.action}
            onClick={review}
            title="Show this change in Changes, beside the conversation, committed or not. Pick lines there to add notes for the agent."
          >
            Review
          </Button>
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
      {!one && <Separator className={styles.rule} />}
      {!one && (
        <ul className={styles.files}>
          {shown.map((file) => {
            const relative = relativeTo(file.path, root)
            const name = basename(relative)
            const dir = relative.slice(0, relative.length - name.length)
            return (
              <li key={file.path}>
                <Button
                  type="button"
                  variant="row" size="row" className={styles.file}
                  onClick={() => store.openFile(file.path)}
                  title={`Open ${relative}`}
                >
                  <CodeText size="inherit" className={styles.path}>
                    {dir && <Text role="muted" ink="muted">{dir}</Text>}
                    {name}
                    {file.kind === 'delete' && <Text role="meta" className={styles.kind}>deleted</Text>}
                    {file.kind === 'add' && <Text role="meta" className={styles.kind}>new</Text>}
                  </CodeText>
                  {locationChip(file.path)}
                  {file.binary ? <Text role="meta">binary</Text> : <ChangeStats added={file.added} removed={file.removed} title={scopeTitle} />}
                </Button>
              </li>
            )
          })}
          {remaining > 0 && (
            <li>
              <Button variant="quiet" size="row" className={styles.more} onClick={() => setExpanded(true)}>
                {remaining} more
              </Button>
            </li>
          )}
        </ul>
      )}
    </Card>
  )
}
