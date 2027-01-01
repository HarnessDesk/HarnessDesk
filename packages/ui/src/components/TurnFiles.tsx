import { useEffect, useMemo, useRef, useState } from 'react'

import { splitSessionKey, type FileChange, type GitCommitDetail, type GitStatus, type Turn, type TurnNote } from '@harnessdesk/protocol'

import { folderRefusal, fromAnotherFolder } from '../lib/session-folders'
import { BINARY, REDO, REVIEW, UNDO, UNDO_REST, learnTurnFiles, openRootsOf, turnFilesCard, type Committed } from '../lib/turn-files'
import { committedTotals, type CommittedFile } from '../lib/turn-view'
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
 * none of them. A sentence stands under the head only for what a person should
 * look at (`turnNotes`): files left out of the commit, and committed files
 * changed before the turn. Each is a press away from them, except where the
 * chat's folder is gone and there is nothing to open. The host keeps both
 * and the card only reads them: what to say comes from the turn's own end, and
 * the commit can come later, which the host then says.
 * That a command wrote a file and not the edit tool is nothing to warn of, and
 * what the desk cannot tell is said under a hover.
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

export const TurnFiles = ({ turn, changes, root }: { turn: Turn; changes: readonly FileChange[]; root: string }) => {
  const store = useStore()
  const key = useSessionKey()
  // Only this card's own flag, so closing one card re-renders one card.
  const closed = useSelect((snapshot) => key !== null && snapshot.closedTurnFiles.has(closedTurnFilesKey(key, turn.id)))
  // A workspace refresh invalidates Git evidence even when this turn's
  // checkout is not the open folder (or is absent from the recent list).
  const workspaces = useSelect((snapshot) => snapshot.workspaces)
  const openRoots = useSnapshotSelector(
    snapshot => openRootsOf(snapshot, key),
    (a, b) => a.length === b.length && a.every((value, index) => value === b[index]),
  )
  const sessionState = useSelect((snapshot) => key ? snapshot.sessions.get(key)?.status.type : undefined)
  // A turn from another folder stays here to read: nothing offers to write it into this one, or reads this one for it.
  const elsewhere = useSelect((snapshot) => key !== null && fromAnotherFolder(snapshot, key, turn))
  // With no folder there is nothing to write back into and nothing to read: the card stays, to be read.
  const gone = useSelect((snapshot) => folderRefusal(snapshot, key ? snapshot.sessions.get(key) : null) !== null)
  const [committed, setCommitted] = useState<Committed | null>(null)
  // The host says so when what it keeps of this turn changes: a moment after it ends, or when a commit comes or goes.
  const answered = useSelect((snapshot) => key === null ? 0 : snapshot.answeredTurns.get(closedTurnFilesKey(key, turn.id)) ?? 0)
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
          setCommitted(result.sha === null ? null : {
            sha: result.sha, commits: result.commits ?? [],
            uncommitted: result.uncommitted ?? [], before: result.before ?? [],
          })
          if (result.reverted !== undefined) setReverted(result.reverted)
        }
      } catch { /* No evidence leaves the existing offer intact. */ }
    }
    void read()
    window.addEventListener('focus', read)
    return () => { live = false; window.removeEventListener('focus', read) }
  }, [store, key, turn, root, workspaces, sessionState, elsewhere, answered])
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
  const [busy, setBusy] = useState(false)
  const [stoppedPartway, setStoppedPartway] = useState(false)
  const [expanded, setExpanded] = useState(false)
  // Offered only once the host has refused for this reason; never up front,
  // because most turns have nothing unrecoverable in them.
  const [partly, setPartly] = useState(false)
  const known = useMemo(() => ({ committed, commitFiles, status, reverted, partly }), [committed, commitFiles, status, reverted, partly])
  useEffect(() => learnTurnFiles(turn, known), [turn, known])
  const card = useMemo(
    () => turnFilesCard(turn, changes, known, { root, openRoots, expanded, elsewhere, gone }),
    [turn, changes, known, root, openRoots, expanded, elsewhere, gone],
  )
  if (card === null || closed) return null

  /* Review opens Changes beside the conversation on the files this turn
     edited, named as git names them, whether they are still in the tree or
     already committed; once the card counts the commits, on all of theirs. */
  const review = (): void => {
    if (!key) return
    if (card.ofCommits) store.reviewTurnChanges(key, [...card.paths], true, committed?.commits)
    else store.reviewTurnChanges(key, [...card.paths])
  }

  /* What a sentence is about, in Changes: files left out are read as they are in the tree, the rest in the commits. */
  const show = (note: TurnNote): void => {
    if (!key) return
    if (note.kind === 'leftOut') store.reviewTurnChanges(key, note.paths)
    else store.reviewTurnChanges(key, note.paths, true, committed?.commits)
  }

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
            {card.single ? <MiddleTruncate>{card.subject}</MiddleTruncate> : card.subject}{' '}
            <ChangeStats added={card.added} removed={card.removed} {...(card.scope ? { scope: card.scope } : {})} title={card.scopeTitle} />
            {card.marks.map(mark => <Chip key={mark.text} tone="neutral" size="sm" {...(mark.title ? { title: mark.title } : {})}>{mark.text}</Chip>)}
          </Text>
        </span>
        <ToolBodyControls placement="end" data-edge-pull-slot="">
          {card.undo !== null &&
            (card.undo === 'redo' ? (
              <Button
                variant="quiet" size="sm" className={styles.action}
                onClick={() => void apply('redo')}
                disabled={busy}
                title="Write this turn's edits again. Refuses if you have edited one of these files since."
              >
                {busy ? 'Redoing…' : REDO}
                <RedoIcon size={13} />
              </Button>
            ) : (
              <>
                <Button
                  variant="quiet" size="sm" className={styles.action}
                  onClick={() => void apply('undo')}
                  disabled={busy}
                  title={card.undoTitle ?? undefined}
                >
                  {busy ? 'Undoing…' : UNDO}
                  <UndoIcon size={13} />
                </Button>
                {card.undoRest && (
                  <Button
                    variant="quiet" size="sm" className={styles.action}
                    onClick={() => void apply('undo', true)}
                    disabled={busy}
                    title="Put back everything this turn can. The file just named is left exactly as it is — the runtime recorded nothing to put back there."
                  >
                    {busy ? 'Undoing…' : UNDO_REST}
                    <UndoIcon size={13} />
                  </Button>
                )}
              </>
            ))}
          {card.review && <Button
            variant="quiet" size="sm" className={styles.action}
            onClick={review}
            title="Show this change in Changes, beside the conversation, committed or not. Pick lines there to add notes for the agent."
          >
            {REVIEW}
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
      {card.gone !== null && <Text as="p" role="meta" ink="muted" className={styles.files}>{card.gone}</Text>}
      {card.notes.length > 0 && (
        <div className={styles.files}>
          {card.notes.map((note) => (
            <div key={note.kind}>
              {/* A link, so that it reads as something to press; at a row's size, so that it stands where the rows' words do.
                  With no folder, Changes has nothing to open, so it is only said. */}
              {card.gone !== null ? <Text role="meta" ink="muted" title={note.paths.slice(0, 20).join('\n')}>{note.text}</Text> : (
                <Button variant="link" size="row" data-turn-note="" onClick={() => show(note)} title={note.paths.slice(0, 20).join('\n')}>
                  {note.text}
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
      {!card.single && <Separator className={styles.rule} />}
      {!card.single && (
        <ul className={styles.files}>
          {card.rows.map((file) => (
            <li key={file.path}>
              <Button
                type="button"
                variant="row" size="row" className={styles.file}
                onClick={() => store.openFile(file.path)}
                disabled={card.gone !== null}
                title={file.title}
              >
                <CodeText size="inherit" className={styles.path}>
                  {file.dir && <Text role="muted" ink="muted">{file.dir}</Text>}
                  {file.name}
                  {file.kindWord && <Text role="meta" className={styles.kind}>{file.kindWord}</Text>}
                </CodeText>
                {file.location && <Chip tone="neutral" size="sm" title={file.location.title}>{file.location.text}</Chip>}
                {file.binary ? <Text role="meta">{BINARY}</Text> : <ChangeStats added={file.added} removed={file.removed} title={card.scopeTitle} />}
              </Button>
            </li>
          ))}
          {card.more !== null && (
            <li>
              {expanded ? <Text role="meta" ink="muted">{card.more}</Text> : (
                <Button variant="quiet" size="row" className={styles.more} onClick={() => setExpanded(true)}>
                  {card.more}
                </Button>
              )}
            </li>
          )}
        </ul>
      )}
    </Card>
  )
}
